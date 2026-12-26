import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { defaults } from '../src/config.js';
import { Recall } from '../src/recall.js';
import { Store } from '../src/store.js';
import { tools } from '../src/tools.js';

const existing = {
  title: '湖边落日', summary: '在湖边散步看日落', content: '傍晚我沿着湖畔散步，看见红日沉入远山。',
};
const draft = {
  action: 'create', title: '暮色漫步', summary: '黄昏沿水岸欣赏夕阳', content: '天色渐暗时，我在水岸边走了一圈，欣赏了夕阳。',
};

async function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const cfg = {
    ...defaults(), memoryRead: true, memoryWrite: true,
    embeddingEnabled: true, autoIndex: false, provider: 'openai', model: 'mock-embedding',
    baseUrl: 'https://test.invalid/v1', rerankEnabled: true, rerankModel: 'mock-rerank',
    rerankUrl: 'https://test.invalid/rerank', dailyRequests: 20,
  };
  const store = new Store(db, () => cfg);
  db.exec('CREATE TABLE writes(ts INTEGER,evidence TEXT,exempt INTEGER)');
  const recall = new Recall(db, store, () => cfg, () => 'FAKE-EMBED-KEY');
  recall.getRerankKey = () => 'FAKE-RERANK-KEY';
  const calls = [];
  const server = { fail: null };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    const stage = body.input ? 'embed' : 'rerank';
    calls.push({ stage, url, body });
    server.onCall?.(stage);
    if (stage === server.fail) return new Response('offline', { status: 503 });
    if (stage === 'embed') {
      return Response.json({ data: body.input.map((_, index) => ({ index, embedding: [1, 0] })) });
    }
    return Response.json({ results: [{ index: 0, relevance_score: server.score ?? 0.99 }] });
  });
  const old = store.run('create', existing, true);
  const confirmation = await recall.run('vectorStatus', { rebuild: true });
  assert.equal((await recall.run('reindex', { confirmation })).ok, true);
  assert.equal(recall.status().indexed, 1);
  calls.length = 0; // Index construction is not a write-check request.
  const jobs = { write: (_jobId, _action, fn) => fn() };
  const world = { db, cfg, store, recall, jobs, running: true };
  const handler = tools(world).find(tool => tool.name === 'public_memory_write').handler;
  const create = async patch => {
    const result = await handler({ ...draft, ...patch });
    assert.equal(result.failed, undefined, result.text);
    return JSON.parse(result);
  };
  const writes = () => db.prepare('SELECT count(*) n FROM writes').get().n;
  return { cfg, store, old, calls, server, create, writes, recall, handler };
}

test('low rerank relevance rejects a strong vector candidate', async t => {
  const { server, create, calls } = await fixture(t);
  server.score = 0.15;
  assert.ok((await create()).id);
  assert.equal(calls.length, 2);
});

test('revoking read during embedding prevents rerank and commit', async t => {
  const { cfg, recall, server, handler, calls, writes, store } = await fixture(t);
  server.onCall = () => { cfg.memoryRead = false; recall.configChanged(); };
  const result = await handler(draft);
  assert.equal(result.failed, true);
  assert.equal(writes(), 0);
  assert.equal(store.all().length, 1);
  assert.deepEqual(calls.map(x => x.stage), ['embed']);
});

test('one indexed paraphrase with aligned embedding and high rerank pauses without a write', async t => {
  const { old, store, calls, create, writes } = await fixture(t);
  const result = await create();
  assert.deepEqual(calls.map(x => x.stage), ['embed', 'rerank']);
  assert.equal(calls[1].body.documents.length, 1);
  assert.ok(calls[1].body.documents[0].includes(existing.title));
  assert.equal(result.saved, false);
  assert.deepEqual(result.candidates.map(row => row.id), [old.id]);
  assert.ok(result.independent);
  assert.equal(store.all().length, 1);
  assert.equal(writes(), 0);
  assert.ok((await create({ independent: result.independent })).id);
  assert.equal(writes(), 1);
});

test('vector-only uses existing switch and index; no index means local only', async t => {
  const { cfg, create, calls, store } = await fixture(t);
  cfg.rerankEnabled = false;
  assert.equal((await create()).saved, false);
  assert.deepEqual(calls.map(x => x.stage), ['embed']);
  store.db.exec('DELETE FROM recall_vectors');
  assert.ok((await create()).id);
  assert.equal(calls.length, 1);
});

test('high semantic scores cannot override numeric differences', async t => {
  const { create, calls } = await fixture(t);
  assert.ok((await create({ content: draft.content + '走了 3 公里。' })).id);
  assert.deepEqual(calls.map(x => x.stage), ['embed']);
});

for (const stage of ['embed', 'rerank']) {
  test(`semantic write falls back to local checks on ${stage} failure`, async t => {
    const { server, calls, create, store, writes } = await fixture(t);
    server.fail = stage;
    const result = await create();
    assert.deepEqual(calls.map(x => x.stage), stage === 'embed' ? ['embed'] : ['embed', 'rerank']);
    assert.ok(result.id && !result.duplicate);
    assert.equal(store.raw(result.id).content, draft.content);
    assert.equal(writes(), 1);
  });
}

for (const reason of ['disabled', 'sensitive', 'localOnly', 'suppressed']) {
  test(`no remote write check when ${reason}`, async t => {
    const { cfg, calls, create, store } = await fixture(t);
    if (reason === 'disabled') cfg.embeddingEnabled = false;
    const result = await create(reason === 'disabled' ? {} : { [reason]: true });
    assert.deepEqual(calls, []);
    assert.ok(result.id && !result.duplicate);
    assert.equal(store.raw(result.id).content, draft.content);
  });
}

test('local near match takes precedence without embedding or rerank', async t => {
  const { old, calls, create, writes } = await fixture(t);
  const result = await create({ ...existing, content: existing.content + '真美。' });
  assert.deepEqual(calls, []);
  assert.equal(result.saved, false);
  assert.equal(result.candidates[0].id, old.id);
  assert.equal(writes(), 0);
});
