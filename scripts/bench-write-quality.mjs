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
      const { result } = (await checkWrite(w, request, null, () => {}))();
      if (result?.duplicate) return result.id === ids[i] ? 'duplicate' : 'wrong-id';
      if (result?.saved === false) return result.candidates[0].id === ids[i] ? 'pause' : 'wrong-id';
      return 'save';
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
