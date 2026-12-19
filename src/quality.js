import { createHash, randomUUID } from 'node:crypto';
import { active, transaction } from './store.js';
import { THRESHOLD, conflict, features, normalize, pairKey, scanPairs, similarity } from './similarity.js';
import { runScan, scanGuard } from './scan.js';

const FINDINGS = 50,
  NEAR_ROWS = 500,
  HISTORY_PAGE = 25,
  PREVIEW_MS = 10 * 60_000;
const indexed = (m) => !['superseded', 'archived'].includes(m.status);
const relationsKey = (e) => `${e.from}/${e.to}/${e.type}`;
const sha = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const fingerprint = ({ lastRecall, recallCount, ...row }) => sha(row);
const undoFingerprint = ({ lastRecall, recallCount, locked, updatedAt, ...row }) => sha(row);
const memId = /^M[0-9a-f]{16}$/;
const tokenId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const tierRank = { normal: 0, important: 1, precious: 2 };
const labels = { pinned: '置顶', sensitive: '敏感', localOnly: '仅本地', suppressed: '禁止自动召回' };
const brief = ({
  id,
  title,
  subject,
  kind,
  tier,
  status,
  source,
  provider,
  occurredAt,
  confidence,
  locked,
  pinned,
  sensitive,
  localOnly,
  suppressed,
  done,
}) => ({
  id,
  title,
  subject,
  kind,
  tier,
  status,
  source,
  provider,
  occurredAt,
  confidence,
  locked,
  pinned,
  sensitive,
  localOnly,
  suppressed,
  done,
});

function attribution(m) {
  const text = normalize(m.content.trim());
  if (/^(?:我(?:和|与)主人|主人(?:和|与)我|我们俩|我们两人|双方)/u.test(text)) return 'shared';
  if (/^(?:主人|用户)(?:[的在于会曾已说提想喜不习经总确有最只打需希将从把要、，\s]|$)/u.test(text))
    return 'owner';
  if (/^(?:自己|我自己|我本人)(?:[的在于会曾已说提想喜不习经总确有最只打需希将从把要、，\s]|$)/u.test(text))
    return 'self';
  return '';
}
function mergeBlock(keep, dup, pairEdges = []) {
  if (keep.subject !== dup.subject || keep.kind !== dup.kind) return '主体或记忆类型不同，不能归并。';
  if (keep.locked || dup.locked) return '条目已锁定；需先在记忆库解锁。';
  if (!active(keep) || !active(dup)) return '只可归并当前有效的条目；请先处理状态。';
  if (keep.kind === 'commitment' && keep.done !== dup.done) return '约定的完成状态不同，不能归并。';
  if (pairEdges.some((e) => e.type === 'conflict' || e.type === 'supersedes'))
    return '两条记忆有现存矛盾或替代关系，不能归并。';
  if (tierRank[keep.tier] < tierRank[dup.tier]) return '主条目等级较低，请选择等级较高的条目作为主条目。';
  const removed = Object.keys(labels).filter((k) => dup[k] && !keep[k]);
  if (removed.length)
    return `主条目缺少保护：${removed.map((k) => labels[k]).join('、')}。请交换主条目或先核对保护设置。`;
  return '';
}

