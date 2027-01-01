import { transaction } from './store.js';
import { clearSummaries } from './reflection-history.js';
import { DAY } from './time.js';

const categories = ['memory', 'owner', 'system', 'recall', 'reminder', 'job'];
const sources = ['model', 'owner', 'system', 'unknown'];
const marker = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const ref = /^(?:[MSR][a-f0-9]{16}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;
const selected = (v, values) => values.includes(v) ? v : undefined;
const count = (v) => Number.isSafeInteger(v) && v >= 0 ? v : undefined;
const flag = (v) => typeof v === 'boolean' ? v : undefined;
const initialized = new WeakSet();

export const recallLogSchema = `CREATE TABLE IF NOT EXISTS recall_logs(time INTEGER NOT NULL, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS recall_log_time ON recall_logs(time);`;
export const jobLogSchema = `CREATE TABLE IF NOT EXISTS job_logs(at INTEGER NOT NULL, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS job_log_at ON job_logs(at);`;

function atomic(db, fn) {
  return db.isTransaction ? fn() : transaction(db, fn);
}

export function initLogs(db) {
  if (initialized.has(db)) return;
  atomic(db, () => {
    db.exec(`CREATE TABLE IF NOT EXISTS operation_logs (
        seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, category TEXT NOT NULL, source TEXT NOT NULL,
        action TEXT NOT NULL, id TEXT, status TEXT
      );
      CREATE INDEX IF NOT EXISTS operation_log_at ON operation_logs(at,seq);
      CREATE INDEX IF NOT EXISTS operation_log_category ON operation_logs(category,at,seq);
      CREATE INDEX IF NOT EXISTS operation_log_source ON operation_logs(source,at,seq);
      CREATE INDEX IF NOT EXISTS operation_log_id ON operation_logs(id,at,seq) WHERE id IS NOT NULL;
      ${recallLogSchema}
      ${jobLogSchema}
      CREATE TABLE IF NOT EXISTS reminder_logs (
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL, action TEXT NOT NULL, at INTEGER NOT NULL,
        fromRemindAt INTEGER, fromDueAt INTEGER, remindAt INTEGER, dueAt INTEGER,
        status TEXT NOT NULL, reason TEXT, source TEXT NOT NULL DEFAULT 'unknown'
      );
      CREATE INDEX IF NOT EXISTS reminder_logs_id ON reminder_logs(id,seq);
      CREATE INDEX IF NOT EXISTS reminder_log_at ON reminder_logs(at,seq);
      CREATE INDEX IF NOT EXISTS reminder_log_id_at ON reminder_logs(id,at,seq);`);
    if (!db.prepare('PRAGMA table_info(reminder_logs)').all().some((r) => r.name === 'source'))
      db.exec("ALTER TABLE reminder_logs ADD COLUMN source TEXT NOT NULL DEFAULT 'unknown'");
  });
  // Initialization inside a caller's transaction may still be rolled back.
  if (!db.isTransaction) initialized.add(db);
}

// Callers provide fixed action/status codes, never source text or exception messages.
export function recordOperation(db, { category, source = 'unknown', action, id, status = null }) {
  if (!categories.includes(category) || !sources.includes(source) || typeof action !== 'string' || !marker.test(action) ||
      (status !== null && (typeof status !== 'string' || !marker.test(status))))
    throw Error('操作日志类型无效');
  initLogs(db);
  db.prepare('INSERT INTO operation_logs(at,category,source,action,id,status) VALUES(?,?,?,?,?,?)')
    .run(Date.now(), category, source, action, typeof id === 'string' && ref.test(id) ? id : null, status);
}

const validJson = "CASE WHEN json_valid(data) THEN data ELSE '{}' END";
const json = (path) => `json_extract((${validJson}), '${path}')`;
const sourceExpr = (value, otherwise = "'unknown'") =>
  `CASE WHEN ${value} IN ('owner','model','system','unknown') THEN ${value} ELSE ${otherwise} END`;
const recallSource = sourceExpr(json('$.source'), `CASE ${json('$.channel')}
  WHEN 'tool' THEN 'model' WHEN 'panel' THEN 'owner'
  ELSE CASE WHEN ${json('$.auto')} = 1 THEN 'system' ELSE 'unknown' END END`);

// Read the legacy logs in place so old clients and existing installations keep their history.
const streams = [
  { table: 'operation_logs', at: 'at', source: 'source', idWhere: 'id=?', fields: 'category,action,id,status' },
  { table: 'recall_logs', category: 'recall', at: 'time', source: recallSource, fields: 'data',
    idWhere: `json_type((${validJson}), '$.hits') = 'array' AND
      EXISTS (SELECT 1 FROM json_each((${validJson}), '$.hits') AS hit
      WHERE CASE WHEN hit.type = 'object' THEN json_extract(hit.value, '$.id') END = ?)` },
  { table: 'reminder_logs', category: 'reminder', at: 'at', source: sourceExpr('source'), idWhere: 'id=?',
    fields: 'action,id,status,reason,fromRemindAt,fromDueAt,remindAt,dueAt' },
  { table: 'job_logs', category: 'job', at: 'at', source: sourceExpr(json('$.source')), fields: 'data',
    idWhere: `${json('$.id')}=?` },
];

function cursorFor(row) {
  return Buffer.from(JSON.stringify([row.at, row.stream, row.logSeq])).toString('base64url');
}

function decodeCursor(value) {
  if (value === undefined || value === null || value === '') return [];
  if (typeof value === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(value)) {
    try {
      const a = JSON.parse(Buffer.from(value, 'base64url').toString());
      if (Array.isArray(a) && a.length === 3 && count(a[0]) !== undefined &&
          Number.isInteger(a[1]) && a[1] >= 0 && a[1] < streams.length && Number.isSafeInteger(a[2])) return a;
    } catch {
      // Invalid cursors all receive the same error.
    }
  }
  throw Error('操作日志游标无效');
}

function filter(value, choices) {
  if (value === undefined || value === null || value === '' || value === 'all') return undefined;
  if (!choices.includes(value)) throw Error('操作日志筛选项无效');
  return value;
}

function pageFrom(db, stream, rank, { category, source, id, limit, anchor }) {
  if (category && stream.category && category !== stream.category) return [];
  const where = [], params = [];
  if (category && !stream.category) {
    where.push('category=?');
    params.push(category);
  }
  if (source) {
    where.push(`${stream.source}=?`);
    params.push(source);
  }
  if (id) {
    where.push(stream.idWhere);
    params.push(id);
  }
  const [at, tie, rowid] = anchor;
  if (at !== undefined) {
    if (rank === tie) {
      where.push(`(${stream.at},rowid)<(?,?)`);
      params.push(at, rowid);
    } else {
      where.push(`${stream.at}${rank < tie ? '<=' : '<'}?`);
      params.push(at);
    }
  }
  params.push(limit + 1);
  return db.prepare(`SELECT ${stream.at} AS at, rowid AS logSeq, ${rank} AS stream,
    ${stream.source} AS logSource, ${stream.fields} FROM ${stream.table}
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY ${stream.at} DESC,rowid DESC LIMIT ?`).all(...params);
}

const hitReasons = ['筛选', '字面匹配', '关键词', '全文索引', '时间相符', '语义相关', '直接关联'];
const excludedReasons = ['已排除', 'active', 'fuzzy', 'candidate', 'conflict', 'superseded', 'archived',
  '近期已召回', '禁止自动召回或已完成', '筛选', '相关度不足'];
const rerankReasons = ['ok', 'automatic', 'local', 'empty-query', 'permission', 'configuration',
  'insufficient-candidates', 'data-changed', 'request', 'response', 'timeout', 'concurrency', 'quota'];
const reminderReasons = ['disabled', 'permission-revoked', 'commitment-ineligible', 'stale-missed',
  'superseded-missed', 'unconfirmed-restart', 'unconfirmed-timeout', 'host-failed'];

function cleanId(value) {
  return typeof value === 'string' && ref.test(value) ? value : null;
}

const compact = (value) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));
const mapLimited = (a, fn) => Array.isArray(a) ? a.slice(0, 100).flatMap((v) => fn(v) ?? []) : undefined;

