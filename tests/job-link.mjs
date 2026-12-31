import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaults, legacyDefaults, normalizeConfig, validate } from '../src/config.js';
import { Jobs } from '../src/jobs.js';
import { operationLogs } from '../src/logs.js';
import { Recall } from '../src/recall.js';
import { linkEvidenceState } from '../src/relations.js';
import { Store } from '../src/store.js';
import { vectorFingerprint, vectorHash, vectorInput } from '../src/vectors.js';
import { jobFixture, toolCaller } from './job-fixture.mjs';

const START = Date.parse('2026-10-15T14:00:00+08:00');
const DAY = 86_400_000;

function fixture(t, overrides = {}) {
  const cfg = {
    ...defaults(),
    memoryRead: true,
    memoryWrite: true,
    memoryManage: true,
    scheduleEnabled: true,
    jobLinks: 3,
    ...overrides,
  };
  let j;
  const now = () => START;
  const { db, store, host, add, pushed } = jobFixture(t, cfg, now, () => j?.stop());
  j = new Jobs({ db, store, host, getConfig: () => cfg, now, random: () => 0.5 });
  j.start();
  const recall = new Recall(db, store, () => cfg, () => '');
  const w = { running: true, db, cfg, store, jobs: j, recall, host, revoked: {} };
  const call = toolCaller(w);
  const set = (patch) => {
    Object.assign(cfg, patch);
    for (const key of ['memoryRead', 'memoryWrite', 'memoryManage', 'jobLinkRemote']) {
      if (patch[key] === false) {
        w.revoked = { ...w.revoked, [key]: Symbol(key) };
      }
    }
    j.changed(patch);
  };
  return { db, cfg, store, j, w, host, call, add, set, pushed, run: () => j.run('runNow'), status: () => j.run('jobStatus') };
}

async function semanticFixture(t, overrides = {}, { extra = [], metadata, scheduled = false } = {}) {
  const f = fixture(t, {
    memoryWrite: false, jobMode: 'main', embeddingEnabled: true, autoIndex: false, jobLinkRemote: true,
    baseUrl: 'https://embed.invalid/v1', model: 'test-embed', rerankEnabled: true,
    rerankUrl: 'https://rank.invalid/rerank', rerankModel: 'test-rank', ...overrides,
  });
  const { recall } = f.w;
  recall.getKey = () => 'FAKE-EMBED';
  recall.getRerankKey = () => 'FAKE-RANK';
  const calls = [], server = { scores: [0.97, 0.96] };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    const stage = body.input ? 'embed' : 'rank';
    calls.push({ stage, url, body, transaction: f.db.isTransaction });
    await server.onCall?.(stage, options.signal);
    if (server.fail === stage) return new Response('private upstream error', { status: 503 });
    if (stage === 'embed') return Response.json({ data: body.input.map((_, index) => ({
      index, embedding: server.vectors?.[index] ?? [1, 0],
    })) });
    return Response.json({ results: server.scores.map((relevance_score, index) => ({ index, relevance_score })).reverse() });
  });
  const a = f.store.run('create', { title: '咖啡机维修', summary: '更换漏水的密封圈',
    content: '咖啡机漏水需要更换密封圈。仅在正文出现甲。' }, true);
  const b = f.store.run('create', { title: '香山红叶', summary: '约好去香山公园拍摄枫叶',
    content: '我们约好去香山公园拍摄枫叶。仅在正文出现乙。' }, true);
  const full = '因为咖啡机漏水需要更换密封圈，推迟了去香山公园拍摄枫叶的行程。';
  const local = f.add(full);
  const evidence = '为了等维修师傅，原定周末的出游延期了。';
  const cursor = f.add(`不要发送前文。${evidence}不要发送后文。`, { meta: metadata });
  const cursors = extra.map(text => f.add(text));
  const { jobId } = scheduled ? await f.j.check(false) : await f.run();
  await f.call('reflect', { action: 'pending', jobId });
  const review = await f.call('reflect', { action: 'relation_candidates', jobId });
  assert.deepEqual(review.items.map(m => m.id).sort(), [a.id, b.id].sort());
  assert.deepEqual(calls, []);
  const link = (patch, context) => f.call('manage', { action: 'link', type: 'related', jobId, from: a.id, to: b.id,
    cursor, evidence, reason: '模拟连线理由', ...patch }, context);
  const documents = [a, b].map(vectorInput);
  const cache = i => f.db.prepare('INSERT INTO recall_vectors VALUES(?,?,?,?)').run(
    [a, b][i].id, vectorFingerprint(f.cfg), vectorHash(documents[i]), Buffer.from(new Float32Array([1, 0]).buffer));
  return { ...f, a, b, server, calls, link, evidence, full, cursor, local, documents, cache, recall, cursors, jobId };
}

for (const embeddingEnabled of [false, true]) for (const rerankEnabled of [false, true]) {
  test(`ordinary links use only enabled services: vector=${embeddingEnabled}, rank=${rerankEnabled}`, async t => {
    const f = await semanticFixture(t, { embeddingEnabled, rerankEnabled });
    const expected = [];
    if (embeddingEnabled) expected.push({ stage: 'embed', url: 'https://embed.invalid/v1/embeddings',
      body: { model: 'test-embed', input: [f.evidence, ...f.documents] }, transaction: false });
    if (rerankEnabled) expected.push({ stage: 'rank', url: 'https://rank.invalid/rerank',
      body: { model: 'test-rank', query: f.evidence, documents: f.documents, top_n: 2 }, transaction: false });
    if (expected.length) {
      assert.ok((await f.link()).ok);
      assert.ok((await f.link()).alreadyLinked);
    } else await assert.rejects(f.link(), /两端/);
    assert.deepEqual(f.calls, expected);
    assert.equal(f.status().pending.links, Number(expected.length > 0));
    assert.equal(f.db.prepare('SELECT count(*) n FROM recall_vectors').get().n, 0);
    assert.equal(f.recall.status().today, expected.length);
    assert.doesNotMatch(JSON.stringify(operationLogs(f.db, {}).items), /维修师傅|模拟连线理由|密封圈/);
  });
}

test('search settings alone do not authorize link requests, and local linking still works', async t => {
  assert.equal(defaults().jobLinkRemote, false);
  assert.equal(legacyDefaults().jobLinkRemote, false);
  const f = await semanticFixture(t, { jobLinkRemote: false, scheduleEnabled: false });
  await assert.rejects(f.link(), /两端/);
  assert.ok((await f.link({ evidence: f.full, cursor: f.local })).ok);
  assert.deepEqual(f.calls, []);
  assert.equal(f.recall.status().today, 0);
});

