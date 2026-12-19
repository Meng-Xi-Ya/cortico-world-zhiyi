import { mountMotion, orbitPoint, orbitTrack } from './motion.js';
import { el, wrap as block, button } from './dom.js';
import { kinds, subjects, tiers, states, relations, protections } from './labels.js';

const viewNames = { graph: '星图', list: '列表' };
const limit = 24;
const nf = (v) =>
  String(v ?? '')
    .normalize('NFKC')
    .toLowerCase();
const pct = (n) => `${Math.round((n ?? 0) * 100)}%`;
const fmt = (ms) =>
  ms
    ? new Date(ms).toLocaleString('zh-CN', {
        hour12: false,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';
const arr = (s) => [
  ...new Set(
    s
      .split(/[,，、\n]/)
      .map((x) => x.trim())
      .filter(Boolean)
  ),
];
const cut = (s, n) => {
  const a = Array.from(s || '');
  return a.length > n ? a.slice(0, n).join('') + '…' : a.join('');
};
function label(text, x) {
  const l = el(x.tagName === 'DIV' ? 'div' : 'label', 'sl-field');
  l.append(el('span', '', text), x);
  return l;
}
function option(name, options, value) {
  const s = el('select', 'sy-input sl-input');
  s.setAttribute('aria-label', name);
  for (const [k, v] of Object.entries(options)) s.add(new Option(v, k));
  s.value = value ?? s.options[0]?.value ?? '';
  return s;
}
function input(type, value = '', hint = '') {
  const e = el(type === 'textarea' ? 'textarea' : 'input', 'sy-input sl-input');
  if (type !== 'textarea') e.type = type;
  e.value = value ?? '';
  e.placeholder = hint;
  return e;
}
function btn(text, fn, cls = '') {
  const b = button(text, fn);
  b.className += ` sl-btn ${cls}`;
  return b;
}
function check(text, checked = false) {
  const x = input('checkbox');
  x.className = '';
  x.checked = !!checked;
  const l = el('label', 'sl-check');
  l.append(x, text);
  return [l, x];
}
function pill(value, strong = false) {
  return el('span', 'sl-pill' + (strong ? ' sl-contrast' : ''), value);
}
function box(title, ...nodes) {
  return block('sl-box', el('h3', 'sl-h', title), ...nodes);
}
function localTime(stamp) {
  if (!stamp) return '';
  const d = new Date(stamp);
  return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}
function badge(m) {
  return block(
    'sl-pills',
    pill(subjects[m.subject] || subjects.self),
    pill(kinds[m.kind] || '记忆'),
    pill(tiers[m.tier], m.tier === 'precious'),
    ...(m.status === 'active' ? [] : [pill(states[m.status])]),
    ...(m.done ? [pill('已完成')] : []),
    ...Object.entries(protections)
      .filter(([k]) => m[k])
      .map(([, s]) => pill(s))
  );
}
function memoTitle(m) {
  return m.title || m.summary || cut(m.content, 38) || '无标题';
}
function listed(m) {
  return m.status !== 'archived' && m.status !== 'superseded';
}

const graphWidth = 960,
  graphHeight = 540,
  graphCap = 200;
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const memorySubject = (m) => (m.subject === 'owner' || m.subject === 'shared' ? m.subject : 'self');
const validScope = (value) =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
function presentation(scope) {
  const local = new Map(),
    prefix = validScope(scope) ? `shiyi-public:${scope}:v1:` : '';
  return {
    read(key) {
      if (local.has(key)) return local.get(key);
      if (prefix)
        try {
          return globalThis.localStorage?.getItem(prefix + key) ?? null;
        } catch {}
      return null;
    },
    write(key, value) {
      if (prefix)
        try {
          const storage = globalThis.localStorage;
          if (storage) {
            if (value === null) storage.removeItem(prefix + key);
            else storage.setItem(prefix + key, value);
            local.delete(key);
            return true;
          }
        } catch {
          /* Restricted WebView or exhausted storage: keep the current panel usable. */
        }
      local.set(key, value);
      return false;
    },
  };
}
const storedPoint = (point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);
function boundNode(x, y) {
  return [clamp(x, 34, graphWidth - 34), clamp(y, 28, graphHeight - 43)];
}
export function parseGraphLayout(raw) {
  let state;
  try {
    state = typeof raw === 'string' && raw.length <= 60000 ? JSON.parse(raw) : null;
  } catch {}
  const viewport = state?.viewport;
  const points = new Map();
  if (Array.isArray(state?.points))
    for (const entry of state.points.slice(-1200)) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const [id, point] = entry;
      if (typeof id === 'string' && /^M[a-f0-9]{16}$/.test(id) && storedPoint(point))
        points.set(id, boundNode(...point));
    }
  return {
    scale: Number.isFinite(viewport?.scale) ? clamp(viewport.scale, 0.35, 5) : 1,
    x: Number.isFinite(viewport?.x) ? clamp(viewport.x, -graphWidth * 5, graphWidth) : 0,
    y: Number.isFinite(viewport?.y) ? clamp(viewport.y, -graphHeight * 5, graphHeight) : 0,
    points,
  };
}
const dated = (n) => Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000;
export function graphTimeMarks(rows) {
  return [...new Set(rows.map((m) => m.occurredAt).filter(dated))].sort((a, b) => a - b);
}
export function rowsAt(rows, cutoff) {
  return cutoff === null ? rows : rows.filter((m) => dated(m.occurredAt) && m.occurredAt <= cutoff);
}

// Invalidate pending requests on edit, but filter only committed text.
function localSearch(field, results, apply, invalidate = () => {}) {
  let timer;
  let composing = false;
  function cancel() {
    clearTimeout(timer);
    results.inert = false;
  }
  function schedule(event) {
    clearTimeout(timer);
    invalidate();
    results.inert = true;
    if (composing || event.isComposing) return;
    const commit = () => {
      cancel();
      if (field.isConnected) apply();
    };
    if (!field.value) commit();
    else timer = setTimeout(commit, 180);
  }
  field.oncompositionstart = (event) => {
    composing = true;
    schedule(event);
  };
  field.oncompositionend = (event) => {
    composing = false;
    schedule(event);
  };
  field.oninput = schedule;
  return {
    cancel,
    get composing() {
      return composing;
    },
  };
}

export function mountLibrary(ctx) {
  const base = el('section', 'sl-library');
  ctx.root.append(base);
  let data = { rows: [], edges: [] },
    byId = new Map();
  let stopped = false,
    request = 0,
    searchVersion = 0,
    writing = false,
    dialogSeq = 0,
    page = 0,
    tab = 'graph',
    focusId = '',
    rank = null;
  const graphView = { ...parseGraphLayout(), connected: false, cutoff: null };
  let graphMount,
    loaded = false,
    scope,
    preferences = presentation();
  const selected = new Set();
  const inactive = () => stopped || ctx.signal?.aborted;
  const top = block('sl-row sl-top'),
    toolbar = block('sl-toolbar'),
    notice = el('div', 'sl-notice'),
    output = el('div', 'sl-results');
  const stats = block('sl-stats'),
    sub = el('span', 'sl-sub'),
    views = block('sl-row sl-tabs');
  const dialog = el('dialog', 'sl-dialog');
  dialog.setAttribute('aria-label', '记忆详情');
  const overlay = el('dialog', 'sl-graph-overlay'),
    expandedGraph = block('sl-graph-main');
  overlay.setAttribute('aria-label', '记忆星图全屏');
  const exitFull = btn('退出全屏', () => exitGraph());
  exitFull.autofocus = true;
  overlay.append(block('sl-row sl-graph-header', el('h2', 'sl-title', '记忆星图'), exitFull), expandedGraph);
  overlay.oncancel = (e) => {
    e.preventDefault();
    exitGraph();
  };
  const problem = el('div', 'sl-notice');
  for (const n of [notice, problem]) n.setAttribute('role', 'status');
  const title = el('h2', 'sl-title', '记忆库');
  const create = btn('＋ 新建记忆', () => memoryForm(), 'sy-primary sl-primary');
  top.append(
    block('sl-head', title, sub),
    block(
      'sl-row',
      views,
      btn('刷新', () => refresh()),
      create
    )
  );
  const search = input('search', '', '搜索记忆、标签或编号');
  search.setAttribute('aria-label', search.placeholder);
  const kind = option('类型', { '': '全部类型', ...kinds }),
    tier = option('等级', { '': '全部等级', ...tiers }),
    subject = option('记忆主体', { '': '全部主体', ...subjects }),
    state = option('状态', { '': '未归档', all: '全部状态', ...states }),
    sort = option('排序', { recent: '最近更新', time: '发生时间', strength: '记忆强度', recall: '召回次数' });
  const semantic = btn('相关检索', searchRelated);
  semantic.title = '按当前检索设置查找相关记忆；启用云端向量检索后，查询词可能发给配置的服务';
  const clear = btn('重置筛选', () => {
    resetFilters();
    refreshResults();
  });
  toolbar.append(
    block('sl-row sl-search', search, semantic, clear),
    block('sl-filters', kind, tier, subject, state, sort)
  );
  for (const [key, name] of Object.entries(viewNames)) {
    const button = btn(name, () => {
      if (tab !== key) {
        searchVersion++;
        if (notice.textContent === '正在检索…') tell('');
      }
      tab = key;
      if (output.inert && !filter.composing) refreshResults();
      else draw();
    });
    button.dataset.view = key;
    views.append(button);
  }
  base.append(top, stats, toolbar, notice, output, overlay, dialog);
  const resetFilters = () => {
    filter.cancel();
    appliedQuery = '';
    for (const x of [search, kind, tier, subject, state]) x.value = '';
    sort.value = 'recent';
    rank = null;
    focusId = '';
    selected.clear();
    page = 0;
    searchVersion++;
  };
  function commitQuery() {
    if (filter.composing) return;
    filter.cancel();
    appliedQuery = search.value;
  }
  const refreshResults = () => {
    commitQuery();
    page = 0;
    selected.clear();
    focusId = '';
    rank = null;
    searchVersion++;
    tell('');
    draw();
  };
  let appliedQuery = '';
  const filter = localSearch(search, output, refreshResults, () => {
    searchVersion++;
    tell('');
  });
  for (const x of [kind, tier, subject, state, sort]) x.onchange = refreshResults;
  function tell(message, isError = false) {
    const n = dialog.open ? problem : notice;
    n.textContent = message;
    n.dataset.error = String(isError);
  }
  function close() {
    if (dialog.open) dialog.close();
    dialogSeq++;
    problem.textContent = '';
  }
  dialog.oncancel = (e) => {
    if (writing) e.preventDefault();
    else dialogSeq++;
  };
  dialog.onclick = (e) => {
    if (e.target === dialog && !writing) close();
  };
  function drawer(name, ...parts) {
    if (inactive()) return;
    dialogSeq++;
    problem.textContent = '';
    const header = block('sl-row sl-dialoghead', el('h2', 'sl-title', name), btn('关闭', close));
    dialog.replaceChildren(block('sl-inside', header, problem, ...parts));
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    return dialogSeq;
  }
  function expandMount() {
    graphMount.full.hidden = true;
    exitFull.before(graphMount.bar);
    expandedGraph.append(graphMount.graph);
  }
  function enterGraph() {
    if (overlay.open || !graphMount || inactive()) return;
    expandMount();
    overlay.showModal();
  }
  function exitGraph(restoreFocus = true) {
    if (!overlay.open) return;
    overlay.close();
    if (!graphMount) return;
    graphMount.graph.prepend(graphMount.bar);
    graphMount.full.hidden = false;
    output.append(graphMount.graph);
    if (restoreFocus) graphMount.full.focus({ preventScroll: true });
  }
  function removeGraph(transition = false) {
    const previous = graphMount?.dispose(transition);
    graphMount?.bar.remove();
    graphMount?.graph.remove();
    graphMount = undefined;
    return previous;
  }
  function saveLayout(all = false) {
    if (all) {
      graphView.points.clear();
      return preferences.write('layout', null);
    }
    return preferences.write(
      'layout',
      JSON.stringify({
        viewport: { scale: graphView.scale, x: graphView.x, y: graphView.y },
        points: [...graphView.points].slice(-1200),
      })
    );
  }
  let profile = null;
  function showCore(key, visible) {
    if (key === 'self') {
      const items = block('sl-inside');
      const memories = visible.filter((m) => memorySubject(m) !== 'owner');
      for (const m of memories.slice(0, 30))
        items.append(btn(`${subjects[memorySubject(m)]} · ${memoTitle(m)}`, () => memoryDetail(m.id)));
      if (!items.childElementCount)
        items.append(
          el('p', 'sl-sub', '暂无自身记忆或共同经历。可以创建一条记忆，让它成为新的星点。'),
          createMemoryButton('self')
        );
      else if (memories.length > 30)
        items.append(el('p', 'sl-sub', `还有 ${memories.length - 30} 项，请使用记忆库筛选查看。`));
      drawer('自身记忆与共同经历', avatarEditor(preferences, 'self', draw, inactive), items);
      return;
    }
    drawer(
      '主人档案',
      avatarEditor(preferences, 'owner', draw, inactive),
      ownerDetails(profile),
      ownerActivity(data.rows, (m) => memoryDetail(m.id)),
      el('p', 'sl-sub', '可在「主人档案」面板编辑资料，或手选记忆补充档案。')
    );
  }
  function createMemoryButton(subject) {
    return btn('＋ 新建记忆', () => memoryForm(undefined, false, subject), 'sy-primary sl-primary');
  }
  async function load() {
    const seq = ++request;
    searchVersion++;
    const [view, owner] = await Promise.all([
      ctx.call('list', {}),
      Promise.resolve()
        .then(() => ctx.call('ownerRead', {}))
        .catch(() => null),
    ]);
    if (seq !== request || inactive()) return false;
    profile = owner;
    loaded = true;
    const nextScope = validScope(view.localScope) ? view.localScope : undefined;
    if (scope !== nextScope) {
      scope = nextScope;
      preferences = presentation(scope);
      focusId = '';
      Object.assign(graphView, parseGraphLayout(preferences.read('layout')), { cutoff: null });
    }
    data = view;
    commitQuery();
    byId = new Map(data.rows.map((m) => [m.id, m]));
    rank = null;
    searchVersion++;
    selected.clear();
    draw();
    return true;
  }
  async function refresh() {
    tell('正在读取…');
    try {
      if (await load()) tell('');
    } catch (e) {
      if (!inactive()) tell('读取失败：' + String(e.message || e), true);
    }
  }
  async function searchRelated() {
    if (filter.composing) return;
    if (output.inert) refreshResults();
    const query = search.value.trim();
    if (!query) return search.focus();
    const id = ++searchVersion;
    tell('正在检索…');
    try {
      const res = await ctx.call('search', {
        query,
        includeArchived: ['all', 'archived', 'superseded'].includes(state.value),
        limit: 50,
        ...(kind.value && { kind: kind.value }),
        ...(tier.value && { tier: tier.value }),
        ...(subject.value && { subject: subject.value }),
      });
      if (inactive() || id !== searchVersion) return;
      rank = new Map(res.rows.map((m, i) => [m.id, i]));
      page = 0;
      selected.clear();
      focusId = '';
      draw();
      tell('按相关度展示 · 最多 50 条。修改检索条件后恢复本地筛选。');
    } catch (e) {
      if (!inactive() && id === searchVersion) tell('检索失败：' + String(e.message || e), true);
    }
  }
  async function mutate(action, args, after, ok = '已保存') {
    if (writing || inactive()) return;
    writing = true;
    dialog.inert = true;
    base.setAttribute('aria-busy', 'true');
    tell('正在保存…');
    let committed = false;
    try {
      const result = await ctx.call(action, args);
      committed = true;
      if (inactive()) return;
      close();
      if (!(await load())) return;
      after?.(result);
      tell(result?.duplicate ? '已存在相同记忆，已打开原条目。' : ok);
    } catch (e) {
      if (!inactive())
        tell((committed ? '写入已完成，请刷新查看：' : '未保存：') + String(e.message || e), true);
    } finally {
      writing = false;
      dialog.inert = false;
      base.removeAttribute('aria-busy');
    }
  }
  function rows() {
    const terms = nf(appliedQuery).trim().split(/\s+/).filter(Boolean);
    const matches = data.rows.filter((m) => {
      if (state.value ? state.value !== 'all' && m.status !== state.value : !listed(m)) return false;
      if (
        (kind.value && m.kind !== kind.value) ||
        (tier.value && m.tier !== tier.value) ||
        (subject.value && (m.subject || 'self') !== subject.value)
      )
        return false;
      if (rank) return rank.has(m.id);
      if (!terms.length) return true;
      const str = nf(
        [m.title, m.summary, m.content, m.id, m.mood, subjects[m.subject] || subjects.self, ...m.tags].join(
          ' '
        )
      );
      return terms.every((t) => str.includes(t));
    });
    const key = { recent: 'updatedAt', time: 'occurredAt', strength: 'strength', recall: 'recallCount' }[
      sort.value
    ];
    return matches.sort((a, b) =>
      rank
        ? rank.get(a.id) - rank.get(b.id)
        : Number(b.pinned) - Number(a.pinned) || b[key] - a[key] || b.updatedAt - a.updatedAt
    );
  }
  function draw(backTo) {
    if (backTo !== 'play') graphView.playing = false;
    const previous = removeGraph(backTo === 'timeline' || backTo === 'play');
    output.replaceChildren();
    stats.replaceChildren();
    const list = rows();
    sub.textContent = `${data.rows.length} 条记忆 · ${data.edges.length} 条关联`;
    if (tab !== 'graph') exitGraph(false);
    for (const b of views.children) b.setAttribute('aria-pressed', String(tab === b.dataset.view));
    const totals = [
      ['未归档', data.rows.filter(listed).length, '', ''],
      ['珍贵', data.rows.filter((m) => listed(m) && m.tier === 'precious').length, '', 'precious'],
      ['待确认', data.rows.filter((m) => m.status === 'candidate').length, 'candidate', ''],
      ['已归档', data.rows.filter((m) => m.status === 'archived').length, 'archived', ''],
    ];
    for (const [name, n, k, t] of totals) {
      const x = btn(
        '',
        () => {
          resetFilters();
          state.value = k;
          tier.value = t;
          refreshResults();
        },
        'sl-stat'
      );
      x.append(el('span', '', name), el('strong', '', n));
      x.setAttribute('aria-pressed', String(k === state.value && tier.value === t));
      stats.append(x);
    }
    if (tab === 'graph' && loaded) {
      const current = rowsAt(list, graphView.cutoff);
      graphMount = constellation(
        current,
        data.edges,
        graphView,
        focusId,
        (m) => memoryDetail(m.id),
        (id, restore) => {
          focusId = id;
          draw(restore);
        },
        enterGraph,
        profile?.displayName || profile?.preferredName || '主人',
        showCore,
        saveLayout,
        {
          allRows: list,
          emptyLibrary: !data.rows.length,
          create,
          clear,
          update: (cutoff, source = 'timeline') => {
            graphView.cutoff = cutoff;
            focusId = '';
            draw(source);
          },
        },
        preferences,
        previous
      );
      if (overlay.open) expandMount();
      else output.append(graphMount.graph);
      graphMount.control(backTo)?.focus({ preventScroll: true });
      return;
    }
    if (!list.length) {
      const empty = !data.rows.length;
      output.append(
        block(
          'sl-empty',
          el('h3', 'sl-h', empty ? '还没有记忆' : '没有匹配项'),
          el('p', 'sl-sub', empty ? '从一件值得记住的事开始。' : '试试其他关键词或重置筛选。'),
          btn(empty ? create.textContent : '重置筛选', () => (empty ? create.click() : clear.click()))
        )
      );
      return;
    }
    page = Math.max(0, Math.min(page, Math.ceil(list.length / limit) - 1));
    const current = list.slice(page * limit, (page + 1) * limit);
    const next = btn('下一页', () => {
        page++;
        draw();
      }),
      prev = btn('上一页', () => {
        page--;
        draw();
      });
    next.disabled = (page + 1) * limit >= list.length;
    prev.disabled = !page;
    const pager = block(
      'sl-row',
      el('span', 'sl-sub', `${list.length} 条 · 第 ${page + 1} / ${Math.ceil(list.length / limit)} 页`)
    );
    if (list.length > limit) pager.append(prev, next);
    const tools = block('sl-row sl-resultshead', pager);
    output.append(tools);
    const [all, toggle] = check('本页全选');
    const restore = state.value === 'archived';
    const batch = btn('', () => batchChange(restore));
    const checks = new Map();
    function syncSelection() {
      const count = current.filter((m) => selected.has(m.id)).length;
      toggle.checked = count === current.length;
      toggle.indeterminate = count > 0 && !toggle.checked;
      batch.textContent = (restore ? '恢复' : '归档') + '所选 (' + selected.size + ')';
      batch.disabled = !selected.size;
    }
    toggle.onchange = () => {
      for (const [id, checkbox] of checks) {
        checkbox.checked = toggle.checked;
        if (toggle.checked) selected.add(id);
        else selected.delete(id);
      }
      syncSelection();
    };
    syncSelection();
    tools.append(block('sl-row', all, batch));
    const lines = block('sl-lines');
    output.append(lines);
    for (const m of current) {
      const x = btn('', () => memoryDetail(m.id), 'sl-line');
      x.append(badge(m), el('strong', 'sl-name', memoTitle(m)));
      x.append(
        block(
          'sl-meta',
          el('span', '', fmt(m.occurredAt)),
          el('span', '', m.permanent ? '不衰减' : '强度 ' + pct(m.strength))
        )
      );
      const [label, checkbox] = check('', selected.has(m.id));
      checks.set(m.id, checkbox);
      checkbox.setAttribute('aria-label', '选择 ' + memoTitle(m));
      checkbox.onchange = () => {
        checkbox.checked ? selected.add(m.id) : selected.delete(m.id);
        syncSelection();
      };
      lines.append(block('sl-entry', label, x));
    }
  }
  async function batchChange(restore) {
    const subset = [...selected]
      .map((id) => byId.get(id))
      .filter((m) => m && !m.locked && (m.status === 'archived') === restore);
    if (!subset.length) return tell('所选项已锁定或状态不适用。', true);
    const verb = restore ? '恢复' : '归档';
    if (
      writing ||
      !confirm(
        `确认${verb} ${subset.length} 条？另有 ${selected.size - subset.length} 条锁定或状态不适用，将跳过。`
      )
    )
      return;
    writing = true;
    base.inert = true;
    let done = 0;
    try {
      for (const m of subset) {
        if (inactive()) return;
        await ctx.call(restore ? 'restore' : 'archive', { id: m.id });
        done++;
      }
    } catch (e) {
      tell(`已${verb} ${done} 条，后续操作中止：${e.message}`, true);
    } finally {
      writing = false;
      base.inert = false;
      if (!inactive()) {
        if (done === subset.length) tell(`已${verb} ${done} 条`);
        try {
          await load();
        } catch (e) {
          tell('请刷新查看保存结果：' + e.message, true);
        }
      }
    }
  }
  function confirmDelete(title, message, onDelete, onBack) {
    drawer(
      title,
      el('p', 'sl-text', message),
      block('sl-row sl-footer', btn('取消', onBack), btn('确认删除', onDelete, 'sy-primary sl-primary'))
    );
  }
  function editForm(title, fields, onSave, onBack) {
    const form = el('form', 'sl-form');
    form.append(...fields);
    const submit = btn('保存', null, 'sy-primary sl-primary');
    submit.type = 'submit';
    form.onsubmit = (e) => {
      e.preventDefault();
      try {
        onSave();
      } catch (err) {
        tell(err.message, true);
      }
    };
    form.append(block('sl-row sl-wide sl-footer', btn('取消', onBack), submit));
    drawer(title, form);
  }
  function memoryForm(m, replace = false, initialSubject = 'self') {
    const editing = m && !replace;
    const title = input('text', editing ? m.title : '', '留空时取正文开头'),
      summary = input('textarea', editing ? m.summary : '', '留空时自动摘取'),
      content = input('textarea', editing ? m.content : '', '写下一件值得记住的事…');
    const type = option('类型', kinds, m?.kind || 'experience'),
      tier = option('等级', tiers, m?.tier || 'normal');
    const memorySubject = option('记忆主体', subjects, m?.subject || initialSubject);
    memorySubject.name = 'subject';
    const tags = input('text', m?.tags.join('，'), '用逗号分隔'),
      mood = input('text', editing ? m.mood : ''),
      source = input('text', editing ? m.source : '手动录入'),
      evidence = input('textarea', editing ? m.evidence : '');
    const confidence = input('number', Math.round((editing ? m.confidence : 0.6) * 100));
    confidence.min = 0;
    confidence.max = 100;
    const when = input('datetime-local', localTime(editing ? m.occurredAt : Date.now())),
      until = input('datetime-local', localTime(editing ? m.expiresAt : 0));
    when.step = until.step = '1';
    content.required = true;
    content.rows = 6;
    content.maxLength = 16000;
    title.maxLength = 256;
    summary.maxLength = 1200;
    evidence.maxLength = 2000;
    confidence.required = when.required = true;
    const flags = block('sl-pills sl-checks'),
      guards = new Map();
    for (const [k, v] of Object.entries(protections)) {
      const [l, x] = check(v, m?.[k]);
      guards.set(k, x);
      flags.append(l);
    }
    const body = [
      label('标题', title),
      label('正文 · 必填', content),
      label('摘要', summary),
      label('记忆保护', flags),
      label('依据', evidence),
    ];
    body.forEach((l) => l.classList.add('sl-wide'));
    const fields = [
      body[0],
      label('类型', type),
      label('等级', tier),
      body[1],
      body[2],
      label('记忆主体', memorySubject),
      label('标签', tags),
      label('情绪', mood),
      label('来源', source),
      label('发生时间', when),
      label('到期时间', until),
      label('可信度 (%)', confidence),
      body[4],
      body[3],
    ];
    if (replace)
      fields.unshift(el('p', 'sl-sub sl-wide', '新记忆将替代「' + memoTitle(m) + '」，保留原记录。'));
    editForm(
      replace ? '替代记忆' : m ? '编辑记忆' : '新建记忆',
      fields,
      () => {
        if (!content.value.trim()) throw Error('正文不能为空');
        const payload = {
          ...(m && { id: m.id }),
          title: title.value,
          content: content.value,
          summary: summary.value,
          kind: type.value,
          tier: tier.value,
          subject: memorySubject.value,
          tags: arr(tags.value),
          mood: mood.value,
          source: source.value,
          evidence: evidence.value,
          confidence: confidence.valueAsNumber / 100,
          occurredAt: +new Date(when.value),
          expiresAt: until.value ? +new Date(until.value) : 0,
          ...Object.fromEntries([...guards].map(([key, x]) => [key, x.checked])),
        };
        if (editing)
          for (const k of ['occurredAt', 'expiresAt'])
            if (localTime(payload[k]) === localTime(m[k])) payload[k] = m[k];
        mutate(replace ? 'supersede' : m ? 'update' : 'create', payload, (x) => memoryDetail(x.id));
      },
      m ? () => memoryDetail(m.id) : close
    );
  }
  function memoryDetail(id) {
    const m = byId.get(id);
    if (!m) return;
    const actions = block('sl-row sl-actions'),
      links = block('sl-stack');
    const run = (action, payload = {}, ok) => mutate(action, { id, ...payload }, () => memoryDetail(id), ok);
    const modify = (patch) => run('update', patch);
    actions.append(btn(m.locked ? '解锁' : '锁定', () => modify({ locked: !m.locked })));
    if (!m.locked) {
      actions.prepend(btn('编辑', () => memoryForm(m), 'sy-primary sl-primary'));
      actions.append(
        btn(m.pinned ? '取消置顶' : '置顶', () => modify({ pinned: !m.pinned })),
        btn(m.suppressed ? '允许自动召回' : '禁止自动召回', () => modify({ suppressed: !m.suppressed }))
      );
      if (m.status === 'archived') actions.append(btn('恢复', () => run('restore')));
      else actions.append(btn('归档', () => run('archive')));
      if (listed(m)) {
        if (m.kind === 'commitment' && !m.done) actions.append(btn('标记完成', () => run('complete')));
        if (m.status === 'active') actions.append(btn('替代', () => memoryForm(m, true)));
        const evidence = input('textarea', '', '说明这次确认的新依据');
        evidence.required = true;
        evidence.maxLength = 2000;
        actions.append(
          btn('确认并强化', () =>
            editForm(
              '确认并强化',
              [label('独立确认依据', evidence)],
              () => run('confirm', { evidence: evidence.value }),
              () => memoryDetail(id)
            )
          )
        );
      }
      actions.append(
        btn('永久删除', () => {
          confirmDelete(
            '永久删除记忆',
            `删除「${memoTitle(m)}」及其修订记录和关联？此操作无法撤销。`,
            () => mutate('purge', { id }, null, '已永久删除'),
            () => memoryDetail(id)
          );
        })
      );
    }
    actions.append(
      btn('在星图中定位', () => {
        close();
        resetFilters();
        state.value = 'all';
        tab = 'graph';
        graphView.connected = false;
        graphView.cutoff = null;
        focusId = id;
        draw();
      })
    );
    const info = el('dl', 'sl-data');
    for (const [key, value] of [
      ['发生', fmt(m.occurredAt)],
      ['到期', fmt(m.expiresAt)],
      ['更新', fmt(m.updatedAt)],
      ['强度', m.permanent ? '不衰减' : pct(m.strength)],
      ['最近确认', fmt(m.confirmedAt)],
      ['确认次数', m.confirmCount],
      ['召回次数', m.recallCount],
      ['可信度', pct(m.confidence)],
      ['情绪', m.mood],
      ['来源', m.source],
      ['提供者', m.provider],
      ['依据', m.evidence],
      ['标签', m.tags.join(' · ')],
      ['编号', id],
    ]) {
      if (value !== undefined && value !== '') info.append(el('dt', '', key), el('dd', 'sl-text', value));
    }
    for (const edge of data.edges.filter((e) => e.from === id || e.to === id)) {
      const other = byId.get(edge.from === id ? edge.to : edge.from);
      if (!other) continue;
      const row = block(
        'sl-row',
        btn((edge.from === id ? '→ ' : '← ') + relations[edge.type] + ' · ' + memoTitle(other), () =>
          memoryDetail(other.id)
        )
      );
      if (edge.type !== 'supersedes' && !m.locked && !other.locked)
        row.append(btn('解除', () => mutate('unlink', edge, () => memoryDetail(id), '已解除关联')));
      links.append(row);
    }
    if (!links.childElementCount) links.append(el('p', 'sl-sub', '尚无关联记忆。'));
    if (!m.locked) {
      const choices = data.rows.filter((x) => x.id !== id && !x.locked);
      if (choices.length) {
        const target = option(
          '目标记忆',
          Object.fromEntries(choices.map((x) => [x.id, `${cut(memoTitle(x), 40)} · ${x.id.slice(-5)}`]))
        );
        const type = option(
          '关系类型',
          Object.fromEntries(Object.entries(relations).filter(([k]) => k !== 'supersedes'))
        );
        links.append(
          block(
            'sl-linker',
            type,
            target,
            btn('添加关联', () =>
              mutate('link', { from: id, to: target.value, type: type.value }, () => memoryDetail(id))
            )
          )
        );
      }
    }
    const versions = el('details', 'sl-box');
    versions.append(el('summary', 'sl-h', '修订历史'));
    const seq = drawer(
      '记忆详情',
      badge(m),
      el('h3', 'sl-name', memoTitle(m)),
      el('p', 'sl-text', m.content),
      actions,
      info,
      box('关联记忆', links),
      versions
    );
    versions.ontoggle = async () => {
      if (!versions.open || versions.childElementCount > 1) return;
      const v = block('sl-stack');
      versions.append(v);
      v.textContent = '读取中…';
      try {
        const items = await ctx.call('history', { id });
        if (seq !== dialogSeq || inactive()) return;
        v.replaceChildren();
        if (!items.length) v.textContent = '暂无修订。';
        for (const [index, row] of items.entries()) {
          const item = block(
            'sl-version',
            el('strong', '', row.title),
            el('span', 'sl-sub', fmt(row.updatedAt)),
            el('div', 'sl-text', row.content)
          );
          if (!m.locked)
            item.append(
              btn('还原此版本', () => {
                if (confirm('用这份历史版本替换当前记忆？当前版本仍可在修订历史中查看。'))
                  run('restoreVersion', { index }, '已还原历史版本');
              })
            );
          v.append(item);
        }
      } catch (e) {
        v.textContent = String(e.message || e);
      }
    };
  }
  refresh();
  const dispose = () => {
    stopped = true;
    filter.cancel();
    removeGraph();
    close();
    exitGraph(false);
    base.remove();
  };
  ctx.signal?.addEventListener('abort', dispose, { once: true });
  return { dispose };
}

const ownerFields = [
  ['displayName', '显示名称'],
  ['preferredName', '偏好称呼'],
  ['preferences', '喜好', true],
  ['habits', '习惯', true],
  ['communication', '沟通偏好', true],
  ['boundaries', '边界', true],
  ['importantDates', '重要日期', true],
  ['notes', '备注', true],
];

const avatarSize = 128,
  avatarLimit = 4 * 1024 * 1024,
  avatarPrefix = 'data:image/png;base64,';
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
export function rasterInfo(bytes) {
  const n = bytes.length;
  if (n > avatarLimit) return null;
  if (
    n >= 33 &&
    pngSignature.every((b, i) => bytes[i] === b) &&
    bytes[8] === 0 &&
    bytes[9] === 0 &&
    bytes[10] === 0 &&
    bytes[11] === 13 &&
    bytes[12] === 73 &&
    bytes[13] === 72 &&
    bytes[14] === 68 &&
    bytes[15] === 82
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, n);
    return { mime: 'image/png', width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (n < 4 || bytes[0] !== 255 || bytes[1] !== 216) return null;
  const frames = new Set([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207]);
  let i = 2;
  while (i < n) {
    if (bytes[i++] !== 255) return null;
    while (bytes[i] === 255) i++;
    const marker = bytes[i++];
    if (marker === 218 || marker === 217 || marker === 0 || i + 2 > n) return null;
    if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
    const length = bytes[i] * 256 + bytes[i + 1];
    if (length < 2 || i + length > n) return null;
    if (frames.has(marker))
      return length >= 8
        ? {
            mime: 'image/jpeg',
            width: bytes[i + 5] * 256 + bytes[i + 6],
            height: bytes[i + 3] * 256 + bytes[i + 4],
          }
        : null;
    i += length;
  }
  return null;
}
export function readAvatar(preferences, subject) {
  const value = preferences.read(`avatar.${subject}`);
  if (typeof value !== 'string' || value.length > 120000 || !value.startsWith(avatarPrefix)) return '';
  const binary = value.slice(avatarPrefix.length);
  // Validate canonical 128×128 PNG header and reject any URL syntax or non-image payload.
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(binary) || binary.length % 4 || binary.length < 44) return '';
  try {
    const header = Uint8Array.from(atob(binary.slice(0, 44)), (s) => s.charCodeAt(0)),
      info = rasterInfo(header);
    return info?.mime === 'image/png' && info.width === avatarSize && info.height === avatarSize ? value : '';
  } catch {
    return '';
  }
}
async function encodeAvatar(file) {
  if (!file || file.size > avatarLimit) throw Error('请选择不超过 4 MB 的 PNG 或 JPEG 图片。');
  const bytes = new Uint8Array(await file.arrayBuffer()),
    info = rasterInfo(bytes);
  if (
    !info?.width ||
    !info.height ||
    info.width > 4096 ||
    info.height > 4096 ||
    info.width * info.height > 12000000
  )
    throw Error('仅接受尺寸合适的 PNG 或 JPEG 图片（边长最多 4096 像素，总像素不超过 1200 万）。');
  let image;
  try {
    image = await createImageBitmap(new Blob([bytes], { type: info.mime }));
  } catch {
    throw Error('无法读取这张图片，请尝试其他本地图片。');
  }
  try {
    const canvas = el('canvas');
    canvas.width = canvas.height = avatarSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error('当前面板无法处理图片。');
    const edge = Math.min(image.width, image.height);
    ctx.drawImage(
      image,
      (image.width - edge) / 2,
      (image.height - edge) / 2,
      edge,
      edge,
      0,
      0,
      avatarSize,
      avatarSize
    );
    const result = canvas.toDataURL('image/png');
    if (!result.startsWith(avatarPrefix) || result.length > 120000) throw Error('图片无法转换为本地头像。');
    return result;
  } finally {
    image.close();
  }
}
function avatarEditor(preferences, subject, onChange = () => {}, inactive = () => false) {
  const area = block('sl-avatar'),
    preview = block('sl-avatar-preview'),
    status = el('p', 'sl-sub');
  status.setAttribute('role', 'status');
  const upload = input('file');
  upload.removeAttribute('placeholder');
  upload.accept = 'image/png,image/jpeg,.png,.jpg,.jpeg';
  const clear = btn('移除本地头像', () => {
    const saved = preferences.write(`avatar.${subject}`, null);
    draw();
    onChange();
    status.textContent = saved ? '已移除本地头像。' : '已在当前面板移除头像，未能更新设备存储。';
  });
  const describe = el(
    'p',
    'sl-sub',
    '仅在当前设备和档案显示。请选择本地 PNG 或 JPEG（最多 4 MB），不上传，也不随档案导出。'
  );
  let processing = false;
  function draw() {
    const url = readAvatar(preferences, subject);
    if (url) {
      const img = el('img');
      img.alt = '';
      img.src = url;
      preview.replaceChildren(img);
    } else preview.replaceChildren(el('span', '', subject === 'owner' ? '你' : '我'));
    upload.disabled = processing;
    clear.disabled = processing || !url;
    clear.dataset.avatarDisabled = String(clear.disabled);
    upload.dataset.avatarDisabled = String(upload.disabled);
  }
  upload.onchange = async () => {
    const file = upload.files?.item(0);
    upload.value = '';
    if (!file || processing) return;
    processing = true;
    draw();
    status.textContent = '正在处理本地图片…';
    try {
      const png = await encodeAvatar(file);
      if (inactive() || !area.isConnected) return;
      const saved = preferences.write(`avatar.${subject}`, png);
      onChange();
      status.textContent = saved ? '已保存本地头像。' : '设备存储不可用，头像仅在当前面板显示。';
    } catch (e) {
      if (!inactive()) status.textContent = String(e.message || e);
    } finally {
      processing = false;
      if (!inactive()) draw();
    }
  };
  area.append(
    preview,
    block(
      'sl-avatar-fields',
      el('h4', 'sl-h', subject === 'owner' ? '主人核心头像' : '自身核心头像'),
      describe,
      label('选择本地头像', upload),
      clear,
      status
    )
  );
  draw();
  return area;
}

function ownerDetails(profile) {
  if (!profile) return el('p', 'sl-sub', '档案读取失败，请刷新重试。');
  const details = el('dl', 'sl-owner-values');
  for (const [key, name] of ownerFields) {
    const value = typeof profile[key] === 'string' ? profile[key] : '';
    details.append(
      block(
        'sl-owner-value',
        el('dt', 'sl-sub', name),
        el('dd', value ? 'sl-text' : 'sl-sub', value || '未填写')
      )
    );
  }
  return details;
}
const ownerMemories = (rows) => rows.filter((m) => listed(m) && memorySubject(m) !== 'self');
const personalSource = (m) =>
  !m.sensitive &&
  !m.localOnly &&
  !m.suppressed &&
  !['candidate', 'conflict', 'expired', 'faded'].includes(m.status);
const recentFirst = (a, b) => b.occurredAt - a.occurredAt || b.updatedAt - a.updatedAt;
export function ownerOverview(rows) {
  const memories = ownerMemories(rows);
  return {
    owner: memories.filter((m) => m.subject === 'owner').length,
    shared: memories.filter((m) => m.subject === 'shared').length,
    precious: memories.filter((m) => m.tier === 'precious').length,
    recent: memories
      .filter((m) => m.kind === 'experience' && personalSource(m))
      .sort(recentFirst)
      .slice(0, 5),
  };
}
function ownerActivity(rows, open) {
  if (!rows) return el('p', 'sl-sub', '暂无法读取记忆统计和最近经历。');
  const { owner, shared, precious, recent } = ownerOverview(rows);
  const numbers = block(
    'sl-owner-numbers',
    ...[
      ['主人记忆', owner],
      ['共同记忆', shared],
      ['珍贵记忆', precious],
    ].map(([name, n]) => block('sl-owner-value', el('span', 'sl-sub', name), el('strong', 'sl-name', n)))
  );
  const experiences = block('sl-stack');
  for (const m of recent) {
    const name = memoTitle(m),
      item = open ? btn(name, () => open(m), 'sl-activity-link') : el('strong', 'sl-h', name);
    experiences.append(
      block('sl-owner-recent', item, el('span', 'sl-sub', `${subjects[m.subject]} · ${fmt(m.occurredAt)}`))
    );
  }
  if (!recent.length)
    experiences.append(
      el('p', 'sl-sub', '还没有可在档案中展示的最近经历。可在记忆库建立一条主人记忆或共同经历。')
    );
  return block('sl-stack', box('记忆统计 · 不含已归档或替代', numbers), box('最近经历', experiences));
}

export function mountOwner(ctx) {
  const base = el('section', 'sl-library sl-owner'),
    notice = el('div', 'sl-notice');
  notice.setAttribute('role', 'status');
  const profileCard = el('section', 'sl-owner-card'),
    activityCard = el('section', 'sl-owner-card'),
    sourceCard = el('section', 'sl-owner-card'),
    suggestionCard = el('section', 'sl-owner-card');
  const suggestionHeading = el('h3', 'sl-h', '待审核建议');
  suggestionHeading.tabIndex = -1;
  const refresh = btn('刷新', () => run());
  base.append(
    block('sl-row sl-top', el('h2', 'sl-title', '主人档案'), refresh),
    notice,
    profileCard,
    activityCard,
    sourceCard,
    suggestionCard
  );
  ctx.root.append(base);

  let profile = null,
    suggestions = null,
    rows = null,
    editing = false,
    busy = false,
    stopped = false,
    scope,
    preferences = presentation(),
    sourceDraft = null;
  const inactive = () => stopped || ctx.signal?.aborted;
  const errorText = (e) => String(e?.message || e);
  const ownerValue = (key) => (typeof profile?.[key] === 'string' ? profile[key] : '');
  function tell(message, error = false) {
    notice.textContent = message;
    notice.dataset.error = String(error);
  }
  function controls() {
    refresh.disabled = busy || editing || !!sourceDraft;
    profileCard.inert = !!sourceDraft;
    for (const x of profileCard.querySelectorAll('input, textarea, button'))
      x.disabled = busy || !!sourceDraft || x.dataset.avatarDisabled === 'true';
    for (const x of sourceCard.querySelectorAll('input, textarea, select, button'))
      x.disabled = busy || editing || x.dataset.unavailable === 'true';
    for (const x of suggestionCard.querySelectorAll('button'))
      x.disabled = busy || editing || !!sourceDraft || !profile;
  }
  function profileView() {
    const heading = el('h3', 'sl-h', '档案内容');
    if (!profile) {
      profileCard.replaceChildren(heading, el('p', 'sl-sub', '暂无可显示的档案内容。'));
      return;
    }
    if (editing) {
      const form = el('form', 'sl-form sl-owner-form'),
        fields = [];
      for (const [key, name, multiline] of ownerFields) {
        const x = input(multiline ? 'textarea' : 'text', ownerValue(key));
        x.name = key;
        x.maxLength = 4000;
        if (multiline) x.rows = 3;
        fields.push({ key, x, initial: x.value });
        form.append(label(name, x));
      }
      const save = btn('保存档案', null, 'sy-primary sl-primary');
      save.type = 'submit';
      const cancel = btn('取消', () => {
        editing = false;
        tell('');
        profileView();
        controls();
        profileCard.querySelector('button')?.focus();
      });
      form.append(block('sl-row sl-wide sl-footer', cancel, save));
      form.onsubmit = (e) => {
        e.preventDefault();
        if (busy || inactive()) return;
        const entries = fields
          .filter(({ x, initial }) => x.value !== initial)
          .map(({ key, x }) => [key, x.value]);
        if (!entries.length) {
          editing = false;
          profileView();
          controls();
          tell('档案没有改动。');
          profileCard.querySelector('button')?.focus();
          return;
        }
        run('ownerSave', { patch: Object.fromEntries(entries) }, '已保存档案');
      };
      profileCard.replaceChildren(
        heading,
        el('p', 'sl-sub', '留空并保存可清除对应内容。请先保存或取消，再处理建议。'),
        form
      );
      return;
    }
    const edit = btn(
      '编辑档案',
      () => {
        editing = true;
        tell('');
        profileView();
        controls();
        profileCard.querySelector('input')?.focus();
      },
      'sy-primary sl-primary'
    );
    const configured = ownerFields.some(([key]) => ownerValue(key));
    profileCard.replaceChildren(
      block('sl-row sl-resultshead sl-owner-head', heading, edit),
      avatarEditor(preferences, 'owner', () => {}, inactive),
      ...(configured
        ? []
        : [
            el(
              'p',
              'sl-sub',
              '档案还没有内容。可以先填写一个显示名称，或从记忆库手选一条记录补充；不填写也可使用记忆库。'
            ),
          ]),
      ownerDetails(profile)
    );
  }
  function activityView() {
    activityCard.replaceChildren(ownerActivity(rows));
  }
  let choiceFilter;
  function sourceView() {
    choiceFilter?.cancel();
    sourceCard.replaceChildren(
      el('h3', 'sl-h', '从记忆补充档案'),
      el(
        'p',
        'sl-sub',
        '只在此面板手选一条主人或共同记忆，内容不会自动加入档案。敏感、仅本地、禁止自动召回与不适用的记录不列出。'
      )
    );
    if (!profile || !rows) return sourceCard.append(el('p', 'sl-sub', '需要先读取档案和记忆，刷新后重试。'));
    const choices = ownerMemories(rows).filter(personalSource).sort(recentFirst);
    if (!choices.length)
      return sourceCard.append(
        el('p', 'sl-sub', '暂无可选记忆。可在记忆库新建一条主人记忆或共同经历后再回来。')
      );
    function cancel() {
      sourceDraft = null;
      tell('');
      sourceView();
      controls();
      sourceCard.querySelector('input')?.focus();
    }
    if (sourceDraft?.confirm) {
      const draft = sourceDraft,
        name = ownerFields.find(([key]) => key === draft.field)[1];
      sourceCard.append(
        el(
          'p',
          'sl-text',
          `确认将「${memoTitle(draft.memory)}」的选填内容用于档案字段「${name}」？档案在开启「读取主人档案」权限时可能提供给模型。`
        ),
        block(
          'sl-owner-values',
          block(
            'sl-owner-value',
            el('span', 'sl-sub', '当前内容'),
            el('p', 'sl-text', ownerValue(draft.field) || '未填写')
          ),
          block('sl-owner-value', el('span', 'sl-sub', '将保存的内容'), el('p', 'sl-text', draft.value))
        ),
        block(
          'sl-row sl-footer',
          btn('取消补充', cancel),
          btn('返回修改', () => {
            draft.confirm = false;
            sourceView();
            controls();
            sourceCard.querySelector('textarea')?.focus();
          }),
          btn(
            '确认补充并保存',
            () => run('ownerSave', { patch: { [draft.field]: draft.value } }, '已确认并补充档案', draft),
            'sy-primary sl-primary'
          )
        )
      );
      return;
    }
    if (sourceDraft) {
      const draft = sourceDraft,
        fields = Object.fromEntries(ownerFields.map(([key, name]) => [key, name]));
      const field = option('补充到字段', fields, draft.field),
        text = input('textarea', draft.value);
      text.rows = 5;
      text.maxLength = 4000;
      const existing = el('p', 'sl-sub'),
        updateExisting = () => {
          existing.textContent = `当前内容：${ownerValue(field.value) || '未填写'}`;
        };
      field.onchange = () => {
        draft.field = field.value;
        updateExisting();
      };
      text.oninput = () => {
        draft.value = text.value;
      };
      updateExisting();
      const append = btn('追加到当前内容', () => {
        const prior = ownerValue(draft.field),
          combined = prior + '\n' + text.value;
        if (prior && !text.value.startsWith(prior)) {
          if (combined.length > 4000) return tell('追加后超过 4000 字符，请手动精简。', true);
          text.value = combined;
        }
        draft.value = text.value;
        tell('');
        text.focus();
      });
      sourceCard.append(
        el('p', 'sl-text', `来源：${memoTitle(draft.memory)} · ${fmt(draft.memory.occurredAt)}`),
        label('补充到字段', field),
        existing,
        label('将保存的完整内容', text),
        block(
          'sl-row sl-footer',
          btn('取消补充', cancel),
          append,
          btn(
            '预览并确认',
            () => {
              draft.value = text.value.trim();
              if (!draft.value || draft.value.includes('\0') || draft.value.length > 4000)
                return tell('请填写有效的补充内容（最多 4000 字符）。', true);
              if (draft.value === ownerValue(draft.field)) return tell('这项内容没有变化。', true);
              draft.confirm = true;
              tell('');
              sourceView();
              controls();
              sourceCard.querySelector('button')?.focus();
            },
            'sy-primary sl-primary'
          )
        )
      );
      return;
    }
    const search = input('search', '', '搜索可用记忆（仅本地）'),
      list = block('sl-stack');
    search.setAttribute('aria-label', search.placeholder);
    function showChoices() {
      const query = nf(search.value).trim(),
        matches = choices.filter(
          (m) => !query || nf(`${memoTitle(m)} ${m.summary || ''} ${m.content || ''}`).includes(query)
        );
      list.replaceChildren();
      const choicesSelect = option('选择一条记忆', {
        '': '请选择…',
        ...Object.fromEntries(
          matches.slice(0, 100).map((m) => [m.id, `${cut(memoTitle(m), 36)} · ${fmt(m.occurredAt)}`])
        ),
      });
      const select = btn('使用所选记忆', () => {
        const memory = matches.find((m) => m.id === choicesSelect.value);
        if (!memory || busy || editing) return;
        const defaultField =
          { preference: 'preferences', profile: 'notes', relationship: 'notes' }[memory.kind] || 'notes';
        sourceDraft = {
          memory,
          field: defaultField,
          value: (memory.summary || memory.content || '').slice(0, 3900),
          confirm: false,
          initial: profile,
        };
        tell('');
        sourceView();
        controls();
        sourceCard.querySelector('textarea')?.focus();
      });
      const sync = () => {
        select.dataset.unavailable = String(!choicesSelect.value);
        controls();
      };
      choicesSelect.onchange = sync;
      list.append(label('选择一条记忆', choicesSelect), select);
      if (matches.length > 100)
        list.append(el('p', 'sl-sub', `先显示最近 100 条，共 ${matches.length} 条。可继续输入关键词。`));
      if (!matches.length) list.append(el('p', 'sl-sub', '没有匹配记忆。'));
      sync();
    }
    choiceFilter = localSearch(search, list, showChoices);
    sourceCard.append(search, list);
    showChoices();
  }
  function suggestionView() {
    const head = block('sl-row sl-owner-head', suggestionHeading);
    if (suggestions) head.append(pill(`${suggestions.length} 条`));
    const explanation = el(
      'p',
      'sl-sub',
      '建议不会自动写入档案。采纳会应用该条建议中的所有改动，拒绝不会改动档案。'
    );
    suggestionCard.replaceChildren(head, explanation);
    if (!suggestions?.length) {
      suggestionCard.append(el('p', 'sl-sub', suggestions ? '没有待审核的建议。' : '暂无可显示的建议。'));
      return;
    }
    const list = block('sl-stack');
    suggestionCard.append(list);
    for (const [index, suggestion] of suggestions.entries()) {
      const diff = el('dl', 'sl-owner-diff'),
        changes = ownerFields.filter(([key]) => typeof suggestion.patch?.[key] === 'string');
      for (const [key, name] of changes) {
        const current = ownerValue(key),
          proposed = suggestion.patch[key];
        const values = block(
          'sl-owner-values',
          block(
            'sl-owner-value',
            el('span', 'sl-sub', '当前'),
            el('div', current ? 'sl-text' : 'sl-sub', current || (profile ? '未填写' : '未能读取'))
          ),
          block(
            'sl-owner-value',
            el('span', 'sl-sub', '建议'),
            el('div', proposed ? 'sl-text' : 'sl-sub', proposed || '清空此项')
          )
        );
        const detail = el('dd');
        detail.append(values);
        diff.append(block('sl-owner-change', el('dt', 'sl-h', name), detail));
      }
      const args = { id: suggestion.id },
        reject = btn('拒绝此条', () => run('ownerReject', args, '已拒绝建议'));
      const approve = btn('采纳此条', () => run('ownerApprove', args, '已采纳建议'), 'sy-primary sl-primary');
      const hidden = Object.keys(suggestion.patch || {}).length !== changes.length;
      if (hidden) {
        approve.disabled = true;
        diff.append(el('p', 'sl-sub', '含未展示字段，无法直接采纳，请手动编辑档案。'));
      }
      const item = el('article', 'sl-owner-suggestion');
      item.append(
        block(
          'sl-row sl-owner-head',
          el('h4', 'sl-h', `建议 ${index + 1}`),
          el('span', 'sl-sub', fmt(suggestion.createdAt))
        ),
        changes.length ? diff : el('p', 'sl-sub', '这条建议没有可显示的档案改动。'),
        block('sl-row sl-footer', reject, ...(changes.length ? [approve] : []))
      );
      list.append(item);
    }
  }
  async function run(action, args, success = '', draft) {
    if (busy || inactive() || (editing && action !== 'ownerSave') || (sourceDraft && sourceDraft !== draft))
      return;
    busy = true;
    controls();
    tell(action ? '正在处理…' : '正在读取…');
    let committed = false;
    try {
      if (draft) {
        const [current, library] = await Promise.all([ctx.call('ownerRead', {}), ctx.call('list', {})]);
        if (inactive()) return;
        const nextScope = validScope(library.localScope) ? library.localScope : undefined;
        if (scope !== nextScope) {
          scope = nextScope;
          preferences = presentation(scope);
          rows = library.rows;
          profile = current;
          sourceDraft = null;
          profileView();
          activityView();
          sourceView();
          return tell('当前档案已切换，请重新选择记忆。', true);
        }
        const source = ownerMemories(library.rows).find((m) => m.id === draft.memory.id && personalSource(m));
        if (!source || source.updatedAt !== draft.memory.updatedAt) {
          rows = library.rows;
          profile = current;
          sourceDraft = null;
          profileView();
          activityView();
          sourceView();
          return tell('来源记忆已更新或不可用，请重新选择。', true);
        }
        if (current?.[draft.field] !== draft.initial?.[draft.field]) {
          profile = current;
          draft.initial = current;
          draft.confirm = false;
          profileView();
          sourceView();
          return tell('该字段已在别处更新，请重新比较并确认。', true);
        }
      }
      if (action) {
        await ctx.call(action, args);
        committed = true;
        if (inactive()) return;
        editing = false;
        sourceDraft = null;
      }
      const [record, queue, library] = await Promise.allSettled(
        ['ownerRead', 'ownerSuggestions', 'list'].map(async (method) => ctx.call(method, {}))
      );
      if (inactive()) return;
      profile = record.status === 'fulfilled' ? record.value : null;
      suggestions = queue.status === 'fulfilled' ? queue.value : null;
      rows = library.status === 'fulfilled' ? library.value.rows : null;
      const nextScope =
        library.status === 'fulfilled' && validScope(library.value.localScope)
          ? library.value.localScope
          : undefined;
      if (nextScope !== scope) {
        scope = nextScope;
        preferences = presentation(scope);
      }
      const failures = [
        record.status === 'rejected' && `档案读取失败：${errorText(record.reason)}`,
        queue.status === 'rejected' && `建议读取失败：${errorText(queue.reason)}`,
        library.status === 'rejected' && `记忆读取失败：${errorText(library.reason)}`,
      ].filter(Boolean);
      profileView();
      activityView();
      sourceView();
      suggestionView();
      tell([success, ...failures].filter(Boolean).join('。'), !!failures.length);
    } catch (e) {
      if (!inactive())
        tell(
          (committed ? '改动已提交，请刷新查看：' : action ? '未能完成操作：' : '读取失败：') + errorText(e),
          true
        );
    } finally {
      busy = false;
      if (!inactive()) {
        controls();
        if (draft)
          sourceCard
            .querySelector(sourceDraft?.confirm ? 'button:last-child' : sourceDraft ? 'textarea' : 'input')
            ?.focus({ preventScroll: true });
        else if (action === 'ownerSave')
          profileCard
            .querySelector(editing ? 'button[type="submit"]' : 'button')
            ?.focus({ preventScroll: true });
        else if (action && committed) suggestionHeading.focus({ preventScroll: true });
      }
    }
  }
  run();
  const dispose = () => {
    stopped = true;
    choiceFilter?.cancel();
    base.remove();
  };
  ctx.signal?.addEventListener('abort', dispose, { once: true });
  return { dispose };
}

// A bounded galaxy: local circles circle their own core; shared memories follow
// nested ellipses that enclose both cores. The same orbit seeds draw the static view.
const personalRings = [
  [105, 105],
  [73, 73],
  [134, 134],
  [52, 52],
  [160, 160],
];
const sharedRings = [
  [400, 210],
  [374, 184],
  [425, 225],
  [350, 161],
  [440, 226],
];
export function graphLayout(
  rows,
  edges,
  { focus = '', connected = false, points = new Map(), orbitRows = rows } = {}
) {
  const sid = new Set(rows.map((m) => m.id));
  const graphEdges = edges.filter((e) => sid.has(e.from) && sid.has(e.to));
  const neighbors = new Map();
  for (const { from, to } of graphEdges) {
    if (!neighbors.has(from)) neighbors.set(from, new Set());
    if (!neighbors.has(to)) neighbors.set(to, new Set());
    neighbors.get(from).add(to);
    neighbors.get(to).add(from);
  }
  const near = neighbors.get(focus) || new Set();
  const score = (m) =>
    m.id === focus
      ? 100
      : near.has(m.id)
        ? 50
        : m.pinned
          ? 4
          : m.tier === 'precious'
            ? 3
            : m.tier === 'important'
              ? 2
              : 1;
  const pool = rows.filter((m) => !connected || neighbors.has(m.id));
  const included = pool.sort((a, b) => score(b) - score(a)).slice(0, graphCap);
  const cores = [
    { key: 'self', x: 285, y: 270, radius: 31 },
    { key: 'owner', x: 675, y: 270, radius: 31 },
  ];
  const orbitPool = new Map(included.map((m) => [m.id, m]));
  for (const m of orbitRows) {
    if (orbitPool.size >= graphCap) break;
    orbitPool.set(m.id, m);
  }
  const groups = { self: [], owner: [], shared: [] },
    orbits = new Map();
  for (const m of orbitPool.values()) groups[memorySubject(m)].push(m.id);
  for (const [key, ids] of Object.entries(groups)) {
    if (!ids.length) continue;
    ids.sort();
    const shared = key === 'shared',
      owner = key === 'owner';
    const { x, y } = shared ? { x: graphWidth / 2, y: graphHeight / 2 } : cores[owner ? 1 : 0];
    const rings = shared ? sharedRings : personalRings;
    const perRing = shared ? 9 : 7,
      layers = Math.min(rings.length, Math.ceil(ids.length / perRing));
    const slots = Math.ceil(ids.length / layers),
      period = shared ? 210000 : owner ? 145000 : 132000;
    const tracks = rings.slice(0, layers).map(([rx, ry]) => orbitTrack(x, y, rx, ry, period));
    ids.forEach((id, i) => {
      const phase = i / layers / slots + (shared ? 0.025 : owner ? 0.82 : 0.59);
      orbits.set(id, { phase, track: tracks[i % layers] });
    });
  }
  const nodes = included.map((m) => {
    const key = memorySubject(m),
      orbit = orbits.get(m.id),
      radius = m.tier === 'precious' ? 13 : m.tier === 'important' ? 11 : 8;
    const point = points.get(m.id),
      fixed = storedPoint(point);
    const [x, y] = fixed ? boundNode(...point) : orbitPoint(orbit);
    return { m, key, radius, x, y, fixed, orbit };
  });
  const index = new Map(nodes.map((n) => [n.m.id, n]));
  const possible = graphEdges.filter((e) => index.has(e.from) && index.has(e.to));
  const connections = (
    focus
      ? possible.sort(
          (a, b) => Number(b.from === focus || b.to === focus) - Number(a.from === focus || a.to === focus)
        )
      : possible
  )
    .slice(0, 900)
    .map((e) => ({ ...e, a: index.get(e.from), b: index.get(e.to) }));
  return { cores, nodes, index, connections, poolSize: pool.length, relationCount: possible.length };
}

export function graphHighlight(nodes, connections, active) {
  const ids = new Set(),
    cores = new Set();
  if (!active) return { ids, cores };
  if (active.core) {
    cores.add(active.core);
    for (const n of nodes) if (n.key === active.core || n.key === 'shared') ids.add(n.m.id);
  } else {
    ids.add(active.id);
    for (const e of connections) {
      if (e.from === active.id) ids.add(e.to);
      if (e.to === active.id) ids.add(e.from);
    }
    for (const n of nodes)
      if (ids.has(n.m.id)) {
        if (n.key !== 'owner') cores.add('self');
        if (n.key !== 'self') cores.add('owner');
      }
  }
  return { ids, cores };
}

// Labels are anchored independently of the orbit angles. Collision checks are
// in world coordinates, so a zoom or pan does not reshuffle the captions.
function graphLabels(nodes, cores) {
  const ordered = [...nodes].sort(
    (a, b) =>
      Number(b.emphasis) - Number(a.emphasis) ||
      Number(b.m.pinned ?? false) - Number(a.m.pinned ?? false) ||
      b.radius - a.radius
  );
  const all = [...nodes, ...cores];
  for (const n of all) {
    const size = n.m ? 14 : 17;
    const width = Array.from(n.caption.textContent).reduce(
      (sum, ch) => sum + (/^[\u0020-\u007e]$/.test(ch) ? 0.58 : 1) * size,
      0
    );
    n.captionBox = { left: -width / 2 - 3, right: width / 2 + 3, top: -size - 1, bottom: 5 };
  }
  function measure() {
    for (const n of all) {
      const { caption } = n;
      const box = caption.getBBox();
      if (!(box.width > 0 && box.height > 0)) continue;
      const x = Number(caption.getAttribute('x')),
        y = Number(caption.getAttribute('y'));
      n.captionBox = {
        left: box.x - x - 3,
        right: box.x + box.width - x + 3,
        top: box.y - y - 3,
        bottom: box.y + box.height - y + 3,
      };
    }
  }
  const rectangle = (box, x, y) => ({
    left: x + box.left,
    right: x + box.right,
    top: y + box.top,
    bottom: y + box.bottom,
  });
  const intersects = (a, b, gap) =>
    a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap;
  function paint(position = (n) => n, settle = false) {
    const reserved = cores.map((c) => rectangle(c.captionBox, c.x, c.y + 51));
    const occupied = all.map((n) => {
      const { x, y } = position(n);
      return { n, x, y, r: (n.emphasis ? n.radius + 9 : n.radius + (n.m?.tier === 'precious' ? 4 : 0)) + 3 };
    });
    for (const n of ordered) {
      const { x, y } = position(n),
        b = n.captionBox,
        r = n.radius + (n.emphasis ? 9 : n.m.tier === 'precious' ? 4 : 0) + 6;
      const midY = -(b.top + b.bottom) / 2;
      const down = [0, r - b.top],
        up = [0, -r - b.bottom],
        right = [r - b.left, midY],
        left = [-r - b.right, midY];
      const options = [
        down,
        up,
        right,
        left,
        [right[0] * 0.7, down[1]],
        [left[0] * 0.7, down[1]],
        [right[0] * 0.7, up[1]],
        [left[0] * 0.7, up[1]],
      ];
      const previous = n.labelSlot,
        gap = n.labelVisible ? 1 : 5;
      let next = -1,
        rect;
      function fits(slot) {
        if (slot === undefined || slot < 0) return false;
        const [dx, dy] = options[slot];
        rect = rectangle(b, x + dx, y + dy);
        if (rect.left < 4 || rect.top < 4 || rect.right > graphWidth - 4 || rect.bottom > graphHeight - 4)
          return false;
        if (reserved.some((other) => intersects(rect, other, gap))) return false;
        return !occupied.some((p) => {
          if (p.n === n) return false; // Candidate offsets already clear their own star.
          const dx = Math.max(rect.left - p.x, 0, p.x - rect.right),
            dy = Math.max(rect.top - p.y, 0, p.y - rect.bottom);
          return dx * dx + dy * dy < (p.r + gap) ** 2;
        });
      }
      if (fits(previous)) next = previous;
      else
        for (let i = 0; i < options.length; i++)
          if (i !== previous && fits(i)) {
            next = i;
            break;
          }
      // A hidden caption only returns after a viable position stays open.
      // Brief openings during pass-bys don't make the name flicker on and off.
      if (next < 0) n.labelReady = 0;
      else if (next === n.labelCandidate) n.labelReady = (n.labelReady ?? 0) + 1;
      else n.labelReady = 1;
      n.labelCandidate = next;
      const visible = next >= 0 && (settle || n.labelVisible || n.labelReady >= 12);
      if (visible) {
        reserved.push(rect);
        if (
          previous !== next ||
          n.caption.getAttribute('x') !== String(options[next][0]) ||
          n.caption.getAttribute('y') !== String(options[next][1])
        ) {
          n.caption.setAttribute('x', options[next][0]);
          n.caption.setAttribute('y', options[next][1]);
        }
        n.labelSlot = next;
      }
      if (n.labelVisible !== visible) n.caption.setAttribute('visibility', visible ? 'visible' : 'hidden');
      n.labelVisible = visible;
    }
  }
  return { paint, measure };
}

function constellation(
  rows,
  edges,
  view,
  focus,
  open,
  refocus,
  enterGraph,
  ownerName,
  showCore,
  saveLayout,
  time,
  preferences,
  previous
) {
  const width = graphWidth,
    height = graphHeight;
  const { cores, nodes, index, connections, poolSize, relationCount } = graphLayout(rows, edges, {
    ...view,
    focus,
    orbitRows: time.allRows,
  });
  const graph = block('sl-graph'),
    bar = block('sl-row sl-graphbar'),
    stage = block('sl-stage');
  const legend = block(
    'sl-row sl-legend',
    el('span', '', '○ 普通'),
    el('span', '', '● 重要'),
    el('span', '', '◎ 珍贵'),
    el('span', '', '→ 方向关系'),
    el('span', '', '┄ 归属（不计入记忆关系）')
  );
  const tooltip = el('div', 'sl-tooltip');
  tooltip.hidden = true;
  const counter = el('span', 'sl-sub'),
    layoutStatus = el('span', 'sl-sub sl-layout-status');
  layoutStatus.setAttribute('role', 'status');
  const [connected, checkLinked] = check('仅看有关联的记忆', view.connected);
  checkLinked.onchange = () => {
    view.connected = checkLinked.checked;
    refocus(focus, checkLinked.matches(':focus-visible') ? 'linked' : undefined);
  };
  const svg = (tag, attrs = {}) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const plot = svg('svg', { viewBox: `0 0 ${width} ${height}`, role: 'group', 'aria-label': '记忆星图' }),
    field = svg('g');
  const markerId = 'sl-arrow-' + Math.random().toString(36).slice(2);
  const defs = svg('defs'),
    arrow = svg('marker', {
      id: markerId,
      viewBox: '0 0 10 10',
      refX: 9,
      refY: 5,
      markerWidth: 6,
      markerHeight: 6,
      orient: 'auto',
    });
  arrow.append(svg('path', { d: 'M0 0L10 5L0 10Z', fill: 'currentColor' }));
  defs.append(arrow);
  plot.append(defs, field);
  const links = [];
  for (const a of cores)
    for (const b of nodes) {
      if (b.key !== a.key && b.key !== 'shared') continue;
      const el = svg('line', { class: 'sl-belongs', 'stroke-dasharray': '5 5', stroke: 'currentColor' });
      field.append(el);
      links.push({ a, b, el });
    }
  for (const e of connections) {
    e.el = svg('line', { class: `sl-edge sl-edge-${e.type}` });
    const label = svg('title');
    label.textContent = relations[e.type] || '关联记忆';
    e.el.append(label);
    if (['cause', 'next', 'supersedes'].includes(e.type))
      e.el.setAttribute('marker-end', `url(#${markerId})`);
    field.append(e.el);
  }
  const camera = { scale: view.scale, x: view.x, y: view.y },
    focal = index.get(focus);
  if (focal) Object.assign(camera, { scale: 1, x: width / 2 - focal.x, y: height / 2 - focal.y });
  function project() {
    field.setAttribute('transform', `translate(${camera.x} ${camera.y}) scale(${camera.scale})`);
  }
  function place() {
    for (const n of nodes) n.el.setAttribute('transform', `translate(${n.x} ${n.y})`);
    for (const { el, a, b } of [...links, ...connections]) {
      const d = Math.hypot(b.x - a.x, b.y - a.y) || 1,
        ux = (b.x - a.x) / d,
        uy = (b.y - a.y) / d;
      el.setAttribute('x1', a.x + ux * a.radius);
      el.setAttribute('x2', b.x - ux * (b.radius + 2));
      el.setAttribute('y1', a.y + uy * a.radius);
      el.setAttribute('y2', b.y - uy * (b.radius + 2));
    }
  }
  function reset() {
    Object.assign(camera, { scale: 1, x: 0, y: 0 });
    project();
  }
  function zoom(factor, x = width / 2, y = height / 2) {
    const old = camera.scale;
    camera.scale = clamp(old * factor, 0.35, 5);
    camera.x = x + ((camera.x - x) * camera.scale) / old;
    camera.y = y + ((camera.y - y) * camera.scale) / old;
    project();
  }
  function at(evt) {
    const pt = plot.createSVGPoint();
    pt.x = evt.clientX;
    pt.y = evt.clientY;
    return pt.matrixTransform(plot.getScreenCTM().inverse());
  }
  let drag, click, hovered, focused;
  function highlight() {
    const active = hovered || focused || (focal ? { id: focus } : null);
    const { ids, cores: lit } = graphHighlight(nodes, connections, active);
    function tint(node, on, primary = false) {
      node.classList.toggle('sl-wash', !!active && !on);
      node.classList.toggle('sl-lit', !!active && on);
      node.classList.toggle('sl-emphasis', primary);
    }
    for (const n of nodes) tint(n.el, ids.has(n.m.id), active?.id === n.m.id);
    for (const c of cores) tint(c.el, lit.has(c.key), active?.core === c.key);
    for (const { a, b, el } of links) tint(el, lit.has(a.key) && ids.has(b.m.id));
    for (const e of connections)
      tint(
        e.el,
        active?.core ? ids.has(e.from) && ids.has(e.to) : e.from === active?.id || e.to === active?.id
      );
    const tip = hovered?.tip || focused?.tip;
    tooltip.textContent = tip || '';
    tooltip.hidden = !tip;
  }
  function interaction(node, target) {
    node.onpointerenter = (e) => {
      if (e.pointerType !== 'touch') {
        hovered = target;
        highlight();
      }
    };
    node.onpointerleave = () => {
      if (hovered === target) {
        hovered = null;
        highlight();
      }
    };
    node.onfocus = () => {
      if (node.matches(':focus-visible')) {
        focused = target;
        highlight();
      }
    };
    node.onblur = () => {
      if (focused === target) {
        focused = null;
        highlight();
      }
    };
  }
  for (const n of nodes) {
    const { m, radius } = n,
      special = m.id === focus;
    n.emphasis = special;
    const node = (n.el = svg('g', {
      class: 'sl-node',
      tabindex: 0,
      role: 'button',
      'aria-label': memoTitle(m),
    }));
    if (special) node.append(svg('circle', { r: radius + 9, class: 'sl-halo' }));
    if (m.tier === 'precious') node.append(svg('circle', { r: radius + 4 }));
    const shape = svg('circle', { r: radius });
    if (m.tier === 'important') shape.classList.add('sl-solid');
    if (!listed(m)) shape.setAttribute('stroke-dasharray', '3 3');
    if (m.status === 'fuzzy' || m.status === 'faded') shape.setAttribute('opacity', '.55');
    node.append(shape);
    const caption = (n.caption = svg('text', { class: 'sl-caption' }));
    caption.textContent = (m.pinned ? '★ ' : '') + cut(memoTitle(m), nodes.length > 24 ? 6 : 11);
    node.append(caption);
    interaction(node, {
      id: m.id,
      tip: (
        `${subjects[n.key]} · ${kinds[m.kind] || '记忆'} · ${memoTitle(m)}\n` +
        cut(m.sensitive ? '敏感内容 · 点击查看' : m.summary, 96)
      ).trim(),
    });
    node.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.shiftKey ? refocus(m.id, 'node') : open(m);
      }
    };
    node.onpointerdown = (e) => begin(e, n);
    field.append(node);
  }
  for (const c of cores) {
    const self = c.key === 'self',
      name = self ? '自己' : ownerName,
      desc = self ? '自身记忆与共同经历' : '主人档案 · ' + name;
    const g = (c.el = svg('g', {
      class: `sl-node sl-core sl-core-${c.key}`,
      role: 'button',
      tabindex: 0,
      transform: `translate(${c.x} ${c.y})`,
      'aria-label': desc,
    }));
    const text = (c.caption = svg('text', { class: 'sl-caption', y: 51 }));
    text.textContent = cut(name, 10);
    const icon = svg('text', { class: 'sl-core-symbol', y: 8 });
    icon.textContent = self ? '我' : '你';
    g.append(
      svg('circle', { r: c.radius, class: 'sl-core-rim' }),
      svg('circle', { r: 25, class: 'sl-core-disc' }),
      icon
    );
    const avatar = readAvatar(preferences, c.key);
    if (avatar) {
      const clip = svg('clipPath', { id: `${markerId}-${c.key}` });
      clip.append(svg('circle', { r: 24 }));
      defs.append(clip);
      g.append(
        svg('image', {
          x: -24,
          y: -24,
          width: 48,
          height: 48,
          href: avatar,
          'clip-path': `url(#${markerId}-${c.key})`,
          'pointer-events': 'none',
        })
      );
    }
    g.append(text);
    interaction(g, { core: c.key, tip: desc });
    g.onpointerdown = (e) => e.stopPropagation();
    g.onclick = () => showCore(c.key, rows);
    g.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        showCore(c.key, rows);
      }
    };
    field.append(g);
  }
  const captions = graphLabels(nodes, cores);
  function begin(e, node) {
    if (e.button !== 0 || drag) return;
    e.stopPropagation();
    const { x, y } = node ? motion.position(node) : camera;
    drag = {
      node,
      pointer: e.pointerId,
      from: at(e),
      x,
      y,
      base: node && [node.x, node.y, node.fixed],
      moved: false,
    };
    plot.setPointerCapture(e.pointerId);
  }
  plot.onpointerdown = (e) => begin(e, null);
  plot.onpointermove = (e) => {
    if (!drag || drag.pointer !== e.pointerId) return;
    const p = at(e),
      dx = p.x - drag.from.x,
      dy = p.y - drag.from.y;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    if (drag.node) {
      const node = drag.node;
      let [x, y] = boundNode(drag.x + dx / camera.scale, drag.y + dy / camera.scale);
      for (const c of cores) {
        const ox = x - c.x,
          oy = y - c.y,
          d = Math.hypot(ox, oy),
          minDistance = c.radius + node.radius + 5;
        if (d < minDistance) {
          x = c.x + (d ? ox / d : 1) * minDistance;
          y = c.y + (d ? oy / d : 0) * minDistance;
        }
      }
      [node.x, node.y, node.fixed] = [x, y, true];
      motion.refresh();
    } else {
      camera.x = drag.x + dx;
      camera.y = drag.y + dy;
      project();
    }
  };
  plot.onpointerup = (e) => {
    if (!drag || drag.pointer !== e.pointerId) return;
    const { node, moved } = drag;
    drag = null;
    if (moved && node) {
      node.x = Math.round(node.x);
      node.y = Math.round(node.y);
      motion.refresh(true);
      view.points.delete(node.m.id);
      view.points.set(node.m.id, [node.x, node.y]);
      if (view.points.size > 1200) view.points.delete(view.points.keys().next().value);
      layoutStatus.textContent = saveLayout() ? '节点位置已保存在此设备。' : '节点位置仅在当前面板保留。';
    } else if (node) {
      if (click?.node === node) {
        clearTimeout(click.timeout);
        click = null;
        refocus(node.m.id);
      } else {
        clearTimeout(click?.timeout);
        click = {
          node,
          timeout: setTimeout(() => {
            click = null;
            open(node.m);
          }, 280),
        };
      }
    }
  };
  plot.onpointercancel = plot.onlostpointercapture = (e) => {
    if (!drag || drag.pointer !== e.pointerId) return;
    if (drag.node) {
      [drag.node.x, drag.node.y, drag.node.fixed] = drag.base;
      motion.refresh(true);
    } else {
      camera.x = drag.x;
      camera.y = drag.y;
      project();
    }
    drag = null;
  };
  plot.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const p = at(e);
      zoom(e.deltaY < 0 ? 1.14 : 1 / 1.14, p.x, p.y);
    },
    { passive: false }
  );
  const full = btn('全屏', enterGraph);
  full.setAttribute('aria-haspopup', 'dialog');
  const save = btn('保存视角', () => {
    Object.assign(view, {
      scale: camera.scale,
      x: clamp(camera.x, -width * 5, width),
      y: clamp(camera.y, -height * 5, height),
    });
    layoutStatus.textContent = saveLayout() ? '视角已保存在此设备。' : '视角仅在当前面板保留。';
  });
  const clear = btn('重置', () => {
    if (view.points.size && !confirm('清除已保存的节点位置和视角，恢复默认布局？')) return;
    reset();
    Object.assign(view, camera);
    saveLayout(true);
    refocus('');
  });
  clear.title = '清除已保存的节点位置和视角';
  bar.append(
    counter,
    connected,
    btn('−', () => zoom(0.8)),
    btn('＋', () => zoom(1.25)),
    btn('居中', reset),
    save,
    clear,
    full
  );
  counter.textContent = `${nodes.length} / ${poolSize} 条记忆 · ${connections.length}${relationCount > connections.length ? ` / ${relationCount}` : ''} 条关系`;
  stage.append(plot, tooltip);
  const marks =
      view.cutoff === null
        ? graphTimeMarks(time.allRows)
        : graphTimeMarks([...time.allRows, { occurredAt: view.cutoff }]),
    timeline = input('range');
  timeline.min = 0;
  timeline.max = marks.length;
  timeline.step = 1;
  timeline.setAttribute('aria-label', '按发生时间回看');
  timeline.disabled = !marks.length;
  const markIndex = marks.findIndex((n) => n >= view.cutoff);
  timeline.value =
    view.cutoff === null ? marks.length : markIndex < 0 ? Math.max(0, marks.length - 1) : markIndex;
  const value = el('span', 'sl-sub', view.cutoff === null ? '全部时间' : `截至 ${fmt(view.cutoff)}`);
  timeline.setAttribute('aria-valuetext', value.textContent);
  timeline.oninput = () => {
    const next = marks[Number(timeline.value)];
    value.textContent = next === undefined ? '全部时间' : `截至 ${fmt(next)}`;
    timeline.setAttribute('aria-valuetext', value.textContent);
  };
  timeline.onchange = () => time.update(marks[Number(timeline.value)] ?? null);
  const timelineBar = block(
    'sl-row sl-timeline',
    el('span', 'sl-h', '时间回看'),
    timeline,
    value,
    btn('回到全部时间', () => time.update(null))
  );
  timelineBar.lastElementChild.disabled = view.cutoff === null;
  let playback;
  const pause = () => {
    clearTimeout(playback);
    view.playing = false;
    play.textContent = '播放回看';
  };
  const advance = () => {
    if (document.hidden || !graph.isConnected || !view.playing) return pause();
    const next = view.cutoff === null ? 0 : Number(timeline.value) + 1;
    view.playing = next < marks.length;
    time.update(marks[next] ?? null, 'play');
  };
  const play = btn(view.playing ? '暂停回看' : '播放回看', () => {
    if (view.playing) return pause();
    view.playing = true;
    advance();
  });
  play.disabled = !marks.length;
  timelineBar.append(play);
  if (view.playing) playback = setTimeout(advance, 1600);
  const stopOnInput = (e) => {
    if (view.playing && !play.contains(e.target)) pause();
  };
  graph.addEventListener('pointerdown', stopOnInput, true);
  graph.addEventListener('keydown', stopOnInput, true);
  document.addEventListener('visibilitychange', pause);
  timelineBar.append(
    el('p', 'sl-sub', '按当前记忆的发生时间累积展示，不恢复旧内容或关系。无发生时间的记忆只在全部时间显示。')
  );
  const guidance =
    !nodes.length &&
    block(
      'sl-graph-guide',
      el(
        'strong',
        'sl-h',
        time.emptyLibrary ? '从第一颗星开始' : view.connected ? '没有匹配的关联' : '此视图没有匹配的记忆'
      ),
      el(
        'p',
        'sl-sub',
        time.emptyLibrary
          ? '「自己」与「主人」是两颗核心星，记忆会按主体在周围出现。'
          : view.connected
            ? '取消「仅看有关联的记忆」可查看未建立关系的星点。'
            : '试试重置筛选或回到全部时间。'
      ),
      ...(time.emptyLibrary
        ? [btn('创建第一条记忆', () => time.create.click(), 'sy-primary sl-primary')]
        : view.connected
          ? [
              btn('显示未关联记忆', () => {
                checkLinked.checked = false;
                checkLinked.onchange();
              }),
            ]
          : view.cutoff !== null
            ? []
            : [btn('重置筛选', () => time.clear.click())])
    );
  graph.append(
    bar,
    stage,
    timelineBar,
    ...(guidance ? [guidance] : []),
    legend,
    block(
      'sl-graph-note',
      el(
        'div',
        'sl-sub',
        '个人记忆围绕自己的核心，共同记忆围绕两颗核心。悬停暂停；滚轮缩放，拖动平移或固定星点。单击打开详情，双击或 Shift+Enter 聚焦关联。最多显示 200 个节点。'
      ),
      layoutStatus
    )
  );
  place();
  captions.paint(undefined, true);
  project();
  highlight();
  const motion = mountMotion({
    graph,
    bar,
    plot,
    field,
    nodes,
    cores,
    links,
    connections,
    place,
    paintLabels: captions.paint,
    scope: preferences,
    dragging: () => !!drag,
    previous,
  });
  const measureCaptions = () => {
    if (plot.isConnected) {
      captions.measure();
      captions.paint(motion.position, true);
    }
  };
  queueMicrotask(measureCaptions);
  document.fonts?.ready.then(measureCaptions);
  const control = (key) =>
    key === 'play'
      ? play
      : key === 'timeline'
        ? timeline
        : key === 'linked'
          ? checkLinked
          : key === 'node'
            ? focal?.el
            : undefined;
  return {
    graph,
    bar,
    full,
    control,
    dispose: (transition = false) => {
      clearTimeout(playback);
      document.removeEventListener('visibilitychange', pause);
      clearTimeout(click?.timeout);
      return motion(transition);
    },
  };
}
