import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaults, legacyDefaults, normalizeConfig, validate } from '../src/config.js';
import { Jobs } from '../src/jobs.js';
import { operationLogs } from '../src/logs.js';
import { Recall } from '../src/recall.js';
import { Store } from '../src/store.js';
import { tools } from '../src/tools.js';

const START = Date.parse('2026-10-15T14:00:00+08:00');
const DAY = 86_400_000;

function fixture(t, overrides = {}) {
  const db = new DatabaseSync(':memory:');
  const cfg = {
    ...defaults(),
    memoryRead: true,
    memoryWrite: true,
    memoryManage: true,
    scheduleEnabled: true,
    jobLinks: 3,
    ...overrides,
  };
  const events = [];
  const pushed = [];
  const store = new Store(db, () => cfg);
  db.exec('CREATE TABLE writes(ts INTEGER,evidence TEXT,exempt INTEGER);');
  const host = {
    store: {
      latestCursor: () => events.length,
      get: (cursor) => events[cursor - 1],
      range: ({ fromCursor, toCursor, source, origin }) =>
        events.filter((e) => fromCursor <= e.cursor && e.cursor <= toCursor && e.source === source && e.origin === origin),
    },
    pushDeferred: (event, opts) => pushed.push({ source: 'zhiyi', ...event, opts }),
  };
  const j = new Jobs({ db, store, host, getConfig: () => cfg, now: () => START, random: () => 0.5 });
  j.start();
  const recall = new Recall(db, store, () => cfg, () => '');
  const w = { running: true, db, cfg, store, jobs: j, recall, host, revoked: {} };
  const handlers = new Map(tools(w).map(({ name, handler }) => [name, handler]));
  const call = async (name, args) => {
    const res = await handlers.get(`public_memory_${name}`)(args);
    if (res && typeof res === 'object' && res.failed) throw Error(res.text);
    return JSON.parse(res);
  };
  const add = (text, fields = {}) => {
    const event = {
      source: 'console',
      type: 'console.message',
      origin: 'internal',
      cursor: events.length + 1,
      ts: new Date(START).toISOString(),
      text,
      ...fields,
    };
    events.push(event);
    return event.cursor;
  };
  const set = (patch) => {
    Object.assign(cfg, patch);
    for (const key of ['memoryRead', 'memoryWrite', 'memoryManage']) {
      if (patch[key] === false) {
        w.revoked = { ...w.revoked, [key]: Symbol(key) };
      }
    }
    j.changed(patch);
  };
  t.after(() => {
    j.stop();
    db.close();
  });
  return { db, cfg, store, j, w, host, call, add, set, pushed, run: () => j.run('runNow'), status: () => j.run('jobStatus') };
}

for (const reverse of [false, true]) test(`review reasons belong to the exact pair, reverse=${reverse}`, async t => {
  const f = fixture(t);
  const maple = f.store.run('create', {
    title: '香山红叶', kind: 'commitment', subject: 'shared', content: '我们约好秋天去香山公园看红叶，带上相机拍摄枫叶。',
  }, true);
  const repair = f.store.run('create', {
    title: '咖啡机检查', content: '咖啡机水垢需要清理，漏水的密封圈也需要更换。',
  }, true);
  const rows = [
    { title: '香山公园赏枫', content: '今天我们一起去香山公园看红叶，带上相机拍摄枫叶。', subject: 'shared' },
    { title: '咖啡机维修', content: '更换漏水的密封圈，清理咖啡机水垢。', subject: 'self' },
  ];
  for (const row of rows) row.cursor = f.add(row.content);
  const { jobId } = await f.run();
  await f.call('reflect', { action: 'pending', jobId });
  for (const row of reverse ? [...rows].reverse() : rows) {
    const result = await f.call('write', { ...row, action: 'create', jobId, evidence: row.content, kind: 'experience' });
    row.id = result.id;
  }
  const { pairs } = await f.call('reflect', { action: 'relation_candidates', jobId });
  assert.equal(pairs.length, 2);
  for (const [old, current, expected] of [[maple, rows[0], /香山/], [repair, rows[1], /咖啡|漏水|密封/]]) {
    const pair = pairs.find(p => p.from === old.id && p.to === current.id);
    assert.ok(pair);
    assert.match(pair.reasons.join(' '), expected);
  }
  assert.equal(f.store.edges().length, 0);
});