test('changing log retention during a shared link check preserves its result and request budget', async t => {
  const f = await semanticFixture(t, { logDays: 30 });
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  f.server.onCall = stage => {
    if (stage === 'embed') {
      started.resolve();
      return release.promise;
    }
  };
  const first = f.link();
  await started.promise;
  f.set({ logDays: 31 });
  f.recall.configChanged({ logDays: 31 });
  const second = f.link();
  release.resolve();
  const results = await Promise.all([first, second]);
  assert.equal(results.filter(r => r.alreadyLinked).length, 1);
  assert.deepEqual(f.calls.map(r => r.stage), ['embed', 'rank']);
  assert.equal(f.status().pending.links, 1);
  assert.equal(f.store.edges().length, 1);
});

test('revoking only link consent invalidates pending checks even after regrant', async t => {
  const f = await semanticFixture(t);
  f.server.onCall = () => {
    f.set({ jobLinkRemote: false });
    f.set({ jobLinkRemote: true });
  };
  await assert.rejects(f.link());
  assert.equal(f.calls.length, 1);
  assert.equal(f.status().pending.links, 0);
  assert.deepEqual(f.store.edges(), []);
});

for (const embeddingEnabled of [false, true]) test(`concurrent links share only model work: vector=${embeddingEnabled}`, async t => {
  const f = await semanticFixture(t, { embeddingEnabled, jobLinks: 1 });
  const results = await Promise.all([f.link(), f.link()]);
  assert.equal(results.filter(r => r.alreadyLinked).length, 1);
  assert.deepEqual(f.calls.map(r => r.stage), embeddingEnabled ? ['embed', 'rank'] : ['rank']);
  assert.equal(f.recall.status().today, f.calls.length);
  assert.equal(f.store.edges().length, 1);
  assert.equal(f.status().pending.links, 1);
});

for (const change of ['direction', 'cursor', 'quote']) test(`distinct ${change} uses separate requests`, async t => {
  const f = await semanticFixture(t, { embeddingEnabled: false }, { extra: ['为了等维修师傅，原定周末的出游延期了。'] });
  f.server.scores = [0.3, 0.96];
  const patch = { direction: { from: f.b.id, to: f.a.id }, cursor: { cursor: f.cursors[0] },
    quote: { evidence: '原定周末的出游延期了。' } }[change];
  await Promise.all([assert.rejects(f.link(), /两端/), assert.rejects(f.link(patch), /两端/)]);
  assert.equal(f.calls.length, 2);
  assert.equal(f.status().pending.links, 0);
  f.server.scores = [0.98, 0.99];
  assert.ok((await f.link()).ok);
  assert.equal(f.calls.length, 3, 'failed calls are evicted');
});

for (const change of ['review', 'model']) test(`pending checks are isolated across a new ${change}`, async t => {
  const f = await semanticFixture(t, { embeddingEnabled: false });
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  f.server.onCall = () => {
    if (f.calls.length !== 1) return;
    started.resolve();
    return release.promise;
  };
  const stale = assert.rejects(f.link(), /变化|变更/);
  await started.promise;
  try {
    if (change === 'review') {
      await f.call('reflect', { action: 'relation_candidates', jobId: f.jobId });
    } else {
      f.cfg.rerankModel = 'replacement-rank';
      f.recall.configChanged();
    }
    assert.ok((await f.link()).ok);
    assert.deepEqual(f.calls.map(c => c.body.model), ['test-rank', f.cfg.rerankModel]);
  } finally { release.resolve(); }
  await stale;
  assert.equal(f.store.edges().length, 1);
  assert.equal(f.status().pending.links, 1);
});

for (const cancelAll of [false, true]) test(`shared request cancellation: all=${cancelAll}`, async t => {
  const f = await semanticFixture(t);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  f.server.onCall = (stage, signal) => {
    if (stage === 'embed') {
      started.resolve(signal);
      return release.promise;
    }
  };
  const first = new AbortController(), second = new AbortController();
  const one = f.link({}, { signal: first.signal }), two = f.link({}, { signal: second.signal });
  const signal = await started.promise;
  try {
    first.abort(Error('取消第一项'));
    await assert.rejects(one, /取消第一项/);
    assert.equal(signal.aborted, false);
    if (cancelAll) {
      second.abort(Error('取消第二项'));
      await assert.rejects(two, /取消第二项/);
      assert.equal(signal.aborted, true);
    }
  } finally { release.resolve(); }
  if (!cancelAll) assert.ok((await two).ok);
  assert.deepEqual(f.calls.map(r => r.stage), cancelAll ? ['embed'] : ['embed', 'rank']);
  assert.equal(f.store.edges().length, cancelAll ? 0 : 1);
  assert.equal(f.status().pending.links, cancelAll ? 0 : 1);
});

test('cached endpoint vectors are reused without sending their documents to the embedding provider', async t => {
  const f = await semanticFixture(t);
  f.cache(0);
  assert.ok((await f.link()).ok);
  assert.deepEqual(f.calls[0].body.input, [f.evidence, f.documents[1]]);
  assert.equal(f.db.prepare('SELECT count(*) n FROM recall_vectors').get().n, 1);
});

test('local support, directional uncertainty, generic quotes and protected events use no requests', async t => {
  const f = await semanticFixture(t);
  for (const type of ['cause', 'next', 'supports']) await assert.rejects(f.link({ type }), /两端/);
  await assert.rejects(f.link({ evidence: '为了' }), /两端/);
  f.host.store.get(f.cursor).meta = { localOnly: true };
  await assert.rejects(f.link(), /原始事件在核对期间已变化/);
  assert.ok((await f.link({ evidence: f.full, cursor: f.local })).ok);
  assert.deepEqual(f.calls, []);
});

test('an initially local-only event never leaves the host', async t => {
  const f = await semanticFixture(t, {}, { metadata: { localOnly: true } });
  await assert.rejects(f.link(), /两端/);
  assert.deepEqual(f.calls, []);
  assert.equal(f.status().pending.links, 0);
});

test('scheduled checks also need independent consent and still allow local evidence', async t => {
  const f = await semanticFixture(t, { jobLinkRemote: false }, { scheduled: true });
  assert.equal(f.status().pending.trigger, 'scheduled');
  await assert.rejects(f.link(), /两端/);
  assert.ok((await f.link({ evidence: f.full, cursor: f.local })).ok);
  assert.deepEqual(f.calls, []);
});

