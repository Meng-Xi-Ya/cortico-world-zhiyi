// Offline search benchmark. Set ZHIYI_BENCH_ROOT to compare against a source snapshot.
// Set ZHIYI_BENCH_MODE=auto to run hybrid queries with a complete automatic index.
// Cold = first query after loading a fresh fixture. RSS is sampled after each query;
// query max does not measure browser frame stalls or process startup.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = process.env.ZHIYI_BENCH_ROOT ?? fileURLToPath(new URL('..', import.meta.url));
const load = (file) => import(pathToFileURL(path.resolve(root, 'src', file)));
const { defaults } = await load('config.js');
const { Store } = await load('store.js');
const { Recall } = await load('recall.js');
const modes = process.env.ZHIYI_BENCH_MODE ? [process.env.ZHIYI_BENCH_MODE] : ['local', 'hybrid'];
assert(modes.every((mode) => ['local', 'hybrid', 'auto'].includes(mode)), 'invalid ZHIYI_BENCH_MODE');
const sizes = process.env.ZHIYI_BENCH_SIZE ? [Number(process.env.ZHIYI_BENCH_SIZE)] : [100, 1000, 1500, 5000, 10000];
const warmups = 8;
const samples = 40;
const dimensions = 384;
const day = 86_400_000;
const now = Date.parse('2025-01-07T12:00:00+08:00');
const originalNow = Date.now;
const originalFetch = globalThis.fetch;
const hash = (s) => createHash('sha256').update(s).digest('hex');

const topics = ['湖边摄影', '手冲咖啡', '周末骑行', '夜间观星'];
const searches = [
  { query: '湖边摄影' },
  { query: '手冲咖啡', subject: 'owner' },
  { query: '昨天' },
  { query: '', tag: '活动' },
  { query: '合成别称', subject: 'shared' },
];
const id = (i) => 'M' + i.toString(16).padStart(16, '0');
function fixture(size) {
  const dense = size === 1500;
  return {
    format: 'shiyi-2', owner: { displayName: '' }, versions: [], ownerSuggestions: [],
    rows: Array.from({ length: size }, (_, i) => {
      const topic = topics[i % topics.length];
      const place = ['河边', '公园', '老街', '展馆', '社区'][i % 5];
      const common = dense ? '活动报道｜签到、分组交流、记录心得、整理流程。'.repeat(5) : '完成当日记录。';
      return {
        id: id(i), kind: 'experience', tier: i % 7 ? 'normal' : 'important',
        status: i % 31 === 1 ? 'archived' : 'active', tags: ['活动', place],
        subject: ['self', 'owner', 'shared'][i % 3],
        title: dense ? `活动记录 ${topic}` : `${topic}于${place}`,
        summary: `第 ${i} 次${topic}，在${place}${common}`,
        content: `第 ${i} 次${topic}，在${place}${common}`,
        createdAt: now - day * 10, updatedAt: now - day * 10, occurredAt: now - day * (i % 17),
        expiresAt: 0, confirmedAt: 0, archivedAt: 0, lastRecall: 0, confirmCount: 0, recallCount: 0,
        confidence: (i % 9) / 9, locked: false, pinned: false, sensitive: i % 23 === 2,
        localOnly: i % 29 === 3, suppressed: i % 37 === 4, done: false,
      };
    }),
    edges: Array.from({ length: Math.floor(size / 10) }, (_, i) => ({
      from: id(i * 10), to: id(i * 10 + 5), type: 'related',
    })),
  };
}

// The four vectors have disjoint supports, with dense nonzero values on each support.
const rawVector = (group) => Array.from({ length: dimensions }, (_, i) => i % 4 === group ? i % 31 + 1 : 0);
const vectors = topics.map((_, group) => {
  const v = rawVector(group);
  const norm = Math.hypot(...v);
  return Buffer.from(Float32Array.from(v, (n) => n / norm).buffer);
});
function seedVectors(db, data, config) {
  const provider = hash(JSON.stringify([config.provider, config.baseUrl, config.model]));
  const insert = db.prepare('INSERT INTO recall_vectors VALUES(?,?,?,?)');
  db.exec('BEGIN');
  for (const row of data.rows) {
    if (row.localOnly || row.sensitive || row.suppressed || row.status !== 'active') continue;
    const group = topics.findIndex((t) => row.title.includes(t));
    const text = Array.from(row.title + '\n' + row.summary).slice(0, 1200).join('');
    insert.run(row.id, provider, hash(text), vectors[group]);
  }
  db.exec('COMMIT');
}

