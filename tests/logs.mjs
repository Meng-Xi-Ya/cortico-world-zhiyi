import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defaults } from '../src/config.js';
import { Jobs } from '../src/jobs.js';
import { clearOperationLogs, initLogs, operationLogs, pruneOperationLogs, recordOperation } from '../src/logs.js';
import { Recall } from '../src/recall.js';
import { Reminders } from '../src/reminders.js';
import { Store, transaction } from '../src/store.js';
import { DAY } from '../src/time.js';

const id = 'M0000000000000001';
const other = 'M0000000000000002';
const jobId = '00000000-0000-4000-8000-000000000001';

function tempDb(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return db;
}

function insertAsJson(db, table, at, obj) {
  db.prepare(`INSERT INTO ${table} VALUES(?,?)`).run(at, JSON.stringify(obj));
}

test('standalone and log-first initialization share indexes and summary cleanup after rollback', t => {
  const schemas = [];
  for (const logsFirst of [false, true]) {
    const db = tempDb(t), store = new Store(db, defaults);
    const setup = () => {
      if (logsFirst) initLogs(db);
      new Jobs({ db, store, getConfig: defaults, host: {} });
      new Recall(db, store, defaults);
      insertAsJson(db, 'job_logs', 1, { id: jobId, status: 'completed' });
      insertAsJson(db, 'recall_logs', 2, { mode: 'local' });
      initLogs(db);
    };
    assert.throws(() => transaction(db, () => { setup(); throw Error('abort schema'); }), /abort schema/);
    setup();
    db.prepare('INSERT INTO reflection_summaries VALUES (?,?)').run(jobId, '示例');
    assert.equal(operationLogs(db).items.length, 2);
    clearOperationLogs(db);
    assert.equal(db.prepare('SELECT count(*) n FROM reflection_summaries').get().n, 0);
    schemas.push(db.prepare(`SELECT name,sql FROM sqlite_schema WHERE name IN
      ('recall_log_time','job_log_at','drop_reflection_summary') ORDER BY name`).all());
  }
  assert.equal(schemas[0].length, 3);
  assert.deepEqual(schemas[0], schemas[1]);
});

