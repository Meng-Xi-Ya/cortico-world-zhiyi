import { createHash, createHmac, randomBytes } from 'node:crypto';
import { endpoint } from './config.js';
import { allowed } from './permissions.js';
import { RerankFault, rerankEndpoint, sameRerankConfig, requestScores, reorder } from './rerank.js';
import { subjects } from './store.js';
import { DAY, BEIJING_OFFSET as OFFSET, beijingDateString, beijingMidnight } from './time.js';

const hash = (text) => createHash('sha256').update(text).digest('hex');
const clean = (v) =>
  String(v ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .trim();
const clip = (s, n) => Array.from(String(s)).slice(0, n).join('');
const active = (m) => m.status === 'active' || m.status === 'fuzzy';
const indexable = (m) => active(m) && !m.localOnly && !m.sensitive && !m.suppressed;
const input = (m) => clip(m.title + '\n' + m.summary, 1200);
const fingerprint = (c) => hash(JSON.stringify([c.provider, c.baseUrl, c.model]));
const abort = (signal) => signal?.throwIfAborted();
function cancellable(signal, call) {
  abort(signal);
  let listener;
  const interrupted = new Promise((_, reject) => {
    listener = () => reject(signal.reason);
    signal.addEventListener('abort', listener, { once: true });
  });
  let operation;
  try {
    operation = call();
  } catch (e) {
    operation = Promise.reject(e);
  }
  return Promise.race([interrupted, operation]).finally(() => signal.removeEventListener('abort', listener));
}
const stopWords = new Set(
  '什么 时候 为什么 怎么 哪些 哪个 那个 这些 这个 我们 你们 他们 现在 还有 一下 还是 不是 怎么样 可以 记得 记住 之前 有关 相关 说过 知道 告诉 请问 帮我 关于 以前 事情 一起 过去 最近 今天 昨天 前天 的 你 我 他 她 它 在 是 有 不 了 吗 吧 呢 和 也'.split(
    ' '
  )
);
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

const recent = (m, now, cfg) =>
  (cfg.repeatMinutes ?? 15) > 0 && !!m.lastRecall && m.lastRecall > now - (cfg.repeatMinutes ?? 15) * 60_000;
export function eligibleForProactive(m, now, cfg) {
  return (
    indexable(m) &&
    !(m.kind === 'commitment' && m.done) &&
    !(m.expiresAt && m.expiresAt <= now) &&
    !recent(m, now, cfg)
  );
}

// FTS5 trigram cannot match terms shorter than three characters. Keep literal
// matching for those words, tags and separately stored summaries.
function parseQuery(raw, now) {
  const q = clean(raw);
  const match = /(今天|昨天|前天|上周|本周|上个月|上月|这个月|本月|去年|今年)/.exec(q);
  let interval;
  if (match) {
    const start = beijingMidnight(now);
    const word = match[1],
      diff = ['今天', '昨天', '前天'].indexOf(word);
    if (diff >= 0) interval = [start - diff * DAY, start + (1 - diff) * DAY];
    else if (word.endsWith('周')) {
      const monday =
        start - (((new Date(start + OFFSET).getUTCDay() + 6) % 7) + (word === '上周' ? 7 : 0)) * DAY;
      interval = [monday, monday + 7 * DAY];
    } else {
      const [y, m] = beijingDateString(now).split('-').map(Number);
      const year = word.endsWith('年'),
        month = year ? 0 : m - (word.startsWith('上') ? 2 : 1);
      const left = y - (word === '去年' ? 1 : 0);
      interval = [Date.UTC(left, month, 1) - OFFSET, Date.UTC(left, month + (year ? 12 : 1), 1) - OFFSET];
    }
  }
  const phrase = clean(q.replace(match?.[0] ?? '', '').replace(/[。？！?!]+$/u, ''));
  const tokens = new Set();
  for (const item of segmenter.segment(phrase)) {
    if (!item.isWordLike || stopWords.has(item.segment)) continue;
    if (item.segment.length >= 2 || item.segment === phrase) tokens.add(item.segment);
    if (tokens.size >= 32) break;
  }
  return { q, phrase, tokens: [...tokens], interval };
}

export const hasProactiveModes = (cfg) =>
  ['reminisceContext', 'reminisceEmotion', 'reminisceAnniversary', 'reminisceCommitments'].some(
    (k) => cfg[k] === true
  );
const anniversaryTag = (m) => (m.tags ?? []).some((t) => ['纪念日', 'anniversary'].includes(clean(t)));
const quietCue =
  /(?:别|不要|不用|不想|不愿)(?:(?:再|主动|现在|今天|跟我|向我|帮我|对我)\s*){0,3}(?:打扰|提起|提到|提醒|聊|讨论|回忆|回顾|想起)|(?:don['’]t|do not|please stop)\s+(?:bring(?:ing)? up|mention|disturb|remind)/iu;
const distressCue =
  /(?:难过|心情低落|伤心|悲伤|崩溃|抑郁|焦虑|恐慌|自残|自杀|想死|害怕|很累|痛苦|创伤|绝望|不(?:太|大|是很|怎么)?(?:开心|高兴|快乐|兴奋|放松|期待)|没劲|不安|紧张|\b(?:sad|depressed|anxious|panic|suicidal|trauma|upset|unhappy|scared|not happy)\b)/iu;
export function suppressProactiveForText(query) {
  const q = clean(query);
  return quietCue.test(q) || distressCue.test(q);
}

const moodWords = [
  ['开心', '高兴', '快乐', '喜悦', '愉快', 'happy', 'joy'],
  ['兴奋', '期待', '激动', 'excited', 'excited for', 'looking forward'],
  ['放松', '平静', '轻松', 'relaxed', 'calm'],
];
const directMood =
  /(?:^|[。！？!?，、,；;\n])\s*(?:(?:今天|现在|此刻)\s*)?我(?:(?:的心情|心情|今天|此刻|现在|感觉|觉得|有点|有些|特别|非常|真的|挺|很|好|太|是)\s*){0,8}(开心|高兴|快乐|喜悦|愉快|兴奋|期待|激动|放松|平静|轻松)(?=$|[了的啊呀！!。？，,；;\s极])/u;
const directEnglishMood =
  /(?:^|[.!?,;\n])\s*i(?:\s+(?:am|feel)|['’]m)\s+(?:(?:really|very|quite|so)\s+){0,4}(happy|joy|excited|looking forward|relaxed|calm)\b/iu;

function expressedMood(query) {
  const label = directMood.exec(query)?.[1] ?? directEnglishMood.exec(query)?.[1];
  return label ? moodWords.find((words) => words.includes(label)) : undefined;
}

function sameAnniversary(m, now) {
  const date = new Date(m.occurredAt + OFFSET),
    today = new Date(now + OFFSET);
  return (
    m.occurredAt > 0 &&
    date.getUTCFullYear() < today.getUTCFullYear() &&
    date.getUTCMonth() === today.getUTCMonth() &&
    date.getUTCDate() === today.getUTCDate()
  );
}

function contextScore(m, parsed, now) {
  const { phrase, tokens } = parsed;
  if (!tokens.length) return 0;
  const title = clean(m.title),
    tags = (m.tags ?? [])
      .map(clean)
      .filter((t) => !stopWords.has(t) && !['纪念日', 'anniversary'].includes(t));
  if (phrase === title || tags.includes(phrase)) return 1.2;
  const strongText = [title, ...tags].join('；');
  if (!tokens.some((t) => strongText.includes(t))) return 0;
  const strong = new Set(parseQuery(strongText, now).tokens);
  const weak = new Set(parseQuery(clip(m.summary ?? '', 600), now).tokens);
  const matches = tokens.filter((t) => strong.has(t) || weak.has(t));
  const distinct = matches.filter((t) => strong.has(t));
  if (matches.length >= 2 && distinct.length && matches.length * 2 >= tokens.length)
    return 0.7 + Math.min(0.35, 0.07 * distinct.length);
  // A single distinctive title/tag term is sufficient only as the whole query.
  if (
    tokens.length === 1 &&
    distinct.length &&
    (/\p{Script=Han}/u.test(tokens[0]) ? tokens[0].length >= 3 : tokens[0].length >= 5)
  )
    return 0.72;
  return 0;
}

function proactiveLane(m, now, cfg, enhanced) {
  if (!eligibleForProactive(m, now, cfg)) return null;
  const marked = anniversaryTag(m);
  if (!enhanced)
    return m.kind !== 'emotion' && m.kind !== 'commitment' && !marked && m.createdAt < now - DAY
      ? 'past'
      : null;
  if (m.kind === 'commitment') return cfg.reminisceCommitments === true ? 'commitment' : null;
  if (m.kind === 'emotion')
    return cfg.reminisceEmotion === true && moodWords.some((words) => words.includes(clean(m.mood)))
      ? 'emotion'
      : null;
  if (marked && cfg.reminisceAnniversary === true && sameAnniversary(m, now)) return 'anniversary';
  return cfg.reminisceContext === true && !marked ? 'context' : null;
}

export const hasProactiveCandidate = (m, now, cfg) => !!proactiveLane(m, now, cfg, hasProactiveModes(cfg));

// Proactive ranking is purely local: no embeddings, content, owner profile, or edges.
// A kind switch opts in to that lane, not to random fallback on unmatched messages.
export function pickProactive(rows, { query = '', now, cfg, random = Math.random, repeated = () => false }) {
  const q = clean(clip(query, 512));
  if (suppressProactiveForText(q)) return null;
  const enhanced = hasProactiveModes(cfg),
    parsed = q ? parseQuery(q, now) : null;
  const mood = cfg.reminisceEmotion === true && q ? expressedMood(q) : null;
  const commitmentCue = /(?:约定|承诺|约好|说好的|待办|\b(?:promis(?:e|es|ed)|commitments?|todo)\b)/iu.test(
    q
  );
  const candidates = [];
  for (const m of rows) {
    const kind = proactiveLane(m, now, cfg, enhanced);
    if (!kind || repeated(m.id)) continue;
    if (kind === 'past') {
      candidates.push({ id: m.id, kind });
      continue;
    }
    const lexical =
      parsed && (kind === 'context' || kind === 'commitment' || kind === 'emotion')
        ? contextScore(m, parsed, now)
        : 0;
    let score;
    if (kind === 'anniversary') score = 4;
    else if (kind === 'commitment') {
      if (!commitmentCue && !lexical) continue;
      score = 2 + lexical;
    } else if (kind === 'emotion') {
      if (!mood?.includes(clean(m.mood))) continue;
      score = 1.5 + lexical;
    } else if (lexical) score = lexical;
    else continue;
    candidates.push({
      id: m.id,
      kind,
      score:
        score + (m.pinned ? 0.08 : 0) + (m.tier === 'precious' ? 0.06 : m.tier === 'important' ? 0.03 : 0),
      occurredAt: m.occurredAt ?? 0,
    });
  }
  if (!candidates.length) return null;
  if (!enhanced) return candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))];
  const { id, kind } = candidates.sort(
    (a, b) => b.score - a.score || b.occurredAt - a.occurredAt || a.id.localeCompare(b.id)
  )[0];
  return { id, kind };
}

function fts(db, tokens) {
  const words = tokens
    .filter((w) => Array.from(w).length >= 3)
    .map((w) => '"' + w.replaceAll('"', '""') + '"');
  if (!words.length) return new Set();
  try {
    return new Set(
      db
        .prepare('SELECT id FROM memory_fts WHERE memory_fts MATCH ? LIMIT 500')
        .all(words.join(' OR '))
        .map((r) => r.id)
    );
  } catch {
    return new Set();
  } // literal matching is authoritative even without FTS5
}

function timestamp(v, end) {
  if (v == null || v === '') return end ? Infinity : 0;
  const n =
    typeof v === 'number'
      ? v
      : /^\d{4}-\d{2}-\d{2}$/.test(v)
        ? Date.parse(v + 'T00:00:00+08:00') + (end ? DAY - 1 : 0)
        : Date.parse(v);
  if (!Number.isFinite(n)) throw Error('检索时间格式不正确');
  return n;
}

function rank(db, store, args, vector, now, cfg) {
  const from = timestamp(args.from, false),
    to = timestamp(args.to, true);
  if (from > to) throw Error('起始时间不能晚于结束时间');
  const auto = args.auto === true,
    parsed = parseQuery(args.query, now),
    { q, phrase, tokens, interval } = parsed;
  const ftsHits = fts(db, tokens),
    blocked = new Set(args.exclude ?? []);
  const rejected = {},
    candidates = new Map(),
    skip = (reason) => {
      rejected[reason] = (rejected[reason] ?? 0) + 1;
    };
  for (const m of store.all()) {
    if (blocked.has(m.id)) {
      skip('已排除');
      continue;
    }
    if (!active(m) && (auto || !args.includeArchived)) {
      skip(m.status);
      continue;
    }
    if (auto && !eligibleForProactive(m, now, cfg)) {
      skip(recent(m, now, cfg) ? '近期已召回' : '禁止自动召回或已完成');
      continue;
    }
    if (
      (args.subject && args.subject !== m.subject) ||
      (args.kind && args.kind !== m.kind) ||
      (args.tier && args.tier !== m.tier) ||
      (args.tag && !m.tags.some((t) => clean(t) === clean(args.tag))) ||
      m.occurredAt < from ||
      m.occurredAt > to
    ) {
      skip('筛选');
      continue;
    }
    const inTime = interval && interval[0] <= m.occurredAt && m.occurredAt < interval[1];
    const titles = clean([m.title, ...m.tags].join(' ')),
      body = clean([titles, m.summary, m.content].join(' '));
    const reasons = [];
    let score = 0;
    if (!q && !auto) {
      score = 0.2;
      reasons.push('筛选');
    }
    if (phrase && !stopWords.has(phrase) && body.includes(phrase)) {
      score = titles.includes(phrase) ? 1 : 0.88;
      reasons.push('字面匹配');
    } else {
      const matched = tokens.filter((t) => body.includes(t));
      if (matched.length) {
        score =
          0.33 +
          (0.45 * matched.length) / tokens.length +
          (matched.some((t) => titles.includes(t)) ? 0.1 : 0);
        reasons.push('关键词');
      }
    }
    if (ftsHits.has(m.id) && score > 0) {
      score += 0.03;
      reasons.push('全文索引');
    }
    if (inTime) {
      score += tokens.length ? 0.22 : 0.5;
      reasons.push('时间相符');
    }
    if (interval && !inTime) score *= 0.5;
    const semantic = vector?.get(m.id);
    if (semantic && indexable(m) && semantic.hash === hash(input(m)) && semantic.cos >= 0.55) {
      score += semantic.cos * (score ? 0.45 : 0.9);
      reasons.push('语义相关');
    }
    candidates.set(m.id, { m, score, reasons });
  }
  const seeds = new Set([...candidates.values()].filter((x) => x.score >= 0.7).map((x) => x.m.id));
  for (const e of store.edges()) {
    if (e.type === 'conflict' || e.type === 'supersedes') continue;
    for (const [a, b] of [
      [e.from, e.to],
      [e.to, e.from],
    ]) {
      const x = candidates.get(b);
      if (!seeds.has(a) || !x || x.related || !active(x.m)) continue;
      x.related = true;
      x.score += x.score ? 0.13 : 0.31;
      x.reasons.push('直接关联');
    }
  }
  const hits = [];
  for (const x of candidates.values()) {
    const m = x.m;
    if (x.score < 0.28 && (auto || q)) {
      skip('相关度不足');
      continue;
    }
    x.score +=
      0.11 * (m.strength ?? 1) +
      0.07 * (m.confidence ?? 0) +
      0.07 / (1 + Math.max(0, now - m.occurredAt) / (30 * DAY)) +
      (m.pinned ? 0.12 : 0) +
      (m.tier === 'precious' ? 0.1 : m.tier === 'important' ? 0.05 : 0);
    if (!active(m)) x.score *= 0.6;
    hits.push(x);
  }
  hits.sort((a, b) => b.score - a.score || b.m.occurredAt - a.m.occurredAt || a.m.id.localeCompare(b.m.id));
  return { hits, rejected };
}

// Only bounded summary and id enter prompt. Count escaped JSON and separators too.
function pack(hits, limit, cfg) {
  const rows = [],
    diagnostics = [];
  let text = '';
  for (const { m, score, reasons } of hits) {
    if (rows.length >= limit) break;
    const space = cfg.recallChars - text.length - (text ? 1 : 0);
    const summary = Array.from(clip(m.summary || m.title, cfg.summaryChars));
    let line = JSON.stringify([m.id, summary.join('')]);
    while (line.length > space && summary.length) {
      summary.length = Math.max(0, summary.length - Math.ceil((line.length - space) / 2));
      line = JSON.stringify([m.id, summary.join('')]);
    }
    if (!summary.length) break;
    text += (text ? '\n' : '') + line;
    rows.push(m);
    diagnostics.push({ id: m.id, score: +score.toFixed(3), reasons });
  }
  return { rows, text, diagnostics };
}

function normalize(v) {
  if (!Array.isArray(v) || !v.length || v.length > 16384 || !v.every(Number.isFinite)) throw Error('invalid');
  const norm = Math.hypot(...v);
  if (!norm || !Number.isFinite(norm)) throw Error('invalid');
  return Float32Array.from(v, (k) => k / norm);
}
function urlFor(c) {
  if (!c.model?.trim() || !c.baseUrl) throw Error('请先填写接口地址和模型名');
  const base = endpoint(c.baseUrl);
  const suffix = c.provider === 'ollama' ? '/api/embed' : '/embeddings';
  return base.endsWith(suffix) ? base : base + suffix;
}
const fault = (message) => Object.assign(Error(message), { safe: true });
const rebuildChanged = () => fault('向量设置或待索引数量已变化，或重建内容已变化；请重新核对后再重建。');
const explain = (e) => (e?.safe === true ? e.message : '语义服务异常，请检查配置、网络和返回格式');
const rankReason = (e) => (e instanceof RerankFault ? e.reason : 'request');
const diagnostic = (status, reason, candidates = 0, elapsedMs = 0, changes = []) => ({
  status,
  reason,
  elapsedMs,
  candidates,
  changes,
});
const rankSnapshot = (m) =>
  JSON.stringify(m, (key, v) =>
    ['strength', 'halfLife', 'permanent', 'recallCount', 'lastRecall'].includes(key) ? undefined : v
  );

function rerankPool(hits, limit) {
  const pool = [];
  for (let at = 0; at < hits.length && pool.length < limit; at++) {
    const { m } = hits[at];
    if (indexable(m)) pool.push({ at, id: m.id, text: input(m), snapshot: rankSnapshot(m) });
  }
  return pool;
}

const samePool = (a, b) =>
  a.length === b.length && a.every((e, i) => e.id === b[i].id && e.snapshot === b[i].snapshot);

export class Recall {
  #rebuildKey = randomBytes(32);
  #toolSearches = new Set();

  constructor(db, store, getConfig, getKey) {
    this.db = db;
    this.store = store;
    this.getConfig = getConfig;
    this.getKey = getKey;
    this.running = 0;
    this.indexing = false;
    this.lastError = '';
    this.generation = 0;
    this.inFlight = new Set();
    db.exec(`CREATE TABLE IF NOT EXISTS recall_logs(time INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS recall_log_time ON recall_logs(time);
      CREATE TABLE IF NOT EXISTS recall_quota(day TEXT PRIMARY KEY, used INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS recall_vectors(id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,hash TEXT NOT NULL,vector BLOB NOT NULL);
      CREATE TRIGGER IF NOT EXISTS evict_vectors AFTER UPDATE OF data ON memories
      WHEN json_extract(new.data,'$.localOnly') OR json_extract(new.data,'$.sensitive') OR json_extract(new.data,'$.suppressed')
        OR json_extract(new.data,'$.status')<>'active'
        OR json_extract(old.data,'$.summary') IS NOT json_extract(new.data,'$.summary')
        OR json_extract(old.data,'$.title') IS NOT json_extract(new.data,'$.title')
        OR json_extract(old.data,'$.content') IS NOT json_extract(new.data,'$.content')
      BEGIN DELETE FROM recall_vectors WHERE id=new.id; END;`);
  }
  pruneLogs() {
    this.db.prepare('DELETE FROM recall_logs WHERE time<?').run(Date.now() - this.getConfig().logDays * DAY);
  }
  prune() {
    const provider = fingerprint(this.getConfig()),
      eligible = new Map(
        this.store
          .all()
          .filter(indexable)
          .map((m) => [m.id, m])
      );
    const del = this.db.prepare('DELETE FROM recall_vectors WHERE id=?');
    let dimensions = 0;
    const ready = new Set();
    for (const v of this.db
      .prepare('SELECT id,provider,hash,length(vector) AS bytes FROM recall_vectors')
      .all()) {
      const m = eligible.get(v.id);
      if (
        !m ||
        v.provider !== provider ||
        hash(input(m)) !== v.hash ||
        !v.bytes ||
        v.bytes % 4 ||
        v.bytes > 65536 ||
        (dimensions && dimensions !== v.bytes / 4)
      ) {
        del.run(v.id);
        continue;
      }
      dimensions = v.bytes / 4;
      ready.add(v.id);
    }
    const pending = [...eligible.values()].filter((m) => !ready.has(m.id));
    return { eligible: eligible.size, indexed: ready.size, pending, dimensions };
  }
  status() {
    const cfg = this.getConfig(),
      s = this.prune();
    return {
      ...s,
      enabled: allowed(cfg, 'semantic'),
      model: cfg.model,
      pending: s.pending.length,
      today: this.db.prepare('SELECT used FROM recall_quota WHERE day=?').get(beijingDateString(Date.now()))?.used ?? 0,
      dailyRequests: cfg.dailyRequests,
      lastError: this.lastError,
    };
  }
  rebuildRows() {
    return this.store.all()
      .filter(indexable)
      .map((m) => ({ id: m.id, text: input(m) }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  rebuildScope(target, key, afterTransfer, rows) {
    const digest = createHmac('sha256', this.#rebuildKey);
    digest.update(JSON.stringify([target, key, afterTransfer, this.generation, rows.length]));
    for (const { id, text } of rows) digest.update(JSON.stringify([id, text]));
    return digest.digest('hex');
  }
  rebuildPreview(c, key, afterTransfer, rows, pending) {
    const target = fingerprint(c);
    return { target, eligible: rows.length, pending, scope: this.rebuildScope(target, key, afterTransfer, rows) };
  }
  rebuildStatus(afterTransfer) {
    const c = this.getConfig();
    if (!allowed(c, 'semantic') || (afterTransfer && c.autoIndex)) return null;
    const pending = this.prune().pending.length;
    if (afterTransfer && !pending) return null;
    return this.rebuildPreview(c, this.getKey?.() ?? '', afterTransfer, this.rebuildRows(), pending);
  }
  current(c, options = {}) {
    const { probe = false, automatic = false, inject = false, requiresRead = false, afterTransfer = false, key } = options;
    const latest = this.getConfig();
    if (requiresRead && !allowed(latest, 'memoryRead')) throw fault('未授权或已关闭：memoryRead');
    if (
      ((!probe || allowed(c, 'semantic')) && !allowed(latest, 'semantic')) ||
      (automatic && !allowed(latest, 'index')) ||
      (afterTransfer && latest.autoIndex) ||
      (inject && !allowed(latest, 'injection')) ||
      fingerprint(latest) !== fingerprint(c) ||
      (key !== undefined && key !== (this.getKey?.() ?? ''))
    )
      throw fault('语义配置已变化，请重试');
    return latest;
  }
  configChanged() {
    if (!allowed(this.getConfig(), 'memoryRead')) {
      for (const controller of this.#toolSearches) controller.abort(new RerankFault('permission'));
    }
    for (const { config, options, controller, rerank } of this.inFlight) {
      try {
        if (rerank) this.currentRerank(config, options);
        else this.current(config, options);
      } catch (e) {
        controller.abort(e);
      }
    }
  }
  takeRequest(cfg) {
    return this.db
      .prepare(
        `INSERT INTO recall_quota(day,used) VALUES(?,1)
      ON CONFLICT(day) DO UPDATE SET used=used+1 WHERE used<? RETURNING used`
      )
      .get(beijingDateString(Date.now()), cfg.dailyRequests);
  }
  currentRerank(c, { probe = false, requiresRead = false, key } = {}) {
    const latest = this.getConfig();
    if (
      ((!probe || allowed(c, 'rerank')) && !allowed(latest, 'rerank')) ||
      (requiresRead && !allowed(latest, 'memoryRead'))
    )
      throw new RerankFault('permission');
    if (!sameRerankConfig(c, latest) || key !== (this.getRerankKey?.() ?? ''))
      throw new RerankFault('configuration');
    return latest;
  }
  async rerankRequest(c, query, documents, top, signal, options) {
    abort(signal);
    const cfg = this.currentRerank(c, options),
      url = rerankEndpoint(cfg, options.key);
    if (this.running >= cfg.concurrency) throw new RerankFault('concurrency');
    if (!this.takeRequest(cfg)) throw new RerankFault('quota');
    const timeout = AbortSignal.timeout(cfg.rerankTimeoutMs),
      controller = new AbortController();
    const combined = AbortSignal.any(
      signal ? [timeout, signal, controller.signal] : [timeout, controller.signal]
    );
    const request = { config: c, options, controller, rerank: true };
    this.inFlight.add(request);
    this.running++;
    try {
      const scores = await requestScores(url, options.key, cfg.rerankModel, query, documents, top, combined);
      abort(combined);
      this.currentRerank(c, options);
      return scores;
    } catch (e) {
      abort(signal);
      if (controller.signal.aborted) throw controller.signal.reason;
      if (timeout.aborted) throw new RerankFault('timeout');
      throw e;
    } finally {
      this.inFlight.delete(request);
      this.running--;
    }
  }
  async embed(c, items, signal, options = {}) {
    abort(signal);
    const settings = { key: this.getKey?.() ?? '', ...options };
    const cfg = this.current(c, settings),
      key = settings.key;
    if (this.running >= cfg.concurrency) throw fault('语义服务繁忙');
    let url;
    try {
      url = urlFor(cfg);
    } catch {
      throw fault('请检查语义接口地址和模型名');
    }
    if (
      !key &&
      c.provider === 'openai' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
    )
      throw fault('该接口需要密钥');
    if (!this.takeRequest(cfg)) throw fault('已达当日语义请求上限');
    const timeout = AbortSignal.timeout(cfg.timeoutMs),
      controller = new AbortController();
    const combined = AbortSignal.any(
      signal ? [timeout, signal, controller.signal] : [timeout, controller.signal]
    );
    const request = { config: c, options: settings, controller };
    this.inFlight.add(request);
    this.running++;
    try {
      const response = await cancellable(combined, () =>
        fetch(url, {
          method: 'POST',
          redirect: 'error',
          signal: combined,
          headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
          body: JSON.stringify({ model: cfg.model, input: items }),
        })
      );
      abort(combined);
      this.current(c, settings);
      if (!response.ok) throw fault('语义接口 HTTP ' + Number(response.status));
      if (Number(response.headers?.get('content-length')) > 32 * 1024 * 1024) throw fault('向量响应过大');
      const data = await cancellable(combined, () => response.json());
      abort(combined);
      this.current(c, settings);
      const list =
        cfg.provider === 'ollama'
          ? data.embeddings
          : data.data
              .map((item, i) => ({ i: item.index ?? i, v: item.embedding }))
              .sort((a, b) => a.i - b.i)
              .map((e, i) => (e.i === i ? e.v : null));
      if (!Array.isArray(list) || list.length !== items.length) throw Error('size');
      const vectors = list.map(normalize);
      if (!vectors.every((v) => v.length === vectors[0].length)) throw Error('dimensions');
      this.lastError = '';
      return vectors;
    } catch (e) {
      abort(signal);
      this.lastError = controller.signal.aborted
        ? explain(controller.signal.reason)
        : timeout.aborted
          ? '语义接口超时'
          : explain(e);
      throw fault(this.lastError);
    } finally {
      this.inFlight.delete(request);
      this.running--;
    }
  }
  async index(manual, signal, { requiresRead = false, inject = false, afterTransfer = false, expected } = {}) {
    const c = { ...this.getConfig() };
    if (!allowed(c, manual ? 'semantic' : 'index')) {
      if (expected || afterTransfer) throw rebuildChanged();
      return { ok: false, processed: 0, ...this.status() };
    }
    if (this.indexing) throw fault('索引任务正在运行');
    const gen = this.generation;
    const options = {
      automatic: !manual, indexing: true, requiresRead, inject, afterTransfer, key: this.getKey?.() ?? '',
    };
    const { pending, dimensions } = this.prune();
    const queue = manual ? this.rebuildRows() : pending.slice(0, c.batchSize);
    let scope;
    if (manual) {
      if (!expected) throw fault('请先核对并确认重建范围。');
      const preview = this.rebuildPreview(c, options.key, afterTransfer, queue, pending.length);
      if (
        (afterTransfer && (c.autoIndex || !pending.length)) ||
        Object.keys(preview).some((key) => preview[key] !== expected[key])
      ) throw rebuildChanged();
      scope = preview.scope;
    }
    const total = queue.length;
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const task = { config: c, options, controller };
    this.inFlight.add(task);
    let size = manual ? 0 : dimensions,
      processed = 0,
      error = '';
    this.indexing = true;
    try {
      const worker = async () => {
        while (queue.length && !error) {
          try {
            abort(combined);
            const live = this.current(c, options);
            if (gen !== this.generation) return;
            const work = queue.splice(0, live.batchSize);
            const batch = work.flatMap((m) => {
              try {
                const item = this.store.run('read', { id: m.id });
                if (indexable(item)) {
                  const text = input(item);
                  if (!manual || text === m.text) return [{ id: item.id, text }];
                }
              } catch {
                // This row may have been removed after the plan was prepared.
              }
              return [];
            });
            if (manual && work.length !== batch.length) throw rebuildChanged();
            if (!batch.length) continue;
            const vs = await this.embed(
              c,
              batch.map((e) => e.text),
              combined,
              options
            );
            abort(combined);
            this.current(c, options);
            if (gen !== this.generation) return;
            if (size && size !== vs[0].length) throw fault('向量维度不一致，请重建索引');
            if (!size && dimensions && dimensions !== vs[0].length)
              this.db.exec('DELETE FROM recall_vectors');
            size = vs[0].length;
            const save = this.db.prepare('INSERT OR REPLACE INTO recall_vectors VALUES(?,?,?,?)');
            for (const [i, b] of batch.entries()) {
              let fresh;
              try {
                fresh = this.store.run('read', { id: b.id });
              } catch {
                continue;
              }
              if (indexable(fresh) && input(fresh) === b.text) {
                save.run(b.id, fingerprint(c), hash(b.text), Buffer.from(vs[i].buffer));
                processed++;
              }
            }
          } catch (e) {
            error = explain(e);
          }
        }
      };
      await Promise.all(Array.from({ length: c.concurrency }, worker));
      abort(signal);
      if (controller.signal.aborted) error ||= explain(controller.signal.reason);
      if (manual && !error) {
        try {
          this.current(c, options);
          const currentScope = this.rebuildScope(fingerprint(c), options.key, afterTransfer, this.rebuildRows());
          if (processed !== total || scope !== currentScope) throw rebuildChanged();
        } catch (e) {
          error = explain(e);
        }
      }
      const status = this.status();
      if (manual && status.pending) error ||= rebuildChanged().message;
      if (error || manual) this.lastError = error;
      return { ...status, ok: !error && gen === this.generation, processed, lastError: this.lastError };
    } finally {
      this.inFlight.delete(task);
      this.indexing = false;
    }
  }
  async search(args = {}) {
    if (args.channel !== 'tool') return this.searchCurrent(args, args.signal);
    const controller = new AbortController();
    if (!allowed(this.getConfig(), 'memoryRead')) controller.abort(new RerankFault('permission'));
    this.#toolSearches.add(controller);
    const combined = args.signal ? AbortSignal.any([args.signal, controller.signal]) : controller.signal;
    try {
      return await this.searchCurrent(args, combined);
    } finally {
      this.#toolSearches.delete(controller);
    }
  }
  async searchCurrent(args, remoteSignal) {
    const started = Date.now(),
      c = { ...this.getConfig() },
      auto = args.auto === true,
      signal = args.signal;
    abort(signal);
    const rerankEnabled = allowed(c, 'rerank');
    const noInjection = () => ({
      rows: [],
      text: '',
      mode: 'local',
      degraded: false,
      ...(rerankEnabled ? { rerank: diagnostic('skipped', 'automatic') } : {}),
    });
    if (auto && !allowed(c, 'injection')) return noInjection();
    if (typeof args.query !== 'string' || args.query.length > 16000)
      throw Error('检索内容须为 16000 字符以内的文本');
    if (args.subject !== undefined && !subjects.includes(args.subject)) throw Error('检索主体无效');
    const limit = Math.min(auto ? c.recallLimit : 50, args.limit ?? c.recallLimit);
    if (!Number.isInteger(limit) || limit < 1) throw Error('召回条数无效');
    const vector = new Map();
    let mode = 'local',
      notice = '',
      semanticRun;
    const requiresRead = args.channel === 'tool';
    const rerankSkip = !rerankEnabled
      ? null
      : auto || args.rerankAutomatic === true
        ? 'automatic'
        : args.local
          ? 'local'
          : !args.query.trim()
            ? 'empty-query'
            : requiresRead && !allowed(c, 'memoryRead')
              ? 'permission'
              : null;
    let rankOptions, rankConfigError;
    if (rerankEnabled && !rerankSkip) {
      try {
        rankOptions = { requiresRead, key: this.getRerankKey?.() ?? '' };
      } catch {
        rankConfigError = true;
      }
    }
    if (allowed(c, 'semantic') && !args.local && args.query.trim() && !remoteSignal?.aborted) {
      try {
        const options = { inject: auto, requiresRead, key: this.getKey?.() ?? '' };
        if (allowed(c, 'index') && !this.indexing) await this.index(false, remoteSignal, options);
        abort(remoteSignal);
        this.current(c, options);
        const s = this.status();
        if (s.indexed) {
          const gen = this.generation;
          const [q] = await this.embed(c, [clip(args.query, 2000)], remoteSignal, options);
          abort(remoteSignal);
          this.current(c, options);
          if (gen !== this.generation) throw fault('向量索引已清除，请重试');
          if (q.length !== s.dimensions) throw fault('查询维度不一致，请重建索引');
          for (const row of this.db
            .prepare('SELECT id,hash,vector FROM recall_vectors WHERE provider=?')
            .iterate(fingerprint(c))) {
            if (row.vector.byteLength !== 4 * q.length) continue;
            const v = new Float32Array(row.vector.slice().buffer);
            const cos = q.reduce((sum, n, i) => sum + n * v[i], 0);
            if (Number.isFinite(cos)) vector.set(row.id, { hash: row.hash, cos });
          }
          mode = 'hybrid';
          semanticRun = { options, gen };
        } else if (s.eligible) throw fault(s.lastError || '向量索引尚未建立');
      } catch (e) {
        abort(signal);
        mode = 'fallback';
        notice = explain(e);
        this.lastError = notice;
        vector.clear();
      }
    }
    abort(signal);
    let cfg = this.getConfig();
    if (auto && !allowed(cfg, 'injection')) return noInjection();
    const rankedAt = Date.now();
    let { hits, rejected } = rank(this.db, this.store, args, vector, rankedAt, cfg),
      rerank;
    if (rerankEnabled) {
      if (rerankSkip) rerank = diagnostic('skipped', rerankSkip);
      else if (rankConfigError) rerank = diagnostic('fallback', 'configuration');
      else {
        const pool = rerankPool(hits, c.rerankCandidates),
          count = pool.length;
        if (count < 2) rerank = diagnostic('skipped', 'insufficient-candidates', count);
        else {
          const begin = Date.now(),
            top = Math.min(c.rerankLimit, count);
          let scores, reason;
          try {
            scores = await this.rerankRequest(
              c,
              clip(args.query.trim(), 2000),
              pool.map((e) => e.text),
              top,
              remoteSignal,
              rankOptions
            );
          } catch (e) {
            abort(signal);
            reason = rankReason(e);
          }
          cfg = this.getConfig();
          if (semanticRun) {
            try {
              abort(remoteSignal);
              this.current(c, semanticRun.options);
              if (this.generation !== semanticRun.gen) throw fault('向量索引已清除，请重试');
            } catch (e) {
              vector.clear();
              mode = 'fallback';
              notice = explain(e);
            }
          }
          // Recall may now have different rows, rankings, or privacy flags.
          // Always pack fresh local hits, even when the remote request failed.
          ({ hits, rejected } = rank(this.db, this.store, args, vector, rankedAt, cfg));
          if (!reason) {
            try {
              abort(remoteSignal);
              this.currentRerank(c, rankOptions);
            } catch (e) {
              reason = rankReason(e);
            }
          }
          const fresh = reason ? [] : rerankPool(hits, c.rerankCandidates);
          if (!reason && !samePool(pool, fresh)) reason = 'data-changed';
          if (reason) rerank = diagnostic('fallback', reason, count, Date.now() - begin);
          else {
            const reordered = reorder(hits, fresh, scores, top);
            hits = reordered.hits;
            rerank = diagnostic('applied', 'ok', count, Date.now() - begin, reordered.changes);
          }
        }
      }
    }
    const { rows, text, diagnostics } = pack(hits, auto ? Math.min(limit, cfg.recallLimit) : limit, cfg);
    abort(signal);
    if (auto && rows.length) this.store.touch(rows.map((m) => m.id));
    const time = Date.now();
    const channel = ['panel', 'tool'].includes(args.channel) ? args.channel : 'local';
    const log = {
      time,
      channel,
      auto,
      candidates: hits.length,
      returned: rows.length,
      chars: text.length,
      elapsedMs: time - started,
      mode,
      notice,
      hits: diagnostics,
      excluded: rejected,
      ...(rerank ? { rerank } : {}),
    };
    this.pruneLogs();
    this.db.prepare('INSERT INTO recall_logs VALUES(?,?)').run(time, JSON.stringify(log));
    return {
      rows,
      text,
      mode,
      notice,
      degraded: mode === 'fallback',
      total: hits.length,
      truncated: hits.length > rows.length,
      ...(rerank ? { rerank } : {}),
    };
  }
  async run(action, a = {}) {
    abort(a.signal);
    switch (action) {
      case 'recallLogs':
        this.pruneLogs();
        return this.db
          .prepare('SELECT data FROM recall_logs ORDER BY rowid DESC LIMIT ?')
          .all(Number.isInteger(a.limit) ? Math.min(500, Math.max(1, a.limit)) : 100)
          .map((e) => JSON.parse(e.data));
      case 'clearLogs':
        this.db.exec('DELETE FROM recall_logs');
        return { ok: true };
      case 'prune':
        this.pruneLogs();
        return this.status();
      case 'clearVectors':
        this.generation++;
        for (const { options, controller } of this.inFlight)
          if (options.indexing) controller.abort(fault('向量索引已清除，请重试'));
        this.db.exec('DELETE FROM recall_vectors');
        return { ok: true };
      case 'vectorStatus':
        return a.afterTransfer === true || a.rebuild === true ? this.rebuildStatus(a.afterTransfer === true) : this.status();
      case 'probe': {
        const started = Date.now();
        try {
          const [v] = await this.embed({ ...this.getConfig() }, ['织忆连接测试'], a.signal, { probe: true });
          return { ok: true, dimensions: v.length, elapsedMs: Date.now() - started };
        } catch (e) {
          abort(a.signal);
          this.lastError = explain(e);
          throw Error(this.lastError);
        }
      }
      case 'probeRerank': {
        const started = Date.now();
        let ok = false;
        try {
          await this.rerankRequest(
            { ...this.getConfig() },
            '织忆精排连接测试',
            ['测试记录甲', '测试记录乙'],
            1,
            a.signal,
            { probe: true, key: this.getRerankKey?.() ?? '' }
          );
          ok = true;
        } catch {
          abort(a.signal);
        }
        return { ok, elapsedMs: Date.now() - started };
      }
      case 'reindex':
        return this.index(true, a.signal, {
          afterTransfer: !!a.afterTransfer,
          expected: a.afterTransfer ?? a.confirmation,
        });
      case 'autoIndex':
        return this.index(false, a.signal);
      default:
        throw Error('未知召回操作');
    }
  }
}
