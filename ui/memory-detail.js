import { el, wrap as block, formatBeijingTime, beijingFieldValue, parseBeijingField,
  reminderState, reminderReason } from './dom.js';
import { kinds, subjects, tiers, states, relations, protections } from './labels.js';
import { btn, box, input, label, option, pill } from './library-controls.js';
import { isUnverifiedBackfill, trustLabel } from '../src/trust.js';

export const pct = (n) => `${Math.round((n ?? 0) * 100)}%`;
export function fmt(ms) {
  const time = formatBeijingTime(ms, '', 'minutes');
  return time ? `${time}（北京时间）` : '—';
}
export const cut = (s, n) => {
  const a = Array.from(s || '');
  return a.length > n ? a.slice(0, n).join('') + '…' : a.join('');
};
export const unverified = (m) => m.status === 'candidate' && isUnverifiedBackfill(m);
const historical = (m) => m.historicalEntry === true || m.backfill === true;
export const occurred = (m) => historical(m) && !m.occurredAt ? '未知' : fmt(m.occurredAt);
export function badge(m) {
  return block(
    'sl-pills',
    pill(subjects[m.subject] || subjects.self),
    pill(kinds[m.kind] || '记忆'),
    pill(tiers[m.tier], m.tier === 'precious'),
    ...(m.status === 'active' ? [] : [pill(states[m.status])]),
    pill(trustLabel(m), isUnverifiedBackfill(m) || m.status === 'conflict'),
    ...(m.eventRoot ? [pill(m.eventRelation === 'conflict' ? '事件子条 · 说法有矛盾' : '事件子条')] : []),
    ...(m.done ? [pill('已完成')] : []),
    ...Object.entries(protections)
      .filter(([k]) => m[k])
      .map(([, s]) => pill(s))
  );
}
export function memoTitle(m) {
  return m.title || m.summary || cut(m.content, 38) || '无标题';
}
export function listed(m) {
  return m.status !== 'archived' && m.status !== 'superseded';
}

export function sourceText(m) {
  return m.source?.trim() || '未标注';
}

export function detailInfo(m, extended = true) {
  const info = el('dl', 'sl-data');
  for (const [key, value] of [
    ['发生', occurred(m)],
    ['录入', historical(m) ? fmt(m.createdAt) : ''],
    ...(extended ? [
      ['到期', fmt(m.expiresAt)],
      ['更新', fmt(m.updatedAt)],
      ['强度', m.permanent ? '不衰减' : pct(m.strength)],
      ['最近确认', fmt(m.confirmedAt)],
      ['确认次数', m.confirmCount],
      ['召回次数', m.recallCount],
      ['情绪', m.mood],
    ] : []),
    ['来源', sourceText(m)],
    ['来源渠道', m.provider || '未标注'],
    ['证据摘录', m.evidence || '未记录'],
    ['最近一次确认依据', m.lastEvidence || '未记录'],
    ['可信度评分（不代表已确认）', Number.isFinite(m.confidence) ? pct(m.confidence) : '未记录'],
    ['标签', m.tags?.join(' · ')],
    ['编号', m.id],
  ]) {
    if (value != null && value !== '') info.append(el('dt', '', key), el('dd', 'sl-text', value));
  }
  return info;
}

export function detailHeader(m) {
  return [badge(m), el('h3', 'sl-name', memoTitle(m)),
    ...(isUnverifiedBackfill(m) ? [el('p', 'sl-sub', '没有可核实的原话，这只是补记的印象。')] : []),
    el('p', 'sl-text', m.content)];
}

