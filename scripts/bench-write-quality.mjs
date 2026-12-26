import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { defaults } from '../src/config.js';
import { Store } from '../src/store.js';
import { checkWrite } from '../src/write-check.js';
import { compact, features, similarity } from '../src/similarity.js';

const date = Date.UTC(2025, 8, 12, 4);
const lamp = '我和主人在南山小屋一起做了一盏彩色玻璃台灯';
// Independent labels, not inferred from the threshold. Include difficult paraphrases and distractors.
const cases = [
  ['short', '喝茶', '喝茶！', 'duplicate'],
  ['punctuation', '青·石·巷·口·听·雨', '青石巷口听雨', 'duplicate'],
  ['order', lamp, '我在南山小屋和主人一起做了一盏彩色玻璃台灯', 'pause'],
  ['addition', '我在河畔试用了新买的木质三脚架', '我在河畔试用了新买的木质三脚架拍照', 'pause'],
  ['rewrite', '我在森林公园里拍下漂亮的金色枫叶', '我在森林公园拍下了金色枫叶', 'pause'],
  ['paraphrase', '从码头坐渡轮去小岛', '搭船从港口出发前往岛上', 'pause'],
  ['other-day', '我沿着堤坝跑完了晨练路线', '我沿着堤坝跑完了晨练路线', 'save', { occurredAt: date + 86400000 }],
  ['subject', '去展厅参加了水彩课程', '去展厅参加了水彩课程', 'save', { subject: 'owner' }],
  ['negation', '主人喜欢在周末去河边公园散步', '主人不喜欢在周末去河边公园散步', 'save'],
  ['number', '我在东门乘坐12路公交车到美术馆', '我在东门乘坐21路公交车到美术馆', 'save'],
  ['topic', '今天学习了陶器的釉色调配', '今天学习了陶器的烧制方法', 'save'],
  ['short-topic', '夜跑', '夜读', 'save'],
];

const round1 = n => Math.round(n * 10) / 10;
const round2 = n => Math.round(n * 100) / 100;
const outcome = (result, expectedId) => {
  if (result?.duplicate) return result.id === expectedId ? 'duplicate' : 'wrong-id';
  if (result?.saved === false) return result.candidates[0].id === expectedId ? 'pause' : 'wrong-id';
  return 'save';
};
const check = async (w, request) => {
  const { result } = (await checkWrite(w, request, null, () => {}))();
  return result;
};

// Count page reads of the near-duplicate scan (src/write-check.js pages()). A full prefix build
// starts at 0; a reused batch reads only tail pages after the last indexed rowid.
function trackPages(db) {
  const starts = [];
  const prepare = db.prepare.bind(db);
  db.prepare = sql => {
    const statement = prepare(sql);
    if (sql.startsWith('SELECT rowid,canonical FROM memories')) {
      const all = statement.all.bind(statement);
      statement.all = after => { starts.push(after); return all(after); };
    }
    return statement;
  };
  return starts;
}
async function timed(w, request, starts) {
  starts.length = 0;
  const begin = performance.now();
  const result = await check(w, request);
  return { ms: performance.now() - begin, result, pages: starts.slice() };
}

// ---------------------------------------------------------------------------
// Existing 12-case quality suite. Labels and assertions are kept as they were.
// ---------------------------------------------------------------------------
{
  const db = new DatabaseSync(':memory:');
  const store = new Store(db, defaults);
  const ids = cases.map(([, content]) => store.run('create', { content, title: '样本', occurredAt: date }, true).id);
  const w = { db, store, jobs: {} };
  let count = cases.length;
  for (const size of [100, 1000, 5000, 10000]) {
    db.exec('BEGIN');
    while (count < size) store.modify('create', { content: `展览资料第${count++}期，例行记录灯光调试与维护。` }, true);
    db.exec('COMMIT');
    const missed = [], wrong = [], ftsMissed = [], scores = [];
    const job = { id: 'batch' };
    for (const [i, [label, before, content, expected, extra]] of cases.entries()) {
      const input = { action: 'create', occurredAt: date, content, ...extra };
      const body = Array.from(compact(content));
      const terms = body.slice(2).map((_, j) => `"${body.slice(j, j + 3).join('')}"`);
      const hit = terms.length && db.prepare('SELECT 1 FROM memory_fts WHERE memory_fts MATCH ? AND id=?')
        .get(terms.join(' OR '), ids[i]);
      if (!hit && expected !== 'save') ftsMissed.push(label);
      scores.push([label, Math.round(100 * similarity(features({ content: before }), features(input)))]);
      const inspect = async scoped => {
        w.jobs.job = scoped ? job : null;
        const request = scoped ? { ...input, jobId: job.id } : input;
        return outcome(await check(w, request), ids[i]);
      };
      const actual = await inspect(false);
      assert.equal(await inspect(true), actual, `batch parity: ${label}`);
      if (actual !== expected) (actual === 'save' ? missed : wrong).push(label);
    }
    if (size === 100) console.log('Dice %', Object.fromEntries(scores));
    console.log({ size, missed, wrong, ftsMissed });
    assert.deepEqual(wrong, []);
    assert.deepEqual(missed, ['rewrite', 'paraphrase']);
  }
  db.close();
}

