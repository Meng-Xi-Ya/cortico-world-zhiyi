import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaults} from '../src/config.js';
import {Jobs,nextCheck} from '../src/jobs.js';
import {operationLogs} from '../src/logs.js';
import {Recall} from '../src/recall.js';
import {Reminders} from '../src/reminders.js';
import {Store} from '../src/store.js';
import {tools} from '../src/tools.js';
import { beijingDay, beijingMidnight, beijingDateString } from '../src/time.js';

const DAY=86400000, START=Date.parse('2026-01-01T10:00+08:00');
const enabled={memoryRead:true,memoryWrite:true,scheduleEnabled:true,reflectionEnabled:true};

test('Beijing quota day, clock scheduling and date key agree at the year boundary', () => {
  const midnight = Date.parse('2025-12-31T16:00:00Z');
  assert.equal(beijingMidnight(midnight - 1), midnight - DAY);
  assert.equal(beijingMidnight(midnight), midnight);
  assert.equal(beijingDay(midnight), beijingDay(midnight - 1) + 1);
  assert.equal(beijingDateString(midnight - 1), '2025-12-31');
  assert.equal(beijingDateString(midnight), '2026-01-01');
  const cfg = { ...defaults(), ...enabled, scheduleMode: 'clock', clockTimes: '00:00' };
  assert.equal(nextCheck(cfg, midnight - 1), midnight);
  assert.equal(nextCheck(cfg, midnight), midnight + DAY);
});

function fixture(t,settings=enabled){
  const db=new DatabaseSync(':memory:'), cfg={...defaults(),...settings};
  const events=[],pushed=[],rows=[{id:'M1',status:'active',createdAt:START-DAY-1,content:'不要把此原文塞进提醒'}];
  let now=START,j,ranges=0;
  const add=(text='控制台样本',fields={})=>{
    const event={source:'console',type:'console.message',origin:'internal',cursor:events.length+1,text,...fields};
    events.push(event);
    return event.cursor;
  };
  const host={store:{latestCursor:()=>events.length,get:(cursor)=>events[cursor-1],range:({fromCursor,toCursor,source,origin})=>{
    ranges++;
    assert.ok(source==='console'&&origin==='internal'||source==='desktop-pet'&&origin==='external');
    return events.filter(e=>fromCursor<=e.cursor&&e.cursor<=toCursor&&e.source===source&&e.origin===origin);
  }},pushDeferred:(event,opts)=>pushed.push({source:'zhiyi',...event,opts})};
  const start=()=>{j?.stop();j=new Jobs({db,host,store:{all:()=>rows},getConfig:()=>cfg,now:()=>now,random:()=>.5});j.start();};
  const set=patch=>{Object.assign(cfg,patch);j.changed(patch);};
  t.after(()=>{j?.stop();db.close();});
  return {db,cfg,host,add,start,set,pushed,rows,get j(){return j;},get ranges(){return ranges;},
    run:()=>j.run('runNow'),status:()=>j.run('jobStatus'),tick:()=>j.check(false),day:()=>{now+=DAY;}};
}

test('schedule is opt-in and jitter survives unchanged settings and restart',async t=>{
  const cfg={...defaults(),...enabled};
  assert.equal(nextCheck(defaults(),START),null);
  assert.equal(nextCheck({...cfg,jobMode:'manual'},START),null);
  assert.equal(nextCheck({...cfg,memoryRead:false},START),null);
  assert.equal(nextCheck(cfg,START,()=>0)-START,144*60000);
  assert.equal(nextCheck(cfg,START,()=>1)-START,216*60000);
  assert.equal(nextCheck({...cfg,scheduleMode:'clock',clockTimes:'11:00,15:00'},START)-START,3600000);
  const f=fixture(t); f.add(); f.start();
  assert.equal(f.status().cursor,1);
  assert.equal((await f.run()).status,'skipped');
  const next=f.status().nextAt;
  f.set({sleep:'23:00~11:00'}); f.add();
  assert.equal((await f.tick()).status,'skipped');
  f.set({sleep:''}); f.j.phase({state:'tools'});
  assert.equal((await f.run()).status,'deferred');
  f.start();
  assert.equal(f.status().nextAt,next);
});