export function detailHistory(ctx, m, current, restore) {
  const versions = el('details', 'sl-box');
  versions.append(el('summary', 'sl-h', '修订历史'));
  loadDetail(ctx, versions, 'history', { id: m.id }, current, (items) => {
    const body = block('sl-stack');
    if (!items.length) body.textContent = '暂无修订。';
    for (const [index, row] of items.entries()) {
      const item = block('sl-version',
        el('strong', '', row.title), el('span', 'sl-sub', fmt(row.updatedAt)), el('div', 'sl-text', row.content));
      if (restore && !m.locked) {
        item.append(btn('还原此版本', () => {
          if (confirm('用这份历史版本替换当前记忆？当前版本仍可在修订历史中查看。')) restore(index);
        }));
      }
      body.append(item);
    }
    return body;
  });
  return versions;
}

function loadDetail(ctx, details, action, args, current, drawContent) {
  let loaded = false;
  const body = block('sl-stack');
  details.append(body);
  async function read() {
    if (loaded || !current()) return;
    loaded = true;
    body.replaceChildren(el('p', 'sl-sub', '读取中…'));
    try {
      const data = await ctx.call(action, args);
      if (current()) body.replaceChildren(drawContent(data));
    } catch (error) {
      if (!current()) return;
      loaded = false;
      body.replaceChildren(el('p', 'sl-sub', error.message || error), btn('重新读取', read));
    }
  }
  details.ontoggle = () => {
    if (details.open) void read();
  };
}

export function backfillActions(m, { editForm, confirmAction, mutate, back, updated = back, checkUpdatedAt = false }) {
  if (m.locked || !unverified(m)) return [];
  return [
    btn('纠正补记', correctBackfill, 'sy-primary sl-primary'),
    btn('确认补记', () => confirmAction(
      '补记为正式记忆', '只有你已核实当前说法时才应确认，它将不再标为未核实。原说法仍可在修订历史查看。',
      () => mutate('confirmBackfill', { id: m.id, expectedUpdatedAt: m.updatedAt }, updated, '补记已确认为正式记忆。'),
      back
    )),
  ];
  function correctBackfill() {
    const title = input('text', m.title), content = input('textarea', m.content);
    const when = input('datetime-local', beijingFieldValue(m.occurredAt));
    title.maxLength = 256;
    content.maxLength = 16000;
    content.rows = 6;
    content.required = true;
    const body = label('正文 · 必填', content);
    body.classList.add('sl-wide');
    editForm('纠正补记', [
      el('p', 'sl-sub sl-wide', '修改后仍是未核实补记，原说法会保留在修订历史中。'),
      label('标题', title),
      label('发生时间（北京时间，留空表示未知）', when),
      body,
    ], () => {
      if (!content.value.trim()) throw Error('正文不能为空');
      const occurredAt = when.value === beijingFieldValue(m.occurredAt) ? m.occurredAt
        : when.value ? parseBeijingField(when.value) : 0;
      const args = { id: m.id, title: title.value, content: content.value, occurredAt };
      if (checkUpdatedAt) args.expectedUpdatedAt = m.updatedAt;
      void mutate('update', args, updated, '补记已纠正，仍待确认。');
    }, back);
  }
}

export const eventHelp = '确认是同一件事时可聚合，允许跨记忆主体、类型；各条原文、来源和可信度独立保留，可撤销。';
const eventAvailable = (m) => ['active', 'fuzzy', 'conflict'].includes(m.status) || unverified(m);
function eventBlock(left, right, hasChildren) {
  if (left.locked || right.locked) return '条目已锁定；需先解锁才能聚合。';
  if (left.eventRoot || right.eventRoot) return '已有同事件子条归属；如要重新聚合，请先撤销原归属。';
  if (!eventAvailable(left) || !eventAvailable(right)) return '当前记忆状态不可聚合。';
  if (hasChildren(left.id) && hasChildren(right.id)) return '两条均为事件主条，不能直接互为子条。';
  return '';
}

