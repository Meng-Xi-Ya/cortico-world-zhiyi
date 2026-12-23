export function eventAction(w, action, a, panel = false) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw Error('同事件操作参数无效');
  switch (action) {
    case 'eventDetails':
      return w.store.eventDetails(a.id);
    case 'mergeEvent':
    case 'unmergeEvent':
      return w.store.run(action, a);
    case 'confirmBackfill':
      return w.store.run(action, a, panel === true);
    default:
      throw Error('未知的同事件操作');
  }
}
