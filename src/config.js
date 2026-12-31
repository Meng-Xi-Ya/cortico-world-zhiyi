export const KEY = 'ZHIYI_EMBED_API_KEY';
export const RERANK_KEY = 'ZHIYI_RERANK_API_KEY';
export const kinds = ['profile', 'preference', 'experience', 'relationship', 'emotion', 'commitment', 'self'];

// The host merges this object before create(), even for older deployments. Do not prefill feature settings here.
export function hostDefaults() {
  return { enabled: false };
}

export function legacyDefaults() {
  return {
    enabled: false,
    scheduleEnabled: false,
    jobLinkRemote: false,
    reminderEnabled: false,
    scheduleMode: 'random',
    intervalMinutes: 180,
    jitterPercent: 20,
    clockTimes: '08:00,12:00,18:00,23:00',
    sleep: '',
    dailyJobs: 8,
    jobCreates: 8,
    jobUpdates: 8,
    jobLinks: 3,
    jobMode: 'auto',
    reflectionEnabled: false,
    dailyReflectionEnabled: false,
    reflectionTime: '22:00',
    reflectionCreates: 2,
    reminisceEnabled: false,
    reminisceDaily: 1,
    reminisceContext: false,
    reminisceEmotion: false,
    reminisceAnniversary: false,
    reminisceCommitments: false,
    reminisceCooldownMinutes: 180,
    reminisceRepeatDays: 30,
    memoryRead: false,
    memoryWrite: false,
    memoryManage: false,
    ownerRead: false,
    ownerSuggest: false,
    maxNewHour: 6,
    maxNewDay: 20,
    decayEnabled: false,
    graceDays: 14,
    autoClean: false,
    cleanDays: 365,
    halfLives: {
      profile: 60,
      preference: 30,
      experience: 10,
      relationship: 60,
      emotion: 14,
      commitment: 10,
      self: 21,
    },
    autoRecall: false,
    recallLimit: 8,
    recallChars: 2400,
    summaryChars: 300,
    coreChars: 800,
    repeatMinutes: 15,
    logDays: 30,
    embeddingEnabled: false,
    provider: 'openai',
    baseUrl: '',
    model: '',
    timeoutMs: 5000,
    dailyRequests: 200,
    batchSize: 16,
    concurrency: 2,
    autoIndex: false,
    rerankEnabled: false,
    rerankUrl: '',
    rerankModel: '',
    rerankCandidates: 30,
    rerankLimit: 5,
    rerankTimeoutMs: 2000,
    backupEnabled: false,
    backupKeep: 7,
  };
}

export function defaults() {
  return {
    ...legacyDefaults(),
    memoryRead: true,
    memoryWrite: true,
    memoryManage: true,
    reminderEnabled: true,
    halfLives: {
      profile: 180,
      preference: 60,
      experience: 30,
      relationship: 120,
      emotion: 21,
      commitment: 90,
      self: 60,
    },
  };
}

export const bounds = {
  intervalMinutes: [1, 10080],
  jitterPercent: [0, 90],
  dailyJobs: [1, 100],
  jobCreates: [1, 100],
  jobUpdates: [1, 100],
  jobLinks: [1, 3],
  reflectionCreates: [1, 2],
  reminisceDaily: [1, 24],
  reminisceCooldownMinutes: [0, 10080],
  reminisceRepeatDays: [0, 3650],
  maxNewHour: [1, 1000],
  maxNewDay: [1, 10000],
  graceDays: [0, 3650],
  cleanDays: [1, 36500],
  recallLimit: [1, 50],
  recallChars: [100, 16000],
  summaryChars: [20, 2000],
  coreChars: [0, 8000],
  repeatMinutes: [0, 1440],
  logDays: [1, 3650],
  timeoutMs: [100, 60000],
  dailyRequests: [1, 100000],
  batchSize: [1, 128],
  concurrency: [1, 8],
  backupKeep: [1, 100],
  rerankCandidates: [2, 100],
  rerankLimit: [1, 50],
  rerankTimeoutMs: [100, 60000],
};
const options = {
  scheduleMode: ['fixed', 'random', 'clock'],
  jobMode: ['auto', 'cognition', 'main', 'manual'],
  provider: ['openai', 'ollama'],
};
// If a saved limit is unusable, do not inherit its enable flag with a potentially broader limit.
export const guardedLimits = [
  [['maxNewHour', 'maxNewDay'], ['memoryWrite']],
  [
    ['scheduleMode', 'intervalMinutes', 'jitterPercent', 'clockTimes', 'sleep'],
    ['scheduleEnabled', 'reflectionEnabled', 'reminisceEnabled'],
  ],
  [
    ['dailyJobs', 'jobCreates', 'jobUpdates', 'jobLinks', 'jobMode'],
    ['scheduleEnabled', 'reflectionEnabled'],
  ],
  [['reflectionTime', 'reflectionCreates', 'sleep'], ['dailyReflectionEnabled']],
  [['reminisceDaily', 'reminisceCooldownMinutes', 'reminisceRepeatDays'], ['reminisceEnabled']],
  [
    ['sleep', 'reminisceCooldownMinutes', 'reminisceRepeatDays', 'recallLimit', 'recallChars', 'summaryChars',
      'coreChars', 'repeatMinutes'],
    ['autoRecall'],
  ],
  [['graceDays', 'halfLives'], ['decayEnabled']],
  [['cleanDays'], ['autoClean']],
  [['backupKeep'], ['backupEnabled']],
];
const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const validInt = (n, [lo, hi]) => Number.isSafeInteger(n) && n >= lo && n <= hi;

