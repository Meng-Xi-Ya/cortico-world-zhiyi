import { DatabaseSync, backup } from 'node:sqlite';
import { readFileSync, existsSync, linkSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validate } from './config.js';

export const pendingKey = 'migration:pending';
export const warningKey = 'migration:warning';

// SQLite backup includes committed WAL pages. Never merge, overwrite, or follow a legacy config.
export async function prepareDatabase(root) {
  const target = resolve(root, 'zhiyi', 'memory.sqlite'),
    old = resolve(root, 'shiyi-public', 'memory.sqlite');
  if (existsSync(target) || !existsSync(old)) return target;
  const tmp = target + '.' + randomUUID() + '.tmp';
  const source = new DatabaseSync(old, { readOnly: true });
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
    linkSync(tmp, target);
  } catch (cause) {
    throw Error('织忆旧库迁移失败，请保留旧库并检查数据库完整性、磁盘空间和目录权限。', { cause });
  } finally {
    source.close();
    if (existsSync(tmp)) unlinkSync(tmp);
  }
  return target;
}

const boolKeys =
  'memoryRead memoryWrite memoryManage ownerRead ownerSuggest scheduleEnabled reflectionEnabled reminisceEnabled reminisceContext reminisceEmotion reminisceAnniversary reminisceCommitments autoRecall backupEnabled decayEnabled autoClean'.split(
    ' '
  );
// If a legacy limit is unusable, do not inherit an enable flag with a potentially broader default limit.
const limits = [
  [['maxNewHour', 'maxNewDay'], ['memoryWrite']],
  [
    ['scheduleMode', 'intervalMinutes', 'jitterPercent', 'clockTimes', 'sleep'],
    ['scheduleEnabled', 'reflectionEnabled', 'reminisceEnabled'],
  ],
  [
    ['dailyJobs', 'jobCreates', 'jobUpdates', 'jobMode'],
    ['scheduleEnabled', 'reflectionEnabled'],
  ],
  [['reminisceDaily', 'reminisceCooldownMinutes', 'reminisceRepeatDays'], ['reminisceEnabled']],
  [
    [
      'sleep',
      'reminisceCooldownMinutes',
      'reminisceRepeatDays',
      'recallLimit',
      'recallChars',
      'summaryChars',
      'coreChars',
      'repeatMinutes',
    ],
    ['autoRecall'],
  ],
  [['graceDays', 'halfLives'], ['decayEnabled']],
  [['cleanDays'], ['autoClean']],
  [['backupKeep'], ['backupEnabled']],
];
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// Only local permissions and their limits; never copy activation, model endpoints or keys.
export function legacySettings(ctx, cfg) {
  if (!ctx.botDir) throw Error('无法找到旧版设置目录');
  const config = JSON.parse(readFileSync(resolve(ctx.botDir, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
  if (!object(config) || (config.worlds !== undefined && !object(config.worlds)))
    throw Error('World 设置格式无效');
  const old = config.worlds?.['shiyi-public'],
    current = config.worlds?.zhiyi;
  if ((old !== undefined && !object(old)) || (current !== undefined && !object(current)))
    throw Error('织忆设置格式无效');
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
  const fields = new Set(limits.flatMap(([keys]) => keys));
  fields.delete('scheduleMode');
  fields.delete('clockTimes');
  // When switching to clock mode, validate the time list first; when switching away, an empty list is valid.
  const scheduleFields =
    has('scheduleMode') && old.scheduleMode === 'clock'
      ? ['clockTimes', 'scheduleMode']
      : ['scheduleMode', 'clockTimes'];
  for (const key of [...scheduleFields, ...fields, 'logDays']) if (has(key)) apply(key);
  const blocked = new Set(
    limits.flatMap(([keys, flags]) => (keys.some((key) => skipped.has(key)) ? flags : []))
  );
  for (const key of boolKeys)
    if (has(key)) {
      if (old[key] === true && blocked.has(key)) skipped.add(key);
      else apply(key);
    }
  return { patch, next, skipped: [...skipped] };
}
