// In-memory synthetic fixtures. Every request is intercepted, including probes.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { defaults } from '../src/config.js';
import { Recall } from '../src/recall.js';
import { Store } from '../src/store.js';

const originalFetch=globalThis.fetch, requests=[];
const query='蓝莓拼盘', secret='FAKE-RERANK-KEY', url='https://test.invalid/rank/v2/';
let respond;
const rankings=(body,score=i=>i+1)=>Response.json({results:body.documents.map((_,index)=>({index,relevance_score:score(index)}))
  .sort((a,b)=>b.relevance_score-a.relevance_score).slice(0,body.top_n).reverse()});
globalThis.fetch=(address,{body,headers,method,redirect,signal})=>{
  const req={address,body:JSON.parse(body),headers,method,redirect,signal};
  requests.push(req);
  if(respond)return respond(req);
  return req.body.input ? Response.json({data:req.body.input.map((_,index)=>({index,embedding:[1,0]}))}) : rankings(req.body);
};

async function fixture(run){
  const db=new DatabaseSync(':memory:'), cfg={
    ...defaults(), memoryRead:false, rerankUrl:url, rerankModel:'mock-rerank', rerankCandidates:2, rerankLimit:1,
  };
  const store=new Store(db,()=>cfg), recall=new Recall(db,store,()=>cfg,()=>'FAKE-EMBED-KEY'), key={value:secret};
  recall.getRerankKey=()=>key.value;
  const now=Date.now();
  const add=(label,extra={})=>store.run('create',{title:`${query} ${label}`,summary:`摘要 ${label}`,content:`仅本地正文 ${label}`,tags:[`仅本地标签 ${label}`],...extra},true);
  const a=add('公开甲',{pinned:true,tier:'important',occurredAt:now-1000});
  const b=add('公开乙',{occurredAt:now-2000});
  const tail=add('公开丙',{occurredAt:now-3000});
  const search=(options={})=>recall.search({query,channel:'panel',limit:20,...options});
  try{await run({cfg,store,recall,key,add,a,b,tail,search})}
  finally{respond=undefined;requests.length=0;db.close()}
}
const ids=result=>result.rows.map(m=>m.id);
const summary=result=>({ids:ids(result),text:result.text,total:result.total,truncated:result.truncated});
const last=()=>requests.at(-1);

