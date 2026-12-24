import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpus, platform, release } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.ZHIYI_BENCH_ROOT ? resolve(process.env.ZHIYI_BENCH_ROOT) : null;
const sha = (text) => createHash('sha256').update(text).digest('hex');
const day = 86_400_000;
const date = Date.UTC(2025, 5, 10, 6);
const createdAt = date + 2000 * day;
const providerInfo = ['openai', 'https://memory.invalid/v1', 'relations-fixture'];
const vecDim = 32;
const seed = 0x20261223;
const fetchWas = globalThis.fetch;
globalThis.fetch = () => { throw Error('离线基准不允许发送网络请求'); };

const row = (label, title, content, tags, eventAt = date, vector = 0) =>
  ({ label, title, content, tags, occurredAt: eventAt, vector });
// Fixed labels: all omitted pairs are reviewed negatives in this small, independent fixture.
const relatedRows = [
  row('A', '北山观测报告', '北山栈桥观测白鹭迁徙，用银灰望远镜拍下水面倒影，登记三张照片。', ['北山观测'], date, 1),
  row('B', '白鹭观察', '我们在北山栈桥观测白鹭迁徙。银灰望远镜里看见水面倒影，还留下了照片。', ['北山观测'], date, 1),
  row('C', '观测后续复盘', '隔天我们续做北山栈桥观测的复盘，用银灰望远镜补拍白鹭迁徙和水面倒影。',
    ['北山观测'], date + day, 1),
  row('D', '陶艺体验', '窑炉出罐，青瓷花瓶上的莲花釉面开出两条细纹。', ['青瓷烧制'], date + 2 * day, 2),
  row('E', '出窑记录', '莲花花瓶从窑炉取出，青瓷的釉面露出细细的双线。', ['青瓷烧制'], date + 2 * day, 2),
  row('F', '太阳能观测', '午间用黑曜石镜片观测日食，镜片映出椭圆形光斑，绘下轨迹。', ['日食观测'], date, 3),
  row('G', '日食数据复核', '黑曜石镜片记录了日食的椭圆形光斑，用纸拓下轨迹。', ['日食观测'], date + day, 3),
  row('H', '童年旅程启程', '登上轮船离开河口。', ['端午出门'], date + 4 * day, 4),
  row('I', '水路出发', '乘渡艇驶出码头。', ['端午出门'], date + 4 * day, 4),
  row('J', '日常项目记录', '会议结束后上传资料，按模板提交编号，记录系统处理结果，业务对象是天文馆。', ['工作'], date, 5),
  row('K', '会议总结', '会议结束后上传资料，按模板提交编号，记录系统处理结果，业务对象是按摩店。', ['工作'], date, 5),
  row('L', '统计备注', '会议结束后上传资料，按模板提交编号，记录系统处理结果，业务对象是配音室。', ['工作'], date, 5),
  row('M', '后续记录', '会议结束后上传资料，按模板提交编号，记录系统处理结果，业务对象是马戏团。', ['工作'], date + day, 5),
  row('N', '购物备注', '会议结束后上传资料，按模板提交编号，记录系统处理结果，业务对象是游泳馆。', ['工作'], date, 5),
  row('O', '账单备注', '会议结束后上传资料，按模板提交编号，记录系统处理结果，业务对象是火车站。', ['工作'], date, 5),
  row('P', '提交结果', '会议结束后上传资料，按模板提交编号，记录系统处理结果，业务对象是炸货铺。', ['工作'], date, 5),
  row('Q', '会议后续', '会议结束后上传资料，按模板提交编号，记录系统处理结果，业务对象是书法展。', ['工作'], date, 5),
  row('R', '工作日常', '会议结束后上传资料，按模板提交编号，记录系统处理结果，业务对象是武术班。', ['工作'], date, 5),
  row('S', '报账事项', '会议结束后上传资料，按模板提交编号，记录系统处理结果，业务对象是照相馆。', ['工作'], date, 5),
  row('T', '市集随笔', '清单上买来蓝色亚麻、葡萄籽油和棉球袋。', ['活动'], date, 0),
  row('U', '木工学徒', '刨去榆木毛刺，榫卯用过细锉后紧密拼接。', ['活动'], date, 0),
  row('V', '糕点制作', '裹糖栗子配烤梨，拌入晒干桔皮一起上桌。', ['活动'], date, 5),
  row('W', '夜间归途', '骑单车穿过隧道回家。', ['周六晚归'], date + 6 * day, 6),
  row('X', '返程', '踩着脚踏车过了山洞到住所。', ['周六晚归'], date + 6 * day, 6),
  row('Y', '修复旧琴', '在梧桐巷修好胡桃木提琴，换上银色琴弦，校准琴桥。', ['维修小记'], date, 7),
  row('Z', '提琴维修', '梧桐巷的胡桃木提琴修好了，银色琴弦已换，琴桥也校准了。', ['维修小记'], date, 7),
  row('a', '周六晚归', '地铁站旁便利店购买牛奶。', ['周六晚归'], date + 6 * day, 8),
  row('b', '维修小记', '拆开旧座钟后清洁摆轮和发条。', ['维修小记'], date, 9),
];
const expectedRelations = new Map([
  ['AB', 'same'], ['AC', 'next'], ['BC', 'next'], ['DE', 'same'], ['FG', 'related'], ['HI', 'related'],
  ['WX', 'related'], ['YZ', 'same'],
]);

