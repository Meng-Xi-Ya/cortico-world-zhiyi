import { readFile } from 'node:fs/promises';

// Only serve the source modules requested by the test, with no network fallback.
export async function loadSourcePage(page, names, html, unexpected) {
  const resources = new Map();
  for (const name of new Set(['dom.js', 'labels.js', 'organize.js', 'library-controls.js',
    'avatar.js', 'owner.js', 'constellation.js', 'library-shared.js',
    'settings-form.js', 'data-management.js', 'key-card.js', 'model-settings.js',
    'memory-detail.js', 'graph-layout.js', 'log-view.js', ...names])) {
    resources.set('/' + name, await readFile(new URL('../ui/' + name, import.meta.url)));
  }
  resources.set('/src/trust.js', await readFile(new URL('../src/trust.js', import.meta.url)));
  resources.set('/src/time.js', await readFile(new URL('../src/time.js', import.meta.url)));
  const origin = 'http://shiyi.test';
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.href === origin + '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (url.origin === origin && resources.has(url.pathname)) {
      const contentType = url.pathname.endsWith('.js') ? 'application/javascript' : 'text/css';
      return route.fulfill({ contentType, body: resources.get(url.pathname) });
    }
    unexpected.push(url.href);
    return route.abort();
  });
  await page.goto(origin + '/');
}
