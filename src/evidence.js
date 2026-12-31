import { createHash } from 'node:crypto';
import { trustedText } from './permissions.js';
import { BEIJING_OFFSET } from './time.js';

const tailLimit = 50;
const maxAge = 10 * 60_000;
const timestamp =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/;
const memoryRequest =
  /(?:^|[。！？.!?；;\n])\s*(?:(?:请你|请|帮我|麻烦你|你要|一定要)\s*)*(?:记住|记下(?:来)?|记一下|记牢|别忘(?:了)?|不要忘(?:了)?|把[^。！？；;\n]{1,100}?(?:记住|记下来|记一下|记到|写进)|(?:please\s+)?remember\b)/iu;
const unavailable = '没有可核对的原始事件或摘录';

export class EvidenceError extends Error {}

export const hasEvidenceInput = (a) => a.cursor !== undefined || a.evidence !== undefined;

// Only new ordinary notes may cross into the existing unverified backfill path.
export function backfillMode(a) {
  const ordinary = !a.requested && a.jobId === undefined;
  if (a.saveUnverified === true) {
    if (!ordinary || !['create', 'backfill'].includes(a.action))
      throw Error('只有普通新增或补记可改存未核实，不能用于明确要求、确认、修订或整理');
    return 'unverified';
  }
  if (a.action === 'backfill') return !ordinary || hasEvidenceInput(a) ? 'verify' : 'unverified';
  if (a.action === 'create' && ordinary && a.subject && a.subject !== 'self' && !hasEvidenceInput(a))
    return 'unverified';
  return null;
}

export function recentEvidenceEvent(event, now) {
  const ts = event?.ts;
  if (typeof ts !== 'string' || !timestamp.test(ts)) return false;
  const at = Date.parse(ts);
  return at >= now - maxAge && at <= now &&
    new Date(ts.slice(0, 10)).getUTCDate() === Number(ts.slice(8, 10));
}

export const evidenceKey = (event) => event ? `${event.source}:${event.cursor}` : '';
export const evidenceStamp = (event, body) => [
  event.cursor, event.source, event.type, event.origin, event.ts, event.contextDelivery, body,
];
export const sameEvidence = (stamp, event, body) =>
  evidenceStamp(event, body).every((value, i) => value === stamp[i]);

// Bind the entire trusted event, including text beyond the 512-character task preview.
export function linkEventStamp(event, body) {
  return createHash('sha256').update(JSON.stringify([
    ...evidenceStamp(event, body), event.senderKey,
    ...[event, event.meta].map(e => !!(e?.sensitive || e?.localOnly || e?.suppressed)),
  ])).digest('hex');
}

export function evidenceFor(host, a, required, now = Date.now()) {
  if (!required && !hasEvidenceInput(a)) return null;
  const verbatim = a.action === 'backfill' && !a.requested && !a.jobId && a.cursor !== undefined &&
    a.evidence === undefined && a.content?.length <= 2000;
  const excerpt = (verbatim ? a.content : a.evidence)?.trim();
  if (!excerpt || (a.cursor === undefined && a.jobId))
    throw new EvidenceError('此操作需要可信来源的原始事件及逐字摘录；整理时还须提供真实游标');

  let cursor = a.cursor;
  let match;
  if (cursor === undefined) {
    let tail;
    try {
      tail = host.store.range({ limit: tailLimit }).slice(-tailLimit);
    } catch {
      throw new EvidenceError(`${unavailable}：暂时无法读取宿主事件`);
    }
    let outsideWindow = false;
    for (const event of tail) {
      const body = trustedText(event);
      if (!body.includes(excerpt)) continue;
      if (!recentEvidenceEvent(event, now)) {
        outsideWindow = true;
        continue;
      }
      if (match) throw new EvidenceError(`${unavailable}：近期原文不唯一，请提供真实游标或更完整的逐字摘录`);
      match = evidenceStamp(event, body);
      cursor = event.cursor;
    }
    if (!match) {
      const reason = outsideWindow ? '匹配原话不在最近 10 分钟内' : '最近 50 条全局事件、10 分钟内无可信匹配';
      throw new EvidenceError(`${unavailable}：${reason}，请核对摘录或提供真实游标`);
    }
  }

  let event;
  try {
    event = host.store.get(cursor);
  } catch {
    throw new EvidenceError(`${unavailable}：暂时无法读取该宿主事件`);
  }
  if (event?.cursor !== cursor) throw new EvidenceError(`${unavailable}：找不到该游标对应的原始事件`);
  const body = trustedText(event);
  if (!body) throw new EvidenceError(`${unavailable}：该事件不是可信的控制台或桌宠用户原话`);
  if (verbatim && body.trim() !== excerpt) throw new EvidenceError('补记正文与整条原话不同，请提供逐字摘录');
  if (!body.includes(excerpt)) throw new EvidenceError(`${unavailable}：摘录与该事件原文不符`);
  if (match && !sameEvidence(match, event, body)) throw changedEvidence();
  return { event, excerpt, body };
}

export const changedEvidence = () => new EvidenceError(`${unavailable}：原始事件在核对期间已变化，请重新核对`);

export function requireMemoryRequest({ body, excerpt }) {
  // Check the original too: a clipped excerpt must not turn “别记住……” into a request.
  if (!memoryRequest.test(body) || !memoryRequest.test(excerpt))
    throw new EvidenceError('原文摘录须含主人明确要求记住的措辞');
}

export const evidenceFact = (s) => s.trim().normalize('NFC').replace(/[。！？.!?]+$/u, '').trim();

export function supportedOccurrence(at, original) {
  if (!at) return false;
  const time = new Date(at + BEIJING_OFFSET);
  if (!Number.isFinite(time.getTime())) return false;
  const clock = time.toISOString().replace('T', ' ');
  const iso = clock.slice(0, 10);
  const [year, month, day] = iso.split('-');
  if (clock.slice(11, 23) === '00:00:00.000')
    return original.includes(iso) || original.includes(`${year}年${Number(month)}月${Number(day)}日`);
  return original.includes(clock.slice(0, 16)) && clock.slice(16, 23) === ':00.000';
}

export function sharesDetail(previous, next) {
  if (previous === next) return true;
  const chunks = (s) => s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [];
  const removeFillers = (s) => s.replace(/(?:我和主人|主人和我|我们一起|我记得|应该是|很可能)/gu, ' ');
  const body = removeFillers(next).toLowerCase();
  return chunks(removeFillers(previous)).some((word) => {
    const points = Array.from(word);
    for (let i = 0; i + 4 <= points.length; i++) {
      if (body.includes(points.slice(i, i + 4).join(''))) return true;
    }
    return false;
  });
}