function noiseRows(count, dense) {
  let random = seed;
  const draw = () => {
    random ^= random << 13;
    random ^= random >>> 17;
    random ^= random << 5;
    return random >>> 0;
  };
  // The ordinary corpus has distinct titles; the dense corpus deliberately reuses most
  // bigrams and the title to measure the cost of incidental candidates separately.
  const denseText = '会议结束后上传资料，按模板提交编号，记录系统处理结果，业务对象是';
  return Array.from({ length: count }, (_, i) => {
    const glyphs = Array.from({ length: 23 }, () => String.fromCodePoint(0x4e00 + draw() % 20000)).join('');
    return row(String(i), dense ? '固定格式' : glyphs.slice(0, 9), dense ? `${denseText}${glyphs.slice(0, 7)}。` : glyphs,
      ['记录'], dense ? date : date + day * (20 + i % 101), dense ? 5 : 6 + i % (vecDim - 6));
  });
}

async function fixture(path, fixtures, withVectors) {
  const module = (name) => import(pathToFileURL(join(path, 'src', name)).href);
  const [{ defaults }, { Store }, { relationCandidates }] = await Promise.all([
    module('config.js'), module('store.js'), module('relations.js'),
  ]);
  const db = new DatabaseSync(':memory:');
  const cfg = { ...defaults(), memoryRead: true, embeddingEnabled: withVectors, autoIndex: true,
    provider: providerInfo[0], baseUrl: providerInfo[1], model: providerInfo[2] };
  const store = new Store(db, () => cfg);
  db.exec('CREATE TABLE recall_vectors(id TEXT PRIMARY KEY,provider TEXT,hash TEXT,vector BLOB)');
  const provider = sha(JSON.stringify(providerInfo));
  const write = db.prepare('INSERT INTO memories VALUES (?,?,?)');
  const save = db.prepare('INSERT INTO recall_vectors VALUES (?,?,?,?)');
  const labels = new Map();
  for (const [i, { label, title, content, tags, occurredAt, vector }] of fixtures.entries()) {
    const id = `M${i.toString(16).padStart(16, '0')}`;
    const m = { id, title, content, summary: content, tags, occurredAt, createdAt, updatedAt: createdAt,
      status: 'active', kind: 'experience', subject: 'self', tier: 'normal', confirmedAt: createdAt, confirmCount: 0 };
    write.run(id, JSON.stringify(m), content);
    labels.set(id, label);
    if (withVectors && vector) {
      const values = new Float32Array(vecDim);
      values[vector] = 1;
      save.run(id, provider, sha(`${title}\n${content}`), Buffer.from(values.buffer));
    }
  }
  const changes = () => db.prepare('SELECT total_changes() AS n').get().n;
  const before = changes();
  return { scan: (options) => relationCandidates({ store }, options), labels,
    close() { assert.equal(changes(), before, 'relation scans must not write'); db.close(); } };
}

const labelPair = (labels, item) => [labels.get(item.from), labels.get(item.to)].sort().join('');

async function quality(path, withVectors) {
  const { scan, labels, close } = await fixture(path, relatedRows, withVectors);
  try {
    const first = await scan();
    const all = [];
    for (let offset = 0; offset < first.total; offset += 50) {
      const result = await scan({ limit: 50, offset, snapshot: first.snapshot });
      all.push(...result.items);
    }
    assert.equal(all.length, first.total);
    assert.deepEqual(all.slice(0, 5), first.items);
    const keys = all.map((item) => labelPair(labels, item));
    assert.equal(new Set(keys).size, keys.length);
    const head = first.items.map((item) => labelPair(labels, item));
    return {
      vector: withVectors, total: keys.length,
      firstFive: head.map((key) => `${key}:${expectedRelations.has(key) ? '正' : '负'}`),
      firstTrue: head.filter((key) => expectedRelations.has(key)).length,
      false: keys.filter((key) => !expectedRelations.has(key)),
      missed: [...expectedRelations.keys()].filter((key) => !keys.includes(key)),
      wrongType: all.filter((item) => expectedRelations.has(labelPair(labels, item)) &&
        expectedRelations.get(labelPair(labels, item)) !== item.type).map((item) => `${labelPair(labels, item)}:${item.type}`),
    };
  } finally { close(); }
}

