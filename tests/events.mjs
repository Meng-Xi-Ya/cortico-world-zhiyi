import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { defaults } from '../src/config.js';
import { eventAction } from '../src/events.js';
import { Store } from '../src/store.js';

function fixture() {
  const db = new DatabaseSync(':memory:');
  const store = new Store(db, defaults);
  const call = (action, a) => store.run(action, a, true);
  const event = (action, a, panel) => eventAction({ store }, action, a, panel);
  return { db, store, call, event };
}

const { db, store, call, event } = fixture();
try {
  const main = call('create', {
    content: '模型在模拟旧剧场看到蓝色绸幕', subject: 'self', source: '模拟观察', confidence: 0.55,
  });
  const child = call('create', {
    content: '主人说当时模拟旧剧场的绸幕是红色', subject: 'owner', kind: 'profile',
    source: '模拟回忆', confidence: 0.9, evidence: '绸幕是红色',
  });
  const extra = call('create', { content: '模拟旧剧场的门把手有波纹', subject: 'shared' });
  const standalone = call('create', { content: '与剧场无关的合成新记录' });
  const original = [store.raw(main.id), store.raw(child.id)];
  assert.throws(() => event('mergeEvent', { id: main.id, to: main.id }), /自身/);
  const first = event('mergeEvent', { id: main.id, to: child.id, relation: 'conflict' });
  assert.match(first.version, /^[a-f0-9]{32}$/);
  assert.throws(() => event('mergeEvent', { id: main.id, to: child.id }), /已在/);
  assert.throws(() => event('mergeEvent', { id: child.id, to: extra.id }), /作为主条/);
  assert.throws(() => event('mergeEvent', { id: standalone.id, to: main.id }), /作为子条/);
  event('mergeEvent', { id: main.id, to: extra.id });
  const details = event('eventDetails', { id: child.id });
  assert.equal(details.id, main.id);
  assert.deepEqual(details.items.map((m) => m.id), [main.id, child.id, extra.id]);
  assert.deepEqual(details.items.map((m) => m.eventRelation), [undefined, 'conflict', 'supplement']);
  assert.deepEqual(store.raw(main.id), original[0]);
  const { eventRoot, eventRelation, eventVersion, ...preserved } = store.raw(child.id);
  assert.equal(eventRoot, main.id);
  assert.equal(eventRelation, 'conflict');
  assert.equal(eventVersion, first.version);
  assert.deepEqual(preserved, original[1]);
  call('update', { id: child.id, content: '后来纠正：绸幕是紫色', eventRoot: standalone.id });
  assert.equal(store.raw(child.id).eventRoot, main.id);
  event('unmergeEvent', { id: main.id, to: child.id, version: first.version });
  assert.equal(store.raw(child.id).content, '后来纠正：绸幕是紫色');
  assert.equal(store.raw(child.id).eventRoot, undefined);
  assert(call('history', child).some((m) => m.content === child.content));
  const again = event('mergeEvent', { id: main.id, to: child.id, relation: 'conflict' });
  assert.notEqual(again.version, first.version);
  assert.throws(() => event('unmergeEvent', { id: main.id, to: child.id, version: first.version }), /已变更/);
  assert.equal(call('create', { ...original[0], content: main.content }).duplicate, true);
  assert.throws(() => store.run('create', { content: '无效附记', eventRoot: child.id }), /作为主条/);
  assert(!store.all().some((m) => m.content === '无效附记'));

  const pending = store.run('create', {
    content: '印象：模拟旧剧场入场是滞留在午后', subject: 'shared', backfill: true,
    eventRoot: main.id, status: 'active', confidence: 1, source: '合成伪来源', evidence: '不可信的引用',
    tags: ['当时的猜测'], mood: '不确定',
  });
  assert.equal(pending.eventRoot, main.id);
  assert.equal(pending.status, 'candidate');
  assert.equal(pending.backfill, true);
  assert.equal(pending.source, '未核实补记');
  assert.equal(pending.occurredAt, 0);
  assert.equal(pending.evidence, '');
  assert.equal(pending.confidence, 0.5);
  assert.equal(pending.confirmCount, 0);
  assert.throws(() => event('confirmBackfill', pending), /仅限管理面板/);
  assert.throws(() => call('confirm', { id: pending.id, evidence: '未核实引用' }), /未核实补记/);
  assert.throws(() => call('supersede', { id: pending.id, content: '违规升级' }), /未核实补记/);
  store.touch([pending.id]);
  assert.equal(store.raw(pending.id).status, 'candidate');
  const changed = call('update', {
    id: pending.id, content: '印象改为天亮时入场', status: 'active', pinned: true, backfill: false,
    evidence: '伪造确认', provider: '无效游标', source: '正式来源',
  });
  assert.equal(changed.status, 'candidate');
  assert.equal(changed.backfill, true);
  assert.equal(changed.pinned, false);
  assert.equal(changed.evidence, '');
  assert.equal(changed.provider, '');
  assert.equal(changed.source, pending.source);
  assert.throws(() => event('confirmBackfill', { id: pending.id, expectedUpdatedAt: pending.updatedAt }, true), /已改动/);
  assert.equal(call('archive', pending).status, 'archived');
  assert.equal(call('restore', pending).status, 'candidate');
  const proof = { id: pending.id, content: '模拟旧剧场实际在日落后入场', evidence: '日落后入场', provider: 'console' };
  assert.throws(() => store.run('verifyBackfill', { ...proof, eventKey: 'desktop-pet:7' }), /原话来源无效/);
  const verify = store.run('verifyBackfill', { ...proof, eventKey: 'console:7' });
  assert.equal(verify.status, 'active');
  assert.equal(verify.backfill, undefined);
  assert.equal(verify.occurredAt, 0);
  assert.equal(verify.confirmCount, 1);
  assert.equal(verify.source, '可信原话核实的补记 · console:7');
  assert.deepEqual(verify.tags, []);
  assert.equal(verify.mood, '');
  assert(call('history', pending).some((m) => m.backfill && m.content === pending.content));
  assert.throws(() => call('restoreVersion', { id: pending.id, index: 0 }), /不能把未核实版本/);
  const confirmation = store.run('create', { content: '面板审核的另一条合成补记', backfill: true });
  const verifiedByOwner = event('confirmBackfill', { id: confirmation.id, expectedUpdatedAt: confirmation.updatedAt }, true);
  assert.equal(verifiedByOwner.backfill, undefined);
  assert.equal(verifiedByOwner.status, 'active');
  assert.equal(verifiedByOwner.confirmCount, 0);
  assert.equal(verifiedByOwner.evidence, '');
  const repeated = { content: '模拟历史活动重复举办' };
  const monday = Date.parse('2024-01-01T12:00:00+08:00');
  const tuesday = Date.parse('2024-01-02T12:00:00+08:00');
  const firstDay = store.run('create', { ...repeated, historicalEntry: true, occurredAt: monday });
  const otherDay = store.run('create', { ...repeated, backfill: true, occurredAt: tuesday });
  assert.notEqual(firstDay.id, otherDay.id);
  assert.equal(call('create', { ...repeated, occurredAt: tuesday }).duplicate, true);
  const sameDay = store.run('create', { ...repeated, backfill: true, occurredAt: tuesday + 3_600_000 });
  assert.equal(sameDay.id, otherDay.id);
  const pendingAgreement = store.run('create', { content: '不确定是否约定了模拟道具', kind: 'commitment', backfill: true });
  assert.throws(() => call('complete', pendingAgreement), /未核实补记/);

  const a = { from: main.id, to: extra.id, type: 'next' };
  const b = { from: extra.id, to: child.id, type: 'next' };
  const c = { from: child.id, to: main.id, type: 'next' };
  const edge = call('link', a);
  assert.deepEqual(call('link', a), edge);
  assert.throws(() => call('link', { ...a, requireNew: true }), /关联已存在/);
  call('link', b);
  assert.throws(() => call('link', c), /循环/);
  call('unlink', edge);
  const newEdge = call('link', a);
  assert.notEqual(newEdge.version, edge.version);
  assert.throws(() => call('unlink', edge), /已变更/);
  assert.equal(store.edges().length, 2);
  const related = call('link', { from: main.id, to: child.id, type: 'related' });
  assert.throws(() => call('link', {
    from: child.id, to: main.id, type: 'related', requireNew: true,
  }), /关联已存在/);
  assert.throws(() => call('link', {
    from: main.id, to: child.id, type: 'supports', requireNew: true,
  }), /关联已存在/);
  call('unlink', related);
  assert.deepEqual(store.ignoreRelation(child.id, extra.id), store.ignoreRelation(extra.id, child.id));
  assert.equal(store.ignoredRelations().length, 1);

  const backup = call('export');
  const copy = fixture();
  try {
    const cyclic = { ...backup, edges: [...backup.edges, c] };
    const preview = copy.call('replace', { data: cyclic, preview: true });
    assert.equal(preview.skippedEdges, 1);
    assert.equal(copy.store.all().length, 0);
    assert.deepEqual(copy.call('replace', { data: cyclic }), { ...preview, preview: false });
    assert.equal(copy.store.raw(pendingAgreement.id).backfill, true);
    assert.equal(copy.store.raw(verify.id).backfill, undefined);
    assert.equal(copy.store.raw(child.id).eventRoot, main.id);
    assert.notEqual(copy.store.raw(child.id).eventVersion, again.version);
    assert.notEqual(copy.store.edges().find((e) => e.from === a.from).version, newEdge.version);
    assert.equal(copy.store.ignoredRelations().length, 1);

    for (const row of [
      { ...store.raw(pendingAgreement.id), status: 'active' },
      { ...store.raw(pendingAgreement.id), confirmCount: 1 },
      { ...store.raw(pendingAgreement.id), backfill: undefined },
      { ...store.raw(pendingAgreement.id), eventRoot: child.id, eventRelation: 'supplement' },
    ]) {
      const rows = backup.rows.map((m) => m.id === row.id ? row : m);
      assert.throws(() => copy.call('replace', { data: { ...backup, rows } }), /未核实补记|同事件归属/);
      assert.equal(copy.store.raw(pendingAgreement.id).backfill, true);
    }
    const old = { ...backup, rows: [backup.rows.find((m) => m.id === main.id)], edges: [], versions: [] };
    delete old.ignoredRelations;
    copy.call('replace', { data: old });
    assert.equal(copy.store.ignoredRelations().length, 0);
    copy.call('update', { id: main.id, content: '本地主条发生内容冲突' });
    const appended = copy.call('import', { data: backup });
    assert.equal(appended.skippedEventLinks, 3);
    assert.equal(copy.store.raw(child.id).eventRoot, undefined);
    assert.equal(copy.store.raw(main.id).content, '本地主条发生内容冲突');
  } finally {
    copy.db.close();
  }

  call('purge', main);
  assert.equal(store.raw(child.id).eventRoot, undefined);
  assert.equal(store.raw(extra.id).eventRoot, undefined);
  assert.equal(store.raw(pending.id).eventRoot, undefined);
  assert.equal(store.edges().length, 1);
  store.db.exec('DELETE FROM memories');
  assert.deepEqual(store.ignoredRelations(), []);
  assert.deepEqual(store.edges(), []);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
} finally {
  db.close();
}
console.log('PASS reversible event grouping, trusted backfill promotion, versioned links, and shiyi-2 safety');
