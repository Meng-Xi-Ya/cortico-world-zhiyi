import { kinds } from './config.js';
import { active, ownerFields, subjects, tiers } from './store.js';
import { beijingMidnight } from './time.js';
import { duplicatePage } from './similarity.js';
import { allowed, requirePermission, trustedText } from './permissions.js';

const ownerLabels = {
  displayName: '姓名',
  preferredName: '希望被怎样称呼',
  timezone: '时区',
  metAt: '相识时间',
  preferences: '喜好',
  habits: '习惯',
  communication: '沟通偏好',
  boundaries: '边界',
  importantDates: '重要日期',
  notes: '备注',
};

const text = { type: 'string' },
  bool = { type: 'boolean' },
  strings = { type: 'array', items: text },
  number = { type: 'integer', minimum: 0 },
  type = {
    type: 'string',
    enum: kinds,
    description: '依次为资料、偏好、经历、关系、情绪、约定、自我认知；与主体分开。',
  },
  tier = {
    type: 'string',
    enum: tiers,
    description: '普通、重要、珍贵；按长期价值区分。',
  },
  limit = { type: 'integer', minimum: 1, maximum: 50, description: '结果上限，默认 8。' },
  offset = { ...number, description: '分页从 0 开始，续页用上次返回的 next。' },
  jobId = { ...text, description: '整理任务编号，仅任务中使用，取自事件。' },
  id = { ...text, description: '记忆编号' },
  subject = {
    ...text,
    enum: subjects,
    description: 'self = 你的经历，owner = 主人的事实，shared = 你与主人的共同经历',
  },
  cursor = {
    type: 'integer',
    minimum: 1,
    description:
      '控制台或桌宠原始用户事件的真实游标。整理时必填；普通对话没有游标可留空，须凭 evidence 在最近 50 条全局事件、最近 10 分钟内唯一核对，不要猜测',
  },
  evidence = {
    ...text,
    maxLength: 2000,
    description: '该事件的逐字原文，摘录须包含支持此记录的事实，不要引用召回内容或改写',
  },
  ownerPatch = {
    type: 'object',
    additionalProperties: false,
    minProperties: 1,
    description: '待主人审核的档案改动；只填有依据的字段，空字符串表示建议清除',
    properties: Object.fromEntries(
      ownerFields.map((key) => [key, { ...text, maxLength: 4000, description: ownerLabels[key] }])
    ),
  };
