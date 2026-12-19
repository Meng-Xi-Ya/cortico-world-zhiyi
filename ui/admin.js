import { el as dom, hint, bar, button, formatBeijingTime as time } from './dom.js';
import { kinds as memoryKinds } from './labels.js';

const textError = (e) => (e instanceof Error ? e.message : '操作失败，请重试');
const stats = (box, items) => {
  const grid = dom('dl', 'sa-stats');
  for (const [name, value] of items) {
    const item = dom('div', 'sa-stat');
    item.append(dom('dt', '', name), dom('dd', '', value ?? '—'));
    grid.append(item);
  }
  box.replaceChildren(grid);
};
const logModes = { hybrid: '混合检索', local: '本地检索', fallback: '已回退本地' };
const rerankModes = { applied: '重排序已应用', fallback: '重排序已回退', skipped: '未执行重排序' };
const rerankReasons = {
  local: '本次仅使用本地检索',
  automatic: '自动召回不执行重排序',
  'empty-query': '检索词为空',
  'insufficient-candidates': '符合发送条件的候选不足 2 条',
  permission: '重排序未开启或授权已变更',
  configuration: '请检查重排序地址、模型和密钥',
  concurrency: '请求并发已满',
  quota: '已用完今日模型请求额度',
  timeout: '重排序请求超时',
  request: '重排序接口请求失败',
  response: '重排序接口响应无效',
  'data-changed': '检索期间数据已变更',
};
const jobModes = {
  auto: '自动',
  cognition: '独立认知',
  main: '主会话',
  manual: '手动',
  reflection: '记忆反思',
  reminisce: '自主回忆',
};
const jobStates = {
  completed: '已完成',
  pending: '待处理',
  failed: '失败',
  reminded: '已提醒',
  deferred: '已延后',
  skipped: '已跳过',
  cancelled: '已取消',
};

// A single queue across tabs prevents slow responses from overwriting newer edits.
let writes = Promise.resolve();
function view(ctx, title, subtitle) {
  const host = dom('div', 'sa-page'),
    header = dom('header', 'sa-head'),
    heading = dom('div'),
    actions = bar();
  heading.append(dom('h2', '', title), hint(subtitle));
  header.append(heading, actions);
  const feedback = dom('div', 'sa-status'),
    message = dom('span');
  feedback.setAttribute('role', 'status');
  feedback.hidden = true;
  feedback.append(message);
  host.append(header, feedback);
  ctx.root.append(host);
  let serial = 0,
    dead = false,
    leave = () => {},
    refresh = async () => {},
    confirmationSerial = 0,
    activeConfirmation;
  function status(text, bad = false) {
    if (dead) return;
    feedback.hidden = !text;
    feedback.dataset.error = String(bad);
    message.textContent = text;
  }
  function card(name, desc) {
    const section = dom('section', 'sy-card'),
      title = dom('div', 'sa-title'),
      body = dom('div', 'sa-body');
    title.append(dom('span', 'sa-number', String(++serial).padStart(2, '0')), dom('h3', '', name));
    section.append(title, body);
    if (desc) body.append(hint(desc));
    host.append(section);
    return body;
  }
  function action(label, fn, question = '', primary = false, output = null) {
    function report(msg, bad = false) {
      if (!output) return status(msg, bad);
      output.textContent = msg;
      output.classList.toggle('sa-error', bad);
    }
    const run = async (details) => {
      if (dead || btn.disabled) return;
      btn.disabled = true;
      const original = btn.textContent;
      btn.textContent = '处理中…';
      if (output) report('测试中…');
      try {
        const msg = await fn(details);
        if (msg) report(msg);
      } catch (e) {
        report(textError(e), true);
      } finally {
        btn.textContent = original;
        btn.disabled = false;
      }
    };
    const btn = button(
      label,
      async () => {
        if (!question) {
          void run();
          return;
        }
        const toggled = activeConfirmation?.button === btn && activeConfirmation.node.isConnected;
        activeConfirmation?.close();
        const serial = ++confirmationSerial;
        if (toggled) return;
        let details;
        try {
          details = typeof question === 'function' ? question() : question;
          if (typeof details?.then === 'function') details = await details;
        } catch (e) {
          if (serial === confirmationSerial) report(textError(e), true);
          return;
        }
        if (!details || dead || !btn.isConnected || serial !== confirmationSerial) return;
        if (typeof details === 'string') details = { message: details };
        const confirm = dom('div', 'sa-confirm');
        confirm.setAttribute('role', 'group');
        confirm.setAttribute('aria-label', label + '确认');
        const close = () => {
          confirm.remove();
          btn.setAttribute('aria-expanded', 'false');
          if (activeConfirmation?.node === confirm) activeConfirmation = undefined;
        };
        const cancel = button('取消', () => {
          close();
          btn.focus();
        });
        const ok = button(
          '确认' + label,
          () => {
            if (input && input.value !== details.phrase) return;
            close();
            void run(details);
          },
          true
        );
        confirm.append(dom('span', '', details.message));
        let input;
        if (details.phrase) {
          input = dom('input', 'sy-input');
          input.type = 'text';
          input.autocomplete = 'off';
          input.spellcheck = false;
          field(confirm, `输入「${details.phrase}」以确认`, input, true).classList.add('sa-confirm-field');
          ok.disabled = true;
          input.oninput = () => {
            ok.disabled = input.value !== details.phrase;
          };
        }
        confirm.append(cancel, ok);
        btn.after(confirm);
        btn.setAttribute('aria-expanded', 'true');
        confirm.onkeydown = (e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            close();
            btn.focus();
          }
        };
        activeConfirmation = { button: btn, node: confirm, close };
        (input ?? cancel).focus();
      },
      primary
    );
    if (question) btn.setAttribute('aria-expanded', 'false');
    return btn;
  }
  function dispose() {
    if (dead) return;
    leave();
    dead = true;
    activeConfirmation?.close();
  }
  ctx.signal?.addEventListener('abort', dispose, { once: true });
  const page = {
    host,
    actions,
    card,
    status,
    action,
    dispose,
    get dead() {
      return dead;
    },
    setLeave: (f) => (leave = f),
    refresh: () => refresh(),
    setRefresh: (f) => {
      refresh = f;
      actions.append(action('刷新', f));
    },
  };
  return page;
}
function start(ctx, title, subtitle, build) {
  const page = view(ctx, title, subtitle);
  async function load() {
    page.status('正在读取…');
    try {
      await writes;
      if (page.dead) return;
      await build(page);
      if (!page.dead) {
        page.status('');
        await page.refresh();
      }
    } catch (e) {
      page.status(textError(e), true);
    }
  }
  void load();
  return { dispose: page.dispose };
}
function field(parent, label, input, wide = false) {
  const wrap = dom('label', 'sa-field' + (wide ? ' sa-wide' : ''));
  input.setAttribute('aria-label', label);
  wrap.append(dom('span', '', label), input);
  parent.append(wrap);
  return wrap;
}
const selectOptions = (choices, value) => {
  const input = dom('select', 'sy-input');
  for (const [key, name] of choices) input.add(new Option(name, key));
  input.value = value;
  return input;
};

