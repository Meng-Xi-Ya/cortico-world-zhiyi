import { createHash } from 'node:crypto';
import { kinds } from './config.js';
import { allowed } from './permissions.js';
import { runScan, scanGuard } from './scan.js';
import { compact, conflict, features, normalize, pairKey, similarity } from './similarity.js';
import { active, subjects, unprotected } from './store.js';
import { beijingDay } from './time.js';
import { readFloat32Vector, vectorFingerprint, vectorHash, vectorInput } from './vectors.js';

const scans = new WeakMap();
const reviewEpochs = new WeakMap();
const reviewVectorEpochs = new WeakMap();
const memoryId = /^M[0-9a-f]{16}$/u;
const split = new Intl.Segmenter('zh', { granularity: 'word' });
const generic = new Set((
  '我们 他们 这次 那次 一起 经历 资料 事情 记录 参加 活动 相关 讨论 约定 心情 感觉 今天 昨天 ' +
  '后来 继续 后续 复盘 接着 再次 终于 上次 下次 主人 用户 时候 进行 以及 还有 一个 一次 ' +
  'the a an of to with and in on this that was were our for after before event notes followup'
).split(' '));
const routine = new Set(
  '会议 日常 工作 学习 备注 总结 主题 客户 项目 模板 表格 编号 系统 相关内容 情况 结果'.split(' ')
);
const followUp = /后续|续篇|复盘|继续|接着|再次|第二次|第[二三四五]轮|回访|复诊|复测|跟进|兑现|如约|follow[ -]?up|continued|resumed|revisited/iu;
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const hasLetter = /\p{L}/u;
const root = (m) => !m.eventRoot || m.eventRoot === m.id;
const visible = (m) => root(m) && unprotected(m);
const discoverable = (m) => visible(m) && active(m);

export function reviewableMemory(m) {
  return discoverable(m) && !m.locked && m.tier !== 'precious';
}

function validateOptions(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw Error('关联查询参数无效');
  const { limit = 5, offset = 0, snapshot } = a;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 || !Number.isSafeInteger(offset) || offset < 0)
    throw Error('关联查询条数或页码无效');
  if (snapshot !== undefined && (typeof snapshot !== 'string' || !/^[a-f0-9]{64}$/u.test(snapshot)))
    throw Error('关联续页快照无效，请从第一页重新扫描。');
  return { limit, offset, snapshot };
}

function words(text) {
  const found = new Set();
  for (const item of split.segment(normalize(text))) {
    const word = item.segment;
    if (item.isWordLike && word.length >= 2 && !generic.has(word) && hasLetter.test(word)) found.add(word);
  }
  return found;
}

function profile(m, forLookup = false) {
  const tags = new Set(m.tags.map(compact).filter((s) => s.length > 1 && !generic.has(s)));
  const body = m.content;
  const middle = Math.floor(body.length / 2);
  const sample = body.length <= 900 ? body : [body.slice(0, 300), body.slice(middle - 150, middle + 150),
    body.slice(-300)].join('\n');
  const bodyWords = words(`${m.summary}\n${sample}`);
  // Legacy writes with no event time copied the creation timestamp.
  const eventAt = m.occurredAt > 0 && m.occurredAt !== m.createdAt ? m.occurredAt : null;
  const item = {
    m, tags, bodyWords, body: features(m), eventAt,
    day: eventAt === null ? null : beijingDay(eventAt),
  };
  if (!forLookup) {
    item.followUp = followUp.exec(`${m.title}\n${m.summary}\n${sample}`)?.[0];
    return item;
  }
  const topic = words([m.title, ...m.tags].join(' '));
  return { ...item, title: compact(m.title), terms: new Set([...topic, ...bodyWords]),
    details: new Set([...bodyWords].filter((word) => !topic.has(word))) };
}

function countShared(a, b) {
  if (b.size < a.size) return countShared(b, a);
  let count = 0;
  for (const value of a) if (b.has(value)) count++;
  return count;
}

function cues(a, b) {
  const title = a.title.length >= 3 && a.title === b.title;
  const tags = countShared(a.tags, b.tags);
  const details = countShared(a.details, b.details);
  const score = similarity(a.body, b.body);
  const substantial = score >= 0.56 && Math.min(a.body.size, b.body.size) >= 10;
  return { title, tags, details, score, substantial };
}

function cosine(a, b) {
  if (!a || !b || a.values.length !== b.values.length) return -1;
  let dot = 0;
  for (let i = 0; i < a.values.length; i++) dot += a.values[i] * b.values[i];
  return dot / (a.norm * b.norm);
}

const types = ['', 'related', 'next', 'same'];
const exactBody = (a) => a.body.size >= 8;
const localVectorMin = 0.87;
const isolatedVectorMin = 0.985;
const vectorMargin = 0.025;
const vectorMaxRepetitions = 8;

