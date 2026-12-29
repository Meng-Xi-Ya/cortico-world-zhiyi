import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { defaults } from '../src/config.js';
import { loadSourcePage } from './source-page.mjs';

const baseline = process.argv.includes('--baseline');
const playwright = process.env.ZHIYI_PLAYWRIGHT;
const { chromium } = await import(playwright ? pathToFileURL(playwright).href : 'playwright-core');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const baseUrl = 'https://vectors.example.test/' + 'long-vector-prefix-'.repeat(19) + 'v1';
const rerankUrl = 'https://rank.example.test/' + 'long-rerank-prefix-'.repeat(19) + 'v1/rerank';
const upstreamError = '合成接口异常 · ' + 'unbroken-upstream-message-'.repeat(14);
const initialBudget = { dailyRequests: 314, batchSize: 36, concurrency: 3, timeoutMs: 12800 };

async function measure(page) {
  return page.evaluate(() => {
    const doc = document.scrollingElement;
    const cards = [...document.querySelectorAll('.sa-page > .sy-card')];
    const heights = cards.map((card) => Math.round(card.getBoundingClientRect().height));
    const padding = cards.map((card) => [getComputedStyle(card).paddingBlock, getComputedStyle(card).paddingInline]);
    return { heights, padding, scroll: doc.scrollHeight - doc.clientHeight, overflow: doc.scrollWidth - doc.clientWidth };
  });
}

async function inspect(viewport) {
  const page = await browser.newPage({ offline: true, viewport });
  page.setDefaultTimeout(5500);
  const errors = [];
  const unexpected = [];
  const patches = [];
  const config = { ...defaults(), baseUrl, rerankUrl, model: 'mock-vector', rerankModel: 'mock-rank', ...initialBudget };
  let lastError = '';
  page.on('pageerror', (error) => errors.push(error.message));
  await page.exposeFunction('rpc', (method, args) => {
    switch (method) {
      case 'readSettings': return config;
      case 'saveSettings':
        patches.push(args);
        Object.assign(config, args);
        return config;
      case 'vectorStatus':
        return { indexed: 24, eligible: 27, pending: 3, dimensions: 768, today: 41,
          dailyRequests: config.dailyRequests, lastError };
      case 'probe':
        lastError = upstreamError;
        return { ok: false };
      default: assert.fail(`Unexpected model action: ${method}`);
    }
  });
  await loadSourcePage(page, ['admin.js', 'admin.css'],
    '<meta charset=utf-8><link rel=icon href="data:,"><link rel=stylesheet href=/admin.css>' +
    '<style>body { margin: 0; padding: 0 10px; }</style><main class=sy></main>', unexpected);
  await page.evaluate(async () => {
    const { mountModel } = await import('/admin.js');
    const root = document.querySelector('main');
    mountModel({ root, call: window.rpc });
  });
  await page.getByText(/向量索引 24 \/ 27/).waitFor();
  await page.evaluate(() => document.fonts.ready);
  const cards = page.locator('.sa-page > .sy-card');
  const vector = cards.nth(0);
  const rerank = cards.nth(1);
  assert.deepEqual(await cards.locator('h3').allTextContents(),
    baseline ? ['向量检索', '重排序'] : ['向量检索', '重排序', '请求预算']);
  const defaultLayout = await measure(page);
  if (baseline) await vector.locator('summary', { hasText: '请求预算' }).click();
  else assert.equal(await page.locator('summary', { hasText: '请求预算' }).count(), 0);
  const budget = baseline ? vector : cards.last();
  const budgetFields = ['dailyRequests', 'batchSize', 'concurrency', 'timeoutMs'];
  for (const key of budgetFields) {
    const input = budget.locator(`input[name="${key}"]`);
    assert(await input.isVisible(), `${key} is visible`);
    assert.equal(await input.inputValue(), String(initialBudget[key]));
    assert.equal(await page.locator(`input[name="${key}"]`).count(), 1);
  }
  const budgetVisibleLayout = await measure(page);

  const vectorAddress = vector.getByLabel('接口地址', { exact: true });
  const rerankAddress = rerank.getByLabel('重排序接口完整地址', { exact: true });
  assert.equal(await vectorAddress.inputValue(), baseUrl);
  assert.equal(await rerankAddress.inputValue(), rerankUrl);
  const [vectorBox, rerankBox] = await Promise.all([vectorAddress.boundingBox(), rerankAddress.boundingBox()]);

  const action = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  await action('测试连接').click();
  await action('确认测试连接').click();
  await page.getByText('连接测试失败', { exact: true }).waitFor();
  const upstream = page.getByText(upstreamError, { exact: true });
  await upstream.waitFor();
  const errorLayout = await measure(page);
  assert.equal(errorLayout.overflow, 0, 'long provider error does not overflow the panel');

  const daily = budget.locator('input[name="dailyRequests"]');
  await daily.fill('0');
  await daily.press('Enter');
  await budget.getByRole('alert').getByText('请输入 1～100000 的整数').waitFor();
  assert.deepEqual(patches, []);
  await daily.fill('315');
  await daily.press('Enter');
  await page.getByText(/今日请求 41 \/ 315/).waitFor();
  assert.deepEqual(patches, [{ dailyRequests: 315 }]);
  assert.deepEqual(budgetFields.map((key) => config[key]), [315, 36, 3, 12800]);
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
  await page.close();
  return { viewport, defaultLayout, budgetVisibleLayout, errorLayout,
    addressWidths: [Math.round(vectorBox.width), Math.round(rerankBox.width)] };
}

try {
  for (const width of [1080, 390]) {
    console.log(JSON.stringify({ edge: browser.version(), baseline, ...await inspect({ width, height: 640 }) }));
  }
} finally {
  await browser.close();
}