// Fields send only their own validated patch; credentials use a separate explicit action.
async function settings(ctx, page) {
  let saved = await ctx.call('readSettings', {});
  const fields = [],
    after = [],
    dirty = new Map();
  let sequence = 0;
  const savedNotice = dom('span', 'sy-pill', '自动保存');
  page.actions.append(savedNotice);
  function report() {
    savedNotice.textContent = dirty.size ? '待保存 ' + dirty.size + ' 项' : '已自动保存';
  }
  function valueOf(key) {
    return key.startsWith('halfLives.') ? saved.halfLives[key.split('.')[1]] : saved[key];
  }
  function add(parent, key, title, options = {}) {
    const initial = valueOf(key),
      flag = typeof initial === 'boolean',
      numeric = options.min !== undefined;
    const node = options.choices
      ? selectOptions(options.choices, initial)
      : dom('input', flag ? '' : 'sy-input');
    node.name = key;
    const wrap = field(parent, title, node, options.wide);
    if (flag) {
      node.type = 'checkbox';
      node.checked = initial;
      wrap.className = 'sa-switch' + (options.wide ? ' sa-wide' : '');
    } else if (!options.choices) {
      node.type = numeric ? 'number' : 'text';
      node.value = initial ?? '';
      if (numeric) {
        node.min = String(options.min);
        node.max = String(options.max);
        node.step = '1';
        node.required = true;
      } else {
        node.maxLength = options.maxLength ?? 512;
        node.placeholder = options.placeholder ?? '';
        node.spellcheck = false;
        node.autocomplete = 'off';
      }
    }
    if (options.description) {
      const detail = dom('span', 'sy-hint sa-field-description', options.description);
      detail.id = 'sy-setting-description-' + key;
      node.setAttribute('aria-describedby', detail.id);
      wrap.firstElementChild.append(detail);
    }
    const err = dom('span', 'sa-error');
    err.hidden = true;
    err.setAttribute('role', 'alert');
    wrap.append(err);
    let timer,
      revision = 0,
      composing = false;
    const read = () => (flag ? node.checked : numeric ? node.valueAsNumber : node.value.trim());
    const error = (message) => {
      err.textContent = message;
      err.hidden = !message;
      node.setAttribute('aria-invalid', String(!!message));
    };
    function flush() {
      if (!timer) return;
      clearTimeout(timer);
      timer = undefined;
      const id = revision,
        value = read();
      if (!node.validity.valid || (numeric && !Number.isSafeInteger(value))) {
        error(`请输入 ${node.min}～${node.max} 的整数`);
        return;
      }
      const patch = key.startsWith('halfLives.')
        ? { halfLives: { [key.split('.')[1]]: value } }
        : { [key]: value };
      const scope = value === true && options.enableScope;
      const target = scope ? scope(saved, dirty) : null;
      function revert(message = '') {
        node.checked = !!valueOf(key);
        dirty.delete(key);
        report();
        error(message);
      }
      if (scope && !target) {
        revert('请先保存接口地址和模型名');
        return;
      }
      if (value === true && options.confirm) {
        void ask(options.confirm).then((ok) => {
          if (id !== revision) return;
          if (!ok) {
            revert();
            return;
          }
          commit();
        });
      } else commit();
      function commit() {
        writes = writes
          .then(async () => {
            if (id !== revision) return;
            if (scope && target !== scope(saved, dirty)) {
              revert('接口或模型已变更，请重新确认');
              return;
            }
            if (value !== valueOf(key)) {
              saved = await ctx.call('saveSettings', patch);
            }
            if (id !== revision) return;
            dirty.delete(key);
            error('');
            report();
            if (!flag && document.activeElement !== node) node.value = String(valueOf(key));
            if (!page.dead) for (const cb of after) cb(saved, key);
          })
          .catch((e) => {
            if (id === revision) {
              error('未保存 · ' + textError(e));
              savedNotice.textContent = '有未保存的设置';
              if (flag || options.choices) {
                if (flag) node.checked = !!valueOf(key);
                else node.value = valueOf(key);
                dirty.delete(key);
              }
            }
          });
      }
    }
    function ask(note) {
      return new Promise((resolve) => {
        if (page.dead || ctx.signal?.aborted) {
          resolve(false);
          return;
        }
        node.disabled = true;
        const holder = dom('div', 'sa-confirm sa-wide');
        const done = (ok) => {
          ctx.signal?.removeEventListener('abort', cancel);
          node.disabled = false;
          holder.remove();
          resolve(ok);
        };
        const cancel = () => done(false);
        holder.append(
          dom('span', '', note),
          button('取消', cancel),
          button('确认开启', () => done(true), true)
        );
        ctx.signal?.addEventListener('abort', cancel, { once: true });
        wrap.after(holder);
      });
    }
    function mark(immediate) {
      clearTimeout(timer);
      revision = ++sequence;
      dirty.set(key, revision);
      error('');
      report();
      timer = setTimeout(flush, 500);
      if (immediate) flush();
    }
    if (flag || options.choices) node.addEventListener('change', () => mark(true));
    else {
      node.addEventListener('compositionstart', () => {
        composing = true;
        clearTimeout(timer);
        timer = undefined;
      });
      node.addEventListener('compositionend', () => {
        composing = false;
        mark(false);
      });
      node.addEventListener('input', (e) => {
        if (!composing && !e.isComposing) mark(false);
      });
      node.addEventListener('blur', flush);
      node.addEventListener('keydown', (e) => {
        if (!e.isComposing && e.key === 'Enter') {
          e.preventDefault();
          flush();
        }
      });
    }
    fields.push(flush);
    return node;
  }
  const flushAll = () => fields.forEach((flush) => flush());
  page.setLeave(flushAll);
  return {
    add,
    after,
    get saved() {
      return saved;
    },
    async settled() {
      flushAll();
      await writes;
      if (dirty.size) throw Error('请先修正未保存的设置');
      return saved;
    },
  };
}
function grid(parent) {
  const box = dom('div', 'sa-grid');
  parent.append(box);
  return box;
}

