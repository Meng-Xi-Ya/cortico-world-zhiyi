// Synthetic in-memory fixtures only; even accidental network calls hit this spy.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {defaults} from '../src/config.js';
import {Store} from '../src/store.js';
import {Recall} from '../src/recall.js';
import { vectorScores } from '../src/vectors.js';

const db = new DatabaseSync(':memory:');
const c={...defaults(),memoryRead:false}, store=new Store(db,()=>c), recall=new Recall(db,store,()=>c,()=>key);
const original=globalThis.fetch, requests=[];
let key='FAKE-SHIYI', behavior='normal';
const vector=text=>text.includes('饮料')||text.includes('茉莉')?[1,0,0]:[0,1,0];
globalThis.fetch=async (url,options)=>{
  const {input,model}=JSON.parse(options.body);
  requests.push({url,input,model,redirect:options.redirect,auth:options.headers.Authorization});
  if(behavior==='fail')throw Error('must not echo '+key);
  if(behavior==='401')return Response.json({message:key},{status:401});
  if(behavior==='bad')return Response.json({data:[{embedding:[0,0,0]}]});
  if (behavior === 'dimension') return Response.json({ data: [{ embedding: [1, 0] }] });
  if(behavior==='timeout')return new Promise((ok,no)=>{
    const timer=setTimeout(()=>no(Error('timeout not handled')),500);
    options.signal.addEventListener('abort',()=>{clearTimeout(timer);no(options.signal.reason)},{once:true});
  });
  if(typeof behavior==='function')await behavior(input,options);
  if(url.endsWith('/api/embed'))return Response.json({embeddings:input.map(vector)});
  return Response.json({data:input.map((text,index)=>({index,embedding:vector(text)})).reverse()});
};
const add=(content,extra={})=>store.run('create',{content,...extra},true);
const query=(query,extra={})=>recall.search({query,...extra});
const ids=r=>r.rows.map(m=>m.id);
const logs=()=>recall.run('recallLogs',{limit:100});
const status=()=>recall.run('vectorStatus');
const rebuildStatus=()=>recall.run('vectorStatus',{rebuild:true});
const rebuild=async()=>recall.run('reindex',{confirmation:await rebuildStatus()});
try{
  const tea=add('喜欢喝茉莉花茶',{subject:'owner',tags:['茶会'],kind:'preference'});
  const old=add('郊游时带了一只望远镜',{subject:'shared',occurredAt:Date.now()-86400000});
  const unrelated=add('珠穆朗玛峰',{pinned:true,tier:'precious'});
  add('候选茉莉',{status:'candidate'});add('明令不召回的茉莉',{suppressed:true});
  assert.equal((await query('花茶',{auto:true})).text,'');c.autoRecall=true;
  assert.deepEqual(ids(await query('花茶')), [tea.id]);
  assert.deepEqual(ids(await query('茶会')),[tea.id]);
  assert.deepEqual(ids(await query('昨天')),[old.id]);
  assert.deepEqual(ids(await query('郊游',{from:Date.now()-5000})),[]);
  assert.deepEqual(ids(await query('',{subject:'owner'})),[tea.id]);
  assert.deepEqual(ids(await query('望远镜',{subject:'owner'})),[]);
  const normalized = add('ＡＰＩ 手册 #记号', { tags: ['ＲＥＡＤ'] });
  assert.deepEqual(ids(await query('api？！', { tag: 'read' })), [normalized.id]);
  assert.deepEqual(ids(await query('#', { tag: 'read' })), [normalized.id]);
  assert.deepEqual(ids(await query('关于', { tag: 'read' })), []);
  store.run('purge', { id: normalized.id }, true);
  await assert.rejects(query('',{subject:'invalid'}),/主体/);
  assert.deepEqual(ids(await query('完全不相关的雪山',{auto:true,subject:'owner'})),[]);
  assert.deepEqual(ids(await query('望远镜',{auto:true,subject:'shared'})),[old.id]);
  assert.deepEqual(ids(await query('望远镜',{auto:true})),[]);
  assert.equal(store.raw(old.id).confirmCount,0);assert.equal(store.raw(old.id).recallCount,1);
  assert.deepEqual(ids(await query('茉莉',{auto:true})),[tea.id]);
  assert.deepEqual(ids(await query('茉莉',{auto:true,includeArchived:true})),[]);
  store.run('link',{from:tea.id,to:old.id,type:'related'});
  const linked=await query('茉莉花茶');assert.deepEqual(ids(linked),[tea.id,old.id]);
  assert((await logs())[0].hits[1].reasons.includes('直接关联'));
  assert.deepEqual(ids(await query('茉莉花茶',{subject:'owner'})),[tea.id]);
  assert.deepEqual(ids(await query('茉莉花茶',{subject:'shared'})),[]);
  assert.deepEqual(ids(await query('茉莉花茶',{exclude:[tea.id]})),[]);
  store.run('archive',{id:old.id});assert.deepEqual(ids(await query('望远镜')),[]);
  assert(ids(await query('望远镜',{includeArchived:true})).includes(old.id));
  const rows=[];for(let i=0;i<12;i++)rows.push(add('图书馆手册'+i,{summary:'书单🙂'.repeat(10)}));
  const result=await query('图书馆',{auto:true,limit:20});assert.equal(result.rows.length,8);
  const budget=await query('图书馆',{limit:20});assert.equal(budget.rows.length,12);
  c.recallChars=110;const tiny=await query('图书馆');assert(tiny.text.length<=110&&tiny.truncated);
  for(const s of tiny.text.split('\n'))assert.equal(JSON.parse(s)[1].isWellFormed(),true);
  c.recallChars=2400;c.autoRecall=false;
  assert.equal((await query('花茶',{auto:true})).text,'');assert.deepEqual(ids(await query('花茶')),[tea.id]);c.autoRecall=true;
  assert.equal(requests.length,0);assert(!JSON.stringify(await logs()).includes('茉莉'));
  db.prepare('INSERT INTO recall_logs VALUES(?,?)').run(0,'{}');assert(!(await logs()).some(l=>!l.time));
  await recall.run('clearLogs');assert.equal((await logs()).length,0);
  console.log('PASS lexical, subject, time, FTS, graph, exclusions, repeat, budget and private logs');

  const sensitive=add('机密标识1',{sensitive:true});add('机密标识2',{localOnly:true});add('机密标识3',{suppressed:true});
  assert(!ids(await query('机密标识1',{auto:true})).includes(sensitive.id));
  store.run('ownerSave',{patch:{notes:'独立档案不外传'}},true);
  store.run('ownerSuggest',{patch:{notes:'档案建议不外传'}});
  c.baseUrl='https://service.invalid/v1';c.model='fake-model';
  const transferStatus = () => recall.run('vectorStatus', { afterTransfer: true });
  assert.equal(await transferStatus(), null);
  assert(!(await recall.run('reindex')).ok);assert.equal(requests.length,0);
  assert.equal((await recall.run('probe')).dimensions,3);
  assert.equal(requests[0].url,'https://service.invalid/v1/embeddings');assert.equal(requests[0].redirect,'error');
  assert.equal(requests[0].auth,'Bearer '+key);assert.deepEqual(requests[0].input,['织忆连接测试']);
  c.embeddingEnabled=true;c.batchSize=3;c.autoIndex=false;
  const snapshot = await transferStatus();
  const modelSnapshot = await rebuildStatus();
  assert(snapshot.pending > 8 && snapshot.pending === snapshot.eligible);
  assert(!JSON.stringify(snapshot).includes(c.baseUrl));
  assert(!JSON.stringify(modelSnapshot).includes(tea.title));
  assert(!JSON.stringify(modelSnapshot).includes(tea.id));
  await assert.rejects(recall.run('reindex'), /核对并确认/);
  await assert.rejects(recall.run('reindex', { confirmation: snapshot }), /已变化/);
  const modelStale = () => assert.rejects(recall.run('reindex', { confirmation: modelSnapshot }), /已变化/);
  const stale = () => assert.rejects(recall.run('reindex', { afterTransfer: snapshot }), /已变化/);
  c.autoIndex = true;
  assert.equal(await transferStatus(), null);
  await stale();
  c.autoIndex = false;
  c.embeddingEnabled = false;
  await stale();
  c.embeddingEnabled = true;
  c.model = 'changed';
  await stale();
  c.model = 'fake-model';
  const extra = add('临时索引范围变化');
  await stale();
  store.run('purge', { id: extra.id }, true);
  store.run('archive', { id: tea.id }, true);
  const replacement = add('不同编号、同样向量输入', { title: tea.title, summary: tea.summary });
  assert.equal((await transferStatus()).eligible, snapshot.eligible);
  assert.equal((await transferStatus()).pending, snapshot.pending);
  await stale();
  await modelStale();
  store.run('purge', { id: replacement.id }, true);
  store.run('restore', { id: tea.id }, true);
  store.run('update', { id: tea.id, summary: '同一编号，新的标题摘要输入' }, true);
  assert.equal((await transferStatus()).eligible, snapshot.eligible);
  assert.equal((await transferStatus()).pending, snapshot.pending);
  await stale();
  await modelStale();
  store.run('update', { id: tea.id, summary: tea.summary }, true);
  const previousKey = key;
  key = 'FAKE-key-changed';
  await stale();
  await modelStale();
  key = previousKey;
  assert.equal(requests.length, 1, 'only the explicit probe has run');
  const idx=await rebuild();assert(idx.ok);assert(idx.indexed>8);assert.equal(idx.pending,0);
  assert.equal(await transferStatus(), null);
  assert(!/机密标识|档案不外传|建议不外传/.test(JSON.stringify(requests)));
  const count=requests.length;assert.equal((await query('机密标识1',{local:true})).rows[0].content,'机密标识1');assert.equal(requests.length,count);
  const semantic=await query('饮料');assert.equal(semantic.mode,'hybrid');assert.deepEqual(ids(semantic),[tea.id]);
  assert(!ids(semantic).includes(unrelated.id));assert.equal((await status()).today,requests.length);
  assert.deepEqual(ids(await query('饮料',{subject:'owner'})),[tea.id]);
  assert.deepEqual(ids(await query('饮料',{subject:'self'})),[]);

  c.autoIndex = true;
  const all = store.all;
  let fullReads = 0;
  store.all = function () {
    fullReads++;
    return all.call(this);
  };
  try {
    const before = requests.length;
    const idle = await recall.run('autoIndex');
    assert.equal(fullReads, 1, 'an empty index queue uses its first scan for the status response');
    assert.deepEqual([idle.ok, idle.processed, idle.indexed, idle.pending], [true, 0, idx.indexed, 0]);
    assert.equal(requests.length, before);
    fullReads = 0;
    assert.deepEqual(await query('饮料'), semantic);
    assert.equal(fullReads, 2, 'complete auto-indexed search scans once for maintenance and once for fresh ranking');
    assert.deepEqual(requests.slice(before).map((r) => r.input), [['饮料']]);
  } finally {
    delete store.all;
  }

  // Time alone can invalidate a row during query embedding, without a data or index write.
  const clock = Date.now;
  const start = clock();
  Date.now = () => start;
  try {
    const expiring = add('茉莉限时示例', { expiresAt: start + 1000 });
    const before = requests.length;
    assert(ids(await query('饮料')).includes(expiring.id));
    assert.deepEqual(requests.slice(before).map((r) => r.input), [[`${expiring.title}\n${expiring.summary}`], ['饮料']]);
    behavior = () => { Date.now = () => start + 1000; };
    const expired = await query('饮料');
    assert.equal(expired.mode, 'hybrid');
    assert(!ids(expired).includes(expiring.id));
    assert.equal((await status()).indexed, idx.indexed);
    store.run('purge', { id: expiring.id }, true);
  } finally {
    Date.now = clock;
    behavior = 'normal';
  }

  const model = c.model;
  behavior = () => { c.model = 'changed-during-query'; recall.configChanged(); };
  const changedProvider = await query('饮料');
  assert.equal(changedProvider.mode, 'fallback');
  assert.match(changedProvider.notice, /配置/);
  assert.deepEqual(ids(changedProvider), []);
  c.model = model;
  recall.configChanged();
  behavior = 'dimension';
  const changedDimensions = await query('饮料');
  assert.equal(changedDimensions.mode, 'fallback');
  assert.match(changedDimensions.notice, /维度/);
  assert.deepEqual(ids(changedDimensions), []);
  behavior = 'normal';

  // A synchronous rollback must restore the vector evicted by the update trigger.
  db.exec('BEGIN');
  db.prepare("UPDATE memories SET data=json_set(data,'$.summary','替换摘要') WHERE id=?").run(tea.id);
  assert.equal(db.prepare('SELECT 1 FROM recall_vectors WHERE id=?').get(tea.id), undefined);
  db.exec('ROLLBACK');
  assert.deepEqual(ids(await query('饮料')), [tea.id]);

  // A query already sent to the embedding service cannot reuse the just-cleared index.
  behavior = () => recall.run('clearVectors');
  const clearedDuringQuery = await query('饮料');
  assert.equal(clearedDuringQuery.mode, 'fallback');
  assert.match(clearedDuringQuery.notice, /已清除/);
  assert.deepEqual(ids(clearedDuringQuery), []);
  behavior = 'normal';
  assert((await rebuild()).ok);

  // Relevance does not validate the identity of the indexed title and summary.
  behavior = () => {
    db.prepare('UPDATE recall_vectors SET hash=? WHERE id=?').run('obsolete', tea.id);
  };
  const staleDuringQuery = await query('饮料');
  assert.equal(staleDuringQuery.mode, 'hybrid');
  assert.deepEqual(ids(staleDuringQuery), []);
  behavior = 'normal';
  assert((await rebuild()).ok);

  const toolPending = add('工具触发的自动索引记录');
  c.autoIndex = true;
  const beforeRevocation = requests.length;
  assert.equal((await query('工具未获授权词', { channel: 'tool' })).mode, 'local');
  assert.equal(requests.length, beforeRevocation);
  c.memoryRead = true;
  let toolSignal, panelSignal, releasePanel;
  behavior = (items, { signal }) => {
    if (items[0] === '饮料') {
      panelSignal = signal;
      return new Promise((resolve) => { releasePanel = resolve; });
    }
    toolSignal = signal;
    // Deliberately ignore AbortSignal at transport level.
    return new Promise(() => {});
  };
  const tool = query('工具已撤权的查询词', { channel: 'tool' });
  const panel = query('饮料', { channel: 'panel' });
  assert(toolSignal && panelSignal);
  c.memoryRead = false;
  recall.configChanged();
  assert(toolSignal.aborted);
  assert(!panelSignal.aborted);
  c.memoryRead = true;
  recall.configChanged();
  releasePanel();
  assert((await tool).degraded);
  assert.equal((await panel).mode, 'hybrid');
  assert.equal(requests.length, beforeRevocation + 2);
  assert(!JSON.stringify(requests).includes('工具已撤权的查询词'));
  assert.equal((await status()).pending, 1);
  store.run('purge', { id: toolPending.id }, true);
  let querySignal;
  behavior = (_items, { signal }) => {
    querySignal = signal;
    return new Promise(() => {});
  };
  const duringQuery = query('工具查询进行中', { channel: 'tool' });
  assert(querySignal);
  c.memoryRead = false;
  recall.configChanged();
  assert(querySignal.aborted);
  assert((await duringQuery).degraded);
  c.autoIndex = false;
  let configAbort=false;
  behavior=(_input,{signal})=>{key='ROTATED-FAKE';recall.configChanged();configAbort=signal.aborted};
  const rotated=await query('饮料');assert(configAbort&&rotated.degraded);assert.deepEqual(ids(rotated),[]);
  behavior=(_input,{signal})=>{c.autoRecall=false;recall.configChanged();configAbort=signal.aborted};
  const disabled=await query('饮料',{auto:true});assert(configAbort);assert.equal(disabled.text,'');
  c.autoRecall=true;behavior='normal';
  store.run('update',{id:tea.id,localOnly:true},true);assert.equal((await status()).indexed,idx.indexed-1);
  assert.equal((await query('饮料')).rows.length,0);
  store.run('purge',{id:unrelated.id},true);assert.equal((await status()).indexed,idx.indexed-2);
  store.run('update',{id:rows[0].id,content:'新手册'},true);assert.equal((await status()).pending,1);
  const partial = await transferStatus();
  assert.equal(partial.pending, 1);
  assert(partial.eligible > partial.pending);
  const beforeRebuild = requests.length;
  const resultAfterTransfer = await recall.run('reindex', { afterTransfer: partial });
  assert(resultAfterTransfer.ok && resultAfterTransfer.pending === 0);
  const sent = requests.slice(beforeRebuild).flatMap(r => r.input);
  assert.equal(sent.length, partial.eligible);
  assert(!/机密标识|档案不外传|建议不外传|喜欢喝茉莉花茶|明令不召回/.test(sent.join(' ')));
  const beforeMidChange = requests.length;
  const later = [...rows].sort((a, b) => a.id < b.id ? 1 : -1)[0];
  c.batchSize = 1;
  c.concurrency = 1;
  behavior = () => {
    store.run('update', { id: later.id, summary: '批次之间变更的文本不得发送' }, true);
    behavior = 'normal';
  };
  const midChange = await rebuild();
  assert(!midChange.ok && midChange.processed > 0 && midChange.processed < partial.eligible);
  assert(!JSON.stringify(requests.slice(beforeMidChange)).includes('批次之间变更的文本不得发送'));
  assert((await rebuild()).ok);
  c.batchSize = 3;
  c.concurrency = 2;
  store.run('update', { id: rows[0].id, content: '新手册第二版' }, true);
  assert.equal((await status()).pending, 1);
  c.autoIndex=true;behavior=(_input,{signal})=>{c.autoIndex=false;recall.configChanged();configAbort=signal.aborted};
  const stopped=await recall.run('autoIndex');assert(configAbort);assert(!stopped.ok);assert.equal(stopped.processed,0);assert.equal(stopped.pending,1);
  behavior=(_input,{signal})=>{c.embeddingEnabled=false;recall.configChanged();configAbort=signal.aborted};
  const disabledIndex=await rebuild();assert(configAbort&&!disabledIndex.ok);assert.equal(disabledIndex.processed,0);
  c.embeddingEnabled=true;
  c.autoIndex=true;behavior=()=>store.run('update',{id:rows[0].id,sensitive:true},true);
  const race=await recall.run('autoIndex');assert.equal(race.processed,0);assert.equal(race.pending,0);
  behavior='fail';assert((await query('图书馆')).degraded);assert(!JSON.stringify(await logs()).includes(key));
  assert(!(await status()).lastError.includes(key));
  behavior='401';await assert.rejects(recall.run('probe'),/401/);behavior='bad';await assert.rejects(recall.run('probe'),/配置/);
  behavior='timeout';c.timeoutMs=100;await assert.rejects(recall.run('probe'),/超时/);
  const controller=new AbortController();const interrupted=query('图书馆',{signal:controller.signal});controller.abort();await assert.rejects(interrupted,/abort/i);
  behavior='normal';c.dailyRequests=(await status()).today;
  const n=requests.length;await assert.rejects(recall.run('probe'),/上限/);assert.equal(requests.length,n);
  c.dailyRequests=300;c.model='version2';assert.equal((await status()).indexed,0);
  key='';await assert.rejects(recall.run('probe'),/密钥/);c.baseUrl='http://bad.invalid/v1';await assert.rejects(recall.run('probe'),/地址/);
  c.provider='ollama';c.baseUrl='http://127.0.0.1:11434';await recall.run('probe');
  assert.equal(requests.at(-1).url,'http://127.0.0.1:11434/api/embed');assert.equal(requests.at(-1).auth,undefined);
  await recall.run('clearVectors');assert.equal((await status()).indexed,0);
  console.log('PASS offline network spy, semantic subject, quota, config cancellation, staleness, abort, timeout and fallback');
}finally{globalThis.fetch=original;db.close()}

// A view can start partway through a backing buffer, or be unaligned.
const bytesAt = (offset, numbers) => {
  const block = new Uint8Array(offset + numbers.length * 4 + 4);
  const bytes = block.subarray(offset, block.length - 4);
  bytes.set(new Uint8Array(Float32Array.from(numbers).buffer));
  return bytes;
};
const vectorRows = [
  { id: 'aligned', hash: 'a', vector: bytesAt(4, [0.5, 0.5]) },
  { id: 'unaligned', hash: 'b', vector: bytesAt(1, [0.5, 0.5]) },
  { id: 'belowThreshold', hash: 'c', vector: bytesAt(0, [0.25, 0.5]) },
  { id: 'nonfinite', hash: 'c', vector: bytesAt(0, [0.25, NaN]) },
  { id: 'wrongDimensions', hash: 'd', vector: bytesAt(0, [1]) },
];
const scores = new Map();
vectorScores({ prepare: () => ({ iterate: () => vectorRows }) }, 'synthetic-provider', Float32Array.of(1, 0.5), scores);
assert.deepEqual([...scores], [['aligned', { hash: 'a', cos: 0.75 }], ['unaligned', { hash: 'b', cos: 0.75 }]]);