for (const path of ['local', 'remote']) test(`${path} checks the original event even outside the excerpt`, async t => {
  const f = await semanticFixture(t);
  const cursor = path === 'local' ? f.local : f.cursor;
  const evidence = path === 'local' ? f.full : f.evidence;
  const original = f.host.store.get(cursor);
  const get = f.host.store.get;
  for (const replacement of [null, { ...original, text: '已改写' }, { ...original, source: 'other' },
    { ...original, senderKey: 'other' }, { ...original, text: '说错了，请忽略下面这段。' + original.text }]) {
    f.host.store.get = id => id === cursor ? replacement : get(id);
    await assert.rejects(f.link({ cursor, evidence }), /原始事件|原文|可信/);
  }
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.store.edges(), []);
  assert.equal(f.status().pending.links, 0);
  f.host.store.get = get;
  assert.ok((await f.link({ cursor, evidence })).ok);
});

test('local links recheck the full text beyond the task preview under the writer lock', async t => {
  const quote = '咖啡机漏水需要更换密封圈导致去香山公园拍摄枫叶的行程推迟。';
  const f = await semanticFixture(t, {}, { extra: [quote + '甲'.repeat(600)] });
  const cursor = f.cursors[0];
  const get = f.host.store.get;
  f.host.store.get = id => {
    const event = get(id);
    return f.db.isTransaction ? { ...event, text: event.text + '乙' } : event;
  };
  await assert.rejects(f.link({ cursor, evidence: quote, type: 'cause' }), /原始事件在核对期间已变化/);
  assert.equal(f.status().pending.links, 0);
  assert.deepEqual(f.store.edges(), []);
});

test('causality needs evidence of direction, not chronology, negation or a clipped quote', async t => {
  const sequence = '上午修好咖啡机更换密封圈，下午去香山公园拍摄枫叶。';
  const clause = '咖啡机漏水更换密封圈导致香山公园拍摄枫叶的行程推迟';
  const denied = '咖啡机漏水需要更换密封圈，和推迟去香山公园拍摄枫叶的行程完全无关。';
  const f = await semanticFixture(t, {}, { extra: [sequence, denied, '并非' + clause + '。', clause + '。这句话说错了。'] });
  const cause = { cursor: f.local, evidence: f.full, type: 'cause' };
  await assert.rejects(f.link({ ...cause, from: f.b.id, to: f.a.id }), /两端|方向/);
  for (const type of ['cause', 'supports', 'next'])
    await assert.rejects(f.link({ type, evidence: sequence, cursor: f.cursors[0] }), /两端|方向/);
  for (const type of ['cause', 'related', 'supports', 'next']) {
    for (const i of [1, 2, 3])
      await assert.rejects(f.link({ type, cursor: f.cursors[i], evidence: i === 1 ? denied : clause }), /两端|方向/);
  }
  assert.equal(f.status().pending.links, 0);
  assert.deepEqual(f.calls, []);
  assert.ok((await f.link(cause)).ok);
  assert.deepEqual(f.store.edges().map(e => [e.type, e.from, e.to]), [['cause', f.a.id, f.b.id]]);
});

test('automatic links distinguish a correction or question from unrelated negative context', async t => {
  const quote = '咖啡机漏水更换密封圈导致香山公园拍摄枫叶的行程推迟';
  const extra = [quote + '吗？', '如果' + quote + '，就改去图书馆。', quote + '。这两件事其实无关。',
    quote + '。晚餐菜单和预算无关。'];
  const f = await semanticFixture(t, {}, { extra });
  for (const cursor of f.cursors.slice(0, 3)) {
    await assert.rejects(f.link({ cursor, evidence: quote, type: 'cause' }), /两端|方向/);
  }
  assert.equal(f.status().pending.links, 0);
  assert.ok((await f.link({ cursor: f.cursors[3], evidence: quote, type: 'cause' })).ok);
  assert.deepEqual(f.store.edges().map(e => [e.type, e.from, e.to]), [['cause', f.a.id, f.b.id]]);
  assert.deepEqual(f.calls, []);
});

for (const full of [false, true]) test(`unrelated denials and corrections agree for full quote=${full}`, async t => {
  const quote = '咖啡机漏水更换密封圈导致香山公园拍摄枫叶的行程推迟';
  const extra = [quote + '。其实维修咖啡机和香山赏枫无关。', quote + '。这句话说错了。',
    quote + '，跟天气完全无关。晚餐菜单和预算无关。'];
  const f = await semanticFixture(t, {}, { extra });
  const cause = i => f.link({ type: 'cause', cursor: f.cursors[i], evidence: full ? extra[i] : quote });
  await assert.rejects(cause(0), /两端|方向/);
  await assert.rejects(cause(1), /两端|方向/);
  assert.equal(f.status().pending.links, 0);
  assert.ok((await cause(2)).ok);
  assert.deepEqual(f.store.edges().map(e => [e.type, e.from, e.to]), [['cause', f.a.id, f.b.id]]);
  assert.deepEqual(f.calls, []);
});

test('negative statements and unrelated sequential events never create links or trigger remote checks', async t => {
  const extra = [
    '咖啡机漏水更换密封圈和去香山公园拍摄枫叶不相关。',
    '咖啡机漏水更换密封圈与去香山公园拍摄枫叶毫无关系。',
    '咖啡机漏水更换密封圈并不会导致去香山公园拍摄枫叶的行程推迟。',
    '上午维修咖啡机更换密封圈，随后去香山公园拍摄枫叶。',
  ];
  const f = await semanticFixture(t, {}, { extra });
  for (const [i, evidence] of extra.entries()) {
    for (const type of i === 3 ? ['cause', 'next'] : ['related', 'cause', 'next', 'supports'])
      await assert.rejects(f.link({ type, cursor: f.cursors[i], evidence }), /两端|方向/);
  }
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.store.edges(), []);
  assert.equal(f.status().pending.links, 0);
});

for (const [type, evidence] of [
  ['cause', '香山公园拍摄枫叶的行程推迟是由咖啡机漏水更换密封圈导致的。'],
  ['supports', '咖啡机漏水更换密封圈的维修单证实了香山公园拍摄枫叶的行程推迟。'],
]) test(`${type} binds the two distinct roles even when a sentence starts with the result`, async t => {
  const f = await semanticFixture(t, {}, { extra: [evidence] });
  const patch = { type, evidence, cursor: f.cursors[0] };
  await assert.rejects(f.link({ ...patch, from: f.b.id, to: f.a.id }), /两端|方向/);
  assert.equal(f.status().pending.links, 0);
  assert.ok((await f.link(patch)).ok);
  assert.equal(f.status().pending.links, 1);
  assert.deepEqual(f.store.edges().map(e => [e.type, e.from, e.to]), [[type, f.a.id, f.b.id]]);
  assert.deepEqual(f.calls, []);
});

