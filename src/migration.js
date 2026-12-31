import { DatabaseSync } from 'node:sqlite';
import { readFileSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { defaults, normalizeConfig } from './config.js';

const pendingKey = 'migration:pending';
export const warningKey = 'migration:warning';
const upgradeRequired = '织忆检测到未完成升级的 0.1.x 数据。请保留现有文件，先用 0.2.4 完成升级，再升级到当前版本。';

const releaseSettings = ['memoryRead', 'memoryWrite', 'memoryManage', 'reminderEnabled', 'halfLives'];
const independentSettings = ['graceDays', 'decayEnabled', 'jobLinkRemote'];
const activationOnly = (section) => section?.enabled === true && Object.keys(section).length === 1;
const configMigrations = new Map();
const queueKey = (path) => process.platform === 'win32' ? path.toLowerCase() : path;
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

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

// Check before saving settings or creating storage. Read-only SQLite also sees committed WAL pages.
export function prepareDatabase(root) {
  const target = resolve(root, 'zhiyi', 'memory.sqlite');
  if (absent(target)) {
    if (!absent(resolve(root, 'shiyi-public', 'memory.sqlite'))) throw Error(upgradeRequired);
    return target;
  }
  const db = new DatabaseSync(target, { readOnly: true });
  try {
    const meta = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='meta'").get();
    if (meta && db.prepare('SELECT v FROM meta WHERE k=?').get(pendingKey)?.v === '1')
      throw Error(upgradeRequired);
  } finally {
    db.close();
  }
  return target;
}
