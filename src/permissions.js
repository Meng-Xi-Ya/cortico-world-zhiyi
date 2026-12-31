// Deny unknown capabilities. Local panel CRUD is separate from model permissions.
const rules = Object.freeze({
  memoryRead: ['memoryRead'],
  memoryWrite: ['memoryWrite'],
  memoryManage: ['memoryManage'],
  ownerRead: ['ownerRead'],
  ownerSuggest: ['ownerSuggest'],
  injection: ['autoRecall'],
  organize: ['scheduleEnabled', 'memoryRead'],
  manualOrganize: ['memoryRead'],
  jobLink: ['memoryRead', 'memoryManage'],
  jobLinkRemote: ['memoryRead', 'memoryManage', 'jobLinkRemote'],
  reflection: ['dailyReflectionEnabled', 'memoryRead'],
  manualReflection: ['memoryRead'],
  reminisce: ['reminisceEnabled', 'memoryRead'],
  semantic: ['embeddingEnabled'],
  rerank: ['rerankEnabled'],
  index: ['embeddingEnabled', 'autoIndex'],
  backup: ['backupEnabled'],
  decay: ['decayEnabled'],
  clean: ['autoClean'],
});
export function allowed(cfg, key) {
  return Object.hasOwn(rules, key) && rules[key].every((k) => Object.hasOwn(cfg ?? {}, k) && cfg[k] === true);
}
export function requirePermission(cfg, key) {
  if (!allowed(cfg, key)) throw Error(`未授权或已关闭：${key}`);
}
// Channel provenance only. This does not authenticate a natural person.
export function trustedText(e) {
  if (!e || e.contextDelivery === 'archive-only' || !Number.isSafeInteger(e.cursor) || e.cursor <= 0)
    return '';
  let body;
  if (e.source === 'console' && e.type === 'console.message' && e.origin === 'internal')
    body = e.meta?.body ?? e.text;
  if (
    e.source === 'desktop-pet' &&
    ['desktop-pet.message', 'desktop-pet.speech'].includes(e.type) &&
    e.origin === 'external'
  )
    body = e.meta?.text ?? e.text;
  return typeof body === 'string' && body.trim() ? body : '';
}
export const trustedEvent = (e) => !!trustedText(e);