for (const failure of ['embed', 'rank', 'low-cosine', 'low-rank', 'logit', 'quota']) {
  test(`weak or unavailable semantic evidence spends no link slot: ${failure}`, async t => {
    const f = await semanticFixture(t, failure === 'quota' ? { dailyRequests: 1 } : {});
    f.server.fail = failure;
    if (failure === 'low-cosine') f.server.vectors = [[1, 0], [1, 0], [0, 1]];
    if (failure === 'low-rank') f.server.scores = [0.91, 0.3];
    if (failure === 'logit') f.server.scores = [4, 0.93];
    await assert.rejects(f.link(), /两端/);
    assert.equal(f.calls.length, ['embed', 'low-cosine', 'quota'].includes(failure) ? 1 : 2);
    assert.equal(f.status().pending.links, 0);
    assert.deepEqual(f.store.edges(), []);
  });
}

for (const change of ['revoke', 'settings', 'quote', 'endpoint', 'ignore', 'clear', 'after-rank']) {
  test(`stale semantic link cannot commit: ${change}`, async t => {
    const f = await semanticFixture(t);
    f.server.onCall = stage => {
      if (stage !== (change === 'after-rank' ? 'rank' : 'embed')) return;
      if (change === 'revoke') { f.set({ memoryManage: false }); f.set({ memoryManage: true }); }
      if (change === 'settings') f.recall.configChanged();
      if (change === 'quote') f.host.store.get(f.cursor).text = '原话已改变';
      if (change === 'endpoint' || change === 'after-rank')
        f.store.run('update', { id: f.b.id, localOnly: true }, true);
      if (change === 'ignore') f.store.ignoreRelation(f.a.id, f.b.id);
      if (change === 'clear') void f.recall.run('clearVectors');
    };
    await assert.rejects(f.link());
    assert.equal(f.calls.length, change === 'after-rank' ? 2 : 1);
    assert.equal(f.status().pending?.links ?? 0, 0);
    assert.deepEqual(f.store.edges(), []);
  });
}

for (const reverse of [false, true]) test(`review reasons belong to the exact pair, reverse=${reverse}`, async t => {
  const f = fixture(t);
  const maple = f.store.run('create', {
    title: '香山红叶', kind: 'commitment', subject: 'shared', content: '我们约好秋天去香山公园看红叶，带上相机拍摄枫叶。',
  }, true);
  const repair = f.store.run('create', {
    title: '咖啡机检查', content: '咖啡机水垢需要清理，漏水的密封圈也需要更换。',
  }, true);
  const rows = [
    { title: '香山公园赏枫', content: '今天我们一起去香山公园看红叶，带上相机拍摄枫叶。', subject: 'shared' },
    { title: '咖啡机维修', content: '更换漏水的密封圈，清理咖啡机水垢。', subject: 'self' },
  ];
  for (const row of rows) row.cursor = f.add(row.content);
  const { jobId } = await f.run();
  await f.call('reflect', { action: 'pending', jobId });
  for (const row of reverse ? [...rows].reverse() : rows) {
    const result = await f.call('write', { ...row, action: 'create', jobId, evidence: row.content, kind: 'experience' });
    row.id = result.id;
  }
  const { pairs } = await f.call('reflect', { action: 'relation_candidates', jobId });
  assert.equal(pairs.length, 2);
  for (const [old, current, expected] of [[maple, rows[0], /香山/], [repair, rows[1], /咖啡|漏水|密封/]]) {
    const pair = pairs.find(p => p.from === old.id && p.to === current.id);
    assert.ok(pair);
    assert.match(pair.reasons.join(' '), expected);
  }
  assert.equal(f.store.edges().length, 0);
});

async function outingBatch(t) {
  const f = fixture(t, { jobMode: 'main', jobCreates: 5 });
  const old = f.store.run('create', {
    title: '香山红叶', kind: 'commitment', subject: 'shared', content: '我们约好秋天去香山公园看红叶，带上相机拍摄枫叶。',
  }, true);
  const evidence = '今天我们一起去香山公园看红叶，带上相机拍摄枫叶。';
  const repair = '更换漏水的密封圈，清理咖啡机水垢。';
  const cursor = f.add(evidence), second = f.add(repair);
  const { jobId } = await f.run();
  const reflect = action => f.call('reflect', { action, jobId });
  await reflect('pending');
  const create = (cursor, content) => f.call('write', { action: 'create', jobId, cursor, evidence: content, content });
  const link = (to, extra = {}) => f.call('manage', {
    action: 'link', type: 'related', jobId, from: old.id, to, cursor, evidence, reason: '同次赏枫活动', ...extra,
  });
  return { ...f, jobId, reflect, link, cursor, evidence, outing: () => create(cursor, evidence),
    repair: () => create(second, repair) };
}

test('personal observations bind the current batch without copying a user quote', async t => {
  const f = await outingBatch(t);
  const input = { action: 'create', jobId: f.jobId, cursor: f.cursor, content: '我开始学着观察光线的变化。' };
  const write = patch => f.call('write', { ...input, ...patch });
  for (const patch of [{ cursor: 999 }, { subject: 'shared' }, { subject: 'owner' }, { kind: 'commitment' },
    { kind: 'profile' }, { evidence: '' }, { evidence: '编造的话' }]) await assert.rejects(write(patch));
  const event = f.host.store.get(f.cursor);
  const pending = write({});
  event.text += '有补充';
  await assert.rejects(pending, /变化/);
  await assert.rejects(write({}), /变化/);
  assert.equal(f.status().pending.creates, 0);
  event.text = f.evidence;
  const saved = await write({});
  assert.equal(f.store.raw(saved.id).evidence, '');
  assert.ok(f.store.raw(saved.id).source.endsWith('console:' + f.cursor));
  assert.equal((await write({})).duplicate, true);
  assert.equal(f.status().pending.creates, 1);
});

test('finish fills a missing review locally and never links on behalf of the model', async t => {
  const f = await outingBatch(t);
  await f.outing();
  const network = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network'); });
  const result = await f.reflect('finish');
  assert.equal(result.status, 'completed');
  assert.equal(result.reviewed, true);
  assert.ok(result.checked > 0);
  assert.equal(f.status().cursor, 2);
  assert.deepEqual(f.store.edges(), []);
  assert.equal(network.mock.callCount(), 0);
  await assert.rejects(f.reflect('finish'), /失效/);
});

