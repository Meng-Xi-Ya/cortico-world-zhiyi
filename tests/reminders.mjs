import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { defaults } from '../src/config.js';
import { Reminders } from '../src/reminders.js';
import { Store, transaction } from '../src/store.js';
import { DAY, MINUTE } from '../src/time.js';

const now = Date.parse('2026-12-22T23:55:00+08:00');

function virtualClock() {
  let at = now;
  const tasks = new Map();
  return {
    now: () => at,
    setTimer(fn, delay) {
      const id = Symbol();
      tasks.set(id, { fn, at: at + delay });
      return id;
    },
    clearTimer: (id) => tasks.delete(id),
    sleep(ms) { at += ms; },
    advance(ms) {
      const end = at + ms;
      for (;;) {
        const tasksDue = [...tasks].filter(([, task]) => task.at <= end).sort((a, b) => a[1].at - b[1].at);
        if (!tasksDue.length) break;
        const [id, task] = tasksDue[0];
        tasks.delete(id);
        at = Math.max(at, task.at);
        task.fn();
      }
      at = end;
    },
    tasks,
  };
}

function fixture(t, { disk = false, enabled = true } = {}) {
  const dir = disk ? mkdtempSync(join(tmpdir(), 'zhiyi-reminders-')) : null;
  const file = disk ? join(dir, 'test.db') : ':memory:';
  const clock = virtualClock();
  const plans = [];
  const worlds = [];
  const events = [];
  const cfg = { ...defaults(), reminderEnabled: enabled, memoryRead: true, memoryManage: true };
  const host = {
    pushDeferred(spec, options) { events.push({ spec, options }); },
    log: { warn: (text) => assert.fail(text) },
  };
  function open() {
    const db = new DatabaseSync(file);
    const w = { db, store: new Store(db, () => cfg), cfg, host };
    worlds.push(w);
    return w;
  }
  function start(w) {
    const r = Object.assign(new Reminders(w), clock);
    plans.push(r);
    r.start();
    return r;
  }
  const w = open();
  const create = (title, fields = {}) => w.store.run('create', {
    kind: 'commitment', title, content: `测试库中的约定正文：${title}`, ...fields,
  }, true).id;
  t.after(() => {
    for (const r of plans) r.stop();
    for (const x of worlds) if (x.db.isOpen) x.db.close();
    if (dir) rmSync(dir, { recursive: true });
  });
  return { w, clock, create, events, open, start, r: start(w) };
}

test('enabled by default, explicit opt-out blocks scheduling until enabled', (t) => {
  const { r, w, create, clock } = fixture(t, { enabled: false });
  assert.equal(defaults().reminderEnabled, true);
  const id = create('测试提醒');
  assert.equal(r.run('reminderStatus', { id }).status, 'none');
  assert.equal(r.run('reminderStatus', { id }).enabled, false);
  assert.throws(() => r.run('setReminder', { id, remindAt: now + MINUTE }), /授权/);
  assert.equal(clock.tasks.size, 0);
  w.cfg.reminderEnabled = true;
  r.changed();
  assert.throws(() => r.run('reminderStatus', { id: 'invalid' }), /有效约定编号/);
  assert.throws(() => r.run('snoozeReminder', { id, remindAt: now + MINUTE }), /没有可以延期/);
  for (const remindAt of [undefined, null, '2026-12-23', now / 1000, now, now + 0.5, Infinity])
    assert.throws(() => r.run('setReminder', { id, remindAt }), /时间/);
  for (const fields of [
    { kind: 'experience' }, { status: 'candidate' }, { status: 'conflict' }, { locked: true },
    { localOnly: true }, { sensitive: true }, { suppressed: true }, { expiresAt: now },
  ]) {
    const blocked = create(`不合要求 ${Object.keys(fields)[0]} ${Object.values(fields)[0]}`, fields);
    assert.throws(() => r.run('setReminder', { id: blocked, remindAt: now + MINUTE }), /正式约定/);
  }
  // Even malformed imported state must not make an unverified commitment eligible.
  const backfill = create('状态异常的未核实补记');
  w.db.prepare("UPDATE memories SET data=json_set(data,'$.backfill',json('true')) WHERE id=?").run(backfill);
  assert.throws(() => r.run('setReminder', { id: backfill, remindAt: now + MINUTE }), /正式约定/);
});

