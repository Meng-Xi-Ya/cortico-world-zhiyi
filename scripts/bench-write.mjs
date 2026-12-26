// Compare explicit find_existing + create with direct guarded create. No host, disk DB or network.
// Flags: --lookup (explicit find_existing before write), --long (80-char background tails),
// --numbers (8 same-template/different-number writes per size; high-similarity conflict path).
// Heap is sampled only AFTER each tool call returns; it is not an in-call or process peak.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = process.env.ZHIYI_BENCH_ROOT || resolve(import.meta.dirname, '..');
const load = name => import(pathToFileURL(resolve(root, `src/${name}.js`)));
const { defaults } = await load('config');
const { Store } = await load('store');
const { Jobs } = await load('jobs');
const { tools } = await load('tools');
const explicit = process.argv.includes('--lookup');
const long = process.argv.includes('--long');
const numbers = process.argv.includes('--numbers');
const STRESS = 8;
const notes = [
  '我在南桥展厅试用了铜版雕刻工具', '小院里那株石榴树第一次开花了', '我把公路车的刹车片换成了陶瓷款',
  '我在港湾拍到了退潮时的礁石', '周末烤了两盘柠檬杏仁饼干', '在博物馆听了陶器修复讲座', '用松木做了一把折叠凳',
  '今天学会了给旧书装订封面', '露营那晚看见了北斗星', '整理了旧相册里的毕业合影', '第一次独立完成了木刻版画',
  '从茶山带回一罐白茶', '黄昏沿着水库走完了环湖小径', '阳台上的绣球已经变蓝', '借了新出的昆虫图鉴',
  '在社区剧场排练了开幕独白', '试着用芦苇编了一只小船',
];
const round = n => Math.round(n * 10) / 10;
for (const size of [100, 1000, 5000, 10000]) {
  const db = new DatabaseSync(':memory:');
  // Synthetic limits: 16 creates per batch, and a high autonomous quota so --numbers is not
  // throttled by the production default (6/hour).
  const cfg = { ...defaults(), jobMode: 'main', memoryRead: true, memoryWrite: true, jobCreates: 16,
    maxNewHour: 1000, maxNewDay: 10000 };
  const store = new Store(db, () => cfg);
  db.exec('CREATE TABLE writes(ts INTEGER,evidence TEXT,exempt INTEGER); BEGIN');
  for (let i = 0; i < size; i++) {
    const topic = ['河岸测绘', '园艺手册', '色彩配方', '灯塔值班'][i % 4];
    const extra = long ? Array.from({ length: 80 }, (_, j) => String.fromCharCode(0x4e00 + (i + j) % 5000)).join('') : '';
    store.modify('create', { content: `${topic}实验记录第${i}期：观察${i % 263}号样本并绘制统计表。${extra}` }, true);
  }
  db.exec('COMMIT');
  const events = [];
  const host = { pushDeferred() {}, store: {
    latestCursor: () => events.length, get: cursor => events[cursor - 1],
    range: ({ source }) => events.filter(e => e.source === source),
  } };
  const jobs = new Jobs({ db, host, store, getConfig: () => cfg });
  jobs.start();
  const api = tools({ running: true, db, store, jobs, host, cfg });
  let calls = 0, scans = 0, maxSampled = 0, lastSampled = 0, canonicalPasses = 0;
  const prepare = db.prepare.bind(db);
  db.prepare = sql => {
    const statement = prepare(sql);
    if (sql.startsWith('SELECT rowid,canonical FROM memories')) {
      const page = statement.all.bind(statement);
      statement.all = start => {
        if (start === 0) canonicalPasses++;
        return page(start);
      };
    }
    return statement;
  };
  const all = store.all.bind(store);
  store.all = () => { scans++; return all(); };
  async function call(tool, args) {
    calls++;
    const result = await api.find(a => a.name === 'public_memory_' + tool).handler(args);
    // Sampled after the handler returns: a point sample, not the in-call/process peak.
    lastSampled = process.memoryUsage().heapUsed;
    maxSampled = Math.max(maxSampled, lastSampled);
    assert.equal(result.failed, undefined, result.text);
    return JSON.parse(result);
  }
  async function add(content, job) {
    if (explicit) await call('reflect', { action: 'find_existing', content });
    const result = await call('write', { action: 'create', content, ...job });
    assert.ok(result.id && !result.duplicate && result.saved !== false);
    return result;
  }
  global.gc?.();
  const heap = process.memoryUsage().heapUsed;
  const start = performance.now();
  await add(notes[0]);
  const single = performance.now() - start;
  const singleSampled = lastSampled;
  for (const text of notes.slice(1)) events.push({
    text, source: 'console', origin: 'internal', type: 'console.message', cursor: events.length + 1,
  });
  const { jobId } = await jobs.run('runNow');
  const batch = await call('reflect', { action: 'pending', jobId });
  assert.equal(batch.events.length, 16);
  const begin = performance.now();
  for (const { text, cursor } of batch.events) await add(text, { jobId, cursor, evidence: text });
  const batchMs = performance.now() - begin;
  assert.equal(jobs.job.creates, 16);
  await call('reflect', { action: 'finish', jobId, summary: '完成模拟整理' });
  assert.equal(db.prepare('SELECT count(*) n FROM memories').get().n, size + 17);
  let numbersStress;
  if (numbers) {
    // Same topic/template as the last 河岸测绘 row (i = size - 4); with --long its 80-char tail
    // is copied too. Only the two numbers differ: each row is highly similar and must be saved,
    // never paused or treated as an exact duplicate.
    const base = size - 4;
    const extra = long
      ? Array.from({ length: 80 }, (_, j) => String.fromCharCode(0x4e00 + (base + j) % 5000)).join('')
      : '';
    const stressIds = new Set();
    let totalMs = 0, maxMs = 0;
    for (let k = 0; k < STRESS; k++) {
      const content = `河岸测绘实验记录第${base + 1000 + k}期：观察${9000 + k}号样本并绘制统计表。${extra}`;
      const beginStress = performance.now();
      const result = await add(content);
      const elapsed = performance.now() - beginStress;
      totalMs += elapsed;
      maxMs = Math.max(maxMs, elapsed);
      stressIds.add(result.id);
    }
    assert.equal(stressIds.size, STRESS, 'numbers stress: 每条同模板不同数字写入都应获得独立 id');
    assert.equal(db.prepare('SELECT count(*) n FROM memories').get().n, size + 17 + STRESS);
    numbersStress = { count: STRESS, saved: stressIds.size, totalMs: round(totalMs),
      avgMs: round(totalMs / STRESS), maxMs: round(maxMs) };
  }
  console.log(JSON.stringify({ size, explicit, long, numbers, single: round(single), batchMs: round(batchMs), calls,
    storeAll: scans, canonicalPasses,
    heapBeforeMiB: round(heap / 2 ** 20),
    singleHeapAfterReturnMiB: round((singleSampled - heap) / 2 ** 20),
    maxHeapAfterReturnDeltaMiB: round((maxSampled - heap) / 2 ** 20),
    heapSampling: 'after tool return, not in-call peak',
    ...(numbersStress ? { numbersStress } : {}) }));
  jobs.stop();
  db.close();
}
