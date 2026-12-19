import { globSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const files = globSync(['build.mjs', '{src,ui,tests,scripts,dist}/**/*.{js,mjs}']);
for (const path of files) execFileSync(process.execPath, ['--check', path], { stdio: 'inherit' });
const { default: definition } = await import('../src/index.js');
const prompts = definition.create({ cfg: definition.defaults() }).webUi().promptDocs.map(doc => ({
  key: doc.key, title: doc.title, role: doc.role, content: readFileSync(doc.path, 'utf8')
}));
const expected = JSON.parse(JSON.stringify({ ...definition.describe, prompts }));
assert.deepEqual(JSON.parse(readFileSync('describe.json', 'utf8')), expected, 'Rebuild describe.json');
console.log(`${files.length} scripts and description checked`);
