import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { defaults } from '../src/config.js';
import { Store } from '../src/store.js';
import { Recall } from '../src/recall.js';

const db = new DatabaseSync(':memory:');
const config = defaults();
const store = new Store(db, () => config);
const recall = new Recall(db, store, () => config, () => '');
const topics = ['湖边摄影', '手冲咖啡', '周末骑行', '夜间观星'];
let count = 0;
console.log(process.version, 'local search, ms, 4 warmups + 40 samples');
try {
  for (const size of [100, 1000, 5000, 10000]) {
    while (count < size) {
      const content = `第 ${count} 次活动，${topics[count % topics.length]}，记录地点 ${count % 37}`;
      store.run('create', { content }, true);
      count++;
    }
    assert.equal(store.all().length, size);
    const samples = [];
    for (let i = 0; i < 44; i++) {
      const query = topics[i % topics.length];
      const start = performance.now();
      const result = await recall.search({ query });
      const elapsed = performance.now() - start;
      assert.ok(result.rows.length);
      if (i >= 4) samples.push(elapsed);
    }
    samples.sort((a, b) => a - b);
    console.log(size, 'median', ((samples[19] + samples[20]) / 2).toFixed(2), 'p95', samples[37].toFixed(2));
  }
} finally {
  db.close();
}