function recallDetail(r) {
  const rerank = r.rerank;
  return compact({
    channel: selected(r.channel, ['panel', 'tool', 'local']),
    auto: flag(r.auto), returned: count(r.returned), candidates: count(r.candidates),
    chars: count(r.chars), elapsedMs: count(r.elapsedMs),
    hits: mapLimited(r.hits, (h) => h && cleanId(h.id) && Number.isFinite(h.score) ? {
      id: h.id, score: h.score,
      reasons: Array.isArray(h.reasons) ? hitReasons.filter((reason) => h.reasons.includes(reason)) : [],
    } : undefined),
    excluded: r.excluded && typeof r.excluded === 'object'
      ? compact(Object.fromEntries(excludedReasons.map((reason) => [reason, count(r.excluded[reason])])))
      : undefined,
    rerank: rerank && ['fallback', 'skipped', 'applied'].includes(rerank.status) ? compact({
      status: rerank.status, reason: selected(rerank.reason, rerankReasons),
      candidates: count(rerank.candidates), elapsedMs: count(rerank.elapsedMs),
      changes: mapLimited(rerank.changes, (h) => h && cleanId(h.id) && count(h.before) && count(h.after)
        ? { id: h.id, before: h.before, after: h.after } : undefined),
    }) : undefined,
  });
}

