import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { defaults } from '../src/config.js';
import { Recall } from '../src/recall.js';
import { findExisting, ignoreRelation, jobRelationCandidates, relationCandidates } from '../src/relations.js';
import { initLogs, recordOperation } from '../src/logs.js';
import { Store } from '../src/store.js';
import { DAY } from '../src/time.js';
import { tools } from '../src/tools.js';

const occurredAt = Date.UTC(2025, 5, 10, 6);
const sha = (text) => createHash('sha256').update(text).digest('hex');
const includesPair = ({ items }, a, b) => items.some(({ from, to }) =>
  (from === a.id && to === b.id) || (from === b.id && to === a.id));

function fixture(t, file = ':memory:') {
  const cfg = {
    ...defaults(), memoryRead: true, embeddingEnabled: true, autoIndex: true, rerankEnabled: true,
    provider: 'openai', baseUrl: 'https://memory.invalid/v1', model: 'fixture',
  };
  const db = new DatabaseSync(file);
  t.after(() => db.close());
  const store = new Store(db, () => cfg);
  const recall = new Recall(db, store, () => cfg);
  const make = (a) => store.run('create', { occurredAt, ...a }, true);
  const vector = (m, elements, args = {}) => db.prepare('INSERT OR REPLACE INTO recall_vectors VALUES (?,?,?,?)').run(
    m.id, args.provider ?? sha(JSON.stringify([cfg.provider, cfg.baseUrl, cfg.model])),
    args.hash ?? sha(Array.from(`${m.title}\n${m.summary}`).slice(0, 1200).join('')),
    Buffer.from(Float32Array.from(elements).buffer)
  );
  return { w: { store, recall, cfg }, make, db, vector };
}

test('read logs do not interrupt an organizer scan across pages', async t => {
  const { w, make, db } = fixture(t);
  initLogs(db);
  const touched = make({ content: '晨跑训练记录与路线' });
  for (let i = 0; i < 134; i++) make({ content: `晨跑训练记录${i}` });
  t.mock.method(w.store, 'all', () => assert.fail('整理扫描不应在分页间全量读取记忆'));
  const before = w.store.raw(touched.id).recallCount;
  const review = jobRelationCandidates(w, { events: [{ text: '晨跑训练记录' }] });
  recordOperation(db, { category: 'memory', source: 'model', action: 'read' });
  w.store.touch([touched.id]);
  assert.equal((await review).checked, 8);
  assert.equal(w.store.raw(touched.id).recallCount, before + 1);
});

test('organizer scan detects business changes but can retry after rollback', async t => {
  const { w, make, db } = fixture(t);
  const review = () => jobRelationCandidates(w, { events: [] });
  const { first, same, next } = events(make);
  db.exec('BEGIN');
  await assert.rejects(review(), /记忆事务尚未结束/);
  db.exec('ROLLBACK');
  assert.equal((await review()).checked, 0);

  const inserted = make({ content: '编号样本用于合成删除' });
  const link = { from: first.id, to: same.id, type: 'related' };
  for (const mutate of [
    () => make({ content: '编号样本用于合成新增' }),
    () => w.store.run('update', { id: first.id, title: '合成标题修改' }, true),
    () => db.prepare('DELETE FROM memories WHERE id=?').run(inserted.id),
    () => w.store.run('link', link, true),
    () => w.store.run('unlink', link, true),
    () => w.store.ignoreRelation(first.id, next.id),
  ]) {
    const pending = review();
    mutate();
    await assert.rejects(pending, /记忆已变化/);
  }
  const pending = review();
  db.exec('BEGIN');
  db.prepare("UPDATE memories SET data=json_set(data,'$.title',?) WHERE id=?").run('将要回滚的修改', first.id);
  db.exec('ROLLBACK');
  assert.equal((await pending).checked, 0);
  assert.equal(w.store.raw(first.id).title, '合成标题修改');

  const blocked = review();
  db.exec('BEGIN');
  await assert.rejects(blocked, /记忆事务尚未结束/);
  db.exec('ROLLBACK');
  assert.equal((await review()).checked, 0);
});

