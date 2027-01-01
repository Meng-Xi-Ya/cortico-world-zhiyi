import { createHash } from 'node:crypto';
import { cancellable } from './async.js';
import { endpoint } from './config.js';
import { clip } from './query.js';

export const vectorHash = (data) => createHash('sha256').update(data).digest('hex');
export const vectorInput = (m) => clip(m.title + '\n' + m.summary, 1200);
export const vectorFingerprint = (c) => vectorHash(JSON.stringify([c.provider, c.baseUrl, c.model]));
export const vectorMinSimilarity = 0.55;

function normalize(v) {
  if (!Array.isArray(v) || !v.length || v.length > 16384 || !v.every(Number.isFinite)) throw Error('invalid');
  const norm = Math.hypot(...v);
  if (!norm || !Number.isFinite(norm)) throw Error('invalid');
  return Float32Array.from(v, (k) => k / norm);
}
export function embeddingUrl(c) {
  if (!c.model?.trim() || !c.baseUrl) throw Error('请先填写接口地址和模型名');
  const base = endpoint(c.baseUrl);
  const suffix = c.provider === 'ollama' ? '/api/embed' : '/embeddings';
  return base.endsWith(suffix) ? base : base + suffix;
}
export const fault = (message) => Object.assign(Error(message), { safe: true });

export async function requestEmbeddings(url, cfg, key, items, signal, checkCurrent) {
  const response = await cancellable(signal, () =>
    fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
      body: JSON.stringify({ model: cfg.model, input: items }),
    })
  );
  signal.throwIfAborted();
  checkCurrent();
  if (!response.ok) throw fault('语义接口 HTTP ' + Number(response.status));
  if (Number(response.headers?.get('content-length')) > 32 * 1024 * 1024) throw fault('向量响应过大');
  const data = await cancellable(signal, () => response.json());
  signal.throwIfAborted();
  checkCurrent();
  const list =
    cfg.provider === 'ollama'
      ? data.embeddings
      : data.data
          .map((item, i) => ({ i: item.index ?? i, v: item.embedding }))
          .sort((a, b) => a.i - b.i)
          .map((e, i) => (e.i === i ? e.v : null));
  if (!Array.isArray(list) || list.length !== items.length) throw Error('size');
  const vectors = list.map(normalize);
  if (!vectors.every((v) => v.length === vectors[0].length)) throw Error('dimensions');
  return vectors;
}

export function initVectors(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS recall_vectors(id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,hash TEXT NOT NULL,vector BLOB NOT NULL);
      CREATE TRIGGER IF NOT EXISTS evict_vectors AFTER UPDATE OF data ON memories
      WHEN json_extract(new.data,'$.localOnly') OR json_extract(new.data,'$.sensitive') OR json_extract(new.data,'$.suppressed')
        OR json_extract(new.data,'$.status')<>'active'
        OR json_extract(old.data,'$.summary') IS NOT json_extract(new.data,'$.summary')
        OR json_extract(old.data,'$.title') IS NOT json_extract(new.data,'$.title')
        OR json_extract(old.data,'$.content') IS NOT json_extract(new.data,'$.content')
      BEGIN DELETE FROM recall_vectors WHERE id=new.id; END;`);
}

export function pruneVectors(db, provider, eligible) {
  const del = db.prepare('DELETE FROM recall_vectors WHERE id=?');
  let dimensions = 0;
  const ready = new Set();
  for (const v of db
    .prepare('SELECT id,provider,hash,length(vector) AS bytes FROM recall_vectors')
    .all()) {
    const m = eligible.get(v.id);
    if (
      !m ||
      v.provider !== provider ||
      vectorHash(vectorInput(m)) !== v.hash ||
      !v.bytes ||
      v.bytes % 4 ||
      v.bytes > 65536 ||
      (dimensions && dimensions !== v.bytes / 4)
    ) {
      del.run(v.id);
      continue;
    }
    dimensions = v.bytes / 4;
    ready.add(v.id);
  }
  const pending = [...eligible.values()].filter((m) => !ready.has(m.id));
  return { eligible: eligible.size, indexed: ready.size, pending, dimensions };
}

// Callers validate the byte length. Respect the view's boundaries and copy only unaligned blobs.
export function readFloat32Vector(bytes) {
  const { buffer, byteOffset, byteLength } = bytes;
  const width = Float32Array.BYTES_PER_ELEMENT;
  return byteOffset % width
    ? new Float32Array(buffer.slice(byteOffset, byteOffset + byteLength))
    : new Float32Array(buffer, byteOffset, byteLength / width);
}

// The index and remote queries are normalized; raw cached endpoints supply their norms.
export function vectorDot(a, b) {
  if (a.length !== b.length) return NaN;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

export function vectorScores(db, provider, q, vector) {
  for (const row of db
    .prepare('SELECT id,hash,vector FROM recall_vectors WHERE provider=?')
    .iterate(provider)) {
    const { vector: bytes } = row;
    if (bytes.byteLength !== Float32Array.BYTES_PER_ELEMENT * q.length) continue;
    const v = readFloat32Vector(bytes);
    const cos = vectorDot(q, v);
    // Still score every vector, but don't retain scores the ranker cannot use.
    if (Number.isFinite(cos) && cos >= vectorMinSimilarity) vector.set(row.id, { hash: row.hash, cos });
  }
}
