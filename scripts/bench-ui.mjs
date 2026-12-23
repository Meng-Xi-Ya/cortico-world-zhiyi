import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { arch, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const args = parseArgs({ options: {
  project: { type: 'string', short: 'p' },
  playwright: { type: 'string' },
  sizes: { type: 'string', default: '100,1000,5000,10000' },
  warmups: { type: 'string', default: '3' },
  samples: { type: 'string', default: '20' },
  'relation-samples': { type: 'string', default: '5' },
  'dense-samples': { type: 'string', default: '4' },
  source: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} }).values;

if (args.help) {
  console.log(`node scripts/bench-ui.mjs [--project ROOT] [--playwright MODULE_OR_TOOLS_ROOT]
[--source] [--sizes 100,1000,5000,10000] [--warmups 3] [--samples 20]
[--relation-samples 5] [--dense-samples 4]

Node 24+ and Microsoft Edge. Paths are relative to the current directory.
Defaults to checked-in dist; use --source to compare without rebuilding. Do not mix modes.
Only synthetic data, isolated temporary SQLite/Edge context, no model or host service.
The first JSON line is run metadata; each later line reports one size or the dense scan.`);
}

function integer(value, min, max) {
  const number = Number(value);
  assert(/^(0|[1-9]\d*)$/u.test(value) && number >= min && number <= max, `Invalid count: ${value}`);
  return number;
}

const origin = 'http://zhiyi-bench.test';
const seed = 12232026;
const epoch = Date.UTC(2026, 0, 1);
const day = 86400000;
const query = '枫影摄影';
const id = (n) => 'M' + n.toString(16).padStart(16, '0');
const rounded = (value) => +value.toFixed(2);
const mib = (bytes) => rounded(bytes / 1024 ** 2);

async function playwrightAt() {
  const root = resolve(args.playwright ?? process.env.ZHIYI_PLAYWRIGHT ??
    join(import.meta.dirname, '../../../共享环境/测试工具'));
  try {
    return createRequire(join(root, 'package.json')).resolve('playwright-core');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
  }
  if (/\.[cm]?js$/u.test(root)) return realpath(root);
  // Shared pnpm toolbox may install Playwright without a top-level symlink.
  const virtual = join(root, 'node_modules', '.pnpm');
  const entries = (await readdir(virtual)).filter((name) => name.startsWith('playwright-core@'));
  assert.equal(entries.length, 1, 'Pass --playwright the exact Playwright entry if multiple versions are installed');
  return realpath(join(virtual, entries[0], 'node_modules', 'playwright-core', 'index.mjs'));
}

async function uiFiles(project) {
  const directory = join(project, args.source ? 'ui' : 'dist');
  const names = args.source ? (await readdir(directory, { recursive: true }))
    .map((name) => name.replaceAll('\\', '/')).filter((name) => /\.(js|css)$/u.test(name)).sort()
    : ['webui.js', 'webui.css'];
  const files = await Promise.all(names.map(async (name) => [name, await readFile(join(directory, name))]));
  const hashes = Object.fromEntries(files.map(([name, data]) => [name, createHash('sha256').update(data).digest('hex')]));
  return { files: new Map(files.map(([name, data]) => ['/' + name, data])), hashes };
}

function fixture(size, world, transaction) {
  let random = seed;
  const text = (length) => Array.from({ length }, () => {
    random ^= random << 13;
    random ^= random >>> 17;
    random ^= random << 5;
    return String.fromCharCode(0x4e00 + (random >>> 0) % 20000);
  }).join('');
  // Background rows intentionally have no common template. The dense case is measured separately.
  const event = `${query}在灯塔使用橙色滤镜和三脚架记录晚霞。洗照片时发现镜头边缘的水滴。`;
  const marked = [
    ['植物温室', '多肉盆栽出现花苞，拿软刷除掉土面的灰粒。', ['模拟同日'], 0],
    ['木刻印刷', '使用麻纸拓印波纹，再把滚筒洗净装盒。', ['模拟同日'], 0],
    ['松针烘焙', '松针烘焙选用荞麦、杏仁和桂皮，烤箱中出现焦糖香气。', ['松针烘焙'], 0],
    ['松针烘焙后续', '松针烘焙选用荞麦、杏仁和桂皮，烤箱中出现焦糖香气，后来复盘调整火候。', ['松针烘焙'], day],
    [query + '灯塔', event, [query], 0],
    [query + '晚霞', event + '补充：最后整理到同一份影集。', [query], 0],
  ];
  transaction(world.db, () => {
    const db = world.db;
    const op = db.prepare('INSERT INTO operation_logs(at,category,source,action,id,status) VALUES(?,?,?,?,?,?)');
    const recall = db.prepare('INSERT INTO recall_logs VALUES(?,?)');
    const job = db.prepare('INSERT INTO job_logs VALUES(?,?)');
    const reminder = db.prepare('INSERT INTO reminder_logs(id,action,at,status,source) VALUES(?,?,?,?,?)');
    for (let n = 1; n <= size; n++) {
      const stamp = epoch + n * 1000;
      const [title, content, tags, offset] = marked[n - size + 5] ?? [text(12), text(57), [], null];
      world.store.save({ id: id(n), title, content, tags, createdAt: stamp, updatedAt: stamp,
        occurredAt: offset === null ? stamp - day : epoch - 2 * day + offset,
        kind: ['experience', 'preference', 'self'][n % 3], tier: 'normal', status: 'active',
        subject: ['self', 'owner', 'shared'][n % 3], confidence: 0.7,
        locked: false, pinned: false, sensitive: false, localOnly: false, suppressed: false, done: false,
        expiresAt: 0, confirmedAt: 0, archivedAt: 0, lastRecall: 0, confirmCount: 0, recallCount: 0 });
      switch (n % 4) {
        case 0: op.run(stamp, 'memory', 'owner', 'update', id(n), 'success'); break;
        case 1: recall.run(stamp, JSON.stringify({ mode: 'local', channel: 'panel', returned: 1 })); break;
        case 2: job.run(stamp, JSON.stringify({ mode: 'manual', status: 'completed', source: 'owner' })); break;
        case 3: reminder.run(id(n), 'cancelReminder', stamp, 'cancelled', 'owner'); break;
      }
    }
    const edge = db.prepare("INSERT INTO edges(src,dst,type) VALUES(?,?,'related')");
    for (let n = 3; n <= size - 6; n += 4) edge.run(id(n), id(n - 2));
    // Use stable versions to keep scan snapshots reproducible across runs.
    db.exec("UPDATE edge_versions SET version=substr(src,2)||substr(dst,2)");
    assert.equal(world.store.all().length, size);
    assert.equal(db.prepare('SELECT count(*) AS count FROM operation_logs').get().count, Math.floor(size / 4));
    world.setMeta('localScope', '12232026-0000-4000-8000-000000000001');
  });
}

function summarize(samples) {
  const sorted = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const middle = (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
  const frames = samples.map((sample) => sample.frameMs ?? 0);
  const heap = samples.map((sample) => sample.heapBytes ?? 0);
  return { n: sorted.length, medianMs: rounded(middle), p95Ms: rounded(sorted[Math.ceil(sorted.length * 0.95) - 1]),
    ...(frames.some(Boolean) && { longestFrameMs: rounded(Math.max(...frames)) }),
    ...(heap.some(Boolean) && { rendererJsHeapPeakMiB: mib(Math.max(...heap)) }) };
}

function rendererProbe() {
  let start, lastFrame, frameMs, heapBytes, handle;
  function frame(now) {
    frameMs = Math.max(frameMs, now - (lastFrame ?? start));
    lastFrame = now;
    heapBytes = Math.max(heapBytes, performance.memory.usedJSHeapSize);
    handle = requestAnimationFrame(frame);
  }
  function begin(since = performance.now()) {
    cancelAnimationFrame(handle);
    start = since;
    frameMs = 0;
    lastFrame = undefined;
    heapBytes = performance.memory.usedJSHeapSize;
    handle = requestAnimationFrame(frame);
  }
  function end() {
    cancelAnimationFrame(handle);
    return { ms: performance.now() - start, frameMs, heapBytes };
  }
  const button = (label) => [...document.querySelectorAll('button')].find((item) => item.textContent === label);
  const rowTitles = () => [...document.querySelectorAll('.sl-line .sl-name')].map((node) => node.textContent);
  const wait = (condition) => new Promise((done, fail) => {
    const limit = performance.now() + 15000;
    function check() {
      if (condition()) return requestAnimationFrame(() => requestAnimationFrame(done));
      if (performance.now() >= limit) return fail(Error('Timed out waiting for visible benchmark result'));
      requestAnimationFrame(check);
    }
    check();
  });
  window.bench = { begin, end, button, rowTitles, wait };
  begin(0);
}

async function openPage(browser, assets, invoke) {
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block', reducedMotion: 'reduce',
    viewport: { width: 1280, height: 920 }, timezoneId: 'Asia/Shanghai' });
  const issues = [];
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => issues.push(error.message));
  await page.addInitScript(rendererProbe);
  const styles = args.source ? ['admin.css', 'library.css', 'motion.css'] : ['webui.css'];
  const markup = '<!doctype html><meta charset=utf-8><link rel=icon href="data:,">' +
    styles.map((name) => `<link rel="stylesheet" href="/${name}">`).join('') + '<main></main>';
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.href === origin + '/') return route.fulfill({ contentType: 'text/html', body: markup });
    if (url.href === origin + '/rpc' && request.method() === 'POST') {
      try {
        const { panel, action, input } = request.postDataJSON();
        const result = await invoke(panel, action, input);
        return route.fulfill({ json: result });
      } catch (error) {
        issues.push(`Benchmark RPC failed: ${error.message}`);
        return route.fulfill({ status: 500, json: { message: error.message } });
      }
    }
    const body = assets.get(url.pathname);
    if (url.origin === origin && body && !url.search) {
      return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'application/javascript', body });
    }
    issues.push(`Blocked browser request: ${url.href}`);
    return route.abort();
  });
  return { context, page, issues };
}

