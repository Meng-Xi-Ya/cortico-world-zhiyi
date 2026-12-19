import { bounds, rerankEndpointUrl } from './config.js';

const settings = [
  'rerankUrl',
  'rerankModel',
  'rerankCandidates',
  'rerankLimit',
  'rerankTimeoutMs',
  'dailyRequests',
  'concurrency',
];
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const maxResponseBytes = 256 * 1024;
const integer = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;

// Only private error types constructed here can supply a diagnostic reason.
export class RerankFault extends Error {
  constructor(reason) {
    super('精排未完成');
    this.reason = reason;
  }
}
export const sameRerankConfig = (a, b) => settings.every((k) => a[k] === b[k]);

export function rerankEndpoint(cfg, key) {
  try {
    if (
      typeof cfg.rerankUrl !== 'string' ||
      cfg.rerankUrl.length > 512 ||
      !/^https?:\/\//iu.test(cfg.rerankUrl) ||
      /[\s\x00-\x1f\x7f?#]/u.test(cfg.rerankUrl) ||
      typeof cfg.rerankModel !== 'string' ||
      !cfg.rerankModel ||
      cfg.rerankModel.length > 200 ||
      /[\s\x00-\x1f\x7f]/u.test(cfg.rerankModel) ||
      settings.slice(2).some((k) => !integer(cfg[k], ...bounds[k]))
    )
      throw Error();
    const url = rerankEndpointUrl(cfg.rerankUrl);
    if (
      typeof key !== 'string' ||
      (key
        ? key.length < 4 || key.length > 2048 || /[^-a-zA-Z0-9._~+/=:]/u.test(key)
        : !loopback.has(new URL(url).hostname))
    )
      throw Error();
    return url;
  } catch {
    throw new RerankFault('configuration');
  }
}

// Native fetch honors the signal; the race also bounds response readers and
// adapters that are slow to acknowledge cancellation.
function cancellable(signal, call) {
  signal.throwIfAborted();
  let listener;
  const interrupted = new Promise((_, reject) => {
    listener = () => reject(signal.reason);
    signal.addEventListener('abort', listener, { once: true });
  });
  let operation;
  try {
    operation = call();
  } catch (e) {
    operation = Promise.reject(e);
  }
  return Promise.race([interrupted, operation]).finally(() => signal.removeEventListener('abort', listener));
}

async function responseJson(response, signal) {
  if (Number(response.headers?.get('content-length')) > maxResponseBytes) {
    void response.body?.cancel?.().catch(() => {});
    throw new RerankFault('response');
  }
  if (!response.body?.getReader) return cancellable(signal, () => response.json());
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let length = 0,
    text = '',
    complete = false;
  try {
    while (true) {
      const { value, done } = await cancellable(signal, () => reader.read());
      if (done) {
        complete = true;
        break;
      }
      length += value.byteLength;
      if (length > maxResponseBytes) throw new RerankFault('response');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function requestScores(url, key, model, query, documents, top_n, signal) {
  let response;
  try {
    response = await cancellable(signal, () =>
      fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
        body: JSON.stringify({ model, query, documents, top_n }),
      })
    );
    signal.throwIfAborted();
    if (!response.ok) {
      void response.body?.cancel?.().catch(() => {});
      throw new RerankFault('request');
    }
  } catch {
    throw new RerankFault('request');
  }
  try {
    const data = await responseJson(response, signal),
      results = data?.results;
    signal.throwIfAborted();
    if (!Array.isArray(results) || results.length !== top_n) throw Error();
    const scores = new Map();
    for (const row of results) {
      if (
        !integer(row?.index, 0, documents.length - 1) ||
        !Number.isFinite(row.relevance_score) ||
        scores.has(row.index)
      )
        throw Error();
      scores.set(row.index, row.relevance_score);
    }
    return scores;
  } catch {
    throw new RerankFault('response');
  }
}

export function reorder(hits, candidates, scores, limit) {
  // Scale before normalizing so even large finite service scores cannot
  // overflow. Keep the entire existing local (including rule) score intact.
  const values = [...scores.values()],
    scale = Math.max(1, ...values.map(Math.abs));
  const lo = Math.min(...values) / scale,
    hi = Math.max(...values) / scale;
  const boosted = candidates
    .map((e, i) => {
      const service = scores.get(i);
      const boost =
        service === undefined ? 0 : 0.12 + 0.55 * (hi === lo ? 1 : (service / scale - lo) / (hi - lo));
      return { e, boost, combined: hits[e.at].score + boost };
    })
    .sort((a, b) => b.combined - a.combined || a.e.at - b.e.at);
  const promoted = boosted.slice(0, limit),
    used = new Set(promoted.map(({ e }) => e.at));
  const order = [...promoted, ...candidates.filter((e) => !used.has(e.at)).map((e) => ({ e, boost: 0 }))];
  const result = [...hits],
    changes = [];
  for (const [i, { e, boost }] of order.entries()) {
    const { at } = candidates[i];
    const hit = hits[e.at];
    result[at] = boost ? { ...hit, reasons: [...hit.reasons, '精排相关'] } : hit;
    if (e.at !== at) changes.push({ id: hit.m.id, before: e.at + 1, after: at + 1 });
  }
  return { hits: result, changes };
}
