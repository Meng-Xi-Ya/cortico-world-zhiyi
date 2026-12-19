import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaults} from '../src/config.js';
import {Jobs,nextCheck} from '../src/jobs.js';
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
  const host={store:{latestCursor:()=>events.length,range:({fromCursor,toCursor,source,origin})=>{
    ranges++;
    assert.ok(source==='console'&&origin==='internal'||source==='desktop-pet'&&origin==='external');
    return events.filter(e=>fromCursor<=e.cursor&&e.cursor<=toCursor&&e.source===source&&e.origin===origin);
  }},pushDeferred:(event,opts)=>pushed.push({source:'zhiyi',...event,opts})};
  const start=()=>{j?.stop();j=new Jobs({db,host,store:{all:()=>rows},getConfig:()=>cfg,now:()=>now,random:()=>.5});j.start();};
  const set=patch=>{Object.assign(cfg,patch);j.changed(patch);};
  t.after(()=>{j?.stop();db.close();});
  return {cfg,host,add,start,set,pushed,rows,get j(){return j;},get ranges(){return ranges;},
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
  const retry=await f.run(); f.j.run('pending',retry); f.j.run('finish',retry);
  assert.equal(f.status().cursor,long);
  for(let k=0;k<19;k++)f.add();
  const batch=await f.run(); assert.equal(f.j.run('pending',batch).events.length,16);
  f.j.run('finish',batch); assert.equal(f.status().cursor,long+16);
  f.set({dailyJobs:f.status().today}); assert.equal((await f.run()).status,'skipped');
  f.day(); assert.equal(f.status().today,0);
});

test('manual jobs require authorization and re-enabling skips opt-out messages',async t=>{
  const f=fixture(t); f.start();
  f.add('待处理'); const task=await f.run();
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
  assert.equal((await f.run()).status,'skipped');
  assert.equal(f.ranges,reads);
  f.set({scheduleEnabled:true,jobMode:'manual'});
  assert.equal(f.status().cursor,2);
  assert.equal((await f.run()).status,'skipped');
  const newCursor=f.add('重新授权后');
  const next=await f.run();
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

test('manual cancellation and write revocation do not commit the pending batch',async t=>{
  const f=fixture(t); f.start(); f.add();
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
  f.set({memoryWrite:true});
  assert.throws(()=>f.j.write(readOnly.jobId,'create',()=>{}),/未获写入授权/);
  assert.equal(f.j.run('finish',readOnly).status,'completed');
  assert.equal(f.status().cursor,1);
});

test('cognition tools are least-privilege and authorization revocation cancels access immediately',async t=>{
  const f=fixture(t,{...enabled,jobMode:'cognition'}); f.start(); f.add();
  assert.equal((await f.run()).status,'failed');
  assert.equal(f.status().cursor,0);
  let started,finish,aborted;
  const requested=new Promise(resolve=>{started=resolve;});
  const inflight=new Promise(resolve=>{finish=resolve;});
  f.host.cognition={request:async request=>{
    assert.deepEqual(request.tools,['public_memory_search','public_memory_reflect','public_memory_write']);
    const task=f.j.run('pending',{jobId:f.status().pending.id});
    assert.equal(task.reflection,true);
    request.signal.addEventListener('abort',()=>{aborted=true;},{once:true});
    started(task);
    return inflight;
  }};
  const running=f.run(); const task=await requested;
  f.set({reflectionEnabled:false});
  assert.equal((await running).status,'failed'); assert.equal(aborted,true);
  assert.equal(f.status().pending,null); assert.equal(f.status().cursor,0);
  assert.throws(()=>f.j.write(task.jobId,'create',()=>{}),/jobId/);
  assert.throws(()=>f.j.write(undefined,'create',()=>{}),/jobId/);
  assert.equal((await f.run()).status,'deferred');
  finish({text:'late'}); await f.j.cognitionInFlight;
  f.set({memoryWrite:false});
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
  const f=fixture(t,{reminisceEnabled:true}); f.start();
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
