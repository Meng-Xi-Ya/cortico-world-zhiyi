// Scheduling, quotas and relative searches use a fixed UTC+08:00 day.
export const MINUTE = 60_000;
export const DAY = 1440 * MINUTE;
export const BEIJING_OFFSET = 480 * MINUTE;

export function beijingDay(now) {
  return Math.floor((now + BEIJING_OFFSET) / DAY);
}

export function beijingMidnight(now) {
  return beijingDay(now) * DAY - BEIJING_OFFSET;
}

export function beijingDateString(now) {
  return new Date(now + BEIJING_OFFSET).toISOString().slice(0, 10);
}
