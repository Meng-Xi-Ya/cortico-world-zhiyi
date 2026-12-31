import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { graphLayout } from '../ui/graph-layout.js';
import { orbitPoint } from '../ui/motion.js';

const titles = '第一场雪 山顶日出 第一次远行 雨天散步 旧书店 露营清单 回家的路 湖边的风 木棉花开 夕阳下的桥 夜里的灯塔 海边拾贝 灯下读诗 烤栗子 茉莉花茶 小镇邮局 夏夜萤火 纸飞机 手绘地图 节日明信片 冬日暖阳 橘子汽水 落叶书签 候鸟归来 海上日出 草莓蛋糕 荷塘月色 合写的歌 秋日野餐 画室午后 路边的猫 春天的约定 桂花香 手冲咖啡 旅行相册 星空露台 车站告别 晨间慢跑 胡同骑行 桥边听雨 蓝色风筝 一封来信 练习吉他 周末花市 乡村小路 手写菜谱 湖畔小屋 生日愿望 看流星雨 日落时分 种下薄荷 蜂蜜吐司 山间小径 散步路线 月光奏鸣曲 电影之夜 去看海 喜欢的花 慢节奏生活 最爱的季节 冰美式 白色球鞋 胶片相机 读书习惯 写生计划 旅行偏好 学会作曲 观察星空 新的画法 我的歌单'.split(' ');
const rows = titles.map((title, i) => ({
  id: 'M' + (i + 1).toString(16).padStart(16, '0'), title, summary: title, content: title, tags: [],
  kind: 'experience', status: 'active', subject: i < 56 ? 'shared' : i < 66 ? 'owner' : 'self',
  tier: i === 0 || i === 56 ? 'precious' : i % 5 === 1 ? 'important' : 'normal',
  occurredAt: 1700000000000 + 86400000 * i, strength: 1 - (i * 17 % 70) / 80,
}));
assert.equal(rows.length, 70);
const edges = Array.from({ length: 32 }, (_, i) => ({
  from: rows[i * 2].id, to: rows[(i * 13 + 7) % 70].id, type: i % 3 === 0 ? 'next' : 'related',
}));
const size = Number(process.env.STARS || 70);
for (let i = 70; i < size; i++) rows.push({ ...rows[i % 56], id: 'M' + (i+1).toString(16).padStart(16,'0'),
  tier: 'normal', title: '夏日随笔' + i });
const model = graphLayout(rows, edges);
const before = graphLayout(rows, []);
const length = chart => edges.reduce((sum, e) => {
  const a = chart.index.get(e.from);
  const b = chart.index.get(e.to);
  return sum + Math.hypot(a.x - b.x, a.y - b.y);
}, 0) / edges.length;
console.log('mean length', length(before), length(model));
assert(length(model) < length(before) * 0.5);
const pair = model.connections.find(e => e.a.orbit.cluster && e.a.orbit.cluster === e.b.orbit.cluster);
const vector = t => {
  const [x,y] = orbitPoint(pair.a.orbit,t), [u,v] = orbitPoint(pair.b.orbit,t);
  return [x-u,y-v];
};
const [vx, vy] = vector(0);
const [qx, qy] = vector(45000);
const [fx, fy] = vector(180000);
assert(Math.hypot(qx + vy, qy - vx) < 1e-6 && Math.hypot(fx - vx, fy - vy) < 1e-6);
assert(model.nodes.some(n => n.orbit.cluster && model.nodes.some(other =>
  !other.orbit.cluster && other.orbit.track === n.orbit.track)));
let gap = Infinity;
for (let t = 0; t < 210000; t += 500) {
  const stars = model.nodes.map(n => [...orbitPoint(n.orbit, t), n.radius + (n.m.tier === 'precious' ? 4 : 0)]);
  for (let i = 0; i < stars.length; i++) {
    const [x, y, r] = stars[i];
    for (let j = 0; j < i; j++) {
      const [a, b, s] = stars[j];
      gap = Math.min(gap, Math.hypot(x - a, y - b) - r - s);
    }
  }
}
console.log(size, model.bounds, new Set(model.nodes.filter(n=>n.key==='shared').map(n=>n.orbit.track)).size, gap);
assert.equal(model.nodes.length,size);
assert(gap > 0);

