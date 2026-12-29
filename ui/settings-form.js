import { el as dom, button, hint, bar, formatBeijingTime } from './dom.js';
import { jobStates } from './labels.js';
import { textError, jobModes } from './log-view.js';
import { kinds as memoryKinds } from './labels.js';

// A single queue across tabs prevents slow responses from overwriting newer edits.
let writes = Promise.resolve();

export function waitForSettingsWrites() {
  return writes;
}

export function field(parent, label, input, wide = false) {
  const wrap = dom('label', 'sa-field' + (wide ? ' sa-wide' : ''));
  input.setAttribute('aria-label', label);
  wrap.append(dom('span', '', label), input);
  parent.append(wrap);
  return wrap;
}
export const selectOptions = (choices, value) => {
  const input = dom('select', 'sy-input');
  for (const [key, name] of choices) input.add(new Option(name, key));
  input.value = value;
  return input;
};

// Fields send only their own validated patch; credentials use a separate explicit action.
export async function settings(ctx, page) {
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
export function grid(parent) {
  const box = dom('div', 'sa-grid');
  parent.append(box);
  return box;
}

export function advanced(parent, label, description) {
  const panel = dom('details', 'sa-advanced'),
    body = dom('div', 'sa-body');
  panel.append(dom('summary', '', label), body);
  if (description) body.append(hint(description));
  parent.append(panel);
  return body;
}
export function number(add, box, key, label, min, max) {
  return add(box, key, label, { min, max });
}
export function featureState(editor, parent, key, label, requirements) {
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

export function statusReader(ctx, page, method, show, fail) {
  let version = 0;
  return async () => {
    if (page.dead) return false;
    const request = ++version;
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('读取超时')), 8000);
      });
      const data = await Promise.race([ctx.call(method, {}), deadline]);
      if (page.dead || request !== version) return false;
      show(data);
      return true;
    } catch {
      if (!page.dead && request === version) fail();
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
}

function reflectionCard(ctx, page, editor) {
  const box = page.card('每日反思', '独立回顾当天经历，手动与定时每天共可成功一次。需读取记忆，保存还需写入权限。');
  const fields = grid(box);
  fields.classList.add('sa-compact');
  editor.add(fields, 'dailyReflectionEnabled', '启用每日反思', {
    confirm: '每日按北京时间独立调用模型回顾当天的对话和记忆，可能产生费用。',
  });
  const state = hint('正在读取反思状态…');
  const today = hint('');
  const summary = dom('details');
  const body = hint('');
  summary.append(dom('summary', '', '反思总结'), body);
  summary.hidden = true;
  state.setAttribute('role', 'status');
  const refresh = statusReader(ctx, page, 'reflectionStatus', (s) => {
    today.textContent = s.pending ? '反思中' : s.completedToday ? '今日已完成' : '今日未完成';
    const next = formatBeijingTime(s.nextAt, '未安排', 'minutes');
    const date = formatBeijingTime(Date.now(), '', 'minutes').slice(0, -5).trim();
    state.textContent = `新增 ${s.createsToday}/${s.createLimit} · 下次反思 ${next.replace(date, '今日')}`;
    const outcome = s.lastReason || jobStates[s.lastStatus] || s.lastStatus;
    if (outcome) state.textContent += ` · 最近结果：${outcome}`;
    if (body.textContent !== s.lastSummary) summary.open = false;
    body.textContent = s.lastSummary || '';
    summary.hidden = !s.lastSummary;
  }, () => {
    today.textContent = '';
    summary.hidden = true;
    state.textContent = '读取反思状态失败，请刷新重试。';
  });
  const run = page.action('立即反思', async () => {
    await editor.settled();
    if (page.dead) return;
    try {
      const result = await ctx.call('runReflection', {});
      return [jobStates[result.status] ?? result.status, result.reason].filter(Boolean).join(' · ');
    } finally {
      await refresh();
    }
  }, { inlineLabel: '确认反思', message: '将调用模型，可能产生费用。' });
  const actions = bar(run, today);
  actions.classList.add('sa-reflection-actions');
  fields.append(actions);
  const options = grid(advanced(box, '高级设置 · 反思时间和新增上限'));
  editor.add(options, 'reflectionTime', '反思时间（北京时间）', { placeholder: '22:00', maxLength: 5 });
  number(editor.add, options, 'reflectionCreates', '每日反思新增上限', 1, 2);
  fields.after(state);
  box.append(summary);
  editor.after.push((_, key) => {
    if (key === 'dailyReflectionEnabled' || key.startsWith('reflection') || key === 'memoryRead' || key === 'memoryWrite') void refresh();
  });
  return refresh;
}