// ---------------------------------------------------------------------------
// Tail regressions share one flow: fill a prefix, put a similar candidate in the tail, then
// check the first batch, a reused batch, and a reused batch after an unrelated write.
// 20k: prefix capped by 20,000 entries. 4M: prefix capped by 4,000,000 UTF-16 code units.
// ---------------------------------------------------------------------------
async function runTail(scenario, { prefixRows, targetRow, fill, check }) {
  const db = new DatabaseSync(':memory:');
  const store = new Store(db, defaults);
  const buildStart = performance.now();
  db.exec('BEGIN');
  fill(store);
  db.exec('COMMIT');
  const buildMs = performance.now() - buildStart;
  const extra = check?.(db) ?? {};
  const query = '我把海边的白色贝壳做成了风铃挂在窗前';
  const target = store.run('create', { content: query + '留念', occurredAt: date }, true);
  const row = db.prepare('SELECT rowid FROM memories WHERE id=?').get(target.id).rowid;
  assert.equal(row, targetRow, `${scenario}: 相似候选行号`);
  assert.equal(db.prepare('SELECT count(*) n FROM memories').get().n, targetRow, `${scenario}: 行数`);

  const starts = trackPages(db);
  const w = { db, store, jobs: {} };
  const job = { id: 'tail-' + scenario };
  w.jobs.job = job;
  const request = { action: 'create', occurredAt: date, content: query, jobId: job.id };

  const first = await timed(w, request, starts);
  assert.equal(outcome(first.result, target.id), 'pause', `${scenario}: 首次批次应命中尾段候选`);
  assert.equal(first.pages[0], 0, `${scenario}: 首次批次应从头建立前缀索引`);
  assert.ok(first.pages.includes(prefixRows), `${scenario}: 前缀应在第 ${prefixRows} 条封顶，尾段从其后开始`);

  const reuse = await timed(w, request, starts);
  assert.equal(outcome(reuse.result, target.id), 'pause', `${scenario}: 复用批次应命中尾段候选`);
  assert.equal(reuse.pages[0], prefixRows, `${scenario}: 复用批次应从第 ${prefixRows} 条之后的尾段开始`);
  assert.ok(!reuse.pages.includes(0), `${scenario}: 复用批次不应重建前缀索引`);

  // A batch write between checks changes epoch.added; a full index must still be reused.
  const filler = '我在后院给薄荷浇了水';
  const unrelated = await timed(w, { ...request, content: filler }, starts);
  assert.equal(outcome(unrelated.result, target.id), 'save', `${scenario}: 批次内无关条目应可保存`);
  assert.ok(!unrelated.pages.includes(0), `${scenario}: 无关条目不应触发前缀重建`);
  store.run('create', { content: filler, occurredAt: date }, true);
  const afterWrite = await timed(w, request, starts);
  assert.equal(outcome(afterWrite.result, target.id), 'pause', `${scenario}: 批次内新增写入后仍应命中尾段候选`);
  assert.ok(!afterWrite.pages.includes(0), `${scenario}: 满索引在批次内新增写入后不应重建`);
  assert.equal(afterWrite.pages[0], prefixRows, `${scenario}: 批次内新增写入后仍只扫尾页`);

  db.close();
  return { first, reuse, unrelated, afterWrite, buildMs, targetRow: row, extra };
}