const rebuildQuestion = (count) =>
  `将向当前向量接口发送全库 ${count} 条符合条件的记忆标题和摘要，包含已索引的记忆，可能产生费用。`;

function rebuildOutcome(result) {
  const outcome = result.ok && result.pending === 0 ? '重建完成' : '未全部完成';
  return `${outcome} · 已索引 ${result.indexed} · 待处理 ${result.pending}${result.lastError ? ' · ' + result.lastError : ''}`;
}
function advanced(parent, label, description) {
  const panel = dom('details', 'sa-advanced'),
    body = dom('div', 'sa-body');
  panel.append(dom('summary', '', label), body);
  if (description) body.append(hint(description));
  parent.append(panel);
  return body;
}
function notice(parent, title, ...paragraphs) {
  const box = dom('aside', 'sa-privacy');
  box.append(dom('strong', '', title), ...paragraphs.map(hint));
  parent.append(box);
  return box;
}
function number(add, box, key, label, min, max) {
  return add(box, key, label, { min, max });
}
function featureState(editor, parent, key, label, requirements) {
  const state = hint('');
  state.classList.add('sa-feature-state');
  state.dataset.feature = key;
  const update = (cfg) => {
    const pending = requirements.filter(([setting]) => !cfg[setting]).map(([, name]) => name);
    state.textContent =
      label + '：' + (pending.length ? '需开启' + pending.join('、') : '所需开关已全部开启');
  };
  parent.append(state);
  update(editor.saved);
  editor.after.push(update);
}

function rerankDiagnostics(data) {
  const box = dom('div', 'sa-rerank');
  box.dataset.rerankStatus = data.status;
  const meta = [
    Number.isInteger(data.candidates) ? `${data.candidates} 条候选` : '',
    Number.isFinite(data.elapsedMs) ? `${data.elapsedMs} ms` : '',
  ].filter(Boolean);
  box.append(
    bar(dom('span', 'sy-pill', rerankModes[data.status] ?? '重排序状态未知'), hint(meta.join(' · ')))
  );
  if (data.status === 'fallback') box.append(hint('保留原检索排序，不影响本次结果。'));
  if (data.reason && data.reason !== 'ok')
    box.append(hint(rerankReasons[data.reason] ?? '当前未能执行重排序。'));
  if (data.status !== 'applied') return box;
  const changes = data.changes ?? [];
  if (!changes.length) {
    box.append(hint('本次重排序未改变位次。'));
    return box;
  }
  const table = dom('table', 'sa-rerank-table');
  table.append(dom('caption', '', '位次变化（未列出的候选位次不变）'));
  const head = table.createTHead().insertRow();
  for (const label of ['记忆编号', '重排序前', '重排序后']) {
    const cell = dom('th', '', label);
    cell.scope = 'col';
    head.append(cell);
  }
  const rows = table.createTBody();
  for (const { id, before, after } of changes) {
    const row = rows.insertRow();
    row.append(dom('td', '', id), dom('td', '', before), dom('td', '', after));
  }
  box.append(table);
  return box;
}

