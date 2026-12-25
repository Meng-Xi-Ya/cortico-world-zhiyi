import { runScan, scanGuard } from './scan.js';

export const THRESHOLD = 0.72;
export const normalize = (text) => text.normalize('NFKC').toLowerCase();
export const compact = (text) => normalize(text).replace(/[\s\p{P}]/gu, '');
export const pairKey = (a, b) => (a < b ? `${a}/${b}` : `${b}/${a}`);

function numberFacts(text) {
  return (
    normalize(text)
      .match(/[+\-−]?\d+(?:[.,:/-]\d+)*(?:%|°[cf])?/gu)
      ?.map((t) => t.replace('−', '-')) ?? []
  );
}
const stanceVerbs = new Map([
  ['没有', '有'], ['不可', '可以'], ['禁止', '允许'], ['讨厌', '喜欢'],
]);
const stanceClause =
  /^(.{0,24}?)(?:(不喜欢|讨厌|不喝|不可以|不可|不能|不会|没有|不想|不接受|不吃|不去|不同意|不允许|禁止)|(喜欢|喝|可以|能|会|有|想|接受|吃|去|同意|允许))(.{2,100})$/u;

function stanceFacts(text) {
  const facts = new Map();
  for (const s of normalize(text.slice(0, 1600))
    .split(/[。！？!?；;\n]/u)
    .slice(0, 16)) {
    const m = stanceClause.exec(s.trim());
    if (!m) continue;
    const [, who, neg, pos, what] = m;
    const verb = neg ? (stanceVerbs.get(neg) ?? neg.slice(1)) : pos;
    const key = `${compact(who)}|${verb}|${compact(what)}`;
    facts.set(key, (facts.get(key) ?? 0) | (neg ? 1 : 2));
  }
  return facts;
}
export function features(m, text = compact(m.content), near = true) {
  const grams = new Set();
  const segments =
    text.length <= 600
      ? [text]
      : [
          text.slice(0, 200),
          text.slice(Math.floor(text.length / 2) - 100, Math.floor(text.length / 2) + 100),
          text.slice(-200),
        ];
  for (const part of near ? segments : []) {
    const chars = Array.from(part);
    for (let i = 1; i < chars.length; i++) grams.add(chars[i - 1] + chars[i]);
  }
  return {
    m, text, grams, size: grams.size,
    numbers: JSON.stringify(numberFacts(m.content)),
    stances: stanceFacts(m.content),
  };
}
export function conflict(a, b, score) {
  for (const [key, x] of a.stances) {
    const y = b.stances.get(key);
    if (y && x !== y && (x | y) === 3) return '相同对象附近出现相反表述，可能是矛盾，也可能是变化。';
  }
  if (score >= THRESHOLD && a.numbers !== b.numbers)
    return '相似文本中的数字、日期、时间或符号不同，请核对是否为同一事实。';
  return '';
}
export function similarity(a, b, overlap) {
  if (a.text && a.text === b.text) return 1;
  if (a.size < 5 || b.size < 5) return 0;
  if (overlap === undefined) {
    overlap = 0;
    for (const g of a.grams) if (b.grams.has(g)) overlap++;
  }
  // The sample cannot establish exact equality. Reserve even a rounded 100% for equal full text.
  return Math.min(
    0.99,
    (2 * overlap) / (a.size + b.size),
    Math.min(a.text.length, b.text.length) / Math.max(a.text.length, b.text.length)
  );
}

// Each pair is visited once. Exact matches include short texts and rows outside the near window.
export function* scanPairs(rows, nearCount, edges, visitor) {
  const explicit = new Set(edges.filter(e => e.type === 'conflict').map(e => pairKey(e.from, e.to)));
  const exact = new Map();
  const indexes = new Map();
  const prior = [];
  // At most 599 distinct bigrams per sampled text. Count intersections without retaining pair lists.
  const hits = new Uint16Array(nearCount);
  const touched = [];

  function classify(a, b, score) {
    if (score < 0.42) return;
    if (explicit.size && explicit.has(pairKey(a.m.id, b.m.id))) return;
    const reason = conflict(a, b, score);
    if (reason) visitor.conflict?.(a.m, b.m, reason);
    else if (score >= THRESHOLD) visitor.duplicate(a.m, b.m, Math.round(score * 100), a.text === b.text);
  }

  for (const [i, m] of rows.entries()) {
    if (i && i % 16 === 0) yield;
    visitor.row?.(m);
    const text = compact(m.content);
    if (!text) continue;
    const slot = `${m.subject ?? 'self'}/${m.kind}`;
    const group = exact.get(text) ?? new Map();
    const same = group.get(slot) ?? [];
    if (visitor.attribution) {
      for (const others of group.values()) {
        const representative = rows[others[0]];
        if (representative.subject !== m.subject) visitor.attribution(m, representative);
      }
    }
    const near = i < nearCount;
    const a = near || same.length ? features(m, text, near) : null;
    for (const [k, j] of same.entries()) {
      if (k && k % 4096 === 0) yield;
      prior[j] ??= features(rows[j], text, false);
      classify(a, prior[j], 1);
    }
    same.push(i);
    group.set(slot, same);
    exact.set(text, group);
    if (!near) {
      prior[i] = a;
      continue;
    }

    const index = indexes.get(slot) ?? new Map();
    indexes.set(slot, index);
    // Partition grams by identical posting lists. Each group's first encountered gram
    // determines candidate order, just as when walking the individual lists.
    const active = new Map();
    for (const gram of a.grams) {
      const posting = index.get(gram);
      const grams = active.get(posting);
      if (grams) grams.push(gram);
      else active.set(posting, [gram]);
    }
    for (const [posting, grams] of active) {
      if (!posting) {
        const next = { rows: [i], size: grams.length };
        for (const gram of grams) index.set(gram, next);
        continue;
      }
      const weight = grams.length;
      let k = 0;
      for (const j of posting.rows) {
        if (k && k % 4096 === 0) yield;
        k++;
        if (hits[j] === 0) touched.push(j);
        hits[j] += weight;
      }
      // Extending only some grams splits the class; inactive grams keep the old list.
      if (weight === posting.size) posting.rows.push(i);
      else {
        posting.size -= weight;
        const next = { rows: posting.rows.slice(), size: weight };
        next.rows.push(i);
        for (const gram of grams) index.set(gram, next);
      }
    }
    for (const [k, j] of touched.entries()) {
      if (k && k % 4096 === 0) yield;
      const b = prior[j];
      if (b.text !== text) classify(a, b, similarity(a, b, hits[j]));
      hits[j] = 0;
    }
    touched.length = 0;
    a.grams = null;
    prior[i] = a;
  }
}

// Keep only the requested page, even when a large group contributes many thousands of pairs.
export async function duplicatePage(store, rows, options, check, all = rows, scope = 'duplicates') {
  const { offset = 0, limit = 8 } = options;
  const edges = store.edges();
  const guard = scanGuard(store, all, edges, scope, options);
  const items = [];
  let total = 0;
  const steps = scanPairs(rows, rows.length, edges, {
    duplicate(a, b, score) {
      if (total++ >= offset && items.length < limit) {
        items.push({ from: a.id, to: b.id, similarity: `${score}%` });
      }
    },
  });
  await runScan(steps, guard, check);
  const end = offset + items.length;
  return guard.finish({
    total, items, next: end < total ? end : null,
    scanned: rows.length, nearScanned: rows.length, complete: true, truncated: items.length < total,
  });
}