test('organizer scan observes only the configured vectors while semantics are enabled', async t => {
  const { w, make, db, vector } = fixture(t);
  const { first, same, next } = events(make);
  vector(first, [1, 0]);
  vector(same, [0.99, 0.01]);
  const review = () => jobRelationCandidates(w, { events: [] });
  assert.equal((await review()).semanticCount, 2);

  let pending = review();
  vector(next, [1, 0], { provider: 'inactive-fixture' });
  assert.equal((await pending).semanticCount, 2);
  for (const mutate of [
    () => vector(first, [0.8, 0.2]),
    () => vector(first, [1, 0], { provider: 'inactive-fixture' }),
    () => db.prepare('DELETE FROM recall_vectors WHERE id=?').run(same.id),
    () => { w.cfg.model = 'changed-fixture'; },
  ]) {
    pending = review();
    mutate();
    await assert.rejects(pending, /记忆已变化/);
  }
  w.cfg.embeddingEnabled = false;
  pending = review();
  vector(first, [1, 0]);
  assert.equal((await pending).semanticCount, 0);
});

test('organizer scan still invalidates commits from another SQLite connection', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'zhiyi-relations-'));
  const file = join(directory, 'fixture.sqlite');
  const { w, make } = fixture(t, file);
  const writer = new DatabaseSync(file);
  t.after(() => { writer.close(); rmSync(directory, { recursive: true, force: true }); });
  const item = make({ content: '外部连接合成变更' });
  const pending = jobRelationCandidates(w, { events: [] });
  writer.prepare("UPDATE memories SET data=json_set(data,'$.title',?) WHERE id=?").run('外部编辑后的标题', item.id);
  await assert.rejects(pending, /记忆已变化/);
  assert.equal(w.store.raw(item.id).title, '外部编辑后的标题');
});

test('organizer delivery filters memories that expire while the scan is yielding', async t => {
  const { w, make } = fixture(t);
  let now = Date.UTC(2026, 11, 31);
  t.mock.method(Date, 'now', () => now);
  const { first, same } = events(make);
  const expiring = make({ ...same, content: `${same.content}又拍到一张。`, expiresAt: now + 5 });
  for (let i = 0; i < 128; i++) make({ content: `无关的合成钟表编号 ${i}` });
  const job = { touchedIds: [first.id], events: [{ text: first.content }] };
  const before = await jobRelationCandidates(w, job);
  assert(before.items.some(({ id }) => id === expiring.id));
  assert(before.pairs.some(({ from, to }) => from === expiring.id || to === expiring.id));
  const pending = jobRelationCandidates(w, job);
  now += 5;
  const delivered = await pending;
  assert(delivered.items.some(({ id }) => id === same.id));
  assert(!delivered.items.some(({ id }) => id === expiring.id));
  assert(!delivered.pairs.some(({ from, to }) => from === expiring.id || to === expiring.id));
  assert(!delivered.stamps.has(expiring.id));
  assert(!delivered.visibleIds.has(expiring.id));
});

test('unrelated edges leave backfill pagination stable', async t => {
  const { w, make, db } = fixture(t);
  const query = { title: '茶园散步', limit: 1 };
  const [north, south] = ['走过北门茶园', '绕行南门茶园'].map(content => make({ title: query.title, content }));
  const x = make({ content: '钢琴练习' }), y = make({ content: '钢琴考级' });
  const first = await findExisting(w, query);
  assert.equal(first.total, 2);
  const next = { ...query, snapshot: first.snapshot, offset: first.next };
  const second = await findExisting(w, next);
  t.mock.method(w.store, 'edges', () => assert.fail('补录首读和复核均不应读取关系'));
  const pending = findExisting(w, next);
  w.store.run('link', { from: x.id, to: y.id, type: 'related' }, true);
  assert.deepEqual(await pending, second);
  assert.deepEqual(await findExisting(w, next), second);
  db.prepare("UPDATE memories SET data=json_set(data,'$.eventRoot',?) WHERE id=?").run(north.id, south.id);
  await assert.rejects(findExisting(w, next), /重新扫描/);
  assert.deepEqual((await findExisting(w, query)).items.map(({ id }) => id), [north.id]);
});

