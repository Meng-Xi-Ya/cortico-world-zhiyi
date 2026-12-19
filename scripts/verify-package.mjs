import { execFileSync } from 'node:child_process';
import { readFileSync, globSync } from 'node:fs';
import assert from 'node:assert/strict';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
assert.equal(pkg.name, 'cortico-world-zhiyi');
assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0);
const latest = readFileSync('CHANGELOG.md', 'utf8').match(/^##\s+(\S+)/m)?.[1];
assert.equal(latest, pkg.version);
const args = [process.env.npm_execpath, 'pack', '--dry-run', '--ignore-scripts', '--json'];
const [pack] = JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' }));
assert.equal(pack.version, pkg.version);
const { icon, screenshots, describe, webUiClient, webUiStyle } = pkg.cortico;
const required = ['package.json', 'LICENSE', 'README.md', 'CHANGELOG.md', 'src/index.js', 'src/ENV_PROMPT.md',
  ...globSync('src/**/*.js').map(p => p.replaceAll('\\', '/')), icon, ...screenshots, describe, webUiClient, webUiStyle];
assert.deepEqual(pack.files.map(f => f.path).sort(), [...new Set(required)].sort());
console.log(`${pack.name}@${pack.version} checked ${pack.files.length} files`);
