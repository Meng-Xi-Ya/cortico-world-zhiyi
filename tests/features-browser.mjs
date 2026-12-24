import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { defaults } from '../src/config.js';
import { loadSourcePage } from './source-page.mjs';

const id = (n) => `M${String(n).padStart(16, '0')}`;
const [main, child, backfill, commitment, reviewBackfill, hypothesis, disputed] = [1, 2, 3, 4, 5, 6, 7].map(id);
const time = new Date().setMilliseconds(0);
const detailTime = Date.parse('2026-12-24T22:15:37.246Z');
const minute = 60_000;
const fixture = (id, title, patch = {}) => ({
  id, title, content: title, kind: 'experience', subject: 'self', tier: 'normal', status: 'active',
  confidence: 0.6, tags: [], strength: 0.7, source: '手动录入',
  updatedAt: time, createdAt: time, occurredAt: time, ...patch,
});
const memories = new Map([
  [main, fixture(main, '合成活动经历', { content: '我记得包装盒是白色。' })],
  [child, fixture(child, '合成活动资料', { kind: 'profile', subject: 'owner',
    content: '记录写着包装盒是蓝色。<img src=x onerror=alert(1)>', source: '' })],
  [backfill, fixture(backfill, '未核实的合成活动', { status: 'candidate', backfill: true,
    historicalEntry: true, occurredAt: 0 })],
  [commitment, fixture(commitment, '合成待办', { kind: 'commitment' })],
  [reviewBackfill, fixture(reviewBackfill, '清单中的最新补记', { content: '这是还没查过的原文。',
    status: 'candidate', backfill: true, historicalEntry: true, source: '未核实旧事补记',
    occurredAt: detailTime, createdAt: detailTime + minute, updatedAt: detailTime + 2 * minute,
    expiresAt: detailTime + 3 * minute, confirmedAt: detailTime + 4 * minute })],
  [hypothesis, fixture(hypothesis, '合成推测', { status: 'candidate', confidence: 0.97 })],
  [disputed, fixture(disputed, '合成争议', { status: 'conflict', confirmedAt: time, confirmCount: 2 })],
]);
const pair = (from, to, type) => ({ from, to, type, reasons: ['合成候选理由'],
  fromTitle: memories.get(from).title, toTitle: memories.get(to).title });