async function mount(page, panel, start) {
  return page.evaluate(async ({ panel, start, source }) => {
    const { bench } = window;
    if (start) bench.begin();
    window.child?.dispose();
    const root = document.querySelector('main');
    root.replaceChildren();
    let initialList = panel === 'library';
    const invoke = async (action, payload) => {
      if (initialList && action === 'list') {
        initialList = false;
        queueMicrotask(() => bench.button('列表')?.click());
      }
      const response = await fetch('/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ panel, action, input: payload[0] }) });
      const data = await response.json();
      if (!response.ok) throw Error(data.message);
      return data;
    };
    if (source) {
      const ctl = new AbortController();
      root.className = 'sy';
      const module = await import(panel === 'library' ? '/library.js' : '/admin.js');
      const child = await module[panel === 'library' ? 'mountLibrary' : 'mountLogs']({ root, signal: ctl.signal,
        call: (action, input = {}) => invoke(action, [input]) });
      window.child = { dispose() { ctl.abort(); child?.dispose?.(); } };
    } else {
      const { default: { panels } } = await import('/webui.js');
      window.child = await panels[panel].mount({ root, invoke });
    }
    await bench.wait(() => panel === 'library' ? bench.rowTitles().length > 0 :
      [...root.querySelectorAll('[role=status]')].some((item) => item.textContent === '第 1 页'));
    return { ...bench.end(), titles: panel === 'library' ? bench.rowTitles() : undefined };
  }, { panel, start, source: !!args.source });
}

async function logPage(page, next) {
  return page.evaluate(async (next) => {
    const { bench } = window;
    const button = bench.button(next ? '下一页' : '上一页');
    if (!button || button.disabled) throw Error('Missing expected log pagination control');
    bench.begin();
    button.click();
    const label = next ? '第 2 页' : '第 1 页';
    await bench.wait(() => [...document.querySelectorAll('[role=status]')].some((item) => item.textContent === label));
    return { ...bench.end(), count: document.querySelectorAll('.sa-log-entry').length };
  }, next);
}

async function search(page) {
  return page.evaluate(async (query) => {
    const { bench } = window;
    const search = document.querySelector('input[type=search]');
    search.value = query;
    search.dispatchEvent(new Event('input', { bubbles: true }));
    bench.begin();
    bench.button('相关检索').click();
    await bench.wait(() => document.querySelector('.sl-notice').textContent.startsWith('按相关度展示'));
    return { ...bench.end(), titles: bench.rowTitles() };
  }, query);
}

async function graphDrag(page, direction) {
  const point = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('.sl-node:not(.sl-core)')];
    for (const [index, node] of nodes.entries()) {
      const circle = node.querySelector('circle:last-of-type');
      const rect = circle.getBoundingClientRect();
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      if (x < 110 || x > innerWidth - 110 || y < 120 || y > innerHeight - 110) continue;
      if (node.contains(document.elementFromPoint(x, y))) return { x, y, index, before: node.getAttribute('transform') };
    }
    return null;
  });
  assert(point, 'No visible draggable graph node');
  await page.mouse.move(point.x, point.y);
  await page.evaluate(() => window.bench.begin());
  await page.mouse.down();
  await page.mouse.move(point.x + direction * 36, point.y + direction * 22, { steps: 8 });
  await page.mouse.up();
  return page.evaluate(async ({ index, before }) => {
    const { bench } = window;
    const node = document.querySelectorAll('.sl-node:not(.sl-core)')[index];
    await bench.wait(() => node.getAttribute('transform') !== before &&
      document.querySelector('.sl-layout-status')?.textContent === '节点位置已保存在此设备。');
    return bench.end();
  }, point);
}

