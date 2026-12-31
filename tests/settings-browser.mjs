import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { defaults } from '../src/config.js';
import { loadSourcePage } from './source-page.mjs';

const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 720 } });
  page.setDefaultTimeout(4500);
  const unexpected = [];
  await loadSourcePage(page, ['admin.js', 'admin.css'],
    '<meta charset=utf-8><link rel=icon href="data:,"><link rel=stylesheet href=/admin.css><main class=sy></main>', unexpected);
  await page.evaluate(async cfg => {
    const { mountSettings } = await import('/admin.js');
    const original = window.setTimeout;
    window.setTimeout = (fn, delay, ...args) => original(fn, delay === 8000 ? 100 : delay, ...args);
    window.counts = { backups: 0, reflectionStatus: 0 };
    window.late = [];
    window.runs = 0;
    window.savedPatches = [];
    mountSettings({ root: document.querySelector('main'), call: async (method, patch) => {
      if (method === 'readSettings') return cfg;
      if (method === 'saveSettings') {
        savedPatches.push(patch);
        cfg = { ...cfg, ...patch };
        return cfg;
      }
      if (method === 'runReflection') { window.runs++; return { status: 'completed' }; }
      if (!(method in counts)) throw Error(method);
      const n = ++counts[method];
      const result = method === 'backups' ? [`manual-${1700000000000 + n}.json`] :
        { createsToday: 0, createLimit: 2, nextAt: Date.now(), lastReason: `合成结果${n}，已延后`,
          lastStatus: 'deferred', lastSummary: `总结${n}` };
      if (n === (method === 'backups' ? 2 : 1)) return new Promise(resolve => late.push(() => resolve(result)));
      return result;
    } });
  }, defaults());
  const refresh = page.getByRole('button', { name: '刷新', exact: true });
  await page.getByText(/读取反思状态失败/).waitFor();
  assert.equal(await refresh.count(), 1);
  await refresh.click();
  await page.getByText(/合成结果2/).waitFor();
  const selector = page.getByLabel('选择备份');
  await page.waitForFunction(() => document.querySelector('[aria-label="选择备份"]').textContent.includes('读取备份失败'));
  await refresh.click();
  await page.getByText(/合成结果3/).waitFor();
  await page.evaluate(async () => { late.forEach(resolve => resolve()); await new Promise(requestAnimationFrame); });
  assert.match(await page.locator('main').innerText(), /合成结果3/);
  assert.equal(await selector.locator('option').last().getAttribute('value'), 'manual-1700000000003.json');
  assert.deepEqual(await page.evaluate(() => counts), { backups: 3, reflectionStatus: 3 });
  await page.getByText(/下次反思 今日/).waitFor();
  assert.equal(await page.getByText('总结3').isVisible(), false);
  const actions = page.locator('.sa-reflection-actions');
  const run = actions.getByText('立即反思');
  const confirm = actions.getByText('确认反思');
  await run.click();
  await confirm.press('Escape');
  await run.waitFor();
  for (const width of [960, 1080]) {
    await page.setViewportSize({ width, height: 720 });
    const [button, status, limit] = await Promise.all([
      page.getByRole('button', { name: '立即反思' }).boundingBox(),
      actions.getByText('今日未完成').boundingBox(),
      page.locator('[name=dailyReflectionEnabled]').boundingBox(),
    ]);
    assert(limit.x + limit.width <= button.x && button.x < status.x);
    const advanced = page.getByText('高级设置 · 反思时间和新增上限');
    for (const open of [false, true]) {
      for (const name of ['reflectionCreates', 'reflectionTime'])
        assert.equal(await page.locator(`[name=${name}]`).isVisible(), open);
      await advanced.click();
    }
    const center = box => box.y + box.height / 2;
    for (const item of [button, status]) assert(Math.abs(center(item) - center(limit)) <= 1);
    const card = actions.locator('xpath=ancestor::section[1]');
    const before = await card.boundingBox();
    await run.click();
    const cancel = actions.getByText('取消');
    const cost = actions.getByText(/可能产生费用/);
    assert((await confirm.boundingBox()).x < (await cancel.boundingBox()).x);
    assert((await cancel.boundingBox()).x < (await cost.boundingBox()).x);
    assert.equal((await card.boundingBox()).height, before.height);
    await cancel.click();
  }
  assert.equal(await page.evaluate(() => runs), 0);
  await run.click();
  await confirm.click();
  await page.getByText(/合成结果4/).waitFor();
  assert.equal(await page.evaluate(() => runs), 1);
  assert.equal(await page.getByText(/反思总结/).count(), 0);
  const schedule = page.locator('section').filter({ has: page.getByRole('heading', { name: '定时整理', exact: true }) });
  const consent = schedule.locator('[name=jobLinkRemote]');
  const automatic = schedule.locator('[name=scheduleEnabled]');
  const patches = [];
  for (const width of [390, 1080]) {
    await page.setViewportSize({ width, height: 720 });
    assert(await consent.isVisible());
    assert.equal(await consent.isChecked(), false);
    assert.equal(await automatic.isChecked(), false);
    await consent.click();
    const note = schedule.locator('.sa-confirm');
    await note.waitFor();
    assert.match(await note.innerText(), /手动和定时整理.*向量检索和重排序.*原话摘录.*标题和摘要.*收费/s);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await note.getByRole('button', { name: '取消' }).click();
    assert.equal(await consent.isChecked(), false);
    assert.deepEqual(await page.evaluate(() => savedPatches), patches);
    await consent.click();
    await note.getByRole('button', { name: '确认开启' }).click();
    patches.push({ jobLinkRemote: true });
    await page.waitForFunction(n => savedPatches.length === n, patches.length);
    assert(await consent.isChecked());
    await consent.click();
    patches.push({ jobLinkRemote: false });
    await page.waitForFunction(n => savedPatches.length === n, patches.length);
    assert.deepEqual(await page.evaluate(() => savedPatches), patches);
    assert.equal(await automatic.isChecked(), false);
  }
  console.log('PASS independent link consent in schedule card: default off, cancel, enable and revoke');
  await page.evaluate(async cfg => {
    const { mountLogs } = await import('/admin.js');
    const root = document.createElement('main');
    root.className = 'sy';
    document.body.replaceChildren(root);
    window.summaryReads = [];
    mountLogs({ root, call: async (method, args) => {
      if (method === 'readSettings') return cfg;
      if (method === 'operationLogs') return { items: ['manualReflection', 'scheduledReflection'].map((action, i) =>
        ({ category: 'job', status: 'completed', id: String(i), action, at: Date.now() })) };
      if (method === 'reflectionSummary') {
        window.summaryReads.push(args.id);
        return '历史总结' + args.id;
      }
      throw Error(method);
    } });
  }, defaults());
  await page.locator('.sa-log-entry').first().waitFor();
  assert.deepEqual(await page.evaluate(() => summaryReads), []);
  for (const i of [0, 1]) {
    const entry = page.locator('.sa-log-entry').nth(i);
    await entry.locator('summary').click();
    await entry.getByText('历史总结' + i).waitFor();
  }
  assert.deepEqual(await page.evaluate(() => summaryReads), ['0', '1']);
  assert.deepEqual(unexpected, []);
  console.log('PASS independent timeouts, one refresh, retry and late replies');
} finally { await browser.close(); }
