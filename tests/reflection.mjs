import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaults, legacyDefaults, normalizeConfig, validate } from '../src/config.js';
import { Jobs, nextReflectionCheck } from '../src/jobs.js';
import { Recall } from '../src/recall.js';
import { clearOperationLogs, operationLogs, pruneOperationLogs } from '../src/logs.js';
import { Store } from '../src/store.js';
import { tools } from '../src/tools.js';

const DAY = 86_400_000;
const START = Date.parse('2026-10-15T21:55:00+08:00');
const SLOT_TODAY = Date.parse('2026-10-15T22:00:00+08:00');

function fixture(t, overrides = {}) {
  const db = new DatabaseSync(':memory:');
  const cfg = {
    ...defaults(),
    memoryRead: true,
    memoryWrite: true,
    scheduleEnabled: false,
    dailyReflectionEnabled: true,
    reflectionTime: '22:00',
    reflectionCreates: 2,
    ...overrides,
  };
  let now = START;
  let j;
  const events = [];
  const pushed = [];
  const store = new Store(db, () => cfg);
  db.exec('CREATE TABLE writes(ts INTEGER,evidence TEXT,exempt INTEGER);');
  const host = {
    store: {
      latestCursor: () => events.length,
      get: (cursor) => events[cursor - 1],
      range: ({ fromCursor, toCursor, source, origin }) =>
        events.filter((e) => fromCursor <= e.cursor && e.cursor <= toCursor && e.source === source && e.origin === origin),
    },
    pushDeferred: (event, opts) => pushed.push({ source: 'zhiyi', ...event, opts }),
  };
  const recall = new Recall(db, store, () => cfg, () => '');
  const w = { running: true, db, cfg, store, recall, host, revoked: {}, get jobs() { return j; } };
  const start = () => {
    j?.stop();
    j = new Jobs({ db, store, host, getConfig: () => cfg, now: () => now, random: () => 0.5 });
    j.start();
  };
  start();
  const handlers = new Map(tools(w).map(({ name, handler }) => [name, handler]));
  const call = async (name, args) => {
    const res = await handlers.get(`public_memory_${name}`)(args);
    if (res && typeof res === 'object' && res.failed) throw Error(res.text);
    return JSON.parse(res);
  };
  const add = (text, fields = {}) => {
    const event = {
      source: 'console',
      type: 'console.message',
      origin: 'internal',
      cursor: events.length + 1,
      ts: new Date(now).toISOString(),
      text,
      ...fields,
    };
    events.push(event);
    return event.cursor;
  };
  const set = (patch) => {
    Object.assign(cfg, patch);
    for (const key of ['memoryRead', 'memoryWrite', 'memoryManage', 'dailyReflectionEnabled']) {
      if (patch[key] === false) {
        const name = key === 'dailyReflectionEnabled' ? 'reflection' : key;
        w.revoked = { ...w.revoked, [name]: Symbol(name) };
      }
    }
    j.changed(patch);
  };
  t.after(() => {
    j?.stop();
    db.close();
  });
  return {
    db, cfg, store, host, pushed, call, add, set, start,
    get j() { return j; },
    get now() { return now; },
    setNow(ts) { now = ts; },
    nextDay() { now += DAY; },
    status: () => j.run('reflectionStatus'),
    runManual: () => j.run('runReflection'),
    runAuto: () => j.checkReflection(false),
    runOrganize: () => j.run('runNow'),
  };
}

test('legacy summary attaches to its matching completion only once', async t => {
  const f = fixture(t, { jobMode: 'main' });
  f.add('收拾书桌');
  const { jobId } = await f.runManual();
  await f.call('reflect', { action: 'pending', jobId });
  await f.call('reflect', { action: 'finish', jobId, summary: '旧版总结' });
  f.db.exec('DELETE FROM reflection_summaries');
  f.j.saveReflection({ lastSummary: '旧版总结', summaryId: undefined });
  f.start();
  f.start();
  assert.equal(f.db.prepare('SELECT summary FROM reflection_summaries WHERE id=?').get(jobId).summary, '旧版总结');
  clearOperationLogs(f.db);
  f.start();
  assert.equal(f.status().lastSummary, '');
});