async function repeated(warmups, samples, fn) {
  const results = [];
  for (let i = 0; i < warmups + samples; i++) {
    const sample = await fn(i);
    if (i >= warmups) results.push(sample);
  }
  return results;
}

function relationEvidence(result, size) {
  const key = (a, b) => [a, b].sort().join('/');
  const same = key(id(size - 1), id(size));
  const follow = key(id(size - 3), id(size - 2));
  const noise = key(id(size - 5), id(size - 4));
  const labels = new Map([[same, 'same'], [follow, 'next']]);
  const top = result.items.map(({ from, to, type, reasons }) => ({ from, to, type, reasons }));
  const found = new Set(top.filter(({ from, to, type }) => labels.get(key(from, to)) === type)
    .map(({ from, to }) => key(from, to)));
  return { total: result.total, top, semanticCount: result.semanticCount, correctTop5: found.size,
    falsePositivesTop5: top.length - found.size, knownMissesTop5: [...labels].filter(([pair]) => !found.has(pair)),
    sharedDateAndTagNoiseTop5: top.some(({ from, to }) => key(from, to) === noise) };
}

async function measureSize(options) {
  const { browser, files, world, size, worldStartMs, warmups, samples, relations } = options;
  const { invoke: call } = world.webUi();
  const allowed = { library: ['list', 'ownerRead', 'search'], logs: ['readSettings', 'operationLogs'] };
  const issues = [];
  let searchRows, logPage1, logPage2, listBackendMs;
  const run = async (panel, action, input) => {
    if (!allowed[panel]?.includes(action)) {
      issues.push(`Blocked panel method: ${panel}/${action}`);
      throw Error(issues.at(-1));
    }
    const start = performance.now();
    const result = await call(panel, action, [input ?? {}]);
    if (action === 'list') listBackendMs = performance.now() - start;
    if (action === 'search') searchRows = result.rows;
    if (action === 'operationLogs') {
      const order = result.items.map(({ at, id, category, action }) => [at, id, category, action]);
      if (input?.cursor) logPage2 = order;
      else logPage1 = order;
    }
    return result;
  };
  const { context, page, issues: browserIssues } = await openPage(browser, files, run);
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  try {
    await page.goto(origin + '/', { waitUntil: 'load' });
    const cold = await mount(page, 'library', false);
    const coldListBackendMs = rounded(listBackendMs);
    assert.equal(cold.titles.length, 24);
    const list = await repeated(warmups, samples, async () => {
      const data = await mount(page, 'library', true);
      assert.deepEqual(data.titles, cold.titles);
      return { ...data, backendMs: listBackendMs };
    });
    const warmLogs = await mount(page, 'logs', true);
    const logs = await repeated(warmups, samples, async (i) => {
      const data = await logPage(page, i % 2 === 0);
      assert.equal(data.count, 30);
      return data;
    });
    assert(logPage1 && logPage2 && logPage1.at(-1)[0] > logPage2[0][0], 'Expected disjoint chronological pages');
    for (const order of [logPage1, logPage2]) assert(order.every(([at], i) => !i || at < order[i - 1][0]));
    await mount(page, 'library', true);
    const searches = await repeated(warmups, samples, async () => {
      const data = await search(page);
      assert(searchRows.length && searchRows.some(({ id: rowId }) => rowId === id(size)));
      assert.deepEqual(data.titles, searchRows.slice(0, 24).map(({ title }) => title));
      return data;
    });
    await mount(page, 'library', true);
    await page.getByRole('button', { name: '星图', exact: true }).click();
    const nodes = page.locator('.sl-node:not(.sl-core)');
    await nodes.first().waitFor();
    const graphNodeCount = await nodes.count();
    const drag = await repeated(warmups, samples, (i) => graphDrag(page, i % 2 ? -1 : 1));
    assert.deepEqual([...issues, ...browserIssues], []);

    let relation, coldScanMs;
    const scans = await repeated(1, relations, async (i) => {
      const start = performance.now();
      const result = await call('quality', 'relationCandidates', [{ limit: 5 }]);
      const ms = performance.now() - start;
      const evidence = relationEvidence(result, size);
      if (i === 0) {
        relation = evidence;
        coldScanMs = rounded(ms);
      } else assert.deepEqual(evidence, relation);
      return { ms };
    });
    await delay(20); // Let the event-loop probe observe the final synchronous work.
    console.log(JSON.stringify({ size, worldStartMs, coldList: summarize([cold]), warmList: summarize(list),
      listBackend: { coldMs: coldListBackendMs, ...summarize(list.map(({ backendMs }) => ({ ms: backendMs }))) },
      firstLogPageOnWarmContext: summarize([warmLogs]), logPagination: summarize(logs), graphNodeCount,
      graphDrag: summarize(drag), localSearch: { ...summarize(searches), query, ids: searchRows.map(({ id }) => id) },
      relationScan: { coldMs: coldScanMs, ...summarize(scans), ...relation },
      listOrder: cold.titles, logOrder: [logPage1, logPage2], nodeRssHighWaterMiB: mib(process.resourceUsage().maxRSS * 1024),
      nodeLongestEventLoopDelayMs: rounded(loop.max / 1e6) }));
  } finally {
    loop.disable();
    await context.close();
  }
}

