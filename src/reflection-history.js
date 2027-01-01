import { transaction } from './store.js';

// Never attach an unverified legacy summary to a different task. Job ids are UUIDs.
const unmatched = 'legacy:unmatched';

export function initReflectionHistory(db, state) {
  db.exec(`CREATE TABLE IF NOT EXISTS reflection_summaries (id TEXT PRIMARY KEY, summary TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS drop_reflection_summary AFTER DELETE ON job_logs
    WHEN json_valid(OLD.data) BEGIN
      DELETE FROM reflection_summaries WHERE id=json_extract(OLD.data,'$.id')
        AND json_extract(OLD.data,'$.status')='completed';
    END;`);
  if (!state.lastSummary) return state;
  return transaction(db, () => {
    const row = db.prepare(`SELECT json_extract(data,'$.id') AS id FROM job_logs
      WHERE CASE WHEN json_valid(data) THEN json_extract(data,'$.action') IN ('manualReflection','scheduledReflection')
        AND json_extract(data,'$.status')='completed' END ORDER BY rowid DESC LIMIT 1`).get();
    const summaryId = row?.id && row.id === state.lastJobId ? row.id : unmatched;
    const summary = typeof state.lastSummary === 'string' ? state.lastSummary.trim().slice(0, 600) : '';
    db.prepare('INSERT OR IGNORE INTO reflection_summaries VALUES(?,?)').run(summaryId, summary);
    const next = { ...state, lastSummary: '', summaryId };
    db.prepare('UPDATE reflection_state SET data=? WHERE id=1').run(JSON.stringify(next));
    return next;
  });
}

export function saveSummary(db, id, summary) {
  db.prepare('DELETE FROM reflection_summaries WHERE id=?').run(unmatched);
  if (summary) db.prepare('INSERT INTO reflection_summaries VALUES(?,?)').run(id, summary);
}

export function readSummary(db, id, latest = false) {
  if (!id || (id === unmatched && !latest)) return '';
  return db.prepare('SELECT summary FROM reflection_summaries WHERE id=?').get(id)?.summary ?? '';
}

export function clearSummaries(db) {
  // Log management can be used before Jobs initializes its tables.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reflection_summaries'").get())
    db.exec('DELETE FROM reflection_summaries');
}