test('public organizer and backfill scans cannot resume after read permission is restored', async t => {
  const { w, make, db } = fixture(t);
  initLogs(db);
  const { first } = events(make);
  Object.assign(w, { running: true, db, revoked: {}, jobs: {} });
  const run = tools(w).find(({ name }) => name === 'public_memory_reflect').handler;
  const organize = { action: 'relation_candidates', jobId: 'fixture' };
  const backfill = { action: 'find_existing', content: first.content };

  for (const args of [organize, backfill]) {
    const job = args === organize ? { events: [], touchedIds: [first.id] } : undefined;
    let delivered = 0;
    w.jobs = { job, requireActiveJob: () => job, recordReview: () => delivered++ };
    const pending = run(args);
    w.cfg.memoryRead = false;
    w.revoked = { ...w.revoked, memoryRead: Symbol('memoryRead') };
    w.cfg.memoryRead = true;
    assert.deepEqual(await pending, { failed: true, text: '权限已撤销，请重新发起操作' });
    assert.equal(delivered, 0);
    const result = JSON.parse(await run(args));
    if (job) {
      assert.equal(delivered, 1);
      assert.equal(result.anchors[0].id, first.id);
    } else assert(result.total > 0);
  }
});

function events(make) {
  const first = make({
    title: '北山观测报告', kind: 'profile', subject: 'owner', tags: ['北山观测'],
    content: '北山栈桥观测白鹭迁徙，用银灰望远镜拍下水面倒影，登记三张照片。',
  });
  const same = make({
    title: '白鹭观察', kind: 'experience', subject: 'shared', tags: ['北山观测'],
    content: '我们在北山栈桥观测白鹭迁徙。银灰望远镜里看见水面倒影，还留下了照片。',
  });
  const next = make({
    title: '观测后续复盘', kind: 'experience', subject: 'self', tags: ['北山观测'], occurredAt: occurredAt + DAY,
    content: '隔天我们续做北山栈桥观测的复盘，用银灰望远镜补拍白鹭迁徙和水面倒影。',
  });
  return { first, same, next };
}

test('offers cross-subject/type same and next with no writes or network requests', async (t) => {
  const { w, make, db } = fixture(t);
  const { first, same, next } = events(make);
  const topic1 = make({ title: '春季工作坊', tags: ['工作坊'], content: '画纸折成小船，蓝墨浸在杯子里。' });
  const topic2 = make({ title: '春季工作坊', tags: ['工作坊'], content: '程序测试通过，红线连到焊接电路。',
    occurredAt: occurredAt + 3 * DAY });
  const angular = make({ title: '螺旋传感器', tags: ['传感器'], content: '更换传感器支架，测试角度漂移。' });
  const later = make({ title: '温度传感器', tags: ['传感器'], content: '温度检测结果保持平稳。',
    occurredAt: occurredAt + DAY });
  const external = t.mock.method(globalThis, 'fetch', () => { throw Error('扫描不可产生网络请求'); });
  const before = db.prepare('SELECT total_changes() AS count').get().count;
  const result = await relationCandidates(w, { limit: 50 });
  assert.equal(result.semanticCount, 0);
  assert.equal(result.next, null);
  assert.equal(result.total, result.items.length);
  assert(result.items.some((x) => x.from === first.id && x.to === same.id && x.type === 'same' &&
    x.fromTitle === first.title && x.toTitle === same.title && x.reasons.length > 0));
  assert(result.items.some((x) => x.from === first.id && x.to === next.id && x.type === 'next'));
  assert.equal(includesPair(result, topic1, topic2), false, 'title and shared topic are insufficient');
  assert.equal(includesPair(result, angular, later), false, 'date order by itself is not continuity');
  assert.equal(external.mock.callCount(), 0);
  assert.equal(db.prepare('SELECT total_changes() AS count').get().count, before);
  assert.deepEqual(w.store.edges(), []);
});

test('excludes restricted, inactive, aggregated, connected and ignored records, but not roots', async (t) => {
  const { w, make, db } = fixture(t);
  const { first, same, next } = events(make);
  const root = w.store.raw(first.id);
  const restricted = ['sensitive', 'localOnly', 'suppressed'].map((flag) =>
    make({ ...root, subject: 'owner', content: `${root.content}${flag}保护`, [flag]: true }));
  const absent = [
    ...restricted,
    make({ ...root, content: `${root.content}未核实`, status: 'candidate' }),
    make({ ...root, content: `${root.content}过期`, expiresAt: occurredAt }),
    make({ ...root, content: `${root.content}已聚合` }),
  ];
  const child = absent.at(-1);
  db.prepare("UPDATE memories SET data=json_set(data,'$.eventRoot',?) WHERE id=?").run(first.id, child.id);
  assert(includesPair(await relationCandidates(w, { limit: 50 }), first, same));
  assert(![...(await relationCandidates(w, { limit: 50 })).items].some((p) =>
    absent.some(({ id }) => id === p.from || id === p.to)));
  assert.throws(() => ignoreRelation(w, { from: first.id, to: child.id }), /无法忽略/);
  w.store.run('link', { from: same.id, to: first.id, type: 'supports' }, true);
  const firstPage = await relationCandidates(w, { limit: 1 });
  assert.equal(firstPage.total, 2);
  const [from, to] = [first.id, next.id].sort();
  assert.deepEqual(ignoreRelation(w, { from: to, to: from }), { from, to, ignored: true });
  assert.deepEqual(ignoreRelation(w, { from, to }), { from, to, ignored: true });
  assert.deepEqual(w.store.ignoredRelations().map((entry) => ({ ...entry })), [{ from, to }]);
  await assert.rejects(relationCandidates(w, { offset: firstPage.next, snapshot: firstPage.snapshot }), /重新扫描/);
  const result = await relationCandidates(w, { limit: 50 });
  assert.equal(includesPair(result, first, same), false);
  assert.equal(includesPair(result, first, next), false);
  assert.equal(result.total, 1);
});

