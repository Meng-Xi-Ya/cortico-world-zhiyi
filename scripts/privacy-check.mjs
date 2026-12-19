import { readdirSync, readFileSync } from 'node:fs';

const patterns = [
  ['个人目录', /(?:[a-z]:[\\/]+Users[\\/]+|\/(?:Users|home)\/)\w+/i],
  ['凭据', /\b(?:sk-|gh[pousr]_|github_pat_|npm_)[\w-]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['明文授权', /(?:bearer\s+|(?:api[_-]?key|password|token)["']?\s*[:=]\s*["'])[\w.-]{16,}/i]
];

function flag(path, reason) {
  console.error(`${path} — ${reason}`);
  process.exitCode = 1;
}

function scan(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (['.git', 'node_modules'].includes(entry.name)) continue;
    if (entry.isDirectory()) {
      scan(path);
      continue;
    }
    if (!entry.isFile() || /^(?:\.env(?:\..*)?|\.npmrc)$|\.(?:sqlite3?|db)(?:-wal|-shm)?$|\.(?:bak|log|pem|key|tgz|zip|jsonl)$/i.test(entry.name)) {
      flag(path, '检查敏感文件或链接');
      continue;
    }
    if (/\.(png|jpg|webp)$/i.test(path)) continue;
    const text = readFileSync(path, 'utf8');
    for (const [label, pattern] of patterns) if (pattern.test(text)) flag(path, label);
  }
}

scan('.');