test('review excludes expired entries and uses the current fuzzy state for both endpoints', async t => {
  const f = fixture(t, { decayEnabled: true });
  t.mock.timers.enable({ apis: ['Date'], now: START - 60 * DAY });
  const old = f.store.run('create', { title: '山顶展览', content: '山顶展览入场要带学生证。' }, true);
  t.mock.timers.setTime(START);
  f.store.run('create', { title: '山顶展览门票', content: '已购山顶展览门票。', expiresAt: START - 1 }, true);
  const evidence = '山顶展览门票入场要带学生证，已经取到门票。';
  const cursor = f.add(evidence);
  const { jobId } = await f.run();
  await f.call('reflect', { action: 'pending', jobId });
  const current = await f.call('write', { action: 'create', jobId, cursor, evidence, content: evidence });
  const review = await f.call('reflect', { action: 'relation_candidates', jobId });
  assert.equal(f.store.run('read', old).status, 'fuzzy');
  assert.deepEqual(review.items.map(m => m.id), [old.id]);
  assert.ok((await f.call('manage', { action: 'link', jobId, from: old.id, to: current.id,
    type: 'related', cursor, evidence, reason: '同一展览' })).ok);
});

test('job link limits are validated and invalid limits disable scheduling', () => {
  assert.equal(legacyDefaults().scheduleEnabled, false);
  assert.equal(legacyDefaults().jobLinks, 3);
  assert.equal(defaults().scheduleEnabled, false);
  assert.equal(validate(defaults(), { jobLinks: 1, scheduleEnabled: true }).jobLinks, 1);
  assert.throws(() => validate(defaults(), { jobLinks: 0 }));
  assert.throws(() => validate(defaults(), { jobLinks: 21 }));
  const broken = normalizeConfig({ scheduleEnabled: true, jobLinks: 99 });
  assert.equal(broken.cfg.scheduleEnabled, false);
  assert.ok(broken.skipped.includes('jobLinks'));
  assert.ok(broken.skipped.includes('scheduleEnabled'));
});