export function eventPreview(left, right, { back, merge, hasChildren = () => false }) {
  const panel = block('sl-stack');
  const relation = option('事件子条与主条的关系', { supplement: '补充细节', conflict: '说法有矛盾（并列原文）' });
  const cancel = btn('返回详情', back);
  if (hasChildren(right.id)) [left, right] = [right, left];
  function preview() {
    const originals = block('sl-event-preview', ...[left, right].map((m, i) =>
      block('sl-version', el('strong', '', `${i ? '子条' : '主条'}候选 · ${memoTitle(m)}`),
        badge(m), el('p', 'sl-text', m.content), detailInfo(m, false))));
    const controls = block('sl-row', cancel);
    const blocked = eventBlock(left, right, hasChildren);
    let swap;
    if (!blocked) {
      if (!hasChildren(left.id)) {
        swap = btn('交换主条和子条', () => {
          [left, right] = [right, left];
          preview()?.focus();
        });
        controls.append(swap);
      }
      controls.append(relation, btn('确认同事件聚合', () => merge({ id: left.id, to: right.id, relation: relation.value }),
        'sy-primary sl-primary'));
    }
    panel.replaceChildren(el('p', 'sl-sub', [eventHelp, blocked].filter(Boolean).join(' ')), originals, controls);
    return swap;
  }
  preview();
  return { panel, cancel };
}

