export const normalizeSearchText = (v) =>
  String(v ?? '')
    .normalize('NFKC')
    .toLowerCase();

export const validScope = (value) =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
export function presentation(scope) {
  const local = new Map(),
    prefix = validScope(scope) ? `shiyi-public:${scope}:v1:` : '';
  return {
    read(key) {
      if (local.has(key)) return local.get(key);
      if (prefix)
        try {
          return globalThis.localStorage?.getItem(prefix + key) ?? null;
        } catch {
          // Restricted storage is treated as an unset preference.
        }
      return null;
    },
    write(key, value) {
      if (prefix)
        try {
          const storage = globalThis.localStorage;
          if (storage) {
            if (value === null) storage.removeItem(prefix + key);
            else storage.setItem(prefix + key, value);
            local.delete(key);
            return true;
          }
        } catch {
          /* Restricted WebView or exhausted storage: keep the current panel usable. */
        }
      local.set(key, value);
      return false;
    },
  };
}
// Invalidate pending requests on edit, but filter only committed text.
export function localSearch(field, results, apply, invalidate = () => {}) {
  let timer;
  let composing = false;
  function cancel() {
    clearTimeout(timer);
    results.inert = false;
  }
  function schedule(event) {
    clearTimeout(timer);
    invalidate();
    results.inert = true;
    if (composing || event.isComposing) return;
    const commit = () => {
      cancel();
      if (field.isConnected) apply();
    };
    if (!field.value) commit();
    else timer = setTimeout(commit, 180);
  }
  field.oncompositionstart = (event) => {
    composing = true;
    schedule(event);
  };
  field.oncompositionend = (event) => {
    composing = false;
    schedule(event);
  };
  field.oninput = schedule;
  return {
    cancel,
    get composing() {
      return composing;
    },
  };
}