const proposed = [pair(main, child, 'same'), pair(main, commitment, 'next'), pair(child, commitment, 'related')];
const edges = [];
const revisions = [];
let cfg = { ...defaults(), reminderEnabled: false };
let reminder = { id: commitment, status: 'none', version: null, remindAt: null, dueAt: null, logs: [] };
let scanRev = 0;
let ignored = false;
let rejectCorrection = true;
const calls = [];
const edgeVersion = 'f'.repeat(32);
const eventVersion = 'e'.repeat(32);
function rpc(action, a) {
  calls.push([action, a]);
  switch (action) {
    case 'qualityScan': return { scanned: 7, nearScanned: 7, complete: true,
      totals: { duplicates: 0, conflicts: 0, attribution: 0, sources: 0 },
      duplicates: [], conflicts: [], attribution: [], sources: [] };
    case 'qualityHistory': return { items: [], next: null };
    case 'qualityInspect': return memories.get(a.id);
    case 'reviewQueue': {
      const items = [reviewBackfill, backfill, hypothesis, disputed].map((id) => memories.get(id))
        .filter((m) => ['candidate', 'conflict'].includes(m.status)).map(({ id, title }) => ({ id, title }));
      return [{ label: '待确认与冲突', count: items.length, items }];
    }
    case 'relationCandidates': {
      const snapshot = `fixture-${scanRev}`;
      if (a.offset && a.snapshot !== snapshot) throw Error('候选已变更，请重新查找。');
      if (a.offset) return { items: [], total: 8, next: null, snapshot, semanticCount: 0 };
      const items = proposed.filter((item) => !(item.type === 'related' && ignored) &&
        !(item.type === 'same' && memories.get(child).eventRoot) &&
        !edges.some((edge) => edge.from === item.from && edge.to === item.to));
      return { items, total: items.length + 5, next: 5, snapshot, semanticCount: 0 };
    }
    case 'ignoreRelation':
      assert.deepEqual(a, { from: child, to: commitment });
      ignored = true;
      scanRev++;
      return { ...a, ignored };
    case 'link': {
      const { from, to, type } = a;
      if (to === commitment) {
        assert.deepEqual(a, { from: main, to: commitment, type: 'next', requireNew: true });
      } else {
        assert.deepEqual(a, { from: main, to: child, type, requireNewEdge: true });
        if (edges.some((edge) => edge.from === from && edge.to === to && edge.type === type)) {
          throw Error('这条关联已存在。');
        }
      }
      const edge = { from, to, type, version: edgeVersion };
      edges.push(edge);
      return edge;
    }
    case 'unlink': assert.deepEqual(a, edges.pop()); return a;
    case 'mergeEvent':
      assert.deepEqual(a, { id: main, to: child, relation: 'conflict' });
      Object.assign(memories.get(child), { eventRoot: main, eventRelation: 'conflict', eventVersion });
      return {};
    case 'eventDetails':
      assert([main, child].includes(a.id));
      return memories.get(child).eventRoot
        ? { id: main, items: [memories.get(main), memories.get(child)] }
        : { id: a.id, items: [memories.get(a.id)] };
    case 'unmergeEvent':
      assert.deepEqual(a, { id: main, to: child, version: eventVersion });
      for (const key of ['eventRoot', 'eventRelation', 'eventVersion']) delete memories.get(child)[key];
      return {};
    case 'list': return { rows: [...memories.values()], edges };
    case 'ownerRead': return null;
    case 'search': return { rows: [memories.get(main)], uncertain: [memories.get(backfill)] };
    case 'update': {
      if (a.id === reviewBackfill) {
        assert.deepEqual(a, { id: reviewBackfill, title: memories.get(reviewBackfill).title,
          content: '从清单纠正的印象', occurredAt: detailTime, expectedUpdatedAt: detailTime + 2 * minute });
        if (rejectCorrection) {
          rejectCorrection = false;
          throw Error('补记已变更，请重新查看。');
        }
      } else {
        assert.deepEqual(a, { id: backfill, title: memories.get(backfill).title, content: '已纠正的印象', occurredAt: 0 });
      }
      revisions.push({ ...memories.get(a.id) });
      const row = { ...memories.get(a.id), ...a, updatedAt: time + 1 };
      memories.set(a.id, row);
      return row;
    }
    case 'history': return revisions.filter((row) => row.id === a.id);
    case 'confirmBackfill': {
      assert([backfill, reviewBackfill].includes(a.id));
      assert.deepEqual(a, { id: a.id, expectedUpdatedAt: time + 1 });
      const m = memories.get(a.id);
      revisions.push({ ...m });
      delete m.backfill;
      Object.assign(m, { status: 'active', source: '主人面板确认的补记', confirmedAt: time + 2, updatedAt: time + 2 });
      return m;
    }
    case 'reminderStatus': return a.id ? { ...reminder, enabled: cfg.reminderEnabled }
      : { enabled: cfg.reminderEnabled, logs: reminder.logs };
    case 'setReminder':
    case 'snoozeReminder':
    case 'cancelReminder': {
      assert.equal(a.version, reminder.version);
      assert.equal(a.id, commitment);
      const old = reminder;
      reminder = { ...old, ...a, version: String(old.logs.length + 1),
        status: action === 'cancelReminder' ? 'cancelled' : 'scheduled' };
      reminder.logs = [{ ...a, status: reminder.status, action, at: time, fromRemindAt: old.remindAt,
        fromDueAt: old.dueAt, remindAt: reminder.remindAt, dueAt: reminder.dueAt }, ...old.logs];
      return reminder;
    }
    case 'operationLogs': return {items:reminder.logs.map(r=>({...r,category:'reminder',source:'owner',detail:r})),nextCursor:null};
    case 'jobStatus': return { organizeNextAt: null, nextAt: time, pending: null };
    case 'jobLogs': return [{at:time, status:'completed',reason:'合成整理完成'}];
    case 'readSettings': return cfg;
    case 'saveSettings':
      assert.deepEqual(a, { reminderEnabled: true });
      cfg = { ...cfg, ...a };
      return cfg;
    case 'backups': return [];
    default: assert.fail('Unexpected panel action: ' + action);
  }
}