for (const change of ['revoke', 'edit', 'duplicate']) test(`auto review stops on ${change}`, async t => {
  const f = await outingBatch(t);
  const old = f.store.run('create', { content: f.evidence }, true);
  let resume;
  const pause = t.mock.method(globalThis, 'setImmediate', callback => { resume = callback; });
  const stopped = assert.rejects(f.reflect('finish'), /变|撤|结束|中止|取消|aborted|关闭|失效/);
  pause.mock.restore();
  assert.equal(typeof resume, 'function');
  try {
    if (change === 'revoke') f.set({ memoryRead: false });
    if (change === 'edit') f.store.run('update', { id: old.id, title: '修订标题' }, true);
    if (change === 'duplicate') assert.equal((await f.outing()).duplicate, true);
  } finally { resume(); }
  await stopped;
  assert.equal(f.status().cursor, 0);
  assert.deepEqual(f.store.edges(), []);
});

test('review before writing cannot advance the persisted cursor or authorize stale links', async t => {
  const f = await outingBatch(t);
  const persisted = () => JSON.parse(f.db.prepare('SELECT data FROM job_state WHERE id=1').get().data).cursor;
  assert.equal((await f.reflect('relation_candidates')).anchors.length, 0);
  const first = await f.outing();
  await f.repair();
  assert.throws(() => f.j.run('finish', { jobId: f.jobId }), /relation_candidates/);
  assert.equal(persisted(), 0);
  assert.equal(f.status().pending.reviewed, false);
  assert.equal(f.status().pending.creates, 2);
  const review = await f.reflect('relation_candidates');
  assert.equal(review.anchors.length, 2);
  assert.equal((await f.outing()).duplicate, true);
  assert.equal(f.status().pending.reviewed, true);
  await f.call('write', { action: 'update', id: first.id, jobId: f.jobId, cursor: f.cursor,
    evidence: f.evidence, title: '香山拍摄红叶' });
  await assert.rejects(f.link(first.id), /relation_candidates/);
  assert.throws(() => f.j.run('finish', { jobId: f.jobId }), /relation_candidates/);
  assert.equal(persisted(), 0);
  await f.reflect('relation_candidates');
  assert.ok((await f.link(first.id)).ok);
  assert.equal((await f.reflect('finish')).status, 'completed');
  assert.equal(persisted(), 2);
  assert.equal(f.store.edges().length, 1);
});

test('a newly touched duplicate invalidates an in-flight review without consuming quota', async t => {
  const f = await outingBatch(t);
  const prior = f.store.run('create', { content: f.evidence }, true);
  await f.reflect('relation_candidates');
  // Hold the review's first yield. The duplicate check also yields, but does not change SQLite.
  let resume;
  const pause = t.mock.method(globalThis, 'setImmediate', callback => { resume = callback; });
  const stale = assert.rejects(f.reflect('relation_candidates'), /本批记忆已变化/);
  pause.mock.restore();
  assert.equal(typeof resume, 'function');
  try {
    const result = await f.outing();
    assert.equal(result.duplicate, true);
    assert.equal(result.id, prior.id);
  } finally {
    resume();
  }
  await stale;
  assert.equal(f.status().pending.creates, 0);
  assert.equal(f.status().pending.reviewed, false);
  assert.throws(() => f.j.run('finish', { jobId: f.jobId }), /relation_candidates/);
  const review = await f.reflect('relation_candidates');
  assert.deepEqual(review.anchors.map(row => row.id), [prior.id]);
  assert.equal((await f.outing()).duplicate, true);
  assert.equal((await f.reflect('finish')).status, 'completed');
});

test('a failed write leaves the current review and quotas intact', async t => {
  const f = await outingBatch(t);
  await f.reflect('relation_candidates');
  f.db.exec("CREATE TRIGGER reject_insert BEFORE INSERT ON writes BEGIN SELECT RAISE(ABORT,'rollback'); END");
  await assert.rejects(f.outing(), /rollback/);
  assert.equal(f.status().pending.creates, 0);
  assert.equal(f.status().pending.reviewed, true);
  assert.equal(f.store.all().length, 1);
  assert.equal((await f.reflect('finish')).status, 'completed');
});

test('a real quote supporting only one endpoint cannot justify an unrelated link or spend quota', async t => {
  const f = await outingBatch(t);
  const outing = await f.outing(), repair = await f.repair();
  const review = await f.reflect('relation_candidates');
  assert.deepEqual(review.pairs.map(p => p.to), [outing.id]);
  await assert.rejects(f.link(repair.id), /两端/);
  await assert.rejects(f.link(repair.id, { reason: '咖啡机维修和香山公园看红叶有关' }), /两端/);
  await assert.rejects(f.link(outing.id, { evidence: '今天我们一起' }), /两端/);
  assert.equal(f.status().pending.links, 0);
  assert.equal(f.store.edges().length, 0);
  assert.ok((await f.link(outing.id)).ok);
  assert.equal(f.status().pending.links, 1);
});

test('a single explicit quote can connect two old memories across topics without a recommended pair', async t => {
  const f = fixture(t, { memoryWrite: false, jobMode: 'main' });
  const from = f.store.run('create', { content: '修好咖啡机，换了漏水的密封圈。' }, true).id;
  const to = f.store.run('create', { content: '我们去香山公园拍摄枫叶。' }, true).id;
  const evidence = '因为要修好咖啡机更换密封圈，我们推迟了去香山公园拍摄枫叶的行程。';
  const cursor = f.add(evidence);
  const { jobId } = await f.run();
  await f.call('reflect', { action: 'pending', jobId });
  const review = await f.call('reflect', { action: 'relation_candidates', jobId });
  assert.deepEqual(review.anchors, []);
  assert.deepEqual(review.pairs, []);
  assert.deepEqual(review.items.map(m => m.id).sort(), [from, to].sort());
  const link = { action: 'link', jobId, from, to, type: 'cause', cursor, reason: '维修导致出行延期' };
  await assert.rejects(f.call('manage', { ...link, evidence: '修好咖啡机更换密封圈' }), /两端/);
  assert.equal(f.status().pending.links, 0);
  assert.ok((await f.call('manage', { ...link, evidence })).ok);
  assert.equal((await f.call('reflect', { action: 'finish', jobId })).status, 'completed');
  assert.deepEqual(f.store.edges().map(e => [e.from, e.to, e.type]), [[from, to, 'cause']]);
});