// 20,000 entries fill the prefix; the candidate is row 20,001.
{
  const PREFIX = 20_000;
  const run = await runTail('tail-20001', {
    prefixRows: PREFIX, targetRow: PREFIX + 1,
    fill: store => {
      for (let i = 0; i < PREFIX; i++) store.modify('create', { content: `展览资料第${i}期，例行记录灯光调试与维护。` }, true);
    },
  });
  assert.equal(run.first.pages.at(-1), PREFIX, '20k tail: 前缀应止于第 20,000 条');
  assert.ok(run.first.pages.length > 1, '20k tail: 首次批次应扫描尾页');
  assert.deepEqual(run.reuse.pages, [PREFIX], '20k tail: 复用批次只扫一页尾页');
  console.log(JSON.stringify({
    scenario: 'tail-20001', prefixEntries: PREFIX, candidateRow: run.targetRow,
    buildMs: round1(run.buildMs), firstMs: round1(run.first.ms), reuseMs: round1(run.reuse.ms),
    afterBatchWriteMs: round1(run.afterWrite.ms), firstPages: run.first.pages.length,
    reusePages: run.reuse.pages.length, hits: ['first', 'reuse', 'afterBatchWrite'],
  }));
}

// The 4,000,000 UTF-16 code-unit cap: 250 rows of 16,000 code units each (8,000 astral code
// points, so SQLite length() reports 2,000,000) fill the prefix; row 251 starts the tail and
// the candidate sits deep in it. Each row gets a unique first astral code point, otherwise
// exact-duplicate skipping would keep only one huge row.
{
  const HUGE_ROWS = 250, PAD_ROWS = 2_000;
  const run = await runTail('tail-4m', {
    prefixRows: HUGE_ROWS, targetRow: HUGE_ROWS + PAD_ROWS + 1,
    fill: store => {
      for (let i = 0; i < HUGE_ROWS; i++) {
        const content = String.fromCodePoint(0x20000 + i) + '𠀀'.repeat(7999);
        assert.equal(content.length, 16_000);
        store.modify('create', { content }, true);
      }
      for (let i = 0; i < PAD_ROWS; i++) {
        store.modify('create', { content: `展览资料第${i}期，例行记录灯光调试与维护。` }, true);
      }
    },
    check: db => {
      const huge = db.prepare('SELECT canonical FROM memories WHERE rowid<=?').all(HUGE_ROWS);
      const indexedCodeUnits = huge.reduce((sum, { canonical }) => sum + canonical.length, 0);
      const indexedSqliteChars = db.prepare('SELECT sum(length(canonical)) s FROM memories WHERE rowid<=?').get(HUGE_ROWS).s;
      assert.equal(huge.length, HUGE_ROWS);
      assert.equal(indexedCodeUnits, 4_000_000, '4M: 前缀应恰为 4,000,000 个 UTF-16 码元');
      assert.equal(indexedSqliteChars, 2_000_000, '4M: 同一前缀按 Unicode 码点仅 2,000,000');
      return { indexedCodeUnits, indexedSqliteChars };
    },
  });
  assert.ok(run.first.pages.length > 2, '4M tail: 超限尾段应跨多页扫描');
  assert.ok(run.reuse.pages.length > 1, '4M tail: 复用批次应扫描多页尾段');
  console.log(JSON.stringify({
    scenario: 'tail-4m', indexedRows: HUGE_ROWS, ...run.extra,
    tailRows: PAD_ROWS + 1, candidateRow: run.targetRow,
    buildMs: round1(run.buildMs), firstMs: round1(run.first.ms), reuseMs: round1(run.reuse.ms),
    afterBatchWriteMs: round1(run.afterWrite.ms),
    firstPages: run.first.pages.length, tailPages: run.first.pages.filter(p => p >= HUGE_ROWS).length,
    reusePages: run.reuse.pages.length, hits: ['first', 'reuse', 'afterBatchWrite'],
  }));
}