test('crosses Beijing midnight, keeps deadlines independent and atomically rejects stale versions', (t) => {
  const { r, w, clock, create, events } = fixture(t);
  const expiresAt = now + DAY;
  const id = create('合成标题', { expiresAt });
  const n1 = r.run('setReminder', { id, remindAt: now + MINUTE, dueAt: now + 20 * MINUTE, version: null });
  assert.match(n1.version, /^[\da-f-]{36}$/);
  assert.throws(() => r.run('snoozeReminder', { id, remindAt: now + MINUTE }), /晚于原提醒/);
  const a = { id, remindAt: now + 6 * MINUTE, version: n1.version };
  const n2 = r.run('snoozeReminder', a);
  assert.equal(n2.remindAtText, '2026-12-23 00:01:00.000 北京时间');
  assert.equal(n2.dueAtText, '2026-12-23 00:15:00.000 北京时间');
  assert.equal(n2.dueAt, n1.dueAt);
  assert.notEqual(n1.version, n2.version);
  assert.equal(w.store.raw(id).expiresAt, expiresAt);
  assert.throws(() => r.run('cancelReminder', { id, version: n1.version }), /计划已变化/);
  assert.throws(() => r.run('setReminder', { id, remindAt: now + 21 * MINUTE }), /不能晚于截止/);
  clock.advance(6 * MINUTE - 1);
  assert.equal(events.length, 0);
  clock.advance(1);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].options, { trigger: 'flush' });
  assert.equal(events[0].spec.type, 'zhiyi.reminder');
  assert.equal(events[0].spec.origin, 'internal');
  assert.equal(r.run('reminderStatus', { id }).status, 'queued');
  const text = events[0].spec.render();
  assert.match(text, /合成标题.*pet_say.*请勿转发/);
  assert.doesNotMatch(text, /测试库中的约定正文/);
  assert.match(text, /2026-12-23 00:15:00\.000 北京时间/);
  assert.equal(events[0].spec.render(), null);
  assert.equal(r.run('reminderStatus', { id }).status, 'rendered');
  assert.throws(() => r.run('cancelReminder', { id, version: n2.version }), /无法撤回/);
  const global = r.run('reminderStatus');
  assert.deepEqual(global.logs.map((v) => v.status), ['rendered', 'queued', 'scheduled', 'scheduled']);
  assert.doesNotMatch(JSON.stringify(global), /合成标题|测试库中的约定正文/);
  assert.equal(r.run('setReminder', { id, remindAt: now + 21 * MINUTE, dueAt: null }).dueAt, null);
});

test('cancel does not finish commitment; finish, protection and version changes invalidate queued render', (t) => {
  const { r, w, clock, create, events } = fixture(t);
  const id = create('取消或延期');
  const first = r.run('setReminder', { id, remindAt: now + MINUTE });
  clock.advance(MINUTE);
  const n2 = r.run('snoozeReminder', { id, remindAt: now + 2 * MINUTE, version: first.version });
  assert.equal(events[0].spec.render(), null);
  assert.equal(r.run('cancelReminder', { id, version: n2.version }).status, 'cancelled');
  assert.equal(w.store.raw(id).done, false);
  for (const [action, fields] of [['complete', {}], ['cancel', {}], ['update', { sensitive: true }]]) {
    const target = create(`不可继续提醒 ${action}`);
    r.run('setReminder', { id: target, remindAt: clock.now() + MINUTE });
    clock.advance(MINUTE);
    w.store.run(action, { id: target, ...fields }, true);
    // The render check is required even if a write path forgot to call changed().
    assert.equal(events.at(-1).spec.render(), null);
    const status = r.run('reminderStatus', { id: target });
    assert.equal(status.status, 'unknown');
    assert.equal(status.reason, 'commitment-ineligible');
  }
  const pending = create('排程后完成');
  r.run('setReminder', { id: pending, remindAt: clock.now() + MINUTE });
  w.store.run('complete', { id: pending }, true);
  r.changed();
  assert.equal(r.run('reminderStatus', { id: pending }).status, 'cancelled');
});

