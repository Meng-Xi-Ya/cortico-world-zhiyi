import assert from 'node:assert/strict';
import {writeFileSync,mkdtempSync,mkdirSync,renameSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import def from '../src/index.js';
import {prepareDatabase,pendingKey} from '../src/migration.js';
import {KEY,RERANK_KEY} from '../src/config.js';
const root=mkdtempSync(join(tmpdir(),'zhiyi-upgrade-')), keys=new Map(),host={store:{latestCursor:()=>0,range:()=>[]},log:console};
const create=()=>{const cfg=def.defaults();return def.create({cfg,botDir:root,dataDir:root,secret:k=>keys.get(k),storeSecret:(k,v)=>keys.set(k,v),persist:p=>Object.assign(cfg,p)})};
assert.equal(def.id,'zhiyi');assert(def.describe.events.every(e=>e.type.startsWith('zhiyi.')));
const notice=()=>w.webUi().invoke('quality','upgradeNotice');
let w=create();await w.start(host);assert.equal(await notice(),null);assert.equal(w.settings().migrationWarning,'');await w.invoke('ownerSave',{patch:{displayName:'测试档案'}});await w.stop();
const folder=id=>join(root,id),file=id=>join(folder(id),'memory.sqlite');renameSync(folder('zhiyi'),folder('shiyi-public'));
writeFileSync(join(root,'config.json'),JSON.stringify({worlds:{'shiyi-public':{memoryRead:true,ownerRead:true,embeddingEnabled:true,baseUrl:'https://old.invalid',maxNewDay:12},zhiyi:{memoryRead:false}}}));
const old=new DatabaseSync(file('shiyi-public'));old.exec("PRAGMA journal_mode=WAL;INSERT OR REPLACE INTO meta VALUES('endpoint','old-key-binding'),('test-wal','committed')");
w=create();await w.start(host);try{
 assert.equal(w.cfg.ownerRead,true);assert.equal(w.cfg.maxNewDay,12);assert.equal(w.cfg.embeddingEnabled,false);assert.equal(w.cfg.baseUrl,'');
 assert.equal(w.backups().filter(n=>n.startsWith('legacy-')).length,1);
 assert.equal(w.getMeta('test-wal'),'committed');assert.equal(w.getMeta('endpoint'),undefined);
 assert.deepEqual(await notice(),{key:'upgrade:0.2.0',memories:0,edges:0,revisions:0,owner:1});
 assert.equal((await w.invoke('ownerRead',{})).displayName,'测试档案');assert.equal(w.cfg.memoryRead,false);
 await w.invoke('ownerSave',{patch:{displayName:'新档案'}});await w.invoke('restoreBackup',{name:w.backups().find(n=>n.startsWith('legacy-'))});assert.equal((await w.invoke('ownerRead',{})).displayName,'测试档案');
 const save=p=>w.invoke('saveSettings',p);for(const p of [{rerankEnabled:true},{rerankUrl:'http://example.com/rerank'},{rerankCandidates:101},{rerankModel:'a b'},{rerankLimit:0},{rerankTimeoutMs:0}])await assert.rejects(save(p));
 await save({baseUrl:'https://example.invalid',rerankUrl:'https://example.invalid/rerank/',rerankModel:'test'});
 await w.invoke('storeKey',{key:'test-embed'});await w.invoke('storeRerankKey',{key:'test-rank',url:w.cfg.rerankUrl});assert.equal(keys.get(KEY),'test-embed');assert.equal(keys.get(RERANK_KEY),'test-rank');
 assert.equal(w.settings().rerankKeySet,true);assert(!JSON.stringify(w.settings()).includes('test-rank'));
 await save({model:'embed',embeddingEnabled:true,rerankEnabled:true});
 let state=await save({rerankTimeoutMs:3000,timeoutMs:4000});assert(state.embeddingEnabled&&state.rerankEnabled);
 state=await save({rerankModel:'other'});assert(!state.rerankEnabled&&state.embeddingEnabled&&state.rerankKeySet);
 await save({rerankEnabled:true});state=await save({model:'new'});assert(!state.embeddingEnabled&&state.rerankEnabled&&state.keySet);
 await save({embeddingEnabled:true});state=await save({rerankUrl:'https://other.invalid/rerank'});assert(!state.rerankEnabled&&!state.rerankKeySet&&state.keySet&&state.embeddingEnabled);
 state=await save({rerankUrl:'https://example.invalid/rerank/',provider:'ollama'});assert(!state.rerankKeySet&&!state.keySet&&!state.embeddingEnabled);
 state=await save({provider:'openai'});assert(!state.keySet);
 await w.invoke('ownerSave',{patch:{displayName:'新版'}});
}finally{await w.stop()}
assert.equal(old.prepare("SELECT v FROM meta WHERE k='endpoint'").get().v,'old-key-binding');old.close();w=create();await w.start(host);assert.equal((await w.invoke('ownerRead',{})).displayName,'新版');await w.stop();
w=create();await w.start(host);assert.equal((await notice()).owner,1);
await assert.rejects(w.webUi().invoke('library','ackUpgrade',[{key:'wrong'}]));
await w.webUi().invoke('library','ackUpgrade',[{key:(await notice()).key}]);await w.stop();
w=create();await w.start(host);assert.equal(await notice(),null);await w.stop();
const invalid=mkdtempSync(join(tmpdir(),'zhiyi-invalid-'));for(const id of ['zhiyi','shiyi-public'])mkdirSync(join(invalid,id));new DatabaseSync(join(invalid,'shiyi-public','memory.sqlite')).close();await assert.rejects(prepareDatabase(invalid));assert(!existsSync(join(invalid,'zhiyi','memory.sqlite')));
const legacySetup=async()=>{
  const dir=mkdtempSync(join(tmpdir(),'zhiyi-migration-'));
  let explicit={},persist=()=>{},attempts=0;
  const make=()=>{
    const cfg={...def.defaults(),...explicit};
    return def.create({cfg,botDir:dir,dataDir:dir,secret:()=>'',persist:async patch=>{
      attempts++;
      await persist(patch);
      Object.assign(explicit,patch);Object.assign(cfg,patch);
      saveFile();
    }});
  };
  const old=make();await old.start(host);await old.stop();
  renameSync(join(dir,'zhiyi'),join(dir,'shiyi-public'));
  const configFile=join(dir,'config.json');let oldSettings={};
  const saveFile=()=>writeFileSync(configFile,JSON.stringify({worlds:{'shiyi-public':oldSettings,zhiyi:explicit}}));
  return {dir,configFile,make,attempts:()=>attempts,failWith:fn=>{persist=fn},setConfig:(previous,next)=>{
    oldSettings=previous;explicit=next;saveFile();
  }};
};
const retry=await legacySetup();
writeFileSync(retry.configFile,'{');
w=retry.make();await w.start(host);try{
  assert.equal(w.cfg.ownerRead,false);assert.equal(w.getMeta(pendingKey),'1');
  assert.match((await w.invoke('readSettings',{})).migrationWarning,/下次启动.*重试/);assert.equal(retry.attempts(),0);
}finally{await w.stop()}
retry.setConfig({ownerRead:true,memoryRead:true},{});
retry.failWith(async()=>{throw Error('模拟异步写入失败')});
w=retry.make();await w.start(host);try{
  assert.equal(w.cfg.ownerRead,false);assert.equal(w.getMeta(pendingKey),'1');
  assert.match(w.settings().migrationWarning,/下次启动.*重试/);assert.equal(retry.attempts(),1);
}finally{await w.stop()}
retry.setConfig({ownerRead:true,memoryRead:true},{memoryRead:false});
retry.failWith(()=>{});
w=retry.make();await w.start(host);try{
  assert.equal(w.cfg.ownerRead,true);assert.equal(w.cfg.memoryRead,false);
  assert.equal(w.getMeta(pendingKey),undefined);assert.equal(w.settings().migrationWarning,'');assert.equal(retry.attempts(),2);
  assert.equal(w.backups().filter(n=>n.startsWith('legacy-')).length,1);
}finally{await w.stop()}
w=retry.make();await w.start(host);try{
  assert.equal(w.cfg.ownerRead,true);assert.equal(retry.attempts(),2);
}finally{await w.stop()}

const partial=await legacySetup();
partial.setConfig({ownerRead:true,ownerSuggest:1,memoryWrite:true,maxNewDay:0,maxNewHour:2,
  autoRecall:true,recallChars:1,scheduleEnabled:true,scheduleMode:'clock',clockTimes:'oops',
  reminisceEnabled:true,backupEnabled:true,backupKeep:0,memoryManage:true},{backupKeep:3,memoryManage:false});
w=partial.make();await w.start(host);try{
  assert.equal(w.cfg.ownerRead,true);assert.equal(w.cfg.ownerSuggest,false);assert.equal(w.cfg.maxNewHour,2);
  assert.equal(w.cfg.memoryWrite,false);assert.equal(w.cfg.autoRecall,false);
  assert.equal(w.cfg.scheduleEnabled,false);assert.equal(w.cfg.reminisceEnabled,false);
  assert.equal(w.cfg.backupEnabled,true);assert.equal(w.cfg.backupKeep,3);assert.equal(w.cfg.memoryManage,false);
  for(const k of ['ownerSuggest','maxNewDay','memoryWrite','recallChars','autoRecall','clockTimes','scheduleEnabled','reminisceEnabled'])assert(w.settings().migrationWarning.includes(k));
  assert(!w.settings().migrationWarning.includes('backupKeep'));assert.equal(w.getMeta(pendingKey),undefined);
}finally{await w.stop()}
w=partial.make();await w.start(host);try{
  assert.match(w.settings().migrationWarning,/未继承/);assert.equal(partial.attempts(),1);
}finally{await w.stop()}

const invalidEdges=await legacySetup();
const oldEdges=new DatabaseSync(join(invalidEdges.dir,'shiyi-public','memory.sqlite'));
oldEdges.exec('DROP TABLE edges;CREATE TABLE edges(unexpected TEXT)');oldEdges.close();
const targetDir=join(invalidEdges.dir,'zhiyi');mkdirSync(targetDir);
await assert.rejects(prepareDatabase(invalidEdges.dir),err=>err.cause?.message.includes('no such column: src'));
assert(!existsSync(join(targetDir,'memory.sqlite')));
console.log('PASS zhiyi WAL snapshot, independent edits, migration failure and retry, per-setting fail-closed limits, edges schema, and isolated endpoint keys');
