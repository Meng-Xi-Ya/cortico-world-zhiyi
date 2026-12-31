import { createHmac, randomBytes } from 'node:crypto';
import { allowed } from './permissions.js';
import { RerankFault, rerankEndpoint, sameRerankConfig, requestScores, reorder } from './rerank.js';
import { subjects } from './store.js';
import { recallLogSchema } from './logs.js';
import { clip } from './query.js';
import { indexable, pack, rank, rerankPool, samePool } from './ranking.js';
import {
  embeddingUrl, fault, initVectors, pruneVectors, requestEmbeddings, vectorFingerprint, vectorHash, vectorInput,
  vectorScores,
} from './vectors.js';
import { DAY, beijingDateString } from './time.js';

export {
  eligibleForProactive, hasProactiveCandidate, hasProactiveModes, pickProactive, suppressProactiveForText,
} from './ranking.js';

const abort = (signal) => signal?.throwIfAborted();
const linkSettings = new Set([
  'memoryRead', 'memoryManage', 'jobLinkRemote', 'embeddingEnabled', 'provider', 'baseUrl', 'model',
  'rerankEnabled', 'rerankUrl', 'rerankModel', 'dailyRequests', 'concurrency', 'timeoutMs', 'rerankTimeoutMs',
]);
const rebuildChanged = () => fault('向量设置或待索引数量已变化，或重建内容已变化；请重新核对后再重建。');
const explain = (e) => (e?.safe === true ? e.message : '语义服务异常，请检查配置、网络和返回格式');
const rankReason = (e) => (e instanceof RerankFault ? e.reason : 'request');
const diagnostic = (status, reason, candidates = 0, elapsedMs = 0, changes = []) => ({
  status,
  reason,
  elapsedMs,
  candidates,
  changes,
});

export class Recall {
  #rebuildKey = randomBytes(32);
  #toolSearches = new Set();

