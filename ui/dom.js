import { BEIJING_OFFSET } from '../src/time.js';

export const textError = (e) => (e instanceof Error ? e.message : '操作失败，请重试');

// Keep user, model and provider text out of HTML parsing.
export function el(tag, cls = '', text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = String(text);
  return node;
}

export function wrap(cls, ...children) {
  const node = el('div', cls);
  node.append(...children);
  return node;
}

export const hint = (text) => el('p', 'sy-hint', text);
export const bar = (...children) => wrap('sa-bar', ...children);

export function button(label, onClick, primary = false) {
  const node = el('button', primary ? 'sy-btn sy-primary' : 'sy-btn', label);
  node.type = 'button';
  if (onClick) node.addEventListener('click', onClick);
  return node;
}

const minuteFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'UTC', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit',
});
const secondFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'UTC', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});
export function formatBeijingTime(ts, missing = '—', precision = 'seconds') {
  if (!Number.isFinite(ts) || ts <= 0) return missing;
  const local = new Date(ts + BEIJING_OFFSET);
  if (!Number.isFinite(+local)) return missing;
  return (precision === 'minutes' ? minuteFormat : secondFormat).format(local);
}

const latestFieldTime = Date.UTC(9999, 11, 31, 23, 59, 59, 999) - BEIJING_OFFSET;

export function beijingFieldValue(ts, withSeconds = false) {
  if (!Number.isFinite(ts) || ts <= 0 || ts > latestFieldTime) return '';
  return new Date(ts + BEIJING_OFFSET).toISOString().slice(0, withSeconds ? 19 : 16);
}

export function parseBeijingField(value, withSeconds = false) {
  const matches = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2}))?$/.exec(value);
  if (!matches || matches[0] !== value || (!withSeconds && matches[2])) throw Error('请填写有效的北京时间。');
  const [, minute, second = '00'] = matches;
  const canonical = `${minute}:${second}`;
  const ts = Date.parse(`${canonical}+08:00`);
  if (beijingFieldValue(ts, true) !== canonical) throw Error('请填写有效的北京时间。');
  return ts;
}

const reminderStates = {
  none: '未设置', scheduled: '已排程', queued: '已入队', rendered: '已交给会话渲染',
  failed: '失败', unknown: '送达未知', cancelled: '已取消',
};
const reminderActions = {
  setReminder: '设置或改期', snoozeReminder: '稍后提醒', cancelReminder: '取消提醒',
  dispatch: '请求投递', render: '会话渲染', reconcile: '状态核对',
};
const reminderReasons = {
  disabled: '提醒已关闭', 'permission-revoked': '授权已撤回', 'commitment-ineligible': '约定已不符合提醒条件',
  'superseded-missed': '只补最近一次有效漏提醒', 'stale-missed': '已超过漏提醒补发时限',
  'unconfirmed-restart': '重启后无法确认送达', 'unconfirmed-timeout': '无法确认送达', 'host-failed': '宿主投递失败',
};
export const reminderState = (state) => reminderStates[state] ?? '状态未知';
export const reminderReason = (reason) => reason ? reminderReasons[reason] ?? '未提供详细原因' : '';

export function reminderLogRows(logs) {
  return logs.map((row) => {
    const changed = (from, to, label) => from !== to
      ? hint(`${label}：${formatBeijingTime(from, '未设置')} → ${formatBeijingTime(to, '未设置')}`)
      : '';
    const reason = reminderReason(row.reason);
    const text = [`约定 ${row.id}`, reminderActions[row.action] ?? '提醒状态更新', reminderState(row.status), reason];
    return wrap('sa-row sl-version',
      el('strong', '', text.filter(Boolean).join(' · ')),
      hint(`${formatBeijingTime(row.at)} · 北京时间`),
      changed(row.fromRemindAt, row.remindAt, '提醒'),
      changed(row.fromDueAt, row.dueAt, '截止')
    );
  });
}
