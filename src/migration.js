import { DatabaseSync, backup } from 'node:sqlite';
import { readFileSync, existsSync, lstatSync, linkSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { defaults, guardedLimits, kinds, normalizeConfig, validate } from './config.js';

export const pendingKey = 'migration:pending';
export const warningKey = 'migration:warning';

const releaseSettings = ['memoryRead', 'memoryWrite', 'memoryManage', 'reminderEnabled', 'halfLives'];
const independentSettings = ['graceDays', 'decayEnabled'];
const activationOnly = (section) => section?.enabled === true && Object.keys(section).length === 1;
const configMigrations = new Map();
const legacyMigrations = new Map();
const queueKey = (path) => process.platform === 'win32' ? path.toLowerCase() : path;

function readWorldSettings(ctx) {
  if (!ctx.botDir) throw Error('无法找到部署设置目录');
  const raw = JSON.parse(readFileSync(resolve(ctx.botDir, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
  if (!object(raw) || (raw.worlds !== undefined && !object(raw.worlds))) throw Error('World 设置格式无效');
  const old = raw.worlds?.['shiyi-public'], current = raw.worlds?.zhiyi;
  if ((old !== undefined && !object(old)) || (current !== undefined && !object(current)))
    throw Error('织忆设置格式无效');
  return { old, current };
}

function absent(path) {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    if (error?.code === 'ENOENT') return true;
    throw error;
  }
}

async function resolveSettings(ctx, signal) {
  signal?.throwIfAborted();
  const input = { ...ctx.cfg };
  const critical = [...releaseSettings, ...independentSettings];
  let raw;
  try {
    raw = readWorldSettings(ctx);
  } catch {
    if (!ctx.botDir) return normalizeConfig(input);
    // Do not trust host-prefilled permissions if durable choices cannot be read.
    for (const key of [...critical, 'autoClean', 'autoIndex', 'autoRecall', 'embeddingEnabled', 'rerankEnabled',
      'ownerRead', 'ownerSuggest', 'scheduleEnabled', 'reflectionEnabled', 'reminisceEnabled', 'backupEnabled'])
      delete input[key];
    return { ...normalizeConfig(input), warning: '织忆无法核对已保存设置，暂不启用相关权限与自动操作。' };
  }
  const { current, old } = raw;
  if (ctx.dataDir && !old && activationOnly(current)) {
    let noHistory = false;
    try {
      noHistory = ['zhiyi', 'shiyi-public'].every((id) => absent(resolve(ctx.dataDir, id)));
    } catch {
      // A permission or I/O error is not proof of a fresh installation.
    }
    if (noHistory) {
      const fresh = defaults(), patch = {};
      for (const key of releaseSettings) patch[key] = fresh[key];
      try {
        await ctx.persist(patch);
      } catch (cause) {
        // No database has been opened yet: the next activation can safely retry detection and saving.
        throw Error('织忆未启用：无法保存初始设置，请检查部署配置后重试。', { cause });
      }
      signal?.throwIfAborted();
      return normalizeConfig(patch);
    }
  }
  for (const key of critical) delete input[key];
  return normalizeConfig({ ...input, ...current });
}

async function queued(map, key, run) {
  const before = map.get(key);
  const work = (before ?? Promise.resolve()).catch(() => {}).then(run);
  map.set(key, work);
  try {
    return await work;
  } finally {
    if (map.get(key) === work) map.delete(key);
  }
}

// Serialize first-activation decisions for the same deployment. The next reader checks the disk again.
export async function prepareSettings(ctx, signal) {
  const run = () => resolveSettings(ctx, signal);
  const result = await (ctx.botDir ? queued(configMigrations, queueKey(resolve(ctx.botDir, 'config.json')), run) : run());
  return {
    ...result,
    warning: result.warning ?? (result.skipped.length
      ? `部分设置无效或因依赖的限制无效而未使用：${result.skipped.join('、')}。请核对当前设置。`
      : ''),
  };
}

// SQLite backup includes committed WAL pages. Never merge, overwrite, or follow a legacy config.
export async function prepareDatabase(root) {
  const target = resolve(root, 'zhiyi', 'memory.sqlite'),
    old = resolve(root, 'shiyi-public', 'memory.sqlite');
  if (existsSync(target) || !existsSync(old)) return target;
  const tmp = target + '.' + randomUUID() + '.tmp';
  const source = new DatabaseSync(old, { readOnly: true });
  let linking = false;
  try {
    await backup(source, tmp);
    const copy = new DatabaseSync(tmp);
    try {
      copy.exec('PRAGMA journal_mode=DELETE');
      if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
        throw Error('旧库快照校验失败');
      for (const [table, columns] of Object.entries({
        memories: 'id,data,canonical',
        owner: 'id,data',
        revisions: 'id,data',
        owner_suggestions: 'id,data',
        meta: 'k,v',
        edges: 'src,dst,type',
      })) {
        copy.prepare(`SELECT ${columns} FROM ${table} LIMIT 0`).all();
      }
      copy.prepare('DELETE FROM meta WHERE k IN (?,?,?)').run('endpoint', 'rerankEndpoint', warningKey);
      copy.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(pendingKey, '1');
    } finally {
      copy.close();
    }
    try {
      linking = true;
      linkSync(tmp, target);
    } catch (error) {
      if (error?.code !== 'EEXIST' || !existsSync(target)) throw error;
      // A parallel migration already committed its verified snapshot. Never replace that target.
    }
  } catch (cause) {
    const reason = linking && ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(cause?.code)
      ? '无法创建硬链接，请检查目录权限或改用支持硬链接的存储位置。'
      : '请检查数据库完整性、磁盘空间和目录权限。';
    throw Error('织忆旧库迁移失败，请保留旧库。' + reason, { cause });
  } finally {
    source.close();
    if (existsSync(tmp)) unlinkSync(tmp);
  }
  return target;
}

const boolKeys =
  'memoryRead memoryWrite memoryManage reminderEnabled ownerRead ownerSuggest scheduleEnabled reflectionEnabled reminisceEnabled reminisceContext reminisceEmotion reminisceAnniversary reminisceCommitments autoRecall backupEnabled decayEnabled autoClean'.split(
    ' '
  );
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// Only local permissions and their limits; never copy activation, model endpoints or keys.
export function legacySettings(ctx, cfg) {
  const { old, current } = readWorldSettings(ctx);
  const patch = {},
    skipped = new Set();
  if (!old) return { patch, next: cfg, skipped: [] };
  const has = (key) => Object.hasOwn(old, key) && !Object.hasOwn(current ?? {}, key);
  let next = cfg;
  const apply = (key) => {
    try {
      next = validate(next, { [key]: old[key] });
      patch[key] = next[key];
    } catch {
      skipped.add(key);
    }
  };
  const fields = new Set(guardedLimits.flatMap(([keys]) => keys));
  fields.delete('scheduleMode');
  fields.delete('clockTimes');
  fields.delete('halfLives');
  // When switching to clock mode, validate the time list first; when switching away, an empty list is valid.
  const scheduleFields =
    has('scheduleMode') && old.scheduleMode === 'clock'
      ? ['clockTimes', 'scheduleMode']
      : ['scheduleMode', 'clockTimes'];
  for (const key of [...scheduleFields, ...fields, 'logDays']) if (has(key)) apply(key);
  if (Object.hasOwn(old, 'halfLives')) {
    if (object(old.halfLives)) {
      for (const kind of kinds) {
        if (!Object.hasOwn(old.halfLives, kind) || Object.hasOwn(current?.halfLives ?? {}, kind)) continue;
        try {
          next = validate(next, { halfLives: { [kind]: old.halfLives[kind] } });
          (patch.halfLives ??= {})[kind] = next.halfLives[kind];
        } catch {
          skipped.add('halfLives');
        }
      }
    } else if (has('halfLives')) skipped.add('halfLives');
  }
  const blocked = new Set(
    guardedLimits.flatMap(([keys, flags]) => (keys.some((key) => skipped.has(key)) ? flags : []))
  );
  for (const key of boolKeys)
    if (has(key)) {
      if (old[key] === true && blocked.has(key)) skipped.add(key);
      else apply(key);
    }
  return { patch, next, skipped: [...skipped] };
}

// The config write is acknowledged before clearing the durable marker. On restart, disk values already
// written by an interrupted attempt are considered explicit and are never overwritten or saved again.
export async function finishLegacySettings(ctx, db, cfg, ensureBackup, signal) {
  const key = queueKey(resolve(ctx.dataDir, 'zhiyi', 'memory.sqlite'));
  const wasPending = db.prepare('SELECT v FROM meta WHERE k=?').get(pendingKey)?.v === '1';
  if (!wasPending) return { cfg, pending: false };
  return queued(legacyMigrations, key, async () => {
    signal?.throwIfAborted();
    if (db.prepare('SELECT v FROM meta WHERE k=?').get(pendingKey)?.v !== '1') {
      const result = await prepareSettings(ctx, signal);
      return { cfg: result.cfg, pending: false };
    }
    ensureBackup();
    try {
      const { patch, next, skipped } = legacySettings(ctx, cfg);
      if (Object.keys(patch).length) await ctx.persist(patch);
      signal?.throwIfAborted();
      db.exec('BEGIN IMMEDIATE');
      try {
        if (skipped.length) db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(
          warningKey,
          `部分旧版设置无效或因依赖的限制无效而未继承：${skipped.join('、')}。请核对当前设置。`
        );
        else db.prepare('DELETE FROM meta WHERE k=?').run(warningKey);
        db.prepare('DELETE FROM meta WHERE k=?').run(pendingKey);
        db.exec('COMMIT');
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
      return { cfg: next, pending: false };
    } catch {
      signal?.throwIfAborted();
      return { cfg, pending: true };
    }
  });
}