test('reflection summaries follow individual completed logs across restart, retention and clear', async t => {
  const f = fixture(t, { jobMode: 'main' });
  const ids = [];
  for (const summary of ['首日总结', '次日总结']) {
    f.add('整理书架');
    const { jobId } = await (ids.length ? f.runAuto() : f.runManual());
    await f.call('reflect', { action: 'pending', jobId });
    await f.call('reflect', { action: 'finish', jobId, summary });
    ids.push(jobId);
    f.start();
    f.nextDay();
  }
  const rows = operationLogs(f.db, { category: 'job' }).items.filter(r => r.status === 'completed');
  assert.deepEqual(rows.map(r => r.id), [ids[1], ids[0]]);
  const read = id => f.db.prepare('SELECT summary FROM reflection_summaries WHERE id=?').get(id)?.summary;
  assert.deepEqual(ids.map(read), ['首日总结', '次日总结']);
  pruneOperationLogs(f.db, 1, f.now);
  assert.deepEqual(ids.map(read), [undefined, '次日总结']);
  clearOperationLogs(f.db);
  f.start();
  assert.equal(read(ids[1]), undefined);
  assert.equal(f.status().lastSummary, '');
});

test('missing cognition explicitly fails organization but permits main-session reflection', async t => {
  const f = fixture(t, { jobMode: 'cognition' });
  f.add('下午去了展览馆');
  assert.equal((await f.runOrganize()).status, 'failed');
  assert.equal(f.pushed.length, 0);
  const result = await f.runManual();
  assert.equal(result.status, 'pending');
  assert.deepEqual(f.pushed[0].meta, { jobId: result.jobId, kind: 'reflection' });
  assert.equal(f.status().pending.reflection, true);
  assert.equal(f.status().pending.mode, 'main');
});

test('a successful request without finish never commits either cursor', async t => {
  const f = fixture(t, { jobMode: 'cognition' });
  f.host.cognition = { request: async () => ({ text: 'ok' }) };
  f.add('整理旧相册');
  const before = [f.j.state.cursor, f.j.reflectionState.cursor];
  for (const run of [f.runOrganize, f.runManual]) {
    const result = await run();
    assert.equal(result.status, 'failed');
    assert.match(result.reason, /未提交完成回执/);
    assert.equal(f.j.job, null);
    assert.deepEqual([f.j.state.cursor, f.j.reflectionState.cursor], before);
  }
});

test('cancelled job cannot render or finish the following job', async t => {
  const f = fixture(t, { jobMode: 'main' });
  f.add('整理今日照片');
  const first = await f.runOrganize();
  f.j.run('cancelJob', first);
  const second = await f.runManual();
  assert.equal(f.pushed[0].render(), null);
  await assert.rejects(f.call('reflect', { action: 'finish', jobId: first.jobId }));
  assert.equal(f.j.job.id, second.jobId);
  assert.ok(f.pushed[1].render());
});

test('reflection checks decay both at collection and when pending is claimed', async t => {
  const f = fixture(t, { decayEnabled: true, jobMode: 'main' });
  t.mock.timers.enable({ apis: ['Date'], now: START - 200 * DAY });
  const faded = f.store.run('create', { content: '南门看过展览', kind: 'experience' }, true);
  t.mock.timers.setTime(START - 60 * DAY);
  const fuzzy = f.store.run('create', { content: '北门看过演出', kind: 'experience' }, true);
  t.mock.timers.setTime(START);
  for (const m of [faded, fuzzy]) f.store.run('update', { id: m.id, title: m.content + '更正' }, true);
  const ticket = f.store.run('create', { content: '入场券', expiresAt: START + 500 }, true);
  f.add('今天散步了。');
  const { jobId } = await f.runManual();
  assert.deepEqual(f.j.job.memories, [ticket.id, fuzzy.id]);
  f.setNow(START + 1000);
  const { memories } = await f.call('reflect', { action: 'pending', jobId });
  assert.deepEqual(memories.map(m => [m.id, m.status]), [[fuzzy.id, 'fuzzy']]);
});

test('midnight timer releases an unclaimed reflection without a receipt or poll', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { jobMode: 'main', dailyReflectionEnabled: false });
  f.setNow(Date.parse('2026-10-15T23:59:55+08:00'));
  f.add('昨天整理书架');
  const { jobId } = await f.runManual();
  assert.equal(f.j.job.id, jobId);
  f.setNow(f.now + 5000);
  t.mock.timers.tick(5000);
  assert.equal(f.j.job, null);
  assert.equal(f.pushed.at(-1).render(), null);
  assert.match(f.status().lastReason, /跨日/);
  await assert.rejects(f.call('reflect', { action: 'pending', jobId }), /跨日/);
});

