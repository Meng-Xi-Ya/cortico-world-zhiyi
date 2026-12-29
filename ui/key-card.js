import { el as dom, hint, wrap } from './dom.js';

export function keyCard(ctx, page, editor, parent, {
  label, placeholder, configured, missing, keySetField, resetOn, method, failure, switched, success,
  spellcheck, save, extraActions = [],
}) {
  const input = dom('input', 'sy-input sa-grow');
  input.type = 'password';
  input.autocomplete = 'new-password';
  input.maxLength = 2048;
  if (spellcheck !== undefined) input.spellcheck = spellcheck;
  input.setAttribute('aria-label', label);
  const info = hint('');

  function showKeyState(set) {
    input.placeholder = set ? '已配置 · 留空保持不变' : placeholder;
    info.textContent = set ? configured : missing;
  }

  // Only the explicit save action touches the credential. Never show raw host errors here.
  async function storeKey(value, binding, isCurrent) {
    try {
      const result = await ctx.call(method, { key: value, ...binding });
      if (!result?.keySet) throw Error();
    } catch {
      throw Error(failure);
    }
    input.value = '';
    if (!isCurrent()) return switched;
    showKeyState(true);
    return success;
  }

  showKeyState(editor.saved[keySetField]);
  editor.after.push((cfg, name) => {
    if (resetOn.includes(name)) {
      input.value = '';
      showKeyState(cfg[keySetField]);
    }
  });
  const saveButton = page.action('保存密钥', () => save(input, storeKey), '', true);
  const row = wrap('sa-key-bar', input, saveButton, ...extraActions);
  parent.append(row, info);
  return input;
}