test('revoke reminder or model permissions immediately; re-enable never revives invalidated plans', (t) => {
  const { r, w, clock, create, events } = fixture(t);
  const model = { model: true };
  const id = create('工具请求');
  const panel = create('面板手动');
  for (const [target, options] of [[id, model], [panel, undefined]])
    r.run('setReminder', { id: target, remindAt: now + MINUTE }, options);
  assert.throws(() => r.run('reminderStatus', {}, model), /约定编号/);
  clock.advance(MINUTE);
  assert.equal(events.length, 2);
  w.cfg.memoryManage = false;
  r.changed();
  assert.throws(() => r.run('reminderStatus', { id }, model), /读取和管理权限/);
  w.cfg.memoryManage = true;
  r.changed();
  assert.equal(r.run('reminderStatus', { id }, model).reason, 'permission-revoked');
  // Use insertion-independent identification: only the manually scheduled event remains renderable.
  assert.deepEqual(events.map((e) => e.spec.render()).filter(Boolean).length, 1);
  r.run('setReminder', { id, remindAt: now + 2 * MINUTE }, model);
  w.cfg.reminderEnabled = false;
  r.changed();
  assert.equal(r.run('reminderStatus', { id }).reason, 'disabled');
  w.cfg.reminderEnabled = true;
  r.changed();
  clock.advance(MINUTE);
  assert.equal(events.length, 2);
});

test('restart a temporary database: recover only the latest relevant missed plan; never requeue an unconfirmed dispatch', (t) => {
  const { r, w, clock, create, events, open, start } = fixture(t, { disk: true });
  const stale = create('过早');
  const queued = create('已入队');
  const older = create('较早漏提醒');
  const newest = create('最新漏提醒');
  const future = create('仍在未来');
  for (const [id, remindAt] of [
    [stale, now + 2 * MINUTE], [queued, now + MINUTE], [older, now + DAY],
    [newest, now + DAY + MINUTE], [future, now + DAY + 5 * MINUTE],
  ]) r.run('setReminder', { id, remindAt });
  clock.advance(MINUTE);
  r.stop();
  w.db.close();
  clock.sleep(DAY + 2 * MINUTE);
  const r2 = start(open());
  assert.equal(events[0].spec.render(), null);
  assert.equal(r2.run('reminderStatus', { id: queued }).reason, 'unconfirmed-restart');
  assert.equal(r2.run('reminderStatus', { id: older }).reason, 'superseded-missed');
  assert.equal(r2.run('reminderStatus', { id: stale }).reason, 'stale-missed');
  clock.advance(0);
  assert.equal(events.length, 2);
  assert.match(events[1].spec.render(), /最新漏提醒/);
  clock.advance(2 * MINUTE);
  assert.equal(events.length, 3);
  assert.match(events[2].spec.render(), /仍在未来/);
});