function evidence(a, b, details, grams, isolated, describe) {
  const exact = exactBody(a) && a.body.text === b.body.text;
  if (!exact && !details && grams < 4 && !isolated) return 0;
  const tagged = !exact && countShared(a.keyTags, b.keyTags) > 0;
  const comparable = !exact && a.vector && b.vector && a.vector.values.length === b.vector.values.length;
  if (!exact && !isolated && details < 3 && grams < 4 && !(details >= 2 && tagged) && !comparable) return 0;
  const score = exact ? 1 : similarity(a.body, b.body);
  const near = score >= 0.56 && grams >= 4 && Math.min(a.body.size, b.body.size) >= 10;
  const strong = exact || details >= 3 || (near && (details >= 1 || grams >= 6));
  // A high cosine can corroborate a weak concrete cue, not rescue a date or label by itself.
  const vectorScore = comparable && (details >= 1 || (grams >= 6 && score >= 0.18)) ? cosine(a.vector, b.vector) : -1;
  const semantic = vectorScore >= localVectorMin && (details >= 2 || tagged || grams >= 6);
  const vectorOnly = !strong && !(details >= 2 && tagged) && !semantic;
  if (vectorOnly && !isolated) return 0;

  const problem = conflict(a.body, b.body, score);
  const bothDated = a.day !== null && b.day !== null;
  const [early, late] = a.eventAt < b.eventAt ? [a, b] : [b, a];
  let type = 1;
  if (bothDated && early.eventAt < late.eventAt && late.followUp &&
      (strong || (details >= 2 && (tagged || semantic))) && !problem.startsWith('相同对象附近')) {
    type = 2;
  } else {
    if (problem) return 0;
    if (bothDated && a.day === b.day && strong) type = 3;
  }

  // Evidence strength dominates relation type; row order is only a final tie breaker.
  const tier = exact ? 5 : details >= 3 ? 4 : strong ? 3 : details >= 2 ? 2 : 1;
  const rank = tier * 64 + Math.min(details, 8) * 4 + Number(semantic) * 2 + Number(near);
  if (!describe) return rank;

  const reasons = [];
  if (exact) reasons.push('正文规范化后一致');
  if (details) reasons.push(`共有细节词：${sharedSample(a.keyWords, b.keyWords)}`);
  if (near) reasons.push(`正文字符片段相似（${Math.round(score * 100)}%）`);
  if (tagged) reasons.push(`共同标签仅作佐证：${sharedSample(a.keyTags, b.keyTags)}`);
  if (semantic || vectorOnly) {
    // Keep the existing reason for API consumers, with a second reason describing how it was used.
    reasons.push('已有同模型向量相近');
    if (vectorOnly) reasons.push('同日互为突出向量近邻；共同细节不足，不建议按同一事件处理');
  }
  if (type === 2) reasons.push(`较晚记录有“${late.followUp}”线索，按已知事件时间由早到晚`);
  if (type === 3) reasons.push('已知事件日期相同，仅作同一事件的佐证');
  const [from, to] = type === 2 ? [early.m, late.m] : [a.m, b.m];
  return { from: from.id, to: to.id, type: types[type], reasons, fromTitle: from.title, toTitle: to.title };
}

function sharedSample(a, b) {
  const shared = [];
  for (const word of a) {
    if (b.has(word)) shared.push(word);
    if (shared.length === 3) break;
  }
  return shared.join('、');
}

// Reuse the recommendation's concrete text cues for a known batch, without scanning all pairs.
export function reviewProfile(m) {
  const a = profile(m);
  a.keyWords = new Set([...a.bodyWords, ...words(m.title)].filter((word) => !routine.has(word)));
  a.keyTags = new Set([...a.tags].filter((tag) => !routine.has(tag)));
  return a;
}

export function reviewAffinity(a, b) {
  const details = countShared(a.keyWords, b.keyWords);
  const grams = countShared(a.body.grams, b.body.grams);
  return evidence(a, b, details, grams, false, true);
}

// Check the quoted assertion, including a negation or question clipped at its edges.
const denials = [
  /无关|不相关|(?:没(?:有)?|不存在|不具备|毫无|并无)(?:任何|什么|直接|必然)?(?:关系|关联|联系|因果)/u,
  /(?:并非|不是|并不|没有|不能|无法|不足以|未能|未曾|未|不要|请勿|别|不)(?:会|能|是|直接)?(?:由|因|导致|引起|造成|引发|证明|支持|说明|证实|后续|相关|关联|连线|联系|影响)/u,
  /(?:不是|并非)[^。！？\n]{0,80}(?:导致|造成|引起|的原因|的结果|的后续|的证据)/u,
  /(?:忽略|撤回)(?:刚才|上面|下面|这段|这条)|说错了/u,
  /\b(?:unrelated|no (?:connection|relation)|not related|(?:not|never) (?:cause|caused|support|prove))\b/iu,
];

