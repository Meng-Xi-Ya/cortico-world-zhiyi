import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Use the bundle's actual inputs, including shared modules outside ui/. CI needs no esbuild.
export function uiFingerprint(inputs) {
  const paths = ['build.mjs', ...inputs, 'dist/webui.js', 'dist/webui.css'].sort();
  const hash = createHash('sha256');
  for (const path of paths) {
    const text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
    hash.update(JSON.stringify([path, text]));
  }
  return hash.digest('hex');
}