function qualityReport(rows, edges, full, offset) {
  const selected = rows.filter(indexed),
    byId = new Map(selected.map((m) => [m.id, m]));
  const nearScanned = full ? selected.length : Math.min(selected.length, NEAR_ROWS);
  const report = {
    scanned: selected.length,
    nearScanned,
    complete: nearScanned === selected.length,
    truncated: false,
    offset,
    pageSize: FINDINGS,
    next: null,
    totals: { duplicates: 0, conflicts: 0, attribution: 0, sources: 0 },
    duplicates: [],
    conflicts: [],
    attribution: [],
    sources: [],
  };
  const push = (group, detail) => {
    if (report.totals[group]++ < FINDINGS) report[group].push(detail);
    else report.truncated = true;
  };
  const pairEdges = new Map();
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to) || !['supersedes', 'conflict'].includes(e.type)) continue;
    const key = pairKey(e.from, e.to),
      list = pairEdges.get(key) ?? [];
    if (e.type === 'conflict' && !list.some((x) => x.type === 'conflict')) {
      push('conflicts', {
        rows: [brief(byId.get(e.from)), brief(byId.get(e.to))],
        reason: '两条记忆已被标记为矛盾。',
        explicit: true,
      });
    }
    list.push(e);
    pairEdges.set(key, list);
  }
  function row(m) {
    const expected = attribution(m),
      missing = [];
    if (expected && expected !== m.subject)
      push('attribution', {
        rows: [brief(m)],
        expected,
        reason: '正文开头指向另一主体，请结合说话人和上下文核对。',
      });
    if (!m.source?.trim()) missing.push('未标注来源');
    if (!m.evidence?.trim() && !m.lastEvidence?.trim()) missing.push('没有记录证据摘录');
    if (missing.length) push('sources', { rows: [brief(m)], reason: missing.join('；') });
    if (m.status === 'conflict')
      push('conflicts', { rows: [brief(m)], reason: '条目当前处于冲突状态。', explicit: true });
  }

  function duplicate(a, b, score, exact) {
    const position = report.totals.duplicates++;
    if (position < offset || position >= offset + FINDINGS) {
      report.truncated = true;
      if (position >= offset + FINDINGS) report.next = offset + FINDINGS;
      return;
    }
    const link = pairEdges.get(pairKey(a.id, b.id)) ?? [];
    const rank = (m) =>
      Number(m.pinned) +
      Number(m.localOnly) +
      Number(m.sensitive) +
      Number(m.suppressed) +
      tierRank[m.tier] * 5;
    const order = rank(a) > rank(b) ? [a, b] : [b, a];
    if (mergeBlock(...order, link) && !mergeBlock(order[1], order[0], link)) order.reverse();
    report.duplicates.push({
      rows: order.map(brief),
      score,
      blocked: mergeBlock(...order, link),
      reason: exact ? '规范化后全文相同。' : '文本片段相似，可能存在独有细节，请比较全文。',
    });
  }
  const steps = scanPairs(selected, nearScanned, edges, {
    row,
    duplicate,
    attribution(a, b) {
      push('attribution', {
        rows: [brief(a), brief(b)],
        reason: '相同正文被分配给不同主体；可能是有意分别记录，请核对。',
      });
    },
    conflict(a, b, reason) {
      if (report.totals.conflicts >= FINDINGS) {
        report.totals.conflicts++;
        report.truncated = true;
        return;
      }
      push('conflicts', { rows: [brief(a), brief(b)], reason, explicit: false });
    },
  });
  return { steps, report };
}

export function analyzeQuality(rows, edges, { full = false, offset = 0 } = {}) {
  const { steps, report } = qualityReport(rows, edges, full, offset);
  for (const _ of steps) { /* Synchronous callers consume the quick check in one turn. */ }
  return report;
}