const percentile = (samples, p) => samples.toSorted((a, b) => a - b)[Math.ceil(samples.length * p) - 1];

async function speed(path, count, dense, withVectors, samples) {
  // Put five known positive pairs both near the front and in the oldest rows of the scan.
  const positives = relatedRows.slice(0, Math.min(7, count));
  const fixtures = [...positives.slice(0, 3), ...noiseRows(count - positives.length, dense), ...positives.slice(3)];
  const { scan, labels, close } = await fixture(path, fixtures, withVectors);
  globalThis.gc?.();
  const rssStart = process.memoryUsage().rss;
  let rssPeak = rssStart, heapPeak = process.memoryUsage().heapUsed, longestTurn = 0;
  let prev = performance.now(), watcher, watching = true;
  const monitor = () => {
    const now = performance.now();
    longestTurn = Math.max(longestTurn, now - prev);
    prev = now;
    const mem = process.memoryUsage();
    rssPeak = Math.max(rssPeak, mem.rss);
    heapPeak = Math.max(heapPeak, mem.heapUsed);
    if (watching) watcher = setImmediate(monitor);
  };
  const sample = async () => {
    const start = performance.now();
    const result = await scan();
    monitorAtEnd();
    return [performance.now() - start, result];
  };
  const monitorAtEnd = () => {
    clearImmediate(watcher);
    monitor();
  };
  watcher = setImmediate(monitor);
  try {
    const [cold, first] = await sample();
    const times = [];
    for (let i = 0; i < samples + 1; i++) {
      const [ms, result] = await sample();
      assert.equal(result.total, first.total);
      assert.deepEqual(result.items, first.items);
      if (i > 0) times.push(ms);
    }
    const round = (n) => Math.round(n * 10) / 10;
    const mib = (n) => round(n / 2 ** 20);
    const head = first.items.map((item) => labelPair(labels, item));
    if (count >= 7 && path === root) {
      assert.equal(first.total, 5, 'find all planted positives without unrelated background pairs');
      assert(head.every((key) => expectedRelations.has(key)));
    }
    return { count, dense, vector: withVectors, samples, total: first.total, first: head, coldMs: round(cold),
      medianMs: round(percentile(times, 0.5)), p95Ms: round(percentile(times, 0.95)),
      rssPeakMiB: mib(rssPeak), rssGrowthMiB: mib(rssPeak - rssStart), heapPeakMiB: mib(heapPeak),
      longestTurnMs: round(longestTurn) };
  } finally {
    watching = false;
    clearImmediate(watcher);
    close();
  }
}

try {
  const args = new Set(process.argv.slice(2));
  const runs = [...args].find((x) => x.startsWith('--samples='));
  const samples = runs ? Number(runs.slice(10)) : 5;
  assert(Number.isSafeInteger(samples) && samples > 0 && samples <= 30);
  const sizes = [...args].find((x) => x.startsWith('--sizes='));
  const counts = sizes ? sizes.slice(8).split(',').map(Number) : [100, 1000, 5000, 10000, 1500];
  assert(counts.every((n) => Number.isInteger(n) && n > 0 && n <= 10000));
  if (args.has('--backup')) assert(base, 'Set ZHIYI_BENCH_ROOT to the baseline source directory');
  const variants = [['backup', base], ['development', root]].filter(([name, dir]) => dir &&
    (!(args.has('--backup') || args.has('--development')) || args.has(`--${name}`)));
  console.log(JSON.stringify({ node: process.version, os: `${platform()} ${release()}`, cpu: cpus()[0]?.model, seed,
    vecDim, positivePairs: expectedRelations.size, negativePairs: relatedRows.length * (relatedRows.length - 1) / 2 -
      expectedRelations.size, basis: 'memory SQLite; synthetic rows; no network', samples }));
  for (const [variant, path] of variants) {
    for (const vector of [false, true]) console.log(JSON.stringify({ variant, quality: await quality(path, vector) }));
    if (args.has('--quality-only')) continue;
    for (const count of counts) for (const vector of [false, true]) {
      console.log(JSON.stringify({ variant, speed: await speed(path, count, count === 1500, vector, samples) }));
    }
  }
} finally { globalThis.fetch = fetchWas; }