  constructor(db, store, getConfig, getKey) {
    this.db = db;
    this.store = store;
    this.getConfig = getConfig;
    this.getKey = getKey;
    this.running = 0;
    this.indexing = false;
    this.lastError = '';
    this.generation = 0;
    this.configRevision = 0;
    this.linkRevision = 0;
    this.inFlight = new Set();
    db.exec(`${recallLogSchema}
      CREATE TABLE IF NOT EXISTS recall_quota(day TEXT PRIMARY KEY, used INTEGER NOT NULL);`);
    initVectors(db);
  }
  pruneLogs() {
    this.db.prepare('DELETE FROM recall_logs WHERE time<?').run(Date.now() - this.getConfig().logDays * DAY);
  }
  prune(cfg = this.getConfig()) {
    const provider = vectorFingerprint(cfg),
      eligible = new Map(
        this.store
          .all()
          .filter(indexable)
          .map((m) => [m.id, m])
      );
    return pruneVectors(this.db, provider, eligible);
  }
  status() {
    const cfg = this.getConfig();
    return this.#formatStatus(this.prune(cfg), cfg);
  }
  #formatStatus(s, cfg) {
    return {
      ...s,
      enabled: allowed(cfg, 'semantic'),
      model: cfg.model,
      pending: s.pending.length,
      today: this.db.prepare('SELECT used FROM recall_quota WHERE day=?').get(beijingDateString(Date.now()))?.used ?? 0,
      dailyRequests: cfg.dailyRequests,
      lastError: this.lastError,
    };
  }
  rebuildRows() {
    return this.store.all()
      .filter(indexable)
      .map((m) => ({ id: m.id, text: vectorInput(m) }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  rebuildScope(target, key, afterTransfer, rows) {
    const digest = createHmac('sha256', this.#rebuildKey);
    digest.update(JSON.stringify([target, key, afterTransfer, this.generation, rows.length]));
    for (const { id, text } of rows) digest.update(JSON.stringify([id, text]));
    return digest.digest('hex');
  }
  rebuildPreview(c, key, afterTransfer, rows, pending) {
    const target = vectorFingerprint(c);
    return { target, eligible: rows.length, pending, scope: this.rebuildScope(target, key, afterTransfer, rows) };
  }
  rebuildStatus(afterTransfer) {
    const c = this.getConfig();
    if (!allowed(c, 'semantic') || (afterTransfer && c.autoIndex)) return null;
    const pending = this.prune(c).pending.length;
    if (afterTransfer && !pending) return null;
    return this.rebuildPreview(c, this.getKey?.() ?? '', afterTransfer, this.rebuildRows(), pending);
  }
  current(c, options = {}) {
    const { probe = false, automatic = false, inject = false, requiresRead = false, afterTransfer = false, key } = options;
    const latest = this.getConfig();
    if (requiresRead && !allowed(latest, 'memoryRead')) throw fault('未授权或已关闭：memoryRead');
    if (
      ((!probe || allowed(c, 'semantic')) && !allowed(latest, 'semantic')) ||
      (automatic && !allowed(latest, 'index')) ||
      (afterTransfer && latest.autoIndex) ||
      (inject && !allowed(latest, 'injection')) ||
      vectorFingerprint(latest) !== vectorFingerprint(c) ||
      (key !== undefined && key !== (this.getKey?.() ?? ''))
    )
      throw fault('语义配置已变化，请重试');
    return latest;
  }
  configChanged(patch) {
    this.configRevision++;
    // Key rotation, restore and reset have no settings patch. Invalidate those unconditionally.
    if (!patch || Object.keys(patch).some(key => linkSettings.has(key))) this.linkRevision++;
    if (!allowed(this.getConfig(), 'memoryRead')) {
      for (const controller of this.#toolSearches) controller.abort(new RerankFault('permission'));
    }
    for (const { config, options, controller, rerank } of this.inFlight) {
      try {
        options.writeCheck?.();
        if (rerank) this.currentRerank(config, options);
        else this.current(config, options);
      } catch (e) {
        controller.abort(e);
      }
    }
  }
  takeRequest(cfg) {
    return this.db
      .prepare(
        `INSERT INTO recall_quota(day,used) VALUES(?,1)
      ON CONFLICT(day) DO UPDATE SET used=used+1 WHERE used<? RETURNING used`
      )
      .get(beijingDateString(Date.now()), cfg.dailyRequests);
  }
  currentRerank(c, { probe = false, requiresRead = false, key } = {}) {
    const latest = this.getConfig();
    if (
      ((!probe || allowed(c, 'rerank')) && !allowed(latest, 'rerank')) ||
      (requiresRead && !allowed(latest, 'memoryRead'))
    )
      throw new RerankFault('permission');
    if (!sameRerankConfig(c, latest) || key !== (this.getRerankKey?.() ?? ''))
      throw new RerankFault('configuration');
    return latest;
  }
  async rerankRequest(c, query, documents, top, signal, options) {
    abort(signal);
    const cfg = this.currentRerank(c, options),
      url = rerankEndpoint(cfg, options.key);
    if (this.running >= cfg.concurrency) throw new RerankFault('concurrency');
    if (!this.takeRequest(cfg)) throw new RerankFault('quota');
    const timeout = AbortSignal.timeout(cfg.rerankTimeoutMs),
      controller = new AbortController();
    const combined = AbortSignal.any(
      signal ? [timeout, signal, controller.signal] : [timeout, controller.signal]
    );
    const request = { config: c, options, controller, rerank: true };
    this.inFlight.add(request);
    this.running++;
    try {
      const scores = await requestScores(url, options.key, cfg.rerankModel, query, documents, top, combined);
      abort(combined);
      this.currentRerank(c, options);
      return scores;
    } catch (e) {
      abort(signal);
      if (controller.signal.aborted) throw controller.signal.reason;
      if (timeout.aborted) throw new RerankFault('timeout');
      throw e;
    } finally {
      this.inFlight.delete(request);
      this.running--;
    }
  }
  async embed(c, items, signal, options = {}) {
    abort(signal);
    const settings = { key: this.getKey?.() ?? '', ...options };
    const cfg = this.current(c, settings),
      key = settings.key;
    if (this.running >= cfg.concurrency) throw fault('语义服务繁忙');
    let url;
    try {
      url = embeddingUrl(cfg);
    } catch {
      throw fault('请检查语义接口地址和模型名');
    }
    if (
      !key &&
      c.provider === 'openai' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
    )
      throw fault('该接口需要密钥');
    if (!this.takeRequest(cfg)) throw fault('已达当日语义请求上限');
    const timeout = AbortSignal.timeout(cfg.timeoutMs),
      controller = new AbortController();
    const combined = AbortSignal.any(
      signal ? [timeout, signal, controller.signal] : [timeout, controller.signal]
    );
    const request = { config: c, options: settings, controller };
    this.inFlight.add(request);
    this.running++;
    try {
      const vectors = await requestEmbeddings(url, cfg, key, items, combined, () => this.current(c, settings));
      abort(combined);
      this.current(c, settings);
      this.lastError = '';
      return vectors;
    } catch (e) {
      abort(signal);
      this.lastError = controller.signal.aborted
        ? explain(controller.signal.reason)
        : timeout.aborted
          ? '语义接口超时'
          : explain(e);
      throw fault(this.lastError);
    } finally {
      this.inFlight.delete(request);
      this.running--;
    }
  }
  async #index(
    manual, signal, { requiresRead = false, inject = false, afterTransfer = false, expected } = {}, initial
  ) {
    const c = { ...this.getConfig() };
    if (!allowed(c, manual ? 'semantic' : 'index')) {
      if (expected || afterTransfer) throw rebuildChanged();
      return { ok: false, processed: 0, ...this.status() };
    }
    if (this.indexing) throw fault('索引任务正在运行');
    const stats = initial ?? this.prune(c);
    const { pending, dimensions } = stats;
    if (!manual && !pending.length) return { ...this.#formatStatus(stats, c), ok: true, processed: 0 };
    const gen = this.generation;
    const options = {
      automatic: !manual, indexing: true, requiresRead, inject, afterTransfer, key: this.getKey?.() ?? '',
    };
    const queue = manual ? this.rebuildRows() : pending.slice(0, c.batchSize);
    let scope;
    if (manual) {
      if (!expected) throw fault('请先核对并确认重建范围。');
      const preview = this.rebuildPreview(c, options.key, afterTransfer, queue, pending.length);
      if (
        (afterTransfer && (c.autoIndex || !pending.length)) ||
        Object.keys(preview).some((key) => preview[key] !== expected[key])
      ) throw rebuildChanged();
      scope = preview.scope;
    }
    const total = queue.length;
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const task = { config: c, options, controller };
    this.inFlight.add(task);
    let size = manual ? 0 : dimensions,
      processed = 0,
      error = '';
    this.indexing = true;
    try {
      const worker = async () => {
        while (queue.length && !error) {
          try {
            abort(combined);
            const live = this.current(c, options);
            if (gen !== this.generation) return;
            const work = queue.splice(0, live.batchSize);
            const batch = work.flatMap((m) => {
              try {
                const item = this.store.run('read', { id: m.id });
                if (indexable(item)) {
                  const text = vectorInput(item);
                  if (!manual || text === m.text) return [{ id: item.id, text }];
                }
              } catch {
                // This row may have been removed after the plan was prepared.
              }
              return [];
            });
            if (manual && work.length !== batch.length) throw rebuildChanged();
            if (!batch.length) continue;
            const vs = await this.embed(
              c,
              batch.map((e) => e.text),
              combined,
              options
            );
            abort(combined);
            this.current(c, options);
            if (gen !== this.generation) return;
            if (size && size !== vs[0].length) throw fault('向量维度不一致，请重建索引');
            if (!size && dimensions && dimensions !== vs[0].length)
              this.db.exec('DELETE FROM recall_vectors');
            size = vs[0].length;
            const save = this.db.prepare('INSERT OR REPLACE INTO recall_vectors VALUES(?,?,?,?)');
            for (const [i, b] of batch.entries()) {
              let fresh;
              try {
                fresh = this.store.run('read', { id: b.id });
              } catch {
                continue;
              }
              if (indexable(fresh) && vectorInput(fresh) === b.text) {
                save.run(b.id, vectorFingerprint(c), vectorHash(b.text), Buffer.from(vs[i].buffer));
                processed++;
              }
            }
          } catch (e) {
            error = explain(e);
          }
        }
      };
      await Promise.all(Array.from({ length: c.concurrency }, worker));
      abort(signal);
      if (controller.signal.aborted) error ||= explain(controller.signal.reason);
      if (manual && !error) {
        try {
          this.current(c, options);
          const currentScope = this.rebuildScope(vectorFingerprint(c), options.key, afterTransfer, this.rebuildRows());
          if (processed !== total || scope !== currentScope) throw rebuildChanged();
        } catch (e) {
          error = explain(e);
        }
      }
      const status = this.status();
      if (manual && status.pending) error ||= rebuildChanged().message;
      if (error || manual) this.lastError = error;
      return { ...status, ok: !error && gen === this.generation, processed, lastError: this.lastError };
    } finally {
      this.inFlight.delete(task);
      this.indexing = false;
    }
  }
  async search(args = {}) {
    if (args.channel !== 'tool') return this.searchCurrent(args, args.signal);
    const controller = new AbortController();
    if (!allowed(this.getConfig(), 'memoryRead')) controller.abort(new RerankFault('permission'));
    this.#toolSearches.add(controller);
    const combined = args.signal ? AbortSignal.any([args.signal, controller.signal]) : controller.signal;
    try {
      return await this.searchCurrent(args, combined);
    } finally {
      this.#toolSearches.delete(controller);
    }
  }
  async searchCurrent(args, remoteSignal) {
    const started = Date.now(),
      c = { ...this.getConfig() },
      auto = args.auto === true,
      signal = args.signal;
    abort(signal);
    const rerankEnabled = allowed(c, 'rerank');
    const noInjection = () => ({
      rows: [],
      text: '',
      mode: 'local',
      degraded: false,
      ...(rerankEnabled ? { rerank: diagnostic('skipped', 'automatic') } : {}),
    });
    if (auto && !allowed(c, 'injection')) return noInjection();
    if (typeof args.query !== 'string' || args.query.length > 16000)
      throw Error('检索内容须为 16000 字符以内的文本');
    if (args.subject !== undefined && !subjects.includes(args.subject)) throw Error('检索主体无效');
    const limit = Math.min(auto ? c.recallLimit : 50, args.limit ?? c.recallLimit);
    if (!Number.isInteger(limit) || limit < 1) throw Error('召回条数无效');
    const vector = new Map();
    let mode = 'local',
      notice = '',
      semanticRun;
    const requiresRead = args.channel === 'tool';
    const rerankSkip = !rerankEnabled
      ? null
      : auto || args.rerankAutomatic === true
        ? 'automatic'
        : args.local
          ? 'local'
          : !args.query.trim()
            ? 'empty-query'
            : requiresRead && !allowed(c, 'memoryRead')
              ? 'permission'
              : null;
    let rankOptions, rankConfigError;
    if (rerankEnabled && !rerankSkip) {
      try {
        rankOptions = { requiresRead, key: this.getRerankKey?.() ?? '' };
      } catch {
        rankConfigError = true;
      }
    }
    if (allowed(c, 'semantic') && !args.local && args.query.trim() && !remoteSignal?.aborted) {
      try {
        const options = { inject: auto, requiresRead, key: this.getKey?.() ?? '' };
        abort(remoteSignal);
        let s = this.prune(this.current(c, options));
        if (s.pending.length && allowed(c, 'index') && !this.indexing) {
          await this.#index(false, remoteSignal, options, s);
          abort(remoteSignal);
          // Indexing can wait on the service while data or settings change.
          s = this.prune(this.current(c, options));
        }
        if (s.indexed) {
          const gen = this.generation;
          const [q] = await this.embed(c, [clip(args.query, 2000)], remoteSignal, options);
          abort(remoteSignal);
          this.current(c, options);
          if (gen !== this.generation) throw fault('向量索引已清除，请重试');
          if (q.length !== s.dimensions) throw fault('查询维度不一致，请重建索引');
          vectorScores(this.db, vectorFingerprint(c), q, vector);
          mode = 'hybrid';
          semanticRun = { options, gen };
        } else if (s.eligible) throw fault(this.lastError || '向量索引尚未建立');
      } catch (e) {
        abort(signal);
        mode = 'fallback';
        notice = explain(e);
        this.lastError = notice;
        vector.clear();
      }
    }
    abort(signal);
    let cfg = this.getConfig();
    if (auto && !allowed(cfg, 'injection')) return noInjection();
    const rankedAt = Date.now();
    let { hits, rejected, uncertain } = rank(this.db, this.store, args, vector, rankedAt, cfg),
      rerank;
    if (rerankEnabled) {
      if (rerankSkip) rerank = diagnostic('skipped', rerankSkip);
      else if (rankConfigError) rerank = diagnostic('fallback', 'configuration');
      else {
        const pool = rerankPool(hits, c.rerankCandidates),
          count = pool.length;
        if (count < 2) rerank = diagnostic('skipped', 'insufficient-candidates', count);
        else {
          const begin = Date.now(),
            top = Math.min(c.rerankLimit, count);
          let scores, reason;
          try {
            scores = await this.rerankRequest(
              c,
              clip(args.query.trim(), 2000),
              pool.map((e) => e.text),
              top,
              remoteSignal,
              rankOptions
            );
          } catch (e) {
            abort(signal);
            reason = rankReason(e);
          }
          cfg = this.getConfig();
          if (semanticRun) {
            try {
              abort(remoteSignal);
              this.current(c, semanticRun.options);
              if (this.generation !== semanticRun.gen) throw fault('向量索引已清除，请重试');
            } catch (e) {
              vector.clear();
              mode = 'fallback';
              notice = explain(e);
            }
          }
          // Recall may now have different rows, rankings, or privacy flags.
          // Always pack fresh local hits, even when the remote request failed.
          ({ hits, rejected, uncertain } = rank(this.db, this.store, args, vector, rankedAt, cfg));
          if (!reason) {
            try {
              abort(remoteSignal);
              this.currentRerank(c, rankOptions);
            } catch (e) {
              reason = rankReason(e);
            }
          }
          const fresh = reason ? [] : rerankPool(hits, c.rerankCandidates);
          if (!reason && !samePool(pool, fresh)) reason = 'data-changed';
          if (reason) rerank = diagnostic('fallback', reason, count, Date.now() - begin);
          else {
            const reordered = reorder(hits, fresh, scores, top);
            hits = reordered.hits;
            rerank = diagnostic('applied', 'ok', count, Date.now() - begin, reordered.changes);
          }
        }
      }
    }
    const { rows, text, diagnostics } = pack(hits, auto ? Math.min(limit, cfg.recallLimit) : limit, cfg);
    abort(signal);
    if (auto && rows.length) this.store.touch(rows.map((m) => m.id));
    const time = Date.now();
    const channel = ['panel', 'tool'].includes(args.channel) ? args.channel : 'local';
    const log = {
      time,
      channel,
      auto,
      source: channel === 'panel' ? 'owner' : channel === 'tool' ? 'model' : auto ? 'system' : 'unknown',
      candidates: hits.length,
      returned: rows.length,
      chars: text.length,
      elapsedMs: time - started,
      mode,
      notice,
      hits: diagnostics,
      excluded: rejected,
      ...(rerank ? { rerank } : {}),
    };
    this.pruneLogs();
    this.db.prepare('INSERT INTO recall_logs VALUES(?,?)').run(time, JSON.stringify(log));
    return {
      rows,
      uncertain,
      text,
      mode,
      notice,
      degraded: mode === 'fallback',
      total: hits.length,
      truncated: hits.length > rows.length,
      ...(rerank ? { rerank } : {}),
    };
  }
  async run(action, a = {}) {
    abort(a.signal);
    switch (action) {
      case 'recallLogs':
        this.pruneLogs();
        return this.db
          .prepare('SELECT data FROM recall_logs ORDER BY rowid DESC LIMIT ?')
          .all(Number.isInteger(a.limit) ? Math.min(500, Math.max(1, a.limit)) : 100)
          .map((e) => JSON.parse(e.data));
      case 'clearLogs':
        this.db.exec('DELETE FROM recall_logs');
        return { ok: true };
      case 'prune':
        this.pruneLogs();
        return this.status();
      case 'clearVectors':
        this.generation++;
        for (const { options, controller } of this.inFlight)
          if (options.indexing) controller.abort(fault('向量索引已清除，请重试'));
        this.db.exec('DELETE FROM recall_vectors');
        return { ok: true };
      case 'vectorStatus':
        return a.afterTransfer === true || a.rebuild === true ? this.rebuildStatus(a.afterTransfer === true) : this.status();
      case 'probe': {
        const started = Date.now();
        try {
          const [v] = await this.embed({ ...this.getConfig() }, ['织忆连接测试'], a.signal, { probe: true });
          return { ok: true, dimensions: v.length, elapsedMs: Date.now() - started };
        } catch (e) {
          abort(a.signal);
          this.lastError = explain(e);
          throw Error(this.lastError);
        }
      }
      case 'probeRerank': {
        const started = Date.now();
        let ok = false;
        try {
          await this.rerankRequest(
            { ...this.getConfig() },
            '织忆精排连接测试',
            ['测试记录甲', '测试记录乙'],
            1,
            a.signal,
            { probe: true, key: this.getRerankKey?.() ?? '' }
          );
          ok = true;
        } catch {
          abort(a.signal);
        }
        return { ok, elapsedMs: Date.now() - started };
      }
      case 'reindex':
        return this.#index(true, a.signal, {
          afterTransfer: !!a.afterTransfer,
          expected: a.afterTransfer ?? a.confirmation,
        });
      case 'autoIndex':
        return this.#index(false, a.signal);
      default:
        throw Error('未知召回操作');
    }
  }
}