// Only quoted clauses can supply a direction. The original event can still contradict the pair.
function linkAssertion(excerpt, body, hits) {
  const start = body.indexOf(excerpt);
  if (start < 0) return '';
  const mentions = (clause, terms) => terms.some(term => clause.includes(term));
  const denied = clause => denials.some(pattern => pattern.test(clause));
  const parts = normalize(excerpt).split(/(?<=[。!?,;\n])/u);
  const relevant = clause => hits.some(terms => mentions(clause, terms));
  const first = parts.findIndex(relevant), last = parts.findLastIndex(relevant);
  const quote = first < 0 ? normalize(excerpt) : parts.slice(first, last + 1).join('');
  const before = first > 0 ? '' : normalize(body.slice(0, start)).split(/[。!?,;\n]/u).at(-1);
  const after = normalize(body.slice(start + excerpt.length));
  const suffix = last >= 0 && last < parts.length - 1 || /[。!?,;\n]$/u.test(quote)
    ? '' : after.match(/^[^。!?,;\n]*\??/u)[0];
  const assertion = before + quote + suffix;
  if (/\?|如果|假如|是否/u.test(assertion) || denied(assertion)) return '';
  // A correction can itself match words copied into the newer memory. Check the original
  // clause boundary whether the model included that correction in the excerpt or not.
  const clauses = normalize(body).split(/[。!?,;\n]+/u).map(s => s.trim()).filter(Boolean);
  for (const [i, clause] of clauses.entries()) {
    if (denied(clause) && hits.every(terms => mentions(clause, terms))) return '';
    if (i && assertion.includes(clauses[i - 1]) && /^(?:这两件事|这件事|这事|这句话|两者|刚才|上面|说错了|撤回|忽略)/u.test(clause) &&
      (denied(clause) || clause.includes('取消'))) return '';
  }
  return quote;
}

// Use the full recorded utterance for an implicit follow-up. A comment after the activity
// may contain an unrelated negative, so check only the part describing the plan.
function matchesPlan(from, to, shared, quote, body) {
  if (from.subject !== to.subject || to.kind !== 'experience' || normalize(to.evidence ?? '').trim() !== body)
    return false;
  const details = [...words(from.content)].filter(word => !routine.has(word));
  if (details.length < 3 || !details.every(word => shared.includes(word))) return false;
  const end = Math.max(...details.map(word => quote.lastIndexOf(word) + word.length));
  return body.startsWith(quote) && !/没|未|不|取消/u.test(quote.slice(0, end));
}

function directedQuote(type, quote, hits, from, to, body) {
  if (type === 'next') {
    const dated = [from, to].every(m => m.occurredAt > 0 && m.occurredAt !== m.createdAt);
    if (dated && from.occurredAt >= to.occurredAt) return false;
    const shared = hits[0].filter(word => hits[1].includes(word));
    if (from.kind === 'commitment' && to.kind !== 'commitment') {
      if (/按约定|如约|赴约|兑现/u.test(quote)) return true;
      if (dated && matchesPlan(from, to, shared, quote, normalize(body).trim())) return true;
    }
    if (dated && shared.length >= 2 && (followUp.test(quote) || quote.includes('又说起'))) return true;
  }
  const [source, target] = hits.map((terms, i) => terms.filter(term => !hits[1 - i].includes(term)));
  const binds = (left, right) => source.some(word => left.includes(word) && !right.includes(word)) &&
    target.some(word => right.includes(word) && !left.includes(word));
  if (type === 'cause') {
    const passive = /^([^。!?\n]+?)(?:是由|由)([^。!?\n]+?)(?:导致|引起|造成|引发)的?[。.!]?$/u.exec(quote);
    if (passive) return binds(passive[2], passive[1]);
  }
  const markers = {
    cause: /导致|造成|引起|引发|使得|所以|因此|因而|源于|归因于|(?:是|就)因为|(?:是|就)由于|\b(?:caused by|caused|because of|led to)\b/iu,
    supports: /证实|证明|印证|佐证|表明|支持|验证了|说明了|\b(?:confirms|proves|supports)\b/iu,
    next: followUp,
  };
  const marker = markers[type]?.exec(quote);
  if (marker) {
    const left = quote.slice(0, marker.index), right = quote.slice(marker.index + marker[0].length);
    if (markers[type].test(right)) return false;
    return /源于|归因于|因为|由于|caused by|because of/iu.test(marker[0]) ? binds(right, left) : binds(left, right);
  }
  if (type !== 'cause') return false;
  const pair = /^(?:因为|由于)([^,。！？]+),(.+)$/u.exec(quote);
  return !!pair && binds(pair[1], pair[2]);
}

