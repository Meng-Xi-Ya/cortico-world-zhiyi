import { el as dom, hint, bar, formatBeijingTime as time, reminderState, reminderReason } from './dom.js';
import { jobModes, jobStates } from './labels.js';

const textError = (e) => (e instanceof Error ? e.message : '操作失败，请重试');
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
const logCategories = {
  memory: '记忆', owner: '主人档案', system: '系统', recall: '召回', reminder: '约定提醒', job: '整理',
};
const logSources = { owner: '主人', model: '模型', system: '系统', unknown: '未知来源' };
const recallChannels = { panel: '记忆库', tool: '模型工具', local: '本地' };
const logActions = {
  recall: '召回', search: '查询记忆', read: '读取记忆', history: '读取修订历史',
  recent: '列出近期记忆', range: '按时段查找', stats: '读取统计', related: '查找关联',
  organize: '整理', manualOrganize: '手动整理', scheduledOrganize: '定时整理',
  manualReflection: '手动反思', scheduledReflection: '定时反思',
  runNow: '手动整理', cancelJob: '取消整理', reminisce: '自主回忆',
  create: '新增记忆', update: '修订记忆', backfill: '补记', verify_backfill: '核实补记',
  archive: '归档记忆', restore: '恢复记忆',
  restoreVersion: '还原历史版本', confirm: '确认记忆', confirmBackfill: '核实补记',
  supersede: '标记取代', supplement: '补充记忆', complete: '完成约定', cancel: '取消约定',
  link: '添加关联', unlink: '移除关联', suppress: '修改召回限制', purge: '永久删除',
  mergeEvent: '整合同事件', unmergeEvent: '撤销同事件整合', ignoreRelation: '忽略关联候选',
  merge_event: '整合同事件', unmerge_event: '撤销同事件整合', ignore_relation: '忽略关联候选',
  duplicates: '检查重复', conflicts: '检查冲突', fading: '检查淡忘记忆', expired: '检查过期记忆',
  commitments: '检查待办约定', relation_candidates: '查找关联候选', find_existing: '查找已有记忆',
  qualityScan: '检查记忆质量', qualityMerge: '合并重复记忆', qualityRestore: '撤销质量合并',
  ownerSave: '编辑档案', ownerRead: '读取主人档案', ownerSuggest: '建议修改档案', suggest: '建议修改档案',
  ownerApprove: '采纳档案建议', ownerReject: '拒绝档案建议',
  setReminder: '设置或改期', snoozeReminder: '稍后提醒', cancelReminder: '取消提醒',
  set_reminder: '设置或改期', snooze_reminder: '稍后提醒', cancel_reminder: '取消提醒',
  reminder_status: '读取提醒状态',
  dispatch: '请求投递', render: '会话渲染', reconcile: '状态核对',
  saveSettings: '保存设置', storeKey: '保存向量密钥', storeRerankKey: '保存重排序密钥',
  backup: '备份', restoreBackup: '恢复备份', import: '导入数据', export: '导出数据',
  reindex: '更新向量索引', clear: '清空数据', clearAll: '清空数据',
};
const logStates = {
  success: '成功', ok: '成功', done: '已完成', active: '生效', archived: '已归档',
  candidate: '待确认', conflict: '冲突', fuzzy: '模糊', faded: '淡出', expired: '已过期',
  approved: '已采纳', rejected: '已拒绝',
  ...jobStates,
};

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

function logHistory(ctx, id, parent, current) {
  if (!/^M[a-f0-9]{16}$/.test(id)) return;
  const history = dom('details', 'sa-advanced sa-log-history');
  const content = dom('div', 'sa-body');
  history.append(dom('summary', '', `查看修订历史 · ${id}`), content);
  parent.append(history);
  let loaded = false;
  history.ontoggle = async () => {
    if (!history.open || loaded || !current(history)) return;
    loaded = true;
    content.replaceChildren(hint('正在读取修订历史…'));
    try {
      const rows = await ctx.call('history', { id });
      if (!current(history)) return;
      const nodes = document.createDocumentFragment();
      for (const row of rows) {
        const revision = dom('article', 'sa-log-revision');
        revision.append(dom('strong', '', row.title), hint(time(row.updatedAt)), dom('div', '', row.content));
        nodes.append(revision);
      }
      if (!rows.length) nodes.append(hint('暂无修订，或这条记忆已被永久删除。'));
      content.replaceChildren(nodes);
    } catch (e) {
      if (!current(history)) return;
      loaded = false;
      content.replaceChildren(hint(`${textError(e)} · 重新展开可重试`));
    }
  };
}

