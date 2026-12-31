import assert from 'node:assert/strict';
import {writeFileSync,readFileSync,mkdtempSync,mkdirSync,existsSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import def from '../src/index.js';
import {prepareSettings} from '../src/migration.js';
import {defaults,hostDefaults,legacyDefaults,KEY,RERANK_KEY} from '../src/config.js';
import {Store} from '../src/store.js';
import {DAY} from '../src/time.js';
import { trustLabel } from '../src/trust.js';
const host = { store: { latestCursor: () => 0, range: () => [] }, log: console };
const upgradeRequired = /先.*0\.2\.4.*再升级/;

const permissions = (cfg) => [cfg.memoryRead, cfg.memoryWrite, cfg.memoryManage, cfg.reminderEnabled];

test('old-only storage refuses activation before touching source, config or target directory', async (t) => {
  for (const existingFolder of [false, true]) {
    const f = deployment(t, { zhiyi: { enabled: true } });
    const oldDir = join(f.dir, 'shiyi-public'), targetDir = join(f.dir, 'zhiyi');
    mkdirSync(oldDir);
    if (existingFolder) mkdirSync(targetDir);
    const config = join(f.dir, 'config.json');
    const source = new DatabaseSync(join(oldDir, 'memory.sqlite'));
    f.cleanup.unshift(() => source.close());
    source.exec(`CREATE TABLE meta(k PRIMARY KEY,v);
      PRAGMA journal_mode=WAL;
      INSERT INTO meta VALUES ('endpoint', 'old-key-binding'), ('test-wal', 'committed');`);
    const names = readdirSync(oldDir);
    const bytes = names.map((name) => readFileSync(join(oldDir, name)));
    const raw = readFileSync(config);
    for (let i = 0; i < 2; i++) await assert.rejects(f.start(), upgradeRequired);
    assert.deepEqual(readdirSync(oldDir), names);
    assert.deepEqual(names.map((name) => readFileSync(join(oldDir, name))), bytes);
    assert.deepEqual(readFileSync(config), raw);
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.deliveries, []);
    if (existingFolder) assert.deepEqual(readdirSync(targetDir), []);
    else assert.equal(existsSync(targetDir), false);
  }
});