async function denseBenchmark(project, samples) {
  const { scanPairs } = await import(pathToFileURL(join(project, 'src/similarity.js')));
  const size = 1500;
  const shared = Array.from({ length: 179 }, (_, i) => String.fromCharCode(0x4e00 + i)).join('');
  const rows = Array.from({ length: size }, (_, i) => ({
    id: id(i + 1), content: shared + String.fromCharCode(0xe000 + i), subject: 'self', kind: 'experience',
  }));
  let cold, longestBatchMs = 0, pairs;
  const result = await repeated(1, samples, (i) => {
    let count = 0, yields = 0;
    const start = performance.now();
    let last = start;
    for (const _ of scanPairs(rows, size, [], { duplicate: () => count++ })) {
      const now = performance.now();
      longestBatchMs = Math.max(longestBatchMs, now - last);
      last = now;
      yields++;
    }
    const end = performance.now();
    longestBatchMs = Math.max(longestBatchMs, end - last);
    assert.equal(count, size * (size - 1) / 2);
    assert(yields > 0);
    pairs = count;
    if (i === 0) cold = rounded(end - start);
    return { ms: end - start };
  });
  console.log(JSON.stringify({ denseSimilarity: { size, pairs, coldMs: cold, ...summarize(result),
    longestBatchMs: rounded(longestBatchMs), nodeRssHighWaterMiB: mib(process.resourceUsage().maxRSS * 1024) } }));
}