test('checks explicit and implicit pagination and refuses revoked / concurrently changed scans', async (t) => {
  const { w, make } = fixture(t);
  const { first } = events(make);
  const [a, all] = await Promise.all([relationCandidates(w, { limit: 1 }), relationCandidates(w, { limit: 50 })]);
  assert.equal(a.next, 1);
  const b = await relationCandidates(w, { limit: 1, offset: a.next, snapshot: a.snapshot });
  assert.equal(b.snapshot, a.snapshot);
  assert.deepEqual([a.items[0], b.items[0]], all.items.slice(0, 2));
  assert.deepEqual((await relationCandidates(w, { limit: 50, offset: 2 })).items, all.items.slice(2));

  const denied = relationCandidates(w, {}, () => { if (!w.cfg.memoryRead) throw Error('用例撤销读取权限'); });
  w.cfg.memoryRead = false;
  await assert.rejects(denied, /撤销读取权限/);
  w.cfg.memoryRead = true;
  const pending = relationCandidates(w);
  w.store.run('update', { id: first.id, title: '观测报告已改题' }, true);
  await assert.rejects(pending, /检查期间数据已变更/);
  await assert.rejects(relationCandidates(w, { offset: a.next, snapshot: a.snapshot }), /重新扫描/);
});

test('uses event time for same-day continuations and does not infer it from creation time', async (t) => {
  const { w, make } = fixture(t);
  const { first } = events(make);
  const sameDayLater = make({
    title: '银灰望远镜后续复盘', tags: ['北山观测'], occurredAt: occurredAt + 2 * 3_600_000,
    content: '复盘北山栈桥观测白鹭迁徙，用银灰望远镜额外拍下水面倒影，登记两张照片。',
  });
  const noDate = w.store.run('create', { ...first, subject: 'self', title: '观测补登', occurredAt: undefined }, true);
  assert.equal(noDate.occurredAt, noDate.createdAt);
  const result = await relationCandidates(w, { limit: 50 });
  assert(result.items.some((x) => x.from === first.id && x.to === sameDayLater.id && x.type === 'next'));
  assert(result.items.some((x) => x.from === first.id && x.to === noDate.id && x.type === 'related'));
});

