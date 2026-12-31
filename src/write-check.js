import { createHash, randomUUID } from 'node:crypto';
import { runScan } from './scan.js';
import { conflict, features, similarity, THRESHOLD } from './similarity.js';
import { active, differentDays, memoryText } from './store.js';
import { allowed } from './permissions.js';
import { vectorFingerprint, vectorHash, vectorInput, vectorScores } from './vectors.js';
import { indexable } from './ranking.js';

const trackers = new WeakMap();
const batches = new WeakMap();
export const releaseWriteBatch = job => batches.delete(job);
const pending = new WeakMap();
const stale = () => Error('写入查重已失效，未保存；请重新核对，不要重复提交旧确认。');

// Connection-local counters, never part of the user's schema or backups. Logs and recall touches
// do not change canonical text or protections. Another connection invalidates the entire index.
function tracker(db) {
  if (trackers.has(db)) return trackers.get(db);
  db.exec(`CREATE TEMP TABLE write_epoch(added INTEGER, edited INTEGER);
    INSERT INTO write_epoch VALUES(0,0);
    CREATE TEMP TRIGGER write_added AFTER INSERT ON main.memories BEGIN
      UPDATE write_epoch SET added=added+1; END;
    CREATE TEMP TRIGGER write_edited AFTER UPDATE OF canonical, data ON main.memories
      WHEN OLD.canonical IS NOT NEW.canonical OR
        json_remove(OLD.data,'$.lastRecall','$.recallCount') IS NOT json_remove(NEW.data,'$.lastRecall','$.recallCount') BEGIN
      UPDATE write_epoch SET edited=edited+1; END;
    CREATE TEMP TRIGGER write_removed AFTER DELETE ON main.memories BEGIN
      UPDATE write_epoch SET edited=edited+1; END;`);
  const local = db.prepare('SELECT added,edited FROM temp.write_epoch');
  const external = db.prepare('PRAGMA main.data_version');
  const read = () => {
    const { added, edited } = local.get();
    return { added, version: `${edited}:${external.get().data_version}` };
  };
  trackers.set(db, read);
  return read;
}

// Only a live batch shares normalized strings, never complete rows or evidence. Length is a
// hard upper bound on similarity. A bounded prefix is kept even if the tail must be streamed.
// Edits/deletes invalidate the index; normal SQLite inserts append rowids.
function* possible(db, job, epoch, query, visit, verify) {
  if (query.size < 5) return;
  // Dice >= T requires overlap >= T * query.size / (2 - T), even for a perfect subset.
  const minHits = Math.ceil(query.size * THRESHOLD / (2 - THRESHOLD));
  const grams = [...query.grams];
  // Compact removes punctuation but preserves every normalized digit. Different digits
  // imply a numeric conflict; equal digits still require full sign/decimal checks.
  const digits = query.text.replace(/\D+/g, '');
  let index = job && batches.get(job);
  if (job && (!index || index.version !== epoch.version)) {
    index = { version: epoch.version, last: 0, added: -1, chars: 0, count: 0, lengths: new Map() };
  }
  if (index && !index.full && index.added !== epoch.added) {
    // Do not let an interrupted or overlapping scan publish a partial index.
    batches.delete(job);
    for (const row of pages(db, index.last)) {
      yield;
      const length = row.canonical.length;
      if (index.count >= 20_000 || index.chars + length > 4_000_000) {
        index.full = true;
        break;
      }
      index.last = row.rowid;
      index.count++;
      index.chars += length;
      let list = index.lengths.get(length);
      if (!list) index.lengths.set(length, list = []);
      list.push(row);
    }
    verify();
    index.added = epoch.added;
    batches.set(job, index);
  }
  const fits = length => Math.min(length, query.text.length) / Math.max(length, query.text.length) >= THRESHOLD;
  function* candidates() {
    if (index) {
      for (const [length, entries] of index.lengths) if (fits(length)) yield* entries;
      if (!index.full) return;
    }
    yield* pages(db, index?.last ?? 0);
  }
  for (const { rowid, canonical } of candidates()) {
    yield;
    if (!fits(canonical.length)) continue;
    let hits = 0, misses = 0;
    for (const gram of grams) {
      if (canonical.includes(gram)) {
        if (++hits >= minHits) {
          if (digits === canonical.replace(/\D+/g, '')) visit(rowid);
          break;
        }
      } else if (++misses > grams.length - minHits) break;
    }
  }
}

function* pages(db, after) {
  const page = db.prepare('SELECT rowid,canonical FROM memories WHERE rowid>? ORDER BY rowid LIMIT 256');
  for (;;) {
    const rows = page.all(after);
    yield* rows;
    if (rows.length < 256) return;
    after = rows.at(-1).rowid;
  }
}

export const shareable = m => !m.sensitive && !m.suppressed && !m.localOnly && !m.locked &&
  (active(m) || (m.status === 'candidate' && m.backfill === true));

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stable = ({ lastRecall, recallCount, strength, ...row }) => row;