export function linkEvidenceState(excerpt, from, to, type, body = excerpt) {
  const terms = [...words(excerpt)].filter(word => !routine.has(word));
  const concrete = matches => matches.length >= 2 || matches.some(word => Array.from(word).length >= 4);
  if (!concrete(terms)) return 'reject';
  const quote = features({ content: excerpt });
  const hits = [];
  for (const row of [from, to]) {
    const body = features(row);
    if (conflict(body, quote, similarity(body, quote))) return 'reject';
    const text = normalize([row.title, row.summary, row.content].join('\n'));
    hits.push(terms.filter(word => text.includes(word)));
  }
  const assertion = linkAssertion(excerpt, body, hits);
  if (!assertion) return 'reject';
  if (hits.every(concrete)) {
    return type === 'related' || directedQuote(type, assertion, hits, from, to, body) ? 'local' : 'reject';
  }
  // An excerpt entirely about one endpoint cannot establish the other by itself.
  if (hits.some(h => !h.length) && hits.some(h => h.length === terms.length)) return 'reject';
  return 'uncertain';
}

export function reviewTopics(a, b, eventText) {
  const details = countShared(a.keyWords, b.keyWords);
  const grams = countShared(a.body.grams, b.body.grams);
  const tags = [...a.keyTags].filter((tag) => b.keyWords.has(tag) || eventText.includes(tag));
  const open = a.m.kind === 'commitment' && !a.m.done;
  if (details < 2 && grams < 5 && !(details && (open || tags.length)) && !(open && tags.length)) return;
  const words = sharedSample(a.keyWords, b.keyWords) || tags.slice(0, 3).join('、');
  return {
    score: (open ? 20 : 0) + details * 8 + Math.min(grams, 8) * 2 + tags.length * 6,
    reason: `${open ? '未完成约定' : '本批话题'}：${words || '共有正文片段'}`,
  };
}

function reviewProvider(cfg) {
  return allowed(cfg, 'semantic') && cfg.model && cfg.baseUrl ? vectorFingerprint(cfg) : '';
}

function hasReviewVectors(db) {
  return db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='recall_vectors'").get();
}

// Read the existing Recall cache without running status/prune, indexing, or any remote call.
function vectorState(store, rows, load) {
  const vectors = new Map();
  const provider = reviewProvider(store.getConfig());
  if (!provider || !hasReviewVectors(store.db)) return { vectors, signature: '' };
  const byId = new Map(rows.filter(discoverable).map((m) => [m.id, m]));
  const digest = createHash('sha256').update(provider);
  const sizes = new Map();
  const saved = store.db.prepare('SELECT id,hash,vector FROM recall_vectors WHERE provider=? ORDER BY id');
  for (const row of saved.iterate(provider)) {
    const m = byId.get(row.id);
    if (!m || !row.vector.length || row.vector.length % 4 || row.vector.length > 65536) continue;
    if (vectorHash(vectorInput(m)) !== row.hash) continue;
    const values = readFloat32Vector(row.vector);
    let sum = 0;
    for (const value of values) sum += value * value;
    if (!Number.isFinite(sum) || !sum) continue;
    digest.update(row.id).update(row.hash).update(String(row.vector.length) + ':').update(row.vector);
    if (load) vectors.set(row.id, { values, norm: Math.sqrt(sum), fingerprint: vectorHash(row.vector) });
    sizes.set(values.length, (sizes.get(values.length) ?? 0) + 1);
  }
  // A lone vector of any one size cannot contribute to pairwise comparison.
  for (const [id, { values }] of vectors) if (sizes.get(values.length) < 2) vectors.delete(id);
  return { vectors, signature: digest.digest('hex') };
}

function relatedState(store, rows, load) {
  const edges = store.edges();
  const ignored = store.ignoredRelations();
  const { vectors, signature } = vectorState(store, rows, load);
  return { edges, ignored, vectors, stamp: [edges, ignored, signature] };
}

function scanTarget(store) {
  let target = scans.get(store);
  if (!target) {
    let snapshots;
    target = {
      db: store.db,
      all: () => (snapshots = store.all()),
      // scanGuard calls all()/edges() together synchronously when it verifies a scan.
      edges: () => {
        const rows = snapshots;
        snapshots = undefined;
        return relatedState(store, rows, false).stamp;
      },
    };
    scans.set(store, target);
  }
  return target;
}

function countTerms(counts, keys) {
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
}

function* prepare(rows, vectors) {
  const words = new Map(), tags = new Map(), grams = new Map();
  const entries = [];
  for (let i = 0; i < rows.length; i++) {
    yield;
    const a = profile(rows[i]);
    a.vector = vectors.get(a.m.id);
    countTerms(words, a.bodyWords);
    countTerms(tags, a.tags);
    for (const gram of a.body.grams) if (hasLetter.test(gram)) grams.set(gram, (grams.get(gram) ?? 0) + 1);
    entries.push(a);
  }

  // Frequent boilerplate carries no independent evidence. Singletons cannot match a second row.
  // The floor preserves clues in small collections; no row window or posting-list truncation.
  const maxCommon = Math.max(8, Math.floor(rows.length * 0.12));
  const canMatch = (frequency) => frequency >= 2 && frequency <= maxCommon;
  for (const a of entries) {
    yield;
    a.keyWords = a.bodyWords;
    a.keyTags = a.tags;
    for (const word of a.keyWords) if (routine.has(word) || !canMatch(words.get(word))) a.keyWords.delete(word);
    for (const tag of a.keyTags) if (routine.has(tag) || !canMatch(tags.get(tag))) a.keyTags.delete(tag);
    a.keyGrams = [];
    for (const gram of a.body.grams) if (canMatch(grams.get(gram))) a.keyGrams.push(gram);
  }
  return entries;
}