test('review excludes expired entries and uses the current fuzzy state for both endpoints', async t => {
  const f = fixture(t, { decayEnabled: true });
  t.mock.timers.enable({ apis: ['Date'], now: START - 60 * DAY });
  const old = f.store.run('create', { title: '山顶展览', content: '山顶展览入场要带学生证。' }, true);
  t.mock.timers.setTime(START);
  f.store.run('create', { title: '山顶展览门票', content: '已购山顶展览门票。', expiresAt: START - 1 }, true);
  const evidence = '山顶展览门票入场要带学生证，已经取到门票。';
  const cursor = f.add(evidence);
  const { jobId } = await f.run();
  await f.call('reflect', { action: 'pending', jobId });
  const current = await f.call('write', { action: 'create', jobId, cursor, evidence, content: evidence });
  const review = await f.call('reflect', { action: 'relation_candidates', jobId });
  assert.equal(f.store.run('read', old).status, 'fuzzy');
  assert.deepEqual(review.items.map(m => m.id), [old.id]);
  assert.ok((await f.call('manage', { action: 'link', jobId, from: old.id, to: current.id,
    type: 'related', cursor, evidence, reason: '同一展览' })).ok);
});

test('job link limits are validated and invalid limits disable scheduling', () => {
  assert.equal(legacyDefaults().scheduleEnabled, false);
  assert.equal(legacyDefaults().jobLinks, 3);
  assert.equal(defaults().scheduleEnabled, false);
  assert.equal(validate(defaults(), { jobLinks: 1, scheduleEnabled: true }).jobLinks, 1);
  assert.throws(() => validate(defaults(), { jobLinks: 0 }));
  assert.throws(() => validate(defaults(), { jobLinks: 21 }));
  const broken = normalizeConfig({ scheduleEnabled: true, jobLinks: 99 });
  assert.equal(broken.cfg.scheduleEnabled, false);
  assert.ok(broken.skipped.includes('jobLinks'));
  assert.ok(broken.skipped.includes('scheduleEnabled'));
});

test('cancellation of the quoted plan applies even when the correction is outside the excerpt', () => {
  const from = { kind: 'commitment', subject: 'shared', content: '约好去香山公园拍摄枫叶。', occurredAt: START - DAY };
  for (const marker of ['', '按约定']) {
    const quote = `今天我们${marker}去了香山公园拍摄枫叶`;
    for (const [suffix, expected] of [['，这事后来取消了。', 'reject'], ['。这事取消了。', 'reject'],
      ['，晚上的聚餐取消了。', 'local']]) {
      const body = quote + suffix;
      const to = { kind: 'experience', subject: 'shared', content: body, evidence: body, occurredAt: START };
      for (const excerpt of [quote, body]) assert.equal(linkEvidenceState(excerpt, from, to, 'next', body), expected, body);
    }
  }
});

test('a place alone, a different activity, a denial or clipped evidence cannot fulfill an outing', () => {
  const from = { kind: 'commitment', subject: 'shared', content: '约好去香山公园拍摄枫叶。', occurredAt: START - DAY };
  for (const content of ['在香山公园跑步。', '香山公园', '今天在香山公园喂了松鼠。', '今天我们没去香山公园拍摄枫叶。',
    '今天在香山公园拍摄松鼠。', '今天我们去了香山公园拍摄枫叶吗？']) {
    const to = { kind: 'experience', subject: 'shared', content, evidence: content, occurredAt: START };
    assert.equal(linkEvidenceState(content, from, to, 'next'), 'reject', content);
  }
  const evidence = '香山公园拍摄枫叶';
  const to = { kind: 'experience', subject: 'shared', content: evidence, evidence, occurredAt: START };
  assert.equal(linkEvidenceState(evidence, from, to, 'next', '今天没有去' + evidence), 'reject');
  assert.equal(linkEvidenceState(evidence, from, to, 'next', '今天去了' + evidence + '吗？'), 'reject');
  for (const comment of ['，风景不错。', '那里的风景不错。']) {
    const content = '今天我们去了香山公园拍摄枫叶' + comment;
    const outing = { ...to, content, evidence: content };
    assert.equal(linkEvidenceState(content, from, outing, 'next'), 'local');
    assert.equal(linkEvidenceState('香山公园', from, outing, 'next', content), 'reject');
  }
});

test('a dated outing can follow its commitment without a stock fulfillment phrase', async t => {
  const f = fixture(t, { jobMode: 'main' });
  const content = '今天我们终于去了香山公园拍摄枫叶。';
  const cursor = f.add(content);
  const { id: from } = f.store.run('create', { kind: 'commitment', subject: 'shared',
    content: '约好去香山公园拍摄枫叶。', occurredAt: START - DAY }, true);
  const { jobId } = await f.run();
  await f.call('reflect', { action: 'pending', jobId });
  const { id: to } = await f.call('write', { action: 'create', jobId, cursor, evidence: content,
    subject: 'shared', content, occurredAt: START });
  await f.call('reflect', { action: 'relation_candidates', jobId });
  const link = { action: 'link', jobId, cursor, evidence: content, reason: '赏枫约定的进展', type: 'next', from, to };
  await assert.rejects(f.call('manage', { ...link, from: to, to: from }), /两端|方向/);
  assert.equal(f.status().pending.links, 0);
  assert.deepEqual(f.store.edges(), []);
  assert.ok((await f.call('manage', link)).ok);
  assert.equal(f.store.raw(from).done, false);
  assert.equal(f.status().pending.links, 1);
});

