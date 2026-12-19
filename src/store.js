import { randomUUID } from 'node:crypto';
import { kinds } from './config.js';
import { allowed } from './permissions.js';
import { DAY } from './time.js';

export { DAY };
export const tiers = Object.freeze(['normal', 'important', 'precious']);
export const active = (m) => ['active', 'fuzzy'].includes(m.status);
export const eligible = (m) => active(m) && !m.suppressed;
export const subjects = Object.freeze(['self', 'owner', 'shared']);
export const ownerFields = Object.freeze([
  'displayName',
  'preferredName',
  'timezone',
  'metAt',
  'preferences',
  'habits',
  'communication',
  'boundaries',
  'importantDates',
  'notes',
]);
const id = (prefix) => prefix + randomUUID().replaceAll('-', '').slice(0, 16);
const validId = (s, prefix) =>
  typeof s === 'string' && s.length === 17 && s.startsWith(prefix) && /^[a-f0-9]{16}$/.test(s.slice(1));
const str = (s, max = 256) => {
  if (typeof s !== 'string' || s.length > max || s.includes('\0'))
    throw Error(`请检查文本，最多 ${max} 字符`);
  return s.trim();
};
function strings(a) {
  if (!Array.isArray(a) || a.length > 80) throw Error('列表格式错误或过长');
  return [...new Set(a.map((s) => str(s, 128)).filter(Boolean))];
}
function pick(value, choices) {
  if (!choices.includes(value)) throw Error('枚举值无效');
  return value;
}
const stamp = (n) => {
  if (!Number.isSafeInteger(n) || n < 0 || n > 8640000000000000) throw Error('时间须为有效毫秒时间戳');
  return n;
};
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
function readRows(db, sql, ...args) {
  return db
    .prepare(sql)
    .all(...args)
    .map((r) => JSON.parse(r.data));
}
const canonical = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}]/gu, '');
const flags = ['locked', 'pinned', 'sensitive', 'localOnly', 'suppressed', 'done'];
const statuses = ['active', 'candidate', 'conflict', 'superseded', 'archived'];
const edgeTypes = ['related', 'cause', 'next', 'supersedes', 'conflict', 'supports'];
const emptyOwner = () => Object.fromEntries(ownerFields.map((k) => [k, '']));
function cleanOwnerPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('主人档案格式错误');
  const entries = Object.entries(patch);
  if (!entries.length) throw Error('请填写至少一项主人档案字段');
  return Object.fromEntries(
    entries.map(([k, v]) => {
      if (!ownerFields.includes(k) || typeof v !== 'string') throw Error('主人档案字段或类型无效');
      return [k, str(v, 4000)];
    })
  );
}
function cleanSuggestion(suggestion) {
  if (!suggestion || !validId(suggestion.id, 'S')) throw Error('档案建议编号错误');
  return {
    id: suggestion.id,
    patch: cleanOwnerPatch(suggestion.patch),
    createdAt: stamp(suggestion.createdAt),
  };
}
function clean(input) {
  const m = {};
  for (const [k, max] of Object.entries({
    title: 256,
    summary: 1200,
    content: 16000,
    mood: 64,
    source: 256,
    evidence: 2000,
    provider: 128,
  }))
    m[k] = str(input[k] ?? '', max);
  if (!m.content) throw Error('记忆正文不能为空');
  m.title ||= m.content.slice(0, 40);
  m.summary ||= m.content.slice(0, 300);
  m.id = input.id;
  if (!validId(m.id, 'M')) throw Error('记忆编号错误');
  m.kind = pick(input.kind, kinds);
  m.tier = pick(input.tier, tiers);
  m.status = pick(input.status, statuses);
  m.tags = strings(input.tags);
  m.subject = pick(input.subject === undefined ? 'self' : input.subject, subjects);
  for (const k of flags) {
    if (typeof input[k] !== 'boolean') throw Error('开关值无效');
    m[k] = input[k];
  }
  for (const k of [
    'createdAt',
    'updatedAt',
    'occurredAt',
    'expiresAt',
    'confirmedAt',
    'archivedAt',
    'lastRecall',
    'confirmCount',
    'recallCount',
  ])
    m[k] = stamp(input[k]);
  if (!Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1)
    throw Error('可信度须为 0～1');
  m.confidence = input.confidence;
  m.restoredAt = stamp(input.restoredAt ?? 0);
  if (input.previous) m.previous = pick(input.previous, statuses);
  if (input.lastEvidence) m.lastEvidence = str(input.lastEvidence, 2000);
  return m;
}
function checkEdge(e, ids) {
  if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) throw Error('无效的关联端点');
  return { from: e.from, to: e.to, type: pick(e.type, edgeTypes) };
}
const edgeKey = (e) => `${e.from}:${e.to}:${e.type}`;
function findDuplicate(db, m, norm = canonical(m.content)) {
  return readRows(db, 'SELECT data FROM memories WHERE canonical=? AND id<>?', norm, m.id).find(
    (x) => x.kind === m.kind && x.subject === m.subject
  );
}
export class Store {
  constructor(db, getConfig) {
    this.db = db;
    this.getConfig = getConfig;
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > 2) throw Error('记忆库版本过新，请升级扩展');
    if (
      version === 1 ||
      (version === 0 &&
        db.prepare("SELECT 1 FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' LIMIT 1").get())
    )
      throw Error('不支持旧版记忆库，请使用独立数据目录');
    db.exec('PRAGMA foreign_keys=ON;PRAGMA busy_timeout=2000;');
    transaction(db, () => {
      db.exec(`
      CREATE TABLE IF NOT EXISTS memories(id TEXT PRIMARY KEY,data TEXT NOT NULL,canonical TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS canonical_idx ON memories(canonical);
      CREATE TABLE IF NOT EXISTS owner(id INTEGER PRIMARY KEY CHECK(id=1),data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS owner_suggestions(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS revisions(id TEXT REFERENCES memories ON DELETE CASCADE,data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS versions_idx ON revisions(id);
      CREATE TABLE IF NOT EXISTS edges(src TEXT REFERENCES memories ON DELETE CASCADE,dst TEXT REFERENCES memories ON DELETE CASCADE,type TEXT,PRIMARY KEY(src,dst,type));
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(id UNINDEXED,body,tokenize='trigram');
      CREATE TRIGGER IF NOT EXISTS mi AFTER INSERT ON memories BEGIN INSERT INTO memory_fts(rowid,id,body) VALUES(new.rowid,new.id,json_extract(new.data,'$.title')||' '||json_extract(new.data,'$.content')); END;
      CREATE TRIGGER IF NOT EXISTS md AFTER DELETE ON memories BEGIN DELETE FROM memory_fts WHERE rowid=old.rowid; END;
      CREATE TRIGGER IF NOT EXISTS mu AFTER UPDATE OF canonical ON memories BEGIN UPDATE memory_fts SET body=json_extract(new.data,'$.title')||' '||json_extract(new.data,'$.content') WHERE rowid=new.rowid; END;`);
      if (version < 2) db.exec('PRAGMA user_version=2');
    });
  }
  view(m, now = Date.now()) {
    const c = this.getConfig(),
      permanent =
        !allowed(c, 'decay') || m.tier === 'precious' || m.locked || (m.kind === 'commitment' && !m.done);
    const halfLife =
      Math.min(
        Math.max(120, c.halfLives[m.kind]),
        c.halfLives[m.kind] * 1.5 ** Math.min(m.confirmCount, 20)
      ) * (m.tier === 'important' ? 2 : 1);
    const age = Math.max(0, now - Math.max(m.restoredAt || 0, m.confirmedAt, m.createdAt)) / DAY;
    const strength = permanent ? 1 : 2 ** (-age / halfLife);
    let status = m.status;
    if (status === 'active')
      status =
        m.expiresAt && m.expiresAt <= now
          ? 'expired'
          : strength <= 0.125
            ? 'faded'
            : strength < 0.3
              ? 'fuzzy'
              : 'active';
    return { ...m, status, strength, halfLife, permanent };
  }
  all() {
    return readRows(this.db, 'SELECT data FROM memories ORDER BY rowid DESC').map((m) => this.view(m));
  }
  owner() {
    const row = this.db.prepare('SELECT data FROM owner WHERE id=1').get();
    return { ...emptyOwner(), ...(row ? JSON.parse(row.data) : {}) };
  }
  setOwner(owner) {
    this.db.prepare('INSERT OR REPLACE INTO owner VALUES(1,?)').run(JSON.stringify(owner));
    return owner;
  }
  ownerSuggestions() {
    return readRows(this.db, 'SELECT data FROM owner_suggestions ORDER BY rowid DESC');
  }
  edges() {
    return this.db.prepare('SELECT src AS "from",dst AS "to",type FROM edges').all();
  }
  raw(id) {
    const r = this.db.prepare('SELECT data FROM memories WHERE id=?').get(str(id));
    if (!r) throw Error('记忆不存在');
    return JSON.parse(r.data);
  }
  touch(ids) {
    const s = this.db.prepare(
      `UPDATE memories SET data=json_set(data,'$.lastRecall',?,'$.recallCount',json_extract(data,'$.recallCount')+1) WHERE id=?`
    );
    for (const id of new Set(ids)) s.run(Date.now(), id);
  }
  maintain(now = Date.now()) {
    const cfg = this.getConfig();
    return transaction(this.db, () => {
      let archived = 0,
        purged = 0;
      for (const row of readRows(this.db, 'SELECT data FROM memories')) {
        if (row.locked || row.tier === 'precious') continue;
        const m = this.view(row, now);
        if (
          m.status === 'faded' &&
          now - Math.max(row.restoredAt || 0, row.confirmedAt, row.createdAt) >=
            (3 * m.halfLife + cfg.graceDays) * DAY
        ) {
          this.modify('archive', { id: m.id }, true);
          archived++;
        } else if (
          allowed(cfg, 'clean') &&
          row.status === 'archived' &&
          row.archivedAt &&
          now - row.archivedAt >= cfg.cleanDays * DAY
        ) {
          this.modify('purge', { id: m.id }, true);
          purged++;
        }
      }
      return { archived, purged };
    });
  }
  save(m, old) {
    const row = clean(m),
      db = this.db;
    if (old) db.prepare('INSERT INTO revisions VALUES(?,?)').run(old.id, JSON.stringify(old));
    db.prepare(
      'INSERT INTO memories VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,canonical=excluded.canonical'
    ).run(row.id, JSON.stringify(row), canonical(row.content));
    return this.view(row);
  }
  run(action, a = {}, admin = false) {
    if (
      [
        'export',
        'import',
        'replace',
        'purge',
        'restoreVersion',
        'ownerSave',
        'ownerSuggestions',
        'ownerApprove',
        'ownerReject',
      ].includes(action) &&
      !admin
    )
      throw Error('仅限管理面板');
    if (action === 'read') return this.view(this.raw(a.id));
    if (action === 'history')
      return readRows(this.db, 'SELECT data FROM revisions WHERE id=? ORDER BY rowid DESC', str(a.id));
    if (action === 'ownerRead') return this.owner();
    if (action === 'ownerSuggestions') return this.ownerSuggestions();
    if (action === 'export')
      return {
        format: 'shiyi-2',
        exportedAt: Date.now(),
        owner: this.owner(),
        ownerSuggestions: this.ownerSuggestions().reverse(),
        rows: readRows(this.db, 'SELECT data FROM memories'),
        edges: this.edges(),
        versions: readRows(this.db, 'SELECT data FROM revisions ORDER BY rowid'),
      };
    return transaction(this.db, () => this.modify(action, a, admin));
  }
  modify(action, a, admin) {
    const db = this.db,
      now = Date.now();
    if (action === 'ownerSave') return this.setOwner({ ...this.owner(), ...cleanOwnerPatch(a.patch) });
    if (action === 'ownerSuggest') {
      const suggestion = { id: id('S'), patch: cleanOwnerPatch(a.patch), createdAt: now };
      db.prepare('INSERT INTO owner_suggestions VALUES(?,?)').run(suggestion.id, JSON.stringify(suggestion));
      return { id: suggestion.id };
    }
    if (action === 'ownerApprove' || action === 'ownerReject') {
      if (!validId(a.id, 'S')) throw Error('档案建议编号错误');
      const row = db.prepare('DELETE FROM owner_suggestions WHERE id=? RETURNING data').get(a.id);
      if (!row) throw Error('档案建议不存在');
      return action === 'ownerApprove'
        ? this.setOwner({ ...this.owner(), ...JSON.parse(row.data).patch })
        : { id: a.id };
    }
    if (action === 'import' || action === 'replace') return this.load(a, action === 'replace');
    if (action === 'link' || action === 'unlink') {
      const x = this.raw(a.from),
        y = this.raw(a.to);
      if (x.locked || y.locked) throw Error('记忆已锁定');
      const e = checkEdge(a, new Set([x.id, y.id]));
      if (e.type === 'supersedes') throw Error('请用替代操作建立新旧关系');
      db.prepare(
        action === 'link'
          ? 'INSERT OR IGNORE INTO edges VALUES(?,?,?)'
          : 'DELETE FROM edges WHERE src=? AND dst=? AND type=?'
      ).run(e.from, e.to, e.type);
      return e;
    }
    const old = action === 'create' ? null : this.raw(a.id);
    if (old?.locked && !(admin && action === 'update' && a.locked === false))
      throw Error('记忆已锁定，请先在面板解锁');
    if (action === 'restoreVersion') {
      const prior = Number.isSafeInteger(a.index) && this.run('history', a)[a.index];
      if (!prior) throw Error('版本不存在');
      // Revert content, not usage counters, protections or supersession state.
      const restored = { ...old, updatedAt: now };
      for (const field of [
        'title',
        'content',
        'summary',
        'mood',
        'tags',
        'subject',
        'kind',
        'tier',
        'occurredAt',
        'expiresAt',
        'evidence',
        'confidence',
      ])
        restored[field] = prior[field];
      for (const flag of ['sensitive', 'localOnly', 'suppressed']) restored[flag] ||= prior[flag];
      const dup = findDuplicate(db, restored);
      if (dup) throw Error('记忆重复：' + dup.id);
      return this.save(restored, old);
    }
    if (action === 'purge') {
      db.prepare('DELETE FROM memories WHERE id=?').run(old.id);
      return { deleted: old.id };
    }
    const fresh = !old || action === 'supersede';
    const m = fresh
      ? {
          id: id('M'),
          status: 'active',
          kind: old?.kind ?? 'experience',
          tier: old?.tier ?? 'normal',
          content: '',
          source: admin ? '手动录入' : '模型主动',
          tags: old?.tags ?? [],
          subject: old?.subject ?? 'self',
          confidence: 0.6,
          createdAt: now,
          occurredAt: now,
          confirmedAt: 0,
          confirmCount: 0,
          recallCount: 0,
          lastRecall: 0,
          archivedAt: 0,
          expiresAt: 0,
          ...Object.fromEntries(flags.map((k) => [k, false])),
          localOnly: old?.localOnly ?? false,
          sensitive: old?.sensitive ?? false,
          suppressed: old?.suppressed ?? false,
        }
      : { ...old };
    m.updatedAt = now;
    switch (action) {
      case 'create':
      case 'update':
      case 'supersede': {
        if (a.content !== undefined && a.content !== old?.content) {
          m.summary = '';
          if (!old || old.title === old.content.slice(0, 40)) m.title = '';
        }
        for (const key of [
          'title',
          'content',
          'summary',
          'kind',
          'tier',
          'tags',
          'subject',
          'mood',
          'evidence',
          'provider',
          'occurredAt',
          'expiresAt',
          'confidence',
          'sensitive',
          'localOnly',
          'suppressed',
          ...(admin ? ['pinned', 'locked', 'source'] : []),
        ]) {
          if (a[key] !== undefined) {
            if (!admin && m[key] === true && a[key] === false) throw Error('模型不能撤销保护');
            m[key] = a[key];
          }
        }
        if (fresh && !admin && a.source) m.source = a.source;
        if (['candidate', 'conflict'].includes(a.status)) m.status = a.status;
        if (admin && a.status === 'active' && ['candidate', 'conflict'].includes(m.status))
          m.status = 'active';
        const norm = canonical(str(m.content, 16000));
        if (!norm) throw Error('请填写记忆正文');
        pick(m.subject, subjects);
        const dup = findDuplicate(db, m, norm);
        if (dup) {
          if (action === 'create') return { ...this.view(dup), duplicate: true };
          throw Error('记忆重复：' + dup.id);
        }
        break;
      }
      case 'supplement':
        m.content += '\n' + str(a.content, 16000);
        m.summary = a.summary ?? m.content.slice(0, 300);
        break;
      case 'confirm': {
        if (['superseded', 'archived'].includes(m.status)) throw Error('不能直接强化已归档或被替代记忆');
        const evidence = str(a.evidence ?? '', 2000);
        if (!evidence) throw Error('请提供独立确认依据');
        if (
          [old, ...readRows(db, 'SELECT data FROM revisions WHERE id=?', m.id)].some(
            (v) => v.lastEvidence === evidence || v.evidence === evidence
          )
        )
          throw Error('此依据已使用');
        m.lastEvidence = evidence;
        m.confirmedAt = now;
        m.confirmCount++;
        m.status = 'active';
        m.confidence = Math.min(1, m.confidence + 0.1);
        break;
      }
      case 'archive':
        if (m.status !== 'archived') {
          m.previous = m.status;
          m.status = 'archived';
          m.archivedAt = now;
        }
        break;
      case 'restore':
        if (m.status !== 'archived') throw Error('仅能恢复已归档记忆');
        m.status = m.previous || 'active';
        delete m.previous;
        m.archivedAt = 0;
        m.restoredAt = now;
        break;
      case 'suppress':
        m.suppressed = true;
        break;
      case 'complete':
      case 'cancel':
        if (m.kind !== 'commitment') throw Error('不是约定事项');
        m.done = true;
        if (action === 'cancel') {
          m.status = 'archived';
          m.archivedAt = now;
        }
        break;
      default:
        throw Error('不支持的记忆操作');
    }
    const result = this.save(m, fresh ? null : old);
    if (action === 'supersede') {
      if (old.status !== 'active') throw Error('仅能替代当前有效条目');
      this.save({ ...old, status: 'superseded', updatedAt: now }, old);
      db.prepare('INSERT INTO edges VALUES(?,?,?)').run(m.id, old.id, 'supersedes');
    }
    return result;
  }
  load({ data, preview }, replace) {
    if (
      data?.format !== 'shiyi-2' ||
      ![data.rows, data.edges, data.versions, data.ownerSuggestions].every(Array.isArray)
    )
      throw Error('仅支持织忆新版备份格式');
    const owner = { ...emptyOwner(), ...cleanOwnerPatch(data.owner) },
      suggestions = data.ownerSuggestions.map(cleanSuggestion);
    const rows = data.rows.map(clean),
      versions = data.versions.map(clean),
      mids = new Set(rows.map((m) => m.id));
    if (
      mids.size !== rows.length ||
      new Set(suggestions.map((s) => s.id)).size !== suggestions.length ||
      versions.some((v) => !mids.has(v.id))
    )
      throw Error('备份包含重复或无效引用');
    const edges = data.edges.map((e) => checkEdge(e, mids));
    const existing = new Map(
      (replace ? [] : readRows(this.db, 'SELECT data FROM memories')).map((m) => [m.id, m])
    );
    const current = replace ? emptyOwner() : this.owner();
    const knownSuggestions = new Set(replace ? [] : this.ownerSuggestions().map((s) => s.id));
    const insertSuggestions = suggestions.filter((s) => !knownSuggestions.has(s.id));
    const merged = Object.fromEntries(ownerFields.map((k) => [k, current[k] || owner[k]]));
    const insert = rows.filter((m) => !existing.has(m.id));
    // Reuse a local endpoint only if it still represents the same memory.
    const conflicting = new Set(
      rows
        .filter((m) => {
          const local = existing.get(m.id);
          return (
            local && (local.content !== m.content || local.kind !== m.kind || local.subject !== m.subject)
          );
        })
        .map((m) => m.id)
    );
    const seenEdges = new Set((replace ? [] : this.edges()).map(edgeKey)),
      insertEdges = [];
    let duplicateEdges = 0,
      skippedEdges = 0;
    for (const e of edges) {
      if (conflicting.has(e.from) || conflicting.has(e.to)) {
        skippedEdges++;
        continue;
      }
      const key = edgeKey(e);
      if (seenEdges.has(key)) {
        duplicateEdges++;
        continue;
      }
      seenEdges.add(key);
      insertEdges.push(e);
    }
    if (!preview) {
      if (replace) this.db.exec('DELETE FROM memories;DELETE FROM owner_suggestions');
      this.setOwner(merged);
      for (const s of insertSuggestions)
        this.db.prepare('INSERT INTO owner_suggestions VALUES(?,?)').run(s.id, JSON.stringify(s));
      for (const m of insert) this.save(m);
      for (const v of versions)
        if (!existing.has(v.id))
          this.db.prepare('INSERT INTO revisions VALUES(?,?)').run(v.id, JSON.stringify(v));
      for (const e of insertEdges)
        this.db.prepare('INSERT INTO edges VALUES(?,?,?)').run(e.from, e.to, e.type);
    }
    return {
      added: insert.length,
      skipped: rows.length - insert.length,
      addedEdges: insertEdges.length,
      duplicateEdges,
      skippedEdges,
      ownerFields: ownerFields.filter((k) => merged[k] !== current[k]).length,
      ownerSuggestions: insertSuggestions.length,
      preview: !!preview,
    };
  }
}