// A high priority should choose a ring, not concentrate clusters in one arc.
const sample = Array.from({ length: 200 }, (_, i) => ({
  ...rows[0], id: 'M' + (i + 1).toString(16).padStart(16, '0'),
  tier: i < 18 && i % 3 === 0 ? 'important' : 'normal',
}));
const links = Array.from({ length: 12 }, (_, i) => {
  const start = Math.floor(i / 2) * 3;
  return { from: sample[start].id, to: sample[start + 1 + i % 2].id, type: 'related' };
});
const spread = graphLayout(sample, links);
const positions = spread.nodes.filter(n => n.orbit.cluster).map(n => n.orbit.phase % 1);
const phases = [...new Set(positions)].sort((a, b) => a - b);
assert.equal(phases.length, 6);
const gaps = phases.map((phase, i) => (phases[i + 1] ?? phases[0] + 1) - phase);
assert(Math.max(...gaps) < 0.21, `largest empty arc: ${Math.max(...gaps)}`);
const personal = graphLayout(sample.slice(0, 32).map(m => ({ ...m, subject: 'self' })), links.slice(0, 1));
assert.equal(new Set(personal.nodes.map(n => n.orbit.track)).size, 2);

if (process.argv.includes('--browser')) {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const p = await browser.newPage({ viewport: { width: 1094, height: 1150 }, deviceScaleFactor: 1.25,
      offline: true, reducedMotion: 'reduce' });
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    const asset = ext => readFileSync(new URL('../dist/webui.' + ext, import.meta.url), 'utf8');
    await p.setContent(`<style>body{margin:6px;font:14px/1.5 'Microsoft YaHei'}*{box-sizing:border-box}${asset('css')}</style><main></main>`);
    await p.evaluate(async ({ src, rows, edges }) => {
      const ui = (await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(src))).default;
      await ui.panels.library.mount({ root: document.querySelector('main'), signal: new AbortController().signal,
        invoke: async action => action === 'list' ? { rows, edges, localScope: 'dense-test' } : { displayName: '小夏' } });
    }, { src: asset('js'), rows, edges });
    await p.locator('.sl-stage svg').waitFor({timeout: 5000});
    const captions = () => p.locator('.sl-node:not(.sl-core) .sl-caption[visibility=visible]').count();
    const lines = () => p.locator('.sl-belongs').evaluateAll(items => items.filter(x => +getComputedStyle(x).opacity > 0).length);
    const checkLabels = async () => p.evaluate(() => {
      const labels = [...document.querySelectorAll('.sl-caption')].filter(n => getComputedStyle(n).visibility === 'visible');
      const boxes = labels.map(n => n.getBoundingClientRect());
      for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
        if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) throw Error('overlap');
      }
      for (const n of labels.filter(n => n.closest('.sl-near'))) {
        if (n.textContent !== n.parentNode.getAttribute('aria-label') || getComputedStyle(n).opacity !== '1')
          throw Error('Incomplete preview');
      }
      return labels.length - 2;
    });
    const initial = await checkLabels();
    assert.equal(initial, 20);
    const persistent = rows.reduce((n, r) => n + (r.tier === 'normal' ? 0 : r.subject === 'shared' ? 2 : 1), 0);
    const steady = async () => {
      const opacity = await p.locator('.sl-belongs:not(.sl-temp)').evaluateAll(items =>
        items.map(x => Number(getComputedStyle(x).opacity)));
      assert.equal(opacity.length, persistent);
      assert(opacity.every(value => value >= 0.085), 'permanent lines retain baseline opacity');
    };
    await steady();
    assert.equal(await lines(), persistent);
    assert.equal(await p.locator('.sl-stage ellipse, .sl-orbit').count(), 0);
    assert.equal(await p.locator('.sl-edge').count(), 32);
    if (process.env.DENSE_PREVIEW) {
      const rect = await p.locator('.sl-graph').boundingBox();
      await p.screenshot({ path: process.env.DENSE_PREVIEW, clip: { x: 0, y: Math.floor(rect.y) - 4, width: 1094, height: 658 } });
    }
    await p.getByRole('button', { name: titles[0], exact: true }).focus();
    assert.equal(await lines(), persistent);
    assert(await p.locator('.sl-belongs.sl-lit').count() >= 2);
    await steady();
    await p.getByRole('button', { name: titles[2], exact: true }).focus();
    assert.equal(await lines(), persistent + 2);
    await steady();
    await p.keyboard.press('Shift+Enter');
    await p.locator('.sl-halo').waitFor({ timeout: 3000 });
    await p.getByRole('button', { name: '居中', exact: true }).focus();
    await steady();
    await p.getByRole('button', { name: titles[2], exact: true }).locator('circle').last().hover();
    assert.equal(await lines(), persistent + 2);
    await steady();
    await p.mouse.move(0, 0);
    await p.getByRole('button', { name: '重置', exact: true }).click();
    await p.locator('.sl-halo').waitFor({ state: 'detached', timeout: 3000 });
    await p.getByRole('button', { name: '居中', exact: true }).focus();
    let total = 0;
    for (const core of await p.locator('.sl-core').all()) {
      await core.hover();
      await steady();
      total += await lines();
    }
    assert.equal(total - persistent, 126 + 2*(size-70));
    await p.mouse.move(0, 0);
    assert.equal(await lines(), persistent);
    assert.equal(await p.locator('.sl-edge').count(), 32);
    await p.getByRole('button', { name: '＋', exact: true }).click();
    const zoomed = await checkLabels();
    assert(zoomed > initial && zoomed <= Math.round(20 + (size - 20) / 4));
    for (let i = 0; i < 3; i++) await p.getByRole('button', { name: '＋', exact: true }).click();
    const max = await checkLabels();
    assert(max > zoomed && max <= size);
    console.log({initial,zoomed,max});
    for (let i = 0; i < 10; i++) await p.getByRole('button', { name: '−', exact: true }).click();
    const dense = await p.locator('.sl-node:not(.sl-core) circle:last-of-type').evaluateAll(items => {
      const points = items.map(el => {
        const box = el.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      });
      return points.find(a => points.filter(b => Math.hypot(a.x - b.x, a.y - b.y) < 75).length > 5);
    });
    assert(dense);
    await p.mouse.move(dense.x, dense.y);
    const nearest = await p.locator('.sl-node:not(.sl-core)').evaluateAll((nodes, point) => nodes.map(n => {
      const box = n.querySelector('circle:last-of-type').getBoundingClientRect();
      return { near: n.classList.contains('sl-near'),
        distance: Math.hypot(box.x + box.width / 2 - point.x, box.y + box.height / 2 - point.y) };
    }).sort((a, b) => a.distance - b.distance).map(n => n.near), dense);
    assert.deepEqual(nearest, nearest.map((_, i) => i < 5));
    await checkLabels();
    await p.mouse.move(0, 0);
    assert.equal(await p.locator('.sl-near').count(), 0);
    await p.getByRole('button', { name: '居中', exact: true }).click();
    assert.equal(await captions(), initial);
    const outer = p.locator('.sl-node:not(.sl-core) circle:last-of-type');
    const boxes = await outer.evaluateAll(items => items.map(n => n.getBoundingClientRect().toJSON()));
    const stage = await p.locator('.sl-stage svg').boundingBox();
    assert(boxes.every(r=>r.left>=stage.x && r.right<=stage.x+stage.width && r.top>=stage.y && r.bottom<=stage.y+stage.height));
    const star = boxes.sort((a,b)=>b.right-a.right)[0];
    const x = star.x + star.width/2, y = star.y + star.height/2;
    await p.mouse.move(x,y); await p.mouse.down(); await p.mouse.move(x-16,y+15,{steps:4}); await p.mouse.up();
    assert(await p.locator('.sl-layout-status').textContent());
    await p.setViewportSize({ width: 360, height: 850 });
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const tapStar = async () => {
      const button = p.locator('.sl-node:not(.sl-core)').first();
      await button.locator('circle').last().scrollIntoViewIfNeeded();
      const box = await button.locator('circle').last().boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x + 3, y);
      await p.mouse.up();
      await p.locator('.sl-dialog[open]').waitFor({ timeout: 1500 });
      assert((await p.getByRole('dialog', { name: '记忆详情' }).textContent()).includes(await button.getAttribute('aria-label')));
      await p.keyboard.press('Escape');
      await p.locator('.sl-dialog[open]').waitFor({ state: 'detached' });
    };
    await tapStar();
    await p.getByRole('button', { name: '全屏', exact: true }).click();
    await tapStar();
    await p.getByRole('button', { name: '退出全屏', exact: true }).click();
    await p.setViewportSize({ width: 1094, height: 1150 });
    await p.mouse.move(0, 0);
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    const timeline = p.getByRole('slider', { name: '按发生时间回看' });
    const moving = async () => {
      await p.waitForFunction(() => document.querySelector('.sl-graph')?.dataset.motionPaused === 'false');
      const selector = '.sl-node:not(.sl-core)';
      const initial = await p.locator(selector).evaluateAll(nodes => nodes.map(n => n.getAttribute('transform')));
      await p.waitForFunction(({ selector, initial }) => [...document.querySelectorAll(selector)].some((n, i) =>
        initial[i] !== n.getAttribute('transform')), { selector, initial }, { timeout: 2500 });
    };
    await moving();
    await p.locator('.sl-core-self').hover();
    await p.locator('.sl-core-self.sl-emphasis, .sl-tooltip:visible').first().waitFor({ timeout: 1000 });
    assert.equal(await lines(), persistent + rows.filter(r => r.tier === 'normal' && r.subject !== 'owner').length);
    await moving();
    await p.mouse.move(0, 0);
    await moving();
    assert.equal(await lines(), persistent);
    const target = p.locator('.sl-node:not(.sl-core)').first();
    const center = await target.locator('circle').last().boundingBox();
    const x0 = center.x + center.width / 2, y0 = center.y + center.height / 2;
    const caption = target.locator('.sl-caption');
    const font = await caption.evaluate(n => getComputedStyle(n).fontSize);
    await p.mouse.move(x0, y0);
    await p.waitForFunction(n => n.classList.contains('sl-near'), await target.elementHandle(), { timeout: 1000 });
    assert(await p.locator('.sl-near .sl-caption[visibility=visible]').count() > 1);
    await checkLabels();
    assert.equal(await caption.getAttribute('visibility'), 'visible');
    assert.equal(await p.locator('.sl-tooltip:visible, .sl-node.sl-wash').count(), 0);
    assert.equal(await caption.textContent(), await target.getAttribute('aria-label'));
    assert.equal(await caption.evaluate(n => getComputedStyle(n).fontSize), font);
    assert.equal(await caption.getAttribute('transform'), null);
    await moving();
    await p.mouse.move(0, 0);
    assert.equal(await p.locator('.sl-near').count(), 0);
    const current = await target.locator('circle').last().boundingBox();
    await p.mouse.click(current.x + current.width / 2, current.y + current.height / 2);
    await p.locator('.sl-dialog[open]').waitFor({ timeout: 2000 });
    assert.equal(await p.locator('.sl-graph').getAttribute('data-motion-paused'), 'true');
    const frozen = await target.getAttribute('transform');
    await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
    assert.equal(await target.getAttribute('transform'), frozen);
    await p.keyboard.press('Escape');
    await moving();
    await timeline.press('Home');
    await timeline.press('End');
    await moving();
    assert.equal(await lines(), persistent);
    assert.equal(await p.locator('.sl-node:not(.sl-core)').count(), size);
    assert.equal(await p.locator('.sl-edge').count(), 32);
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.locator('[data-motion-effective="static"][data-motion-paused="true"]').waitFor();
    assert.deepEqual(errors, []);
    console.log('PASS dense graph, keyboard focus, zoom, reset, narrow viewport');
  } finally { await browser.close(); }
}