// Watch only index changes: quota/log writes must not invalidate a confirmation.
const vectorRevisions = new WeakMap();
function semanticScope({ db, cfg, recall }, epoch) {
  if (!vectorRevisions.has(db)) {
    db.exec(`CREATE TEMP TABLE write_vector_epoch(n INTEGER);
      INSERT INTO write_vector_epoch VALUES(0);
      CREATE TEMP TRIGGER write_vector_add AFTER INSERT ON main.recall_vectors BEGIN
        UPDATE write_vector_epoch SET n=n+1; END;
      CREATE TEMP TRIGGER write_vector_edit AFTER UPDATE ON main.recall_vectors BEGIN
        UPDATE write_vector_epoch SET n=n+1; END;
      CREATE TEMP TRIGGER write_vector_remove AFTER DELETE ON main.recall_vectors BEGIN
        UPDATE write_vector_epoch SET n=n+1; END;`);
    vectorRevisions.set(db, db.prepare('SELECT n FROM temp.write_vector_epoch'));
  }
  return hash([epoch, vectorRevisions.get(db).get().n, recall.generation, recall.configRevision,
    cfg.embeddingEnabled, vectorFingerprint(cfg), cfg.rerankEnabled, cfg.rerankUrl, cfg.rerankModel,
    cfg.rerankCandidates, cfg.rerankLimit]);
}

function confirmation(w, args, evidence, rows, same, scope) {
  const { independent, ...input } = args;
  if (!rows.length && independent === undefined) return {};
  // Advisory matches are local text scores only. Never downgrade a pending confirmation.
  if (independent === undefined && !scope && !args.jobId && !args.requested && !args.id &&
    ['experience', 'self', 'emotion'].includes(args.kind ?? 'experience') && rows[0].score < 0.85) {
    return { similar: rows.map(row => row.id) };
  }
  const tokens = pending.get(w.store) ?? new Map();
  pending.set(w.store, tokens);
  const now = Date.now();
  for (const [key, entry] of tokens) if (now >= entry.until) tokens.delete(key);
  const request = hash([
    Object.entries(input).sort(([a], [b]) => a.localeCompare(b)), evidence,
    args.id && stable(w.store.raw(args.id)),
  ]);
  const digest = hash(rows.map(stable));
  const permissions = ['memoryRead', 'memoryWrite', ...(args.id ? ['memoryManage'] : [])];
  if (independent !== undefined) {
    const ticket = tokens.get(independent);
    if (!ticket || ticket.request !== request || ticket.jobId !== w.jobs?.job?.id ||
      permissions.some(key => ticket.revoked?.[key] !== w.revoked?.[key])) throw stale();
    // A completed ticket is a receipt, not a second authorization (even if the row is deleted).
    if (same && ticket.savedId === same.id) return {};
    if (ticket.savedId || !rows.length || ticket.digest !== digest || ticket.snapshot?.scope !== scope) throw stale();
    return { consume: saved => { ticket.savedId = saved.id; } };
  }
  const token = randomUUID();
  if (tokens.size >= 64) tokens.delete(tokens.keys().next().value);
  const snapshot = scope && { scope, hits: rows.map(({ id, reason }) => ({ id, reason })) };
  tokens.set(token, { request, digest, snapshot, revoked: w.revoked, jobId: w.jobs?.job?.id, until: now + 10 * 60_000 });
  return { result: {
    ok: true, saved: false, independent: token,
    candidates: rows.map(({ id, title, summary, subject, occurredAt, reason, backfill }) => ({
      id, title, summary: summary.slice(0, 120), subject, occurredAt: occurredAt || null, reason,
      uncertain: !!backfill,
    })),
    note: '未保存。核对后跳过或补充；确属独立事件才按原参数带 independent 重试一次。整理期间仍受任务限制。',
  } };
}

const vectorOnlyMin = 0.94, vectorPoolMin = 0.80, relevanceMin = 0.85;
const configured = c => allowed(c, 'semantic') && c.baseUrl?.trim() && c.model?.trim() &&
  (!allowed(c, 'rerank') || (c.rerankUrl?.trim() && c.rerankModel?.trim()));
