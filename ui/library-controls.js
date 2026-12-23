import { button, el, wrap as block } from './dom.js';

export function label(text, x) {
  const l = el(x.tagName === 'DIV' ? 'div' : 'label', 'sl-field');
  l.append(el('span', '', text), x);
  return l;
}
export function option(name, options, value) {
  const s = el('select', 'sy-input sl-input');
  s.setAttribute('aria-label', name);
  for (const [k, v] of Object.entries(options)) s.add(new Option(v, k));
  s.value = value ?? s.options[0]?.value ?? '';
  return s;
}
export function input(type, value = '', hint = '') {
  const e = el(type === 'textarea' ? 'textarea' : 'input', 'sy-input sl-input');
  if (type !== 'textarea') e.type = type;
  e.value = value ?? '';
  e.placeholder = hint;
  return e;
}
export function btn(text, fn, cls = '') {
  const b = button(text, fn);
  b.className += ` sl-btn ${cls}`;
  return b;
}
export function check(text, checked = false) {
  const x = input('checkbox');
  x.className = '';
  x.checked = !!checked;
  const l = el('label', 'sl-check');
  l.append(x, text);
  return [l, x];
}
export function pill(value, strong = false) {
  return el('span', 'sl-pill' + (strong ? ' sl-contrast' : ''), value);
}
export function box(title, ...nodes) {
  return block('sl-box', el('h3', 'sl-h', title), ...nodes);
}

export function memoryDrawer(inactive) {
  const dialog = el('dialog', 'sl-dialog');
  dialog.setAttribute('aria-label', '记忆详情');
  const feedback = el('div', 'sl-notice');
  feedback.setAttribute('role', 'status');
  let revision = 0;
  function tell(message = '', isError = false) {
    feedback.textContent = message;
    feedback.dataset.error = String(isError);
  }
  function close() {
    revision++;
    tell();
    if (dialog.open) dialog.close();
  }
  dialog.oncancel = (event) => {
    event.preventDefault();
    if (!dialog.inert) close();
  };
  dialog.onclick = (event) => {
    if (event.target === dialog && !dialog.inert) close();
  };
  function show(name, ...parts) {
    if (inactive()) return;
    revision++;
    tell();
    const heading = block('sl-row sl-dialoghead', el('h2', 'sl-title', name), btn('关闭', close));
    dialog.replaceChildren(block('sl-inside', heading, feedback, ...parts));
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    return revision;
  }
  function editForm(title, fields, onSave, onBack) {
    const form = el('form', 'sl-form');
    form.append(...fields);
    const submit = btn('保存', null, 'sy-primary sl-primary');
    submit.type = 'submit';
    form.onsubmit = (event) => {
      event.preventDefault();
      try {
        onSave();
      } catch (error) {
        tell(error.message, true);
      }
    };
    form.append(block('sl-row sl-wide sl-footer', btn('取消', onBack), submit));
    show(title, form);
    form.querySelector('input, textarea, select')?.focus({ preventScroll: true });
  }
  function confirmAction(title, message, onSave, onBack) {
    const back = btn('返回详情', onBack);
    show(title, el('p', 'sl-text', message),
      block('sl-row sl-footer', back, btn('确认' + title, onSave, 'sy-primary sl-primary')));
    back.focus();
  }
  return {
    dialog, close, show, tell, editForm, confirmAction,
    get revision() { return revision; },
    isCurrent: (seq) => seq === revision && !inactive(),
  };
}
