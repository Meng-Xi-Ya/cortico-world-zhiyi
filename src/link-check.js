import { allowed, requirePermission } from './permissions.js';
import { changedEvidence, evidenceFor, evidenceStamp, sameEvidence } from './evidence.js';
import { discoverableMemory, endpointStamp, linkEvidenceState } from './relations.js';
import { readFloat32Vector, vectorFingerprint, vectorHash, vectorInput } from './vectors.js';

const insufficient = '原话缺少与两端记忆分别对应的具体细节，请补充摘录或跳过连线';
const stale = () => Error('连线核对期间状态已变化，请重新回顾');

// Look up only this pair. Never start an indexing job or persist temporary vectors.
function cachedVector(db, provider, id, text) {
  const bytes = db.prepare('SELECT vector FROM recall_vectors WHERE id=? AND provider=? AND hash=?')
    .get(id, provider, vectorHash(text))?.vector;
  if (!bytes?.byteLength || bytes.byteLength % 4 || bytes.byteLength > 65536) return null;
  const vector = readFloat32Vector(bytes);
  const norm = Math.hypot(...vector);
  return Number.isFinite(norm) && norm > 0 ? { vector, norm, stamp: vectorHash(bytes) } : null;
}

function similar(query, vector, norm, min) {
  if (query.length !== vector.length) return false;
  let dot = 0;
  for (let i = 0; i < query.length; i++) dot += query[i] * vector[i];
  return dot / norm >= min;
}

// Check the same permission, pair and quota before sending, between requests and under the writer lock.
function endpoints(w, a, job, review, check) {
  check();
  requirePermission(w.cfg, 'jobLink');
  const { jobs, store, db } = w;
  if (jobs.checkLink(a.jobId, a.from, a.to, a.cursor, a.evidence) !== job || job.review !== review) throw stale();
  const rows = [a.from, a.to].map(id => {
    const row = store.view(store.raw(id));
    if (!discoverableMemory(row) || row.locked) throw Error('两端记忆当前不可连线');
    if (endpointStamp(row) !== review.stamps.get(id)) throw Error('候选记忆已变更，请重新调用 relation_candidates');
    return row;
  });
  const [left, right] = [a.from, a.to].sort();
  if (db.prepare('SELECT 1 FROM relation_ignored WHERE src=? AND dst=?').get(left, right))
    throw Error('该配对已被忽略，不能自动连线');
  const retry = db.prepare('SELECT 1 FROM edge_meta WHERE src=? AND dst=? AND type=? AND jobId=?')
    .get(a.from, a.to, a.type, job.id);
  if (!retry) {
    if (db.prepare('SELECT 1 FROM edges WHERE (src=? AND dst=?) OR (src=? AND dst=?)').get(left, right, right, left))
      throw Error('关联已存在，请刷新');
    jobs.linkQuota(job);
  }
  return { rows, retry };
}

export async function checkOrganizeLink(w, a, signal, check, noSecrets) {
  const { jobs, recall, db } = w;
  const job = jobs.checkLink(a.jobId, a.from, a.to, a.cursor, a.evidence);
  const review = job.review;
  const inspect = () => endpoints(w, a, job, review, check);
  const { rows, retry } = inspect();
  const state = linkEvidenceState(a.evidence, ...rows);
  if (retry || state === 'local') return () => {
    if (!inspect().retry && retry) throw stale();
  };
  const c = { ...w.cfg };
  const embed = allowed(c, 'semantic'), rank = allowed(c, 'rerank');
  // Similarity alone cannot infer a direction. Conflicts and vacuous excerpts stay blocked.
  if (state !== 'uncertain' || a.type !== 'related' || !recall || (!embed && !rank)) throw Error(insufficient);
  const proof = evidenceFor(w.host, a, true);
  const stamp = evidenceStamp(proof.event, proof.body);
  const query = proof.excerpt, documents = rows.map(vectorInput);
  noSecrets(documents);
  const combined = AbortSignal.any([signal, w.cancel?.signal, job.token.signal].filter(Boolean));
  const { generation, configRevision } = recall;
  const provider = embed && vectorFingerprint(c);
  const cached = embed && rows.map((row, i) => cachedVector(db, provider, row.id, documents[i]));
  const current = () => {
    combined.throwIfAborted();
    if (w.recall !== recall || w.db !== db || recall.configRevision !== configRevision ||
        recall.generation !== generation || allowed(w.cfg, 'semantic') !== embed || allowed(w.cfg, 'rerank') !== rank)
      throw stale();
    if (embed) recall.current(c, vectorOptions);
    if (rank) recall.currentRerank(c, rankOptions);
  };
  const vectorOptions = embed && { requiresRead: true, key: recall.getKey?.() ?? '', writeCheck: current };
  const rankOptions = rank && { requiresRead: true, key: recall.getRerankKey?.() ?? '', writeCheck: current };
  function verify() {
    inspect();
    current();
    const { event, body } = evidenceFor(w.host, a, true);
    if (!sameEvidence(stamp, event, body)) throw changedEvidence();
    if ([event, event.meta].some(e => e?.sensitive || e?.localOnly || e?.suppressed)) throw Error(insufficient);
    if (embed && cached.some((v, i) => v && cachedVector(db, provider, rows[i].id, documents[i])?.stamp !== v.stamp))
      throw stale();
  }
  verify();
  if (embed) {
    const inputs = [query, ...documents.filter((_, i) => !cached[i])];
    const vectors = await recall.embed(c, inputs, combined, vectorOptions).catch(() => null);
    verify();
    let next = 1;
    if (!vectors || !cached.every(v => similar(vectors[0], v?.vector ?? vectors[next++], v?.norm ?? 1, rank ? 0.8 : 0.94)))
      throw Error(insufficient);
  }
  if (rank) {
    const scores = await recall.rerankRequest(c, query, documents, 2, combined, rankOptions).catch(() => null);
    verify();
    if (!scores || !documents.every((_, i) => scores.get(i) >= 0.85 && scores.get(i) <= 1)) throw Error(insufficient);
  }
  return verify;
}