test('uses fresh comparable vectors only, and invalidates pagination after cache changes', async (t) => {
  const { w, make, db, vector } = fixture(t);
  const a = make({ title: '织布课', tags: ['梭织练习'], content: '蓝丝进了练习机，织出菱纹。' });
  const b = make({ title: '整理工位', tags: ['梭织练习'], content: '把练习机送回仓库，另记耗材。' });
  const bad = make({ title: '旧向量', content: '这些字从没进入现在的向量库。' });
  const old = make({ title: '换过模型', content: '当时使用的是另一套模型。' });
  const dimensional = make({ title: '另一维度', content: '向量维度与当前缓存不配套。' });
  const nonfinite = make({ title: '无效浮点', content: '缓存字节可读但非有效向量。' });
  vector(a, [1, 0]);
  vector(b, [0.99, 0.05]);
  vector(bad, [1, 0], { hash: 'stale' });
  vector(old, [1, 0], { provider: 'former-provider' });
  vector(dimensional, [1, 0, 0]);
  vector(nonfinite, [NaN, 0]);
  const cached = await relationCandidates(w);
  assert.equal(cached.semanticCount, 2);
  assert(cached.items.some((e) => e.reasons.includes('已有同模型向量相近') && e.type === 'related'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recall_vectors').get().n, 6, 'read-only; do not prune');
  vector(b, [0, 1]);
  await assert.rejects(relationCandidates(w, { snapshot: cached.snapshot }), /重新扫描/);
  w.cfg.embeddingEnabled = false;
  assert.equal((await relationCandidates(w)).semanticCount, 0);
});

test('can recall paraphrases on the same known date, but vectors never establish event identity alone', async (t) => {
  const { w, make, vector } = fixture(t);
  const a = make({ title: '旅程启程', content: '登上轮船离开河口。' });
  const b = make({ title: '水路出发', content: '乘渡艇驶出码头。' });
  const unrelatedDay = make({ title: '登船', content: '桥边泛舟当作消遣。', occurredAt: occurredAt + DAY });
  assert.equal(includesPair(await relationCandidates(w), a, b), false);
  for (const m of [a, b, unrelatedDay]) vector(m, [1, 0]);
  const result = await relationCandidates(w);
  assert(includesPair(result, a, b));
  assert.equal(result.items.find((x) => [a.id, b.id].includes(x.from) && [a.id, b.id].includes(x.to)).type, 'related');
  assert.equal(includesPair(result, a, unrelatedDay), false);
});

test('ranks actual evidence globally and rejects newer same-day templates with or without vectors', async (t) => {
  const { w, make, vector } = fixture(t);
  const { first, same, next } = events(make);
  const objects = ['天文馆', '按摩店', '配音室', '马戏团', '游泳馆', '火车站', '炸货铺', '书法展', '武术班', '照相馆'];
  const templates = objects.map((object) => make({ title: `${object}工作日常`, tags: ['工作'],
    content: `会议结束后上传资料，按模板提交编号，记录系统处理结果，业务对象是${object}。` }));
  const verify = (result) => {
    assert.equal(result.total, 3, 'do not trade away the true pairs or keep template pairs');
    assert(includesPair(result, first, same));
    assert(includesPair(result, first, next));
    assert(includesPair(result, same, next));
    assert(result.items.every((p) => !templates.some((m) => m.id === p.from || m.id === p.to)));
    const duplicate = result.items.find((p) => p.type === 'same');
    assert(duplicate.reasons.some((text) =>
      text.startsWith('共有细节词：') && /北山|栈桥|白鹭|迁徙|望远镜|倒影/u.test(text)), duplicate.reasons.join('；'));
    assert(duplicate.reasons.some((text) => text.includes('日期相同，仅作')));
    const continuation = result.items.find((p) => p.from === first.id && p.to === next.id);
    assert(continuation.reasons.some((text) => /较晚记录有“(后续|复盘)”线索/u.test(text)));
  };
  verify(await relationCandidates(w));
  for (const m of templates) vector(m, [1, 0]);
  verify(await relationCandidates(w));
  const paraphrases = [
    make({ title: '离港行程', content: '登上轮船离开河口。', occurredAt: occurredAt + 5 * DAY }),
    make({ title: '水路出发', content: '乘渡艇驶出码头。', occurredAt: occurredAt + 5 * DAY }),
  ];
  for (const m of paraphrases) vector(m, [0, 1]);
  const ranked = await relationCandidates(w, { limit: 1 });
  assert.equal(ranked.total, 4);
  assert(includesPair(ranked, first, same), 'newer vector-only pairs cannot outrank detailed local evidence');
});

test('keeps ambiguous vectors out of otherwise empty same-day suggestions', async (t) => {
  const { w, make, vector } = fixture(t);
  const [a, b, c] = [
    make({ title: '旅程启程', tags: ['工作'], content: '登上轮船离开河口。' }),
    make({ title: '水路出发', tags: ['工作'], content: '乘渡艇驶出码头。' }),
    make({ title: '缝补领子', tags: ['工作'], content: '挑中一段靛蓝布料来补旧衣。' }),
  ];
  vector(a, [1, 0]);
  vector(b, [0.999, 0.02]);
  vector(c, [0, 1]);
  const isolated = await relationCandidates(w);
  assert.equal(isolated.total, 1);
  assert(includesPair(isolated, a, b));
  assert(isolated.items[0].reasons.some((text) => text.includes('互为突出向量近邻')));
  vector(c, [0.99, 0.04]);
  assert.equal((await relationCandidates(w)).total, 0);
  ignoreRelation(w, { from: a.id, to: c.id });
  assert.equal((await relationCandidates(w)).total, 0, 'ignoring a competitor does not manufacture uniqueness');
});

test('frequently reused vectors cannot win but still count as same-day competition', async (t) => {
  const { w, make, vector } = fixture(t);
  const a = make({ title: '离港行程', content: '登上轮船离开河口。' });
  const b = make({ title: '水路出发', content: '乘渡艇驶出码头。' });
  vector(a, [1, 0]);
  vector(b, [0.999, 0.02]);
  for (let i = 1; i <= 9; i++) {
    const d = make({ title: `无关事项${i}`, content: `随手抄下木牌编号${i}。`, occurredAt: occurredAt + i * DAY });
    vector(d, [1, 0]);
  }
  assert.equal(includesPair(await relationCandidates(w), a, b), false, 'corpus-wide byte reuse rules out vector alone');
  vector(a, [1, 0.01]);
  assert(includesPair(await relationCandidates(w), a, b), 'a distinct near-neighbor can still qualify');
  const rival = make({ title: '缝补领子', content: '挑中一段靛蓝布料来补旧衣。' });
  vector(rival, [1, 0]);
  assert.equal(includesPair(await relationCandidates(w), a, b), false, 'reused rival still closes the cosine margin');
});

test('counts all dense exact matches and retrieves deep pages with no gaps or duplicates', async (t) => {
  const { w, make, db } = fixture(t);
  const source = make({ title: '窗台植物观察', content: '铜叶秋海棠在玻璃温室长出许多鲜红嫩叶。' });
  const n = 24;
  const insert = db.prepare('INSERT INTO memories VALUES (?,?,?)');
  const known = new Set([source.id]);
  for (let i = 1; i < n; i++) {
    const id = `M${i.toString(16).padStart(16, '0')}`;
    insert.run(id, JSON.stringify({ ...source, id }), source.content);
    known.add(id);
  }
  const first = await relationCandidates(w, { limit: 50 });
  assert.equal(first.total, n * (n - 1) / 2);
  const all = first.items.slice();
  for (let offset = first.next; offset !== null;) {
    const page = await relationCandidates(w, { limit: 50, offset, snapshot: first.snapshot });
    assert.equal(page.total, first.total);
    assert(page.next === null || page.next > offset);
    all.push(...page.items);
    offset = page.next;
  }
  assert.equal(all.length, first.total);
  assert.equal(new Set(all.map(({ from, to }) => [from, to].sort().join('/'))).size, first.total);
  assert(all.every(({ from, to, type }) => known.has(from) && known.has(to) && from !== to && type === 'same'));
  const overlap = await relationCandidates(w, { limit: 25, offset: 120, snapshot: first.snapshot });
  assert.deepEqual(overlap.items, all.slice(120, 145));
  assert.equal((await relationCandidates(w, { offset: 500, snapshot: first.snapshot })).next, null);
});

test('finds prior entries without merging cross-subject copies or exposing restricted entries', async (t) => {
  const { w, make, db } = fixture(t);
  const { first, same } = events(make);
  const cross = make({ ...first, subject: 'shared', kind: 'experience' });
  const pending = make({ ...first, subject: 'self', title: '未核实补记', content: `${first.content}载入演练`,
    status: 'candidate' });
  db.prepare("UPDATE memories SET data=json_set(data,'$.backfill',json('true')) WHERE id=?").run(pending.id);
  const secret = make({ ...first, title: '受限资料', content: `${first.content}受限`, localOnly: true });
  const out = await findExisting(w, { ...first, limit: 20 });
  assert.equal(out.semanticCount, 0);
  assert.equal(out.items[0].id, first.id);
  assert.equal(out.items[0].exact, true);
  assert.equal(out.items.find((x) => x.id === cross.id).exact, false);
  assert(out.items.some((x) => x.id === pending.id && x.status === 'candidate'));
  assert(out.items.some((x) => x.id === same.id));
  assert(!out.items.some((x) => x.id === secret.id));
  const anotherDay = await findExisting(w, { ...first, occurredAt: occurredAt + DAY });
  const sameText = anotherDay.items.find((x) => x.id === first.id);
  assert.equal(sameText.exact, false);
  assert(sameText.reasons.includes('正文一致，但已知事件日期不同'));
  const { snapshot, ...empty } = await findExisting(w, { title: '不存在的齐奥尔科夫斯基公式' });
  assert.match(snapshot, /^[0-9a-f]{64}$/u);
  assert.deepEqual(empty, { items: [], total: 0, next: null, truncated: false, semanticCount: 0 });
  await assert.rejects(findExisting(w, { tags: [1] }), /无效/);
  await assert.rejects(findExisting(w, {}), /填写/);
});

test('find_existing ranks the full result set and pages it under one query snapshot', async (t) => {
  const { w, make, db } = fixture(t);
  const content = '铜叶秋海棠在玻璃温室长出许多鲜红嫩叶。';
  const root = make({ title: '窗台植物观察', content });
  const known = [root.id];
  const insert = db.prepare('INSERT INTO memories VALUES (?,?,?)');
  for (let i = 1; i < 57; i++) {
    const id = `M${i.toString(16).padStart(16, '0')}`;
    insert.run(id, JSON.stringify({ ...root, id }), content);
    known.push(id);
  }
  const external = t.mock.method(globalThis, 'fetch', () => { throw Error('查找已有记忆不可请求网络'); });
  const before = db.prepare('SELECT total_changes() AS count').get().count;
  const first = await findExisting(w, { content, limit: 50 });
  assert.equal(first.total, 57);
  assert.equal(first.items.length, 50);
  assert.equal(first.next, 50);
  assert.equal(first.truncated, true);
  // Other first-page queries, including the internal backfill shape, must not invalidate this continuation.
  await findExisting(w, { content: '无关查询', backfill: true });
  const rest = await findExisting(w, {
    act: 'find_existing', content: ` ${content} `, tags: [], kind: 'experience', subject: 'self', occurredAt: 0,
    offset: first.next, limit: 8, snapshot: first.snapshot,
  });
  assert.equal(rest.snapshot, first.snapshot);
  assert.equal(rest.total, first.total);
  assert.equal(rest.next, null);
  assert.equal(rest.truncated, false);
  const all = [...first.items, ...rest.items];
  assert.deepEqual(all.map(({ id }) => id), known.sort());
  assert(all.every(({ exact }) => exact));
  const pastEnd = await findExisting(w, { content, offset: Number.MAX_SAFE_INTEGER, snapshot: first.snapshot });
  assert.deepEqual(pastEnd, { ...rest, items: [] });
  assert.equal(external.mock.callCount(), 0);
  assert.equal(db.prepare('SELECT total_changes() AS count').get().count, before);
});

test('find_existing rejects changed query, changed data and revoked asynchronous scans', async (t) => {
  const { w, make, db } = fixture(t);
  const { first, same } = events(make);
  const query = { content: first.content, title: first.title, tags: first.tags, limit: 1 };
  const page = await findExisting(w, query);
  assert.equal(page.next, 1);
  const next = { ...query, offset: page.next, snapshot: page.snapshot };
  await assert.rejects(findExisting(w, { ...next, snapshot: undefined }), /重新扫描/);
  await assert.rejects(findExisting(w, { ...next, snapshot: '0'.repeat(64) }), /重新扫描/);
  for (const changed of [
    { title: same.title }, { content: same.content }, { summary: '补述' }, { tags: [] },
    { kind: 'profile' }, { subject: 'shared' }, { occurredAt: occurredAt + DAY },
  ]) await assert.rejects(findExisting(w, { ...next, ...changed }), /重新扫描/);

  const newlyAdded = make({ title: '新增观测', content: first.content });
  await assert.rejects(findExisting(w, next), /重新扫描/);
  const afterInsert = await findExisting(w, query);
  assert.equal(afterInsert.total, page.total + 1);
  const pending = findExisting(w, { ...next, snapshot: afterInsert.snapshot });
  db.prepare('DELETE FROM memories WHERE id=?').run(newlyAdded.id);
  await assert.rejects(pending, /检查期间数据已变更/);
  await assert.rejects(findExisting(w, { ...next, snapshot: afterInsert.snapshot }), /重新扫描/);

  const beforeUpdate = await findExisting(w, query);
  w.store.run('update', { id: first.id, title: '观测报告已改题' }, true);
  await assert.rejects(findExisting(w, { ...next, snapshot: beforeUpdate.snapshot }), /重新扫描/);
  const revoked = findExisting(w, query, () => { if (!w.cfg.memoryRead) throw Error('用例撤销读取权限'); });
  w.cfg.memoryRead = false;
  await assert.rejects(revoked, /撤销读取权限/);
});