function legacyRecord(data) {
  try {
    const record = JSON.parse(data);
    return record && typeof record === 'object' && !Array.isArray(record) ? record : {};
  } catch {
    return {};
  }
}

function logItem(row) {
  const { at, logSource: source, stream } = row;
  const category = streams[stream].category ?? row.category;
  const entry = (action, id, status, detail) => ({ at, category, source, action, id, status: status ?? null,
    ...(detail && Object.keys(detail).length ? { detail } : {}) });
  if (category === 'recall' && stream === 1) {
    const r = legacyRecord(row.data);
    return entry('recall', null, selected(r.mode, ['local', 'hybrid', 'fallback']), recallDetail(r));
  }
  if (category === 'reminder' && stream === 2) {
    const action = selected(row.action, ['setReminder', 'snoozeReminder', 'cancelReminder',
      'reconcile', 'dispatch', 'render']) ?? 'reminder';
    const status = selected(row.status, ['scheduled', 'queued', 'rendered', 'cancelled', 'unknown', 'failed']);
    return entry(action, cleanId(row.id), status, compact({
      fromRemindAt: count(row.fromRemindAt), fromDueAt: count(row.fromDueAt),
      remindAt: count(row.remindAt), dueAt: count(row.dueAt), reason: selected(row.reason, reminderReasons),
    }));
  }
  if (category === 'job' && stream === 3) {
    const r = legacyRecord(row.data);
    const mode = selected(r.mode, ['manual', 'main', 'auto', 'cognition', 'reminisce']);
    const action = selected(r.action, ['organize', 'manualOrganize', 'scheduledOrganize', 'manualReflection', 'scheduledReflection', 'reminisce']) ??
      (mode === 'reminisce' ? 'reminisce' : 'organize');
    const status = selected(r.status, ['completed', 'cancelled', 'deferred', 'failed', 'pending', 'reminded', 'skipped']);
    return entry(action, cleanId(r.id), status, compact({ mode, trigger: selected(r.trigger, ['manual', 'scheduled']),
      reviewed: count(r.checked ?? r.reviewed), links: count(r.links), reviewDone: flag(r.reviewDone),
      count: count(r.count), creates: count(r.creates), updates: count(r.updates), reflection: flag(r.reflection) }));
  }
  return entry(row.action, row.id, row.status);
}

export function operationLogs(db, a = {}) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw Error('操作日志参数无效');
  const category = filter(a.category, categories), source = filter(a.source, sources);
  if (a.id != null && a.id !== '' && !cleanId(a.id)) throw Error('日志关联编号无效');
  if (a.limit !== undefined && (!Number.isInteger(a.limit) || a.limit < 1)) throw Error('日志页大小无效');
  const limit = Math.min(200, a.limit ?? 50), anchor = decodeCursor(a.cursor);
  initLogs(db);
  // Each indexed stream supplies at most one page plus the lookahead row.
  const rows = streams.flatMap((stream, rank) => pageFrom(db, stream, rank, {
    category, source, id: a.id, limit, anchor,
  })).sort((a, b) => b.at - a.at || b.stream - a.stream || b.logSeq - a.logSeq);
  return { items: rows.slice(0, limit).map(logItem), nextCursor: rows.length > limit ? cursorFor(rows[limit - 1]) : null };
}

export function clearOperationLogs(db) {
  initLogs(db);
  atomic(db, () => {
    for (const { table } of streams) db.exec(`DELETE FROM ${table}`);
    clearSummaries(db);
  });
  return { ok: true };
}

export function pruneOperationLogs(db, days = 30, now = Date.now()) {
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw Error('日志保留天数无效');
  initLogs(db);
  const cutoff = now - days * DAY;
  atomic(db, () => {
    for (const { table, at } of streams) db.prepare(`DELETE FROM ${table} WHERE ${at}<?`).run(cutoff);
  });
}