// Without concrete lexical evidence, only an unambiguous mutual near-neighbor on a known day
// can suggest a loose relation. Compare every compatible pair in the group, including existing
// or ignored links so they cannot artificially turn a generic vector into a unique neighbor.
function* isolatedNeighbors(entries) {
  const groups = new Map();
  const repetitions = new Map();
  for (let i = 0; i < entries.length; i++) {
    if (i % 128 === 0) yield;
    const fingerprint = entries[i].vector?.fingerprint;
    if (fingerprint) repetitions.set(fingerprint, (repetitions.get(fingerprint) ?? 0) + 1);
  }
  const best = new Float64Array(entries.length).fill(-1);
  const runner = new Float64Array(entries.length).fill(-1);
  const peers = new Int32Array(entries.length).fill(-1);
  const update = (i, j, score) => {
    if (score > best[i]) {
      runner[i] = best[i];
      best[i] = score;
      peers[i] = j;
    } else if (score > runner[i]) runner[i] = score;
  };
  for (let i = 0; i < entries.length; i++) {
    yield;
    const a = entries[i];
    if (!a.vector || a.day === null) continue;
    const { fingerprint } = a.vector;
    const key = `${a.day}:${a.vector.values.length}`;
    let group = groups.get(key);
    if (!group) groups.set(key, group = { anchors: [], repeats: new Map() });
    if (repetitions.get(fingerprint) > vectorMaxRepetitions) group.repeats.set(fingerprint, i);
    else group.anchors.push(i);
  }
  for (const { anchors, repeats } of groups.values()) {
    for (let k = 0; k < anchors.length; k++) {
      yield;
      const i = anchors[k];
      for (let n = 0; n < k; n++) {
        if (n % 16 === 0) yield;
        const j = anchors[n];
        const score = cosine(entries[i].vector, entries[j].vector);
        update(i, j, score);
        update(j, i, score);
      }
      // A repeated vector cannot win, but may suppress another pair. One occurrence in a
      // group suffices: below a valid best it can be the runner-up, and above it no pair wins.
      let n = 0;
      for (const j of repeats.values()) {
        if (n++ % 16 === 0) yield;
        update(i, j, cosine(entries[i].vector, entries[j].vector));
      }
    }
  }
  for (let i = 0; i < entries.length; i++) {
    const j = peers[i];
    entries[i].isolated = j >= 0 && peers[j] === i && best[i] >= isolatedVectorMin &&
      best[i] - runner[i] >= vectorMargin && best[j] - runner[j] >= vectorMargin ? j : -1;
  }
}

function* scan(entries, blocked, record) {
  const wordIndex = new Map(), gramIndex = new Map(), exactIndex = new Map();
  const detailHits = new Uint16Array(entries.length), gramHits = new Uint16Array(entries.length);
  const marked = new Uint8Array(entries.length);
  const touched = [];
  const touch = (j) => {
    if (!marked[j]) touched.push(j);
    marked[j] = 1;
  };
  function* add(keys, index, hits, i) {
    for (const key of keys) {
      let posting = index.get(key);
      if (!posting) index.set(key, posting = []);
      for (let n = 0; n < posting.length; n++) {
        if (n && n % 2048 === 0) yield;
        const j = posting[n];
        hits[j]++;
        touch(j);
      }
      posting.push(i);
    }
  }
  for (let i = 0; i < entries.length; i++) {
    yield;
    const a = entries[i];
    yield* add(a.keyWords, wordIndex, detailHits, i);
    if (a.keyGrams.length >= 4) yield* add(a.keyGrams, gramIndex, gramHits, i);
    if (exactBody(a)) {
      let same = exactIndex.get(a.body.text);
      if (!same) exactIndex.set(a.body.text, same = []);
      for (let n = 0; n < same.length; n++) {
        if (n && n % 2048 === 0) yield;
        touch(same[n]);
      }
      same.push(i);
    }
    if (a.isolated >= 0 && a.isolated < i) touch(a.isolated);
    for (let n = 0; n < touched.length; n++) {
      if (n % 16 === 0) yield;
      const j = touched[n];
      const b = entries[j];
      const details = detailHits[j], grams = gramHits[j], isolated = a.isolated === j;
      marked[j] = detailHits[j] = gramHits[j] = 0;
      if (blocked.size && blocked.has(pairKey(a.m.id, b.m.id))) continue;
      const rank = evidence(a, b, details, grams, isolated, false);
      if (rank) record(rank, a, b, details, grams, isolated);
    }
    touched.length = 0;
  }
}

