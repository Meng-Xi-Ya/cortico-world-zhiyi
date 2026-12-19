import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { defaults } from '../src/config.js';
import { Quality } from '../src/quality.js';
import { conflict, duplicatePage, features, pairKey, scanPairs, similarity, THRESHOLD } from '../src/similarity.js';
import { Store } from '../src/store.js';

const sequence = (start, size) => String.fromCharCode(...Array.from({ length: size }, (_, i) => start + i));
const row = (id, content, subject = 'self', kind = 'experience') => ({ id, content, subject, kind });

const opposites = [
  ['小明可以外出', '小明不可以外出'],
  ['同意公开这份记录', '不同意公开这份记录'],
  ['我喜欢每个周末一起去公园散步', '我讨厌每个周末一起去公园散步'],
  ['我喜欢每个周末一起去公园散步', '我不喜欢每个周末一起去公园散步'],
];
for (const [positive, negative] of opposites) {
  const a = features(row('a', positive)), b = features(row('b', negative));
  const score = similarity(a, b);
  assert.match(conflict(a, b, score), /相反表述/);
  assert.match(conflict(b, a, score), /相反表述/);
  assert.equal(conflict(a, a, 1), '');
}

const whole = sequence(0xe000, 1200);
const changed = whole.slice(0, 240) + sequence(0xe800, 240) + whole.slice(480);
const a = features(row('a', whole)), b = features(row('b', changed));
assert.equal(a.text.length, 1200);
assert.equal(b.text.length, 1200);
assert.deepEqual(a.grams, b.grams, 'all three samples match despite a 240-character difference');
assert.equal(Math.round(similarity(a, b) * 100), 99);
assert.equal(similarity(a, features(row('c', `${whole}。`))), 1);

// These entry points all share the same rounding rule and the preview must block opposites.
const db = new DatabaseSync(':memory:');
try {
  const store = new Store(db, defaults);
  const quality = new Quality(store);
  const make = (content) => store.run('create', { content }, true);
  const keep = make(whole), dup = make(changed);
  const preview = (keepId, duplicateId) => quality.run('qualityPreview', { keepId, duplicateId });
  assert.equal(preview(keep.id, dup.id).score, 99);
  const report = await quality.run('qualityScan', { full: true });
  assert.equal(report.duplicates[0].score, 99);
  assert.equal((await duplicatePage(store, store.all(), { offset: 0, limit: 8 })).items[0].similarity, '99%');
  for (const [positive, negative] of opposites) {
    assert.throws(() => preview(make(positive).id, make(negative).id), /相反表述/);
  }
} finally {
  db.close();
}

// Reference scanner uses separate posting lists and insertion-ordered hits, not posting groups.
function reference(rows, nearCount, edges, record) {
  const indexes = new Map();
  const prior = rows.map((m) => features(m));
  for (const [i, a] of prior.entries()) {
    const { subject, kind, id } = a.m;
    const slot = `${subject}/${kind}`;
    if (!indexes.has(slot)) indexes.set(slot, new Map());
    const index = indexes.get(slot);
    const classify = (b, score) => {
      if (score < 0.42 || edges.some((e) => pairKey(e.from, e.to) === pairKey(id, b.m.id))) return;
      const problem = conflict(a, b, score);
      if (problem) record.conflict(a.m, b.m, problem);
      else if (score >= THRESHOLD) record.duplicate(a.m, b.m, Math.round(score * 100), a.text === b.text);
    };
    for (let j = 0; j < i; j++) {
      const b = prior[j];
      if (a.text && b.text === a.text && b.m.subject === subject && b.m.kind === kind) classify(b, 1);
    }
    if (i >= nearCount) continue;
    const hits = new Map();
    for (const g of a.grams) {
      const ids = index.get(g) ?? [];
      for (const j of ids) hits.set(j, (hits.get(j) ?? 0) + 1);
      ids.push(i);
      index.set(g, ids);
    }
    for (const [j, overlap] of hits) {
      const b = prior[j];
      if (a.text !== b.text) {
        assert.equal(similarity(a, b, overlap), similarity(a, b));
        classify(b, similarity(a, b, overlap));
      }
    }
  }
}

const template = sequence(0xe000, 40);
const mixed = Array.from({ length: 128 }, (_, i) => {
  const start = (i * 7) % 35;
  const remove = (i * 7) % 6;
  const text = template.slice(0, start) + sequence(0xe040 + i % 12, 2) + template.slice(start + remove);
  return row(`mixed${i}`, i % 5 === 0 ? template : text, i % 9 ? 'self' : 'owner', i % 7 ? 'fact' : 'habit');
});
mixed.splice(4, 0, row('positive', opposites[0][0]), row('negative', opposites[0][1]));
const edges = [{ from: 'mixed5', to: 'mixed10', type: 'conflict' }];
const capture = (out) => ({
  duplicate(x, y, ...data) { out.push(['duplicate', x.id, y.id, ...data]); },
  conflict(x, y, ...data) { out.push(['conflict', x.id, y.id, ...data]); },
});
for (const nearCount of [0, 52, mixed.length]) {
  const expected = [], actual = [];
  reference(mixed, nearCount, edges, capture(expected));
  for (const _ of scanPairs(mixed, nearCount, edges, capture(actual))) { /* Consume the scan. */ }
  assert.deepEqual(actual, expected, `match original pair coverage and order at nearCount=${nearCount}`);
}

const common = sequence(0x4e00, 179);
const dense = Array.from({ length: 1500 }, (_, i) => row(`dense${i}`, common + sequence(0xe000 + i, 1)));
const rounds = process.argv.includes('--benchmark') ? 4 : 1;
for (let turn = 0; turn < rounds; turn++) {
  let count = 0, yields = 0, maxBatch = 0;
  const start = performance.now();
  let last = start;
  for (const _ of scanPairs(dense, dense.length, [], { duplicate() { count++; } })) {
    yields++;
    const now = performance.now();
    maxBatch = Math.max(maxBatch, now - last);
    last = now;
  }
  assert.equal(count, dense.length * (dense.length - 1) / 2);
  assert(yields > 0, 'dense scans offer scheduling opportunities');
  const end = performance.now();
  maxBatch = Math.max(maxBatch, end - last);
  console.log(`dense similarity: ${(end - start).toFixed(1)} ms, ${count} pairs, ${yields} yields, ` +
    `${maxBatch.toFixed(1)} ms max batch`);
}
