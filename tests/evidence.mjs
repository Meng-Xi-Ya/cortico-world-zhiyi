import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {pathToFileURL} from 'node:url';
import def from '../src/index.js';
const core=(process.env.COOPANION_APP||(()=>{throw Error('Set COOPANION_APP to the Coopanion resources/app directory')})())+'/build/cortico/src/core/';
const {JsonlEventStore}=await import(pathToFileURL(core+'event-store.ts'));
const {nowIso}=await import(pathToFileURL(core+'util.ts'));
const dataDir=mkdtempSync(join(tmpdir(),'proof-synthetic-')),store=new JsonlEventStore({dataDir,run:'fixture',timezone:'Asia/Shanghai'});
const cfg={...def.defaults(),ownerSuggest:true,memoryWrite:true,memoryRead:true};const w=def.create({cfg,dataDir,secret:()=>'',persist:p=>Object.assign(cfg,p)});
const prefix=def.id==='shiyi-public'?'public_memory_':'memory_';
async function call(name,a){const r=await w.tools().find(t=>t.name===prefix+name).handler(a,{});if(r.failed)throw Error(r.text);return JSON.parse(r)}
function push(text,type='desktop-pet.message',patch={}){const consoleMsg=type==='console.message';return store.append({ts:nowIso('Asia/Shanghai'),source:consoleMsg?'console':'desktop-pet',type,origin:consoleMsg?'internal':'external',contextDelivery:'deliver',text:'wrapper',meta:consoleMsg?{body:text}:{text},...patch})}
const suggest=(evidence,more={})=>call('owner',{action:'suggest',patch:{preferences:evidence},evidence,...more});
await w.start({store,log:console});try{
 const initial=await w.invoke('ownerRead',{});
 for(const [i,type] of ['console.message','desktop-pet.message','desktop-pet.speech'].entries()){
  const text='喜欢模拟绘画和音乐'+i;const ev=push(text,type);assert((await suggest(text)).id);
  const m=await call('write',{action:'create',content:text,subject:i===1?'shared':'owner',evidence:text});const row=await w.invoke('read',m);assert(row.source.includes(ev.source+':'+ev.cursor));assert.equal(row.evidence,text);
 }
 assert.deepEqual(await w.invoke('ownerRead',{}),initial);assert.equal((await w.invoke('ownerSuggestions',{})).length,3);
 const text='春日出游约定';const ev=push(text);await assert.rejects(suggest(text,{cursor:999}));await assert.rejects(suggest('春日踏青约定'));push(text,'console.message');await assert.rejects(suggest(text),/不唯一/);assert((await suggest(text,{cursor:ev.cursor})).id);
 for(const [i,patch] of [{origin:'internal'},{source:'fake'},{contextDelivery:'archive-only'},{ts:new Date(Date.now()-601000).toISOString()},{ts:new Date(Date.now()+60000).toISOString()}].entries()){const s='不可信样本'+i;push(s,undefined,patch);await assert.rejects(suggest(s))}
 const old='五十条边界证据';push(old);for(let i=0;i<49;i++)push('无关'+i,'assistant.reply');assert((await suggest(old)).id);push('无关50','tool.result');await assert.rejects(suggest(old));
 const explicit='请记住冬至看雪';push(explicit);const saved=await call('write',{action:'create',requested:true,content:'冬至看雪',evidence:explicit});assert.equal((await w.invoke('read',saved)).tier,'important');
 const real=store.get.bind(store);store.get=()=>undefined;await assert.rejects(suggest(explicit));store.get=real;
 await w.invoke('saveSettings',{ownerSuggest:false});await assert.rejects(suggest(explicit),/未授权/);
 console.log('PASS',def.id,'three channels, pending review, owner/shared, request, unique match, strict cursor, age, 50-event cap, recheck and revocation');
}finally{await w.stop()}