try{
  await fixture(async ({cfg,recall,store,add,a,b,tail,search})=>{
    const source=add('敏感保留',{sensitive:true,pinned:true,tier:'precious'});
    add('本地保留',{localOnly:true});add('抑制保留',{suppressed:true});
    add('待定保留',{status:'candidate'});
    const archived=add('归档保留');store.run('archive',{id:archived.id},true);
    add('过期保留',{expiresAt:Date.now()-1});
    store.run('ownerSave',{patch:{notes:'绝不外发的主人档案'}},true);
    const base=await search({includeArchived:true});
    assert(!Object.hasOwn(base,'rerank'));assert.equal(requests.length,0);
    cfg.rerankEnabled=true;
    assert.equal((await search({local:true})).rerank.reason,'local');
    assert.equal((await search({query:'  '})).rerank.reason,'empty-query');
    assert.equal((await search({auto:true})).rerank.reason,'automatic');
    cfg.autoRecall=true;
    assert.equal((await search({auto:true})).rerank.reason,'automatic');
    assert.equal((await search({channel:'tool'})).rerank.reason,'permission');
    cfg.memoryRead=true;
    assert.equal((await search({channel:'tool',rerankAutomatic:true})).rerank.reason,'automatic');
    assert.equal((await search({exclude:[a.id,tail.id]})).rerank.reason,'insufficient-candidates');
    assert.equal(requests.length,0);

    const result=await search({includeArchived:true});
    assert.equal(result.mode,'local');
    assert.equal(result.rerank.status,'applied');assert.equal(result.rerank.reason,'ok');
    assert.equal(result.rerank.candidates,2);assert.equal(result.rows.length,base.rows.length);
    const before=ids(base), expected=[...before];
    const i=before.indexOf(a.id),j=before.indexOf(b.id);
    [expected[i],expected[j]]=[expected[j],expected[i]];
    assert.deepEqual(ids(result),expected);
    assert.equal(ids(result).indexOf(source.id),before.indexOf(source.id));
    assert.deepEqual(result.rerank.changes,[{id:b.id,before:j+1,after:i+1},{id:a.id,before:i+1,after:j+1}]);
    assert.deepEqual(last().body,{model:'mock-rerank',query,documents:[`${query} 公开甲\n摘要 公开甲`,`${query} 公开乙\n摘要 公开乙`],top_n:1});
    assert.equal(last().address,url);assert.equal(last().headers.Authorization,`Bearer ${secret}`);
    assert.equal(last().method,'POST');assert.equal(last().redirect,'error');
    const log=(await recall.run('recallLogs'))[0];
    assert.deepEqual(log.rerank,result.rerank);
    assert.doesNotMatch(JSON.stringify(log),/蓝莓拼盘|摘要|仅本地|保留|FAKE|test\.invalid/);

    // When the service considers both equally relevant, local rule weights win.
    cfg.rerankLimit=2;respond=({body})=>rankings(body,()=>.5);
    const tied=await search({includeArchived:true});
    assert.deepEqual(ids(tied),before);assert.deepEqual(tied.rerank.changes,[]);
  });

  await fixture(async ({cfg,recall,key,search})=>{
    const base=summary(await search());cfg.rerankEnabled=true;
    const fallbacks=[
      ['request',()=>{throw Error(`${secret} ${query}`)}],
      ['request',()=>Response.json({error:secret},{status:401})],
      ['response',()=>new Response('not json')],
      ['response',()=>Response.json({results:[]})],
      ['response',()=>Response.json({results:[{index:2,relevance_score:.9}]})],
      ['response',()=>Response.json({results:[{index:1,relevance_score:'0.9'}]})],
      ['response',()=>new Response('x'.repeat(270_000))],
    ];
    for(const [reason,server] of fallbacks){
      respond=server;
      const got=await search();assert.deepEqual(summary(got),base);
      assert.equal(got.rerank.status,'fallback');assert.equal(got.rerank.reason,reason);
      assert.deepEqual(got.rerank.changes,[]);
    }
    cfg.rerankLimit=2;
    respond=()=>Response.json({results:[{index:0,relevance_score:.7},{index:0,relevance_score:.3}]});
    assert.equal((await search()).rerank.reason,'response');
    assert.doesNotMatch(JSON.stringify(await recall.run('recallLogs')),/FAKE|蓝莓拼盘|test\.invalid/);

    respond=undefined;const n=requests.length;
    key.value='';assert.equal((await search()).rerank.reason,'configuration');
    key.value='FAKE-KEY\n';assert.equal((await search()).rerank.reason,'configuration');
    key.value=secret;
    for(const bad of ['http://test.invalid/rank','https://u:p@test.invalid/rank','https://test.invalid/rank?q=1','https://test.invalid/rank#fragment']){
      cfg.rerankUrl=bad;assert.equal((await search()).rerank.reason,'configuration');
    }
    assert.equal(requests.length,n);
    key.value='';cfg.rerankUrl='http://127.0.0.1:8123/rerank';cfg.rerankEnabled=false;
    const probe=await recall.run('probeRerank',{query,documents:[secret]});
    assert.deepEqual(Object.keys(probe),['ok','elapsedMs']);assert.equal(probe.ok,true);
    assert.deepEqual(last().body,{model:'mock-rerank',query:'织忆精排连接测试',documents:['测试记录甲','测试记录乙'],top_n:1});
    assert.equal(last().headers.Authorization,undefined);
    respond=()=>Response.json({error:secret},{status:400});
    assert.equal((await recall.run('probeRerank')).ok,false);
  });

  await fixture(async ({cfg,recall,store,key,b,search})=>{
    const base=summary(await search());cfg.rerankEnabled=true;cfg.memoryRead=true;
    respond=()=>new Promise(()=>{}); // Temp transport ignores the AbortSignal.
    const revoked=search({channel:'tool'}), pending=last();
    cfg.memoryRead=false;recall.configChanged();assert(pending.signal.aborted);
    const result=await revoked;assert.deepEqual(summary(result),base);assert.equal(result.rerank.reason,'permission');
    cfg.memoryRead=true;
    const rotated=search(), rotation=last();key.value='ROTATED-RERANK-KEY';
    recall.configChanged();assert(rotation.signal.aborted);assert.equal((await rotated).rerank.reason,'configuration');

    const aborted=new AbortController(), searchAbort=search({signal:aborted.signal});
    aborted.abort();await assert.rejects(searchAbort,{name:'AbortError'});
    cfg.rerankTimeoutMs=100;
    const keepAlive=setTimeout(()=>{},1000);
    try{
      const timed=await search();assert.deepEqual(summary(timed),base);assert.equal(timed.rerank.reason,'timeout');assert(last().signal.aborted);
    }finally{clearTimeout(keepAlive)}

    respond=({body})=>{
      store.run('update',{id:b.id,summary:'新摘要不得复用旧分数',localOnly:true},true);
      return rankings(body);
    };
    const stale=await search();
    assert.equal(stale.rerank.reason,'data-changed');assert.deepEqual(stale.rerank.changes,[]);
    assert.deepEqual(ids(stale),base.ids);assert.equal(stale.rows.find(m=>m.id===b.id).summary,'新摘要不得复用旧分数');
    respond=({body})=>{store.run('purge',{id:b.id},true);return rankings(body)};
    const deleted=await search();assert(!ids(deleted).includes(b.id)); // Non-remote rows are refreshed too.
  });

  await fixture(async ({cfg,recall,search})=>{
    cfg.rerankEnabled=true;cfg.concurrency=1;cfg.model='mock-embedding';cfg.baseUrl='https://test.invalid/v1';
    let finish;
    respond=req=>new Promise(resolve=>{finish=()=>resolve(rankings(req.body))});
    const active=search();assert.equal(requests.length,1);
    assert.equal((await search()).rerank.reason,'concurrency');
    await assert.rejects(recall.run('probe'),/繁忙/);assert.equal(requests.length,1);
    finish();assert.equal((await active).rerank.status,'applied');
    respond=undefined;
    assert.equal((await recall.run('probe')).dimensions,2);
    cfg.dailyRequests=2;
    assert.equal((await search()).rerank.reason,'quota');assert.equal(requests.length,2);
    assert.equal((await recall.run('vectorStatus')).today,2);

    cfg.dailyRequests=20;cfg.embeddingEnabled=true;
    const confirmation = await recall.run('vectorStatus', { rebuild: true });
    assert.equal((await recall.run('reindex', { confirmation })).ok,true);
    const hybrid=await search();assert.equal(hybrid.mode,'hybrid');assert.equal(hybrid.rerank.status,'applied');
    assert.deepEqual(requests.at(-2).body.input,[query]);assert.equal(last().address,url);
  });
  console.log('PASS optional lexical/hybrid rerank, privacy, safe logs, validation, fallback, stale data, abort, and shared limits');
}finally{globalThis.fetch=originalFetch}
