import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.js';
import { defaults } from '../src/config.js';
import { Recall } from '../src/recall.js';
import { jobRelationCandidates } from '../src/relations.js';
const db = new DatabaseSync(':memory:');
const cfg = defaults(), store = new Store(db, () => cfg), recall = new Recall(db, store, () => cfg, () => '');
const insert = db.prepare('INSERT INTO memories VALUES (?,?,?)');
for (let i=0;i<10000;i++) {
  const id = 'M'+String(i).padStart(16,'0'), content = `第${i}天去公园散步看枫叶`;
  insert.run(id,JSON.stringify({ id, content, title: '秋游', subject:'shared', kind:'experience', tags:[], status:'active', createdAt:i, updatedAt:i }),content);
}
let last = performance.now(), max = 0;
const start = last;
function tick() { const now = performance.now(); max = Math.max(max, now-last); last = now; }
const timer = setInterval(tick, 1);
try {
  const result = await jobRelationCandidates({db,store,cfg,recall}, {events:[{text:'今天去公园散步看枫叶'}], touchedIds:['M0000000000000001']});
  tick();
  console.log({checked:result.checked, totalMs:Math.round(last-start), longestGapMs:Math.round(max)});
} finally { clearInterval(timer); db.close(); }
