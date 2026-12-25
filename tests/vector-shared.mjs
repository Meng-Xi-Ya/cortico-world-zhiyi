import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { getEventListeners } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { cancellable } from '../src/async.js';
import { defaults } from '../src/config.js';
import { relationCandidates } from '../src/relations.js';
import { requestScores, RerankFault } from '../src/rerank.js';
import { Store } from '../src/store.js';
import { initVectors, readFloat32Vector, vectorFingerprint, vectorHash, vectorInput } from '../src/vectors.js';

test('vector indexing preserves the provider tuple and clips title/summary by Unicode code point', () => {
  const prefix = 'a\n' + 'b'.repeat(1197);
  const input = vectorInput({ title: 'a', summary: 'b'.repeat(1197) + '𠮷尾' });
  assert.equal(input, prefix + '𠮷');
  assert.equal(vectorHash(input), createHash('sha256').update(prefix + '𠮷').digest('hex'));
  const cfg = { provider: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture' };
  const tuple = '["openai","https://fixture.invalid/v1","fixture"]';
  assert.equal(vectorFingerprint(cfg), createHash('sha256').update(tuple).digest('hex'));
});

test('the Float32 decoder uses exactly the byte subview and copies only unaligned buffers', () => {
  for (const offset of [4, 1]) {
    const floats = Float32Array.of(0.5, -0.25);
    const storage = Buffer.alloc(16, 0xff);
    const bytes = storage.subarray(offset, offset + floats.byteLength);
    bytes.set(new Uint8Array(floats.buffer));
    const decoded = readFloat32Vector(bytes);
    assert.deepEqual(decoded, floats);
    if (offset === 4) {
      assert.equal(decoded.buffer, bytes.buffer);
      assert.equal(decoded.byteOffset, bytes.byteOffset);
    } else {
      assert.notEqual(decoded.buffer, bytes.buffer);
    }
  }
});

test('malformed cache rows stay out of relation results and snapshot rechecks', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const cfg = {
    ...defaults(), memoryRead: true, embeddingEnabled: true,
    provider: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture',
  };
  const store = new Store(db, () => cfg);
  initVectors(db);
  const world = { store, cfg };
  const occurredAt = Date.UTC(2025, 5, 10, 6);
  const create = (title, content) => store.run('create', { title, content, occurredAt }, true);
  const a = create('旅程启程', '登上轮船离开河口。');
  const b = create('水路出发', '乘渡艇驶出码头。');
  const malformed = create('实验台', '机器人摇晃机械臂。');
  const put = db.prepare('INSERT OR REPLACE INTO recall_vectors VALUES (?,?,?,?)');
  const save = (m, bytes) => put.run(m.id, vectorFingerprint(cfg), vectorHash(vectorInput(m)), bytes);
  const vector = (...values) => new Uint8Array(Float32Array.of(...values).buffer);
  save(a, vector(1, 0));
  save(b, vector(0.99, 0.05));
  save(malformed, vector(0, 0));
  const baseline = await relationCandidates(world);
  assert.equal(baseline.semanticCount, 2);
  assert.equal(baseline.total, 1);
  for (const bytes of [new Uint8Array(), new Uint8Array(5), new Uint8Array(65540), vector(NaN, 1)]) {
    save(malformed, bytes);
    const checked = await relationCandidates(world, { snapshot: baseline.snapshot });
    assert.equal(checked.snapshot, baseline.snapshot);
    assert.equal(checked.semanticCount, 2);
    assert.deepEqual(checked.items, baseline.items);
  }
  save(malformed, vector(0, 1));
  await assert.rejects(relationCandidates(world, { snapshot: baseline.snapshot }), /重新扫描/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM recall_vectors').get().n, 3);
});

test('cancellation preserves the reason and removes listeners after success, failure, or abort', async () => {
  const controller = new AbortController();
  const { signal } = controller;
  const reason = Error('fixture reason');
  const isReason = (error) => error === reason;
  const listeners = () => getEventListeners(signal, 'abort').length;
  assert.equal(await cancellable(signal, () => 42), 42);
  assert.equal(listeners(), 0);
  await assert.rejects(cancellable(signal, () => { throw reason; }), isReason);
  assert.equal(listeners(), 0);
  await assert.rejects(cancellable(signal, () => Promise.reject(reason)), isReason);
  assert.equal(listeners(), 0);

  let rejectLate;
  const pending = cancellable(signal, () => new Promise((_, reject) => { rejectLate = reject; }));
  assert.equal(listeners(), 1);
  controller.abort(reason);
  await assert.rejects(pending, isReason);
  assert.equal(listeners(), 0);
  rejectLate(Error('adapter failed after cancellation'));
  let invoked = false;
  assert.throws(() => cancellable(signal, () => { invoked = true; }), isReason);
  assert.equal(invoked, false);
  assert.equal(listeners(), 0);
});

test('rerank preserves the response fault and cancels/releases a slow reader on abort', async (t) => {
  const controller = new AbortController();
  let startReading;
  const reading = new Promise((resolve) => { startReading = resolve; });
  const cleanup = [];
  const reader = {
    read() {
      startReading();
      return new Promise(() => {});
    },
    async cancel() { cleanup.push('cancel'); },
    releaseLock() { cleanup.push('release'); },
  };
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, body: { getReader: () => reader } }));
  const pending = requestScores('https://fixture.invalid', '', 'fixture', 'query', ['doc'], 1, controller.signal);
  await reading;
  controller.abort(Error('synthetic abort'));
  await assert.rejects(pending, (error) => error instanceof RerankFault && error.reason === 'response');
  assert.deepEqual(cleanup, ['cancel', 'release']);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});
