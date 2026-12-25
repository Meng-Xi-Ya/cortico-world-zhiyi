import { globSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { uiFingerprint } from './ui-fingerprint.mjs';

const files = globSync(['build.mjs', '{src,ui,tests,scripts,dist}/**/*.{js,mjs}']);
for (const path of files) execFileSync(process.execPath, ['--check', path], { stdio: 'inherit' });
const { default: definition } = await import('../src/index.js');
const ui = definition.create({ cfg: definition.defaults() }).webUi();
const { inputs, digest } = JSON.parse(readFileSync('scripts/ui-build.json', 'utf8'));
assert.equal(uiFingerprint(inputs), digest, 'UI sources or outputs changed; run npm run build');
const { default: client } = await import('../dist/webui.js');
const ids = ui.panels.map(panel => panel.id);
assert.equal(ids.length, 6);
assert.deepEqual(Object.keys(client.panels), ids, 'Panel exports must match the host order');
for (const id of ids) assert.equal(typeof client.panels[id].mount, 'function', id);
const prompts = ui.promptDocs.map(doc => ({
  key: doc.key, title: doc.title, role: doc.role, content: readFileSync(doc.path, 'utf8')
}));
const expected = JSON.parse(JSON.stringify({ ...definition.describe, prompts }));
assert.deepEqual(JSON.parse(readFileSync('describe.json', 'utf8')), expected, 'Rebuild describe.json');
console.log(`${files.length} scripts and description checked`);
