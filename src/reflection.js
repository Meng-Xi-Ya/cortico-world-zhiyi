import { beijingMidnight } from './time.js';

// Read the tail backwards, bounded independently of the organizer's cursor. Old events never
// consume today's slots. Do not persist a second copy of any conversation or memory body.
export function todayEvents(host, floor, now, message) {
  const events = [];
  const start = beijingMidnight(now);
  let toCursor = host.store.latestCursor();
  if (toCursor < floor) throw Error('事件水位回退');
  for (let i = 0; i < 8 && toCursor > floor; i++) {
    const fromCursor = Math.max(floor + 1, toCursor - 255);
    const range = { fromCursor, toCursor };
    const rows = [
      ...host.store.range({ ...range, source: 'console', origin: 'internal' }),
      ...host.store.range({ ...range, source: 'desktop-pet', origin: 'external' }),
    ].sort((a, b) => b.cursor - a.cursor);
    for (const row of rows) {
      const ts = Date.parse(row.ts);
      if (!(ts >= start && ts <= now) || !Number.isSafeInteger(row.cursor) ||
          row.cursor < fromCursor || row.cursor > toCursor) continue;
      const event = message(row);
      if (event) events.push(event);
      if (events.length === 16) return events.reverse();
    }
    toCursor = fromCursor - 1;
  }
  return events.reverse();
}

export function visible(m, now) {
  const start = beijingMidnight(now);
  return !m.sensitive && !m.localOnly && !m.suppressed && !m.locked && !m.eventRoot &&
    !/^(?:手动|定时|每日)反思 /.test(m.source ?? '') &&
    ['active', 'fuzzy'].includes(m.status) && (!m.expiresAt || m.expiresAt > now) &&
    [m.updatedAt, m.createdAt, m.occurredAt].some(ts => ts >= start && ts <= now);
}