test('manual organization with scheduling off links a maple outing without completing the commitment', async (t) => {
  const f = fixture(t, { scheduleEnabled: false });
  const commitment = f.store.run('create', {
    kind: 'commitment',
    subject: 'shared',
    title: '秋天看枫叶',
    content: '我们约好秋天一起去香山公园看枫叶。',
    tags: ['枫叶', '香山公园'],
    occurredAt: START - 20 * DAY,
  }, true);
  f.store.run('create', {
    kind: 'experience',
    subject: 'self',
    title: '修好咖啡机',
    content: '昨天我把漏水的咖啡机密封圈换好了。',
    occurredAt: START - 5 * DAY,
  }, true);
  const evidence = '今天我们按约定去了香山公园看枫叶，红叶开得正好。';
  const cursor = f.add(evidence);

  const { jobId } = await f.run();
  const pending = await f.call('reflect', { action: 'pending', jobId });
  assert.equal(pending.canLink, true);
  assert.equal(pending.jobLinks, 3);

  // Must review old memories before finishing.
  await assert.rejects(f.call('reflect', { action: 'finish', jobId }), /relation_candidates/);
  // Linking before reviewing is also rejected.
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: commitment.id, to: commitment.id, type: 'next',
      cursor, evidence: '按约定去了香山公园', reason: '赴约',
    }),
    /relation_candidates/
  );

  const outing = await f.call('write', {
    action: 'create', jobId, cursor, evidence,
    subject: 'shared', kind: 'experience', title: '香山赏枫赴约',
    content: '我今天和主人按约定去了香山公园看枫叶。',
    tags: ['枫叶', '香山公园'], occurredAt: START,
  });

  const review = await f.call('reflect', { action: 'relation_candidates', jobId });
  assert.ok(review.checked >= 1 && review.checked <= 8);
  assert.ok(review.items.some((m) => m.id === commitment.id));
  assert.ok(review.anchors.some((m) => m.id === outing.id));
  assert.equal(review.remainingLinks, 3);

  // Disallowed manage actions and disallowed edge types stay blocked.
  await assert.rejects(f.call('manage', { action: 'archive', id: commitment.id }), /仅允许/);
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: commitment.id, to: outing.id, type: 'conflict',
      cursor, evidence: '按约定去了香山公园', reason: '冲突',
    }),
    /related、cause、next、supports/
  );
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: commitment.id, to: outing.id, type: 'next',
      cursor, evidence: '按约定去了香山公园', reason: '',
    }),
    /原因/
  );
  // Self-link rejected.
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: commitment.id, to: commitment.id, type: 'next',
      cursor, evidence: '按约定去了香山公园', reason: '自连',
    }),
    /不同/
  );

  const linked = await f.call('manage', {
    action: 'link', jobId, from: commitment.id, to: outing.id, type: 'next',
    cursor, evidence: '按约定去了香山公园', reason: '赴约兑现此前的秋天看枫叶约定',
  });
  assert.equal(linked.ok, true);
  assert.equal(linked.from, commitment.id);
  assert.equal(linked.to, outing.id);
  assert.equal(linked.type, 'next');
  assert.equal(f.status().pending.links, 1);

  // Same-job retry is idempotent and does not consume an extra slot.
  const retry = await f.call('manage', {
    action: 'link', jobId, from: commitment.id, to: outing.id, type: 'next',
    cursor, evidence: '按约定去了香山公园', reason: '赴约兑现此前的秋天看枫叶约定',
  });
  assert.equal(retry.alreadyLinked, true);
  assert.equal(f.status().pending.links, 1);

  // Opposite direction link is rejected.
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: outing.id, to: commitment.id, type: 'related',
      cursor, evidence: '按约定去了香山公园', reason: '反向',
    }),
    /已存在/
  );

  // Linking must NOT complete the commitment.
  assert.equal(f.store.run('read', { id: commitment.id }).done, false);

  // Finish succeeds without requiring skip reasons for other candidates.
  const done = await f.call('reflect', { action: 'finish', jobId });
  assert.equal(done.status, 'completed');
  const jobLog = f.j.run('jobLogs').find((r) => r.id === jobId && r.status === 'completed');
  assert.equal(jobLog.checked, review.checked);
  assert.equal(jobLog.links, 1);

  // Operation logs must not leak edge reason or memory text.
  const opLogs = operationLogs(f.db, { limit: 50 }).items;
  assert.doesNotMatch(JSON.stringify(opLogs), /赴约兑现|香山公园|秋天看枫叶/);

  // Export and import preserve edge metadata.
  const exported = f.store.run('export', {}, true);
  const exportedEdge = exported.edges.find((e) => e.from === commitment.id && e.to === outing.id);
  assert.equal(exportedEdge.reason, '赴约兑现此前的秋天看枫叶约定');
  assert.equal(exportedEdge.jobId, jobId);

  const importDb = new DatabaseSync(':memory:');
  t.after(() => importDb.close());
  const importStore = new Store(importDb, () => f.cfg);
  importStore.run('import', { data: exported }, true);
  const importedEdge = importStore.edges().find((e) => e.from === commitment.id && e.to === outing.id);
  assert.equal(importedEdge.reason, exportedEdge.reason);
  assert.equal(importedEdge.jobId, jobId);

  // Owner unlink records relation_ignored so next organize run will not auto-relink.
  const edge = f.store.edges().find((e) => e.from === commitment.id && e.to === outing.id);
  const unlinked = f.store.run('unlink', edge, true);
  assert.equal(unlinked.ignored, true);
  assert.equal(f.store.ignoredRelations().length, 1);

  const cursor2 = f.add('我们又提起了香山公园看枫叶的约定。');
  const job2 = (await f.run()).jobId;
  await f.call('reflect', { action: 'pending', jobId: job2 });
  const review2 = await f.call('reflect', { action: 'relation_candidates', jobId: job2 });
  assert.equal(
    review2.pairs.some((p) =>
      (p.from === commitment.id && p.to === outing.id) || (p.from === outing.id && p.to === commitment.id)
    ),
    false
  );
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId: job2, from: commitment.id, to: outing.id, type: 'next',
      cursor: cursor2, evidence: '香山公园看枫叶', reason: '尝试重连',
    }),
    /可见|被忽略/
  );
  await f.call('reflect', { action: 'finish', jobId: job2 });
});

