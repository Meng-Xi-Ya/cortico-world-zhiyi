import assert from 'node:assert/strict';
import {writeFileSync,readFileSync,mkdtempSync,mkdirSync,renameSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import def from '../src/index.js';
import {finishLegacySettings,prepareDatabase,prepareSettings,pendingKey} from '../src/migration.js';
import {defaults,hostDefaults,legacyDefaults,KEY,RERANK_KEY} from '../src/config.js';
import {Store} from '../src/store.js';
import {DAY} from '../src/time.js';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { trustLabel } from '../src/trust.js';
const root=mkdtempSync(join(tmpdir(),'zhiyi-upgrade-')), keys=new Map(),host={store:{latestCursor:()=>0,range:()=>[]},log:console};
writeFileSync(join(root,'config.json'),'{}');
const create=()=>{const cfg=def.defaults();return def.create({cfg,botDir:root,dataDir:root,secret:k=>keys.get(k),storeSecret:(k,v)=>keys.set(k,v),persist:p=>Object.assign(cfg,p)})};
assert.equal(def.id,'zhiyi');assert(def.describe.events.every(e=>e.type.startsWith('zhiyi.')));
const oldNotice = 'upgrade:0.2.0';
let w = create();
await w.start(host);
assert.equal(w.getMeta(oldNotice), undefined);
assert.equal(w.settings().migrationWarning, '');
await w.invoke('ownerSave', { patch: { displayName: '测试档案' } });
await w.stop();
const folder=id=>join(root,id),file=id=>join(folder(id),'memory.sqlite');renameSync(folder('zhiyi'),folder('shiyi-public'));
writeFileSync(join(root,'config.json'),JSON.stringify({worlds:{'shiyi-public':{memoryRead:true,ownerRead:true,embeddingEnabled:true,baseUrl:'https://old.invalid',maxNewDay:12},zhiyi:{memoryRead:false}}}));
const old=new DatabaseSync(file('shiyi-public'));old.exec("PRAGMA journal_mode=WAL;INSERT OR REPLACE INTO meta VALUES('endpoint','old-key-binding'),('test-wal','committed')");
w=create();await w.start(host);try{
 assert.equal(w.cfg.ownerRead,true);assert.equal(w.cfg.maxNewDay,12);assert.equal(w.cfg.embeddingEnabled,false);assert.equal(w.cfg.baseUrl,'');
 assert.equal(w.backups().filter(n=>n.startsWith('legacy-')).length,1);
 assert.equal(w.getMeta('test-wal'),'committed');assert.equal(w.getMeta('endpoint'),undefined);
 assert.equal(w.getMeta(oldNotice), undefined);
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
w = create();
await w.start(host);
w.setMeta(oldNotice, '{}');
await w.stop();
w = create();
await w.start(host);
await assert.rejects(w.webUi().invoke('quality', 'upgradeNotice', []));
await assert.rejects(w.webUi().invoke('library', 'ackUpgrade', [{ key: oldNotice }]));
assert.equal(w.getMeta(oldNotice), '{}');
await w.stop();
const invalid=mkdtempSync(join(tmpdir(),'zhiyi-invalid-'));for(const id of ['zhiyi','shiyi-public'])mkdirSync(join(invalid,id));new DatabaseSync(join(invalid,'shiyi-public','memory.sqlite')).close();await assert.rejects(prepareDatabase(invalid));assert(!existsSync(join(invalid,'zhiyi','memory.sqlite')));
const legacySetup=async()=>{
  const dir=mkdtempSync(join(tmpdir(),'zhiyi-migration-'));
  writeFileSync(join(dir,'config.json'),'{}');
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

const permissions = (cfg) => [cfg.memoryRead, cfg.memoryWrite, cfg.memoryManage, cfg.reminderEnabled];

test('migration publication failure preserves the source, leaves no partial target and retries', async t => {
  for (const code of ['EPERM', 'ENOSPC']) {
    const {dir} = await legacySetup();
    const target = join(dir, 'zhiyi', 'memory.sqlite');
    mkdirSync(join(dir, 'zhiyi'));
    const link = fs.linkSync;
    const mocked = t.mock.method(fs, 'linkSync', (from, to) => {
      if (to === target) throw Object.assign(Error('simulated publication failure'), {code});
      return link(from, to);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(prepareDatabase(dir), error => error.cause?.code === code);
      assert(!existsSync(target));
      assert.deepEqual(fs.readdirSync(join(dir, 'zhiyi')), []);
    } finally {
      mocked.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(await prepareDatabase(dir), target);
    for (const id of ['zhiyi', 'shiyi-public']) {
      const db = new DatabaseSync(join(dir, id, 'memory.sqlite'), {readOnly:true});
      try { assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok'); }
      finally { db.close(); }
    }
  }
});

test('same-tick edits lose confirmation, failed restore keeps current state and history', async t => {
  const f = deployment(t, {zhiyi:{enabled:true}});
  const w = await f.start();
  const fixed = Date.now();
  t.mock.method(Date, 'now', () => fixed);
  const row = await w.invoke('create', {content:'湖边散步'});
  const verified = await w.invoke('confirm', {id:row.id,evidence:'确认一起去湖边散步'});
  assert.equal(trustLabel(verified), '有确认依据');
  const before = await w.invoke('backup', {});
  const edited = await w.invoke('update', {id:row.id,content:'改去山里散步'});
  assert.equal(trustLabel(edited), '可信度未明');
  const history = await w.invoke('history', row);
  const fail = t.mock.method(w.reminders, 'reset', () => { throw Error('模拟恢复时中断'); });
  await assert.rejects(w.invoke('restoreBackup', before), /模拟恢复时中断/);
  fail.mock.restore();
  assert.equal((await w.invoke('read', row)).content, edited.content);
  assert.deepEqual(await w.invoke('history', row), history);
  await w.invoke('restoreBackup', before);
  assert.equal((await w.invoke('read', row)).content, verified.content);
});
function deployment(t, worlds, { prefill = hostDefaults(), delay } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'zhiyi-settings-'));
  const cleanup = [];
  t.after(async () => {
    for (const close of cleanup) await close();
    rmSync(dir, { recursive: true, force: true });
  });
  const configFile = join(dir, 'config.json');
  const write = (value) => writeFileSync(configFile, JSON.stringify(value));
  const read = () => JSON.parse(readFileSync(configFile, 'utf8'));
  const writes = [];
  const deliveries = [];
  write({ worlds });
  function context() {
    const cfg = { ...structuredClone(prefill), ...read().worlds.zhiyi };
    return {
      cfg, botDir: dir, dataDir: dir, secret: () => '',
      persist: async (patch) => {
        const merge = (current) => patch.halfLives
          ? { ...patch, halfLives: { ...current.halfLives, ...patch.halfLives } }
          : patch;
        // Coopanion updates its in-memory view before its disk write can fail.
        Object.assign(cfg, structuredClone(merge(cfg)));
        writes.push(structuredClone(patch));
        await delay?.();
        const raw = read();
        const current = raw.worlds.zhiyi ??= {};
        Object.assign(current, merge(current));
        write(raw);
      },
    };
  }
  async function start() {
    const world = def.create(context());
    cleanup.push(() => world.stop());
    await world.start({ ...host, pushDeferred: (event) => deliveries.push(event) });
    return world;
  }
  return { context, dir, read, write, writes, deliveries, start, cleanup };
}

test('legacy reflection choices never authorize a separate background call across restarts', async t => {
  for (const reflectionEnabled of [undefined, false, true]) {
    const f = deployment(t, { zhiyi: { enabled: true, memoryRead: true, scheduleEnabled: false, reflectionEnabled } });
    for (let i = 0; i < 3; i++) {
      const w = await f.start();
      assert.equal(w.cfg.reflectionEnabled, reflectionEnabled ?? false);
      assert.equal(w.cfg.dailyReflectionEnabled, false);
      assert.equal(w.cfg.scheduleEnabled, false);
      await w.stop();
    }
    assert.equal(f.deliveries.length, 0);
  }
});

test('confirmed activation persists the new defaults once and permits immediate write, search and correction', async (t) => {
  const f = deployment(t, { zhiyi: { enabled: true } });
  const world = await f.start();
  assert.deepEqual(permissions(world.cfg), [true, true, true, true]);
  assert.deepEqual(world.cfg.halfLives, { profile: 180, preference: 60, experience: 30, relationship: 120,
    emotion: 21, commitment: 90, self: 60 });
  assert.deepEqual(['scheduleMode', 'intervalMinutes', 'dailyJobs', 'jobCreates', 'jobUpdates', 'sleep',
    'reminisceDaily', 'reminisceCooldownMinutes'].map(k => world.cfg[k]), ['random', 180, 8, 8, 8, '', 1, 180]);
  for (const flag of ['ownerRead', 'ownerSuggest', 'autoRecall', 'scheduleEnabled', 'reflectionEnabled', 'dailyReflectionEnabled',
    'reminisceEnabled', 'embeddingEnabled', 'rerankEnabled', 'decayEnabled', 'autoClean']) assert.equal(world.cfg[flag], false);
  assert.equal(world.cfg.graceDays, 14);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(permissions(f.writes[0]), [true, true, true, true]);
  const call = async (name, args) => {
    const result = await world.tools().find((tool) => tool.name === `public_memory_${name}`).handler(args, {});
    if (result.failed) throw Error(result.text);
    return JSON.parse(result);
  };
  const note = await call('write', {
    action: 'backfill', subject: 'shared', content: '在银杏公园捡到一片扇形叶。', occurredAt: Date.now() - 86_400_000,
  });
  const found = await call('search', { action: 'read', id: note.id });
  assert.equal(found.id, note.id);
  await world.invoke('update', { id: note.id, content: '在银杏公园捡到两片扇形叶。' });
  assert.equal((await call('search', { action: 'read', id: note.id })).content, '在银杏公园捡到两片扇形叶。');
  await world.invoke('saveSettings', { memoryRead: false });
  await world.stop();
  const restart = await f.start();
  assert.deepEqual(permissions(restart.cfg), [false, true, true, true]);
  assert.deepEqual(restart.cfg.halfLives, defaults().halfLives);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.deliveries, []);
});

test('new experience half-life changes the simulated transitions without changing grace or protection', () => {
  const db = new DatabaseSync(':memory:');
  const cfg = { ...defaults(), decayEnabled: true };
  const store = new Store(db, () => cfg);
  try {
    const original = store.run('create', { kind: 'experience', content: '雨后玉兰花。' }, true);
    const row = store.raw(original.id), since = (age) => row.createdAt + age * DAY;
    for (const [age, status] of [[52, 'active'], [53, 'fuzzy'], [89, 'fuzzy'], [90, 'faded']]) {
      assert.equal(store.view(row, since(age)).status, status);
    }
    assert.equal(store.maintain(since(103)).archived, 0);
    assert.equal(store.maintain(since(104)).archived, 1);
    for (const fields of [{ locked: true }, { tier: 'precious' }, { kind: 'commitment', done: false }]) {
      assert.equal(store.view({ ...row, ...fields }, since(500)).strength, 1);
    }
  } finally {
    db.close();
  }
});

test('old deployments use only explicit choices and legacy fallback, never the host prefill', async (t) => {
  for (const [read, write] of [[true, true], [false, false], [true, false], [false, true]]) {
    const f = deployment(t, { zhiyi: { enabled: true, memoryRead: read, memoryWrite: write, memoryManage: false,
      decayEnabled: true, halfLives: { experience: 45, emotion: 91 }, graceDays: 28 } }, { prefill: defaults() });
    for (let pass = 0; pass < 3; pass++) {
      const world = await f.start();
      assert.deepEqual(permissions(world.cfg), [read, write, false, false]);
      assert.deepEqual(world.cfg.halfLives, { ...legacyDefaults().halfLives, experience: 45, emotion: 91 });
      assert.equal(world.cfg.graceDays, 28);
      assert.equal(world.cfg.decayEnabled, true);
      const search = world.tools().find((tool) => tool.name === 'public_memory_search');
      const writeTool = world.tools().find((tool) => tool.name === 'public_memory_write');
      assert.equal((await search.handler({ action: 'stats' })).failed === true, !read);
      assert.equal((await writeTool.handler({ action: 'backfill', content: `测试长椅 ${pass}。`,
        occurredAt: Date.now() - 86_400_000 })).failed === true, !write);
      await world.stop();
    }
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.deliveries, []);
  }
  const f = deployment(t, { zhiyi: { enabled: true } }, { prefill: defaults() });
  mkdirSync(join(f.dir, 'zhiyi')); // Existing storage is historical evidence even without saved settings.
  const old = await f.start();
  assert.deepEqual(permissions(old.cfg), [false, false, false, false]);
  assert.deepEqual(old.cfg.halfLives, legacyDefaults().halfLives);
  assert.deepEqual(f.writes, []);
});

test('valid reminder and half-life choices survive alongside invalid legacy values', async (t) => {
  const f = deployment(t, { zhiyi: { enabled: true, memoryRead: 'true', memoryWrite: true,
    reminderEnabled: true, halfLives: { experience: 40, emotion: -4 }, graceDays: 29 } }, { prefill: defaults() });
  const old = await f.start();
  assert.deepEqual(permissions(old.cfg), [false, true, false, true]);
  assert.deepEqual(old.cfg.halfLives, { ...legacyDefaults().halfLives, experience: 40 });
  assert.match(old.settings().migrationWarning, /memoryRead.*halfLives|halfLives.*memoryRead/);
  assert.equal(old.cfg.graceDays, 29);
  assert.deepEqual(f.writes, []);
});

test('first activation cannot start or leave a database on save failure, and concurrent retry writes once', async (t) => {
  let failure = true;
  const f = deployment(t, { zhiyi: { enabled: true } }, { delay: async () => {
    await new Promise((resolve) => setImmediate(resolve));
    if (failure) throw Error('模拟配置保存失败');
  } });
  const context = f.context();
  const world = def.create(context);
  await assert.rejects(world.start(host), /无法保存初始设置/);
  assert.equal(existsSync(join(f.dir, 'zhiyi', 'memory.sqlite')), false);
  assert.deepEqual(f.read().worlds.zhiyi, { enabled: true });
  // The failed host call has already polluted its in-memory merge, but cannot block retry or grant permission.
  assert.equal(context.cfg.memoryRead, true);
  assert.equal((await world.tools()[0].handler({ action: 'stats' })).failed, true);
  failure = false;
  const [a, b] = await Promise.all([prepareSettings(context), prepareSettings(f.context())]);
  assert.deepEqual(permissions(a.cfg), [true, true, true, true]);
  assert.deepEqual(permissions(b.cfg), permissions(a.cfg));
  assert.equal(f.writes.length, 2); // One failed attempt, one durable commit.
});

test('a failed combined permission update does not expose half-saved permissions', async (t) => {
  let fail = true;
  const f = deployment(t, { zhiyi: { enabled: true, memoryRead: false, memoryWrite: false } }, { delay: async () => {
    if (fail) throw Error('模拟双开关保存失败');
  } });
  const world = await f.start();
  await assert.rejects(world.invoke('saveSettings', { memoryRead: true, memoryWrite: true }));
  assert.deepEqual(permissions(world.cfg), [false, false, false, false]);
  assert.deepEqual(f.read().worlds.zhiyi, { enabled: true, memoryRead: false, memoryWrite: false });
  assert.deepEqual(f.writes, [{ memoryRead: true, memoryWrite: true }]);
  fail = false;
  await world.invoke('saveSettings', { memoryRead: true, memoryWrite: true });
  assert.deepEqual(permissions(world.cfg), [true, true, false, false]);
});

test('parallel legacy snapshots, interrupted config commit and restart preserve one backup and current choices', async (t) => {
  const f = deployment(t, { 'shiyi-public': { memoryRead: true, memoryWrite: false, halfLives: { self: 22 } },
    zhiyi: { enabled: true, halfLives: { experience: 44 } } });
  mkdirSync(join(f.dir, 'shiyi-public'));
  mkdirSync(join(f.dir, 'zhiyi'));
  const oldPath = join(f.dir, 'shiyi-public', 'memory.sqlite');
  const source = new DatabaseSync(oldPath);
  source.exec(`CREATE TABLE memories(id,data,canonical); CREATE TABLE owner(id,data); CREATE TABLE revisions(id,data);
    CREATE TABLE owner_suggestions(id,data); CREATE TABLE meta(k PRIMARY KEY,v); CREATE TABLE edges(src,dst,type);
    INSERT INTO meta VALUES ('test', 'source');`);
  source.close();
  const bytes = readFileSync(oldPath);
  const link = fs.linkSync;
  try {
    for (const code of ['EPERM', 'ENOTSUP']) {
      fs.linkSync = () => { throw Object.assign(Error('blocked'), { code }); };
      syncBuiltinESMExports();
      await assert.rejects(prepareDatabase(f.dir), /保留旧库.*硬链接/);
      assert.deepEqual(readFileSync(oldPath), bytes);
      assert.deepEqual(fs.readdirSync(join(f.dir, 'zhiyi')), []);
    }
  } finally {
    fs.linkSync = link;
    syncBuiltinESMExports();
  }
  const [first, second] = await Promise.all([prepareDatabase(f.dir), prepareDatabase(f.dir)]);
  assert.equal(first, second);
  const a = new DatabaseSync(first), b = new DatabaseSync(second);
  f.cleanup.push(() => { a.close(); b.close(); });
  const controller = new AbortController();
  let backedUp = false, backupCount = 0;
  const ensureBackup = () => { if (!backedUp) { backedUp = true; backupCount++; } };
  const initial = f.context();
  const persist = initial.persist;
  initial.persist = async (patch) => { await persist(patch); controller.abort(); };
  const { cfg } = await prepareSettings(initial);
  await assert.rejects(finishLegacySettings(initial, a, cfg, ensureBackup, controller.signal), { name: 'AbortError' });
  assert.equal(a.prepare('SELECT v FROM meta WHERE k=?').get(pendingKey).v, '1');
  const [left, right] = await Promise.all([a, b].map(async (db) => {
    const context = f.context();
    const { cfg: saved } = await prepareSettings(context);
    return finishLegacySettings(context, db, saved, ensureBackup);
  }));
  assert.deepEqual(permissions(left.cfg), [true, false, false, false]);
  assert.deepEqual(right.cfg, left.cfg);
  assert.deepEqual(left.cfg.halfLives, { ...legacyDefaults().halfLives, experience: 44, self: 22 });
  assert.equal(a.prepare('SELECT v FROM meta WHERE k=?').get(pendingKey), undefined);
  assert.equal(backupCount, 1);
  assert.equal(f.writes.length, 1);
});

if (process.env.ZHIYI_TEST_UPGRADE_HOST === '1') test('Coopanion WorldAssembly saves activation and later settings', async (t) => {
  const app = process.env.COOPANION_APP;
  assert(app, 'Set COOPANION_APP to the Coopanion resources/app directory');
  const load = (name) => import(pathToFileURL(join(app, 'build', 'cortico', 'src', name)).href);
  const { WorldAssembly, withWorlds } = await load('world.ts');
  const { loadDeployment } = await load('deploy.ts');
  const dir = mkdtempSync(join(tmpdir(), 'zhiyi-host-upgrade-'));
  const configPath = join(dir, 'config.json');
  const raw = () => JSON.parse(readFileSync(configPath, 'utf8'));
  const worlds = [], source = { defaults: () => ({ paths: { data: 'data', memory: 'memory' }, displayName: '合成测试' }) };
  const loaded = (definitions) => loadDeployment(withWorlds(source, definitions), dir, dir, dir);
  let world;
  t.after(async () => { await world?.stop(); rmSync(dir, { recursive: true, force: true }); });
  writeFileSync(configPath, JSON.stringify({ peerSetting: 'preserve' }));

  const assembly = new WorldAssembly(loaded(worlds), worlds, []);
  assembly.bind({
    async mount(instance) { await instance.start(host); assembly.mounted.push(instance); },
    async unmount() { await assembly.mounted.pop()?.stop(); },
  });
  await assembly.addDefinition(def);
  assert.equal(raw().worlds, undefined);
  await assembly.activate('zhiyi');
  world = assembly.slot('zhiyi').instance;
  assert.equal(world.ctx.botDir, dir);
  assert.deepEqual(permissions(world.cfg), [true, true, true, true]);
  assert.deepEqual(permissions(raw().worlds.zhiyi), permissions(world.cfg));
  assert.deepEqual(raw().worlds.zhiyi.halfLives, defaults().halfLives);
  await world.invoke('saveSettings', { memoryRead: false, memoryWrite: false });
  assert.deepEqual(permissions(raw().worlds.zhiyi), [false, false, true, true]);
  await world.invoke('saveSettings', { memoryRead: true, halfLives: { experience: 72 } });
  assert.deepEqual(permissions(raw().worlds.zhiyi), [true, false, true, true]);
  assert.deepEqual(raw().worlds.zhiyi.halfLives, { ...defaults().halfLives, experience: 72 });
  assert.equal(raw().peerSetting, 'preserve');
  await world.stop();

  // Simulate an old raw section where only one permission and one decay limit were persisted.
  const old = { ...raw(), worlds: { zhiyi: { enabled: true, memoryWrite: true, halfLives: { experience: 72 } } } };
  writeFileSync(configPath, JSON.stringify(old));
  for (let i = 0; i < 2; i++) {
    world = new WorldAssembly(loaded([def]), [def], []).mounted[0];
    await world.start(host);
    assert.deepEqual(permissions(world.cfg), [false, true, false, false]);
    assert.deepEqual(world.cfg.halfLives, { ...legacyDefaults().halfLives, experience: 72 });
    assert.deepEqual(raw(), old);
    await world.stop();
  }
});