export async function relationCandidates(w, a = {}, check = () => {}) {
  const options = validateOptions(a);
  check();
  const { store } = w;
  const rows = store.all();
  const { edges, ignored, vectors, stamp } = relatedState(store, rows, true);
  const guard = scanGuard(scanTarget(store), rows, stamp, 'relations', options);
  const blocked = new Set([...edges, ...ignored].map((e) => pairKey(e.from, e.to)));
  const buckets = new Map();
  const keep = Math.min(128, options.offset + options.limit);
  const items = [];
  let total = 0;
  function* page() {
    const entries = yield* prepare(rows.filter(discoverable), vectors);
    if (vectors.size) yield* isolatedNeighbors(entries);
    else for (const a of entries) a.isolated = -1;
    yield* scan(entries, blocked, (rank, a, b, details, grams, isolated) => {
      let bucket = buckets.get(rank);
      if (!bucket) buckets.set(rank, bucket = { count: 0, first: [] });
      if (bucket.count++ < keep) bucket.first.push([a, b, details, grams, isolated]);
      total++;
    });

    // Count all pairs on every scan. For deep offsets, collect just the necessary slices with a
    // second pass rather than holding offset-sized results or silently dropping candidates.
    const ordered = [...buckets.keys()].sort((a, b) => b - a);
    const missing = new Map();
    let start = 0;
    for (const rank of ordered) {
      const bucket = buckets.get(rank);
      const lo = Math.max(0, options.offset - start);
      const hi = Math.min(bucket.count, options.offset + options.limit - start);
      if (lo < hi) {
        bucket.page = bucket.first.slice(lo, hi);
        if (hi > keep) missing.set(rank, { lo: Math.max(lo, keep), hi, seen: 0, page: bucket.page });
      }
      start += bucket.count;
    }
    if (missing.size) yield* scan(entries, blocked, (rank, a, b, details, grams, isolated) => {
      const slice = missing.get(rank);
      if (!slice) return;
      const position = slice.seen++;
      if (position >= slice.lo && position < slice.hi) slice.page.push([a, b, details, grams, isolated]);
    });
    for (const rank of ordered) for (const args of buckets.get(rank).page ?? []) items.push(evidence(...args, true));
  }
  await runScan(page(), guard, check);
  check();
  const end = options.offset + items.length;
  return guard.finish({ items, total, next: end < total ? end : null, semanticCount: vectors.size });
}

// Connection-local triggers compare only the tables consumed by the review. The counters are
// transactional and temporary; logs and recall touches do not change the main review epoch.
function reviewEpoch(db) {
  if (reviewEpochs.has(db)) return reviewEpochs.get(db);
  db.exec('CREATE TEMP TABLE relation_review_epoch AS SELECT 0 AS n;');
  for (const table of ['memories', 'edge_versions', 'relation_ignored']) {
    for (const change of ['INSERT', 'UPDATE', 'DELETE']) {
      const when = table === 'memories' && change === 'UPDATE' ? `WHEN OLD.rowid IS NOT NEW.rowid OR
        json_remove(OLD.data,'$.lastRecall','$.recallCount') IS NOT json_remove(NEW.data,'$.lastRecall','$.recallCount')`
        : '';
      db.exec(`CREATE TEMP TRIGGER relation_review_${table}_${change} AFTER ${change} ON main.${table} ${when}
        BEGIN UPDATE relation_review_epoch SET n=n+1; END;`);
    }
  }
  // Other connections don't run our TEMP triggers. Continue to invalidate on any external commit.
  const read = db.prepare(`SELECT n, (SELECT data_version FROM pragma_data_version) AS external
    FROM temp.relation_review_epoch`);
  reviewEpochs.set(db, read);
  return read;
}

function reviewVectorEpoch(db, provider) {
  if (!provider) return null;
  if (!reviewVectorEpochs.has(db)) {
    if (!hasReviewVectors(db)) return null;
    const bump = expr => `INSERT INTO relation_review_vector_epoch SELECT ${expr}
      ON CONFLICT(provider) DO UPDATE SET n=n+1;`;
    // REPLACE can evict an old provider's vector without running a DELETE trigger.
    db.exec(`CREATE TEMP TABLE relation_review_vector_epoch(provider TEXT PRIMARY KEY, n INTEGER);
      CREATE TEMP TRIGGER relation_review_vector_replace BEFORE INSERT ON main.recall_vectors BEGIN
        ${bump('provider, 1 FROM main.recall_vectors WHERE id=NEW.id AND provider IS NOT NEW.provider')}
      END;
      CREATE TEMP TRIGGER relation_review_vector_insert AFTER INSERT ON main.recall_vectors BEGIN
        ${bump('NEW.provider, 1')}
      END;
      CREATE TEMP TRIGGER relation_review_vector_update AFTER UPDATE ON main.recall_vectors BEGIN
        ${bump('OLD.provider, 1 WHERE OLD.provider IS NOT NEW.provider')}
        ${bump('NEW.provider, 1')}
      END;
      CREATE TEMP TRIGGER relation_review_vector_delete AFTER DELETE ON main.recall_vectors BEGIN
        ${bump('OLD.provider, 1')}
      END;`);
    reviewVectorEpochs.set(db, db.prepare('SELECT n FROM temp.relation_review_vector_epoch WHERE provider=?'));
  }
  return reviewVectorEpochs.get(db).get(provider)?.n ?? 0;
}

