import { el as dom, hint, bar, textError } from './dom.js';
import { logModes, rerankDiagnostics } from './log-view.js';
import { settings, grid, advanced, number, featureState } from './settings-form.js';
import { keyCard } from './key-card.js';

export const rebuildQuestion = (count) =>
  `将向当前向量接口发送全库 ${count} 条符合条件的记忆标题和摘要，包含已索引的记忆，可能产生费用。`;

export function rebuildOutcome(result) {
  const outcome = result.ok && result.pending === 0 ? '重建完成' : '未全部完成';
  return `${outcome} · 已索引 ${result.indexed} · 待处理 ${result.pending}${result.lastError ? ' · ' + result.lastError : ''}`;
}

export async function modelSettings(ctx, page) {
  const editor = await settings(ctx, page),
    { add } = editor;
  const connection = page.card('向量检索');
  const vectorSwitch = add(connection, 'embeddingEnabled', '启用向量检索', {
    description: '也用于 AI 写入查重。整理连线时可能发送原话摘录和缺少向量的记忆标题、摘要，即使自动索引已关闭。',
    enableScope: (c, d) =>
      c.baseUrl && c.model && !['provider', 'baseUrl', 'model'].some((k) => d.has(k))
        ? JSON.stringify([c.provider, c.baseUrl, c.model])
        : '',
    confirm:
      '检索词、AI 写入查重的待存标题和摘要（缺省时取正文开头）会发往该接口，可能产生费用。' +
      '自动索引或重建索引时，符合条件的记忆标题和摘要也会发往该接口。' +
      '整理连线时可能发送原话摘录及缺少向量的记忆标题、摘要。关闭自动索引仍可能临时计算向量。',
  });
  const fields = dom('div', 'sa-grid sa-model-embed-grid');
  connection.append(fields);
  add(fields, 'provider', '协议', {
    choices: [
      ['openai', 'OpenAI 兼容'],
      ['ollama', 'Ollama'],
    ],
  });
  add(fields, 'model', '向量模型', { placeholder: '模型 ID', maxLength: 200 });
  const endpoint = add(fields, 'baseUrl', '接口地址', {
    placeholder: 'https://… 或 http://localhost:…',
  });
  const head = connection,
    overview = hint(''),
    details = hint(''),
    result = dom('output', 'sa-probe-result');
  const probe = page.action(
    '测试连接',
    async () => {
      await editor.settled();
      const r = await ctx.call('probe', {});
      await page.refresh();
      if (!r.ok) throw Error('连接测试失败');
      return `连接正常 · ${r.dimensions} 维 · ${r.elapsedMs} ms`;
    },
    '将向已保存的接口发送测试文本，可能产生费用。',
    false,
    result
  );
  const reindex = page.action(
    '重建向量',
    async ({ confirmation }) => {
      await editor.settled();
      if (page.dead) return;
      const r = await ctx.call('reindex', { confirmation });
      await page.refresh();
      return rebuildOutcome(r);
    },
    async () => {
      await editor.settled();
      if (page.dead) return;
      const confirmation = await ctx.call('vectorStatus', { rebuild: true });
      if (!confirmation) throw Error('请先启用向量检索。');
      return { message: rebuildQuestion(confirmation.eligible), confirmation };
    }
  );
  keyCard(ctx, page, editor, connection, {
    label: '接口密钥',
    placeholder: '粘贴 API 密钥',
    configured: '当前接口已配置密钥，不会回显。',
    missing: '未配置密钥（仅免鉴权服务可留空）。',
    keySetField: 'keySet',
    resetOn: ['provider', 'baseUrl'],
    method: 'storeKey',
    failure: '保存密钥失败，请检查密钥格式或宿主权限',
    switched: '接口已切换，请重新保存密钥',
    success: '密钥已绑定当前接口',
    extraActions: [probe],
    async save(key, storeKey) {
      const cfg = await editor.settled();
      if (!cfg.baseUrl || !endpoint.value.trim()) throw Error('请先填写接口地址');
      const value = key.value.trim();
      if (!value) throw Error('请先输入密钥');
      key.disabled = true;
      try {
        return await storeKey(
          value,
          { url: cfg.baseUrl, provider: cfg.provider },
          () => editor.saved.baseUrl === cfg.baseUrl && editor.saved.provider === cfg.provider
        );
      } finally {
        key.disabled = false;
      }
    },
  });
  head.append(result);
  add(connection, 'autoIndex', '自动补齐向量索引', {
    description: '与向量检索同时开启时，自动发送符合条件的标题和摘要补齐索引。',
  });
  const indexMeta = dom('div', 'sa-meta-line');
  indexMeta.append(reindex, overview);
  head.append(indexMeta);
  featureState(editor, indexMeta, 'autoIndex', '自动索引', [
    ['embeddingEnabled', '向量检索'],
    ['autoIndex', '自动补齐向量索引'],
  ]);
  head.append(details);
  rerankSettings(ctx, page, editor);
  const budget = page.card(
    '请求预算',
    '向量检索与重排序共用每日请求上限和并发额度；每日额度按北京时间计算。'
  );
  const limits = dom('div', 'sa-grid sa-budget-grid');
  budget.append(limits);
  number(add, limits, 'dailyRequests', '每日请求上限', 1, 100000);
  number(add, limits, 'batchSize', '每批条数', 1, 128);
  number(add, limits, 'concurrency', '并发请求数', 1, 8);
  number(add, limits, 'timeoutMs', '请求超时（毫秒）', 100, 60000);
  page.setRefresh(async () => {
    const s = await ctx.call('vectorStatus', {});
    overview.textContent =
      '向量索引 ' +
      s.indexed +
      ' / ' +
      s.eligible +
      ' · 待处理 ' +
      s.pending +
      ' · ' +
      (s.dimensions || '—') +
      ' 维 · 今日请求 ' +
      s.today +
      ' / ' +
      s.dailyRequests;
    details.textContent = s.lastError || '';
    details.hidden = !s.lastError;
  });
  editor.after.push((cfg, k) => {
    if (['baseUrl', 'model', 'provider', 'embeddingEnabled'].includes(k)) {
      vectorSwitch.checked = cfg.embeddingEnabled;
      result.textContent =
        k !== 'embeddingEnabled' && cfg.model && cfg.baseUrl && !cfg.embeddingEnabled
          ? '请重新开启向量检索，并重建或自动补齐向量索引。'
          : '';
    }
  });
  editor.after.push(() => {
    void page.refresh().catch((e) => page.status(textError(e), true));
  });
}