for (const receiptFirst of [true, false]) {
  test(`Beijing midnight releases reflection with receiptFirst=${receiptFirst}`, async t => {
    const f = fixture(t, { jobMode: 'main' });
    f.setNow(Date.parse('2026-10-15T23:59:55+08:00'));
    f.add('昨天整理书架');
    const { jobId } = await f.runManual();
    assert.ok(f.pushed.at(-1).render());
    await f.call('reflect', { action: 'pending', jobId });
    f.setNow(f.now + 10000);
    f.add('今天整理书桌');
    const late = () => f.call('reflect', { action: 'finish', jobId, summary: '昨日总结' });
    if (receiptFirst) await assert.rejects(late(), /跨日/);
    const fresh = await f.runManual();
    assert.equal(fresh.status, 'pending');
    await assert.rejects(late());
    assert.equal(f.status().pending.id, fresh.jobId);
    assert.equal(f.status().createsToday, 0);
    assert.equal(f.status().attemptsToday, 0);
    assert.equal(f.status().completedToday, false);
    await f.call('reflect', { action: 'pending', jobId: fresh.jobId });
    await f.call('reflect', { action: 'finish', jobId: fresh.jobId, summary: '今日总结' });
    assert.equal(f.status().completedToday, true);
  });
}

test('timeout rejects a late write and releases the scheduler after the old request settles', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { jobMode: 'cognition' });
  const cursor = f.add('今天一起整理书架');
  const old = Promise.withResolvers();
  f.host.cognition = { request: () => old.promise };
  const task = f.runManual();
  const jobId = f.status().pending.id;
  await f.call('reflect', { action: 'pending', jobId });
  t.mock.timers.tick(15 * 60000);
  assert.equal((await task).status, 'failed');
  await assert.rejects(f.call('write', { action: 'create', jobId, cursor, evidence: '今天一起整理书架', content: '迟到内容' }));
  assert.equal(f.store.all().length, 0);
  assert.equal((await f.runManual()).status, 'deferred');
  old.resolve({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.status().busy, false);
  assert.equal(f.status().createsToday, 0);
});

test('reflection config defaults, validation, and schedule never stack across days', () => {
  assert.equal(legacyDefaults().dailyReflectionEnabled, false);
  assert.equal(legacyDefaults().reflectionTime, '22:00');
  assert.equal(legacyDefaults().reflectionCreates, 2);
  assert.equal(validate(defaults(), { reflectionTime: '09:30', reflectionCreates: 2 }).reflectionTime, '09:30');
  assert.throws(() => validate(defaults(), { reflectionTime: '25:00' }));
  assert.throws(() => validate(defaults(), { reflectionCreates: 0 }));
  assert.throws(() => validate(defaults(), { reflectionCreates: 3 }));
  const broken = normalizeConfig({ dailyReflectionEnabled: true, reflectionTime: 'bad' });
  assert.equal(broken.cfg.dailyReflectionEnabled, false);
  assert.ok(broken.skipped.includes('reflectionTime'));

  // Before 22:00 today -> today 22:00; after 22:00 or already completed -> tomorrow 22:00.
  const cfg = { ...defaults(), memoryRead: true, dailyReflectionEnabled: true, reflectionTime: '22:00' };
  assert.equal(nextReflectionCheck(cfg, START, false), SLOT_TODAY);
  assert.equal(nextReflectionCheck(cfg, START, true), SLOT_TODAY + DAY);
  assert.equal(nextReflectionCheck(cfg, SLOT_TODAY + 60_000, false), SLOT_TODAY + DAY);
  assert.equal(nextReflectionCheck({ ...cfg, scheduleEnabled: false }, START, false), SLOT_TODAY);
  assert.equal(nextReflectionCheck({ ...cfg, memoryRead: false }, START, false), null);
});

test('reflection takes only Beijing today and rechecks protected memories at claim', async t => {
  const f = fixture(t);
  for (let i = 0; i < 16; i++) f.add('昨日对话', { ts: new Date(f.now - DAY).toISOString() });
  const cursor = f.add('今天一起跑步');
  const changes = [{ sensitive: true }, { localOnly: true }, { suppressed: true }, { status: 'archived' }, null, {}];
  const ids = changes.map((_, i) => {
    const { id } = f.store.run('create', { content: `合成资料${i}` }, true);
    f.db.prepare("UPDATE memories SET data=json_set(data,'$.updatedAt',?) WHERE id=?").run(f.now, id);
    return id;
  });
  const { jobId } = await f.runManual();
  assert.equal(f.j.job.memories.length, 6);
  changes.forEach((patch, i) => {
    if (!patch) f.db.prepare('DELETE FROM memories WHERE id=?').run(ids[i]);
    else f.db.prepare('UPDATE memories SET data=json_patch(data,?) WHERE id=?').run(JSON.stringify(patch), ids[i]);
  });
  const batch = await f.call('reflect', { action: 'pending', jobId });
  assert.deepEqual(batch.events.map(e => e.cursor), [cursor]);
  assert.deepEqual(batch.memories.map(m => m.id), [ids.at(-1)]);
  f.nextDay();
  await assert.rejects(f.call('reflect', { action: 'finish', jobId }), /反思授权已关闭|失效/);
  assert.equal(f.status().completedToday, false);
});