test('existing legacy backup, endpoint separation, and retired notice behavior remain compatible', async (t) => {
  const f = deployment(t, { 'shiyi-public': { memoryRead: true, ownerRead: false, maxNewDay: 12 },
    zhiyi: { memoryRead: false, ownerRead: true } });
  const keys = new Map();
  const create = () => def.create({ ...f.context(), secret: (key) => keys.get(key),
    storeSecret: (key, value) => keys.set(key, value) });
  const start = async () => {
    const w = create();
    f.cleanup.push(() => w.stop());
    await w.start(host);
    return w;
  };
  assert.equal(def.id, 'zhiyi');
  assert(def.describe.events.every((e) => e.type.startsWith('zhiyi.')));
  const oldNotice = 'upgrade:0.2.0';
  let w = await start();
  assert.equal(w.getMeta(oldNotice), undefined);
  assert.equal(w.settings().migrationWarning, '');
  assert.equal(w.cfg.ownerRead, true);
  assert.equal(w.cfg.memoryRead, false);
  assert.notEqual(w.cfg.maxNewDay, 12);
  assert.equal(w.cfg.embeddingEnabled, false);
  assert.equal(w.cfg.baseUrl, '');
  assert.deepEqual(w.backups(), []);
  await w.invoke('ownerSave', { patch: { displayName: '测试档案' } });
  const data = await w.invoke('export', {});
  assert.equal(data.format, 'shiyi-2');
  const name = 'legacy-1735689600000-aaaaaaaa.json';
  writeFileSync(join(f.dir, 'zhiyi', 'backups', name), JSON.stringify(data));
  w.setMeta('migration:warning', '旧版记录：部分旧版设置未继承');
  await w.stop();

  // A retained source no longer shadows a usable destination or overwrites its settings.
  const oldDir = join(f.dir, 'shiyi-public');
  mkdirSync(oldDir);
  const oldPath = join(oldDir, 'memory.sqlite');
  const old = new DatabaseSync(oldPath);
  old.exec("CREATE TABLE meta(k,v); INSERT INTO meta VALUES ('endpoint', 'old-key-binding');");
  old.close();
  const oldBytes = readFileSync(oldPath);
  w = await start();
  assert.equal(w.settings().migrationWarning, '旧版记录：部分旧版设置未继承');
  assert.equal(w.cfg.ownerRead, true);
  assert.equal(w.cfg.memoryRead, false);
  assert.deepEqual(w.backups(), [name]);
  assert.equal(w.getMeta('endpoint'), undefined);
  assert.equal((await w.invoke('ownerRead', {})).displayName, '测试档案');
  await w.invoke('ownerSave', { patch: { displayName: '新档案' } });
  await w.invoke('restoreBackup', { name });
  assert.equal((await w.invoke('ownerRead', {})).displayName, '测试档案');
  const save = (patch) => w.invoke('saveSettings', patch);
  for (const patch of [{ rerankEnabled: true }, { rerankUrl: 'http://example.com/rerank' },
    { rerankCandidates: 101 }, { rerankModel: 'a b' }, { rerankLimit: 0 }, { rerankTimeoutMs: 0 }]) {
    await assert.rejects(save(patch));
  }
  await save({ baseUrl: 'https://example.invalid', rerankUrl: 'https://example.invalid/rerank/', rerankModel: 'test' });
  await w.invoke('storeKey', { key: 'test-embed' });
  await w.invoke('storeRerankKey', { key: 'test-rank', url: w.cfg.rerankUrl });
  assert.equal(keys.get(KEY), 'test-embed');
  assert.equal(keys.get(RERANK_KEY), 'test-rank');
  assert.equal(w.settings().rerankKeySet, true);
  assert(!JSON.stringify(w.settings()).includes('test-rank'));
  await save({ model: 'embed', embeddingEnabled: true, rerankEnabled: true });
  let state = await save({ rerankTimeoutMs: 3000, timeoutMs: 4000 });
  assert(state.embeddingEnabled && state.rerankEnabled);
  state = await save({ rerankModel: 'other' });
  assert(!state.rerankEnabled && state.embeddingEnabled && state.rerankKeySet);
  await save({ rerankEnabled: true });
  state = await save({ model: 'new' });
  assert(!state.embeddingEnabled && state.rerankEnabled && state.keySet);
  await save({ embeddingEnabled: true });
  state = await save({ rerankUrl: 'https://other.invalid/rerank' });
  assert(!state.rerankEnabled && !state.rerankKeySet && state.keySet && state.embeddingEnabled);
  state = await save({ rerankUrl: 'https://example.invalid/rerank/', provider: 'ollama' });
  assert(!state.rerankKeySet && !state.keySet && !state.embeddingEnabled);
  state = await save({ provider: 'openai' });
  assert(!state.keySet);
  await w.invoke('ownerSave', { patch: { displayName: '新版' } });
  await w.stop();
  assert.deepEqual(readFileSync(oldPath), oldBytes);

  w = await start();
  assert.equal((await w.invoke('ownerRead', {})).displayName, '新版');
  assert.equal(w.getMeta(oldNotice), undefined);
  w.setMeta(oldNotice, '{}');
  await w.stop();
  w = await start();
  await assert.rejects(w.webUi().invoke('quality', 'upgradeNotice', []));
  await assert.rejects(w.webUi().invoke('library', 'ackUpgrade', [{ key: oldNotice }]));
  assert.equal(w.getMeta(oldNotice), '{}');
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

test('existing search providers do not grant link consent and explicit choices survive restarts', async t => {
  const search = { embeddingEnabled: true, model: 'test', baseUrl: 'https://embed.invalid/v1',
    rerankEnabled: true, rerankModel: 'test-rank', rerankUrl: 'https://rank.invalid/rerank' };
  const f = deployment(t, { zhiyi: { enabled: true, ...search } }, { prefill: { jobLinkRemote: true } });
  for (const expected of [false, true, false]) {
    const w = await f.start();
    assert.equal(w.cfg.jobLinkRemote, expected);
    for (const [key, value] of Object.entries(search)) assert.equal(w.cfg[key], value);
    await w.invoke('saveSettings', { jobLinkRemote: !expected });
    assert.equal(w.cfg.jobLinkRemote, !expected);
    await w.stop();
  }
});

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

test('pending in the current database or its active WAL refuses activation without business writes', async (t) => {
  for (const activeWal of [false, true]) {
    const f = deployment(t, { 'shiyi-public': { memoryRead: true, halfLives: { self: 22 } },
      zhiyi: { enabled: true, memoryRead: false, halfLives: { experience: 44 } } });
    const targetDir = join(f.dir, 'zhiyi'), path = join(targetDir, 'memory.sqlite');
    mkdirSync(targetDir);
    const db = new DatabaseSync(path);
    f.cleanup.unshift(() => db.close());
    db.exec("CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT NOT NULL); INSERT INTO meta VALUES ('test','preserve');");
    const files = [path];
    if (activeWal) {
      db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
      files.push(`${path}-wal`);
    }
    db.exec("INSERT INTO meta VALUES ('migration:pending','1');");
    const config = join(f.dir, 'config.json');
    const bytes = [...files, config].map((file) => readFileSync(file));
    await Promise.all([assert.rejects(f.start(), upgradeRequired), assert.rejects(f.start(), upgradeRequired)]);
    assert.deepEqual([...files, config].map((file) => readFileSync(file)), bytes);
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.deliveries, []);
    assert.equal(existsSync(join(targetDir, 'backups')), false);
    assert.deepEqual(db.prepare('SELECT k,v FROM meta ORDER BY k').all().map(({k, v}) => [k, v]),
      [['migration:pending', '1'], ['test', 'preserve']]);
  }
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