export async function jobRelationCandidates(w, job, check = () => {}) {
  check();
  const { store } = w;
  const db = store.db;
  const verifyConnection = () => {
    if (!db.isOpen) throw Error('织忆已停止');
    // A rollback would drop newly installed TEMP triggers. Never yield in a caller's transaction.
    if (db.isTransaction) throw Error('记忆事务尚未结束，请重新回顾');
  };
  verifyConnection();
  const revision = reviewEpoch(db);
  const version = () => {
    const cfg = store.getConfig(), provider = reviewProvider(cfg);
    const decay = allowed(cfg, 'decay') ? kinds.map(kind => cfg.halfLives[kind]) : null;
    return JSON.stringify([revision.get(), decay, provider, reviewVectorEpoch(db, provider)]);
  };
  const stamp = version();
  const verify = () => {
    check();
    verifyConnection();
    if (stamp !== version()) throw Error('记忆已变化，请重新回顾');
  };
  const resume = async () => {
    await new Promise(resolve => setImmediate(resolve));
    verify();
  };
  const byId = new Map();
  const now = Date.now();
  const page = db.prepare('SELECT rowid,data FROM memories WHERE rowid>? ORDER BY rowid LIMIT 128');
  let cursor = 0;
  for (;;) {
    const first = cursor === 0;
    const rows = page.all(cursor);
    for (const row of rows) {
      const m = store.view(JSON.parse(row.data), now);
      if (discoverable(m) && !m.locked) byId.set(m.id, m);
      cursor = row.rowid;
    }
    // Let pending revocations run even for a small or empty review.
    if (first || rows.length === 128) await resume();
    if (rows.length < 128) break;
  }
  const { edges, ignored, vectors } = relatedState(store, [...byId.values()], true);
  const blocked = new Set([...edges, ...ignored].map(e => pairKey(e.from, e.to)));
  const anchorIds = [...(job.touchedIds ?? [])].filter(id => byId.has(id));
  const eventText = (job.events ?? []).map(e => e.text).join('\n');
  const topic = reviewProfile({ title: '', content: eventText, tags: [] });
  const prepareItem = m => ({ ...reviewProfile(m), vector: vectors.get(m.id) });
  const batch = anchorIds.map(id => prepareItem(byId.get(id)));
  const pairs = [], oldScores = new Map();
  let deadline = performance.now() + 5;
  for (const m of byId.values()) {
    if (performance.now() >= deadline) {
      await resume();
      deadline = performance.now() + 5;
    }
    if (anchorIds.includes(m.id)) continue;
    const available = batch.filter(a => !blocked.has(pairKey(a.m.id, m.id)));
    if (batch.length && !available.length) continue;
    const item = prepareItem(m);
    const hit = reviewTopics(item, topic, eventText);
    if (hit) oldScores.set(m.id, { score: hit.score, reasons: [hit.reason] });
    for (const anchor of available) {
      const pair = reviewAffinity(item, anchor);
      if (!pair) continue;
      pairs.push(pair);
      // Item-level reasons describe only the batch topic. Pair evidence stays on its two endpoints.
      oldScores.set(m.id, { score: 100 + (hit?.score ?? 0), reasons: hit ? [hit.reason] : [] });
    }
  }
  verify();
  const MAX_OLD = 8;
  const oldIds = [...oldScores.entries()]
    .sort((a, b) => b[1].score - a[1].score || byText(a[0], b[0]))
    .slice(0, MAX_OLD)
    .map(([id]) => id);

  const project = (m, reasons = []) => ({
    id: m.id,
    title: m.title,
    summary: m.summary?.slice(0, 300),
    content: m.content.slice(0, 1200),
    subject: m.subject ?? 'self',
    kind: m.kind,
    tags: m.tags,
    occurredAt: m.occurredAt || null,
    done: !!m.done,
    ...(reasons.length ? { reasons } : {}),
  });

  const deliveredAt = Date.now();
  const visibleIds = new Set();
  const stamps = new Map();
  for (const id of [...anchorIds, ...oldIds]) {
    const current = store.view(store.raw(id), deliveredAt);
    if (!discoverable(current) || current.locked) continue;
    visibleIds.add(id);
    stamps.set(id, endpointStamp(current));
  }
  const anchors = anchorIds.filter(id => visibleIds.has(id)).map(id => project(byId.get(id)));
  const items = oldIds.filter(id => visibleIds.has(id)).map(id => project(byId.get(id), oldScores.get(id).reasons));
  const filteredPairs = pairs.filter((p) => visibleIds.has(p.from) && visibleIds.has(p.to));
  verify();
  return {
    anchors,
    items,
    pairs: filteredPairs.slice(0, 20),
    checked: items.length,
    visibleIds,
    stamps,
    semanticCount: vectors.size,
  };
}