async function main() {
  const project = await realpath(resolve(args.project ?? join(import.meta.dirname, '..')));
  const sizes = args.sizes.split(',').map((value) => integer(value, 61, 10000));
  assert.equal(new Set(sizes).size, sizes.length, 'Sizes must be unique');
  const samples = integer(args.samples, 2, 100);
  const warmups = integer(args.warmups, 0, 20);
  const relations = integer(args['relation-samples'], 1, 20);
  const dense = integer(args['dense-samples'], 0, 20);
  const playwright = await playwrightAt();
  const { chromium } = await import(pathToFileURL(playwright));
  const { version: playwrightVersion } = JSON.parse(await readFile(join(dirname(playwright), 'package.json'), 'utf8'));
  const { files, hashes } = await uiFiles(project);
  const backend = join(project, 'src');
  const srcNames = (await readdir(backend, { recursive: true })).filter((name) => /\.(js|md)$/u.test(name)).sort();
  const digest = createHash('sha256');
  for (const name of srcNames) digest.update(name.replaceAll('\\', '/') + '\0').update(await readFile(join(backend, name)));
  const backendSha256 = digest.digest('hex');
  const { default: definition } = await import(pathToFileURL(join(backend, 'index.js')));
  const { transaction } = await import(pathToFileURL(join(backend, 'store.js')));
  const originalFetch = globalThis.fetch;
  const blocked = () => { throw Error('External services and mutations are disabled in this benchmark'); };
  globalThis.fetch = blocked;
  const cfg = { ...definition.defaults(), logDays: 3650, memoryRead: true, reminderEnabled: false, scheduleEnabled: false,
    embeddingEnabled: false, rerankEnabled: false, autoIndex: false, backupEnabled: false, decayEnabled: false };
  const create = (dataDir) => definition.create({ cfg, dataDir, secret: () => '', storeSecret: blocked, persist: blocked });
  const host = { store: { latestCursor: () => 0 }, pushDeferred: blocked, log: { warn: blocked } };
  let browser, directory;
  try {
    const launch = performance.now();
    browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-precise-memory-info'] });
    const browserLaunchMs = rounded(performance.now() - launch);
    directory = await mkdtemp(join(tmpdir(), 'zhiyi-bench-'));
    console.log(JSON.stringify({ project: relative(process.cwd(), project) || '.', mode: args.source ? 'source' : 'dist',
      hashes, backendSha256, seed, epoch, sizes, warmups, samples, relationSamples: relations, denseSamples: dense,
      node: process.version, os: `${platform()} ${release()} ${arch()}`, cpu: cpus()[0]?.model, cores: cpus().length,
      ramMiB: mib(totalmem()), edge: browser.version(), playwrightVersion, browserLaunchMs,
      viewport: '1280x920', reducedMotion: true, panelTransport: 'intercepted JSON fetch (no HTTP server)',
      sampleNote: 'cold = fresh context, not flushed OS cache; ' +
        'UI waits two RAF after DOM ready; longest frame includes initial wait and is not a dropped-frame counter; ' +
        'renderer heap is sampled JS heap, not whole Edge RSS; Node RSS is process-wide cumulative high water' }));
    for (const size of sizes) {
      const dataDir = join(directory, String(size));
      const initial = create(dataDir);
      try {
        await initial.start(host);
        await initial.inProgress;
        fixture(size, initial, transaction);
      } finally {
        await initial.stop();
      }
      const world = create(dataDir);
      try {
        const start = performance.now();
        await world.start(host);
        await world.inProgress;
        await measureSize({ browser, files, world, size, worldStartMs: rounded(performance.now() - start),
          warmups, samples, relations });
      } finally {
        await world.stop();
      }
    }
    if (dense) await denseBenchmark(project, dense);
  } finally {
    globalThis.fetch = originalFetch;
    try {
      await browser?.close();
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }
}

if (!args.help) await main();
