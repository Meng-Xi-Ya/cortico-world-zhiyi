import { avatarEditor } from './avatar.js';
import { constellation } from './constellation.js';
import { beijingFieldValue, el, parseBeijingField, wrap as block } from './dom.js';
import { memorySubject, parseGraphLayout, rowsAt } from './graph-layout.js';
import { kinds, subjects, tiers, states, protections } from './labels.js';
import { btn, box, check, input, label, memoryDrawer, option } from './library-controls.js';
import { localSearch, normalizeSearchText, presentation, validScope } from './library-shared.js';
import { organization } from './organize.js';
import {
  createLibraryDetail, badge, cut, listed, memoTitle, occurred, pct, sourceText, unverified,
} from './memory-detail.js';
import { ownerActivity, ownerDetails, recentExperiences, recentRows } from './owner.js';

export { rasterInfo, readAvatar } from './avatar.js';
export { graphHighlight, graphLayout, graphTimeMarks, parseGraphLayout, rowsAt } from './graph-layout.js';
export { mountOwner, ownerOverview } from './owner.js';

const viewNames = { graph: '星图', list: '列表' };
const limit = 24;
const arr = (s) => [
  ...new Set(
    s
      .split(/[,，、\n]/)
      .map((x) => x.trim())
      .filter(Boolean)
  ),
];