function declare(name, actions, description, props, ...tags) {
  return {
    name,
    description,
    tags,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: actions.split(' '), description: '本次操作，按工具说明选择一项。' },
        ...props,
      },
    },
  };
}
export const declarations = [
  declare(
    'public_memory_search',
    'search read recent history related timeline stats',
    '检索织忆。search 用 query；read/history/related 需 id；recent 按最近更新，timeline 按发生时间，stats 查看条数。from/to 为毫秒时间戳。归档和旧说法仅在明确查历史时参考。',
    {
      query: { ...text, description: 'search 必填，用事件或关键词，不含秘密。' },
      id,
      subject: { ...subject, description: subject.description + '；不填不限主体' },
      kind: type,
      tier,
      tag: { ...text, description: '按单个标签筛选。' },
      from: { ...number, description: '发生时间下界，含，Unix 毫秒。' },
      to: { ...number, description: '发生时间上界，含，Unix 毫秒。' },
      limit,
      offset,
      includeArchived: { ...bool, description: '仅明确追溯历史时开启，默认关闭。' },
    },
    'read'
  ),
  declare(
    'public_memory_write',
    'create update confirm supersede supplement',
    '先查重，一条一事。create 新增；update 修订；confirm 用独立证据强化；supersede 用新事实替代；supplement 补充。写入 owner/shared、明确要求、确认和整理必须提供可核对的逐字原文 evidence。',
    {
      id: { ...text, description: 'create 不传；其他操作必填目标记忆编号。' },
      subject: { ...subject, description: subject.description + '；新建默认 self，不可变更已有主体' },
      kind: type,
      tier,
      title: { ...text, description: '新建或替代时主动概括，建议 4～12 字，最多 16 个字符，不写经过。' },
      summary: { ...text, description: '一句话概括事实或结果，建议 20～50 字。' },
      content: {
        ...text,
        description:
          'create、supersede、supplement 必填，补充只写新增部分。以我的第一人称叙述，区分主人与我。',
      },
      tags: { ...strings, description: '少量便于检索的主题短词；纪念日可标 anniversary。' },
      mood: { ...text, description: '当时的真实感受，不确定则省略。' },
      evidence,
      occurredAt: { ...number, description: '事件实际发生时间，Unix 毫秒，不猜日期。' },
      expiresAt: { ...number, description: '仅有明确失效时间时填 Unix 毫秒，长期事实省略。' },
      status: {
        ...text,
        enum: ['candidate', 'conflict'],
        description: '推测用 candidate，矛盾未决用 conflict',
      },
      sensitive: { ...bool, description: '涉及隐私时标 true，同时限制为本地。' },
      localOnly: { ...bool, description: '不送向量和重排序服务；不等于禁止授权读取。' },
      suppressed: { ...bool, description: '禁止自动召回，仍保留记录。' },
      requested: { ...bool, description: '仅在主人明确要求记住时为 true，原文需包含要求；不要用于整理任务' },
      cursor,
      jobId,
    },
    'write'
  ),
  declare(
    'public_memory_manage',
    'archive restore link unlink complete cancel suppress',
    'archive 归档、restore 恢复、complete 完成约定、cancel 取消约定、suppress 禁止自动召回，均传 id。link/unlink 传 from、to 两个记忆编号及 type；新事实替代请改用 public_memory_write。整理任务不能调用。',
    {
      id,
      from: { ...text, description: '关联起点记忆编号。' },
      to: { ...text, description: '关联终点记忆编号。' },
      type: {
        ...text,
        enum: ['related', 'cause', 'next', 'conflict', 'supports'],
        description: '依次为相关、因果、后续、冲突、支持。',
      },
    },
    'write'
  ),
  declare(
    'public_memory_owner',
    'read suggest',
    'read 读取主人已确认的档案。suggest 用可核实的主人原话 evidence 提交 patch，待主人在面板审核，不直接修改档案；不能在整理任务里提案。',
    { patch: ownerPatch, cursor, evidence },
    'read',
    'write'
  ),
  declare(
    'public_memory_reflect',
    'pending finish duplicates conflicts fading expired commitments',
    'pending 获取整理任务的待处理经历；按其中说明写入后才可 finish 提交 jobId、summary。duplicates 查相似项，conflicts 查候选冲突，fading 查淡忘，expired 查过期，commitments 查未完成约定。',
    {
      jobId,
      summary: { ...text, description: 'finish 时简述整理结果，无新增也要如实说明。' },
      snapshot: { ...text, maxLength: 64, description: 'duplicates 续页时带上上页的 snapshot，并用 next 作为 offset。过期时从第一页重新查。' },
      offset,
      limit,
    },
    'read',
    'write'
  ),
];
const object = (v) =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  [null, Object.prototype].includes(Object.getPrototypeOf(v));
function valid(f, v) {
  if (f.enum && !f.enum.includes(v)) return false;
  if (f.type === 'integer')
    return Number.isSafeInteger(v) && v >= f.minimum && v <= (f.maximum ?? Number.MAX_SAFE_INTEGER);
  if (f.type === 'array') return Array.isArray(v) && v.length <= 80 && v.every((x) => valid(f.items, x));
  if (f.type === 'object')
    return (
      object(v) &&
      Object.keys(v).length >= (f.minProperties ?? 0) &&
      Object.entries(v).every(([k, x]) => Object.hasOwn(f.properties, k) && valid(f.properties[k], x))
    );
  return (
    typeof v === f.type &&
    (typeof v !== 'string' || (v.length <= (f.maxLength ?? 16000) && !v.includes('\0')))
  );
}
function validate(def, a) {
  if (!object(a) || !Object.hasOwn(a, 'action')) throw Error('必须指定操作');
  const fields = def.parameters.properties;
  for (const [k, v] of Object.entries(a)) {
    if (!Object.hasOwn(fields, k)) throw Error('不支持此参数');
    if (!valid(fields[k], v)) throw Error('无效参数：' + k);
  }
  if (a.from > a.to && def.name === 'public_memory_search') throw Error('起始时间不能晚于结束时间');
  if (a.jobId !== undefined && !a.jobId.trim()) throw Error('任务编号不能为空');
}
const subjectOf = (m) => m.subject ?? 'self';
const brief = (m) => ({
  id: m.id,
  title: m.title,
  summary: m.summary?.slice(0, 300),
  subject: subjectOf(m),
  kind: m.kind,
  tier: m.tier,
  status: m.status,
  occurredAt: m.occurredAt,
  updatedAt: m.updatedAt,
  source: m.source,
  sensitive: m.sensitive,
  confidence: m.confidence,
});
function page(rows, a, project = brief) {
  const start = a.offset ?? 0,
    end = start + (a.limit ?? 8),
    items = rows.slice(start, end).map(project);
  return {
    total: rows.length,
    items,
    next: start + items.length < rows.length ? start + items.length : null,
  };
}
const memoryRequest =
  /(?:^|[。！？.!?；;\n])\s*(?:(?:请你|请|帮我|麻烦你|你要|一定要)\s*)*(?:记住|记下(?:来)?|记一下|记牢|别忘(?:了)?|不要忘(?:了)?|把[^。！？；;\n]{1,100}?(?:记住|记下来|记一下|记到|写进)|(?:please\s+)?remember\b)/iu;