export class Quality {
  constructor(store) {
    this.store = store;
    this.db = store.db;
    this.previews = new Map();
    // The primary can later expire or be purged. Only loss of the original being
    // restored removes this log; retaining an ID is enough to undo without a primary.
    this.db.exec(`CREATE TABLE IF NOT EXISTS quality_merges(
      id TEXT PRIMARY KEY,keep_id TEXT NOT NULL,
      duplicate_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE, merged_at INTEGER NOT NULL,
      merged_hash TEXT NOT NULL, restored_at INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS quality_duplicate_idx ON quality_merges(duplicate_id);`);
  }
  run(action, a = {}) {
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw Error('质量面板参数无效');
    switch (action) {
      case 'qualityScan': {
        const { full = false, offset = 0 } = a;
        if (typeof full !== 'boolean' || !Number.isSafeInteger(offset) || offset < 0) throw Error('扫描范围或页码无效');
        const rows = this.store.all(), edges = this.store.edges();
        const scope = full || rows.filter(indexed).length <= NEAR_ROWS ? 'quality' : 'quick';
        const guard = scanGuard(this.store, rows, edges, scope, a);
        if (!full && !a.cooperative) return guard.finish(analyzeQuality(rows, edges, { offset }));
        const { steps, report } = qualityReport(rows, edges, full, offset);
        return runScan(steps, guard).then(() => guard.finish(report));
      }
      case 'qualityInspect':
        return this.store.view(this.raw(a.id));
      case 'qualityPreview':
        return this.preview(a);
      case 'qualityMerge':
        return this.merge(a);
      case 'qualityHistory':
        return this.history(a.offset ?? 0);
      case 'qualityRestore':
        return this.restore(a);
      default:
        throw Error('未知的记忆质量操作');
    }
  }
  raw(id) {
    if (typeof id !== 'string' || !memId.test(id)) throw Error('记忆编号无效');
    return this.store.raw(id);
  }
  findKeep(id) {
    const row = this.db.prepare('SELECT data FROM memories WHERE id=?').get(id);
    return row && JSON.parse(row.data);
  }
  edge(keepId, duplicateId) {
    return this.db
      .prepare("SELECT 1 FROM edges WHERE src=? AND dst=? AND type='supersedes'")
      .get(keepId, duplicateId);
  }
  pair(keepId, duplicateId) {
    if (keepId === duplicateId) throw Error('请选择两条不同的记忆');
    const keep = this.raw(keepId),
      dup = this.raw(duplicateId);
    const edges = this.db
      .prepare(
        `SELECT src AS "from",dst AS "to",type FROM edges
      WHERE src IN (?,?) OR dst IN (?,?) ORDER BY src,dst,type`
      )
      .all(keepId, duplicateId, keepId, duplicateId);
    const state = [this.store.view(keep), this.store.view(dup)];
    const block = mergeBlock(
      ...state,
      edges.filter((e) => [keepId, duplicateId].includes(e.from) && [keepId, duplicateId].includes(e.to))
    );
    if (block) throw Error(block);
    const a = features(keep),
      b = features(dup),
      score = similarity(a, b),
      problem = conflict(a, b, score);
    if (problem) throw Error(problem);
    if (score < THRESHOLD) throw Error('未达到本地相似阈值，不提供归并。');
    return {
      keep,
      dup,
      state,
      edges,
      score,
      signature: sha([fingerprint(keep), fingerprint(dup), edges.map(relationsKey)]),
    };
  }
  preview({ keepId, duplicateId }) {
    const p = this.pair(keepId, duplicateId),
      token = randomUUID(),
      now = Date.now();
    for (const [id, x] of this.previews) if (x.expires <= now) this.previews.delete(id);
    while (this.previews.size >= 32) this.previews.delete(this.previews.keys().next().value);
    this.previews.set(token, { keepId, duplicateId, signature: p.signature, expires: now + PREVIEW_MS });
    return {
      token,
      keep: p.state[0],
      duplicate: p.state[1],
      score: Math.round(p.score * 100),
      edgeCount: p.edges.length,
      edges: p.edges.slice(0, 50),
      adds: { from: keepId, to: duplicateId, type: 'supersedes' },
    };
  }
  merge({ token, confirm }) {
    if (confirm !== true) throw Error('请先预览并明确确认归并。');
    const saved = typeof token === 'string' && this.previews.get(token);
    if (!saved || saved.expires <= Date.now()) throw Error('归并预览无效或已过期，请重新预览。');
    this.previews.delete(token);
    return transaction(this.db, () => {
      const now = Date.now(),
        p = this.pair(saved.keepId, saved.duplicateId);
      if (p.signature !== saved.signature) throw Error('记录或关联已改变，请重新预览。');
      const next = { ...p.dup, status: 'superseded', updatedAt: now };
      this.store.save(next, p.dup);
      this.db.prepare("INSERT INTO edges VALUES(?,?,'supersedes')").run(p.keep.id, p.dup.id);
      const id = randomUUID();
      this.db
        .prepare(
          'INSERT INTO quality_merges(id,keep_id,duplicate_id,merged_at,merged_hash) VALUES(?,?,?,?,?)'
        )
        .run(id, p.keep.id, p.dup.id, now, undoFingerprint(this.store.raw(p.dup.id)));
      return { id, keepId: p.keep.id, duplicateId: p.dup.id };
    });
  }
  restoreBlock(log, keep, dup) {
    if (log.restored_at) return '此归并已撤销。';
    if (keep?.locked || dup.locked) return '条目已锁定；需先在记忆库解锁。';
    if (
      dup.status !== 'superseded' ||
      undoFingerprint(dup) !== log.merged_hash ||
      (keep && !this.edge(keep.id, dup.id))
    )
      return '原条目或归并关系已另行修改；为避免覆盖现有资料，不能直接撤销。';
    return '';
  }
  history(offset) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw Error('归并记录页码无效');
    const logs = this.db
      .prepare('SELECT * FROM quality_merges ORDER BY rowid DESC LIMIT ? OFFSET ?')
      .all(HISTORY_PAGE + 1, offset);
    const items = logs.slice(0, HISTORY_PAGE).map((log) => {
      const keep = this.findKeep(log.keep_id),
        dup = this.store.raw(log.duplicate_id);
      return {
        id: log.id,
        keep: keep ? brief(this.store.view(keep)) : { id: log.keep_id, title: '原主条目已不存在' },
        duplicate: brief(this.store.view(dup)),
        mergedAt: log.merged_at,
        restoredAt: log.restored_at,
        blocked: this.restoreBlock(log, keep, dup),
      };
    });
    return { items, next: logs.length > HISTORY_PAGE ? offset + HISTORY_PAGE : null };
  }
  restore({ id, confirm }) {
    if (confirm !== true) throw Error('请明确确认撤销归并。');
    if (typeof id !== 'string' || !tokenId.test(id)) throw Error('归并记录编号无效。');
    return transaction(this.db, () => {
      const now = Date.now(),
        log = this.db.prepare('SELECT * FROM quality_merges WHERE id=?').get(id);
      if (!log) throw Error('归并记录不存在。');
      const keep = this.findKeep(log.keep_id),
        dup = this.store.raw(log.duplicate_id),
        block = this.restoreBlock(log, keep, dup);
      if (block) throw Error(block);
      this.store.save({ ...dup, status: 'active', updatedAt: now, restoredAt: now }, dup);
      this.db
        .prepare("DELETE FROM edges WHERE src=? AND dst=? AND type='supersedes'")
        .run(log.keep_id, dup.id);
      this.db.prepare('UPDATE quality_merges SET restored_at=? WHERE id=?').run(now, id);
      return { id, keepId: log.keep_id, duplicateId: dup.id };
    });
  }
}