test('manual organization with scheduling off links a maple outing without completing the commitment', async (t) => {
  const f = fixture(t, { scheduleEnabled: false });
  const commitment = f.store.run('create', {
    kind: 'commitment',
    subject: 'shared',
    title: '秋天看枫叶',
    content: '我们约好秋天一起去香山公园看枫叶。',
    tags: ['枫叶', '香山公园'],
    occurredAt: START - 20 * DAY,
  }, true);
  f.store.run('create', {
    kind: 'experience',
    subject: 'self',
    title: '修好咖啡机',
    content: '昨天我把漏水的咖啡机密封圈换好了。',
    occurredAt: START - 5 * DAY,
  }, true);
  const evidence = '今天我们按约定去了香山公园看枫叶，红叶开得正好。';
  const cursor = f.add(evidence);

  const { jobId } = await f.run();
  const pending = await f.call('reflect', { action: 'pending', jobId });
  assert.equal(pending.canLink, true);
  assert.equal(pending.jobLinks, 3);

  // Must review old memories before finishing.
  assert.throws(() => f.j.run('finish', { jobId }), /relation_candidates/);
  // Linking before reviewing is also rejected.
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: commitment.id, to: commitment.id, type: 'next',
      cursor, evidence: '按约定去了香山公园', reason: '赴约',
    }),
    /relation_candidates/
  );

  const outing = await f.call('write', {
    action: 'create', jobId, cursor, evidence,
    subject: 'shared', kind: 'experience', title: '香山赏枫赴约',
    content: '我今天和主人按约定去了香山公园看枫叶。',
    tags: ['枫叶', '香山公园'], occurredAt: START,
  });

  const review = await f.call('reflect', { action: 'relation_candidates', jobId });
  assert.ok(review.checked >= 1 && review.checked <= 8);
  assert.ok(review.items.some((m) => m.id === commitment.id));
  assert.ok(review.anchors.some((m) => m.id === outing.id));
  assert.equal(review.remainingLinks, 3);

  // Disallowed manage actions and disallowed edge types stay blocked.
  await assert.rejects(f.call('manage', { action: 'archive', id: commitment.id }), /仅允许/);
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: commitment.id, to: outing.id, type: 'conflict',
      cursor, evidence: '按约定去了香山公园', reason: '冲突',
    }),
    /related、cause、next、supports/
  );
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: commitment.id, to: outing.id, type: 'next',
      cursor, evidence: '按约定去了香山公园', reason: '',
    }),
    /原因/
  );
  // Self-link rejected.
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: commitment.id, to: commitment.id, type: 'next',
      cursor, evidence: '按约定去了香山公园', reason: '自连',
    }),
    /不同/
  );

  const linked = await f.call('manage', {
    action: 'link', jobId, from: commitment.id, to: outing.id, type: 'next',
    cursor, evidence: '按约定去了香山公园', reason: '赴约兑现此前的秋天看枫叶约定',
  });
  assert.equal(linked.ok, true);
  assert.equal(linked.from, commitment.id);
  assert.equal(linked.to, outing.id);
  assert.equal(linked.type, 'next');
  assert.equal(f.status().pending.links, 1);

  // Same-job retry is idempotent and does not consume an extra slot.
  const retry = await f.call('manage', {
    action: 'link', jobId, from: commitment.id, to: outing.id, type: 'next',
    cursor, evidence: '按约定去了香山公园', reason: '赴约兑现此前的秋天看枫叶约定',
  });
  assert.equal(retry.alreadyLinked, true);
  assert.equal(f.status().pending.links, 1);

  // Opposite direction link is rejected.
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: outing.id, to: commitment.id, type: 'related',
      cursor, evidence: '按约定去了香山公园', reason: '反向',
    }),
    /已存在/
  );

  // Linking must NOT complete the commitment.
  assert.equal(f.store.run('read', { id: commitment.id }).done, false);

  // Finish succeeds without requiring skip reasons for other candidates.
  const done = await f.call('reflect', { action: 'finish', jobId });
  assert.equal(done.status, 'completed');
  const jobLog = f.j.run('jobLogs').find((r) => r.id === jobId && r.status === 'completed');
  assert.equal(jobLog.checked, review.checked);
  assert.equal(jobLog.links, 1);

  // Operation logs must not leak edge reason or memory text.
  const opLogs = operationLogs(f.db, { limit: 50 }).items;
  assert.doesNotMatch(JSON.stringify(opLogs), /赴约兑现|香山公园|秋天看枫叶/);

  // Export and import preserve edge metadata.
  const exported = f.store.run('export', {}, true);
  const exportedEdge = exported.edges.find((e) => e.from === commitment.id && e.to === outing.id);
  assert.equal(exportedEdge.reason, '赴约兑现此前的秋天看枫叶约定');
  assert.equal(exportedEdge.jobId, jobId);

  const importDb = new DatabaseSync(':memory:');
  t.after(() => importDb.close());
  const importStore = new Store(importDb, () => f.cfg);
  importStore.run('import', { data: exported }, true);
  const importedEdge = importStore.edges().find((e) => e.from === commitment.id && e.to === outing.id);
  assert.equal(importedEdge.reason, exportedEdge.reason);
  assert.equal(importedEdge.jobId, jobId);

  // Owner unlink records relation_ignored so next organize run will not auto-relink.
  const edge = f.store.edges().find((e) => e.from === commitment.id && e.to === outing.id);
  const unlinked = f.store.run('unlink', edge, true);
  assert.equal(unlinked.ignored, true);
  assert.equal(f.store.ignoredRelations().length, 1);

  const cursor2 = f.add('我们又提起了香山公园看枫叶的约定。');
  const job2 = (await f.run()).jobId;
  await f.call('reflect', { action: 'pending', jobId: job2 });
  const review2 = await f.call('reflect', { action: 'relation_candidates', jobId: job2 });
  assert.equal(
    review2.pairs.some((p) =>
      (p.from === commitment.id && p.to === outing.id) || (p.from === outing.id && p.to === commitment.id)
    ),
    false
  );
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId: job2, from: commitment.id, to: outing.id, type: 'next',
      cursor: cursor2, evidence: '香山公园看枫叶', reason: '尝试重连',
    }),
    /可见|被忽略/
  );
  await f.call('reflect', { action: 'finish', jobId: job2 });
});

test('write-quota-full and read-only-plus-link jobs still review and link up to jobLinks cap', async (t) => {
  const f = fixture(t, { jobCreates: 1, jobLinks: 2, memoryWrite: false });
  const olds = [];
  for (let i = 1; i <= 4; i++) {
    olds.push(f.store.run('create', {
      kind: 'experience',
      subject: 'shared',
      title: `海边散步记录${i}`,
      content: `第${i}次和主人去白沙海滩看日落，捡到蓝色贝壳。`,
      tags: ['白沙海滩', '贝壳'],
      occurredAt: START - i * DAY,
    }, true));
  }
  const evidence = '今天又说起白沙海滩看日落和蓝色贝壳的回忆。明天继续学习钢琴。';
  const cursor = f.add(evidence);

  const { jobId } = await f.run();
  await f.call('reflect', { action: 'pending', jobId });
  const review = await f.call('reflect', { action: 'relation_candidates', jobId });
  assert.equal(review.checked, 4);
  assert.equal(review.canLink, true);
  assert.equal(review.remainingLinks, 2);

  await assert.rejects(f.call('manage', {
    action: 'link', jobId, from: olds[1].id, to: olds[0].id, type: 'next',
    cursor, evidence: '白沙海滩看日落', reason: '同一海滩两次日落先后记录',
  }), /两端|方向/);
  assert.equal(f.status().pending.links, 0);
  await f.call('manage', {
    action: 'link', jobId, from: olds[1].id, to: olds[0].id, type: 'next',
    cursor, evidence: '又说起白沙海滩看日落', reason: '同一海滩两次日落先后记录',
  });
  await f.call('manage', {
    action: 'link', jobId, from: olds[2].id, to: olds[3].id, type: 'related',
    cursor, evidence: '蓝色贝壳', reason: '两次海滩捡贝壳相关',
  });
  // Third distinct link exceeds jobLinks=2.
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: olds[0].id, to: olds[3].id, type: 'related',
      cursor, evidence: '蓝色贝壳', reason: '超过上限',
    }),
    /连线上限/
  );
  assert.equal((await f.call('reflect', { action: 'finish', jobId })).status, 'completed');
});

