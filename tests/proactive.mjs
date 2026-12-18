import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defaults } from '../src/config.js';
import { Jobs, quietHours } from '../src/jobs.js';
import { Recall, eligibleForProactive, pickProactive } from '../src/recall.js';
import { Store } from '../src/store.js';

const MIN=60_000, DAY=1440*MIN, NOW=Date.parse('2026-12-15T00:30:00+08:00');
const options={reminisceContext:false,reminisceEmotion:false,reminisceAnniversary:false,reminisceCommitments:false,
  reminisceCooldownMinutes:180,reminisceRepeatDays:30};
const makeRow=(id,extra={})=>({id,status:'active',kind:'experience',title:'海边灯塔',summary:'那次我们在海边看灯塔',
  content:'仅保留在数据库中的正文',createdAt:NOW-3*DAY,occurredAt:NOW-3*DAY,tags:[],...extra});
const pick=(rows,settings,query='',now=NOW)=>pickProactive(rows,{query,now,cfg:{...defaults(),...options,...settings},random:()=>0});

test('context needs direct and distinctive local text matches; protected memories never qualify',()=>{
  const open=makeRow('good'), flags=[{sensitive:true},{localOnly:true},{suppressed:true},{status:'candidate'},
    {status:'conflict'},{status:'archived'},{status:'expired'},{expiresAt:NOW},{lastRecall:NOW-MIN},
    {kind:'commitment',done:true}];
  for(const [index,flag] of flags.entries()){
    const blocked=makeRow('blocked'+index,flag);
    assert.equal(eligibleForProactive(blocked,NOW,defaults()),false);
    assert.equal(pick([blocked],{reminisceContext:true},'海边灯塔'),null);
  }
  assert.deepEqual(pick([open],{reminisceContext:true},'今天聊聊海边灯塔'),{id:'good',kind:'context'});
  assert.equal(pick([open],{reminisceContext:true},'海边今晚吃什么'),null);
  assert.equal(pick([open],{reminisceContext:true},'仅保留在数据库中的正文'),null);
  assert.equal(pick([open],{reminisceContext:true},'今天过得怎么样'),null);
  assert.equal(pick([open],{reminisceContext:true},'别提起海边灯塔'),null);
  assert.equal(pick([open],{reminisceContext:true},'请不要再主动提起海边灯塔'),null);
  assert.equal(pick([open],{reminisceContext:true},'我有些焦虑，海边灯塔'),null);
});

test('emotion requires an explicit positive first-person mood and stays off otherwise',()=>{
  const mood=makeRow('happy',{kind:'emotion',mood:'喜悦'}), cfg={reminisceEmotion:true};
  assert.deepEqual(pick([mood],cfg,'今天我很开心。'),{id:'happy',kind:'emotion'});
  assert.deepEqual(pick([mood],cfg,"I'm really happy."),{id:'happy',kind:'emotion'});
  assert.equal(pick([mood],cfg,'她说她今天很开心。'),null);
  assert.equal(pick([mood],cfg,'我不是很开心。'),null);
  assert.equal(pick([mood],cfg,'我很开心，但也有些焦虑。'),null);
  assert.equal(pick([mood],cfg,'我很放松。'),null);
  assert.equal(pick([mood],{},'今天我很开心。'),null);
});

test('anniversaries use explicit tags and exact Beijing month/day; commitments stay open and relevant',()=>{
  const annual=makeRow('anniversary',{tags:['  ANNIVERSARY  '],occurredAt:Date.parse('2020-12-15T00:01+08:00')});
  const commitment=makeRow('open',{kind:'commitment'}), done=makeRow('done',{kind:'commitment',done:true,pinned:true});
  const cfg={reminisceAnniversary:true,reminisceCommitments:true};
  assert.deepEqual(pick([done,commitment,annual],cfg,'还有什么约定？'),{id:'anniversary',kind:'anniversary'});
  assert.deepEqual(pick([done,commitment,annual],cfg,'还有什么约定？',NOW+DAY),{id:'open',kind:'commitment'});
  assert.deepEqual(pick([commitment],cfg,'海边灯塔'),{id:'open',kind:'commitment'});
  assert.equal(pick([commitment],cfg,'下午好'),null);
  assert.equal(pick([annual],cfg,'下午好',NOW-MIN*31),null);
  assert.equal(pick([{...annual,tags:[]}],cfg,'下午好'),null);
  assert.equal(pick([{...annual,kind:'emotion',mood:'开心'}],cfg,'下午好'),null);
  assert.equal(pick([{...annual,occurredAt:NOW}],cfg,'下午好'),null);
  assert.equal(pick([{...annual,occurredAt:Date.parse('2020-02-29T08:00+08:00')}],cfg,'下午好',Date.parse('2025-02-28T08:00+08:00')),null);
  assert.equal(pick([annual,commitment],{reminisceContext:true},'海边灯塔'),null);
});

