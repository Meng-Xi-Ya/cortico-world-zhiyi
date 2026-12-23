import { DAY, BEIJING_OFFSET as OFFSET, beijingDateString, beijingMidnight } from './time.js';

export const clean = (v) =>
  String(v ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .trim();
export function clip(s, n) {
  const text = String(s);
  // The UTF-16 length bounds the code point count, so short strings need no array.
  return text.length <= n ? text : Array.from(text).slice(0, n).join('');
}

const stopWords = new Set(
  '什么 时候 为什么 怎么 哪些 哪个 那个 这些 这个 我们 你们 他们 现在 还有 一下 还是 不是 怎么样 可以 记得 记住 之前 有关 相关 说过 知道 告诉 请问 帮我 关于 以前 事情 一起 过去 最近 今天 昨天 前天 的 你 我 他 她 它 在 是 有 不 了 吗 吧 呢 和 也'.split(
    ' '
  )
);
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
export const isStopWord = (word) => stopWords.has(word);

export function parseQuery(raw, now) {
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

export function timestamp(v, end) {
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