export function createLibraryDetail(ctx, {
  lookup, view, hasChildren, drawer, isCurrent, mutate, confirmAction, editForm,
  confirmDelete, memoryForm, locate,
}) {
  function memoryDetail(id, expandReminder = false, focusLink) {
    const m = lookup(id);
    if (!m) return;
    const actions = block('sl-row sl-actions'),
      links = block('sl-stack');
    const run = (action, payload = {}, ok) => mutate(action, { id, ...payload }, () => memoryDetail(id), ok);
    const modify = (patch) => run('update', patch);
    actions.append(btn(m.locked ? '解锁' : '锁定', () => modify({ locked: !m.locked })));
    if (!m.locked) {
      if (unverified(m)) {
        const [correct, confirmBackfill] = backfillActions(m, {
          editForm, confirmAction, mutate, back: () => memoryDetail(id),
        });
        actions.prepend(correct);
        actions.append(confirmBackfill);
      } else {
        actions.prepend(btn('编辑', () => memoryForm(m), 'sy-primary sl-primary'));
        actions.append(btn(m.pinned ? '取消置顶' : '置顶', () => modify({ pinned: !m.pinned })));
      }
      actions.append(
        btn(m.suppressed ? '允许自动召回' : '禁止自动召回', () => modify({ suppressed: !m.suppressed }))
      );
      if (m.status === 'archived') actions.append(btn('恢复', () => run('restore')));
      else actions.append(btn('归档', () => run('archive')));
      if (listed(m)) {
        if (m.kind === 'commitment' && !m.done && !unverified(m)) {
          actions.append(btn('标记完成', () => run('complete')),
            btn('取消约定', () => confirmAction('取消约定', '这会归档约定并停止关联提醒，不是仅取消提醒。',
              () => run('cancel', {}, '已取消约定。'), () => memoryDetail(id))));
        }
        if (m.status === 'active') actions.append(btn('替代', () => memoryForm(m, true)));
        if (!unverified(m)) {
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
    actions.append(btn('在星图中定位', () => locate(id)));
    const previewed = new Set();
    let focusPreview;
    for (const edge of view().edges.filter((e) => e.from === id || e.to === id)) {
      const other = lookup(edge.from === id ? edge.to : edge.from);
      if (!other) continue;
      const row = block(
        'sl-row',
        btn((edge.from === id ? '→ ' : '← ') + relations[edge.type] + ' · ' + memoTitle(other), () =>
          memoryDetail(other.id)
        )
      );
      if (edge.jobId && edge.reason) row.append(el('span', 'sl-sub', `整理连线 · ${edge.reason}`));
      if (edge.type !== 'supersedes' && !m.locked && !other.locked)
        row.append(btn('解除', () => mutate('unlink', edge, () => memoryDetail(id), '已解除关联')));
      if (edge.type !== 'supersedes' && !previewed.has(other.id)) {
        previewed.add(other.id);
        const sameGroup = (m.eventRoot || id) === (other.eventRoot || other.id);
        const blocked = eventBlock(m, other, hasChildren);
        if (sameGroup) row.append(el('span', 'sl-sub', '已在同一事件中'));
        else if (blocked) row.append(el('span', 'sl-sub', blocked));
        else {
          const previewButton = btn('预览同事件聚合', () => {
            const preview = eventPreview(m, other, {
              hasChildren, back: () => memoryDetail(id, false, other.id),
              merge: (args) => mutate('mergeEvent', args, () => memoryDetail(id),
                '已聚合，可展开同事件原文或撤销。原有关联不变。'),
            });
            drawer('同事件聚合预览', preview.panel);
            preview.cancel.focus();
          });
          if (focusLink === other.id) focusPreview = previewButton;
          row.append(previewButton);
        }
      }
      links.append(row);
    }
    if (!links.childElementCount) links.append(el('p', 'sl-sub', '尚无关联记忆。'));
    if (!m.locked) {
      const choices = view().rows.filter((x) => x.id !== id && !x.locked);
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
              mutate('link', { from: id, to: target.value, type: type.value, requireNewEdge: true },
                () => memoryDetail(id), '已添加关联。')
            )
          )
        );
      }
    }
    const current = () => isCurrent(seq);
    const versions = detailHistory(ctx, m, current, (index) => run('restoreVersion', { index }, '已还原历史版本'));
    const events = m.eventRoot || hasChildren(id) ? el('details', 'sl-box') : null;
    events?.append(el('summary', 'sl-h', '展开同事件原文'));
    const reminder = m.kind === 'commitment' && !unverified(m) ? el('details', 'sl-box') : null;
    reminder?.append(el('summary', 'sl-h', '会话提醒与截止时间'));
    const seq = drawer(
      '记忆详情',
      ...detailHeader(m),
      actions,
      detailInfo(m),
      ...[events, reminder].filter(Boolean),
      box('关联记忆', el('p', 'sl-sub', '普通关联只连接条目，不改正文。' + eventHelp), links),
      versions
    );
    focusPreview?.focus();
    if (events) loadDetail(ctx, events, 'eventDetails', { id }, current, (report) => drawEvent(report, id));
    if (reminder) {
      loadDetail(ctx, reminder, 'reminderStatus', { id }, current, (report) => drawReminder(report, m));
      reminder.open = expandReminder;
    }
  }
  function drawEvent(report, id) {
    const note = el('p', 'sl-sub', '各条的原文、主体、可信度独立保留；矛盾说法并列展示。');
    const rows = block('sl-stack', note);
    const main = report.items.find((item) => item.id === report.id);
    if (report.items.length < 2) note.textContent = '这项同事件聚合已不存在，请刷新记忆库。';
    for (const item of report.items) {
      const root = item.id === report.id;
      const role = root ? '事件主条' : item.eventRelation === 'conflict' ? '子条 · 说法有矛盾' : '子条 · 补充细节';
      const row = block('sl-version',
        el('strong', '', `${role} · ${memoTitle(item)}`),
        badge(item),
        el('p', 'sl-sub', `${item.id} · 发生 ${occurred(item)} · 来源：${sourceText(item)}`),
        el('p', 'sl-text', item.content)
      );
      if (item.id !== id) row.append(btn('查看条目详情', () => memoryDetail(item.id)));
      if (!root && item.eventVersion && !item.locked && !main?.locked) {
        row.append(btn('撤销同事件聚合', () => confirmAction(
          '撤销同事件聚合', `将「${memoTitle(item)}」从此事件移出。各条原文和其他关联不变。`,
          () => mutate('unmergeEvent', { id: report.id, to: item.id, version: item.eventVersion },
            () => memoryDetail(id), '已撤销同事件聚合。'),
          () => memoryDetail(id)
        )));
      }
      rows.append(row);
    }
    return rows;
  }
  function drawReminder(report, m) {
    const rows = block('sl-stack',
      el('p', 'sl-sub', '按北京时间设置单次会话提醒。入队或会话渲染不代表主人已收到。'),
      el('p', 'sl-text', `提醒状态：${reminderState(report.status)}`),
      el('p', 'sl-text', `提醒：${formatBeijingTime(report.remindAt, '未设置')}`),
      el('p', 'sl-text', `截止：${formatBeijingTime(report.dueAt, '未设置')}`)
    );
    if (report.reason) rows.append(el('p', 'sl-sub', reminderReason(report.reason)));
    if (!report.enabled) rows.append(el('p', 'sl-sub', '请先在「系统设置」开启会话约定提醒。'));
    const controls = block('sl-row');
    const eligible = ['active', 'fuzzy'].includes(m.status) && !m.done && !m.locked && !m.backfill &&
      !m.sensitive && !m.localOnly && !m.suppressed && (!m.expiresAt || m.expiresAt > Date.now());
    const exists = !['none', 'cancelled'].includes(report.status);
    if (report.enabled && eligible) {
      controls.append(btn(exists ? '修改提醒与截止时间' : '设置提醒', () => reminderForm(m, report), 'sy-primary'));
      if (exists) controls.append(btn('稍后提醒', () => reminderForm(m, report, true)));
    } else if (report.enabled) rows.append(el('p', 'sl-sub', '当前约定的状态或保护设置不允许安排提醒。'));
    if (['scheduled', 'queued'].includes(report.status) && !m.locked) {
      controls.append(btn('取消提醒', () => confirmAction(
        '取消提醒', '仅停止这项会话提醒，不会取消或完成待办约定。',
        () => mutate('cancelReminder', { id: m.id, version: report.version },
          () => memoryDetail(m.id, true), '提醒已取消，约定不变。'),
        () => memoryDetail(m.id, true)
      )));
    }
    if (controls.childElementCount) rows.append(controls);
    rows.append(el('p', 'sl-sub', '提醒历史可在「操作日志」查看。'));
    return rows;
  }
  function reminderForm(m, report, snooze = false) {
    const future = Math.max(Date.now(), report.remindAt ?? 0) + 3600000;
    const initial = !snooze && report.remindAt;
    const remindAt = input('datetime-local', beijingFieldValue(initial || future, true));
    const dueAt = input('datetime-local', beijingFieldValue(report.dueAt, true));
    remindAt.step = dueAt.step = '1';
    const originalReminder = remindAt.value;
    const originalDeadline = dueAt.value;
    remindAt.required = true;
    const fields = [
      el('p', 'sl-sub sl-wide', '使用北京时间。会话提醒只安排一次，不是系统闹钟。'),
      label('提醒时间（北京时间）', remindAt),
      label('截止时间（北京时间，可留空）', dueAt),
    ];
    editForm(snooze ? '稍后提醒' : '设置会话提醒', fields, () => {
      const time = initial && remindAt.value === originalReminder ? initial : parseBeijingField(remindAt.value, true);
      if (time <= Date.now()) throw Error('提醒时间应晚于现在。');
      if (snooze && time <= report.remindAt) throw Error('延期后的提醒时间应晚于原提醒。');
      const args = { id: m.id, remindAt: time, version: report.version };
      if (dueAt.value !== originalDeadline) {
        args.dueAt = dueAt.value ? parseBeijingField(dueAt.value, true) : null;
      }
      const deadline = Object.hasOwn(args, 'dueAt') ? args.dueAt : report.dueAt;
      if (deadline !== null && deadline !== undefined && time > deadline)
        throw Error('提醒不能晚于截止时间，请同步修改截止时间。');
      void mutate(snooze ? 'snoozeReminder' : 'setReminder', args,
        () => memoryDetail(m.id, true), `已排程：${formatBeijingTime(time)}（北京时间）。`);
    }, () => memoryDetail(m.id, true));
  }
  return memoryDetail;
}
