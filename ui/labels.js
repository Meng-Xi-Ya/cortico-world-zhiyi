// Display names only. Writable states and relations are restricted separately by the backend.
export const kinds = Object.freeze({
  profile: '个人资料',
  preference: '喜好习惯',
  experience: '经历',
  relationship: '人际关系',
  emotion: '情绪感受',
  commitment: '待办约定',
  self: '自我经历',
});
export const subjects = Object.freeze({ self: '自己', owner: '主人', shared: '共同经历' });
export const tiers = Object.freeze({ normal: '普通', important: '重要', precious: '珍贵' });
export const states = Object.freeze({
  active: '活跃',
  fuzzy: '模糊',
  faded: '淡出',
  candidate: '待确认',
  conflict: '有冲突',
  expired: '已到期',
  superseded: '已替代',
  archived: '已归档',
});
export const relations = Object.freeze({
  related: '关联',
  cause: '导致',
  next: '后续',
  conflict: '矛盾',
  supports: '印证',
  supersedes: '替代',
});
export const protections = Object.freeze({
  pinned: '置顶',
  locked: '锁定',
  suppressed: '禁止自动召回',
  localOnly: '仅本地处理',
  sensitive: '敏感',
});