test('write-quota-full and read-only-plus-link jobs still review and link up to jobLinks cap', async (t) => {
  const f = fixture(t, { jobCreates: 1, jobLinks: 2, memoryWrite: false });
  const olds = [];
  for (let i = 1; i <= 4; i++) {
    olds.push(f.store.run('create', {
      kind: 'experience',
      subject: 'shared',
      title: `海边散步记录${i}`,
      content: `第${i}次和主人去白沙海滩看日落，捡到蓝色贝壳。`,
      tags: ['白沙海滩', '贝壳'],
      occurredAt: START - i * DAY,
    }, true));
  }
  const evidence = '今天又说起白沙海滩看日落和蓝色贝壳的回忆。';
  const cursor = f.add(evidence);

  const { jobId } = await f.run();
  await f.call('reflect', { action: 'pending', jobId });
  const review = await f.call('reflect', { action: 'relation_candidates', jobId });
  assert.equal(review.checked, 4);
  assert.equal(review.canLink, true);
  assert.equal(review.remainingLinks, 2);

  await f.call('manage', {
    action: 'link', jobId, from: olds[1].id, to: olds[0].id, type: 'next',
    cursor, evidence: '白沙海滩看日落', reason: '同一海滩两次日落先后记录',
  });
  await f.call('manage', {
    action: 'link', jobId, from: olds[2].id, to: olds[3].id, type: 'related',
    cursor, evidence: '蓝色贝壳', reason: '两次海滩捡贝壳相关',
  });
  // Third distinct link exceeds jobLinks=2.
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: olds[0].id, to: olds[3].id, type: 'related',
      cursor, evidence: '蓝色贝壳', reason: '超过上限',
    }),
    /连线上限/
  );
  assert.equal((await f.call('reflect', { action: 'finish', jobId })).status, 'completed');
});

test('zero-match review finishes cleanly, concurrent edits and revocation block linking', async (t) => {
  const f = fixture(t);
  const cursor = f.add('今天天气不错，随意打了个招呼。');
  const firstJob = (await f.run()).jobId;
  assert.equal(f.status().pending.reviewed, false);
  assert.equal(f.status().pending.checked, 0);
  assert.equal(f.status().pending.reflection, false);
  assert.equal(f.j.details({ events: [], kind: 'organize', reflection: true }).reflection, false);
  assert.equal(f.j.details({ events: [], reflection: true }).kind, 'reflection');
  await f.call('reflect', { action: 'pending', jobId: firstJob });
  const emptyReview = await f.call('reflect', { action: 'relation_candidates', jobId: firstJob });
  assert.equal(emptyReview.checked, 0);
  assert.equal(f.status().pending.reviewed, true);
  assert.equal(f.status().pending.checked, 0);
  assert.equal((await f.call('reflect', { action: 'finish', jobId: firstJob })).status, 'completed');
  const history = operationLogs(f.db, { category: 'job' }).items.filter(r => r.id === firstJob);
  assert.deepEqual(history.map(r => [r.detail.reviewDone, r.detail.reviewed]), [[true, 0], [false, 0]]);

  // Concurrent edit invalidates link submission.
  const a = f.store.run('create', {
    kind: 'experience', title: '天文台观星', content: '我们在紫金山天文台看流星雨。',
    tags: ['天文台', '流星雨'], occurredAt: START - 3 * DAY,
  }, true);
  const b = f.store.run('create', {
    kind: 'experience', title: '天文台整理照片', content: '整理了紫金山天文台流星雨的照片。',
    tags: ['天文台', '流星雨'], occurredAt: START - DAY,
  }, true);
  const c2 = f.add('刚才翻看了紫金山天文台流星雨的照片。');
  const secondJob = (await f.run()).jobId;
  await f.call('reflect', { action: 'pending', jobId: secondJob });
  const rev2 = await f.call('reflect', { action: 'relation_candidates', jobId: secondJob });
  assert.ok(rev2.items.some((m) => m.id === a.id) && rev2.items.some((m) => m.id === b.id));
  f.store.run('update', { id: a.id, title: '天文台观星（已修订）' }, true);
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId: secondJob, from: a.id, to: b.id, type: 'next',
      cursor: c2, evidence: '紫金山天文台流星雨', reason: '并发编辑测试',
    }),
    /已变更/
  );

  // Manual jobs retain link permission until management is revoked.
  const beforeCursor = f.status().cursor;
  f.set({ scheduleEnabled: false });
  assert.ok(f.status().pending);
  f.set({ memoryManage: false });
  assert.equal(f.status().pending, null);
  assert.equal(f.status().cursor, beforeCursor);
});

