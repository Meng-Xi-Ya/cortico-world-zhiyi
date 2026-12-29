import { el as dom, hint, bar, button } from './dom.js';
import { textError, logCategories, logSources, operationRow } from './log-view.js';
import {
  waitForSettingsWrites, field, selectOptions, settings, grid, systemSettings,
} from './settings-form.js';
import { dataManagement } from './data-management.js';
import { modelSettings } from './model-settings.js';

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
        const confirmed = toggled && activeConfirmation.inline;
        activeConfirmation?.close();
        const serial = ++confirmationSerial;
        if (confirmed) return run(confirmed);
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
        if (details.inlineLabel && !details.phrase) {
          const note = hint(details.message);
          const close = () => {
            cancel.remove();
            note.remove();
            btn.textContent = label;
            btn.setAttribute('aria-expanded', 'false');
            btn.removeEventListener('keydown', escape);
            activeConfirmation = undefined;
          };
          const cancel = button('取消', () => { close(); btn.focus(); });
          const escape = e => {
            if (e.key === 'Escape') { e.stopPropagation(); cancel.click(); }
          };
          btn.textContent = details.inlineLabel;
          btn.setAttribute('aria-expanded', 'true');
          btn.after(cancel, note);
          btn.addEventListener('keydown', escape);
          cancel.addEventListener('keydown', escape);
          activeConfirmation = { button: btn, node: cancel, close, inline: details };
          return;
        }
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
      await waitForSettingsWrites();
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

export function mountLogs(ctx) {
  return start(ctx, '操作日志', '从新到旧查看操作；时间按北京时间显示。日志不保存记忆正文。', async (page) => {
    const editor = await settings(ctx, page);
    if (page.dead) return;
    const body = page.card('操作记录');
    const list = dom('div', 'sa-list');
    const filters = dom('div', 'sa-log-filters');
    const category = selectOptions([['all', '全部分类'], ...Object.entries(logCategories)], 'all');
    const source = selectOptions([['all', '全部来源'], ...Object.entries(logSources)], 'all');
    field(filters, '筛选分类', category);
    field(filters, '筛选来源', source);
    const indicator = hint('');
    indicator.setAttribute('role', 'status');
    let generation = 0;
    let clearing = false;
    let position = 0;
    let cursors = [null];
    let nextCursor = null;
    const previous = button('上一页', () => void load(position - 1));
    const next = button('下一页', () => {
      if (nextCursor == null) return;
      cursors[position + 1] = nextCursor;
      void load(position + 1);
    });
    body.append(filters, list, bar(previous, indicator, next));

    const controls = page.card('日志管理', '默认保留 30 天。超过保留期限的日志会自动清理。');
    editor.add(grid(controls), 'logDays', '操作日志保留（天）', { min: 1, max: 3650 });
    const clear = page.action(
      '清空操作日志',
      async () => {
        clearing = true;
        ++generation;
        previous.disabled = next.disabled = true;
        try {
          await ctx.call('clearOperationLogs', { confirm: true });
        } finally {
          clearing = false;
          await reload();
        }
        return '操作日志已清空';
      },
      '此操作将清空全部分类和来源的操作日志，不能撤销。不会删除记忆及其修订历史。'
    );
    controls.append(bar(clear));

    async function load(index) {
      if (page.dead || clearing) return;
      const request = ++generation;
      const args = { limit: 30, category: category.value, source: source.value };
      if (cursors[index] != null) args.cursor = cursors[index];
      const current = () => request === generation && !page.dead;
      previous.disabled = next.disabled = true;
      indicator.textContent = '正在读取…';
      list.replaceChildren();
      try {
        const { items, nextCursor: upcoming } = await ctx.call('operationLogs', args);
        if (!current()) return;
        if (!items.length && index > 0) return reload();
        const active = (node) => current() && list.contains(node);
        list.replaceChildren(...items.map((row) => operationRow(ctx, row, active)));
        if (!items.length) list.append(dom('div', 'sa-empty', '暂无匹配的操作日志。'));
        position = index;
        nextCursor = upcoming;
        indicator.textContent = `第 ${index + 1} 页`;
        previous.disabled = index === 0;
        next.disabled = nextCursor == null;
      } catch (e) {
        if (!current()) return;
        indicator.textContent = '读取失败';
        list.replaceChildren(dom('p', 'sa-error', textError(e)), bar(button('重试', () => void load(index))));
      }
    }
    function reload() {
      cursors = [null];
      return load(0);
    }
    category.onchange = source.onchange = reload;
    editor.after.push((_, key) => {
      if (key === 'logDays') void reload();
    });
    page.setRefresh(reload);
  });
}

export function mountModel(ctx) {
  return start(
    ctx,
    '模型设置',
    '两项功能可独立开启。外部服务可能记录检索词和符合条件的记忆标题、摘要并产生费用，请勿输入秘密。',
    (page) => modelSettings(ctx, page)
  );
}

export function mountSettings(ctx) {
  return start(
    ctx,
    '系统设置',
    '修改后自动保存。新装启用后，模型可以读取、写入和管理记忆，三项权限可分别关闭。',
    async (page) => {
      const editor = await settings(ctx, page);
      const reflection = systemSettings(page, editor, ctx);
      const backups = dataManagement(ctx, page, editor);
      page.setRefresh(async () => {
        await Promise.all([reflection(), backups()]);
      });
    }
  );
}
