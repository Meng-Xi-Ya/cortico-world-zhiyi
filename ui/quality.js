import { el, wrap, hint, button, formatBeijingTime } from './dom.js';
import { subjects as subject, tiers, states as status, kinds, protections, relations as relation } from './labels.js';
import { memoryDrawer } from './library-controls.js';
import { backfillActions, detailHeader, detailHistory, detailInfo, eventPreview, sourceText } from './memory-detail.js';
import { trustLabel } from '../src/trust.js';

const groups = [
  ['duplicates', '疑似重复', '归并仅用于同主体、同类型的重复记忆。跨主体的同一件事请使用「同事件聚合」。'],
  ['conflicts', '矛盾与待核实', '明确标记与本地猜测分开显示；时间变化、不同场景都可能解释差异。'],
  ['attribution', '主体归属', '可能有说话人或归属混淆，请结合证据核对。不会自动更改归属。'],
  ['sources', '来源与证据', '缺少标注或证据摘录不等于信息失实；可在记忆库补充。'],
];
const time = (ts) => {
  const value = formatBeijingTime(ts, '');
  return value ? `${value}（北京时间）` : '未标注';
};
const anchors = (m) =>
  [m.id, subject[m.subject], kinds[m.kind], tiers[m.tier], status[m.status]].filter(Boolean).join(' · ');
const name = (m) => m.title || m.id;
const candidateLabel = { same: '疑似同一事件', related: '建议关联', next: '建议后续（从早到晚）' };
const candidateLimit = 5;

function record(m, label) {
  const plain = (title, value) => {
    const p = el('p', '', value || '未填写');
    p.style.whiteSpace = 'pre-wrap';
    return wrap('sa-row', el('strong', '', title), p);
  };
  const flags = Object.entries(protections)
    .filter(([key]) => m[key])
    .map(([, label]) => label);
  return wrap(
    'sa-list',
    el('strong', '', `${label} · ${name(m)}`),
    hint(anchors(m)),
    hint(
      `发生 ${time(m.occurredAt)}${m.expiresAt ? ' · 到期 ' + time(m.expiresAt) : ''} · ${trustLabel(m)}`
    ),
    hint(
      `保护：${flags.join('、') || '无'}${m.kind === 'commitment' ? ' · ' + (m.done ? '已完成' : '未完成') : ''}`
    ),
    hint(`标签：${m.tags?.join('、') || '无'}`),
    plain('正文', m.content),
    plain('摘要', m.summary),
    plain('来源', sourceText(m)),
    plain('来源渠道', m.provider),
    plain('证据摘录', m.evidence),
    plain('最近一次确认依据', m.lastEvidence)
  );
}