function recallLog(ctx, detail, status, box, current) {
  const mode = logModes[status];
  const metadata = [
    detail.auto === true ? '记忆注入' : detail.auto === false ? '主动查询' : '',
    recallChannels[detail.channel],
    Number.isFinite(detail.returned) && Number.isFinite(detail.candidates)
      ? `返回 ${detail.returned}/${detail.candidates} 条` : '',
    mode && `${detail.rerank ? '初始排序：' : ''}${mode}`,
    Number.isFinite(detail.chars) ? `${detail.chars} 字符` : '',
    Number.isFinite(detail.elapsedMs) ? `${detail.elapsedMs} ms` : '',
  ].filter(Boolean);
  if (metadata.length) box.append(hint(metadata.join(' · ')));
  if (status === 'fallback') box.append(hint('混合检索未完成，已回退至本地检索。'));
  if (detail.rerank) box.append(rerankDiagnostics(detail.rerank));
  for (const hit of detail.hits ?? []) {
    const row = dom('div', 'sa-log-hit');
    const score = Number.isFinite(hit.score) ? `得分 ${hit.score.toFixed(3)}` : '';
    row.append(hint([hit.id, score, hit.reasons?.join('、')].filter(Boolean).join(' · ')));
    logHistory(ctx, hit.id, row, current);
    box.append(row);
  }
  const reasons = Object.entries(detail.excluded ?? {}).map(([key, count]) => `${key} ${count}`);
  if (reasons.length) box.append(hint('排除：' + reasons.join(' · ')));
}

function operationRow(ctx, row, current) {
  const entry = dom('details', 'sa-row sa-log-entry');
  const title = dom('summary');
  const details = dom('div', 'sa-log-detail');
  const category = logCategories[row.category] ?? '其他分类';
  const action = row.category === 'owner' && row.action === 'read' ? '读取主人档案' : logActions[row.action];
  const status = row.category === 'reminder' ? reminderState(row.status)
    : row.category === 'recall' ? logModes[row.status] ?? logStates[row.status] : logStates[row.status];
  title.append(
    dom('strong', '', action ?? category + '操作'),
    dom('span', 'sy-pill', category),
    dom('span', 'sy-pill', logSources[row.source] ?? logSources.unknown)
  );
  if (row.status) title.append(dom('span', 'sy-pill', status ?? '状态未知'));
  title.append(dom('span', 'sy-hint sa-log-time', time(row.at)));
  entry.append(title, details);
  if (row.id) details.append(hint(`关联编号：${row.id}`));
  const data = row.detail ?? {};
  if (row.category === 'recall') recallLog(ctx, data, row.status, details, current);
  if (row.category === 'job') {
    const fields = [
      jobModes[data.mode],
      data.trigger === 'manual' ? '主人手动发起' : data.trigger === 'scheduled' ? '定时发起' : '',
      Number.isFinite(data.count) ? `来源 ${data.count} 条` : '',
      Number.isFinite(data.creates) ? `新增 ${data.creates} 条` : '',
      Number.isFinite(data.updates) ? `修订 ${data.updates} 条` : '',
      Number.isFinite(data.reviewed) ? `回顾 ${data.reviewed} 条` : '',
      Number.isFinite(data.links) ? `连线 ${data.links} 条` : '',
      data.reflection && !row.action?.endsWith('Reflection') && '含反思',
    ];
    if (fields.some(Boolean)) details.append(hint(fields.filter(Boolean).join(' · ')));
    if (row.id && row.status === 'completed' && ['manualReflection', 'scheduledReflection'].includes(row.action)) {
      const summary = dom('div', 'sa-body');
      details.append(dom('strong', '', '反思总结'), summary);
      let generation = 0;
      entry.ontoggle = async () => {
        const request = ++generation;
        summary.textContent = '';
        if (!entry.open || !current(entry)) return;
        summary.textContent = '正在读取…';
        const active = () => request === generation && entry.open && current(entry);
        try {
          const value = await ctx.call('reflectionSummary', { id: row.id });
          if (active()) summary.textContent = value || '本次没有保存总结。';
        } catch {
          if (active()) summary.textContent = '读取失败，请收起后重新展开。';
        }
      };
    }
  }
  if (row.category === 'reminder') {
    if (data.reason) details.append(hint(reminderReason(data.reason)));
    for (const [label, from, to] of [
      ['提醒', data.fromRemindAt, data.remindAt],
      ['截止', data.fromDueAt, data.dueAt],
    ]) {
      if (from !== to) details.append(hint(`${label}：${time(from, '未设置')} → ${time(to, '未设置')}`));
      else if (Number.isFinite(to) && to > 0) details.append(hint(`${label}：${time(to)}`));
    }
  }
  logHistory(ctx, row.id, details, current);
  if (!details.childElementCount) details.append(hint('此操作没有更多详情。'));
  return entry;
}

export { textError, logModes, jobModes, logCategories, logSources, rerankDiagnostics, operationRow };
