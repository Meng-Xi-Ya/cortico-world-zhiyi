import { el, wrap as block, formatBeijingTime } from './dom.js';
import { btn } from './library-controls.js';

const jobModes = {
  auto: '自动', cognition: '独立认知', main: '主会话', manual: '手动', reflection: '记忆反思', reminisce: '自主回忆',
};
const jobStates = {
  completed: '已完成', pending: '待处理', failed: '失败', reminded: '已提醒',
  deferred: '已延后', skipped: '已跳过', cancelled: '已取消',
};
const jobTrigger = { manual: '手动整理', scheduled: '定时整理' };
const jobOutcome = (r) => [jobStates[r.status] ?? r.status, r.reason].filter(Boolean).join(' · ');
const jobCounts = (r) => `来源 ${r.count ?? '—'} · 新增 ${r.creates ?? '—'} · 修订 ${r.updates ?? '—'}`;

export function organization(ctx, inactive) {
  const dialog = el('dialog', 'sl-dialog');
  dialog.setAttribute('aria-label', '记忆整理');
  let status, timer, confirmationId, logsKey;
  let readVersion = 0, actionVersion = 0, readingLogs = false, running = false, cancelling = false;
  const active = () => dialog.open && !inactive();
  const trigger = btn('立即整理', () => {
    if (dialog.open || inactive()) return;
    renderStatus(null, '正在读取整理状态…');
    dialog.showModal();
    void refresh();
  });
  const dismiss = () => {
    if (!dialog.open) return;
    dialog.close();
    clearTimeout(timer);
    readVersion++;
    showCancelQuestion();
  };
  dialog.oncancel = (event) => {
    event.preventDefault();
    dismiss();
  };
  dialog.onclick = (event) => {
    if (event.target === dialog) dismiss();
  };
  const close = btn('关闭', dismiss);
  const update = btn('刷新整理状态', () => void refresh());
  const run = btn('确认立即整理', () => void perform('runNow'), 'sy-primary');
  run.disabled = true;
  const cancel = btn('取消任务', () => showCancelQuestion(status?.pending?.id));
  cancel.hidden = true;
  const back = btn('返回', () => {
    showCancelQuestion();
    cancel.focus();
  });
  const confirm = btn('确认取消任务', () => {
    const jobId = confirmationId;
    showCancelQuestion();
    if (jobId && status?.pending?.id === jobId) void perform('cancelJob', { jobId });
  }, 'sy-primary');
  const question = block('sl-stack sl-version',
    el('p', 'sl-text', '取消当前整理任务？已完成的写入仍会保留。'), block('sl-row', back, confirm));
  question.hidden = true;
  const feedback = el('div', 'sl-notice');
  feedback.setAttribute('role', 'status');
  const state = el('p', 'sl-text', '正在读取整理状态…');
  const next = el('p', 'sl-sub');
  const usage = el('p', 'sl-sub');
  const latest = el('p', 'sl-text');
  latest.hidden = true;
  const history = el('p', 'sl-sub', '完整整理记录可在「操作日志」查看。');
  dialog.append(block('sl-inside',
    block('sl-row sl-dialoghead', el('h2', 'sl-title', '记忆整理'), close),
    block('sl-stack', state, next, usage,
      el('p', 'sl-sub', '手动整理不要求开启定时；仍须有相应授权，且可能调用当前模型并产生费用。'),
      block('sl-row', run, cancel, update), question, feedback), latest, history));

  function showCancelQuestion(jobId) {
    confirmationId = jobId;
    question.hidden = !jobId;
    if (jobId) back.focus();
  }
  function renderStatus(s, message) {
    status = s;
    const job = s?.pending;
    if (confirmationId && confirmationId !== job?.id) showCancelQuestion();
    run.disabled = !s || !!job || !!s.busy || running || cancelling;
    cancel.hidden = !job?.id;
    cancel.disabled = cancelling;
    state.textContent = message ?? (job
      ? ['进行中', jobTrigger[job.trigger], jobModes[job.mode], jobCounts(job), job.reflection && '含反思']
        .filter(Boolean).join(' · ')
      : s?.busy ? '主会话或整理任务忙碌中。' : '当前没有进行中的整理任务。');
    const nextAt = s && (Object.hasOwn(s, 'organizeNextAt') ? s.organizeNextAt : s.nextAt);
    next.textContent = s ? `下次定时整理：${formatBeijingTime(nextAt, '未安排')}${nextAt ? '（北京时间）' : ''}` : '';
    usage.textContent = s ? [
      `进度游标 ${s.cursor ?? '—'}`, `今日整理 ${s.today ?? '—'} / ${s.limit ?? '—'}`,
      `新增 ${s.creates ?? '—'}`, `修订 ${s.updates ?? '—'}`, `自主回忆 ${s.reminisced ?? '—'}`,
    ].join(' · ') : '';
  }
  function renderLogs(rows) {
    const key = JSON.stringify(rows);
    if (key === logsKey) return;
    logsKey = key;
    const result = rows.find((row) => row.status !== 'pending');
    latest.hidden = !result;
    latest.textContent = result ? `最近结果：${jobOutcome(result)}` : '';
  }
  function refresh(polling = false) {
    clearTimeout(timer);
    if (!active()) return;
    const version = ++readVersion;
    const current = () => active() && readVersion === version;
    async function readStatus() {
      try {
        const s = await ctx.call('jobStatus', {});
        if (!s || typeof s !== 'object' || Array.isArray(s)) throw Error();
        if (current()) renderStatus(s);
      } catch {
        if (current()) renderStatus(null, '暂时无法读取整理状态，请刷新重试。');
      } finally {
        if (current())
          timer = setTimeout(() => refresh(true), running || status?.busy || status?.pending ? 1200 : 5000);
      }
    }
    async function readLogs() {
      const loading = {};
      readingLogs = loading;
      try {
        const rows = await ctx.call('jobLogs', { limit: 2 });
        if (!Array.isArray(rows)) throw Error();
        if (active() && readingLogs === loading) renderLogs(rows);
      } catch {
        if (!active() || readingLogs !== loading) return;
        logsKey = undefined;
        latest.hidden = false;
        latest.textContent = '暂时无法读取最近结果，请刷新重试。';
      } finally {
        if (readingLogs === loading) readingLogs = false;
      }
    }
    void readStatus();
    if (!polling || !readingLogs) void readLogs();
  }
  async function perform(action, args = {}) {
    if (!active()) return;
    const isRun = action === 'runNow';
    if (isRun ? run.disabled : cancelling) return;
    const version = ++actionVersion;
    if (isRun) running = true;
    else cancelling = true;
    feedback.textContent = isRun ? '正在请求整理…' : '正在取消任务…';
    feedback.dataset.error = 'false';
    renderStatus(status);
    try {
      const request = ctx.call(action, args);
      // An independent cognition request may stay pending; poll before it resolves so cancellation stays available.
      refresh();
      const result = await request;
      if (!inactive() && version === actionVersion)
        feedback.textContent = isRun ? jobOutcome(result) : result.reason || '任务已取消。';
    } catch (error) {
      if (!inactive() && version === actionVersion) {
        feedback.textContent = error?.message || '操作未完成，请刷新重试。';
        feedback.dataset.error = 'true';
      }
    } finally {
      if (isRun) running = false;
      else cancelling = false;
      if (!inactive()) refresh();
    }
  }
  return { trigger, dialog, dispose: dismiss };
}
