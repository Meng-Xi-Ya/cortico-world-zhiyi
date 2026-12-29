import { el as dom, hint, bar, formatBeijingTime as time } from './dom.js';
import { textError } from './log-view.js';
import { grid, advanced, number, statusReader } from './settings-form.js';
import { rebuildQuestion, rebuildOutcome } from './model-settings.js';

export function dataManagement(ctx, page, editor) {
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
  const refresh = statusReader(ctx, page, 'backups', (rows) => {
    const selected = selector.value;
    selector.replaceChildren(new Option(rows.length ? '请选择备份' : '暂无备份', ''));
    for (const name of rows) {
      const [kind, ts] = name.split('-');
      const label = { legacy: '旧版记忆', manual: '手动', before: '操作前', auto: '自动' }[kind] ?? kind;
      selector.add(
        new Option(
          `${time(Number(ts))}（北京时间） · ${label} · ${name.slice(-13, -5)}`,
          name
        )
      );
    }
    selector.value = rows.includes(selected) ? selected : '';
  }, () => selector.replaceChildren(new Option('读取备份失败，请刷新重试', '')));
  async function refreshed(message, select = '') {
    try {
      if (!await refresh()) return message + '（备份列表未刷新，可手动刷新。）';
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
  const reminderNotice = hint();
  reminderNotice.append(dom('strong', '', '备份不含提醒计划和提醒日志，恢复备份或清空数据后，两者都会被删除，无法从备份找回。'));
  backups.append(bar(backup, selector, restore), reminderNotice);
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
  return refresh;
}