test('reflection runs independently with organize off, exhausted, or already caught up', async (t) => {
  const f = fixture(t, { scheduleEnabled: false, dailyJobs: 1 });
  // Empty day skips without waking the model or consuming daily quota.
  const empty = await f.runAuto();
  assert.equal(empty.status, 'skipped');
  assert.equal(empty.reason, '当日没有可用材料');
  assert.equal(f.pushed.length, 0);
  assert.equal(f.status().completedToday, false);
  assert.equal(f.status().attemptsToday, 0);

  const evidence = '今天讨论了希望回答先说结论再展开细节。';
  const cursor = f.add(evidence);

  // Organize finishes and exhausts dailyJobs=1 FIRST.
  const org = await f.runOrganize();
  assert.equal(org.status, 'pending');
  await f.call('reflect', { action: 'pending', jobId: org.jobId });
  await f.call('reflect', { action: 'relation_candidates', jobId: org.jobId });
  await f.call('reflect', { action: 'finish', jobId: org.jobId });
  assert.equal(f.j.run('jobStatus').today, 1);
  assert.equal((await f.runOrganize()).reason, '达到每日整理上限');

  // Independent reflection STILL sees today's event!
  const ref = await f.runManual();
  assert.equal(ref.status, 'pending');
  const pending = await f.call('reflect', { action: 'pending', jobId: ref.jobId });
  assert.equal(pending.kind, 'reflection');
  assert.deepEqual(pending.events.map((e) => e.cursor), [cursor]);
  assert.equal(pending.canWrite, true);
  assert.equal(pending.reflectionCreates, 2);

  // Cannot invoke organize relation_candidates or manage during reflection.
  await assert.rejects(f.call('reflect', { action: 'relation_candidates', jobId: ref.jobId }), /反思任务/);
  await assert.rejects(f.call('manage', { action: 'archive', id: 'M0000000000000001' }), /整理期间|仅允许/);

  // Save 2 candidate reflections, 3rd blocked by reflectionCreates=2.
  const c1 = await f.call('write', {
    action: 'create', jobId: ref.jobId, cursor, evidence: '希望回答先说结论再展开细节',
    kind: 'preference', subject: 'owner', status: 'candidate', content: '主人偏好回答先给结论再展开。',
  });
  const c2 = await f.call('write', {
    action: 'create', jobId: ref.jobId, cursor, evidence: '今天讨论了希望回答先说结论再展开细节',
    kind: 'self', status: 'candidate', content: '下次讨论问题时我应先说结论。',
  });
  assert.ok(c1.id && c2.id);
  await assert.rejects(
    f.call('write', {
      action: 'create', jobId: ref.jobId, cursor, evidence,
      kind: 'self', status: 'candidate', content: '第三条超出每日反思上限的记录。',
    }),
    /保存上限/
  );
  // Reflection writes count in writes table (reuse quota preflight) and respect maxNewDay.
  assert.equal(f.db.prepare('SELECT count(*) n FROM writes WHERE exempt=0').get().n, 2);

  const summary = '今天确认了回答先说结论的相处偏好，下次先给要点。';
  const done = await f.call('reflect', { action: 'finish', jobId: ref.jobId, summary });
  assert.equal(done.status, 'completed');
  assert.equal(f.status().completedToday, true);
  assert.equal(f.status().createsToday, 2);
  assert.equal(f.status().lastSummary, summary);

  // Manual and auto share the 1/day success quota.
  assert.equal((await f.runManual()).reason, '今日已完成反思');
  assert.equal((await f.runAuto()).reason, '今日已完成反思');

  // Job logs contain reflection action code, never summary or conversation text.
  const refLogs = f.j.run('jobLogs').filter((r) => r.id === ref.jobId);
  assert.deepEqual(refLogs.map((r) => [r.source, r.action, r.status]), [
    ['owner', 'manualReflection', 'completed'],
    ['owner', 'manualReflection', 'pending'],
  ]);
  assert.doesNotMatch(JSON.stringify(refLogs), /先说结论|偏好|要点/);

  // Restart on the same day keeps completedToday and createsToday!
  f.start();
  assert.equal(f.status().completedToday, true);
  assert.equal(f.status().createsToday, 2);
  assert.equal((await f.runAuto()).reason, '今日已完成反思');

  // Next day resets daily state without piling up.
  f.nextDay();
  assert.equal(f.status().completedToday, false);
  assert.equal(f.status().createsToday, 0);
  assert.equal(f.status().attemptsToday, 0);
});

