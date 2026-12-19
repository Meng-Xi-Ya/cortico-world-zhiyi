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

export function formatBeijingTime(ts, missing = '—') {
  if (!Number.isFinite(ts) || ts <= 0) return missing;
  return new Date(ts).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
}