export function systemSettings(page, editor, ctx) {
  const { add } = editor;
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
  add(permissions, 'reminderEnabled', '启用会话约定提醒', {
    description: '按设定时间提醒未完成的约定。关闭后停止待处理的提醒。',
    confirm: '允许织忆为可管理的待办约定请求会话提醒。提醒可能进入会话上下文，不能保证主人收到。',
  });
  const writing = grid(
    advanced(permissionCard, '高级设置 · 记忆写入限额', '记录的来源与确认依据会保留。')
  );
  number(add, writing, 'maxNewHour', '每小时新增上限', 1, 1000);
  number(add, writing, 'maxNewDay', '每日新增上限', 1, 10000);

  const schedule = page.card(
    '定时整理',
    '有新经历时整理。关闭定时后仍可在记忆库手动整理。两种方式均需读取权限，新增或修订需写入权限，连线需管理权限。'
  );
  const plan = grid(schedule);
  add(plan, 'scheduleEnabled', '启用定时整理');
  const scheduleRequirements = [
    ['memoryRead', '读取记忆'],
    ['scheduleEnabled', '定时整理'],
  ];
  const states = dom('div', 'sa-job-states');
  plan.append(states);
  featureState(editor, states, 'schedule', '定时整理', scheduleRequirements);
  featureState(editor, states, 'scheduleWrite', '定时整理写入', [
    ...scheduleRequirements,
    ['memoryWrite', '写入记忆'],
  ]);
  featureState(editor, states, 'jobLinks', '整理连线', [['memoryRead', '读取记忆'], ['memoryManage', '管理记忆']]);
  const scheduleFields = grid(
    advanced(schedule, '高级设置 · 整理方式、时段和上限', '指定时刻和休眠区间按北京时间填写。')
  );
  scheduleFields.classList.add('sa-compact');
  const organizeModes = ['auto', 'cognition', 'main', 'manual'];
  add(scheduleFields, 'jobMode', '整理方式', { choices: organizeModes.map(key => [key, jobModes[key]]) });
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
  number(add, scheduleFields, 'jobLinks', '单次连线上限', 1, 3);
  const refreshReflection = reflectionCard(ctx, page, editor);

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
    hint('四种场景均关闭时，自主回忆仍可随机回顾较早的普通记忆；关闭「允许随会话静默回忆」即可完全停用。')
  );
  const revisitLimits = grid(
    advanced(reminisce, '高级设置 · 回忆冷却与去重', '填 0 表示不限制相应间隔。')
  );
  number(add, revisitLimits, 'reminisceCooldownMinutes', '两次回忆最短间隔（分钟）', 0, 10080);
  number(add, revisitLimits, 'reminisceRepeatDays', '同一条记忆去重（天）', 0, 3650);

  const recallCard = page.card(
    '记忆注入',
    '重建提示词时加入置顶摘要，交接后最多提醒 3 条未完成约定。主动查找需开启「读取记忆」。'
  );
  const recall = grid(recallCard);
  add(recall, 'autoRecall', '启用记忆注入');
  number(add, recall, 'recallLimit', '召回条数上限（交接最多 3 条）', 1, 50);
  const recallLimits = grid(advanced(recallCard, '高级设置 · 注入预算'));
  number(add, recallLimits, 'recallChars', '总字符预算', 100, 16000);
  number(add, recallLimits, 'summaryChars', '单条摘要上限', 20, 2000);
  number(add, recallLimits, 'coreChars', '置顶记忆预算', 0, 8000);
  number(add, recallLimits, 'repeatMinutes', '重复抑制（分钟）', 0, 1440);
  const decayCard = page.card(
    '自然遗忘',
    '开启后，普通记忆会随时间逐渐模糊，淡忘并经过缓冲期后归档。归档不等于删除。'
  );
  add(grid(decayCard), 'decayEnabled', '启用自然遗忘');
  const decay = grid(advanced(decayCard, '高级设置 · 遗忘速度',
    '各类记忆的基础半衰期以天为单位，数值越大，遗忘越慢。珍贵、锁定的记忆和未完成的约定不会自然衰减。'));
  number(add, decay, 'graceDays', '淡出后缓冲天数', 0, 3650);
  for (const [kind, label] of Object.entries(memoryKinds))
    number(add, decay, 'halfLives.' + kind, label, 1, 3650);
  const clean = grid(advanced(decayCard, '高级设置 · 永久清理'));
  add(clean, 'autoClean', '永久清理过期归档', {
    confirm: '开启后，超过保留天数且不受保护的归档记忆可能被永久删除。请先备份。',
  });
  number(add, clean, 'cleanDays', '归档保留（天）', 1, 36500);
  return refreshReflection;
}