// Only loopback endpoints may use cleartext. Credentials never belong in the URL.
export function endpoint(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw Error('请填写完整的语义接口地址');
  }
  if (url.username || url.password || url.search || url.hash || !['https:', 'http:'].includes(url.protocol))
    throw Error('接口地址不能带凭据、查询参数或片段');
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw Error('非本机接口必须使用 HTTPS');
  return url.href.replace(/\/+$/, '');
}

export function rerankEndpointUrl(raw) {
  try {
    if (!/^https?:\/\//iu.test(raw) || /[\s?#]/u.test(raw)) throw Error();
    endpoint(raw);
    return new URL(raw).href;
  } catch {
    throw Error('请填写完整精排接口地址，非本机须用 HTTPS，不能带凭据、查询参数或片段');
  }
}
export function validate(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('设置格式错误');
  const schema = defaults(),
    next = { ...current };
  for (const [k, value] of Object.entries(patch)) {
    if (!Object.hasOwn(schema, k) || k === 'enabled') throw Error('不支持的设置字段');
    if (k === 'halfLives') {
      if (!value || Array.isArray(value) || typeof value !== 'object') throw Error('半衰期格式错误');
      for (const [kind, n] of Object.entries(value))
        if (!kinds.includes(kind) || !validInt(n, [1, 3650])) throw Error('半衰期须为 1～3650 天');
      next.halfLives = { ...current.halfLives, ...value };
      continue;
    }
    if (typeof value !== typeof schema[k]) throw Error(`设置类型无效：${k}`);
    if (bounds[k] && !validInt(value, bounds[k])) throw Error(`${k} 须为 ${bounds[k].join('～')} 的整数`);
    if (options[k] && !options[k].includes(value)) throw Error('请重新选择模式');
    if (typeof value === 'string' && (value.length > 512 || /[\x00-\x1f\x7f]/.test(value)))
      throw Error('设置含有非法字符或过长');
    next[k] = typeof value === 'string' ? value.trim() : value;
  }
  if (next.baseUrl) next.baseUrl = endpoint(next.baseUrl);
  if (next.rerankUrl) next.rerankUrl = rerankEndpointUrl(next.rerankUrl);
  if (/\s/.test(next.rerankModel) || next.rerankModel.length > 200)
    throw Error('精排模型名不能包含空白，最长 200 个字符');
  if (next.rerankEnabled && (!next.rerankUrl || !next.rerankModel))
    throw Error('请先填写精排完整接口地址和模型名');
  if (/\s/.test(next.model) || next.model.length > 200) throw Error('模型名不能包含空白，最长 200 个字符');
  if (next.embeddingEnabled && (!next.baseUrl || !next.model))
    throw Error('请先填写接口地址和模型名，再开启语义检索');
  if (!time.test(next.reflectionTime)) throw Error('每日反思时刻格式示例：22:00');
  const times = next.clockTimes.split(/[,，]/).map((s) => s.trim());
  if (
    (next.scheduleMode === 'clock' || next.clockTimes) &&
    (times.length > 48 || !times.every((t) => time.test(t)))
  )
    throw Error('定时时刻格式示例：08:00,20:00');
  next.clockTimes = [...new Set(times)].sort().join(',');
  if (next.sleep) {
    const pair = next.sleep.split(/[~～]/).map((s) => s.trim());
    if (pair.length !== 2 || !pair.every((t) => time.test(t)) || pair[0] === pair[1])
      throw Error('休眠区间格式示例：00:00~07:00，留空关闭');
    next.sleep = pair.join('~');
  }
  return next;
}

// A saved deployment can predate fields or contain a malformed value. Recover independent values without
// defaulting a whole section to new-install permissions or discarding other valid half-life choices.
export function normalizeConfig(input) {
  const base = legacyDefaults();
  delete base.enabled;
  let cfg = base;
  const skipped = new Set();
  const apply = (key, value) => {
    try {
      cfg = validate(cfg, { [key]: value });
    } catch {
      skipped.add(key);
    }
  };
  const keys = Object.keys(base).sort((a, b) =>
    Number(typeof base[a] === 'boolean') - Number(typeof base[b] === 'boolean')
  );
  for (const key of keys) {
    if (!Object.hasOwn(input ?? {}, key) || input[key] === undefined) continue;
    const value = input[key];
    if (key === 'halfLives' && value && typeof value === 'object' && !Array.isArray(value)) {
      for (const kind of kinds) if (Object.hasOwn(value, kind)) apply(key, { [kind]: value[kind] });
    } else if (key !== 'scheduleMode') apply(key, value);
    else {
      // An empty clock list is valid off clock mode; when switching to it, validate the list first.
      if (value === 'clock' && input.clockTimes !== undefined) apply('clockTimes', input.clockTimes);
      apply(key, value);
    }
  }
  for (const [limits, flags] of guardedLimits) {
    if (!limits.some((key) => skipped.has(key))) continue;
    for (const key of flags) {
      if (cfg[key]) skipped.add(key);
      cfg[key] = false;
    }
  }
  return { cfg, skipped: [...skipped] };
}

export function configOf(input) {
  return normalizeConfig(input).cfg;
}