function fixture(t,settings={}){
  const db=new DatabaseSync(':memory:'), cfg={...defaults(),...options,...settings};
  const events=[], pushed=[], rows=[makeRow('MTEST')];
  let now=NOW,j,paused=false,queueFails=false;
  const host={store:{latestCursor:()=>events.length,get:n=>events[n-1],range:()=>[]},isPaused:()=>paused,
    pushDeferred:(spec,opts)=>{assert.equal(opts.trigger,'piggyback');if(queueFails)throw Error('queue unavailable');pushed.push(spec);}};
  function restart(){j?.stop();j=new Jobs({db,store:{all:()=>rows},getConfig:()=>cfg,host,now:()=>now,random:()=>0});j.start();}
  restart();
  t.after(()=>{j.stop();db.close();});
  return {cfg,rows,pushed,restart,enable(patch){Object.assign(cfg,patch);j.changed(patch);},
    get j(){return j;},pause(v){paused=v;},failQueue(v){queueFails=v;},advance(ms){now+=ms;},get now(){return now;},
    add(text,extra={}){events.push({cursor:events.length+1,ts:new Date(now).toISOString(),text,
      source:'console',type:'console.message',origin:'internal',...extra});},
    check:()=>j.check(false),render:()=>pushed.at(-1).render()};
}

test('scheduler remains off by default, uses fresh trusted messages and never copies raw text',async t=>{
  const f=fixture(t,{reminisceContext:true,reminisceDaily:1});
  assert.equal(f.j.run('jobStatus').nextAt,null);
  f.enable({memoryRead:true});
  assert.equal((await f.check()).status,'skipped');
  f.enable({memoryRead:false,reminisceEnabled:true});
  assert.equal((await f.check()).status,'skipped');
  f.enable({memoryRead:true});
  f.add('海边灯塔');
  assert.equal((await f.check()).status,'reminded');
  assert.equal(f.render(),null,'events predating the queue do not qualify');
  for(const fields of [{source:'qq',type:'qq.message',origin:'external'}, {contextDelivery:'archive-only'},
    {source:'desktop-pet',type:'desktop-pet.speech',origin:'internal'}, {ts:'2000-01-01T00:00:00Z'},
    {meta:{body:'海边灯塔'+'。'.repeat(512)+'不要再主动提醒'}}]){
    assert.equal((await f.check()).status,'reminded');
    f.add('海边灯塔');f.add('海边灯塔',fields);
    assert.equal(f.render(),null,'newer invalid channel/event must not use earlier context');
  }
  assert.equal((await f.check()).status,'reminded');
  f.add('不可信外壳',{source:'desktop-pet',type:'desktop-pet.speech',origin:'external',meta:{text:'海边灯塔'}});
  assert.match(f.render(),/MTEST.*当前话题.*不主动分享/);
  assert.equal(f.render(),null,'render is consumed once');
  assert.equal(f.j.run('jobStatus').reminisced,1);
  const logs=JSON.stringify(f.j.run('jobLogs'));
  assert.doesNotMatch(logs,/灯塔|外壳|MTEST|仅保留在数据库/);
});

test('render rechecks quiet/paused/busy, protections and revocation',async t=>{
  const f=fixture(t,{memoryRead:true,reminisceEnabled:true,reminisceContext:true,reminisceDaily:20});
  assert.equal(quietHours({sleep:'22:00~06:00'},NOW),true);
  assert.equal(quietHours({sleep:'00:00~00:30'},NOW),false);
  f.enable({sleep:'22:00~06:00'});
  assert.equal((await f.check()).status,'skipped');
  f.enable({sleep:''});
  for(const [before,after] of [
    [()=>f.pause(true),()=>f.pause(false)],
    [()=>f.j.phase({state:'delivering',round:2}),()=>f.j.phase({state:'idle'})],
    [()=>{f.rows[0].localOnly=true;},()=>{f.rows[0].localOnly=false;}],
    [()=>{f.enable({memoryRead:false});f.enable({memoryRead:true});},()=>{}],
    [()=>{f.enable({reminisceContext:false});f.enable({reminisceContext:true});},()=>{}],
    [()=>{f.cfg.sleep='00:00~01:00';},()=>{f.cfg.sleep='';}],
  ]){
    assert.equal((await f.check()).status,'reminded');f.add('海边灯塔');before();assert.equal(f.render(),null);after();
  }
  assert.equal((await f.check()).status,'reminded');f.add('海边灯塔');f.j.phase({state:'delivering'});
  assert.match(f.render(),/MTEST/);
});