test('zero-match review finishes cleanly, concurrent edits and revocation block linking', async (t) => {
  const f = fixture(t);
  const cursor = f.add('今天天气不错，随意打了个招呼。');
  const firstJob = (await f.run()).jobId;
  assert.equal(f.status().pending.reviewed, false);
  assert.equal(f.status().pending.checked, 0);
  assert.equal(f.status().pending.reflection, false);
  assert.equal(f.j.details({ events: [], kind: 'organize', reflection: true }).reflection, false);
  assert.equal(f.j.details({ events: [], reflection: true }).kind, 'reflection');
  await f.call('reflect', { action: 'pending', jobId: firstJob });
  const emptyReview = await f.call('reflect', { action: 'relation_candidates', jobId: firstJob });
  assert.equal(emptyReview.checked, 0);
  assert.equal(f.status().pending.reviewed, true);
  assert.equal(f.status().pending.checked, 0);
  assert.equal((await f.call('reflect', { action: 'finish', jobId: firstJob })).status, 'completed');
  const history = operationLogs(f.db, { category: 'job' }).items.filter(r => r.id === firstJob);
  assert.deepEqual(history.map(r => [r.detail.reviewDone, r.detail.reviewed]), [[true, 0], [false, 0]]);

  // Concurrent edit invalidates link submission.
  const a = f.store.run('create', {
    kind: 'experience', title: '天文台观星', content: '我们在紫金山天文台看流星雨。',
    tags: ['天文台', '流星雨'], occurredAt: START - 3 * DAY,
  }, true);
  const b = f.store.run('create', {
    kind: 'experience', title: '天文台整理照片', content: '整理了紫金山天文台流星雨的照片。',
    tags: ['天文台', '流星雨'], occurredAt: START - DAY,
  }, true);
  const c2 = f.add('刚才翻看了紫金山天文台流星雨的照片。');
  const secondJob = (await f.run()).jobId;
  await f.call('reflect', { action: 'pending', jobId: secondJob });
  const rev2 = await f.call('reflect', { action: 'relation_candidates', jobId: secondJob });
  assert.ok(rev2.items.some((m) => m.id === a.id) && rev2.items.some((m) => m.id === b.id));
  f.store.run('update', { id: a.id, title: '天文台观星（已修订）' }, true);
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId: secondJob, from: a.id, to: b.id, type: 'next',
      cursor: c2, evidence: '紫金山天文台流星雨', reason: '并发编辑测试',
    }),
    /已变更/
  );

  // Manual jobs retain link permission until management is revoked.
  const beforeCursor = f.status().cursor;
  f.set({ scheduleEnabled: false });
  assert.ok(f.status().pending);
  f.set({ memoryManage: false });
  assert.equal(f.status().pending, null);
  assert.equal(f.status().cursor, beforeCursor);
});

test('manual unlink of a non-job edge does not add relation_ignored, and cognition tools stay least-privilege', async (t) => {
  const f = fixture(t, { jobMode: 'cognition', scheduleEnabled: false, memoryManage: false, memoryWrite: false });
  const x = f.store.run('create', { title: '甲', content: '手动记录甲。' }, true);
  const y = f.store.run('create', { title: '乙', content: '手动记录乙。' }, true);
  const edge = f.store.run('link', { from: x.id, to: y.id, type: 'related' }, true);
  f.store.run('unlink', edge, true);
  assert.equal(f.store.ignoredRelations().length, 0);

  f.add('第一条测试消息');
  f.host.cognition = {
    request: async ({ tools: granted }) => {
      assert.deepEqual(granted, ['public_memory_search', 'public_memory_reflect']);
      const id = f.status().pending.id;
      f.j.run('pending', { jobId: id });
      f.j.run('finish', { jobId: id });
      return { text: 'ok' };
    },
  };
  assert.equal((await f.run()).status, 'completed');

  f.set({ memoryManage: true });
  f.add('第二条测试消息');
  f.host.cognition = {
    request: async ({ tools: granted }) => {
      assert.deepEqual(granted, ['public_memory_search', 'public_memory_reflect', 'public_memory_manage']);
      const id = f.status().pending.id;
      await f.call('reflect', { action: 'pending', jobId: id });
      await f.call('reflect', { action: 'relation_candidates', jobId: id });
      await f.call('reflect', { action: 'finish', jobId: id });
      return { text: 'ok' };
    },
  };
  assert.equal((await f.run()).status, 'completed');
});

test('job review rejects non-visible, locked, archived and protected candidates', async (t) => {
  const f = fixture(t);
  const valid = f.store.run('create', {
    title: '画廊看展', content: '和主人去河畔画廊看水彩展。', tags: ['河畔画廊', '水彩展'],
  }, true);
  const locked = f.store.run('create', {
    title: '画廊锁定', content: '河畔画廊水彩展锁定记录。', tags: ['河畔画廊', '水彩展'], locked: true,
  }, true);
  const secret = f.store.run('create', {
    title: '画廊隐私', content: '河畔画廊水彩展敏感记录。', tags: ['河畔画廊', '水彩展'], sensitive: true,
  }, true);
  const archived = f.store.run('create', {
    title: '画廊归档', content: '河畔画廊水彩展已归档。', tags: ['河畔画廊', '水彩展'],
  }, true);
  f.store.run('archive', { id: archived.id }, true);

  const cursor = f.add('今天又聊到河畔画廊的水彩展。');
  const { jobId } = await f.run();
  await f.call('reflect', { action: 'pending', jobId });
  const review = await f.call('reflect', { action: 'relation_candidates', jobId });
  assert.ok(review.items.some((m) => m.id === valid.id));
  assert.equal(review.items.some((m) => m.id === locked.id), false);
  assert.equal(review.items.some((m) => m.id === secret.id), false);
  assert.equal(review.items.some((m) => m.id === archived.id), false);
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: valid.id, to: locked.id, type: 'related',
      cursor, evidence: '河畔画廊的水彩展', reason: '锁定检查',
    }),
    /可见/
  );
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: valid.id, to: secret.id, type: 'related',
      cursor, evidence: '河畔画廊的水彩展', reason: '敏感检查',
    }),
    /可见/
  );
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: valid.id, to: archived.id, type: 'related',
      cursor, evidence: '河畔画廊的水彩展', reason: '归档检查',
    }),
    /可见/
  );
  await f.call('reflect', { action: 'finish', jobId });
});
