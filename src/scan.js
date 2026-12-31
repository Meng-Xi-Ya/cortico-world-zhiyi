import { createHmac, randomBytes } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';

// Keep only opaque versions between requests, scoped to each store and entry point.
const secret = randomBytes(32);
const previous = new WeakMap();

function version(rows, edges, scope) {
  const digest = createHmac('sha256', secret).update(scope);
  // Order and derived status matter. Continuous decay, recall counters and logs do not.
  for (const { strength, halfLife, permanent, lastRecall, recallCount, ...row } of rows)
    digest.update(JSON.stringify(row));
  if (edges !== undefined) digest.update(JSON.stringify(edges));
  return digest.digest('hex');
}

export function scanGuard(store, rows, edges, scope, { offset = 0, snapshot } = {}, query) {
  const binding = query === undefined ? scope : JSON.stringify([scope, query]);
  const token = version(rows, edges, binding);
  const pages = previous.get(store) ?? new Map();
  previous.set(store, pages);
  // Legacy clients continue with just a numeric offset. New clients echo their own snapshot.
  const expected = snapshot ?? (offset ? pages.get(scope) : undefined);
  if ((offset || expected !== undefined) && expected !== token)
    throw Error('查重数据已变更或分页已过期，请从第一页重新扫描。');
  return {
    verify() {
      if (!store.db.isOpen) throw Error('织忆已停止');
      // Queries that do not use edges must omit them on both reads.
      if (token !== version(store.all(), edges === undefined ? undefined : store.edges(), binding))
        throw Error('检查期间数据已变更，请从第一页重新扫描。');
    },
    finish(report) {
      pages.set(scope, token);
      return { ...report, snapshot: token };
    },
  };
}

export async function runScan(steps, guard, check = () => {}) {
  // Let pending changes and revocations run even for empty and very small scans.
  await yieldTurn();
  check();
  let deadline = performance.now() + 8;
  for (const _ of steps) {
    if (performance.now() < deadline) continue;
    await yieldTurn();
    check();
    deadline = performance.now() + 8;
  }
  check();
  guard.verify();
}