test('manual unlink of a non-job edge does not add relation_ignored, and cognition tools stay least-privilege', async (t) => {
  const f = fixture(t, { jobMode: 'cognition', scheduleEnabled: false, memoryManage: false, memoryWrite: false });
  const x = f.store.run('create', { title: '甲', content: '手动记录甲。' }, true);
  const y = f.store.run('create', { title: '乙', content: '手动记录乙。' }, true);
  const edge = f.store.run('link', { from: x.id, to: y.id, type: 'related' }, true);
  f.store.run('unlink', edge, true);
  assert.equal(f.store.ignoredRelations().length, 0);

  f.add('第一条测试消息');
  f.host.cognition = {
    request: async ({ tools: granted }) => {
      assert.deepEqual(granted, ['public_memory_search', 'public_memory_reflect']);
      const id = f.status().pending.id;
      f.j.run('pending', { jobId: id });
      f.j.run('finish', { jobId: id });
      return { text: 'ok' };
    },
  };
  assert.equal((await f.run()).status, 'completed');

  f.set({ memoryManage: true });
  f.add('第二条测试消息');
  f.host.cognition = {
    request: async ({ tools: granted }) => {
      assert.deepEqual(granted, ['public_memory_search', 'public_memory_reflect', 'public_memory_manage']);
      const id = f.status().pending.id;
      await f.call('reflect', { action: 'pending', jobId: id });
      await f.call('reflect', { action: 'relation_candidates', jobId: id });
      await f.call('reflect', { action: 'finish', jobId: id });
      return { text: 'ok' };
    },
  };
  assert.equal((await f.run()).status, 'completed');
});

test('job review rejects non-visible, locked, archived and protected candidates', async (t) => {
  const f = fixture(t);
  const valid = f.store.run('create', {
    title: '画廊看展', content: '和主人去河畔画廊看水彩展。', tags: ['河畔画廊', '水彩展'],
  }, true);
  const locked = f.store.run('create', {
    title: '画廊锁定', content: '河畔画廊水彩展锁定记录。', tags: ['河畔画廊', '水彩展'], locked: true,
  }, true);
  const secret = f.store.run('create', {
    title: '画廊隐私', content: '河畔画廊水彩展敏感记录。', tags: ['河畔画廊', '水彩展'], sensitive: true,
  }, true);
  const archived = f.store.run('create', {
    title: '画廊归档', content: '河畔画廊水彩展已归档。', tags: ['河畔画廊', '水彩展'],
  }, true);
  f.store.run('archive', { id: archived.id }, true);

  const cursor = f.add('今天又聊到河畔画廊的水彩展。');
  const { jobId } = await f.run();
  await f.call('reflect', { action: 'pending', jobId });
  const review = await f.call('reflect', { action: 'relation_candidates', jobId });
  assert.ok(review.items.some((m) => m.id === valid.id));
  assert.equal(review.items.some((m) => m.id === locked.id), false);
  assert.equal(review.items.some((m) => m.id === secret.id), false);
  assert.equal(review.items.some((m) => m.id === archived.id), false);
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: valid.id, to: locked.id, type: 'related',
      cursor, evidence: '河畔画廊的水彩展', reason: '锁定检查',
    }),
    /可见/
  );
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: valid.id, to: secret.id, type: 'related',
      cursor, evidence: '河畔画廊的水彩展', reason: '敏感检查',
    }),
    /可见/
  );
  await assert.rejects(
    f.call('manage', {
      action: 'link', jobId, from: valid.id, to: archived.id, type: 'related',
      cursor, evidence: '河畔画廊的水彩展', reason: '归档检查',
    }),
    /可见/
  );
  await f.call('reflect', { action: 'finish', jobId });
});