test('opens an old logs schema without rewriting history and can be initialized repeatedly', (t) => {
  const db = tempDb(t);
  db.exec(`CREATE TABLE reminder_logs (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL, action TEXT NOT NULL, at INTEGER NOT NULL,
    fromRemindAt INTEGER, fromDueAt INTEGER, remindAt INTEGER, dueAt INTEGER, status TEXT NOT NULL, reason TEXT
  );
    CREATE TABLE recall_logs(time INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE job_logs(at INTEGER NOT NULL, data TEXT NOT NULL);`);
  db.prepare('INSERT INTO reminder_logs (id,action,at,status) VALUES(?,?,?,?)').run(id, 'cancelReminder', 20, 'cancelled');
  insertAsJson(db, 'recall_logs', 10, { channel: 'tool', mode: 'local', hits: [{ id, score: 0.75, reasons: ['筛选'] }] });
  insertAsJson(db, 'job_logs', 30, { id: jobId, mode: 'main', status: 'completed', count: 4, creates: 2 });
  initLogs(db);
  initLogs(db);
  const { items, nextCursor } = operationLogs(db);
  assert.equal(nextCursor, null);
  assert.deepEqual(items.map(r => [r.at, r.category, r.action, r.source, r.id, r.status]), [
    [30, 'job', 'organize', 'unknown', jobId, 'completed'],
    [20, 'reminder', 'cancelReminder', 'unknown', id, 'cancelled'],
    [10, 'recall', 'recall', 'model', null, 'local'],
  ]);
  assert.deepEqual(operationLogs(db, { id }).items.map(r => r.category), ['reminder', 'recall']);
  assert.equal(operationLogs(db, { id, category: 'recall', source: 'owner' }).items.length, 0);
  assert.equal(operationLogs(db, { id, category: 'recall', source: 'model' }).items.length, 1);
  assert.equal(operationLogs(db, { id: jobId }).items.length, 1);
  assert(!JSON.parse(db.prepare('SELECT data FROM job_logs').get().data).source);
  assert(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='reminder_log_at'").get());
});

test('review counters and reflection actions survive without exposing private source text', (t) => {
  const db = tempDb(t);
  initLogs(db);
  insertAsJson(db, 'job_logs', 1, { action: 'manualOrganize', reviewed: 8, reviewDone: true, links: 0 });
  for (const [i, action] of ['manualReflection', 'scheduledReflection'].entries())
    insertAsJson(db, 'job_logs', 2 + i, { action, reflection: true, summary: 'private-text', evidence: 'private-text' });
  const { items } = operationLogs(db);
  assert.deepEqual(items.map(r => r.action), ['scheduledReflection', 'manualReflection', 'manualOrganize']);
  assert.deepEqual(items[2].detail, { reviewed: 8, reviewDone: true, links: 0 });
  assert(!JSON.stringify(items).includes('private-text'));
});

test('keyset pagination is stable across streams, ties, inserts above the cursor, and deleted anchors', (t) => {
  const db = tempDb(t);
  initLogs(db);
  const memory = db.prepare("INSERT INTO operation_logs(at,category,source,action,id) VALUES(?,'memory','owner',?,?)");
  memory.run(90, 'beforeTie', id);
  memory.run(100, 'olderTie', id);
  memory.run(100, 'newerTie', id);
  insertAsJson(db, 'recall_logs', 100, { channel: 'panel' });
  db.prepare('INSERT INTO reminder_logs(id,action,at,status,source) VALUES(?,?,?,?,?)')
    .run(other, 'dispatch', 100, 'queued', 'system');
  insertAsJson(db, 'job_logs', 100, { id: jobId, action: 'manualOrganize', source: 'owner', trigger: 'manual' });
  const first = operationLogs(db, { limit: 2 });
  assert.deepEqual(first.items.map(r => r.action), ['manualOrganize', 'dispatch']);
  assert(first.nextCursor);
  memory.run(110, 'addedAfterPage', id);
  db.exec('DELETE FROM reminder_logs');
  const second = operationLogs(db, { limit: 2, cursor: first.nextCursor });
  assert.deepEqual(second.items.map(r => r.action), ['recall', 'newerTie']);
  const third = operationLogs(db, { limit: 2, cursor: second.nextCursor });
  assert.deepEqual(third.items.map(r => r.action), ['olderTie', 'beforeTie']);
  assert.equal(third.nextCursor, null);
  assert.equal(operationLogs(db, { limit: 1 }).items[0].action, 'addedAfterPage');
  assert.equal(operationLogs(db, { source: 'owner', id }).items.length, 4);
  assert.throws(() => operationLogs(db, { cursor: 'not-a-keyset' }), /游标/);
  assert.throws(() => operationLogs(db, { id: "0' OR 1=1" }), /编号/);
  assert.throws(() => operationLogs(db, { source: 'user' }), /筛选/);
  assert.throws(() => operationLogs(db, { limit: 0 }), /页大小/);
});

test('details accept diagnostic fields only and malformed legacy JSON cannot block the page', (t) => {
  const db = tempDb(t);
  initLogs(db);
  const privateText = '模拟不应出现在操作日志中的原话';
  insertAsJson(db, 'recall_logs', 300, {
    auto: true, mode: 'fallback', returned: 1, candidates: 2, chars: 60, elapsedMs: 5, notice: privateText,
    hits: [privateText, { id, score: 0.8, reasons: [privateText, '时间相符'], content: privateText }],
    excluded: { 筛选: 1, [privateText]: 2 },
    rerank: { status: 'fallback', reason: 'quota', elapsedMs: 3, changes: [{ id, before: 3, after: 1, text: privateText }] },
  });
  insertAsJson(db, 'job_logs', 200, { mode: 'main', reason: privateText, trigger: 'manual', count: 1 });
  db.prepare('INSERT INTO recall_logs VALUES(?,?)').run(100, '{not-json}');
  recordOperation(db, { category: 'owner', source: 'model', action: 'suggest', id: privateText, status: 'failed' });
  assert.throws(() => recordOperation(db, { category: 'owner', action: privateText }), /日志类型/);
  const items = operationLogs(db).items;
  assert.equal(items.length, 4);
  assert(!JSON.stringify(items).includes(privateText));
  assert.equal(items.find(r => r.action === 'suggest').id, null);
  const [good, broken] = items.filter(r => r.category === 'recall');
  assert.equal(good.source, 'system');
  assert.equal(good.detail.rerank.reason, 'quota');
  assert.deepEqual(good.detail.hits, [{ id, score: 0.8, reasons: ['时间相符'] }]);
  assert.deepEqual(good.detail.excluded, { 筛选: 1 });
  assert.equal(broken.source, 'unknown');
  assert.equal(broken.detail, undefined);
  assert.equal(operationLogs(db, { id }).items.length, 1);
});

test('retention applies to all log streams; clear leaves reminders, quota, task state, revisions, and memory intact', (t) => {
  const db = tempDb(t), now = Date.now(), cfg = defaults();
  const store = new Store(db, () => cfg);
  new Recall(db, store, () => cfg, () => '');
  const jobs = new Jobs({ db, store, getConfig: () => cfg, now: () => now });
  jobs.save({ cursor: 42, today: 2 });
  const rem = new Reminders({ db, store, cfg, host: {} });
  rem.now = () => now;
  rem.start();
  t.after(() => rem.stop());
  const { id: plan } = store.run('create', { kind: 'commitment', title: '测试约定', content: '测试占位内容' }, true);
  store.run('update', { id: plan, title: '测试约定新版' }, true);
  rem.run('setReminder', { id: plan, remindAt: now + DAY }, { model: false });
  db.exec('CREATE TABLE writes(ts INTEGER,evidence TEXT,exempt INTEGER)');
  db.prepare('INSERT INTO writes VALUES(?,?,0)').run(now, 'test');
  db.prepare('INSERT INTO recall_quota VALUES(?,?)').run('2026-12-22', 2);
  for (const at of [now - 31 * DAY, now - DAY, now]) {
    db.prepare("INSERT INTO operation_logs(at,category,source,action) VALUES(?,'memory','owner','update')").run(at);
    insertAsJson(db, 'recall_logs', at, { auto: true });
    insertAsJson(db, 'job_logs', at, { id: jobId, source: 'system', action: 'scheduledOrganize' });
    db.prepare('INSERT INTO reminder_logs(id,action,at,status) VALUES(?,?,?,?)').run(id, 'dispatch', at, 'queued');
  }
  pruneOperationLogs(db, undefined, now);
  assert.equal(operationLogs(db).items.length, 9);
  pruneOperationLogs(db, 1, now + 1);
  assert.equal(operationLogs(db).items.length, 5);
  assert.deepEqual(clearOperationLogs(db), { ok: true });
  assert.deepEqual(operationLogs(db), { items: [], nextCursor: null });
  assert.equal(rem.status(plan).status, 'scheduled');
  assert.equal(rem.status(plan).logs.length, 0);
  assert.equal(JSON.parse(db.prepare('SELECT data FROM job_state').get().data).cursor, 42);
  assert.equal(db.prepare('SELECT used FROM recall_quota').get().used, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM writes').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM revisions WHERE id=?').get(plan).n, 1);
  assert.equal(store.raw(plan).title, '测试约定新版');
});