export function mountLogs(ctx) {
  return start(ctx, '召回记录', '查看命中原因与过滤统计，诊断记录不保存记忆正文。', async (page) => {
    const body = page.card('近期召回'),
      overview = dom('div'),
      list = dom('div', 'sa-list');
    const filter = selectOptions(
      [
        ['all', '全部方式'],
        ['auto', '记忆注入'],
        ['manual', '主动查询'],
      ],
      'all'
    );
    filter.setAttribute('aria-label', '筛选召回方式');
    const clear = page.action(
      '清空记录',
      async () => {
        await ctx.call('clearLogs', {});
        await page.refresh();
        return '召回记录已清空';
      },
      '仅清空召回诊断，不会删除记忆。此操作不能撤销。'
    );
    body.append(overview, bar(filter, clear), list);
    let rows = [];
    const render = () => {
      list.replaceChildren();
      const visible = rows.filter((r) => filter.value === 'all' || r.auto === (filter.value === 'auto'));
      stats(overview, [
        ['最近记录', visible.length],
        ['返回记忆', visible.reduce((n, r) => n + r.returned, 0)],
        ['回退本地', visible.filter((r) => r.mode === 'fallback').length],
        ['重排序回退', visible.filter((r) => r.rerank?.status === 'fallback').length],
      ]);
      if (!visible.length) list.append(dom('div', 'sa-empty', '暂无匹配的召回记录。'));
      for (const r of visible) {
        const d = dom('details', 'sa-row');
        d.append(
          dom(
            'summary',
            '',
            `${time(r.time)} · ${r.channel || '未知来源'} · ${r.auto ? '注入' : '查询'} · ${r.returned}/${r.candidates} 条`
          )
        );
        d.append(
          hint(
            `${r.rerank ? '初始排序：' : ''}${logModes[r.mode] ?? r.mode} · ${r.chars} 字符 · ${r.elapsedMs} ms`
          )
        );
        if (r.notice) d.append(dom('p', 'sa-note', r.notice));
        if (r.rerank) d.append(rerankDiagnostics(r.rerank));
        for (const h of r.hits ?? [])
          d.append(dom('p', '', `${h.id} · 得分 ${Number(h.score).toFixed(3)} · ${h.reasons.join('、')}`));
        const reasons = Object.entries(r.excluded ?? {}).map(([k, v]) => `${k} ${v}`);
        if (reasons.length) d.append(hint('排除：' + reasons.join(' · ')));
        list.append(d);
      }
    };
    filter.onchange = render;
    page.setRefresh(async () => {
      rows = await ctx.call('recallLogs', { limit: 100 });
      render();
    });
  });
}

export function mountJobs(ctx) {
  return start(ctx, '记忆整理', '跟踪每次增量整理，时间按北京时间显示。', async (page) => {
    const top = page.card('整理进度'),
      summary = dom('div'),
      pending = dom('div'),
      list = dom('div', 'sa-list');
    const run = page.action(
      '立即整理',
      async () => {
        const r = await ctx.call('runNow', {});
        await page.refresh();
        return [jobStates[r.status] ?? r.status, r.reason].filter(Boolean).join(' · ');
      },
      '本次整理可能调用当前模型并产生费用，是否继续？',
      true
    );
    top.append(summary, pending, bar(run));
    const queue = dom('div', 'sa-list');
    page
      .card('待整理清单', '每组最多列出 20 项，可复制编号到记忆库查看和修订。相似不代表重复，不会自动合并。')
      .append(queue);
    page.card('整理记录', '仅展示最近 100 次任务的进度和结果。').append(list);
    page.setRefresh(async () => {
      const [s, logs, groups] = await Promise.all([
        ctx.call('jobStatus', {}),
        ctx.call('jobLogs', { limit: 100 }),
        ctx.call('reviewQueue', {}),
      ]);
      queue.replaceChildren();
      for (const g of groups) {
        const d = dom('details', 'sa-row');
        d.append(dom('summary', '', `${g.label} · ${g.count}`));
        if (g.scanned !== undefined) {
          const detail = g.truncated ? `仅显示前 ${g.items.length} 对，可到记忆质量页完整扫描并翻页。` : '';
          d.append(hint(`已检查全部 ${g.scanned} 条活跃或模糊记忆。${detail}`));
        }
        for (const row of g.items) d.append(dom('p', '', row.title), hint(row.id));
        if (!g.count) d.append(hint('暂无待处理事项。'));
        queue.append(d);
      }
      stats(summary, [
        ['今日整理', `${s.today} / ${s.limit}`],
        ['今日新增', s.creates],
        ['今日修订', s.updates],
        ['自主回忆', s.reminisced],
      ]);
      pending.replaceChildren(hint(`下次整理：${time(s.nextAt)}　·　进度游标 ${s.cursor}`));
      run.disabled = !!s.pending || !!s.busy;
      if (s.pending) {
        const p = s.pending;
        pending.append(
          bar(
            dom('span', 'sy-pill', `进行中 · ${jobModes[p.mode] ?? p.mode} · ${p.count} 条来源`),
            page.action(
              '取消任务',
              async () => {
                const r = await ctx.call('cancelJob', { jobId: p.id });
                await page.refresh();
                return r.reason || '任务已取消';
              },
              '取消当前整理任务？已完成的写入仍会保留。'
            )
          )
        );
      } else if (s.busy) pending.append(hint('主会话忙碌中。'));
      list.replaceChildren();
      if (!logs.length) list.append(dom('div', 'sa-empty', '还没有整理记录。'));
      for (const r of logs) {
        const row = dom('div', 'sa-row');
        row.append(
          bar(
            dom('strong', '', jobModes[r.mode] ?? r.mode),
            dom('span', 'sy-pill', jobStates[r.status] ?? r.status),
            hint(time(r.at))
          )
        );
        row.append(
          hint(`来源 ${r.count} · 新增 ${r.creates} · 修订 ${r.updates}${r.reflection ? ' · 含反思' : ''}`)
        );
        if (r.reason) row.append(dom('p', '', r.reason));
        list.append(row);
      }
    });
  });
}