export function mountQuality(ctx) {
  const page = el('section', 'sa-page'),
    head = el('header', 'sa-head'),
    feedback = el('div', 'sa-status');
  const overview = el('dl', 'sa-stats'),
    coverage = hint(''),
    reviewRows = el('div', 'sa-list'),
    history = el('div', 'sa-list'),
    candidates = el('div', 'sa-list'),
    candidateRows = el('div', 'sa-list'),
    linkReceipt = el('div', 'sa-list');
  const sections = new Map();
  let dead = false,
    busy = false,
    full = false,
    historyOffset = 0,
    queueDirty = false;
  const inactive = () => dead || ctx.signal?.aborted;
  const detail = memoryDrawer(inactive);
  feedback.setAttribute('role', 'status');
  feedback.hidden = true;
  function tell(text = '', error = false) {
    if (!inactive()) {
      feedback.hidden = !text;
      feedback.textContent = text;
      feedback.dataset.error = String(error);
    }
  }
  async function task(fn) {
    if (busy || inactive()) return;
    busy = true;
    page.setAttribute('aria-busy', 'true');
    tell('正在处理…');
    try {
      const message = await fn();
      tell(message);
    } catch (e) {
      tell(e?.message || '操作未完成，请刷新重试。', true);
    } finally {
      busy = false;
      page.removeAttribute('aria-busy');
    }
  }
  function card(title, description, list) {
    const heading = el('h3', '', title);
    const box = el('section', 'sy-card');
    box.append(wrap('sa-title', heading), wrap('sa-body', hint(description), list));
    page.append(box);
    return heading;
  }
  function refresh(complete) {
    void task(async () => {
      tell(complete ? '正在完整扫描，请稍候…' : '正在快速检查…');
      await load(0, complete);
      return '本地检查已更新。';
    });
  }
  head.append(
    wrap('', el('h2', '', '记忆质量'), hint('本地规则只提供线索，不调用模型或外部服务，不自动删改。')),
    wrap('sa-bar', button('快速检查', () => refresh(false)), button('完整扫描', () => refresh(true), true))
  );
  page.append(head, feedback, overview, coverage);
  const readQueue = button('读取待整理清单', () => void task(loadReviewQueue));
  card('待整理清单', '每组最多列出 20 项。可直接查看原文；未核实的补记可在详情中纠正或确认，并查看修订历史。',
    wrap('sa-list', wrap('sa-bar', readQueue), reviewRows));
  const findCandidates = button('查找候选关联', () => void task(() => loadCandidates()), true);
  candidates.append(
    wrap('sa-bar', findCandidates),
    candidateRows,
    linkReceipt
  );
  card(
    '候选关联',
    '跨记忆主体和类型查找线索，使用本地文本与已有向量，不请求外部服务或自动修改。主题相同不等于同一事件。' +
    '普通关联只连接条目；已关联的同事件也可从记忆详情发起聚合。主体为「主人」的记忆不是主人档案字段。',
    candidates
  );
  for (const [key, label, note] of groups) {
    const list = el('div', 'sa-list'),
      title = card(label, note, list);
    sections.set(key, { list, title, label });
  }
  card(
    '归并记录与撤销',
    '可撤销本库中仍匹配的归并。备份包含记忆、原有关系和版本，不包含本面板的撤销流水。',
    history
  );
  page.append(detail.dialog);
  ctx.root.append(page);

  detail.dialog.onclose = () => {
    if (!queueDirty || inactive()) return;
    queueDirty = false;
    readQueue.focus({ preventScroll: true });
    void task(loadReviewQueue);
  };

  async function loadReviewQueue() {
    const openGroups = new Set([...reviewRows.querySelectorAll('details[open]')].map((item) => item.dataset.group));
    reviewRows.replaceChildren(hint('正在读取待整理清单…'));
    try {
      const groups = await ctx.call('reviewQueue', {});
      if (inactive()) return;
      reviewRows.replaceChildren(...groups.map((group) => {
        const details = el('details', 'sa-row');
        details.dataset.group = group.label;
        details.open = openGroups.has(group.label) || group.label === '待确认与冲突' && group.count > 0;
        details.append(el('summary', '', `${group.label} · ${group.count}`));
        if (group.scanned != null) {
          details.append(hint(`已检查 ${group.scanned} 条活跃或模糊记忆。`));
          if (group.nearScanned < group.scanned)
            details.append(hint(`近似比较覆盖 ${group.nearScanned} 条，可使用上方「完整扫描」检查其余条目。`));
          else if (group.truncated) details.append(hint('可在「完整扫描」结果中翻页查看疑似重复。'));
        }
        if (group.count > group.items.length)
          details.append(hint(`仅显示前 ${group.items.length} 项。`));
        for (const row of group.items) {
          const item = wrap('sa-row', el('strong', '', row.title || row.id), hint(row.id));
          const ids = row.from && row.to ? [row.from, row.to] : [row.id];
          const actions = ids.filter((id) => /^M[a-f0-9]{16}$/.test(id)).map((id, index) => {
            const open = button(ids.length === 1 ? '查看记忆详情' : `查看条目 ${index + 1}`, () =>
              void task(async () => {
                const m = await ctx.call('qualityInspect', { id });
                if (!inactive() && m) reviewDetail(m);
              }));
            return open;
          });
          item.append(wrap('sa-bar', ...actions));
          details.append(item);
        }
        if (!group.count) details.append(hint('暂无待处理事项。'));
        return details;
      }));
      if (!groups.length) reviewRows.append(hint('暂无待处理事项。'));
    } catch (error) {
      if (!inactive()) reviewRows.replaceChildren(hint('未能读取待整理清单，请重试。'));
      throw error;
    }
  }

  function reviewDetail(m) {
    const { dialog, show, tell: tellDetail, editForm, confirmAction, isCurrent } = detail;
    const back = () => reviewDetail(m);
    const actions = backfillActions(m, {
      editForm, confirmAction, mutate, back, updated: reviewDetail, checkUpdatedAt: true,
    });
    const history = detailHistory(ctx, m, () => isCurrent(seq));
    const seq = show('记忆详情', ...detailHeader(m), wrap('sl-row', ...actions), detailInfo(m), history);
    async function mutate(action, args, after, message) {
      if (dialog.inert || inactive()) return;
      const trigger = document.activeElement;
      dialog.inert = true;
      dialog.setAttribute('aria-busy', 'true');
      try {
        const next = await ctx.call(action, args);
        if (inactive()) return;
        queueDirty = true;
        after(next);
        tellDetail(message);
      } catch (error) {
        if (!inactive()) tellDetail(error.message || '未保存，请重试。', true);
      } finally {
        dialog.inert = false;
        dialog.removeAttribute('aria-busy');
        if (!inactive()) {
          const focus = dialog.contains(trigger) ? trigger : dialog.querySelector('button');
          focus?.focus({ preventScroll: true });
        }
      }
    }
  }

  async function loadCandidates(offset = 0, snapshot) {
    let data;
    try {
      data = await ctx.call('relationCandidates', { offset, snapshot, limit: candidateLimit });
    } catch (error) {
      if (!inactive()) candidateRows.replaceChildren(hint('请重新查找候选关联。'));
      throw error;
    }
    if (inactive()) return;
    const { items, total, next, semanticCount } = data;
    const move = (target) => void task(() => loadCandidates(target, data.snapshot));
    const nav = wrap('sa-bar');
    if (offset) nav.append(button('上一页候选关联', () => move(Math.max(0, offset - candidateLimit))));
    if (items.length) nav.append(hint(`第 ${offset + 1}～${offset + items.length} 对，共 ${total} 对`));
    if (next != null) nav.append(button('下一页候选关联', () => move(next)));
    candidateRows.replaceChildren(hint(semanticCount
      ? `本地文本结合已有向量 · ${semanticCount} 条记忆有可用语义向量。`
      : '仅使用本地文本 · 没有可用的同模型语义向量。'));
    if (items.length) candidateRows.append(nav, ...items.map(drawCandidate));
    else candidateRows.append(hint('本次未发现候选关联。'));
  }

  async function candidateChanged(message) {
    if (inactive()) return;
    candidateRows.replaceChildren(hint('候选关联已失效，正在重新查找…'));
    try {
      await loadCandidates();
    } catch {
      if (!inactive()) candidateRows.replaceChildren(hint('未能更新候选。请重新查找。'));
      return message + ' 请重新查找候选。';
    }
    return message;
  }

  function drawCandidate(item) {
    const { from, to, type, reasons, fromTitle, toTitle } = item;
    const details = el('details', 'sa-row'), panel = el('div', 'sa-body');
    const pair = { from, to };
    const controls = wrap('sa-bar');
    const preview = button(type === 'same' ? '预览同事件聚合' : '查看候选原文', () => void task(async () => {
      const action = type === 'same' ? 'eventDetails' : 'qualityInspect';
      const ids = [from, to];
      const data = await Promise.all(ids.map((id) => ctx.call(action, { id })));
      if (inactive()) return;
      const docs = type === 'same' ? data.map((event, i) => event.items.find((m) => m.id === ids[i])) : data;
      if (docs.some((m) => !m)) throw Error('候选条目已变更，请重新查找。');
      const groups = new Set(type === 'same' ? data.filter((event) => event.items.length > 1).map((event) => event.id) : []);
      drawPreview(...docs, (id) => groups.has(id));
      panel.querySelector('button')?.focus();
    }), type === 'same');
    const ignore = button('忽略这一对', () => {
      question('之后的候选扫描将跳过这一对；这不会删除记忆或改变已有关系。', '确认忽略', async () => {
        await ctx.call('ignoreRelation', pair);
        const message = await candidateChanged('已忽略这一对。');
        if (!inactive()) findCandidates.focus({ preventScroll: true });
        return message;
      });
    });
    ignore.title = '仅从后续候选中隐藏这一对；不会删除或更改记忆。';
    controls.append(preview);
    if (type === 'related' || type === 'next') {
      const label = type === 'next' ? '建立后续' : '建立关联';
      controls.append(button(label, () => question(
        type === 'next' ? `确认建立 ${from} → ${to} 的后续关系，不改正文？` : '确认建立关联，不改正文？',
        '确认' + label,
        async () => {
          const edge = await ctx.call('link', { ...pair, type, requireNew: true });
          const message = await candidateChanged('已' + label + '。');
          if (!inactive()) drawLinkReceipt(edge, { ...pair, type });
          return message;
        }
      ), true));
    }
    controls.append(ignore);
    const arrow = type === 'next' ? ' → ' : ' ↔ ';
    details.append(
      el('summary', '', `${candidateLabel[type]} · ${fromTitle || from}${arrow}${toTitle || to}`),
      hint(`${from}${arrow}${to}`),
      el('strong', '', '为什么推荐这对？'),
      ...(reasons.length ? [el('ul', 'sa-reasons')] : [hint('本次未提供具体理由，请先核对原文。')]),
      hint('这些理由只提示两条可能有关，不代表任何一条已被证实。'),
      controls,
      panel
    );
    details.querySelector('.sa-reasons')?.append(...reasons.map((reason) => el('li', '', reason)));
    return details;

    function reset() {
      panel.replaceChildren();
      controls.hidden = false;
      preview.focus();
    }
    function question(message, label, run) {
      controls.hidden = true;
      const cancel = button('取消', reset);
      panel.replaceChildren(wrap('sa-confirm', el('span', '', message), cancel,
        button(label, () => void task(run), true)));
      cancel.focus();
    }
    function drawPreview(main, child, hasChildren) {
      controls.hidden = true;
      if (type !== 'same') {
        panel.replaceChildren(wrap('sa-grid', record(main, '条目 1'), record(child, '条目 2')),
          wrap('sa-bar', button('收起候选原文', reset)));
        return;
      }
      const preview = eventPreview(main, child, {
        hasChildren,
        back: reset,
        merge: (args) => void task(async () => {
          await ctx.call('mergeEvent', args);
          return candidateChanged('已聚合，可在记忆详情中展开原文或撤销。');
        }),
      });
      preview.cancel.textContent = '收起候选原文';
      panel.replaceChildren(preview.panel);
    }
  }

  function drawLinkReceipt(edge, pair) {
    const receipt = wrap('sa-bar', hint(`已建立${relation[pair.type]}：${pair.from} → ${pair.to}`));
    if (edge?.version != null) {
      receipt.append(button('撤销本次关联', () => void task(async () => {
        await ctx.call('unlink', { ...pair, version: edge.version });
        if (!inactive()) receipt.replaceChildren(hint(`已撤销：${pair.from} → ${pair.to}`));
        return candidateChanged('已撤销本次关联。');
      })));
    }
    linkReceipt.prepend(receipt);
  }

  function drawFinding(group, item) {
    const d = el('details', 'sa-row'),
      panel = el('div', 'sa-body');
    const caption = item.rows.map(name).join(' ↔ ');
    d.append(
      el('summary', '', `${item.score ? item.score + '% · ' : ''}${caption}`),
      hint(group === 'conflicts' ? (item.explicit ? '已有标记 · ' : '疑似 · ') + item.reason : item.reason)
    );
    if (item.expected)
      d.append(hint(`当前：${subject[item.rows[0].subject]} · 建议核对：${subject[item.expected]}`));
    for (const m of item.rows) d.append(hint(`${anchors(m)} · 来源：${sourceText(m)}`));
    if (item.blocked) d.append(hint(item.blocked));
    let controls;
    function reset() {
      panel.replaceChildren();
      controls.hidden = false;
      controls.firstElementChild.focus();
    }
    const inspect = button(
      '查看正文和来源',
      () =>
        void task(async () => {
          const docs = await Promise.all(item.rows.map((m) => ctx.call('qualityInspect', { id: m.id })));
          if (inactive()) return;
          panel.replaceChildren(
            wrap(docs.length > 1 ? 'sa-grid' : 'sa-body', ...docs.map((m, i) => record(m, `条目 ${i + 1}`))),
            wrap('sa-bar', button('收起正文', reset), ...mergeButtons())
          );
          controls.hidden = true;
          panel.querySelector('button').focus();
        })
    );
    const mergeButtons = () =>
      group === 'duplicates' && !item.blocked
        ? [button('预览归并', () => void task(() => openPreview(item.rows[0].id, item.rows[1].id)), true)]
        : [];
    controls = wrap('sa-bar', inspect, ...mergeButtons());
    d.append(controls, panel);
    return d;

    async function openPreview(keepId, duplicateId) {
      const p = await ctx.call('qualityPreview', { keepId, duplicateId });
      if (inactive()) return;
      const match = el(
        'p',
        'sa-note',
        `相似度 ${p.score}%（不代表可信度）。不拼接或改写正文；重复条目将标为「已替代」，可在归并记录中撤销。请核对两条原文。`
      );
      const edges = el('details', 'sa-row');
      edges.append(el('summary', '', `保留 ${p.edgeCount} 条原有关联，新增 1 条替代关系`));
      edges.append(hint(`新增：${p.adds.from} → ${p.adds.to}（替代）`));
      for (const e of p.edges) edges.append(hint(`${e.from} → ${e.to}（${relation[e.type] ?? e.type}）`));
      if (p.edgeCount > p.edges.length)
        edges.append(hint(`仅预览前 ${p.edges.length} 条；其余原关系同样保留。`));
      const cancel = button('取消归并', reset);
      const swap = button('交换主条目', () => void task(() => openPreview(duplicateId, keepId)));
      const confirm = button(
        '确认归并',
        () =>
          void task(async () => {
            await ctx.call('qualityMerge', { token: p.token, confirm: true });
            if (inactive()) return;
            panel.replaceChildren(hint('已归并；可在归并记录中撤销。'));
            try {
              await load(0);
            } catch {
              throw Error('已归并，但列表未能更新。请刷新查看归并记录。');
            }
            return '已归并：原正文与原有关系均保留。';
          }),
        true
      );
      controls.hidden = true;
      panel.replaceChildren(
        match,
        wrap('sa-grid', record(p.keep, '保留为主条目'), record(p.duplicate, '退为历史的原条目')),
        edges,
        wrap('sa-bar', cancel, swap, confirm)
      );
      cancel.focus();
    }
  }
  function renderReport(r) {
    const stat = (key, value) => {
      const d = wrap('sa-stat', el('dt', '', key), el('dd', '', value));
      return d;
    };
    overview.replaceChildren(
      stat('已检查', r.scanned),
      ...groups.map(([key, label]) => stat(label, r.totals[key]))
    );
    const remaining = r.scanned - r.nearScanned;
    const range = r.complete
      ? `近似比较已覆盖全部 ${r.nearScanned} 条。`
      : `近似比较仅覆盖最近入库的 ${r.nearScanned} 条，还有 ${remaining} 条未做近似比较。可选择「完整扫描」。`;
    coverage.textContent = `已核对 ${r.scanned} 条未归档且未被替代的记忆，包括全文一致性、主体、来源和冲突。${range}相似度仅供参考。`;
    for (const [key, section] of sections) {
      const items = r[key],
        count = r.totals[key];
      section.title.textContent = `${section.label} · ${count}`;
      section.list.replaceChildren(...items.map((item) => drawFinding(key, item)));
      if (!count) section.list.append(hint('本次检查范围内未发现这类线索。'));
      else if (key === 'duplicates' && (r.offset || r.next !== null)) {
        const move = (offset) => void task(() => load(historyOffset, full, offset, r.snapshot));
        const nav = wrap('sa-bar');
        if (r.offset) nav.append(button('上一页疑似重复', () => move(Math.max(0, r.offset - r.pageSize))));
        nav.append(hint(`第 ${r.offset + 1}～${r.offset + items.length} 对，共 ${count} 对`));
        if (r.next !== null) nav.append(button('下一页疑似重复', () => move(r.next)));
        section.list.prepend(nav);
      } else if (count > items.length) section.list.append(hint(`展示前 ${items.length} 条。`));
    }
  }
  function drawHistory(data, offset) {
    historyOffset = offset;
    history.replaceChildren();
    if (!data.items.length) history.append(hint('暂无归并记录。'));
    for (const row of data.items) {
      const line = wrap(
        'sa-row',
        el('strong', '', `${name(row.keep)} ← ${name(row.duplicate)}`),
        hint(`${time(row.mergedAt)} · ${row.keep.id} ← ${row.duplicate.id}`)
      );
      if (row.restoredAt) line.append(hint(`已撤销 · ${time(row.restoredAt)}`));
      else if (row.blocked) line.append(hint(row.blocked));
      else {
        const begin = button('撤销归并', () => {
          begin.hidden = true;
          ask.hidden = false;
          cancel.focus();
        });
        const cancel = button('取消', () => {
          ask.hidden = true;
          begin.hidden = false;
          begin.focus();
        });
        const yes = button(
          '确认撤销归并',
          () =>
            void task(async () => {
              await ctx.call('qualityRestore', { id: row.id, confirm: true });
              if (inactive()) return;
              ask.replaceChildren(hint('归并已撤销。'));
              try {
                await load(historyOffset);
              } catch {
                throw Error('已撤销，但列表未能更新。请刷新查看。');
              }
              return '归并已撤销，原条目已退出替代状态。';
            }),
          true
        );
        const ask = wrap(
          'sa-confirm',
          el('span', '', '撤销将恢复原条目，并移除本次新增的替代关系（如仍存在）；不修改主条目。'),
          cancel,
          yes
        );
        ask.hidden = true;
        line.append(wrap('sa-bar', begin, ask));
      }
      history.append(line);
    }
    if (offset || data.next !== null)
      history.append(
        wrap(
          'sa-bar',
          ...(offset
            ? [button('上一页归并记录', () => void task(() => loadHistory(Math.max(0, offset - 25))))]
            : []),
          ...(data.next !== null
            ? [button('下一页归并记录', () => void task(() => loadHistory(data.next)))]
            : [])
        )
      );
  }
  async function loadHistory(offset) {
    const data = await ctx.call('qualityHistory', { offset });
    if (!inactive()) drawHistory(data, offset);
  }
  async function load(offset, complete = full, pairOffset = 0, snapshot) {
    const [r, log] = await Promise.all([
      ctx.call('qualityScan', { full: complete, offset: pairOffset, snapshot, cooperative: true }),
      ctx.call('qualityHistory', { offset }),
    ]);
    if (!inactive()) {
      if (pairOffset && !r.duplicates.length) return load(offset, complete);
      full = complete;
      renderReport(r);
      drawHistory(log, offset);
    }
  }
  function dispose() {
    if (dead) return;
    dead = true;
    ctx.signal?.removeEventListener('abort', dispose);
    detail.close();
    page.remove();
  }
  ctx.signal?.addEventListener('abort', dispose, { once: true });
  if (ctx.signal?.aborted) dispose();
  else void task(() => load(0));
  return { dispose };
}