// ---------------------------------------------------------------------------
// Long-text excerpt and length-ratio boundary: record CURRENT behaviour. These are not
// acceptance targets; whether an excerpt should prompt is a product decision. The snapshot is
// pinned so any change is noticed and reviewed instead of silently drifting.
// ---------------------------------------------------------------------------
{
  const block = (start, length = 200) =>
    Array.from({ length }, (_, j) => String.fromCharCode(start + j)).join('');
  const bigrams = text => {
    const chars = Array.from(compact(text));
    const grams = new Set();
    for (let i = 1; i < chars.length; i++) grams.add(chars[i - 1] + chars[i]);
    return grams;
  };
  const wholeDice = (a, b) => {
    const ga = bigrams(a), gb = bigrams(b);
    let overlap = 0;
    for (const g of ga) if (gb.has(g)) overlap++;
    return 2 * overlap / (ga.size + gb.size);
  };
  // 200-char blocks use disjoint CJK ranges. fullLong = A+B+C+D+A makes the sampled Dice of
  // the first excerpt exceed the threshold while its length ratio stays below it, separating
  // the length-ratio filter from sampling loss; plain uses five distinct blocks.
  const A = block(0x5000), B = block(0x5200), C = block(0x5400), D = block(0x5600);
  const fullLong = A + B + C + D + A;
  const plain = block(0x5800) + block(0x5a00) + block(0x5c00) + block(0x5e00) + block(0x6000);
  const full500 = block(0x6200, 500);
  const excerptCases = [
    { label: 'long-600-of-1000-length-capped', kind: 'long', full: fullLong, excerpt: fullLong.slice(0, 600),
      note: 'A+B+C+D+A 合成重复块长文，取开头摘录；用于区分长度比过滤与采样漏报' },
    { label: 'long-720-of-1000-sampling', kind: 'long', full: fullLong, excerpt: fullLong.slice(0, 720),
      note: '同一长文取更长开头摘录；长度比达阈值，用于观察三窗口采样影响' },
    { label: 'long-600-of-1000-plain', kind: 'long', full: plain, excerpt: plain.slice(0, 600),
      note: '五个不同 200 字块拼成的长文，取开头摘录' },
    { label: 'long-600-of-1000-plain-middle', kind: 'long', full: plain, excerpt: plain.slice(200, 800),
      note: '同一长文取中段连续摘录' },
    { label: 'short-350-of-500', kind: 'boundary', full: full500, excerpt: full500.slice(0, 350),
      note: '长度比边界下方（350/500）' },
    { label: 'short-360-of-500', kind: 'boundary', full: full500, excerpt: full500.slice(0, 360),
      note: '长度比边界上方（360/500）' },
  ];
  const results = [];
  for (const c of excerptCases) {
    const db = new DatabaseSync(':memory:');
    const store = new Store(db, defaults);
    const target = store.run('create', { content: c.full, occurredAt: date }, true);
    const w = { db, store, jobs: { job: { id: 'excerpt-' + c.label } } };
    const result = await check(w, {
      action: 'create', occurredAt: date, content: c.excerpt, jobId: w.jobs.job.id,
    });
    const actual = outcome(result, target.id);
    const fullFeatures = features({ content: c.full }), excerptFeatures = features({ content: c.excerpt });
    let overlap = 0;
    for (const g of fullFeatures.grams) if (excerptFeatures.grams.has(g)) overlap++;
    const sampledDice = 2 * overlap / (fullFeatures.size + excerptFeatures.size);
    const fullUnits = compact(c.full).length, excerptUnits = compact(c.excerpt).length;
    results.push({
      label: c.label, kind: c.kind, fullCodeUnits: fullUnits, excerptCodeUnits: excerptUnits,
      lengthRatio: round2(Math.min(fullUnits, excerptUnits) / Math.max(fullUnits, excerptUnits)),
      wholeDice: round2(wholeDice(c.full, c.excerpt)), sampledDice: round2(sampledDice),
      score: round2(similarity(fullFeatures, excerptFeatures)), current: actual, note: c.note,
    });
    db.close();
  }
  assert.ok(results.every(r => r.current !== 'wrong-id'), 'excerpts: 命中的候选必须是目标记忆');
  // Current-state snapshot only. If the product decides excerpts should prompt, update this
  // snapshot and its notes deliberately; do not treat 'save' here as desired behaviour.
  assert.deepEqual(results.map(r => r.current), ['save', 'save', 'save', 'save', 'save', 'pause'],
    'excerpts: 当前行为快照变化，请复核摘录判定与产品预期');
  console.log('excerpts (current-state snapshot, not acceptance targets)', JSON.stringify(results));
}