export function mountLibrary(ctx) {
  const base = el('section', 'sl-library');
  ctx.root.append(base);
  let data = { rows: [], edges: [] },
    byId = new Map(),
    eventChildren = new Map();
  let stopped = false,
    request = 0,
    searchVersion = 0,
    writing = false,
    page = 0,
    tab = 'graph',
    focusId = '',
    rank = null,
    uncertainHits = [];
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
  const detail = memoryDrawer(inactive);
  const { dialog, close, show: drawer, editForm, confirmAction, isCurrent } = detail;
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
  notice.setAttribute('role', 'status');
  const title = el('h2', 'sl-title', '记忆库');
  const create = btn('＋ 新建记忆', () => memoryForm(), 'sy-primary sl-primary');
  const organize = organization(ctx, inactive);
  top.append(
    block('sl-head', title, sub),
    block(
      'sl-row',
      views,
      btn('刷新', () => refresh()),
      block('sl-row sl-library-actions', create, organize.trigger)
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
  base.append(top, stats, toolbar, notice, output, overlay, dialog, organize.dialog);
  const recentCard = el('section', 'sl-owner-card');
  base.append(recentCard);
  const resetFilters = () => {
    filter.cancel();
    appliedQuery = '';
    for (const x of [search, kind, tier, subject, state]) x.value = '';
    sort.value = 'recent';
    rank = null;
    uncertainHits = [];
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
    uncertainHits = [];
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
    if (dialog.open) return detail.tell(message, isError);
    notice.textContent = message;
    notice.dataset.error = String(isError);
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
        pad: graphView.pad || 0,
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
    recentCard.replaceChildren(recentExperiences(recentRows(data.rows), m => memoryDetail(m.id)));
    commitQuery();
    byId = new Map(data.rows.map((m) => [m.id, m]));
    eventChildren = new Map();
    for (const m of data.rows) {
      if (!m.eventRoot || !byId.has(m.eventRoot)) continue;
      if (!eventChildren.has(m.eventRoot)) eventChildren.set(m.eventRoot, []);
      eventChildren.get(m.eventRoot).push(m);
    }
    rank = null;
    uncertainHits = [];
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
      uncertainHits = (res.uncertain ?? []).flatMap(({ id }) => {
        const row = byId.get(id);
        return row && unverified(row) && (!state.value || state.value === 'all' || state.value === 'candidate')
          ? [row] : [];
      });
      const unverifiedIds = new Set(uncertainHits.map((m) => m.id));
      rank = new Map(res.rows.flatMap((m, i) => unverifiedIds.has(m.id) ? [] : [[m.id, i]]));
      page = 0;
      selected.clear();
      focusId = '';
      draw();
      tell('按相关度展示 · 最多 50 条，另列相关的未核实补记。修改检索条件后恢复本地筛选。');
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
      const closedSeq = detail.revision;
      if (!(await load()) || !isCurrent(closedSeq)) return;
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
    const terms = normalizeSearchText(appliedQuery).trim().split(/\s+/).filter(Boolean);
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
      const str = normalizeSearchText(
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
    // Removing the old SVG can temporarily collapse the host's scroll range.
    const offsets = [];
    if (graphMount && tab === 'graph' && ['timeline', 'play', 'reset'].includes(backTo)) {
      for (let el = graphMount.graph.parentElement; el; el = el.parentElement) {
        if (el.scrollTop) offsets.push([el, el.scrollTop]);
      }
    }
    if (backTo !== 'play') graphView.playing = false;
    const previous = removeGraph(backTo === 'timeline' || backTo === 'play');
    output.replaceChildren();
    stats.replaceChildren();
    let list = rows();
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
    if (uncertainHits.length) {
      const matches = uncertainHits.map((m) => btn('', () => memoryDetail(m.id), 'sl-line'));
      matches.forEach((button, i) => {
        const m = uncertainHits[i];
        button.append(badge(m), el('strong', 'sl-name', memoTitle(m)), listSource(m));
      });
      output.append(box('相关但未核实的补记', el('p', 'sl-sub', '这些印象未经确认，不视为已核实的记忆。'),
        block('sl-lines', ...matches)));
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
          dialog,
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
      for (const [el, top] of offsets) el.scrollTop = top;
      return;
    }
    const matching = new Set(list.map((m) => m.id));
    const grouped = new Map();
    if (!rank) {
      for (const m of list) {
        const children = eventChildren.get(m.id)?.filter((child) => matching.has(child.id));
        if (children?.length) grouped.set(m.id, children);
      }
      list = list.filter((m) => !m.eventRoot || !grouped.has(m.eventRoot));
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
      const when = occurred(m);
      x.append(badge(m), el('strong', 'sl-name', memoTitle(m)));
      x.append(
        block(
          'sl-meta',
          el('span', '', when === '未知' ? '发生未知' : when),
          el('span', '', m.permanent ? '不衰减' : '强度 ' + pct(m.strength)),
          listSource(m)
        )
      );
      const [label, checkbox] = check('', selected.has(m.id));
      checks.set(m.id, checkbox);
      checkbox.setAttribute('aria-label', '选择 ' + memoTitle(m));
      checkbox.onchange = () => {
        checkbox.checked ? selected.add(m.id) : selected.delete(m.id);
        syncSelection();
      };
      const children = grouped.get(m.id);
      if (children?.length) {
        const event = el('details', 'sl-box');
        const members = block('sl-stack');
        event.append(el('summary', 'sl-h', `展开同事件子条 · ${children.length} 条`), members);
        for (const child of children) {
          const item = btn('', () => memoryDetail(child.id), 'sl-line');
          item.append(badge(child), el('strong', 'sl-name', memoTitle(child)), listSource(child));
          members.append(item);
        }
        lines.append(block('sl-entry', label, block('sl-stack sl-event-list', x, event)));
      } else lines.append(block('sl-entry', label, x));
    }
  }
  function listSource(m) {
    return el('span', 'sl-sub sl-list-source', '来源：' + cut(sourceText(m), 38));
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
    const when = input('datetime-local', beijingFieldValue(editing ? m.occurredAt : Date.now(), true));
    const until = input('datetime-local', beijingFieldValue(editing ? m.expiresAt : 0, true));
    when.step = until.step = '1';
    // Capture the browser-normalized values (it may omit :00). A text-only edit keeps the full timestamps.
    const originalWhen = when.value;
    const originalUntil = until.value;
    content.required = true;
    content.rows = 6;
    content.maxLength = 16000;
    title.maxLength = 256;
    summary.maxLength = 1200;
    evidence.maxLength = 2000;
    confidence.required = true;
    when.required = !editing || Boolean(originalWhen);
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
      label('发生时间（北京时间）', when),
      label('到期时间（北京时间）', until),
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
          occurredAt: editing && when.value === originalWhen ? m.occurredAt : parseBeijingField(when.value, true),
          expiresAt: editing && until.value === originalUntil ? m.expiresAt
            : until.value ? parseBeijingField(until.value, true) : 0,
          ...Object.fromEntries([...guards].map(([key, x]) => [key, x.checked])),
        };
        mutate(replace ? 'supersede' : m ? 'update' : 'create', payload, (x) => memoryDetail(x.id));
      },
      m ? () => memoryDetail(m.id) : close
    );
  }
  const memoryDetail = createLibraryDetail(ctx, {
    lookup: (id) => byId.get(id), view: () => data, hasChildren: (id) => eventChildren.has(id),
    drawer, isCurrent, mutate,
    confirmAction, editForm, confirmDelete, memoryForm,
    locate(id) {
      close();
      resetFilters();
      state.value = 'all';
      tab = 'graph';
      graphView.connected = false;
      graphView.cutoff = null;
      focusId = id;
      draw();
    },
  });
  refresh();
  const dispose = () => {
    stopped = true;
    filter.cancel();
    organize.dispose();
    removeGraph();
    close();
    exitGraph(false);
    base.remove();
  };
  ctx.signal?.addEventListener('abort', dispose, { once: true });
  return { dispose };
}