test('only supported trusted events are exposed and writes require the current batch',async t=>{
  const f=fixture(t,{...enabled,jobCreates:1,jobUpdates:1});
  const before=f.add('水位前样本'); f.start();
  const consoleCursor=f.add('昵称与装饰',{meta:{body:'控制台原文'}});
  const pet=f.add('桌宠消息',{type:'desktop-pet.message',source:'desktop-pet',origin:'external'});
  const speech=f.add('桌宠语音',{type:'desktop-pet.speech',source:'desktop-pet',origin:'external'});
  const qq=f.add('不应收到 QQ 内容',{source:'qq',type:'qq.message',origin:'external'});
  f.add('伪造来源',{source:'other',type:'console.message'});
  f.add('伪造类型',{source:'console',type:'desktop-pet.speech'});
  f.add('伪造控制台 origin',{origin:'external'});
  f.add('伪造桌宠 origin',{source:'desktop-pet',type:'desktop-pet.speech'});
  f.add('不应接受归档事件',{contextDelivery:'archive-only'});
  f.add('不应接受模块提醒',{source:'zhiyi',type:'zhiyi.organize'});
  const long=f.add('字'.repeat(512)+'截断部分');
  const first=await f.run();
  assert.equal(first.status,'pending');
  assert.match(f.pushed.at(-1).render(),/不主动分享/);
  f.j.settled(f.pushed,'discarded');
  assert.equal(f.status().cursor,before);
  const second=await f.run();
  assert.throws(()=>f.j.run('pending'),/不存在/);
  assert.throws(()=>f.j.run('finish',second),/先读取/);
  assert.throws(()=>f.j.evidence(second.jobId,consoleCursor,'控制台原文'),/先读取/);
  const task=f.j.run('pending',second);
  assert.deepEqual(task.events.map(e=>[e.cursor,e.text]),[[consoleCursor,'控制台原文'],[pet,'桌宠消息'],[speech,'桌宠语音'],[long,'字'.repeat(512)]]);
  assert.equal(task.events.at(-1).truncated,true);
  f.j.evidence(second.jobId,consoleCursor,'原文');
  assert.throws(()=>f.j.evidence(second.jobId,consoleCursor,'昵称'),/可信原文/);
  assert.throws(()=>f.j.evidence(second.jobId,qq,'QQ'),/可信原文/);
  assert.throws(()=>f.j.evidence(second.jobId,before,'水位前样本'),/可信原文/);
  assert.throws(()=>f.j.evidence(second.jobId,long,'截断部分'),/可信原文/);
  assert.throws(()=>f.j.write('fake','create',()=>{}),/jobId/);
  assert.throws(()=>f.j.write(undefined,'create',()=>{}),/jobId/);
  f.j.write(second.jobId,'create',()=>({duplicate:true}));
  f.j.write(second.jobId,'create',()=>true);
  assert.throws(()=>f.j.write(second.jobId,'supersede',()=>true),/上限/);
  f.j.write(second.jobId,'update',()=>true);
  assert.throws(()=>f.j.write(second.jobId,'update',()=>true),/上限/);
  f.pushed.at(-1).render(); f.j.turnEnded();
  assert.equal(f.status().cursor,before);
  f.start(); assert.equal(f.status().today,2);
  const retry=await f.run(); f.j.run('pending',retry);
  assert.throws(()=>f.j.run('finish',retry),/relation_candidates/);
  assert.equal(f.status().cursor,before);
  f.j.recordReview(retry.jobId,{checked:0,visibleIds:[],stamps:[]});
  f.j.run('finish',retry);
  assert.equal(f.status().cursor,long);
  for(let k=0;k<19;k++)f.add();
  const batch=await f.run(); assert.equal(f.j.run('pending',batch).events.length,16);
  f.j.recordReview(batch.jobId,{checked:0,visibleIds:[],stamps:[]});
  f.j.run('finish',batch); assert.equal(f.status().cursor,long+16);
  f.set({dailyJobs:f.status().today}); assert.equal((await f.run()).status,'skipped');
  f.day(); assert.equal(f.status().today,0);
});

