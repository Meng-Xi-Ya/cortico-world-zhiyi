import { randomUUID } from 'node:crypto';
import { kinds } from './config.js';
import { allowed } from './permissions.js';
import { DAY, beijingDay } from './time.js';
import { compact as canonical, conflict, features } from './similarity.js';

export { DAY };
export const tiers = Object.freeze(['normal', 'important', 'precious']);
export const active = (m) => ['active', 'fuzzy'].includes(m.status);
export const unprotected = (m) => !m.sensitive && !m.localOnly && !m.suppressed;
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
const flags = ['locked', 'pinned', 'sensitive', 'localOnly', 'suppressed', 'done'];
const statuses = ['active', 'candidate', 'conflict', 'superseded', 'archived'];
const edgeTypes = ['related', 'cause', 'next', 'supersedes', 'conflict', 'supports'];
const eventRelations = ['supplement', 'conflict'];
const uncheckedSource = '未核实补记';
const backfillLimit = 0.5;
const versionId = /^[a-f0-9]{32}$/;
const newVersion = () => randomUUID().replaceAll('-', '');
const editedAt = (old, now) => Math.min(8640000000000000, Math.max(now, old.updatedAt + 1));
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
export function memoryText(input) {
  const content = str(input.content ?? '', 16000);
  if (!content) throw Error('记忆正文不能为空');
  return { content, title: str(input.title ?? '', 256) || content.slice(0, 40),
    summary: str(input.summary ?? '', 1200) || content.slice(0, 300) };
}
function clean(input) {
  const m = memoryText(input);
  for (const [k, max] of Object.entries({
    mood: 64,
    source: 256,
    evidence: 2000,
    provider: 128,
  }))
    m[k] = str(input[k] ?? '', max);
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
  if (input.historicalEntry === true) m.historicalEntry = true;
  if (input.confirmationStale === true) m.confirmationStale = true;
  if (input.backfill !== undefined && typeof input.backfill !== 'boolean') throw Error('补记标记无效');
  if (input.backfill === true || m.source === uncheckedSource) {
    if (
      input.backfill !== true ||
      m.source !== uncheckedSource ||
      !(m.status === 'candidate' || (m.status === 'archived' && m.previous === 'candidate')) ||
      m.pinned || m.evidence || m.lastEvidence || m.provider || m.confirmedAt || m.confirmCount ||
      m.confidence > backfillLimit
    ) throw Error('未核实补记不能包含正式状态、置顶或核验证据');
    m.backfill = true;
  }
  if (input.eventRoot !== undefined || input.eventRelation !== undefined || input.eventVersion !== undefined) {
    if (!validId(input.eventRoot, 'M') || input.eventRoot === m.id) throw Error('无效的同事件主条');
    m.eventRoot = input.eventRoot;
    m.eventRelation = pick(input.eventRelation, eventRelations);
    if (input.eventVersion !== undefined) {
      if (typeof input.eventVersion !== 'string' || !versionId.test(input.eventVersion))
        throw Error('无效的同事件版本');
      m.eventVersion = input.eventVersion;
    }
  }
  return m;
}
function checkEdge(e, ids) {
  if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) throw Error('无效的关联端点');
  const out = { from: e.from, to: e.to, type: pick(e.type, edgeTypes) };
  if (e.reason !== undefined || e.source !== undefined || e.jobId !== undefined || e.createdAt !== undefined) {
    out.reason = str(e.reason ?? '', 300);
    out.source = str(e.source ?? '', 128);
    out.jobId = str(e.jobId ?? '', 64);
    out.createdAt = stamp(e.createdAt ?? 0);
  }
  return out;
}
const edgeKey = (e) => `${e.from}:${e.to}:${e.type}`;
function nextGraph(edges) {
  const graph = new Map();
  const add = ({ from, to, type }) => {
    if (type !== 'next') return;
    if (!graph.has(from)) graph.set(from, []);
    graph.get(from).push(to);
  };
  for (const e of edges) add(e);
  return {
    add,
    loops({ from, to, type }) {
      if (type !== 'next') return false;
      const pending = [to], seen = new Set();
      while (pending.length) {
        const key = pending.pop();
        if (key === from) return true;
        if (seen.has(key)) continue;
        seen.add(key);
        for (const endpoint of graph.get(key) ?? []) pending.push(endpoint);
      }
      return false;
    },
  };
}
// A grouped child keeps all of its source fields and status. Only these three
// metadata fields are owned by the reversible group operation.
function withoutEvent({ eventRoot, eventRelation, eventVersion, ...m }) {
  return m;
}
function sameEventChild(m, root, relation) {
  return { ...m, eventRoot: root.id, eventRelation: relation, eventVersion: newVersion() };
}
function updatableEventMember(store, m) {
  return !m.locked && (active(store.view(m)) || m.status === 'conflict' || (m.backfill && m.status === 'candidate'));
}
function requireEventRoot(store, root, childId) {
  if (root.id === childId) throw Error('不能把记忆合并到自身');
  if (root.eventRoot) throw Error('同事件子条不能作为主条，请先撤销原归属');
  if (!updatableEventMember(store, root)) throw Error('同事件主条已锁定或当前不可用');
}
function relationPair(from, to) {
  if (!validId(from, 'M') || !validId(to, 'M') || from === to) throw Error('无效的关联端点');
  return from < to ? { from, to } : { from: to, to: from };
}
const eventDay = row => row.occurredAt > 0 && row.occurredAt !== row.createdAt ? beijingDay(row.occurredAt) : null;
export function differentDays(a, b) {
  const first = eventDay(a), second = eventDay(b);
  return first !== null && second !== null && first !== second;
}
function findDuplicate(db, m, norm = canonical(m.content)) {
  let facts;
  const rows = db.prepare('SELECT data FROM memories WHERE canonical=? AND id<>?');
  for (const { data } of rows.iterate(norm, m.id)) {
    const x = JSON.parse(data);
    if (x.kind !== m.kind || x.subject !== m.subject) continue;
    if ((m.historicalEntry || m.backfill) && differentDays(m, x)) continue;
    // The legacy index discards punctuation, including decimal points and signs.
    facts ??= features(m, norm, false);
    if (conflict(facts, features(x, norm, false), 1)) continue;
    return x;
  }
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
      CREATE TABLE IF NOT EXISTS edge_versions(
        src TEXT,dst TEXT,type TEXT,version TEXT NOT NULL,PRIMARY KEY(src,dst,type),
        FOREIGN KEY(src,dst,type) REFERENCES edges ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS edge_versions_dst ON edge_versions(dst);
      CREATE TABLE IF NOT EXISTS edge_meta(
        src TEXT,dst TEXT,type TEXT,reason TEXT NOT NULL DEFAULT '',source TEXT NOT NULL DEFAULT '',
        jobId TEXT NOT NULL DEFAULT '',createdAt INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(src,dst,type),
        FOREIGN KEY(src,dst,type) REFERENCES edges ON DELETE CASCADE);
      CREATE TRIGGER IF NOT EXISTS edge_version_insert AFTER INSERT ON edges BEGIN
        INSERT INTO edge_versions VALUES(new.src,new.dst,new.type,lower(hex(randomblob(16)))); END;
      INSERT OR IGNORE INTO edge_versions SELECT src,dst,type,lower(hex(randomblob(16))) FROM edges;
      CREATE TABLE IF NOT EXISTS relation_ignored(
        src TEXT REFERENCES memories ON DELETE CASCADE,dst TEXT REFERENCES memories ON DELETE CASCADE,
        PRIMARY KEY(src,dst));
      CREATE INDEX IF NOT EXISTS memory_event_idx ON memories(json_extract(data,'$.eventRoot'));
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
  edges(endpoint) {
    const filter = endpoint === undefined ? '' : 'WHERE v.src=? OR v.dst=? ORDER BY v.rowid';
    return this.db.prepare(
      `SELECT v.src AS "from",v.dst AS "to",v.type,v.version,
        m.reason,m.source,m.jobId,m.createdAt
       FROM edge_versions v
       LEFT JOIN edge_meta m ON m.src=v.src AND m.dst=v.dst AND m.type=v.type ${filter}`
    ).all(...(endpoint === undefined ? [] : [endpoint, endpoint])).map(({ reason, source, jobId, createdAt, ...edge }) => ({
      ...edge,
      ...(reason ? { reason } : {}),
      ...(source ? { source } : {}),
      ...(jobId ? { jobId } : {}),
      ...(createdAt ? { createdAt } : {}),
    }));
  }
  neighbors(id) {
    this.raw(id);
    const edges = this.edges(id);
    const ids = [...new Set(edges.map(e => e.from === id ? e.to : e.from))];
    const now = Date.now();
    const rows = readRows(this.db, 'SELECT data FROM memories WHERE id IN (SELECT value FROM json_each(?))',
      JSON.stringify(ids));
    const targets = new Map(rows.map(row => [row.id, this.view(row, now)]));
    return edges.map(edge => ({ ...edge, target: targets.get(edge.from === id ? edge.to : edge.from) }));
  }
  *memoriesByRow() {
    const now = Date.now();
    const query = this.db.prepare('SELECT data FROM memories ORDER BY rowid DESC');
    for (const row of query.iterate()) yield this.view(JSON.parse(row.data), now);
  }
  ignoredRelations() {
    return this.db.prepare('SELECT src AS "from",dst AS "to" FROM relation_ignored ORDER BY src,dst').all();
  }
  ignoreRelation(from, to) {
    const e = relationPair(from, to);
    this.db.prepare('INSERT OR IGNORE INTO relation_ignored VALUES(?,?)').run(e.from, e.to);
    return e;
  }
  eventChildren(id) {
    return readRows(
      this.db, "SELECT data FROM memories WHERE json_extract(data,'$.eventRoot')=? ORDER BY rowid", id
    );
  }
  eventDetails(id) {
    const row = this.raw(id), root = row.eventRoot ? this.raw(row.eventRoot) : row;
    return { id: root.id, items: [root, ...this.eventChildren(root.id)].map((m) => this.view(m)) };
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
    // A same-millisecond edit must not inherit confirmation of the previous wording.
    if (old?.confirmedAt && row.confirmCount === old.confirmCount &&
        ['title', 'content', 'summary', 'subject', 'kind', 'occurredAt'].some(k => row[k] !== old[k]))
      row.confirmationStale = true;
    if (old) db.prepare('INSERT INTO revisions VALUES(?,?)').run(old.id, JSON.stringify(old));
    db.prepare(
      'INSERT INTO memories VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,canonical=excluded.canonical'
    ).run(row.id, JSON.stringify(row), canonical(row.content));
    return this.view(row);
  }
  exactForWrite(input, norm) {
    return findDuplicate(this.db, { ...input, id: '', historicalEntry: true }, norm);
  }
  run(action, a = {}, admin = false) {
    if (
      [
        'export',
        'import',
        'replace',
        'purge',
        'restoreVersion',
        'confirmBackfill',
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
    if (action === 'export') {
      const ignored = this.ignoredRelations();
      return {
        format: 'shiyi-2',
        exportedAt: Date.now(),
        owner: this.owner(),
        ownerSuggestions: this.ownerSuggestions().reverse(),
        rows: readRows(this.db, 'SELECT data FROM memories'),
        edges: this.edges().map(({ from, to, type, reason, source, jobId, createdAt }) => ({
          from, to, type,
          ...(reason ? { reason } : {}),
          ...(source ? { source } : {}),
          ...(jobId ? { jobId } : {}),
          ...(createdAt ? { createdAt } : {}),
        })),
        versions: readRows(this.db, 'SELECT data FROM revisions ORDER BY rowid'),
        ...(ignored.length ? { ignoredRelations: ignored } : {}),
      };
    }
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
      const get = db.prepare('SELECT version FROM edge_versions WHERE src=? AND dst=? AND type=?');
      const key = [e.from, e.to, e.type], version = get.get(...key)?.version;
      const meta = db.prepare('SELECT reason,source,jobId,createdAt FROM edge_meta WHERE src=? AND dst=? AND type=?');
      if (action === 'unlink') {
        if (a.version !== undefined && (!version || a.version !== version)) throw Error('关联已变更，请刷新后撤销');
        const info = meta.get(...key);
        db.prepare('DELETE FROM edges WHERE src=? AND dst=? AND type=?').run(...key);
        if (admin && info?.jobId) {
          const pair = relationPair(e.from, e.to);
          db.prepare('INSERT OR IGNORE INTO relation_ignored VALUES(?,?)').run(pair.from, pair.to);
        }
        return { ...e, ...(version ? { version } : {}), ...(admin && info?.jobId ? { ignored: true } : {}) };
      }
      // Idempotent retry for the same organize job link must not duplicate or consume quota.
      if (a.meta?.jobId && version) {
        const info = meta.get(...key);
        if (info?.jobId === a.meta.jobId) {
          return { ...e, version, alreadyLinked: true, ...(info.reason ? { reason: info.reason } : {}) };
        }
      }
      // A recommendation was generated only for an unlinked pair. Do not
      // hand out an undo for a relationship someone else made after that scan.
      if (a.requireNew === true && db.prepare(
        'SELECT 1 FROM edges WHERE (src=? AND dst=?) OR (src=? AND dst=?) LIMIT 1'
      ).get(e.from, e.to, e.to, e.from))
        throw Error('关联已存在，请刷新');
      if (version) {
        if (a.requireNewEdge === true) throw Error('这条关联已存在。');
        return { ...e, version };
      }
      if (e.type === 'next' && nextGraph(this.edges()).loops(e)) throw Error('后续关联不能形成循环');
      db.prepare('INSERT INTO edges VALUES(?,?,?)').run(...key);
      if (a.meta) {
        const reason = str(a.meta.reason ?? '', 300),
          source = str(a.meta.source ?? '', 128),
          jobId = str(a.meta.jobId ?? '', 64),
          createdAt = stamp(a.meta.createdAt ?? now);
        db.prepare('INSERT OR REPLACE INTO edge_meta VALUES(?,?,?,?,?,?,?)')
          .run(...key, reason, source, jobId, createdAt);
      }
      return {
        ...e,
        version: get.get(...key).version,
        ...(a.meta?.reason ? { reason: str(a.meta.reason, 300) } : {}),
      };
    }
    if (action === 'mergeEvent' || action === 'unmergeEvent') {
      const root = this.raw(a.id), child = this.raw(a.to);
      if (root.locked || child.locked) throw Error('记忆已锁定，请先在面板解锁');
      if (action === 'unmergeEvent') {
        if (child.eventRoot !== root.id || (a.version !== undefined && a.version !== child.eventVersion))
          throw Error('同事件归属已变更，请刷新后撤销');
        this.save(withoutEvent(child), child);
        return { id: root.id, to: child.id };
      }
      requireEventRoot(this, root, child.id);
      if (!updatableEventMember(this, child)) throw Error('同事件子条当前不可用');
      if (child.eventRoot) throw Error('子条已在同事件组内，请先撤销原归属');
      if (this.eventChildren(child.id).length) throw Error('另一个同事件主条不能直接作为子条');
      const relation = pick(a.relation === undefined ? 'supplement' : a.relation, eventRelations);
      const next = this.save(sameEventChild(child, root, relation), child);
      return { id: root.id, to: child.id, relation, version: next.eventVersion };
    }
    const old = action === 'create' ? null : this.raw(a.id);
    if (old?.locked && !(admin && action === 'update' && a.locked === false))
      throw Error('记忆已锁定，请先在面板解锁');
    if (action === 'restoreVersion') {
      const prior = Number.isSafeInteger(a.index) && this.run('history', a)[a.index];
      if (!prior) throw Error('版本不存在');
      if (prior.backfill && !old.backfill) throw Error('不能把未核实版本恢复为正式记忆，请保留它作为历史');
      // Revert content, not usage counters, protections or supersession state.
      const restored = { ...old, updatedAt: old.backfill ? editedAt(old, now) : now };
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
      if (old.backfill) {
        restored.evidence = '';
        restored.confidence = Math.min(backfillLimit, restored.confidence);
      }
      const dup = findDuplicate(db, restored);
      if (dup) throw Error('记忆重复：' + dup.id);
      return this.save(restored, old);
    }
    if (action === 'purge') {
      for (const child of this.eventChildren(old.id)) this.save(withoutEvent(child), child);
      db.prepare('DELETE FROM memories WHERE id=?').run(old.id);
      return { deleted: old.id };
    }
    if (action === 'confirmBackfill' || action === 'verifyBackfill') {
      if (!old.backfill || old.status !== 'candidate') throw Error('只有当前未核实补记可以确认');
      if (a.expectedUpdatedAt !== undefined && a.expectedUpdatedAt !== old.updatedAt)
        throw Error('补记已改动，请刷新后确认');
      const next = { ...old, status: 'active', updatedAt: now, confirmedAt: now };
      delete next.backfill;
      delete next.confirmationStale;
      if (action === 'confirmBackfill') {
        next.source = '主人面板确认的补记';
      } else {
        const evidence = str(a.evidence ?? '', 2000);
        if (!evidence) throw Error('补记核实需要新的可信原话');
        const histories = [old, ...this.run('history', { id: old.id })];
        if (histories.some((m) => m.lastEvidence === evidence || m.evidence === evidence))
          throw Error('此依据已使用');
        next.summary = '';
        next.title = '';
        for (const key of ['content', 'title', 'summary', 'occurredAt', 'provider'])
          if (a[key] !== undefined) next[key] = a[key];
        next.source = '可信原话核实的补记';
        if (a.eventKey !== undefined) {
          const match = typeof a.eventKey === 'string' && /^(console|desktop-pet):([1-9]\d{0,15})$/.exec(a.eventKey);
          if (!match || match[1] !== next.provider || !Number.isSafeInteger(Number(match[2])))
            throw Error('补记核实的原话来源无效');
          next.source += ' · ' + a.eventKey;
        }
        next.evidence = evidence;
        next.mood = '';
        next.tags = [];
        next.confirmCount++;
        next.confidence = Math.min(1, next.confidence + 0.1);
      }
      const norm = canonical(str(next.content, 16000));
      if (!norm) throw Error('请填写记忆正文');
      const dup = findDuplicate(db, next, norm);
      if (dup) throw Error('记忆重复：' + dup.id);
      return this.save(next, old);
    }
    if (old?.backfill && ['confirm', 'supersede', 'complete', 'cancel'].includes(action))
      throw Error('未核实补记需要主人确认或可信的新原话，不能执行此操作');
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
    m.updatedAt = old?.backfill ? editedAt(old, now) : now;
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
        if (action === 'create' && (a.backfill === true || (!admin && a.historicalEntry === true)))
          m.historicalEntry = true;
        if ((action === 'create' && a.backfill === true) || old?.backfill) {
          m.backfill = true;
          m.source = uncheckedSource;
          m.pinned = false;
          m.evidence = '';
          m.provider = '';
          if (Number.isFinite(m.confidence)) m.confidence = Math.min(backfillLimit, m.confidence);
          if (action === 'create') {
            m.status = 'candidate';
            m.occurredAt = a.occurredAt ?? 0;
          }
        } else {
          if (['candidate', 'conflict'].includes(a.status)) m.status = a.status;
          if (admin && a.status === 'active' && ['candidate', 'conflict'].includes(m.status))
            m.status = 'active';
        }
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
        // A single summary and vector represent the whole note. Appending can only tighten protection.
        m.sensitive ||= a.sensitive === true;
        m.localOnly ||= m.sensitive || a.localOnly === true;
        m.suppressed ||= a.suppressed === true;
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
        delete m.confirmationStale;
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
    let final = m;
    if (action === 'create' && !admin && (a.eventRoot !== undefined || a.eventRelation !== undefined)) {
      const root = this.raw(a.eventRoot);
      requireEventRoot(this, root, m.id);
      if (!updatableEventMember(this, m)) throw Error('同事件子条当前不可用');
      const relation = pick(a.eventRelation === undefined ? 'supplement' : a.eventRelation, eventRelations);
      final = sameEventChild(m, root, relation);
    }
    const result = this.save(final, fresh ? null : old);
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
      byId = new Map(rows.map((m) => [m.id, m])),
      mids = new Set(byId.keys());
    if (
      mids.size !== rows.length ||
      new Set(suggestions.map((s) => s.id)).size !== suggestions.length ||
      versions.some((v) => !mids.has(v.id))
    )
      throw Error('备份包含重复或无效引用');
    if (rows.some((m) => m.eventRoot && (!byId.has(m.eventRoot) || byId.get(m.eventRoot).eventRoot)))
      throw Error('备份包含无效或嵌套的同事件归属');
    const edges = data.edges.map((e) => checkEdge(e, mids));
    if (data.ignoredRelations !== undefined && !Array.isArray(data.ignoredRelations))
      throw Error('备份中的已忽略关联无效');
    const ignored = (data.ignoredRelations ?? []).map((pair) => {
      if (!mids.has(pair?.from) || !mids.has(pair?.to)) throw Error('备份中的已忽略关联端点无效');
      return relationPair(pair.from, pair.to);
    });
    const existing = new Map(
      (replace ? [] : readRows(this.db, 'SELECT data FROM memories')).map((m) => [m.id, m])
    );
    const current = replace ? emptyOwner() : this.owner();
    const knownSuggestions = new Set(replace ? [] : this.ownerSuggestions().map((s) => s.id));
    const insertSuggestions = suggestions.filter((s) => !knownSuggestions.has(s.id));
    const merged = Object.fromEntries(ownerFields.map((k) => [k, current[k] || owner[k]]));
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
    let skippedEventLinks = 0;
    const insert = rows.filter((m) => !existing.has(m.id)).map((m) => {
      if (!m.eventRoot) return m;
      const localRoot = existing.get(m.eventRoot), originalRoot = byId.get(m.eventRoot);
      // Do not attach imported children to a locally edited or re-grouped root.
      if (
        conflicting.has(m.eventRoot) || localRoot?.eventRoot ||
        (localRoot && !!localRoot.backfill !== !!originalRoot.backfill)
      ) {
        skippedEventLinks++;
        return withoutEvent(m);
      }
      return sameEventChild(m, originalRoot, m.eventRelation);
    });
    const localEdges = replace ? [] : this.edges(), seenEdges = new Set(localEdges.map(edgeKey));
    const graph = nextGraph(localEdges), insertEdges = [];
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
      if (graph.loops(e)) {
        skippedEdges++;
        continue;
      }
      graph.add(e);
      seenEdges.add(key);
      insertEdges.push(e);
    }
    const knownIgnored = new Set((replace ? [] : this.ignoredRelations()).map(({ from, to }) => `${from}/${to}`));
    const insertIgnored = ignored.filter(({ from, to }) => {
      if (conflicting.has(from) || conflicting.has(to) || knownIgnored.has(`${from}/${to}`)) return false;
      knownIgnored.add(`${from}/${to}`);
      return true;
    });
    if (!preview) {
      if (replace) this.db.exec('DELETE FROM memories;DELETE FROM owner_suggestions');
      this.setOwner(merged);
      for (const s of insertSuggestions)
        this.db.prepare('INSERT INTO owner_suggestions VALUES(?,?)').run(s.id, JSON.stringify(s));
      for (const m of insert) this.save(m);
      for (const v of versions)
        if (!existing.has(v.id))
          this.db.prepare('INSERT INTO revisions VALUES(?,?)').run(v.id, JSON.stringify(v));
      for (const e of insertEdges) {
        this.db.prepare('INSERT INTO edges VALUES(?,?,?)').run(e.from, e.to, e.type);
        if (e.reason || e.source || e.jobId || e.createdAt) {
          this.db.prepare('INSERT OR REPLACE INTO edge_meta VALUES(?,?,?,?,?,?,?)')
            .run(e.from, e.to, e.type, e.reason ?? '', e.source ?? '', e.jobId ?? '', e.createdAt ?? 0);
        }
      }
      for (const e of insertIgnored) this.ignoreRelation(e.from, e.to);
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
      ...(skippedEventLinks ? { skippedEventLinks } : {}),
      ...(insertIgnored.length ? { ignoredRelations: insertIgnored.length } : {}),
    };
  }
}
