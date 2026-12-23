export function isUnverifiedBackfill(m) {
  return m?.backfill === true &&
    (m.status === 'candidate' || (m.status === 'archived' && m.previous === 'candidate'));
}

const recordedStatuses = new Set(['active', 'fuzzy', 'faded', 'expired', 'superseded', 'archived']);
const hasText = (value) => typeof value === 'string' && !!value.trim();
const checkedSource = /^可信原话核实的补记 · (console|desktop-pet):[1-9]\d*$/u;

export function trustLabel(m) {
  if (isUnverifiedBackfill(m)) return '未核实补记';
  const status = m?.status === 'archived' ? m.previous : m?.status;
  if (status === 'conflict') return '争议';
  if (status === 'candidate') return '推测';
  if (!recordedStatuses.has(m?.status) || !hasText(m.source) || m.confirmationStale === true) return '可信度未明';

  const provider = checkedSource.exec(m.source)?.[1];
  const checked = m.source === '主人面板确认的补记' || (m.confirmCount > 0 && (
    hasText(m.lastEvidence) || (provider && provider === m.provider && hasText(m.evidence))
  ));
  if (m.confirmedAt > 0 || m.confirmCount > 0 || checked) {
    // Later versions carry old counters/source forward. Don't attribute that confirmation to an edit.
    return checked && Number.isSafeInteger(m.confirmedAt) && m.confirmedAt > 0 && m.confirmedAt === m.updatedAt
      ? '有确认依据'
      : '可信度未明';
  }
  return '普通记录';
}