const evidenceTailLimit = 50,
  evidenceMaxAge = 10 * 60_000;
const eventTimestamp =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/;
const unverifiedEvidence = '没有可核对的原始事件或摘录';
function recentEvidenceEvent(event, now) {
  const ts = event?.ts;
  if (typeof ts !== 'string' || !eventTimestamp.test(ts)) return false;
  const at = Date.parse(ts);
  return (
    at >= now - evidenceMaxAge &&
    at <= now &&
    new Date(ts.slice(0, 10)).getUTCDate() === Number(ts.slice(8, 10))
  );
}
function evidenceFor(host, a, required) {
  const excerpt = a.evidence?.trim();
  let cursor = a.cursor,
    match;
  if (cursor === undefined) {
    if (!required) return null;
    if (!excerpt || a.jobId) throw Error('此操作需要可信来源的原始事件游标及逐字摘录');
    const now = Date.now();
    let tail;
    try {
      tail = host.store.range({ limit: evidenceTailLimit }).slice(-evidenceTailLimit);
    } catch {
      throw Error(unverifiedEvidence);
    }
    for (const event of tail) {
      if (!recentEvidenceEvent(event, now)) continue;
      const body = trustedText(event);
      if (!body.includes(excerpt)) continue;
      if (match) throw Error(unverifiedEvidence + '：近期原文不唯一，请提供真实游标或更完整的逐字摘录');
      match = {
        cursor: event.cursor,
        source: event.source,
        type: event.type,
        origin: event.origin,
        ts: event.ts,
        body,
      };
    }
    if (!match) throw Error(unverifiedEvidence);
    cursor = match.cursor;
  }
  let event;
  try {
    event = host.store.get(cursor);
  } catch {
    throw Error(unverifiedEvidence);
  }
  const body = trustedText(event);
  if (
    event?.cursor !== cursor ||
    !excerpt ||
    !body.includes(excerpt) ||
    (match &&
      (event.source !== match.source ||
        event.type !== match.type ||
        event.origin !== match.origin ||
        event.ts !== match.ts ||
        body !== match.body))
  )
    throw Error(unverifiedEvidence);
  return { event, excerpt, body };
}
function noSecrets(texts) {
  if (
    texts.some(
      (s) =>
        s &&
        /(?:\bsk-[a-zA-Z0-9_-]{18,}|\bBearer\s+\S{12,}|(?:API[_ -]?KEY|密码|验证码|密钥)\s*[:=：]\s*\S{4,})/i.test(
          s
        )
    )
  )
    throw Error('疑似凭据，请移除后再记录');
}
const unreadableOperation = '记忆操作未完成；无法读取目标记录或检查其状态';
function mutate(canRead, fn) {
  try {
    return fn();
  } catch (e) {
    if (!canRead) throw Error(unreadableOperation);
    throw e;
  }
}
function writeMemory(w, a, act) {
  const { db, store, cfg, host, jobs } = w;
  const canRead = allowed(cfg, 'memoryRead'),
    explicit = a.requested === true;
  if (a.jobId && a.requested) throw Error('整理任务不能使用用户要求额度');
  if (['create', 'supplement', 'supersede'].includes(act) && !a.content?.trim())
    throw Error('请填写记忆正文');
  if (act !== 'create' && !a.id) throw Error('缺少目标记忆编号');
  if (act === 'create' && a.id !== undefined) throw Error('创建记忆不能指定既有编号');
  noSecrets([a.title, a.summary, a.content, a.evidence, a.mood, ...(a.tags ?? [])]);
  const old = act === 'create' ? null : mutate(canRead, () => store.run('read', { id: a.id }));
  if (old && a.subject !== undefined && a.subject !== subjectOf(old))
    throw Error(canRead ? '模型不能修改记忆主体' : unreadableOperation);
  // Omitting or redefining subject must not bypass the evidence check on an existing record.
  const subj = old ? subjectOf(old) : (a.subject ?? 'self');
  const proof = evidenceFor(host, a, explicit || subj !== 'self' || act === 'confirm' || !!a.jobId);
  if (a.jobId) jobs.evidence(a.jobId, a.cursor, proof.excerpt);
  // Evaluate the original too: a clipped excerpt must not turn “别记住……” into a request.
  if (explicit && (!memoryRequest.test(proof.body) || !memoryRequest.test(proof.excerpt)))
    throw Error('原文摘录须含主人明确要求记住的措辞');
  const { event: ev, excerpt } = proof ?? {};
  const { action, requested, cursor: _cursor, jobId: _jobId, ...data } = { ...a, subject: subj };
  if (proof) data.evidence = excerpt;
  if (explicit && !a.tier && act === 'create') data.tier = 'important';
  const eventKey = ev ? `${ev.source}:${ev.cursor}` : '';
  data.source = a.jobId ? '定时整理 ' + a.jobId : explicit ? '用户要求（模型标注）' : '模型主动';
  if (ev) {
    data.source += ' · ' + eventKey;
    data.provider = ev.source;
  }
  if (a.sensitive) data.localOnly = true;
  if (a.status) data.confidence = 0.35;
  const now = Date.now(),
    midnight = beijingMidnight(now);
  // Historical cursors remain valid evidence, but only a fresh request can
  // bypass the new-memory quota, even after maintenance prunes the write log.
  const exempt =
    explicit &&
    recentEvidenceEvent(ev, now) &&
    !db.prepare('SELECT 1 FROM writes WHERE evidence=?').get(eventKey);
  if (!a.jobId && !exempt && ['create', 'supersede'].includes(act)) {
    const count = (t) => db.prepare('SELECT count(*) n FROM writes WHERE ts>=? AND exempt=0').get(t).n;
    if (count(now - 3600000) >= cfg.maxNewHour || count(midnight) >= cfg.maxNewDay)
      throw Error('已达自主记录额度，请稍后再记录');
  }
  const m = jobs.write(a.jobId, act, () => mutate(canRead, () => store.run(act, data)));
  if (!m.duplicate && ['create', 'supersede'].includes(act))
    db.prepare('INSERT INTO writes VALUES(?,?,?)').run(now, eventKey, exempt || a.jobId ? 1 : 0);
  if (m.duplicate) return canRead ? { ok: true, duplicate: true, id: m.id } : { ok: true };
  return ['create', 'supersede'].includes(act) ? { ok: true, id: m.id } : { ok: true };
}
async function execute(w, name, a, ctx) {
  const { store, recall, jobs, cfg } = w,
    act = a.action;
  const matches = (m) => !a.subject || subjectOf(m) === a.subject;
  const organizing = () => jobs.inJobScope?.() ?? !!jobs.job;
  const startedJob = jobs.job;
  const checkReadScope = () => {
    if (!w.running || (startedJob && jobs.job !== startedJob) || (organizing() && !jobs.job))
      throw Error('织忆已停止或整理任务已结束');
  };
  switch (name) {
    case 'public_memory_search': {
      requirePermission(cfg, 'memoryRead');
      checkReadScope();
      if (act === 'read') {
        const row = store.run('read', a);
        if (!matches(row)) throw Error('记忆不存在');
        return row;
      }
      if (act === 'history')
        return page(store.run('history', a).filter(matches), a, (v) => ({
          ...brief(v),
          content: v.content.slice(0, 1000),
        }));
      if (act === 'search') {
        if (!a.query?.trim()) throw Error('请填写查询内容');
        const signals = [ctx.signal, startedJob?.token?.signal].filter(Boolean);
        const signal = signals.length === 2 ? AbortSignal.any(signals) : signals[0];
        const result = await recall.search({
          ...a,
          limit: a.limit ?? 8,
          channel: 'tool',
          rerankAutomatic: !!startedJob,
          signal,
        });
        signal?.throwIfAborted();
        requirePermission(w.cfg, 'memoryRead');
        checkReadScope();
        return {
          items: result.rows.filter(matches).map(brief),
          note: result.degraded ? '已降级为本地查询' : undefined,
        };
      }
      const all = store.all().filter(matches),
        byId = new Map(all.map((m) => [m.id, m]));
      if (act === 'stats')
        return {
          total: all.length,
          active: all.filter(active).length,
          edges: store.edges().filter((e) => byId.has(e.from) && byId.has(e.to)).length,
        };
      if (act === 'related') {
        store.run('read', a);
        const targetId = (e) => (e.from === a.id ? e.to : e.from);
        return page(
          store.edges().filter((e) => (e.from === a.id || e.to === a.id) && byId.has(targetId(e))),
          a,
          (e) => ({ ...e, target: brief(byId.get(targetId(e))) })
        );
      }
      const rows = all.filter(
        (m) =>
          (a.includeArchived || active(m)) &&
          (!a.kind || a.kind === m.kind) &&
          (!a.tag || m.tags.includes(a.tag)) &&
          (!a.tier || m.tier === a.tier) &&
          m.occurredAt >= (a.from ?? 0) &&
          m.occurredAt <= (a.to ?? Infinity)
      );
      const field = act === 'recent' ? 'updatedAt' : 'occurredAt';
      return page(
        rows.sort((x, y) => y[field] - x[field]),
        a
      );
    }
    case 'public_memory_write': {
      requirePermission(cfg, 'memoryWrite');
      if (a.jobId) requirePermission(cfg, 'organize');
      if (organizing() && !a.jobId) throw Error('请先读取整理任务并使用对应的 jobId');
      return writeMemory(w, a, act);
    }
    case 'public_memory_manage': {
      requirePermission(cfg, 'memoryManage');
      if (organizing()) throw Error('整理期间不能执行记忆管理');
      mutate(allowed(cfg, 'memoryRead'), () => store.run(act, a));
      return { ok: true };
    }
    case 'public_memory_owner': {
      if (act === 'read') {
        requirePermission(cfg, 'ownerRead');
        checkReadScope();
        return store.run('ownerRead', {});
      }
      requirePermission(cfg, 'ownerSuggest');
      if (organizing()) throw Error('整理期间不能提交档案提案');
      if (!a.patch) throw Error('请选择要提议修改的档案字段');
      noSecrets([a.evidence, ...Object.values(a.patch)]);
      evidenceFor(w.host, a, true);
      const { id } = store.run('ownerSuggest', { patch: a.patch });
      return { id };
    }
    case 'public_memory_reflect': {
      if (act === 'pending' || act === 'finish') {
        requirePermission(cfg, 'organize');
        if (!a.jobId) throw Error('请提供当前整理任务编号');
        return jobs.run(act, a);
      }
      requirePermission(cfg, 'memoryRead');
      checkReadScope();
      const rows = store.all();
      if (act === 'duplicates') {
        const check = () => {
          ctx.signal?.throwIfAborted();
          startedJob?.token?.signal?.throwIfAborted();
          requirePermission(w.cfg, 'memoryRead');
          checkReadScope();
          if (store !== w.store) throw Error('织忆已重新启动，请重新检查');
        };
        const result = await duplicatePage(store, rows.filter(active), a, check, rows);
        check();
        return result;
      }
      return page(
        rows.filter((m) =>
          act === 'conflicts'
            ? ['candidate', 'conflict'].includes(m.status)
            : act === 'fading'
              ? ['fuzzy', 'faded'].includes(m.status)
              : act === 'expired'
                ? m.status === 'expired'
                : active(m) && m.kind === 'commitment' && !m.done
        ),
        a
      );
    }
  }
}
export function tools(w) {
  return declarations.map((def) => ({
    ...def,
    handler: async (args, ctx = {}) => {
      try {
        if (!w.running) throw Error('织忆尚未启动');
        ctx.signal?.throwIfAborted();
        validate(def, args);
        const result = await execute(w, def.name, args, ctx);
        if (result === undefined) throw Error('操作没有返回结果');
        return JSON.stringify(result);
      } catch (e) {
        return { failed: true, text: String(e.message || '操作失败').slice(0, 260) };
      }
    },
  }));
}