test('two schedulers claim at most once, timeout is unknown, synchronous render and host failure are distinguished', (t) => {
  const { r, w, clock, create, events, open, start } = fixture(t, { disk: true });
  const r2 = start(open());
  const id = create('防止重复');
  r.run('setReminder', { id, remindAt: now + MINUTE });
  r2.changed();
  clock.advance(MINUTE);
  assert.equal(events.length, 1);
  clock.advance(15 * MINUTE);
  assert.equal(r2.run('reminderStatus', { id }).status, 'unknown');
  assert.equal(r2.run('reminderStatus', { id }).reason, 'unconfirmed-timeout');
  assert.equal(events[0].spec.render(), null);
  w.host.pushDeferred = () => { throw Error('internal details must not be logged'); };
  r.run('setReminder', { id, remindAt: clock.now() + MINUTE });
  clock.advance(MINUTE);
  assert.equal(r.run('reminderStatus', { id }).status, 'failed');
  assert.equal(r.run('reminderStatus', { id }).reason, 'host-failed');
  w.host.pushDeferred = (event) => assert.match(event.render(), /防止重复/);
  r.run('setReminder', { id, remindAt: clock.now() + MINUTE });
  clock.advance(MINUTE);
  assert.equal(r.run('reminderStatus', { id }).status, 'rendered');
});

test('reset participates in the clear transaction and backup replacement never reloads reminder rows or logs', (t) => {
  const { r, w, clock, create, events } = fixture(t);
  const id = create('恢复只还原记忆');
  const data = w.store.run('export', {}, true);
  r.run('setReminder', { id, remindAt: now + MINUTE });
  assert.equal(JSON.stringify(w.store.run('export', {}, true)).includes('remindAt'), false);
  assert.throws(() => transaction(w.db, () => {
    r.reset();
    throw Error('合成回滚');
  }), /合成回滚/);
  clock.advance(MINUTE);
  assert.equal(events.length, 1);
  w.store.run('replace', { data }, true);
  r.reset();
  assert.equal(w.store.raw(id).kind, 'commitment');
  assert.equal(events[0].spec.render(), null);
  assert.equal(r.run('reminderStatus', { id }).status, 'none');
  assert.deepEqual(r.run('reminderStatus').logs, []);
  r.run('setReminder', { id, remindAt: clock.now() + MINUTE });
  clock.advance(MINUTE);
  assert.equal(events[0].spec.render(), null, 'cannot impersonate a new plan for the same memory id');
  assert.match(events[1].spec.render(), /恢复只还原记忆/);
});

// Run with COOPANION_APP and ZHIYI_TEST_HOST=1. No model endpoint or desktop is used.
if (process.env.ZHIYI_TEST_HOST === '1') test('installed WakeBus wakes an idle consumer without user events', async (t) => {
  const app = process.env.COOPANION_APP;
  assert(app, 'Set COOPANION_APP to the installed resources/app directory');
  const url = pathToFileURL(join(app, 'build/cortico/src/core/bus.ts')).href;
  const { WakeBus } = await import(url);
  const { w, r, clock, create } = fixture(t);
  const bus = new WakeBus({ quietGapMs: 2000, minBatchAgeMs: 0, maxBatchAgeMs: 15000, maxBatchSize: 100 });
  let preemptions = 0;
  bus.setPreemptHandler(() => { preemptions++; });
  // Mirror the installed Core's visible-World pushDeferred adapter.
  w.host.pushDeferred = (spec, opts) => bus.push({ deferred: { ...spec, source: 'zhiyi' } }, opts);
  const consumer = bus.nextBatch();
  const id = create('合成空闲宿主验证');
  r.run('setReminder', { id, remindAt: now + 1 });
  clock.advance(1);
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('WakeBus idle consumer did not wake')), 1000);
    });
    const batch = await Promise.race([consumer, timeout]);
    assert.equal(batch.length, 1);
    assert.equal(batch[0].deferred.type, 'zhiyi.reminder');
    assert.equal(batch[0].deferred.origin, 'internal');
    assert.match(batch[0].deferred.render(), /合成空闲宿主验证/);
    assert.equal(r.run('reminderStatus', { id }).status, 'rendered');
    assert.equal(preemptions, 0);
  } finally {
    clearTimeout(timer);
  }
});