async function run(size, mode) {
  const db = new DatabaseSync(':memory:');
  const config = defaults();
  const hybrid = mode !== 'local';
  Object.assign(config, {
    embeddingEnabled: hybrid, baseUrl: 'https://mock.invalid/v1', model: 'synthetic',
    autoIndex: mode === 'auto', dailyRequests: 500,
  });
  const store = new Store(db, () => config);
  const recall = new Recall(db, store, () => config, () => 'synthetic-key');
  const data = fixture(size);
  let requests = 0;
  globalThis.fetch = async (url, { body }) => {
    requests++;
    assert.equal(url, 'https://mock.invalid/v1/embeddings');
    const { input } = JSON.parse(body);
    assert.deepEqual(input, [input[0]]);
    assert(searches.some(({ query }) => query === input[0]));
    const group = input[0] === '手冲咖啡' ? 1 : 0;
    return Response.json({ data: [{ index: 0, embedding: rawVector(group) }] });
  };

  try {
    assert.equal(store.run('import', { data }, true).added, size);
    if (hybrid) seedVectors(db, data, config);
    const all = store.all.bind(store);
    let reads = 0, readMs = 0;
    let { rss: peakRss, heapUsed: peakHeap, arrayBuffers: peakBuffers } = process.memoryUsage();
    store.all = () => {
      reads++;
      const started = performance.now();
      const rows = all();
      readMs += performance.now() - started;
      return rows;
    };
    const timings = [];
    const results = new Map();
    let cold;
    for (let i = 0; i < 1 + warmups + samples; i++) {
      const args = searches[i % searches.length];
      const started = performance.now();
      const result = await recall.search(args);
      const elapsed = performance.now() - started;
      if (!i) cold = elapsed;
      else if (i > warmups) timings.push(elapsed);
      const memory = process.memoryUsage();
      peakRss = Math.max(peakRss, memory.rss);
      peakHeap = Math.max(peakHeap, memory.heapUsed);
      peakBuffers = Math.max(peakBuffers, memory.arrayBuffers);
      const semanticOnly = args.query === '合成别称';
      assert.equal(result.mode, args.query && hybrid ? 'hybrid' : 'local');
      assert.equal(result.rows.length > 0, !semanticOnly || hybrid);
      if (semanticOnly) {
        for (const row of result.rows) {
          assert(row.title.includes('湖边摄影') && !row.sensitive && !row.localOnly && !row.suppressed);
        }
      }
      const { hits, excluded } = JSON.parse(db.prepare('SELECT data FROM recall_logs ORDER BY rowid DESC').get().data);
      const signature = hash(JSON.stringify({ result, hits, excluded }));
      if (results.has(args)) assert.equal(signature, results.get(args), 'same query must produce the same ranking');
      results.set(args, signature);
    }
    assert.equal(requests, hybrid ? 39 : 0);
    timings.sort((a, b) => a - b);
    const n = (x) => x.toFixed(2);
    console.log(size, mode, 'cold', n(cold), 'median', n((timings[19] + timings[20]) / 2), 'p95', n(timings[37]),
      'max', n(timings.at(-1)), 'rssMiB', n(peakRss / 2 ** 20), 'heapMiB', n(peakHeap / 2 ** 20),
      'arrayBuffersMiB', n(peakBuffers / 2 ** 20), 'fullReads', reads, 'readMs', n(readMs),
      'result', hash([...results.values()].join('')));
  } finally {
    db.close();
  }
}

console.log(process.version, os.platform(), os.cpus()[0].model, `${dimensions} dimensions,`,
  `${warmups} warmups + ${samples} samples per case, ms, synthetic/SQLite in-memory`);
try {
  Date.now = () => now;
  for (const size of sizes) {
    for (const mode of modes) await run(size, mode);
  }
} finally {
  Date.now = originalNow;
  globalThis.fetch = originalFetch;
}