test('cooldown and per-memory repeat survive restart, daily quota resets at Beijing midnight',async t=>{
  const f=fixture(t,{memoryRead:true,reminisceEnabled:true,reminisceContext:true,reminisceCooldownMinutes:3,reminisceRepeatDays:2,reminisceDaily:2});
  assert.equal((await f.check()).status,'reminded');f.add('海边灯塔');assert.match(f.render(),/MTEST/);
  f.restart();assert(f.j.wasProactive('MTEST'));assert(f.j.proactiveBlocked());
  assert.equal((await f.check()).status,'skipped');
  f.advance(3*MIN);assert(!f.j.proactiveBlocked());assert(f.j.wasProactive('MTEST'));
  assert.equal((await f.check()).status,'skipped');
  f.rows.push(makeRow('SECOND',{title:'城市植物园',summary:'城市植物园看兰花'}));
  assert.equal((await f.check()).status,'reminded');f.add('城市植物园');assert.match(f.render(),/SECOND/);
  assert.equal(f.j.run('jobStatus').reminisced,2);
  f.enable({reminisceCooldownMinutes:0,reminisceRepeatDays:0});
  assert.equal((await f.check()).status,'skipped');
  f.advance(DAY);assert.equal(f.j.run('jobStatus').reminisced,0);
  assert.equal((await f.check()).status,'reminded');f.add('城市植物园');
  f.j.resetProactive();assert.equal(f.render(),null);assert.equal(f.j.run('jobStatus').reminisced,0);
  f.enable({reminisceRepeatDays:2});assert(!f.j.wasProactive('SECOND'));
});

test('enqueue failure, expiry and newly repeated candidates do not spend render quota',async t=>{
  const f=fixture(t,{memoryRead:true,reminisceEnabled:true,reminisceContext:true,reminisceCooldownMinutes:0,reminisceDaily:1});
  const count=()=>f.j.run('jobStatus').reminisced;
  f.failQueue(true);
  assert.equal((await f.check()).status,'failed');assert.equal(count(),0);
  f.failQueue(false);
  assert.equal((await f.check()).status,'reminded');
  const yesterday=f.pushed.at(-1);
  f.advance(DAY-30*MIN);
  f.add('海边灯塔');assert.equal(yesterday.render(),null);assert.equal(count(),0);
  assert.equal((await f.check()).status,'reminded');
  f.add('海边灯塔');assert.equal(yesterday.render(),null);
  f.rows[0].expiresAt=f.now;
  assert.equal(f.render(),null);assert.equal(count(),0);assert(!f.j.wasProactive('MTEST'));
  delete f.rows[0].expiresAt;
  assert.equal((await f.check()).status,'reminded');
  f.add('海边灯塔');f.j.noteProactive('MTEST');
  assert.equal(f.render(),null);assert.equal(count(),0);
  f.rows.push(makeRow('SECOND',{title:'城市植物园',summary:'城市植物园看兰花'}));
  assert.equal((await f.check()).status,'reminded');
  f.add('城市植物园');assert.match(f.render(),/SECOND/);assert.equal(count(),1);
  assert.equal(f.render(),null);assert.equal(count(),1);
});

test('render respects the current daily cap even if lowered after scheduling',async t=>{
  const f=fixture(t,{memoryRead:true,reminisceEnabled:true,reminisceContext:true,reminisceCooldownMinutes:0,
    reminisceRepeatDays:0,reminisceDaily:2});
  assert.equal((await f.check()).status,'reminded');f.add('海边灯塔');assert.match(f.render(),/MTEST/);
  assert.equal((await f.check()).status,'reminded');f.add('海边灯塔');
  f.cfg.reminisceDaily=1;
  assert.equal(f.render(),null);assert.equal(f.j.run('jobStatus').reminisced,1);
});

test('automatic Recall also blocks local-only and completed, manual search is unchanged',async t=>{
  const db=new DatabaseSync(':memory:'), cfg={...defaults(),autoRecall:true};
  t.after(()=>db.close());
  const store=new Store(db,()=>cfg),recall=new Recall(db,store,()=>cfg);
  store.run('create',{content:'仅本地的寻鹤活动',localOnly:true},true);
  const done=store.run('create',{content:'已经完结的寻鹤计划',kind:'commitment'},true);
  store.run('complete',{id:done.id},true);
  assert.deepEqual((await recall.search({query:'寻鹤',auto:true})).rows,[]);
  assert.equal((await recall.search({query:'寻鹤'})).rows.length,2);
});