// Only query an existing index. No automatic indexing, recall log or recall touches on writes.
async function semanticRows(w, args, query, eligible, verify, signal) {
  const { recall, db, store } = w, c = { ...w.cfg };
  if (!recall || !configured(c) || !allowed(c, 'memoryRead') || !allowed(c, 'memoryWrite') ||
    args.localOnly || args.sensitive || args.suppressed || args.locked || args.status === 'archived' ||
    (args.expiresAt && args.expiresAt <= Date.now())) return [];
  const provider = vectorFingerprint(c), generation = recall.generation;
  if (!db.prepare('SELECT 1 FROM recall_vectors WHERE provider=? LIMIT 1').get(provider)) return [];
  const text = vectorInput(memoryText(args));
  const signals = [signal, w.cancel?.signal, w.jobs?.job?.token?.signal].filter(Boolean);
  const combined = AbortSignal.any(signals);
  let embed, rank, vector;
  const current = () => {
    combined.throwIfAborted();
    recall.current(c, embed);
    if (rank) recall.currentRerank(c, rank);
    if (generation !== recall.generation || !allowed(w.cfg, 'memoryWrite')) throw stale();
  };
  try {
    embed = { requiresRead: true, key: recall.getKey?.() ?? '', writeCheck: current };
    if (allowed(c, 'rerank')) rank = { requiresRead: true, key: recall.getRerankKey?.() ?? '', writeCheck: current };
    [vector] = await recall.embed(c, [text], combined, embed);
    current();
  } catch { return []; }
  verify();
  const scores = new Map(), pool = [];
  vectorScores(db, provider, vector, scores);
  const lookup = db.prepare('SELECT data FROM memories WHERE id=?');
  for (const [id, { cos, hash }] of scores) {
    if (cos < (rank ? vectorPoolMin : vectorOnlyMin)) continue;
    const raw = lookup.get(id);
    if (!raw) continue;
    const m = store.view(JSON.parse(raw.data));
    if (!eligible(m) || !indexable(m) || vectorHash(vectorInput(m)) !== hash || conflict(query, features(m), 1)) continue;
    pool.push({ m, cos });
    pool.sort((a, b) => b.cos - a.cos || a.m.id.localeCompare(b.m.id));
    if (pool.length > c.rerankCandidates) pool.pop();
  }
  if (!pool.length) return [];
  if (rank) {
    try {
      const result = await recall.rerankRequest(c, text, pool.map(({ m }) => vectorInput(m)),
        Math.min(pool.length, c.rerankLimit), combined, rank);
      current();
      // Even one hit needs relevance validation. Raw logits are not comparable to this threshold.
      for (const [i, score] of result) {
        if (score < 0 || score > 1) return [];
        pool[i].score = score;
      }
    } catch { return []; }
    verify();
    pool.sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity));
  }
  return pool.filter(x => !rank || x.score >= relevanceMin).slice(0, 3).map(({ m }) => ({
    ...m, reason: rank ? '向量相近且重排序高分，请核对是否为同一事件' : '向量高度相近，请核对是否为同一事件',
  }));
}

// Called after permission and provenance checks. The caller rechecks both after every async boundary.
export async function checkWrite(w, args, stamp, check, previous, signal, preflight) {
  const { store, db } = w;
  const read = tracker(db);
  if (previous) {
    const { version } = read();
    await previous;
    check();
    if (read().version !== version) throw stale();
  }
  // A completed ticket can only return its existing receipt, never authorize another write.
  const ticket = pending.get(store)?.get(args.independent);
  if (args.independent !== undefined && (!ticket || Date.now() >= ticket.until)) throw stale();
  if (!ticket?.savedId) preflight?.();
  const epoch = read();
  const verify = () => {
    check();
    const current = read();
    if (epoch.version !== current.version || epoch.added !== current.added) throw stale();
  };
  const query = features(args);
  if (!query.text) throw Error('请填写记忆正文');
  const subject = args.subject ?? 'self', kind = args.kind ?? 'experience';
  const rows = [];
  const eligible = m => m.subject === subject && m.kind === kind && m.id !== args.id &&
    !m.eventRoot && shareable(m) && !differentDays(args, m);
  const get = db.prepare('SELECT data FROM memories WHERE rowid=?');
  function visit(id) {
    const raw = get.get(id);
    if (!raw) throw stale();
    const m = store.view(JSON.parse(raw.data));
    if (!eligible(m)) return;
    const other = features(m);
    const score = similarity(query, other);
    if (score < THRESHOLD || conflict(query, other, score)) return;
    rows.push({ ...m, score, reason: `同主体同类型，正文相似度 ${Math.round(score * 100)}%` });
    rows.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    if (rows.length > 3) rows.pop();
  }
  const same = store.exactForWrite({ subject, kind, occurredAt: args.occurredAt, content: args.content }, query.text);
  const steps = same ? [] : possible(db, args.jobId && w.jobs?.job, epoch, query, visit, verify);
  await runScan(steps, { verify }, check);
  let scope;
  if (!same && !rows.length && args.independent === undefined && configured(w.cfg) && w.recall) {
    verify();
    const initial = semanticScope(w, epoch);
    rows.push(...await semanticRows(w, args, query, eligible, verify, signal));
    verify();
    if (rows.length) scope = initial;
  }
  return () => {
    verify();
    // Never retry a remote request for a ticket. Rehydrate only live rows, then check the full digest.
    const snapshot = args.independent && pending.get(store)?.get(args.independent)?.snapshot;
    if (snapshot && !same) {
      if (rows.length || !configured(w.cfg) || !w.recall || snapshot.scope !== semanticScope(w, epoch)) throw stale();
      scope = snapshot.scope;
      for (const { id, reason } of snapshot.hits) {
        const m = store.run('read', { id });
        if (!eligible(m) || !indexable(m)) throw stale();
        rows.push({ ...m, reason });
      }
    }
    if (scope && scope !== semanticScope(w, epoch)) throw stale();
    if (rows.some(row => !shareable(store.run('read', { id: row.id })))) throw stale();
    const decision = confirmation(w, args, stamp, rows, same, scope);
    if (same) return { result: shareable(store.view(same))
      ? { ok: true, duplicate: true, id: same.id, ...(args.id && { attached: false }) } : { ok: true } };
    return { verify, ...decision };
  };
}