test('organize pauses cost no creates or progress, tracks newly inserted rows and rejects cancelled retries', async t => {
  const f = fixture(t, { ...enabled, jobCreates: 2 });
  const store = new Store(f.db, () => f.cfg);
  f.db.exec('CREATE TABLE writes(ts INTEGER,evidence TEXT,exempt INTEGER)');
  f.start();
  const original = '我和主人在山谷木屋一起完成了彩色台灯的设计草图';
  const rewrite = original + '留念';
  const cursor = f.add(original), next = f.add(rewrite);
  const { jobId } = await f.run();
  f.j.run('pending', { jobId });
  const w = { running: true, db: f.db, cfg: f.cfg, jobs: f.j, store, host: f.host };
  const api = tools(w).find(x => x.name === 'public_memory_write');
  async function write(content, cursor, extra) {
    const result = await api.handler({ action: 'create', jobId, content, cursor, evidence: content, ...extra });
    if (result.failed) throw Error(result.text);
    return JSON.parse(result);
  }
  const first = await write(original, cursor);
  const paused = await write(rewrite, next);
  assert.equal(paused.saved, false);
  assert.equal(paused.candidates[0].id, first.id);
  assert.equal(f.status().pending.creates, 1);
  assert.equal(f.status().cursor, 0);
  const retry = { independent: paused.independent };
  await assert.rejects(write(rewrite, cursor, retry), /原文/);
  const pending = write(rewrite, next, retry);
  const queued = write(original, cursor);
  f.j.run('cancelJob', { jobId });
  await Promise.all([assert.rejects(pending, /取消|结束|abort/i), assert.rejects(queued, /取消|结束|abort/i)]);
  await assert.rejects(write(rewrite, next, retry), /jobId/);
  assert.equal(f.status().cursor, 0);
  assert.equal(f.status().creates, 1);
  assert.equal(store.all().length, 1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM writes').get().n, 1);
});

test('batch edits invalidate the lookup, independent retry consumes one slot and only finish advances', async t => {
  const f = fixture(t, { ...enabled, jobCreates: 1 });
  const store = new Store(f.db, () => f.cfg);
  f.db.exec('CREATE TABLE writes(ts INTEGER,evidence TEXT,exempt INTEGER)');
  f.start();
  const original = '去年我们在溪边种下了一排白色的绣球花';
  const { id } = store.run('create', { content: original }, true);
  const content = original + '留念';
  const cursor = f.add(content);
  const { jobId } = await f.run();
  f.j.run('pending', { jobId });
  const api = tools({ running: true, db: f.db, cfg: f.cfg, jobs: f.j, store, host: f.host });
  const request = { action: 'create', jobId, cursor, content, evidence: content };
  const write = extra => api.find(x => x.name === 'public_memory_write').handler({ ...request, ...extra });
  const paused = JSON.parse(await write());
  assert.equal(paused.saved, false);
  store.run('update', { id, content: original + '合影' }, true);
  assert.match((await write({ independent: paused.independent })).text, /失效/);
  assert.equal(f.status().pending.creates, 0);
  const fresh = JSON.parse(await write());
  assert.equal(fresh.candidates[0].id, id);
  const retry = { independent: fresh.independent };
  f.db.exec(`CREATE TRIGGER reject_usage BEFORE INSERT ON job_state BEGIN SELECT RAISE(ABORT,'usage error'); END`);
  assert.match((await write(retry)).text, /usage error/);
  assert.equal(f.status().pending.creates, 0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM writes').get().n, 0);
  assert.equal(store.all().length, 1);
  f.db.exec('DROP TRIGGER reject_usage');
  const saved = JSON.parse(await write(retry));
  assert.ok(saved.id);
  assert.equal(JSON.parse(await write(retry)).duplicate, true);
  assert.equal(f.status().pending.creates, 1);
  assert.equal(f.status().cursor, 0);
  assert.equal(store.all().length, 2);
  const review = await api.find(x => x.name === 'public_memory_reflect').handler({ action: 'relation_candidates', jobId });
  assert.equal(review.failed, undefined, review.text);
  assert.equal(f.status().cursor, 0);
  f.j.run('finish', { jobId });
  assert.equal(f.status().cursor, cursor);
  assert.equal(f.status().creates, 1);
});

test('scheduled jobs are revoked and do not revisit opt-out messages after re-enabling',async t=>{
  const f=fixture(t); f.start();
  f.add('待处理'); const task=await f.tick();
  f.j.run('pending',task); assert.equal(f.status().cursor,0);
  f.set({scheduleEnabled:false});
  assert.equal(f.status().pending,null);
  assert.equal(f.status().cursor,0);
  assert.equal(f.status().nextAt,null);
  assert.equal(f.pushed.at(-1).render(),null);
  assert.throws(()=>f.j.run('pending',task),/失效/);
  assert.throws(()=>f.j.run('finish',task),/失效/);
  f.add('授权关闭期间');
  const reads=f.ranges;
  assert.equal((await f.tick()).status,'skipped');
  assert.equal(f.ranges,reads);
  f.set({scheduleEnabled:true,jobMode:'main'});
  assert.equal((await f.tick()).status,'skipped');
  assert.equal(f.status().cursor,2);
  const newCursor=f.add('重新授权后');
  const next=await f.tick();
  assert.equal(f.j.run('pending',next).events[0].cursor,newCursor);
  f.pushed.at(-1).render(); f.set({memoryRead:false});
  assert.equal(f.status().pending,null);
  assert.equal(f.status().cursor,2);
  assert.throws(()=>f.j.write(undefined,'create',()=>{}),/jobId/);
  f.j.turnEnded();
  assert.equal(f.j.inJobScope(),false);
  const lastOff=f.add('离线关闭期间');
  f.cfg.memoryRead=true; f.start();
  assert.equal(f.status().cursor,lastOff);
});

test('panel runs one manual batch with the schedule off and model tools retain their permissions', async (t) => {
  const f = fixture(t, {
    ...enabled, scheduleEnabled: false, jobCreates: 1, dailyJobs: 1, memoryManage: true,
    ownerRead: true, ownerSuggest: true,
  });
  const store = new Store(f.db, () => f.cfg);
  f.db.exec('CREATE TABLE writes(ts INTEGER,evidence TEXT,exempt INTEGER);');
  const w = { db: f.db, cfg: f.cfg, store, host: f.host, get jobs() { return f.j; }, running: true };
  w.recall = new Recall(f.db, store, () => f.cfg, () => '');
  w.reminders = new Reminders(w);
  w.reminders.start();
  t.after(() => w.reminders.stop());
  const handlers = new Map(tools(w).map(({ name, handler }) => [name, handler]));
  const call = async (name, args) => {
    const result = await handlers.get(`public_memory_${name}`)(args);
    if (result.failed) throw Error(result.text);
    return JSON.parse(result);
  };

  f.add('首次启动水位之前'); f.start();
  assert.equal(f.status().organizeNextAt, null);
  assert.equal((await f.tick()).status, 'skipped');
  assert.equal(f.ranges, 0);
  const evidence = '我们在栈道上听见了雨声。';
  const cursor = f.add(evidence);
  const { jobId } = await f.run();
  f.set({ scheduleEnabled: true });
  f.set({ scheduleEnabled: false });
  assert.equal(f.status().pending.trigger, 'manual');
  assert.equal(f.status().cursor, cursor - 1);

  await assert.rejects(call('reflect', { action: 'finish', jobId }), /先读取/);
  await assert.rejects(call('reflect', { action: 'pending', jobId: '假的任务' }), /失效/);
  await assert.rejects(call('write', { action: 'create', content: '非任务写入' }), /jobId/);
  await assert.rejects(call('manage', { action: 'archive', id: 'M0000000000000001' }), /整理期间/);
  await assert.rejects(call('owner', { action: 'suggest' }), /整理期间/);
  const pending = await call('reflect', { action: 'pending', jobId });
  assert.deepEqual(pending.events.map((event) => event.cursor), [cursor]);
  assert.equal(pending.reflection, false);
  const input = { action: 'create', jobId, cursor, evidence, content: '一次雨天散步' };
  await assert.rejects(call('write', { ...input, jobId: '假的任务' }), /jobId/);
  await assert.rejects(call('write', { ...input, evidence: '错误摘录' }), /可信原文/);
  const { id } = await call('write', input);
  assert.equal(store.raw(id).source, `手动整理 ${jobId} · console:${cursor}`);
  await assert.rejects(call('write', { ...input, content: '第二条' }), /写入上限/);
  assert.equal(pending.canLink, true);
  await call('reflect', { action: 'relation_candidates', jobId });
  assert.equal((await call('reflect', { action: 'finish', jobId })).status, 'completed');
  assert.equal(f.status().cursor, cursor);
  const logs = f.j.run('jobLogs').filter((record) => record.id === jobId);
  assert.deepEqual(logs.map(({ source, action, status }) => [source, action, status]), [
    ['owner', 'manualOrganize', 'completed'], ['owner', 'manualOrganize', 'pending'],
  ]);
  assert.doesNotMatch(JSON.stringify(logs), /雨声|栈道/);

  await call('search', { action: 'read', id });
  await call('search', { action: 'search', query: '雨天散步' });
  await call('owner', { action: 'suggest', patch: { notes: '栈道观察笔记' }, cursor, evidence });
  await call('owner', { action: 'read' });
  await call('reflect', { action: 'commitments' });
  const commitment = store.run('create', { kind: 'commitment', content: '未来整理观察笔记' });
  await call('manage', { action: 'set_reminder', id: commitment.id, remindAt: Date.now() + 60_000 });
  await call('manage', { action: 'reminder_status', id: commitment.id });
  await call('manage', { action: 'cancel_reminder', id: commitment.id });
  await call('manage', { action: 'cancel_reminder', id: commitment.id }); // No-op; no lifecycle row.
  const recorded = operationLogs(f.db, { source: 'model', limit: 100 }).items;
  const statuses = (category, action) => recorded.filter((row) => row.category === category && row.action === action)
    .map((row) => row.status).sort();
  assert.deepEqual(statuses('memory', 'create'), ['failed', 'failed', 'failed', 'failed', 'success']);
  assert.equal(recorded.find((row) => row.action === 'create' && row.status === 'success').id, id);
  assert.deepEqual(statuses('memory', 'read'), ['success']);
  assert.deepEqual(statuses('owner', 'suggest'), ['failed', 'success']);
  assert.deepEqual(statuses('owner', 'read'), ['success']);
  assert.deepEqual(statuses('system', 'commitments'), ['success']);
  assert.deepEqual(statuses('system', 'pending'), ['failed']);
  assert.deepEqual(statuses('system', 'finish'), ['failed']);
  assert.deepEqual(statuses('recall', 'recall'), ['local']);
  assert.deepEqual(statuses('memory', 'search'), []);
  assert.deepEqual(statuses('reminder', 'setReminder'), ['scheduled']);
  assert.deepEqual(statuses('memory', 'set_reminder'), []);
  assert.deepEqual(statuses('reminder', 'cancelReminder'), ['cancelled']);
  assert.deepEqual(statuses('memory', 'cancel_reminder'), ['success']);
  assert.deepEqual(statuses('memory', 'reminder_status'), ['success']);
  assert.doesNotMatch(JSON.stringify(recorded), /雨天散步|雨声|栈道|观察笔记|错误摘录|假的任务/);

  f.start();
  assert.equal(f.status().cursor, cursor);
  assert.equal((await f.run()).reason, '达到每日整理上限');
  f.day();
  assert.equal((await f.run()).reason, '没有新内容');
  f.set({ memoryRead: false });
  f.add('读取未授权期间');
  const reads = f.ranges;
  assert.equal((await f.run()).status, 'skipped');
  assert.equal(f.ranges, reads);
  f.cfg.memoryRead = true;
  f.start();
  assert.equal((await f.run()).reason, '没有新内容');
});

test('legacy job state and log shape still load conservatively when scheduling is off', async (t) => {
  const f = fixture(t, { ...enabled, scheduleEnabled: false });
  f.db.exec('CREATE TABLE job_state(id INTEGER PRIMARY KEY, data TEXT NOT NULL);' +
    'CREATE TABLE job_logs(at INTEGER NOT NULL, data TEXT NOT NULL);');
  f.add('原定时授权的水位');
  const legacy = { id: 'legacy', status: 'completed', mode: 'cognition' };
  f.db.prepare('INSERT INTO job_state VALUES(1,?)').run(JSON.stringify({ organize: true, cursor: 1, nextAt: null }));
  f.db.prepare('INSERT INTO job_logs VALUES(?,?)').run(START, JSON.stringify(legacy));
  const cursor = f.add('上次成功整理之后');
  f.start();
  assert.deepEqual(f.j.run('jobLogs'), [legacy]);
  assert.equal(f.status().cursor, 1);
  const task = await f.run();
  assert.deepEqual(f.j.run('pending', task).events.map((event) => event.cursor), [cursor]);
});

test('manual cancellation and write revocation do not commit the pending batch',async t=>{
  const f=fixture(t,{...enabled,scheduleEnabled:false}); f.start(); f.add();
  const cancelled=await f.run();
  assert.equal(f.j.run('cancelJob',cancelled).status,'failed');
  assert.equal(f.status().cursor,0);
  assert.equal(f.pushed.at(-1).render(),null);
  const task=await f.run(); f.j.run('pending',task);
  f.set({memoryWrite:false});
  assert.equal(f.status().pending,null);
  assert.equal(f.status().cursor,0);
  assert.throws(()=>f.j.evidence(task.jobId,1,'控制台样本'),/jobId/);
  const readOnly=await f.run(); f.j.run('pending',readOnly);
  f.j.recordReview(readOnly.jobId,{checked:0,visibleIds:[],stamps:[]});
  f.set({memoryWrite:true});
  assert.throws(()=>f.j.write(readOnly.jobId,'create',()=>{}),/未获写入授权/);
  assert.equal(f.j.run('finish',readOnly).status,'completed');
  assert.equal(f.status().cursor,1);
});

test('cognition tools are least-privilege and authorization revocation cancels access immediately',async t=>{
  const f=fixture(t,{...enabled,scheduleEnabled:false,memoryManage:false,jobMode:'cognition'}); f.start(); f.add();
  assert.equal((await f.run()).status,'failed');
  assert.equal(f.status().cursor,0);
  let started,finish,aborted;
  const requested=new Promise(resolve=>{started=resolve;});
  const inflight=new Promise(resolve=>{finish=resolve;});
  f.host.cognition={request:async request=>{
    assert.deepEqual(request.tools,['public_memory_search','public_memory_reflect','public_memory_write']);
    const task=f.j.run('pending',{jobId:f.status().pending.id});
    assert.equal(task.reflection,false);
    request.signal.addEventListener('abort',()=>{aborted=true;},{once:true});
    started(task);
    return inflight;
  }};
  const running=f.run(); const task=await requested;
  f.set({memoryWrite:false});
  assert.equal((await running).status,'failed'); assert.equal(aborted,true);
  assert.equal(f.status().pending,null); assert.equal(f.status().cursor,0);
  assert.throws(()=>f.j.write(task.jobId,'create',()=>{}),/jobId/);
  assert.throws(()=>f.j.write(undefined,'create',()=>{}),/jobId/);
  assert.equal((await f.run()).status,'deferred');
  finish({text:'late'}); await f.j.cognitionInFlight;
  f.host.cognition={request:async({tools})=>{
    assert.deepEqual(tools,['public_memory_search','public_memory_reflect']);
    const task=f.j.run('pending',{jobId:f.status().pending.id});
    assert.equal(task.reflection,false);
    assert.throws(()=>f.j.write(task.jobId,'create',()=>{}),/未获写入授权/);
    f.j.run('finish',task);
    return {text:'done'};
  }};
  assert.equal((await f.run()).status,'completed');
  assert.equal(f.status().cursor,1);
});

test('reminiscence is opt-in, piggyback only, and invalidated before delivery',async t=>{
  const f=fixture(t,{reminisceEnabled:true,memoryRead:false}); f.start();
  assert.equal((await f.tick()).status,'skipped');
  assert.equal(f.pushed.length,0);
  f.set({memoryRead:true,reminisceDaily:1});
  assert.equal((await f.tick()).status,'reminded');
  const first=f.pushed.at(-1);
  assert.equal(first.opts.trigger,'piggyback');
  assert.equal(first.type,'zhiyi.reminisce');
  assert.equal(f.status().reminisced,0);
  assert.equal((await f.tick()).status,'skipped');
  f.set({reminisceEnabled:false}); f.set({reminisceEnabled:true});
  assert.equal(first.render(),null);
  assert.equal((await f.tick()).status,'reminded');
  f.rows[0].sensitive=true;
  assert.equal(f.pushed.at(-1).render(),null);
  assert.equal(f.status().reminisced,0);
  f.rows[0].sensitive=false;
  assert.equal((await f.tick()).status,'reminded');
  const text=f.pushed.at(-1).render();
  assert.match(text,/M1.*不主动分享/);
  assert.doesNotMatch(text,/不要把此原文塞进提醒/);
  assert.equal(f.pushed.at(-1).render(),null);
  assert.equal((await f.tick()).status,'skipped');
  assert.equal(f.status().reminisced,1);
});
