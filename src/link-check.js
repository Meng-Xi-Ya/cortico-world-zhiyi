import { allowed } from './permissions.js';
import { cancellable } from './async.js';
import { changedEvidence, evidenceFor, linkEventStamp } from './evidence.js';
import { discoverableMemory, endpointStamp, linkEvidenceState } from './relations.js';
import { readFloat32Vector, vectorFingerprint, vectorHash, vectorInput } from './vectors.js';

const insufficient = '原话缺少与两端记忆分别对应的具体细节，请补充摘录或跳过连线';
const stale = () => Error('连线核对期间状态已变化，请重新回顾');

// Each review belongs to one job. Share only live model work, never a write or its receipt.
const inFlight = new WeakMap();
async function shareCheck(review, key, signal, run) {
  signal?.throwIfAborted();
  let pending = inFlight.get(review);
  if (!pending) inFlight.set(review, pending = new Map());
  let entry = pending.get(key);
  if (!entry) {
    const controller = new AbortController();
    entry = { controller, users: 0 };
    pending.set(key, entry);
    entry.promise = Promise.resolve().then(() => run(controller.signal)).finally(() => {
      if (pending.get(key) === entry) pending.delete(key);
    });
  }
  entry.users++;
  try {
    await (signal ? cancellable(signal, () => entry.promise) : entry.promise);
  } finally {
    if (--entry.users === 0 && pending.get(key) === entry) {
      pending.delete(key);
      entry.controller.abort();
    }
  }
}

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
function endpoints(w, a, job, review, check, checkedJob) {
  check();
  const { jobs, store, db } = w;
  const active = checkedJob ?? jobs.checkLink(a.jobId, a.from, a.to, a.cursor, a.evidence);
  if (active !== job || active.review !== review) throw stale();
  const proof = evidenceFor(w.host, a, true);
  if (job.linkEvents.get(a.cursor) !== linkEventStamp(proof.event, proof.body)) throw changedEvidence();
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
  return { rows, retry, proof };
}

export async function checkOrganizeLink(w, a, signal, check, noSecrets) {
  const { jobs, recall, db } = w;
  const job = jobs.checkLink(a.jobId, a.from, a.to, a.cursor, a.evidence);
  const review = job.review;
  const inspect = checkedJob => endpoints(w, a, job, review, check, checkedJob);
  const { rows, retry, proof } = inspect(job);
  const state = linkEvidenceState(proof.excerpt, ...rows, a.type, proof.body);
  if (retry || state === 'local') return checkedJob => {
    if (!inspect(checkedJob).retry && retry) throw stale();
  };
  const c = { ...w.cfg };
  const embed = allowed(c, 'semantic'), rank = allowed(c, 'rerank');
  // Similarity alone cannot infer a direction. Conflicts and vacuous excerpts stay blocked.
  if (state !== 'uncertain' || a.type !== 'related' || !recall || !allowed(c, 'jobLinkRemote') || (!embed && !rank))
    throw Error(insufficient);
  const consent = w.revoked?.jobLinkRemote;
  if ([proof.event, proof.event.meta].some(e => e?.sensitive || e?.localOnly || e?.suppressed)) throw Error(insufficient);
  const query = proof.excerpt, documents = rows.map(vectorInput);
  noSecrets(documents);
  const taskSignal = AbortSignal.any([w.cancel?.signal, job.token.signal].filter(Boolean));
  const { generation, linkRevision } = recall;
  const provider = embed && vectorFingerprint(c);
  const cached = embed && rows.map((row, i) => cachedVector(db, provider, row.id, documents[i]));
  const current = () => {
    taskSignal.throwIfAborted();
    if (!allowed(w.cfg, 'jobLinkRemote') || consent !== w.revoked?.jobLinkRemote) throw stale();
    if (w.recall !== recall || w.db !== db || recall.linkRevision !== linkRevision ||
        recall.generation !== generation || allowed(w.cfg, 'semantic') !== embed || allowed(w.cfg, 'rerank') !== rank)
      throw stale();
    if (embed) recall.current(c, vectorOptions);
    if (rank) recall.currentRerank(c, rankOptions);
  };
  const vectorOptions = embed && { requiresRead: true, key: recall.getKey?.() ?? '', writeCheck: current };
  const rankOptions = rank && { requiresRead: true, key: recall.getRerankKey?.() ?? '', writeCheck: current };
  function verify(checkedJob) {
    inspect(checkedJob);
    current();
    if (embed && cached.some((v, i) => v && cachedVector(db, provider, rows[i].id, documents[i])?.stamp !== v.stamp))
      throw stale();
  }
  const key = vectorHash(JSON.stringify([
    a.from, a.to, a.type, a.cursor, query, job.linkEvents.get(a.cursor), generation, linkRevision,
    provider, embed && cached.map(v => v?.stamp), rank && c.rerankUrl, rank && c.rerankModel,
    vectorOptions?.key, rankOptions?.key,
  ]));
  await shareCheck(review, key, signal, async sharedSignal => {
    const combined = AbortSignal.any([sharedSignal, taskSignal]);
    combined.throwIfAborted();
    verify();
    if (embed) {
      const inputs = [query, ...documents.filter((_, i) => !cached[i])];
      const vectors = await recall.embed(c, inputs, combined, vectorOptions).catch(() => null);
      combined.throwIfAborted();
      verify();
      let next = 1;
      const min = rank ? 0.8 : 0.94;
      if (!vectors || !cached.every(v => similar(vectors[0], v?.vector ?? vectors[next++], v?.norm ?? 1, min)))
        throw Error(insufficient);
    }
    if (rank) {
      const scores = await recall.rerankRequest(c, query, documents, 2, combined, rankOptions).catch(() => null);
      combined.throwIfAborted();
      verify();
      if (!scores || !documents.every((_, i) => scores.get(i) >= 0.85 && scores.get(i) <= 1)) throw Error(insufficient);
    }
  });
  return verify;
}