const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 780 }, timezoneId: 'UTC' });
  const errors = [];
  const unexpected = [];
  page.setDefaultTimeout(5500);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.exposeFunction('rpc', rpc);
  await loadSourcePage(page, ['quality.js', 'library.js', 'motion.js', 'admin.js',
    'admin.css', 'library.css', 'motion.css'],
    '<meta charset=utf-8><link rel=icon href="data:,"><link rel=stylesheet href=/admin.css>' +
    '<link rel=stylesheet href=/library.css><link rel=stylesheet href=/motion.css><main class=sy></main>', unexpected);
  const mount = (file, name) => page.evaluate(async ({ file, name }) => {
    window.controller?.abort();
    window.controller = new AbortController();
    const root = document.querySelector('main');
    root.replaceChildren();
    (await import('/' + file))[name]({ root, signal: window.controller.signal, call: window.rpc });
  }, { file, name });
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const text = (value, scope = page) => scope.getByText(value, { exact: true });
  const candidate = (value) => page.locator('summary').filter({ hasText: value });
  const dialog = page.getByRole('dialog', { name: '记忆详情' });
  const row = (title) => page.locator('.sl-line').filter({ hasText: title });
  const count = (action) => calls.filter(([name]) => name === action).length;

  await mount('quality.js', 'mountQuality');
  await page.getByText(/已核对 7 条/).waitFor();
  assert.equal(count('relationCandidates'), 0, 'quality check and candidate request are separate');
  await button('读取待整理清单').click();
  const queueEntry = (title) => page.locator('div.sa-row').filter({ has: page.getByText(title, { exact: true }) });
  await button('查看记忆详情', queueEntry('清单中的最新补记')).click();
  await text('这是还没查过的原文。', dialog).waitFor();
  await text('未核实补记', dialog).waitFor();
  await text('未核实旧事补记', dialog).waitFor();
  for (const [label, minutes] of [['发生', 15], ['录入', 16], ['更新', 17], ['到期', 18], ['最近确认', 19]]) {
    const field = dialog.locator('dt').filter({ hasText: new RegExp(`^${label}$`) })
      .locator('xpath=following-sibling::dd[1]');
    assert.equal(await field.textContent(), `2026/12/25 06:${minutes}（北京时间）`);
  }
  await button('纠正补记', dialog).click();
  await dialog.getByLabel('正文 · 必填').fill('这段放弃的改动不能保存');
  await button('取消', dialog).click();
  await text('这是还没查过的原文。', dialog).waitFor();
  assert.equal(count('update'), 0);
  await button('纠正补记', dialog).click();
  await dialog.getByLabel('正文 · 必填').fill('从清单纠正的印象');
  await button('保存', dialog).click();
  await dialog.getByText(/补记已变更，请重新查看/).waitFor();
  assert.equal(await dialog.getByLabel('正文 · 必填').inputValue(), '从清单纠正的印象');
  await button('保存', dialog).click();
  await text('补记已纠正，仍待确认。', dialog).waitFor();
  await text('修订历史', dialog).click();
  await text('这是还没查过的原文。', dialog).waitFor();
  await text('2026/12/25 06:17（北京时间）', dialog.locator('.sl-version')).waitFor();
  await button('确认补记', dialog).click();
  assert.equal(count('confirmBackfill'), 0);
  await button('确认补记为正式记忆', dialog).click();
  await text('有确认依据', dialog).waitFor();
  await text('主人面板确认的补记', dialog).waitFor();
  await button('关闭', dialog).click();
  await text('待确认与冲突 · 3').waitFor();
  assert.equal(await queueEntry('清单中的最新补记').count(), 0);
  await button('查看记忆详情', queueEntry('合成推测')).click();
  await text('推测', dialog).waitFor();
  await text('97%', dialog).waitFor();
  assert.equal(await button('确认补记', dialog).count(), 0);
  await button('关闭', dialog).click();
  await button('查看记忆详情', queueEntry('合成争议')).click();
  await text('争议', dialog).waitFor();
  assert.equal(await text('有确认依据', dialog).count(), 0);
  await button('关闭', dialog).click();
  await button('查找候选关联').click();
  await page.getByText(/仅使用本地文本/).waitFor();
  scanRev++;
  await button('下一页候选关联').click();
  await page.getByText(/候选已变更，请重新查找/).waitFor();
  await button('查找候选关联').click();
  await candidate('建议关联').click();
  const openCandidate = page.locator('details[open]').filter({ has: candidate('建议关联') });
  await text('为什么推荐这对？', openCandidate).waitFor();
  await text('合成候选理由', openCandidate).waitFor();
  await button('忽略这一对').click();
  await button('取消').click();
  assert.equal(count('ignoreRelation'), 0);
  await button('忽略这一对').click();
  await button('确认忽略').click();
  await text('已忽略这一对。').waitFor();
  assert.equal(await candidate('建议关联').count(), 0);
  await candidate('建议后续').click();
  await button('建立后续').click();
  await button('确认建立后续').click();
  await text('已建立后续。').waitFor();
  await button('撤销本次关联').click();
  await text('已撤销本次关联。').waitFor();
  await candidate('疑似同一事件').click();
  await button('预览同事件聚合').click();
  await button('交换主条和子条').click();
  await text('主条候选 · 合成活动资料').waitFor();
  await button('交换主条和子条').click();
  await page.getByLabel('事件子条与主条的关系').selectOption('conflict');
  await text('可信度未明').waitFor();
  assert.equal(count('mergeEvent'), 0);
  await button('确认同事件聚合').click();
  await text('已聚合，可在记忆详情中展开原文或撤销。').waitFor();
  assert.equal(await page.locator('img').count(), 0);

  await mount('library.js', 'mountLibrary');
  await button('立即整理').click();
  await page.getByText(/最近结果.*合成整理完成/).waitFor();
  await page.getByText(/下次定时整理：未安排/).waitFor();
  assert(await button('确认立即整理').isEnabled());
  await button('关闭',page.getByRole('dialog',{name:'记忆整理'})).click();
  await button('列表').click();
  await text('展开同事件子条 · 1 条').click();
  await row('合成活动资料').waitFor();
  await row('合成活动经历').click();
  await text('展开同事件原文', dialog).click();
  await text(memories.get(child).content, dialog).waitFor();
  assert.equal(await dialog.getByText(/说法有矛盾/).count(), 2);
  await button('撤销同事件聚合', dialog).click();
  await button('确认撤销同事件聚合', dialog).click();
  await text('已撤销同事件聚合。').waitFor();
  await button('关闭', dialog).click();
  await text('来源：手动录入', row('合成活动经历')).waitFor();
  await text('普通记录', row('合成活动经历')).waitFor();
  await text('来源：未标注', row('合成活动资料')).waitFor();
  await text('可信度未明', row('合成活动资料')).waitFor();
  const existingEdge = { from: main, to: child, type: 'related', version: edgeVersion };
  edges.push(existingEdge);
  await button('刷新').click();
  await page.getByText('7 条记忆 · 1 条关联', { exact: true }).waitFor();
  await row('合成活动资料').click();
  await button('预览同事件聚合', dialog).click();
  await text('主条候选 · 合成活动资料', dialog).waitFor();
  await button('返回详情', dialog).click();
  assert.equal(count('mergeEvent'), 1, 'previewing an existing link does not write');
  assert(await button('预览同事件聚合', dialog).evaluate((element) => element === document.activeElement));
  await button('预览同事件聚合', dialog).click();
  await button('交换主条和子条', dialog).click();
  await dialog.getByLabel('事件子条与主条的关系').selectOption('conflict');
  assert(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth <= 1));
  await button('确认同事件聚合', dialog).click();
  await dialog.getByText(/原有关联不变/).waitFor();
  await text('展开同事件原文', dialog).click();
  await text(memories.get(main).content, dialog).waitFor();
  await button('撤销同事件聚合', dialog).click();
  await button('确认撤销同事件聚合', dialog).click();
  await text('已撤销同事件聚合。').waitFor();
  assert.deepEqual(edges, [existingEdge], 'aggregation and undo preserve the ordinary relation');
  await button('关闭', dialog).click();
  await row('合成活动经历').click();
  await dialog.getByLabel('目标记忆').selectOption(child);
  await dialog.getByLabel('关系类型').selectOption('related');
  await button('添加关联', dialog).click();
  await text('未保存：这条关联已存在。').waitFor();
  assert.equal(await text('已添加关联。').count(), 0);
  assert.deepEqual(edges, [existingEdge]);
  await dialog.getByLabel('关系类型').selectOption('supports');
  await button('添加关联', dialog).click();
  await text('已添加关联。').waitFor();
  assert.deepEqual(edges, [existingEdge, { ...existingEdge, type: 'supports' }]);
  await button('关闭', dialog).click();
  memories.get(child).locked = true;
  await button('刷新').click();
  await text('锁定', row('合成活动资料')).waitFor();
  await row('合成活动资料').click();
  await text('条目已锁定；需先解锁才能聚合。', dialog).waitFor();
  assert.equal(await button('预览同事件聚合', dialog).count(), 0);
  await button('关闭', dialog).click();
  await page.getByRole('searchbox').fill('活动');
  await button('相关检索').click();
  await text('相关但未核实的补记').waitFor();
  await row('未核实的合成活动').click();
  await text('未知', dialog).waitFor();
  assert.equal(await button('确认并强化', dialog).count(), 0);
  await button('纠正补记', dialog).click();
  await dialog.getByLabel('正文 · 必填').fill('已纠正的印象');
  await button('保存', dialog).click();
  await text('补记已纠正，仍待确认。').waitFor();
  await text('修订历史', dialog).click();
  await dialog.locator('.sl-version').getByText('未核实的合成活动', { exact: true }).first().waitFor();
  await button('确认补记', dialog).click();
  await button('确认补记为正式记忆', dialog).click();
  await text('补记已确认为正式记忆。').waitFor();
  assert.equal(await text('未核实补记', dialog).count(), 0);
  await text('未知', dialog).waitFor();

  await mount('admin.js', 'mountSettings');
  const enable = page.getByRole('checkbox', { name: '启用会话约定提醒' });
  await enable.waitFor();
  assert.equal(await text('高级设置 · 约定提醒').count(), 0);
  const viewport = page.viewportSize();
  await page.setViewportSize({width:1280,height:900});
  const above = await page.getByRole('checkbox',{name:'读取主人档案'}).boundingBox();
  const below = await enable.boundingBox();
  assert(below.y > above.y && Math.abs(below.x - above.x) < 2);
  await page.setViewportSize(viewport);
  assert.equal(await enable.isChecked(), false);
  await enable.check();
  assert.equal(count('saveSettings'), 0);
  await button('确认开启').click();
  await text('已自动保存').waitFor();

  await mount('library.js', 'mountLibrary');
  await button('列表').click();
  await row('合成待办').click();
  await text('会话提醒与截止时间', dialog).click();
  await button('设置提醒', dialog).click();
  const field = (name) => dialog.getByLabel(name);
  const beijingText = (hours) => new Date(time + (hours + 8) * 3600000).toISOString().slice(0, 16);
  await field('提醒时间（北京时间）').fill(beijingText(24));
  await field('截止时间（北京时间，可留空）').fill(beijingText(30));
  await button('保存', dialog).click();
  await text('提醒状态：已排程', dialog).waitFor();
  assert.equal(reminder.remindAt, Math.floor((time + 24 * 3600000) / 60000) * 60000);
  assert.equal(reminder.dueAt, Math.floor((time + 30 * 3600000) / 60000) * 60000);
  const precise = reminder.remindAt + 59825;
  reminder.remindAt = precise;
  await mount('library.js', 'mountLibrary');
  await button('列表').click();
  await row('合成待办').click();
  await text('会话提醒与截止时间', dialog).click();
  await button('修改提醒与截止时间', dialog).click();
  await field('截止时间（北京时间，可留空）').fill(beijingText(54));
  await button('保存', dialog).click();
  await text('提醒状态：已排程', dialog).waitFor();
  assert.equal(reminder.remindAt, precise, 'deadline-only edit preserves reminder milliseconds');
  assert.equal(reminder.dueAt, Date.parse(beijingText(54) + '+08:00'));
  await button('稍后提醒', dialog).click();
  await field('提醒时间（北京时间）').fill(beijingText(25));
  await button('保存', dialog).click();
  await text('提醒状态：已排程', dialog).waitFor();
  assert.equal(reminder.remindAt, Math.floor((time + 25 * 3600000) / 60000) * 60000);
  await button('取消提醒', dialog).click();
  await button('确认取消提醒', dialog).click();
  await text('提醒状态：已取消', dialog).waitFor();
  await dialog.getByText(/提醒历史可在「操作日志」查看/).waitFor();
  assert.equal(count('cancel'), 0, 'cancel reminder must not cancel the commitment');
  await mount('admin.js', 'mountLogs');
  await page.locator('summary').filter({hasText:'取消提醒'}).filter({hasText:'已取消'}).first().waitFor();
  await page.locator('summary').filter({hasText:'稍后提醒'}).filter({hasText:'已排程'}).first().waitFor();
  await page.emulateMedia({ colorScheme: 'dark' });
  assert((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1);
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
  console.log('PASS source panels: trust labels, queue correction/confirmation, linked event preview/undo, candidate ignore, and Beijing reminders');
} finally {
  await browser.close();
}