export function mountModel(ctx) {
  return start(
    ctx,
    '模型设置',
    '两项功能可独立开启。外部服务可能记录检索词和符合条件的记忆标题、摘要并产生费用，请勿输入秘密。',
    async (page) => {
      const editor = await settings(ctx, page),
        { add } = editor;
      const connection = page.card('向量检索');
      const vectorSwitch = add(connection, 'embeddingEnabled', '启用向量检索', {
        description: '更换协议、地址或模型后需重新开启并补齐索引。',
        enableScope: (c, d) =>
          c.baseUrl && c.model && !['provider', 'baseUrl', 'model'].some((k) => d.has(k))
            ? JSON.stringify([c.provider, c.baseUrl, c.model])
            : '',
        confirm:
          '检索词会发送到所配置的模型接口。自动索引或重建索引时，符合条件的记忆标题和摘要也会发往该接口。',
      });
      const fields = grid(connection);
      add(fields, 'provider', '协议', {
        choices: [
          ['openai', 'OpenAI 兼容'],
          ['ollama', 'Ollama'],
        ],
      });
      add(fields, 'model', '向量模型', { placeholder: '模型 ID', maxLength: 200 });
      const endpoint = add(fields, 'baseUrl', '接口地址', {
        wide: true,
        placeholder: 'https://… 或 http://localhost:…',
      });
      const key = dom('input', 'sy-input sa-grow');
      key.type = 'password';
      key.autocomplete = 'new-password';
      key.maxLength = 2048;
      key.setAttribute('aria-label', '接口密钥');
      const keyInfo = hint('');
      function keyState(set) {
        key.placeholder = set ? '已配置 · 留空保持不变' : '粘贴 API 密钥';
        keyInfo.textContent = set
          ? '当前接口已配置密钥，不会回显。'
          : '当前接口未配置密钥。仅未要求密钥的服务可留空。';
      }
      keyState(editor.saved.keySet);
      editor.after.push((saved, name) => {
        if (['provider', 'baseUrl'].includes(name)) {
          key.value = '';
          keyState(saved.keySet);
        }
      });
      const saveKey = page.action(
        '保存密钥',
        async () => {
          const cfg = await editor.settled();
          if (!cfg.baseUrl || !endpoint.value.trim()) throw Error('请先填写接口地址');
          if (!key.value.trim()) throw Error('请先输入密钥');
          key.disabled = true;
          try {
            const r = await ctx.call('storeKey', {
              key: key.value.trim(),
              url: cfg.baseUrl,
              provider: cfg.provider,
            });
            if (!r?.keySet) throw Error();
            key.value = '';
            if (editor.saved.baseUrl !== cfg.baseUrl || editor.saved.provider !== cfg.provider)
              return '接口已切换，请重新保存密钥';
            keyState(true);
            return '密钥已绑定当前接口';
          } catch {
            throw Error('保存密钥失败，请检查密钥格式或宿主权限');
          } finally {
            key.disabled = false;
          }
        },
        '',
        true
      );
      connection.append(bar(key, saveKey), keyInfo);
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
      head.append(bar(probe, result));
      add(connection, 'autoIndex', '自动补齐向量索引', {
        description: '与向量检索同时开启时，自动发送符合条件的记忆标题和摘要，以补齐索引。',
      });
      featureState(editor, connection, 'autoIndex', '自动索引', [
        ['embeddingEnabled', '向量检索'],
        ['autoIndex', '自动补齐向量索引'],
      ]);
      head.append(bar(reindex, overview), details);
      const limits = grid(
        advanced(
          head,
          '高级设置 · 请求预算与性能',
          '向量与重排序共用每日请求上限和并发；每日额度按北京时间计算。'
        )
      );
      number(add, limits, 'dailyRequests', '每日请求上限', 1, 100000);
      number(add, limits, 'batchSize', '每批条数', 1, 128);
      number(add, limits, 'concurrency', '并发请求数', 1, 8);
      number(add, limits, 'timeoutMs', '请求超时（毫秒）', 100, 60000);
      rerankSettings(ctx, page, editor);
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
  );
}

function rerankSettings(ctx, page, editor) {
  const { add } = editor;
  const body = page.card('重排序');
  const destination = (cfg) =>
    cfg.rerankUrl && cfg.rerankModel ? JSON.stringify([cfg.rerankUrl, cfg.rerankModel]) : '';
  const rankSwitch = add(body, 'rerankEnabled', '启用重排序', {
    description: '更换地址或模型后需重新开启，向量检索不受影响。',
    confirm:
      '开启后，主动检索词和符合条件的记忆标题、摘要将发往当前已保存的重排序接口。外部服务可能记录输入或产生费用。',
    enableScope: (cfg, dirty) => (dirty.has('rerankUrl') || dirty.has('rerankModel') ? '' : destination(cfg)),
  });
  const fields = grid(body);
  add(fields, 'rerankModel', '重排序模型', { placeholder: '模型 ID', maxLength: 200, wide: true });
  const url = add(fields, 'rerankUrl', '重排序接口完整地址', {
    placeholder: '填写完整接口地址（含路径）',
    wide: true,
  });
  const keyInfo = hint(''),
    feedback = dom('output', 'sa-probe-result');
  let key,
    keySet = !!editor.saved.rerankKeySet;
  const showKeyState = () => {
    keyInfo.textContent = keySet
      ? '当前重排序接口已配置密钥，不会回显。'
      : '当前重排序接口未配置密钥。非本机接口须配置密钥；无须鉴权的本机接口可留空。';
    if (key) key.placeholder = keySet ? '已配置 · 留空保持不变' : '粘贴重排序 API 密钥';
  };
  const input = (key = dom('input', 'sy-input sa-grow'));
  input.type = 'password';
  input.autocomplete = 'new-password';
  input.maxLength = 2048;
  input.spellcheck = false;
  input.setAttribute('aria-label', '重排序接口密钥');
  const save = page.action(
    '保存密钥',
    async () => {
      const value = input.value.trim();
      if (!value) throw Error('请先输入重排序密钥');
      const requested = url.value.trim();
      input.disabled = true;
      try {
        const cfg = await editor.settled();
        if (page.dead) return;
        if (!cfg.rerankUrl || requested !== cfg.rerankUrl) throw Error('请先保存重排序接口地址');
        try {
          const r = await ctx.call('storeRerankKey', { key: value, url: cfg.rerankUrl });
          if (!r?.keySet) throw Error();
        } catch {
          throw Error('保存重排序密钥失败，请检查密钥格式或宿主权限');
        }
        input.value = '';
        if (editor.saved.rerankUrl !== cfg.rerankUrl) return '重排序密钥已保存至原地址，请为当前地址单独配置';
        keySet = true;
        showKeyState();
        return '重排序密钥已绑定当前接口';
      } finally {
        input.disabled = false;
      }
    },
    '',
    true
  );
  body.append(bar(input, save), keyInfo);
  input.oninput = () => (feedback.textContent = '');
  showKeyState();
  editor.after.push((cfg, name) => {
    if (['rerankUrl', 'rerankModel', 'rerankEnabled'].includes(name)) {
      rankSwitch.checked = cfg.rerankEnabled;
      feedback.textContent =
        name !== 'rerankEnabled' && destination(cfg) && !cfg.rerankEnabled
          ? '请确认配置后重新开启重排序。'
          : '';
    }
    if (name === 'rerankUrl') {
      if (key) key.value = '';
      keySet = !!cfg.rerankKeySet;
      showKeyState();
    }
  });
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
  body.append(bar(probe, feedback));
  const tuning = grid(
    advanced(
      body,
      '高级设置 · 重排序范围与超时',
      '与向量服务共用每日请求和并发额度；可在上方「向量检索」调整。'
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

export function mountSettings(ctx) {
  return start(
    ctx,
    '系统设置',
    '织忆 · 修改后自动保存。默认仅在本地手动管理，模型访问和自动功能须按需开启。',
    async (page) => {
      const editor = await settings(ctx, page),
        { add } = editor;
      if (editor.saved.migrationWarning) page.card('升级设置提示', editor.saved.migrationWarning);
      const permissionCard = page.card(
        '模型权限',
        '各权限独立，关闭不影响你在面板手动查看和编辑。开启相关功能后，提供给主模型或整理模型的内容受其服务商的数据政策约束。'
      );
      const permissions = grid(permissionCard);
      add(permissions, 'memoryRead', '读取记忆', {
        description: '允许模型查询和读取已存记忆，不等于开启记忆注入。',
      });
      add(permissions, 'memoryWrite', '写入记忆', { description: '允许模型记录和修订记忆。' });
      add(permissions, 'memoryManage', '管理记忆', {
        description: '允许模型管理记忆状态和关联，不含永久删除。',
      });
      add(permissions, 'ownerRead', '读取主人档案', { description: '允许模型查看已保存的主人档案。' });
      add(permissions, 'ownerSuggest', '建议修改主人档案', {
        description: '模型只可提交建议，由你在主人档案页审核。',
      });
      const writing = grid(
        advanced(permissionCard, '高级设置 · 记忆写入限额', '记录的来源与确认依据会保留。')
      );
      number(add, writing, 'maxNewHour', '每小时新增上限', 1, 1000);
      number(add, writing, 'maxNewDay', '每日新增上限', 1, 10000);

      const schedule = page.card(
        '定时整理',
        '读取记忆与定时整理须同时开启；整理产生写入时还需开启写入记忆。仅在有新内容时处理增量经历。'
      );
      const plan = grid(schedule);
      add(plan, 'scheduleEnabled', '启用定时整理');
      add(plan, 'reflectionEnabled', '每日反思（最多一次）');
      const scheduleRequirements = [
        ['memoryRead', '读取记忆'],
        ['scheduleEnabled', '定时整理'],
      ];
      featureState(editor, schedule, 'schedule', '定时整理', scheduleRequirements);
      featureState(editor, schedule, 'scheduleWrite', '整理写入', [
        ...scheduleRequirements,
        ['memoryWrite', '写入记忆'],
      ]);
      const scheduleFields = grid(
        advanced(schedule, '高级设置 · 整理方式、时段和上限', '指定时刻和休眠区间按北京时间填写。')
      );
      add(scheduleFields, 'jobMode', '整理方式', { choices: Object.entries(jobModes).slice(0, 4) });
      add(scheduleFields, 'scheduleMode', '时间模式', {
        choices: [
          ['random', '随机间隔'],
          ['fixed', '固定间隔'],
          ['clock', '指定时刻'],
        ],
      });
      number(add, scheduleFields, 'intervalMinutes', '间隔（分钟）', 1, 10080);
      number(add, scheduleFields, 'jitterPercent', '随机偏移（±%）', 0, 90);
      add(scheduleFields, 'clockTimes', '指定时刻（逗号分隔）', { placeholder: '08:00,20:00' });
      add(scheduleFields, 'sleep', '休眠时段（留空不休眠）', { placeholder: '00:00~07:00' });
      number(add, scheduleFields, 'dailyJobs', '每日整理上限', 1, 100);
      number(add, scheduleFields, 'jobCreates', '单次新增上限', 1, 100);
      number(add, scheduleFields, 'jobUpdates', '单次修订上限', 1, 100);

      const reminisce = page.card(
        '自主回忆',
        '读取记忆与自主回忆须同时开启。候选在本地筛选，结果留给后续会话参考，织忆不会主动向外部渠道发送。'
      );
      const revisit = grid(reminisce);
      add(revisit, 'reminisceEnabled', '允许随会话静默回忆', {
        confirm: '允许织忆在启用的场景中回顾记忆，结果可供模型参考。它不会由织忆主动向外部渠道发送。',
      });
      number(add, revisit, 'reminisceDaily', '每日自主回忆上限', 1, 24);
      featureState(editor, reminisce, 'reminisce', '自主回忆', [
        ['memoryRead', '读取记忆'],
        ['reminisceEnabled', '自主回忆'],
      ]);
      const triggers = grid(reminisce);
      add(triggers, 'reminisceContext', '情境回忆', { description: '只参考近期可信的控制台或桌宠消息。' });
      add(triggers, 'reminisceEmotion', '情绪回忆', {
        description: '只匹配近期可信的控制台或桌宠消息中明确表达的正向情绪。',
      });
      add(triggers, 'reminisceAnniversary', '纪念日回忆', {
        description: '按北京时间，匹配往年同一天发生且有「纪念日」或 anniversary 标签的记忆。',
      });
      add(triggers, 'reminisceCommitments', '约定回忆', {
        description: '近期可信消息中提到相关线索时，回顾尚未完成的约定。',
      });
      reminisce.append(
        hint('四种场景均关闭时，自主回忆仍可随机回顾较早的普通记忆；关闭「允许自主回忆与分享」即可完全停用。')
      );
      const revisitLimits = grid(
        advanced(reminisce, '高级设置 · 回忆冷却与去重', '填 0 表示不限制相应间隔。')
      );
      number(add, revisitLimits, 'reminisceCooldownMinutes', '两次回忆最短间隔（分钟）', 0, 10080);
      number(add, revisitLimits, 'reminisceRepeatDays', '同一条记忆去重（天）', 0, 3650);

      const recallCard = page.card(
        '记忆注入',
        '环境提示词重建时加入置顶摘要，交接后最多提醒 3 条未完成约定。关闭不会撤回已进入上下文的内容。不按每轮对话自动搜索；模型主动查找往事需另开「读取记忆」。'
      );
      const recall = grid(recallCard);
      add(recall, 'autoRecall', '启用记忆注入');
      number(add, recall, 'recallLimit', '召回条数上限（交接最多 3 条）', 1, 50);
      const recallLimits = grid(advanced(recallCard, '高级设置 · 注入预算和诊断记录'));
      number(add, recallLimits, 'recallChars', '总字符预算', 100, 16000);
      number(add, recallLimits, 'summaryChars', '单条摘要上限', 20, 2000);
      number(add, recallLimits, 'coreChars', '置顶记忆预算', 0, 8000);
      number(add, recallLimits, 'repeatMinutes', '重复抑制（分钟）', 0, 1440);
      number(add, recallLimits, 'logDays', '诊断记录保留（天）', 1, 3650);

      const decayCard = page.card(
        '自然遗忘',
        '下列数值为各类记忆的基础半衰期，单位为天。珍贵和锁定记忆不自动清理。'
      );
      const decay = grid(decayCard);
      add(decay, 'decayEnabled', '启用自然遗忘');
      number(add, decay, 'graceDays', '淡出后缓冲天数', 0, 3650);
      for (const [kind, label] of Object.entries(memoryKinds))
        number(add, decay, 'halfLives.' + kind, label, 1, 3650);
      const clean = grid(advanced(decayCard, '高级设置 · 永久清理'));
      add(clean, 'autoClean', '永久清理过期归档', {
        confirm: '开启后，超过保留天数且不受保护的归档记忆可能被永久删除。请先备份。',
      });
      number(add, clean, 'cleanDays', '归档保留（天）', 1, 36500);
      dataManagement(ctx, page, editor);
    }
  );
}

function dataManagement(ctx, page, editor) {
  const section = page.card(
    '数据管理',
    '管理织忆的数据。导出和本机备份都是明文 JSON，内含记忆、关联、修订、主人档案和档案建议；不含密钥、设置或质量撤销流水。请妥善保管。'
  );
  const edgeReport = (r) =>
    `关联：新增 ${r.addedEdges} 条，重复 ${r.duplicateEdges} 条，冲突跳过 ${r.skippedEdges} 条。`;
  const transfer = dom('div', 'sa-data-group');
  transfer.append(
    dom('h4', '', '导出与导入'),
    hint('追加导入不覆盖已有记忆。同 ID 的正文、类型和归属一致时可补充关联。主人档案仅填充空白字段。')
  );
  const backups = dom('div', 'sa-data-group');
  backups.append(
    dom('h4', '', '本机备份与恢复'),
    hint('恢复会用所选本机备份替换当前数据，操作前会自动备份。')
  );
  const cleanup = dom('div', 'sa-data-group sa-data-danger');
  cleanup.append(
    dom('h4', '', '清空数据'),
    hint(
      '清空当前记忆库、主人档案、索引和日志。会先创建本机备份，保留已有备份、宿主历史、设置、API 密钥，以及浏览器中的头像和视图偏好。'
    )
  );
  section.append(transfer, backups, cleanup);

  const indexNotice = dom('div', 'sa-bar');
  indexNotice.setAttribute('role', 'status');
  async function showIndexNotice(parent) {
    indexNotice.remove();
    if (page.dead) return;
    try {
      const status = await ctx.call('vectorStatus', { afterTransfer: true });
      if (!status || page.dead) return;
      const rebuild = page.action(
        '重建向量',
        () => change(async () => {
          try {
            const result = await ctx.call('reindex', { afterTransfer: status });
            return rebuildOutcome(result);
          } finally {
            await showIndexNotice(parent);
          }
        }),
        rebuildQuestion(status.eligible)
      );
      indexNotice.replaceChildren(
        hint(`全库还有 ${status.pending} 条记忆待索引。自动补齐已关闭，手动重建将处理全部 ${status.eligible} 条符合条件的记忆。`),
        rebuild
      );
    } catch {
      indexNotice.replaceChildren(hint('暂时无法读取向量索引状态，请在「模型设置」中查看。'));
    }
    if (!page.dead) parent.append(indexNotice);
  }

  let changing = false;
  async function change(fn) {
    if (changing) throw Error('另一项数据操作正在进行，请稍后重试');
    changing = true;
    try {
      return await fn();
    } finally {
      changing = false;
    }
  }
  const selector = dom('select', 'sy-input sa-grow');
  selector.setAttribute('aria-label', '选择备份');
  selector.add(new Option('正在读取备份…', ''));
  const refresh = async () => {
    const rows = await ctx.call('backups', {});
    if (page.dead) return;
    const selected = selector.value;
    selector.replaceChildren(new Option(rows.length ? '请选择备份' : '暂无备份', ''));
    for (const name of rows) {
      const [kind, ts] = name.split('-');
      selector.add(
        new Option(
          `${time(Number(ts))} · ${{ legacy: '旧版记忆', manual: '手动', before: '操作前', auto: '自动' }[kind] ?? kind} · ${name.slice(-13, -5)}`,
          name
        )
      );
    }
    selector.value = rows.includes(selected) ? selected : '';
  };
  async function refreshed(message, select = '') {
    try {
      await refresh();
      if (select) selector.value = select;
      return message;
    } catch {
      return message + '（备份列表未刷新，可手动刷新。）';
    }
  }
  const backup = page.action('立即备份', () =>
    change(async () => {
      const r = await ctx.call('backup', {});
      return refreshed('备份已保存：' + r.name, r.name);
    })
  );
  const restore = page.action(
    '恢复备份',
    ({ name }) =>
      change(async () => {
        await ctx.call('restoreBackup', { name });
        resetImport();
        await showIndexNotice(backups);
        return refreshed('已恢复所选备份');
      }),
    () => {
      const name = selector.value;
      if (!name) throw Error('请先选择备份');
      return {
        name,
        message: `用此备份替换当前数据：${selector.selectedOptions[0].textContent}。恢复前会自动备份当前数据。`,
      };
    }
  );
  backups.append(bar(backup, selector, restore));
  const backupFields = grid(advanced(backups, '高级设置 · 自动备份'));
  editor.add(backupFields, 'backupEnabled', '每天自动备份');
  number(editor.add, backupFields, 'backupKeep', '自动备份保留份数', 1, 100);

  const clearPhrase = '清空织忆数据';
  cleanup.append(
    bar(
      page.action(
        '清空织忆数据',
        ({ phrase }) =>
          change(async () => {
            await ctx.call('clearData', { confirm: phrase });
            resetImport();
            indexNotice.remove();
            return refreshed('已清空织忆数据。操作前的备份仍可用于恢复。');
          }),
        {
          phrase: clearPhrase,
          message:
            '这会删除当前的记忆和修订、关联、主人档案及建议，并清除索引和日志。若需找回数据，请恢复操作前的本机备份。',
        }
      )
    )
  );

  const file = dom('input', 'sy-input sa-grow');
  file.type = 'file';
  file.accept = 'application/json,.json';
  file.setAttribute('aria-label', '选择织忆文件');
  const preview = dom('div');
  let revision = 0;
  function resetImport() {
    revision++;
    preview.replaceChildren();
    file.value = '';
  }
  file.onchange = async () => {
    const current = ++revision;
    preview.replaceChildren();
    const f = file.files?.[0];
    if (!f) return;
    try {
      if (f.size > 20 * 1024 * 1024) throw Error('导入文件超过 20 MB');
      let data;
      try {
        data = JSON.parse(await f.text());
      } catch {
        throw Error('文件不是有效的 JSON');
      }
      const report = await ctx.call('import', { data, preview: true });
      if (current !== revision || page.dead) return;
      preview.append(
        hint(
          `预计新增 ${report.added} 条记忆，跳过 ${report.skipped} 条；导入 ${report.ownerFields} 个主人档案字段、${report.ownerSuggestions} 条档案建议。`
        ),
        hint(edgeReport(report)),
        bar(
          page.action(
            '导入数据',
            () =>
              change(async () => {
                if (current !== revision) throw Error('文件已改变，请重新选择');
                file.disabled = true;
                try {
                  const r = await ctx.call('import', { data, preview: false });
                  resetImport();
                  await showIndexNotice(transfer);
                  return refreshed(
                    `已新增 ${r.added} 条记忆，跳过 ${r.skipped} 条；已导入 ${r.ownerFields} 个主人档案字段、${r.ownerSuggestions} 条档案建议。${edgeReport(r)}`
                  );
                } finally {
                  file.disabled = false;
                }
              }),
            '导入会追加数据，且只填充空白的主人档案字段。操作前自动备份。',
            true
          )
        )
      );
    } catch (e) {
      if (current === revision) preview.replaceChildren(dom('p', 'sa-error', textError(e)));
    }
  };
  const download = page.action(
    '导出 JSON',
    async () => {
      const data = await ctx.call('export', {});
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      );
      const a = dom('a');
      a.href = url;
      a.download = '织忆-' + Date.now() + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      return '已发起下载';
    },
    '导出文件为明文，含完整记忆正文及修订、主人档案和档案建议。请妥善保管。'
  );
  transfer.append(bar(download, file), preview);
  page.setRefresh(refresh);
}