function rerankSettings(ctx, page, editor) {
  const { add } = editor;
  const body = page.card('重排序');
  const destination = (cfg) =>
    cfg.rerankUrl && cfg.rerankModel ? JSON.stringify([cfg.rerankUrl, cfg.rerankModel]) : '';
  const rankSwitch = add(body, 'rerankEnabled', '启用重排序', {
    description: '配合向量检索用于 AI 写入查重。整理连线时可单独使用，可能发送原话摘录和两条记忆的标题、摘要。',
    confirm:
      '开启后，主动检索词、向量查重时的待存标题和摘要（缺省时取正文开头）及候选标题、摘要可能发往当前重排序接口。' +
      '整理连线时，即使向量检索关闭，也可能发送原话摘录和两条记忆的标题、摘要。外部服务可能记录输入或产生费用。',
    enableScope: (cfg, dirty) => (dirty.has('rerankUrl') || dirty.has('rerankModel') ? '' : destination(cfg)),
  });
  const fields = dom('div', 'sa-grid sa-model-rerank-grid');
  body.append(fields);
  add(fields, 'rerankModel', '重排序模型', { placeholder: '模型 ID', maxLength: 200 });
  const url = add(fields, 'rerankUrl', '重排序接口完整地址', {
    placeholder: '填写完整接口地址（含路径）',
  });
  const feedback = dom('output', 'sa-probe-result');
  const probe = page.action(
    '测试排序',
    async ({ scope }) => {
      const cfg = await editor.settled();
      if (page.dead) return;
      if (scope !== destination(cfg)) throw Error('重排序接口或模型已变更，请重新确认');
      let r;
      try {
        r = await ctx.call('probeRerank', {});
      } catch {
        throw Error('重排序连接测试失败，请检查地址、模型和密钥');
      }
      void page.refresh().catch(() => {});
      if (!r?.ok)
        throw Error(
          `重排序连接测试失败${Number.isFinite(r?.elapsedMs) ? ' · ' + r.elapsedMs + ' ms' : ''}，请检查连接配置和请求额度`
        );
      return `重排序连接正常 · ${r.elapsedMs} ms`;
    },
    () => {
      const scope = destination(editor.saved);
      if (!scope) throw Error('请先保存重排序接口地址和模型名');
      return { scope, message: '将向已保存的重排序接口发送合成测试文本，不使用检索词或记忆；可能产生费用。' };
    },
    false,
    feedback
  );
  const input = keyCard(ctx, page, editor, body, {
    label: '重排序接口密钥',
    placeholder: '粘贴重排序 API 密钥',
    configured: '当前重排序接口已配置密钥，不会回显。',
    missing: '未配置密钥（非本机接口须配置；免鉴权本机接口可留空）。',
    keySetField: 'rerankKeySet',
    resetOn: ['rerankUrl'],
    method: 'storeRerankKey',
    failure: '保存重排序密钥失败，请检查密钥格式或宿主权限',
    switched: '重排序密钥已保存至原地址，请为当前地址单独配置',
    success: '重排序密钥已绑定当前接口',
    spellcheck: false,
    extraActions: [probe],
    async save(input, storeKey) {
      const value = input.value.trim();
      if (!value) throw Error('请先输入重排序密钥');
      const requested = url.value.trim();
      input.disabled = true;
      try {
        const cfg = await editor.settled();
        if (page.dead) return;
        if (!cfg.rerankUrl || requested !== cfg.rerankUrl) throw Error('请先保存重排序接口地址');
        return await storeKey(value, { url: cfg.rerankUrl }, () => editor.saved.rerankUrl === cfg.rerankUrl);
      } finally {
        input.disabled = false;
      }
    },
  });
  input.oninput = () => (feedback.textContent = '');
  editor.after.push((cfg, name) => {
    if (['rerankUrl', 'rerankModel', 'rerankEnabled'].includes(name)) {
      rankSwitch.checked = cfg.rerankEnabled;
      feedback.textContent =
        name !== 'rerankEnabled' && destination(cfg) && !cfg.rerankEnabled
          ? '请确认配置后重新开启重排序。'
          : '';
    }
  });
  body.append(feedback);
  const tuning = grid(
    advanced(
      body,
      '高级设置 · 重排序范围与超时',
      '与向量服务共用每日请求和并发额度；可在下方「请求预算」调整。'
    )
  );
  number(add, tuning, 'rerankCandidates', '最多送入重排序（条）', 2, 100);
  number(add, tuning, 'rerankLimit', '最多提到前面（条）', 1, 50);
  number(add, tuning, 'rerankTimeoutMs', '重排序超时（毫秒）', 100, 60000);

  const compare = advanced(
    body,
    '检索对照测试',
    '运行一次主动检索，查看返回结果和重排序前后的位次变化。不需要关闭再开启重排序来做对照。'
  );
  const query = dom('input', 'sy-input sa-grow');
  query.type = 'search';
  query.autocomplete = 'off';
  query.maxLength = 16000;
  query.placeholder = '输入不含秘密的检索词';
  query.setAttribute('aria-label', '重排序对照检索词');
  const result = dom('div', 'sa-rerank-results');
  const signature = (cfg) =>
    JSON.stringify([cfg.rerankEnabled, destination(cfg), cfg.embeddingEnabled, cfg.provider, cfg.baseUrl]);
  const run = page.action(
    '运行对照检索',
    async ({ term, scope }) => {
      const cfg = await editor.settled();
      if (page.dead) return;
      if (signature(cfg) !== scope || query.value.trim() !== term)
        throw Error('检索词或模型设置已更改，请重新确认');
      result.replaceChildren();
      let r;
      try {
        r = await ctx.call('search', { query: term });
      } catch {
        throw Error('对照检索失败，请重试');
      }
      if (page.dead) return;
      if (logModes[r.mode])
        result.append(hint(`初始排序：${logModes[r.mode]}${r.notice ? ' · ' + r.notice : ''}`));
      if (r.rerank) result.append(rerankDiagnostics(r.rerank));
      else
        result.append(
          hint(cfg.rerankEnabled ? '本次检索未返回重排序诊断。' : '重排序未开启，本次仅使用初始排序。')
        );
      const rows = r.rows ?? [];
      result.append(dom('h4', '', '返回结果（按本次检索排序）'));
      if (!rows.length) result.append(hint('没有匹配的记忆。'));
      else {
        const list = dom('ol', 'sa-rerank-order');
        for (const { title, id } of rows) {
          const item = dom('li', '', title || '未命名记忆');
          item.append(hint(id));
          list.append(item);
        }
        result.append(list);
      }
      void page.refresh().catch(() => {});
      return `对照检索完成 · 返回 ${rows.length} 条`;
    },
    () => {
      const term = query.value.trim();
      if (!term) {
        query.focus();
        throw Error('请先输入检索词');
      }
      const cfg = editor.saved;
      const destinations = [
        cfg.rerankEnabled ? '候选记忆标题和摘要可能连同检索词发往重排序接口。' : '',
        cfg.embeddingEnabled
          ? '检索词可能发往向量检索接口，若启用了自动索引，符合条件的记忆标题和摘要也可能发往该接口。'
          : '',
      ].filter(Boolean);
      return {
        term,
        scope: signature(cfg),
        message: destinations.length
          ? destinations.join('') + '可能产生费用，确认继续？'
          : '当前未开启向量检索或重排序，本次仅在本地检索。',
      };
    },
    true
  );
  query.onkeydown = (e) => {
    if (!e.isComposing && e.key === 'Enter') {
      e.preventDefault();
      run.click();
    }
  };
  compare.append(bar(query, run), result);
}
