import { clean, clip, isStopWord, parseQuery, timestamp } from './query.js';
import { DAY, BEIJING_OFFSET as OFFSET } from './time.js';
import { vectorHash, vectorInput, vectorMinSimilarity } from './vectors.js';

const active = (m) => m.status === 'active' || m.status === 'fuzzy';
export const indexable = (m) => active(m) && !m.localOnly && !m.sensitive && !m.suppressed;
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
      .filter((t) => !isStopWord(t) && !['纪念日', 'anniversary'].includes(t));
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

// FTS5 trigrams miss shorter terms and only supplement literal matches.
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

export function rank(db, store, args, vector, now, cfg) {
  const from = timestamp(args.from, false),
    to = timestamp(args.to, true);
  if (from > to) throw Error('起始时间不能晚于结束时间');
  const auto = args.auto === true,
    parsed = parseQuery(args.query, now),
    { q, phrase, tokens, interval } = parsed;
  const literal = phrase && !isStopWord(phrase);
  const tag = args.tag ? clean(args.tag) : null;
  const ftsHits = fts(db, tokens),
    blocked = new Set(args.exclude ?? []);
  const tentative = [];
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
    const pending = m.backfill === true && m.status === 'candidate';
    if (pending && (auto || !q || m.sensitive || m.localOnly || m.suppressed ||
      (m.expiresAt && m.expiresAt <= now))) continue;
    if (!pending && !active(m) && (auto || !args.includeArchived)) {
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
      (tag !== null && !m.tags.some((t) => clean(t) === tag)) ||
      m.occurredAt < from ||
      m.occurredAt > to
    ) {
      skip('筛选');
      continue;
    }
    const inTime = interval && interval[0] <= m.occurredAt && m.occurredAt < interval[1];
    const reasons = [];
    let score = 0;
    if (!q && !auto) {
      score = 0.2;
      reasons.push('筛选');
    }
    if (literal || tokens.length) {
      const titles = clean([m.title, ...m.tags].join(' '));
      const body = clean([titles, m.summary, m.content].join(' '));
      if (literal && body.includes(phrase)) {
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
    }
    // Tentative recollections never seed the graph or enter either remote service.
    if (pending) {
      if (score && (!interval || inTime)) tentative.push({ m, score });
      continue;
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
    if (
      semantic && semantic.cos >= vectorMinSimilarity && indexable(m) &&
      semantic.hash === vectorHash(vectorInput(m))
    ) {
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
  const uncertain = tentative.sort((a, b) => b.score - a.score).slice(0, 2).map(x => x.m);
  return { hits, rejected, uncertain };
}

// Only bounded summary and id enter prompt. Count escaped JSON and separators too.
export function pack(hits, limit, cfg) {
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

const rankSnapshot = (m) =>
  JSON.stringify(m, (key, v) =>
    ['strength', 'halfLife', 'permanent', 'recallCount', 'lastRecall'].includes(key) ? undefined : v
  );

export function rerankPool(hits, limit) {
  const pool = [];
  for (let at = 0; at < hits.length && pool.length < limit; at++) {
    const { m } = hits[at];
    if (indexable(m)) pool.push({ at, id: m.id, text: vectorInput(m), snapshot: rankSnapshot(m) });
  }
  return pool;
}

export const samePool = (a, b) =>
  a.length === b.length && a.every((e, i) => e.id === b[i].id && e.snapshot === b[i].snapshot);
