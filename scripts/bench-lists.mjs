// Run with ZHIYI_BENCH_ROOT pointing to the baseline checkout. Synthetic SQLite files only.
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, statSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const base = process.env.ZHIYI_BENCH_ROOT;
if (!base) throw Error('Set ZHIYI_BENCH_ROOT to a baseline checkout');
const count = 5000, now = Date.UTC(2026, 11, 28, 4);
const root = mkdtempSync(join(realpathSync(tmpdir()), 'zhiyi-lists-'));
const originalNow = Date.now;
const originalFetch = globalThis.fetch;
const median = numbers => numbers.slice().sort((a, b) => a - b)[Math.floor(numbers.length / 2)].toFixed(2);
const elapsed = fn => {
  const start = performance.now();
  fn();
  return performance.now() - start;
};
async function load(dir) {
  const source = file => import(pathToFileURL(resolve(dir, 'src', file)));
  const { Store, transaction } = await source('store.js');
  const { defaults } = await source('config.js');
  const { tools } = await source('tools.js');
  return { Store, transaction, defaults, tools };
}
function open(version, path) {
  const { Store, defaults, tools, transaction } = version;
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
  const cfg = { ...defaults(), memoryRead: true };
  const store = new Store(db, () => cfg);
  const w = { db, store, cfg, jobs: {}, running: true };
  const search = tools(w).find(t => t.name === 'public_memory_search').handler;
  return { db, store, search, batch: fn => transaction(db, fn), path };
}
function sample(store, shape) {
  const seed = store.run('create', { content: '模拟样本' }, true);
  const row = store.raw(seed.id);
  store.db.exec('DELETE FROM memories');
  let state = 417;
  const time = i => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return now - (shape === 'ordered' ? count - i : state % 650) * 1000;
  };
  return Array.from({ length: count }, (_, i) => {
    const id = 'M' + i.toString(16).padStart(16, '0');
    const content = `模拟经历 ${i} ` + (shape === 'long' ? '镜头和取景笔记。'.repeat(120) : '户外摄影');
    const m = { ...row, id, title: `摄影 ${i}`, content, summary: content.slice(0, 100),
      subject: ['self', 'owner', 'shared'][i % 3], updatedAt: time(i), occurredAt: time(i) };
    if (shape === 'backfill') {
      m.occurredAt = i % 4 ? 0 : now - (i % 5) * 86400000;
      m.updatedAt = now;
      if (i % 11 === 0) Object.assign(m, { status: 'candidate', backfill: true });
      if (i % 17 === 0) m.status = 'archived';
      if (i % 19 === 0) m.expiresAt = now - 1;
    }
    return [id, JSON.stringify(m), content];
  });
}
function populate({ db, batch, path, store }, rows) {
  const insert = db.prepare('INSERT INTO memories(id,data,canonical) VALUES (?,?,?)');
  const insertMs = elapsed(() => batch(() => { for (const r of rows) insert.run(...r); }));
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const bytes = statSync(path).size;
  const ids = rows.slice(0, 500).map(r => r[0]);
  const touches = [];
  for (let k = 0; k < 7; k++) touches.push(elapsed(() => batch(() => store.touch(ids))));
  const update = db.prepare(`UPDATE memories SET data=json_set(data,'$.title',?,'$.updatedAt',?),canonical=canonical WHERE id=?`);
  const edits = [];
  for (let k = 0; k < 5; k++) edits.push(elapsed(() => batch(() => {
    for (const id of ids.slice(0, 100)) update.run(`标题修订${k}`, now + k, id);
  })));
  return { insertMs: insertMs.toFixed(2), touch500: median(touches), edit100: median(edits),
    bytes, walBytes: statSync(path + '-wal').size };
}
async function compare(pair, action) {
  const times = [[], []];
  let checked = 0;
  async function check(extra, i, measure) {
    const results = [];
    for (const j of i % 2 ? [1, 0] : [0, 1]) {
      const start = performance.now();
      const result = await pair[j].search({ action, limit: 8, ...extra }, {});
      if (measure) times[j].push(performance.now() - start);
      assert(!result.failed, result.text);
      results[j] = JSON.parse(result);
    }
    assert.deepEqual(results[0], results[1]);
    checked++;
    return results[0].total;
  }
  for (let i = 0; i < 22; i++) await check({}, i, i >= 5);
  for (const options of [{}, { subject: 'self' }, { includeArchived: true }, { from: now - 300000 }]) {
    const total = await check(options, 0, false);
    for (const offset of [Math.floor(total / 2), Math.max(0, total - 3), total + 1]) {
      await check({ ...options, offset }, offset, false);
    }
  }
  return { action, checked, medianMs: times.map(median) };
}
try {
  Date.now = () => now;
  globalThis.fetch = () => assert.fail('Unexpected network');
  const versions = await Promise.all([load(base), load(join(import.meta.dirname, '..'))]);
  console.log('baseline / current, 5000 rows, 5 warm-ups + 17 samples, milliseconds', process.version);
  for (const shape of ['ordered', 'shuffled', 'backfill', 'long']) {
    const pair = versions.map((v, i) => open(v, join(root, `${shape}-${i}.sqlite`)));
    try {
      const rows = sample(pair[0].store, shape);
      sample(pair[1].store, shape);
      const writes = [];
      for (const j of ['shuffled', 'long'].includes(shape) ? [1, 0] : [0, 1]) writes[j] = populate(pair[j], rows);
      const recent = await compare(pair, 'recent');
      const timeline = await compare(pair, 'timeline');
      console.log(JSON.stringify({ shape, writes, recent, timeline }));
    } finally { for (const { db } of pair) db.close(); }
  }
} finally {
  Date.now = originalNow;
  globalThis.fetch = originalFetch;
  assert.equal(realpathSync(root), root);
  assert(root.startsWith(join(realpathSync(tmpdir()), 'zhiyi-lists-')));
  rmSync(root, { recursive: true });
}