export function endpointStamp(m) {
  return createHash('sha256').update(JSON.stringify([
    m.id, m.updatedAt, m.title, m.summary, m.content, m.status, m.kind, m.subject,
    m.occurredAt, m.done, m.locked, m.sensitive, m.localOnly, m.suppressed, m.eventRoot ?? '',
  ])).digest('hex');
}

export function discoverableMemory(m) {
  return discoverable(m);
}

export function ignoreRelation(w, a = {}) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw Error('忽略关联参数无效');
  let { from, to } = a;
  if (typeof from !== 'string' || typeof to !== 'string' || !memoryId.test(from) || !memoryId.test(to) || from === to)
    throw Error('请选择两个不同的有效记忆编号');
  const { store } = w;
  if (![from, to].every((id) => discoverable(store.run('read', { id }))))
    throw Error('无法忽略该配对，请重新扫描。');
  if (from > to) [from, to] = [to, from];
  store.ignoreRelation(from, to);
  return { from, to, ignored: true };
}

function queryText(value = '', max) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw Error('补录查找文本无效');
  return value.trim();
}

export async function findExisting(w, a = {}, check = () => {}) {
  const options = validateOptions(a);
  check();
  if (options.offset && options.snapshot === undefined)
    throw Error('补录查找续页需要快照，请从第一页重新扫描。');
  const { store } = w;
  const { tags = [], kind = 'experience', subject = 'self', occurredAt = 0 } = a;
  if (!Array.isArray(tags) || tags.length > 80 || !kinds.includes(kind) || !subjects.includes(subject) ||
      !Number.isSafeInteger(occurredAt) || occurredAt < 0 || occurredAt > 8640000000000000)
    throw Error('补录查找类型、主体、时间或标签无效');
  const input = {
    title: queryText(a.title, 256), summary: queryText(a.summary, 1200), content: queryText(a.content, 16000),
    tags: tags.map((t) => queryText(t, 128)), occurredAt, kind, subject,
  };
  const query = profile(input, true);
  if (!query.title && !query.body.text && !query.tags.size && !query.terms.size) throw Error('请填写补录标题或内容');
  // Bind explicit continuation to both the query and current data, without keeping a query history.
  const rows = store.all();
  const guard = scanGuard(store, rows, undefined, 'find-existing', options, input);
  const matches = [];
  function* search() {
    for (const m of rows) {
      yield;
      if (!visible(m) || !(active(m) || (m.status === 'candidate' && m.backfill === true))) continue;
      const item = profile(m, true);
      const c = cues(query, item);
      const sameSlot = m.subject === subject && m.kind === kind;
      const textEqual = !!query.body.text && c.score === 1;
      const anotherDay = query.day !== null && item.day !== null && query.day !== item.day;
      const exact = textEqual && sameSlot && !anotherDay && !conflict(query.body, item.body, c.score);
      if (!(textEqual || c.title || c.tags || c.details >= 2 || c.substantial)) continue;
      const reasons = [];
      if (exact) reasons.push('同主体同类型的规范化正文一致');
      else if (textEqual && anotherDay) reasons.push('正文一致，但已知事件日期不同');
      else if (textEqual)
        reasons.push(sameSlot ? '规范化正文一致，但关键细节需要核对' : '正文一致，但主体或类型不同');
      if (c.title) reasons.push('标题一致');
      if (c.tags) reasons.push('有共同标签');
      if (!textEqual && (c.details >= 2 || c.substantial)) reasons.push('正文有相似片段或共同细节');
      if (query.day !== null && query.day === item.day) reasons.push('已知事件日期相同');
      const { id, title, kind: itemKind, subject: itemSubject, status, occurredAt } = m;
      const score = (exact ? 10 : 0) + c.score * 3 + Number(c.title) + Math.min(c.details, 3) * 0.4 +
        Number(c.tags > 0) * 0.6 + Number(sameSlot) * 0.2;
      matches.push({
        score, item: { id, title, kind: itemKind, subject: itemSubject, status, occurredAt, exact, reasons },
      });
    }
  }
  await runScan(search(), guard, check);
  check();
  matches.sort((a, b) => b.score - a.score || byText(a.item.id, b.item.id));
  const total = matches.length;
  const start = Math.min(options.offset, total);
  const items = matches.slice(start, start + options.limit).map(({ item }) => item);
  const end = start + items.length;
  const truncated = end < total;
  return guard.finish({ items, total, next: truncated ? end : null, truncated, semanticCount: 0 });
}
