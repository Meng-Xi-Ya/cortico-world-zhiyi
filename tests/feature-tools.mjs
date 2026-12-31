import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { defaults } from '../src/config.js';
import { Recall } from '../src/recall.js';
import { Reminders } from '../src/reminders.js';
import { Store } from '../src/store.js';
import { declarations, tools } from '../src/tools.js';
import { trustLabel } from '../src/trust.js';

function fixture(t, settings = {}) {
  let now = Date.parse('2026-12-20T08:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const events = [];
  const host = { store: { get: (cursor) => events[cursor - 1], range: () => [...events] } };
  const db = new DatabaseSync(':memory:');
  const cfg = { ...defaults(), memoryRead: true, memoryWrite: true, memoryManage: true, ...settings };
  const store = new Store(db, () => cfg);
  db.exec('CREATE TABLE writes(ts INTEGER,evidence TEXT,exempt INTEGER);');
  const recall = new Recall(db, store, () => cfg, () => '');
  const jobs = { write: (jobId, action, fn) => fn() };
  const w = { cfg, store, db, recall, jobs, host, running: true };
  w.reminders = new Reminders(w);
  w.reminders.start();
  t.after(() => { w.reminders.stop(); db.close(); });
  const calls = new Map(tools(w).map((tool) => [tool.name, tool]));
  async function call(name, action, input = {}, context) {
    const result = await calls.get('public_memory_' + name).handler({ action, ...input }, context);
    if (result.failed) throw Error(result.text);
    return JSON.parse(result);
  }
  function push(text, patch = {}) {
    const event = {
      cursor: events.length + 1,
      source: 'console',
      origin: 'internal',
      type: 'console.message',
      ts: new Date(now).toISOString(),
      meta: { body: text },
      ...patch,
    };
    events.push(event);
    return event.cursor;
  }
  return { call, cfg, store, w, push, now: () => now, advance: (ms) => { now += ms; } };
}

const original = '我和主人在南山小屋一起做了一盏彩色玻璃台灯';
const rewrite = '我在南山小屋和主人一起做了一盏彩色玻璃台灯';

for (const action of ['create', 'backfill']) test(`${action} saves a related note with new details once`, async t => {
  const { call, store, w } = fixture(t);
  const old = store.run('create', { content: original }, true);
  const input = { content: original + '送到市集展出' };
  const result = await call('write', action, input);
  assert.ok(result.id && result.id !== old.id);
  assert.deepEqual(result.similar, [old.id]);
  assert.equal(result.independent, undefined);
  assert.equal(store.raw(result.id).content, input.content);
  assert.equal(store.raw(result.id).status, action === 'backfill' ? 'candidate' : 'active');
  assert.equal((await call('write', action, input)).duplicate, true);
  assert.equal(w.db.prepare('SELECT count(*) n FROM writes').get().n, 1);
  assert.deepEqual(store.edges(), []);
});

test('a verbatim backfill can reuse its body without implicitly verifying a partial quote', async t => {
  const { call, store, push } = fixture(t);
  const content = '上次海边露营时搭了蓝色帐篷。';
  const cursor = push(content);
  const draft = { content, subject: 'shared', cursor };
  await assert.rejects(call('write', 'backfill', { ...draft, cursor: push('不是' + content) }), /原话|摘录/);
  await assert.rejects(call('write', 'backfill', { ...draft, requested: true }), /摘录/);
  const result = await call('write', 'backfill', draft);
  assert.equal(result.uncertain, false);
  assert.equal(store.raw(result.id).evidence, content);
  assert.equal(store.all().length, 1);
});

test('write audit separates persisted, duplicate, held and unverified outcomes', async t => {
  const { call, w, store } = fixture(t);
  const create = input => call('write', 'create', input);
  const first = await create({ content: original });
  assert.equal((await create({ content: original })).duplicate, true);
  assert.equal((await create({ content: rewrite })).saved, false);
  assert.equal((await create({ subject: 'owner', content: '可能偏爱简洁的回答' })).uncertain, true);
  const rows = w.db.prepare("SELECT status,id FROM operation_logs WHERE action='create' ORDER BY seq").all();
  assert.deepEqual(rows.map(r => r.status), ['success', 'duplicate', 'held', 'unverified']);
  assert.equal(rows[1].id, first.id);
  assert.equal(rows[2].id, null);
  assert.equal(store.all().length, 2);
});

test('unambiguous relation aliases work without merging or overwriting another relation', async t => {
  const { call, store } = fixture(t);
  const from = (await call('write', 'create', { content: '第一次学画素描', relation: 'supplement' })).id;
  const to = (await call('write', 'create', { content: '画好了铅笔速写' })).id;
  await call('write', 'supplement', { id: from, content: '加上了光影练习', relation: 'supplement' });
  assert.match(store.raw(from).content, /光影练习/);
  assert.deepEqual(store.eventChildren(from), []);
  await assert.rejects(call('manage', 'link', { from, to, relation: 'next', type: 'cause' }), /type/);
  assert.deepEqual(store.edges(), []);
  const linked = await call('manage', 'link', { from, to, relation: 'next' });
  assert.equal(linked.type, 'next');
  assert.equal(store.edges().length, 1);
  await call('manage', 'unlink', { from, to, relation: 'next', version: linked.version });
  assert.deepEqual(store.edges(), []);
});

test('related keeps direction, version, subject and page order while reading only distinct neighbors', async t => {
  const { call, store, cfg } = fixture(t);
  const create = (content, subject) => store.run('create', { content, subject }, true).id;
  const root = create('湖边摄影', 'self'), a = create('冲洗底片', 'owner'), b = create('湖畔漫步', 'shared');
  const other = create('清洗相机', 'self');
  for (const [from, to, type] of [[a, root, 'cause'], [other, b, 'related'], [root, b, 'next'], [root, a, 'supports']])
    store.run('link', { from, to, type }, true);
  store.run('archive', { id: a }, true);
  const edges = store.edges().filter(e => e.from === root || e.to === root);
  t.mock.method(store, 'all', () => assert.fail('unexpected full read'));
  const views = t.mock.method(store, 'view');
  const page = args => call('search', 'related', { id: root, limit: 2, ...args });
  const first = await page({});
  assert.deepEqual(views.mock.calls.map(c => c.arguments[0].id).sort(), [a, b].sort());
  assert.deepEqual([first.total, first.next], [3, 2]);
  const last = await page({ offset: first.next });
  assert.deepEqual([last.total, last.items.length, last.next], [3, 1, null]);
  const items = [...first.items, ...last.items];
  assert.deepEqual(items.map(({ target, ...edge }) => edge), edges);
  assert.deepEqual(items.map(e => e.target.id), [a, b, a]);
  assert.deepEqual(await page({ subject: 'owner' }), { total: 2, next: null, items: [items[0], items[2]] });
  await assert.rejects(page({ id: 'M0000000000000000' }), /记忆不存在/);
  cfg.memoryRead = false;
  await assert.rejects(page({}), /未授权/);
});

test('recent and timeline fill pages after dynamic filtering and keep row order for tied timestamps', async t => {
  const { call, store, now, advance } = fixture(t);
  const ids = Array.from({ length: 7 }, (_, i) => store.run('create', {
    content: `模拟活动${i}`, subject: i === 4 ? 'owner' : 'self', occurredAt: now() - (i % 2) * 1000,
    ...(i === 5 ? { expiresAt: now() + 1000 } : {}),
  }, true).id);
  store.run('archive', { id: ids[3] }, true);
  advance(2000);
  t.mock.method(store, 'all', () => assert.fail('unexpected full read'));
  for (const [action, order] of [['recent', [6, 2, 1, 0]], ['timeline', [6, 2, 0, 1]]]) {
    const page = offset => call('search', action, { offset, subject: 'self', limit: 3 });
    const first = await page(0), last = await page(first.next);
    assert.deepEqual([first.total, first.next, last.total, last.next], [4, 3, 4, null]);
    assert.deepEqual([...first.items, ...last.items].map(m => m.id), order.map(i => ids[i]));
    assert.equal((await call('search', action, { includeArchived: true })).total, 7);
  }
});

test('recent and timeline match a full stable sort across repeated trims, ties and out-of-range pages', async t => {
  const { call, store, now, w } = fixture(t);
  const seed = store.run('create', { content: '分页对照' }, true);
  const sample = store.raw(seed.id);
  const insert = w.db.prepare('INSERT INTO memories(id,data,canonical) VALUES(?,?,?)');
  for (let i = 1; i <= 137; i++) {
    const id = 'M' + i.toString(16).padStart(16, '0');
    const m = {
      ...sample, id, content: `分页样本${i}`, subject: i % 3 ? 'self' : 'owner',
      updatedAt: now() - Math.floor(i / 4), occurredAt: (i * 7 % 13) * 1000,
      status: i % 9 ? 'active' : 'archived', expiresAt: i % 7 ? 0 : now() - 1,
    };
    insert.run(id, JSON.stringify(m), m.content);
  }
  const all = store.all();
  for (const [action, field] of [['recent', 'updatedAt'], ['timeline', 'occurredAt']]) {
    for (const filter of [{ subject: 'self' }, { includeArchived: true }]) {
      const ordered = all.filter(m => filter.includeArchived || (m.subject === filter.subject && m.status === 'active'))
        .sort((a, b) => b[field] - a[field]);
      const limit = 5;
      for (let offset = 0; offset < ordered.length + limit; offset += limit) {
        const result = await call('search', action, { ...filter, offset, limit });
        assert.equal(result.total, ordered.length);
        assert.equal(result.next, offset + limit < ordered.length ? offset + limit : null);
        assert.deepEqual(result.items.map(m => m.id), ordered.slice(offset, offset + limit).map(m => m.id));
      }
    }
  }
});

test('parallel creates and backfills share a queue without losing independent notes', async t => {
  const { call, store, w } = fixture(t, { maxNewHour: 10, maxNewDay: 10 });
  const add = content => call('write', 'create', { content });
  const results = await Promise.all([add('晨间湖边观鸟'), add('下午制作木工模型'),
    call('write', 'backfill', { content: '周末练习书法' })]);
  assert.equal(new Set(results.map(x => x.id)).size, 3);
  const same = await Promise.all([add(original), add(original), add(original)]);
  assert.equal(same.filter(x => x.duplicate).length, 2);
  assert.equal(store.all().length, 4);
  const pending = [add('在港湾拍照'), add('阅读旧书')];
  w.revoked = { memoryWrite: Symbol() };
  await Promise.all(pending.map(p => assert.rejects(p, /撤销/)));
  assert.equal(store.all().length, 4);
});

test('queued proof is captured at submission and a failed request cannot block the queue', async t => {
  const { call, push, w, store } = fixture(t, { maxNewHour: 10 });
  const cursor = push(original);
  const first = call('write', 'create', { content: '读完散文集' });
  const next = call('write', 'backfill', { content: original, cursor, evidence: original });
  const last = call('write', 'create', { content: '参观农业展览' });
  w.host.store.get(cursor).meta.body += '补充';
  await Promise.all([first, assert.rejects(next, /核对期间已变化/), last]);
  assert.equal(store.all().length, 2);
});

for (const memoryRead of [true, false]) test(`numeric facts survive exact matching, read=${memoryRead}`, async t => {
  const { call, store } = fixture(t, { memoryRead, maxNewHour: 10, maxNewDay: 10 });
  for (const [a, b] of [['散步1.5小时', '散步15小时'], ['气温-5度', '气温5度'], ['会议1:23', '会议12:3']]) {
    store.run('create', { content: a }, true);
    assert.ok((await call('write', 'create', { content: b })).id);
    await call('write', 'create', { content: b + '。' });
  }
  assert.equal(store.all().length, 6);
});

test('failed accounting rolls back new rows and leaves confirmation usable', async t => {
  const { call, store, w } = fixture(t);
  store.run('create', { content: original }, true);
  const { independent } = await call('write', 'create', { content: rewrite });
  w.db.exec(`CREATE TRIGGER reject_write BEFORE INSERT ON writes BEGIN SELECT RAISE(ABORT,'quota error'); END`);
  const retry = () => call('write', 'create', { content: rewrite, independent });
  await assert.rejects(retry(), /quota error/);
  await assert.rejects(call('write', 'backfill', { content: '旧船曾停靠小岛' }), /quota error/);
  assert.equal(store.all().length, 1);
  w.db.exec('DROP TRIGGER reject_write');
  assert.ok((await retry()).id);
});

test('high similarity pauses before quota, returns at most three minimal candidates and never merges', async t => {
  const { call, store, w } = fixture(t, { maxNewHour: 1 });
  const network = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network'); });
  for (const suffix of ['留念', '拍照', '展示', '试灯', ''])
    store.run('create', { content: original + suffix, summary: '台灯'.repeat(100) }, true);
  const count = () => w.db.prepare('SELECT count(*) n FROM writes').get().n;
  const input = { content: rewrite, title: '另一盏台灯' };
  const paused = await call('write', 'create', input);
  assert.equal(paused.saved, false);
  assert.equal(paused.candidates.length, 3);
  for (const row of paused.candidates) {
    assert.ok(row.reason && row.summary.length <= 120 && row.id && row.title);
    assert.ok(!('content' in row || 'evidence' in row || 'source' in row));
  }
  assert.equal(count(), 0);
  assert.equal(store.all().length, 5);
  const retry = { ...input, independent: paused.independent };
  await assert.rejects(call('write', 'create', { ...retry, content: original }), /失效/);
  await assert.rejects(call('write', 'create', { ...retry, title: '偷换标题' }), /失效/);
  await assert.rejects(call('write', 'backfill', retry), /失效/);
  await assert.rejects(call('write', 'update', { ...retry, id: paused.candidates[0].id }), /只用于/);
  const saved = await call('write', 'create', retry);
  assert.ok(saved.id);
  assert.deepEqual(await call('write', 'create', retry), { ok: true, duplicate: true, id: saved.id });
  await assert.rejects(call('write', 'create', { ...retry, independent: 'invalid' }), /失效/);
  w.revoked = { memoryRead: Symbol() };
  await assert.rejects(call('write', 'create', retry), /失效/);
  assert.equal(store.all().length, 6);
  assert.equal(count(), 1);
  assert.deepEqual(store.edges(), []);
  assert.equal(network.mock.callCount(), 0);
  assert.ok(store.run('create', { content: original + '完成' }, true).id, 'manual entry does not pause');
});

test('confirmation is tied to the current request, evidence, permissions, expiry and live candidate', async t => {
  const { call, store, cfg, w, advance, push } = fixture(t);
  const first = store.run('create', { content: original }, true);
  const input = { content: rewrite, evidence: rewrite, cursor: push(rewrite) };
  const attempt = async () => {
    const result = await call('write', 'backfill', input);
    assert.equal(result.saved, false);
    return { ...input, independent: result.independent };
  };
  const expired = await attempt();
  advance(600_001);
  await assert.rejects(call('write', 'backfill', expired), /失效/);
  const edited = await attempt();
  store.run('update', { id: first.id, title: '已修订' }, true);
  await assert.rejects(call('write', 'backfill', edited), /失效/);
  const revoked = await attempt();
  cfg.memoryRead = false;
  await assert.rejects(call('write', 'backfill', revoked), /未授权/);
  cfg.memoryRead = true;
  w.revoked = { memoryRead: Symbol() };
  await assert.rejects(call('write', 'backfill', revoked), /失效/);
  const changed = await attempt();
  w.host.store.get(1).meta.body += '另有解释';
  await assert.rejects(call('write', 'backfill', changed), /失效/);
  const retry = await attempt();
  cfg.maxNewHour = 0;
  await assert.rejects(call('write', 'backfill', retry), /额度/);
  cfg.maxNewHour = 1;
  assert.equal((await call('write', 'backfill', retry)).uncertain, false);
  assert.equal(store.all().length, 2);
});

test('an independent confirmation cannot attach to an event whose meaning changed', async t => {
  const { store, call } = fixture(t);
  const { id } = store.run('create', { content: '我在小屋参加了手工课。' }, true);
  store.run('create', { content: original }, true);
  const input = { id, content: rewrite };
  const paused = await call('write', 'backfill', input);
  assert.equal(paused.saved, false);
  store.run('update', { id, content: '我在展厅第一次参加了绘画比赛。' }, true);
  await assert.rejects(call('write', 'backfill', { ...input, independent: paused.independent }), /失效/);
  assert.equal(store.eventChildren(id).length, 0);
});

test('unverified ordinary create stays unverified after pause; evidence failure is checked first', async t => {
  const { store, call } = fixture(t);
  const input = { subject: 'owner', content: rewrite };
  store.run('create', { subject: 'owner', content: original }, true);
  await assert.rejects(call('write', 'create', { ...input, evidence: '不可信摘录' }), /核对/);
  const paused = await call('write', 'create', input);
  assert.equal(paused.saved, false);
  const result = await call('write', 'create', { ...input, independent: paused.independent });
  assert.equal(result.uncertain, true);
  assert.equal(store.raw(result.id).status, 'candidate');
});

test('write-only and protected matches never disclose existing identifiers or candidate text', async t => {
  const { store, call, cfg } = fixture(t, { maxNewHour: 50 });
  for (const flag of ['sensitive', 'localOnly', 'suppressed', 'locked', 'writeOnly']) {
    const content = `${flag} ${original}`;
    cfg.memoryRead = flag !== 'writeOnly';
    const m = store.run('create', { content, [flag]: true }, true);
    assert.deepEqual(await call('write', 'create', { content }), { ok: true });
    const result = await call('write', 'create', { content: `${flag} ${rewrite}` });
    assert.ok(result.id && result.id !== m.id && !result.candidates);
    store.run('archive', { id: result.id }, true);
  }
});

test('in-flight cancellation, evidence edits, concurrent inserts and revoke/regrant cannot commit', async t => {
  const { store, w, call, push } = fixture(t);
  const input = { content: rewrite, cursor: push(rewrite), evidence: rewrite };
  const run = () => call('write', 'create', input);
  const changed = run();
  w.host.store.get(1).meta.body += '补充';
  await assert.rejects(changed, /核对期间已变化/);
  for (const key of ['memoryRead', 'memoryWrite']) {
    const pending = run();
    w.revoked = { ...w.revoked, [key]: Symbol() };
    await assert.rejects(pending, /撤销/);
  }
  const controller = new AbortController();
  const aborted = call('write', 'create', input, { signal: controller.signal });
  controller.abort(Error('取消本次写入'));
  await assert.rejects(aborted, /取消/);
  const stale = run();
  store.run('create', { content: original }, true);
  await assert.rejects(stale, /失效/);
  const { independent } = await run();
  const both = await Promise.allSettled([1, 2].map(() => call('write', 'create', { ...input, independent })));
  assert.equal(both.filter(x => x.status === 'fulfilled' && x.value.id).length, 1);
  assert.equal(store.all().length, 2);
  assert.equal(w.db.prepare('SELECT count(*) n FROM writes').get().n, 1);
});

test('known separate days keep identical activities with or without read access', async t => {
  const { call, cfg, store, now } = fixture(t, { maxNewHour: 6 });
  for (const read of [true, false]) {
    cfg.memoryRead = read;
    const content = read ? '在桥头跑完日常路线' : '准时出发绕湖散步';
    const add = days => call('write', 'create', { content, occurredAt: now() - days * 86400000 });
    const a = await add(1), b = await add(2);
    assert.ok(a.id && b.id && a.id !== b.id);
    assert.deepEqual(await add(2), read ? { ok: true, duplicate: true, id: b.id } : { ok: true });
  }
  assert.equal(store.all().length, 4);
});

test('backfill checks evidence, quota, duplicate days and live write permission', async (t) => {
  const { call, cfg, store, w, push, now } = fixture(t, { maxNewHour: 2 });
  const content = '我们在松林营地第一次搭帐篷。';
  const data = { subject: 'shared', content, occurredAt: now() - 86_400_000 };
  await assert.rejects(call('write', 'create', { ...data, requested: true }), /可信|原始/);
  await assert.rejects(call('write', 'backfill', { ...data, cursor: 999, evidence: content }), /没有可核对/);
  await assert.rejects(call('write', 'backfill', { ...data, evidence: '' }), /可信|原始/);
  await assert.rejects(call('write', 'backfill', { ...data, requested: true }), /可信|原始/);
  assert.equal(store.all().length, 0);
  const pending = call('write', 'backfill', data);
  cfg.memoryWrite = false;
  await assert.rejects(pending, /未授权/);
  assert.equal(store.all().length, 0);
  cfg.memoryWrite = true;
  const first = await call('write', 'backfill', data);
  assert.equal(first.uncertain, true);
  assert.deepEqual(await call('write', 'backfill', data), { ok: true, duplicate: true, id: first.id });
  assert.equal(store.raw(first.id).confirmCount, 0);
  assert.equal(store.raw(first.id).evidence, '');
  assert.equal(store.raw(first.id).confirmedAt, 0);

  const sameTextOtherDay = { ...data, occurredAt: now() - 172_800_000 };
  const hints = await call('reflect', 'find_existing', sameTextOtherDay);
  assert.equal(hints.items.find((x) => x.id === first.id).exact, false);
  const second = await call('write', 'backfill', { ...sameTextOtherDay, evidence: content, cursor: push(content) });
  assert.notEqual(second.id, first.id);
  assert.equal(second.uncertain, false);
  assert.equal(store.raw(second.id).evidence, content);
  await assert.rejects(call('write', 'backfill', { content: '另一次从江滩出发。' }), /额度/);
  assert.equal(store.all().length, 2);
  assert.equal(w.db.prepare('SELECT count(*) n FROM writes').get().n, 2);
});

test('ordinary no-evidence notes become protected candidates without widening write capabilities', async (t) => {
  const { call, cfg, store, w, now } = fixture(t, { memoryRead: false, ownerSuggest: true });
  const note = {
    subject: 'owner', kind: 'preference', title: '彩绘素材', summary: '主人偏好彩绘瓷片。',
    content: '主人收集用于彩绘的深蓝色瓷片。', tags: ['彩绘'], mood: '放松',
    occurredAt: now() - 86_400_000, expiresAt: now() + 86_400_000,
    tier: 'important', sensitive: true, localOnly: false, suppressed: true,
  };
  cfg.memoryWrite = false;
  await assert.rejects(call('write', 'create', note), /未授权/);
  cfg.memoryWrite = true;
  const saved = await call('write', 'create', note);
  assert.equal(saved.uncertain, true);
  const row = store.raw(saved.id);
  for (const [key, value] of Object.entries(note)) {
    if (key === 'localOnly') assert.equal(row[key], true, 'sensitive notes remain local');
    else assert.deepEqual(row[key], value, key);
  }
  assert.equal(row.status, 'candidate');
  assert.equal(row.evidence, '');
  assert.equal(row.provider, '');
  assert.equal(row.confirmCount, 0);
  assert.deepEqual(await call('write', 'create', note), { ok: true }, 'write-only duplicate does not reveal the id');
  await assert.rejects(call('search', 'read', { id: saved.id }), /未授权/);
  await assert.rejects(call('write', 'create', { ...note, requested: true, saveUnverified: true }), /不能用于/);
  await assert.rejects(call('write', 'confirm', { id: saved.id, saveUnverified: true }), /不能用于/);
  await assert.rejects(call('write', 'create', { ...note, jobId: 'synthetic-job', saveUnverified: true }), /不能用于/);
  await assert.rejects(call('owner', 'suggest', { patch: { preferredName: '青花' } }), /原始/);
  await assert.rejects(call('write', 'create', { ...note, id: saved.id, saveUnverified: true }), /既有编号/);
  await assert.rejects(call('write', 'create', { ...note, content: 'API_KEY=TEST-not-a-real-key' }), /凭据/);
  w.jobs.job = { id: 'synthetic-job' };
  await assert.rejects(call('write', 'create', { ...note, content: '另一条偏好。' }), /整理任务/);
  assert.equal(store.all().length, 1);
  assert.deepEqual(w.db.prepare('SELECT evidence, exempt FROM writes').all().map((x) => ({ ...x })), [
    { evidence: '', exempt: 0 },
  ]);
});

test('old excerpts fail clearly, reuse input for unverified save, and old cursors can still verify', async (t) => {
  const { call, store, push, now, advance } = fixture(t);
  const old = '去年我们在山坡露台看过蓝色风车。';
  const cursor = push(old);
  advance(11 * 60_000);
  const draft = {
    subject: 'shared', title: '山坡露台', content: old, evidence: old, tags: ['风车'], occurredAt: now() - 86_400_000,
  };
  await assert.rejects(call('write', 'backfill', draft), (e) => {
    assert.match(e.message, /不在最近 10 分钟内.*未保存.*saveUnverified: true/u);
    assert(!e.message.includes(old));
    return true;
  });
  assert.equal(store.all().length, 0);
  const unverified = await call('write', 'backfill', { ...draft, saveUnverified: true });
  const row = await call('search', 'read', { id: unverified.id });
  assert.equal(row.content, draft.content);
  assert.equal(row.occurredAt, draft.occurredAt);
  assert.equal(row.title, draft.title);
  assert.deepEqual(row.tags, draft.tags);
  assert.equal(row.trust, '未核实补记');
  assert.equal(row.evidence, '');
  assert.equal(row.provider, '');

  const verified = await call('write', 'backfill', { ...draft, cursor, occurredAt: draft.occurredAt - 86_400_000 });
  const fromOriginal = await call('search', 'read', { id: verified.id });
  assert.equal(fromOriginal.uncertain, false);
  assert.equal(fromOriginal.evidence, old);
  assert.equal(fromOriginal.source, `可信原话补记 · console:${cursor}`);
  assert.equal(fromOriginal.trust, '普通记录', 'host provenance is not independent confirmation');

  const recent = '今天我们新装了一座松木书架。';
  push(recent);
  const created = await call('write', 'create', { subject: 'shared', content: recent, evidence: recent });
  assert.equal((await call('search', 'read', { id: created.id })).evidence, recent);
  const invalid = { content: '黄铜摆件在钟楼展柜。', evidence: '工作区摘录，非宿主证据', suppressed: true };
  await assert.rejects(call('write', 'create', invalid), /无可信匹配.*saveUnverified: true/u);
  const fallback = await call('write', 'create', { ...invalid, saveUnverified: true });
  const saved = store.raw(fallback.id);
  assert.equal(saved.content, invalid.content);
  assert.equal(saved.suppressed, true);
  assert.equal(saved.evidence, '');
});

test('failed or changed host evidence cannot silently become a checked note', async (t) => {
  const { call, store, w, push } = fixture(t);
  const content = '我们在灰岩坡上搭了三脚架。';
  const cursor = push(content);
  push(content, { source: 'workspace', type: 'note' });
  await assert.rejects(call('write', 'backfill', { content, evidence: content, cursor: 2 }), /非|不是可信/u);
  push(content);
  await assert.rejects(call('write', 'backfill', { content, evidence: content }), /不唯一/u);
  const pending = call('write', 'backfill', { content, evidence: content, cursor });
  const get = w.host.store.get;
  w.host.store.get = (id) => ({ ...get(id), meta: { body: `不是原始版本：${content}` } });
  await assert.rejects(pending, /核对期间已变化.*saveUnverified: true/u);
  assert.equal(store.all().length, 0);
});

test('only whole, independent and relevant new words can confirm a revised backfill', async (t) => {
  const { call, store, push, advance } = fixture(t);
  const old = '我和主人在青山湖边第一次坐木船。';
  const corrected = '我和主人在青山湖边第一次划皮艇。';
  const previous = push(old);
  advance(1000);
  const { id } = await call('write', 'backfill', {
    subject: 'shared', content: old, title: '第一次坐木船', tags: ['比赛'], mood: '兴奋',
  });
  assert.equal((await call('search', 'read', { id })).occurredAt, null);
  await assert.rejects(call('write', 'confirm', { id }), /可信|原始/);
  await assert.rejects(call('write', 'confirm', { id, evidence: old, cursor: previous }), /晚于最近修改/);
  await assert.rejects(call('write', 'confirmBackfill', { id }), /无效参数/);
  await call('write', 'update', { id, summary: '也可能是别的船。', status: 'conflict' });
  for (let i = 0; i < 2; i++) {
    const found = await call('search', 'search', { query: '青山湖边' });
    assert(!found.items.some((m) => m.id === id));
    assert(found.uncertain.some((m) => m.id === id && m.uncertain));
  }
  assert.equal(store.raw(id).status, 'candidate');
  assert.equal(store.raw(id).confirmCount, 0);
  advance(1000);
  const negative = push('不对，不是' + old);
  await assert.rejects(call('write', 'confirm', { id, evidence: old, cursor: negative }), /整条/);
  const unrelated = '今天雨很大，办公室提前关门。';
  await assert.rejects(call('write', 'confirm', { id, evidence: unrelated, content: unrelated,
    cursor: push(unrelated) }), /旧事细节/);
  const cursor = push(corrected);
  await assert.rejects(call('write', 'confirm', { id, evidence: corrected, cursor, content: corrected,
    summary: '木船比赛获胜' }), /标题和摘要/);
  const result = await call('write', 'confirm', { id, evidence: corrected, cursor, content: corrected });
  assert.equal(result.uncertain, false);
  const updated = await call('search', 'read', { id });
  assert.equal(updated.status, 'active');
  assert.equal(updated.confirmCount, 1);
  assert.equal(updated.trust, '有确认依据');
  assert.equal(updated.content, corrected);
  assert(updated.source.endsWith(' · console:' + cursor));
  assert.equal(updated.tags.length, 0);
  assert.equal(updated.mood, '');
  assert(!updated.title.includes('木船'));
  assert(!updated.summary.includes('别的船'));
  assert((await call('search', 'history', { id })).items.some((m) => m.content === old && m.uncertain));
  await assert.rejects(call('write', 'confirm', { id, evidence: corrected, cursor }), /此依据已使用/);
});

test('search summaries, detail, history and event views share factual trust labels', async (t) => {
  const { call, store, push, advance } = fixture(t);
  const regular = store.run('create', { content: '星港钟亭有一只印花木箱。' }, true);
  const conjecture = store.run('create', { content: '星港钟亭可能重新开放。', status: 'candidate' }, true);
  const disputed = store.run('create', { content: '星港钟亭是不是上周迁址存在分歧。', status: 'conflict' }, true);
  const draft = await call('write', 'backfill', { content: '星港钟亭曾经展示手摇木偶。' });
  const proof = '我见过星港钟亭的那只印花木箱。';
  advance(1000);
  await call('write', 'confirm', { id: regular.id, evidence: proof, cursor: push(proof) });
  const search = await call('search', 'search', { query: '星港钟亭' });
  assert.equal(search.items.find((m) => m.id === regular.id).trust, '有确认依据');
  assert.equal(search.uncertain.find((m) => m.id === draft.id).trust, '未核实补记');

  await call('manage', 'merge_event', { id: regular.id, to: disputed.id, relation: 'conflict' });
  const read = await call('search', 'read', { id: regular.id });
  assert.equal(read.trust, trustLabel(store.raw(regular.id)));
  assert.equal(trustLabel({ ...read, confirmationStale: true }), '可信度未明');
  assert.equal(read.event.items.find((m) => m.id === disputed.id).trust, '争议');
  assert.equal((await call('search', 'read', { id: conjecture.id })).trust, '推测');
  assert.equal((await call('search', 'history', { id: regular.id })).items[0].trust, '普通记录');

  advance(1000);
  await call('write', 'update', { id: regular.id, content: '星港钟亭的箱子换成金属了。' });
  assert.equal((await call('search', 'read', { id: regular.id })).trust, '可信度未明');
  assert.equal(trustLabel({ ...regular, source: '', confidence: 1, recallCount: 900 }), '可信度未明');
  assert.equal(trustLabel({ ...regular, confidence: 1, recallCount: 900 }), '普通记录');
  assert.equal(trustLabel({ status: 'archived', previous: 'candidate', backfill: true }), '未核实补记');
  assert.equal(trustLabel({ status: 'archived', previous: 'conflict', confirmedAt: 9 }), '争议');
});

test('event attachments preserve subject and uncertainty; stale undo is rejected', async (t) => {
  const { call, cfg, store, w } = fixture(t);
  const content = '和主人在红溪公园参加绘画接力。';
  const main = store.run('create', { content, subject: 'owner' }, true);
  const args = { id: main.id, content, subject: 'shared', relation: 'conflict' };
  const failedDraft = { ...args, cursor: 999, evidence: content };
  await assert.rejects(call('write', 'backfill', failedDraft), /找不到该游标.*saveUnverified: true/u);
  cfg.memoryManage = false;
  await assert.rejects(call('write', 'backfill', { ...failedDraft, saveUnverified: true }), /未授权.*memoryManage/u);
  cfg.memoryManage = true;
  const child = await call('write', 'backfill', { ...failedDraft, saveUnverified: true });
  assert.equal(child.attached, true);
  assert.equal(child.uncertain, true);
  const view = await call('search', 'read', { id: main.id });
  assert.equal(view.content, main.content);
  assert.deepEqual(view.event.items.map(({ subject, uncertain }) => [subject, uncertain]), [
    ['owner', false], ['shared', true],
  ]);
  assert.equal(view.event.items[1].eventRelation, 'conflict');
  assert.equal(view.event.items[1].eventVersion, child.version);
  const duplicate = await call('write', 'backfill', args);
  assert.equal(duplicate.id, child.id);
  assert.equal(duplicate.attached, false);
  await assert.rejects(call('manage', 'unmerge_event', { id: main.id, to: child.id }), /原同事件/);
  await call('manage', 'unmerge_event', { id: main.id, to: child.id, version: child.version });
  const renewed = await call('manage', 'merge_event', { id: main.id, to: child.id });
  assert.notEqual(renewed.version, child.version);
  await assert.rejects(call('manage', 'unmerge_event', { id: main.id, to: child.id, version: child.version }),
    /归属|变化/);
  store.run('update', { id: child.id, localOnly: true }, true);
  assert.equal((await call('search', 'read', { id: main.id })).event, undefined);
  w.jobs.job = { id: 'synthetic-job' };
  await assert.rejects(call('manage', 'merge_event', { id: main.id, to: child.id }), /整理期间/);
  await assert.rejects(call('write', 'backfill', { content }), /整理任务不能/);
});

test('relation reflection is read-only, local, and revocation-safe; edge undo is versioned', async (t) => {
  const { call, cfg, store } = fixture(t);
  const network = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network'); });
  const content = '周末在红溪公园的银杏展跑接力，借了蓝色秒表。';
  const x = store.run('create', { title: '银杏展接力', content, subject: 'owner' }, true);
  const y = store.run('create', { title: '银杏展接力', content, subject: 'shared' }, true);
  const result = await call('reflect', 'relation_candidates');
  assert(result.items.some(({ from, to, type }) => [from, to].includes(x.id) && [from, to].includes(y.id) &&
    type === 'related'));
  assert.equal(store.edges().length, 0);
  assert.equal(network.mock.callCount(), 0);
  const pending = call('reflect', 'relation_candidates');
  cfg.memoryRead = false;
  await assert.rejects(pending, /未授权/);
  await assert.rejects(call('manage', 'link', { from: x.id, to: y.id, type: 'related' }), /未授权/);
  cfg.memoryRead = true;
  const { version } = await call('manage', 'link', { from: x.id, to: y.id, type: 'related' });
  assert.match(version, /^[0-9a-f]{32}$/u);
  await assert.rejects(call('manage', 'link', { from: x.id, to: y.id, type: 'related' }), /已存在/);
  const args = { from: x.id, to: y.id, type: 'related', version };
  await assert.rejects(call('manage', 'unlink', { ...args, version: '0'.repeat(32) }), /关联已变更/);
  await call('manage', 'unlink', args);
  await call('manage', 'ignore_relation', { from: x.id, to: y.id });
  assert.equal((await call('reflect', 'relation_candidates')).total, 0);
});

test('versioned model reminders require authorization and formal unfinished commitments', async (t) => {
  const { call, cfg, now, w } = fixture(t, { reminderEnabled: false });
  assert.equal(declarations.length, 5);
  const { id } = await call('write', 'create', { kind: 'commitment', content: '我约好下午整理书架。' });
  const { id: unverified } = await call('write', 'backfill', { kind: 'commitment', content: '也许还要借书。' });
  const times = { remindAt: now() + 3600_000, dueAt: now() + 7200_000 };
  await assert.rejects(call('manage', 'set_reminder', { id, ...times }), /授权约定提醒/);
  cfg.reminderEnabled = true;
  await assert.rejects(call('manage', 'set_reminder', { id: unverified, ...times }), /正式待办/);
  await assert.rejects(call('manage', 'reminder_status'), /缺少目标/);
  assert.equal((await call('manage', 'reminder_status', { id })).status, 'none');
  const scheduled = await call('manage', 'set_reminder', { id, ...times });
  assert.equal(scheduled.status, 'scheduled');
  assert.match(scheduled.remindAtText, /2026-12-20 09:00:00.*北京时间/);
  const snooze = await call('manage', 'snooze_reminder', { id, version: scheduled.version,
    remindAt: now() + 5400_000, dueAt: null });
  assert.equal(snooze.dueAt, null);
  await assert.rejects(call('manage', 'cancel_reminder', { id, version: scheduled.version }), /变化/);
  assert.equal((await call('manage', 'cancel_reminder', { id })).status, 'cancelled');
  assert.equal(w.store.raw(id).done, false);
  await call('manage', 'set_reminder', { id, ...times });
  await call('manage', 'complete', { id });
  assert.equal(w.reminders.run('reminderStatus', { id }).status, 'cancelled');
});