test('reminder writes attribute actions to the actual caller and reconciliation to system', (t) => {
  const db = tempDb(t), now = Date.now(), cfg = { ...defaults(), memoryRead: true, memoryManage: true };
  const store = new Store(db, () => cfg);
  const rem = new Reminders({ db, store, cfg, host: {} });
  rem.now = () => now;
  rem.start();
  t.after(() => rem.stop());
  const create = () => store.run('create', { kind: 'commitment', title: '测试约定', content: '测试占位内容' }, true).id;
  const first = create();
  rem.run('setReminder', { id: first, remindAt: now + DAY }, { model: true });
  rem.run('snoozeReminder', { id: first, remindAt: now + 2 * DAY });
  rem.run('cancelReminder', { id: first }, { model: true });
  const second = create();
  rem.run('setReminder', { id: second, remindAt: now + DAY });
  cfg.reminderEnabled = false;
  rem.changed();
  const audit = operationLogs(db, { category: 'reminder' }).items;
  assert.deepEqual(audit.map(v => [v.id, v.action, v.source]), [
    [second, 'reconcile', 'system'], [second, 'setReminder', 'owner'],
    [first, 'cancelReminder', 'model'], [first, 'snoozeReminder', 'owner'], [first, 'setReminder', 'model'],
  ]);
  assert.equal(audit[0].detail.reason, 'disabled');
});

test('first-time initialization can be rolled back and then retried on the same connection', (t) => {
  const db = tempDb(t);
  const event = { category: 'system', action: 'saveSettings', source: 'owner', status: 'ok' };
  assert.throws(() => transaction(db, () => {
    recordOperation(db, event);
    throw Error('abort');
  }), /abort/);
  assert.deepEqual(operationLogs(db).items, []);
  recordOperation(db, event);
  assert.equal(operationLogs(db).items[0].action, 'saveSettings');
});