test('read-only reflection summarizes without saving and uses least-privilege cognition tools', async (t) => {
  const f = fixture(t, { memoryWrite: false });
  f.add('今天我们一起回顾了整理流程，沟通非常顺畅。');
  f.host.cognition = {
    request: async ({ tools: granted }) => {
      assert.deepEqual(granted, ['public_memory_search', 'public_memory_reflect']);
      const id = f.status().pending.id;
      const pending = await f.call('reflect', { action: 'pending', jobId: id });
      assert.equal(pending.canWrite, false);
      await assert.rejects(
        f.call('write', { action: 'create', jobId: id, content: '只读禁止保存' }),
        /未获写入授权|未授权/
      );
      await f.call('reflect', { action: 'finish', jobId: id, summary: '只读总结完成，未写入新记忆。' });
      return { text: 'ok' };
    },
  };
  const result = await f.runAuto();
  assert.equal(result.status, 'completed');
  assert.equal(f.status().lastSummary, '只读总结完成，未写入新记忆。');
  assert.equal(f.status().createsToday, 0);
  assert.equal(f.store.all().length, 0);
});

test('reflection mutexes with organize, respects quiet hours, retries once on failure, and recovers from restart', async (t) => {
  const f = fixture(t, { sleep: '23:00~08:00', jobMode: 'cognition' });
  f.add('今天试用了新的整理提示。');

  // Quiet hours skip scheduled reflection, while manual is still allowed.
  f.setNow(Date.parse('2026-10-15T23:30:00+08:00'));
  assert.equal((await f.runAuto()).reason, '休眠时段');
  f.setNow(START);

  // Organize busy -> reflection defers.
  let releaseOrg;
  f.host.cognition = { request: async () => new Promise((resolve) => { releaseOrg = resolve; }) };
  const orgPromise = f.runOrganize();
  assert.equal(f.j.run('jobStatus').pending.kind, 'organize');
  assert.equal((await f.runManual()).status, 'deferred');
  assert.equal((await f.runAuto()).status, 'deferred');
  f.j.run('cancelJob', { jobId: f.j.run('jobStatus').pending.id });
  await orgPromise;
  releaseOrg({ text: 'cancelled' });
  await f.j.cognitionInFlight;

  // Failed auto attempt 1 -> attemptsToday=1 (eligible for 1 retry).
  f.host.cognition = { request: async () => ({ error: 'simulated failure' }) };
  assert.equal((await f.runAuto()).status, 'failed');
  assert.equal(f.status().attemptsToday, 1);
  assert.equal(f.status().completedToday, false);

  // Failed auto attempt 2 -> attemptsToday=2, no more auto retries today.
  assert.equal((await f.runAuto()).status, 'failed');
  assert.equal(f.status().attemptsToday, 2);
  assert.equal((await f.runAuto()).reason, '今日反思重试次数已用完');

  // Restart while pending marks failed cleanly without marking completed.
  f.j.saveReflection({ lastStatus: 'pending', lastReason: '进行中' });
  f.start();
  assert.equal(f.status().lastStatus, 'failed');
  assert.equal(f.status().completedToday, false);
});

test('reflection respects maxNewHour/maxNewDay quota and revocation cancels active reflection', async (t) => {
  const f = fixture(t, { maxNewHour: 1, maxNewDay: 1, jobMode: 'cognition' });
  const evidence = '今天决定晚饭后散步二十分钟。';
  const cursor = f.add(evidence);
  f.store.run('create', { content: '占用当天自主记录额度' }, true);
  f.db.prepare('INSERT INTO writes VALUES(?,?,0)').run(Date.now(), 'console:0');

  let aborted = false;
  let started;
  const ready = new Promise((r) => { started = r; });
  f.host.cognition = {
    request: async ({ signal }) => {
      const id = f.status().pending.id;
      await f.call('reflect', { action: 'pending', jobId: id });
      await assert.rejects(
        f.call('write', {
          action: 'create', jobId: id, cursor, evidence, status: 'candidate',
          content: '超过每日新增额度的反思记录。',
        }),
        /额度/
      );
      signal.addEventListener('abort', () => { aborted = true; }, { once: true });
      started(id);
      return new Promise(() => {});
    },
  };
  const running = f.runAuto();
  await ready;
  f.set({ dailyReflectionEnabled: false });
  assert.equal((await running).status, 'failed');
  assert.equal(aborted, true);
  assert.equal(f.status().completedToday, false);
});
