/**
 * One learning across web, Mac and iPhone. Clients report what the person did; the server alone decides what it means.
 * Reports are idempotent by report id, deduplicated by the strongest evidence per item, and the algorithm.jsonc weights
 * are applied once on the server. Mail, events, notes, private and No AI items are never taught here.
 */
import { CounterphaseError } from '../../errors.mjs';
import { addVisit } from './learning.mjs';

export const REPORT_ID_RE = /^[\w-]{8,128}$/;
export const MAX_REPORTS = 200;
export const MAX_SYNC_SEEN = 20_000;
export const SYNC_AT_SKEW_MS = 5 * 60_000;
export const SYNC_MAX_AGE_MS = 180 * 86_400_000;

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** A name that lives on Object.prototype must never be a report id, so a null-prototype receipt store cannot be confused. */
const isPrototypeKey = (name) => Object.prototype.hasOwnProperty.call(Object.prototype, name);
const invalid = () => new CounterphaseError('That request is not valid.', 'invalid_request');

/** @param {import('./index.mjs').Desk} desk */
export function createLearningSync(desk) {
  const { data, now } = desk;

  /** Validate one report into its safe parts, without touching any state. */
  function prepare(report) {
    if (!isRecord(report)) throw invalid();
    const { reportId, at, id, client, passed, ...visit } = report;
    if (typeof reportId !== 'string' || !REPORT_ID_RE.test(reportId) || isPrototypeKey(reportId)) throw invalid();
    if (typeof id !== 'string') throw invalid();
    if (!Number.isSafeInteger(at) || at <= 0 || at > now() + SYNC_AT_SKEW_MS || at < now() - SYNC_MAX_AGE_MS) throw invalid();
    if (client !== undefined && (typeof client !== 'string' || client.length > 16)) throw invalid();
    if (passed !== undefined && typeof passed !== 'boolean') throw invalid();
    // A pure dry run: hostile fields (score, value, did, seconds, minutes, …) throw, and nothing is changed.
    addVisit(undefined, visit, desk.items.getItem(id));
    return { reportId, at, id, passed, visit };
  }

  /** Drop receipts that are too old, and the oldest first beyond the cap. @param {Record<string, number>} seen */
  function prune(seen) {
    const cutoff = now() - SYNC_MAX_AGE_MS;
    for (const [id, at] of Object.entries(seen)) if (at < cutoff) delete seen[id];
    const ids = Object.keys(seen);
    if (ids.length > MAX_SYNC_SEEN) {
      ids.sort((a, b) => seen[a] - seen[b]);
      for (const id of ids.slice(0, ids.length - MAX_SYNC_SEEN)) delete seen[id];
    }
  }

  /**
   * @param {unknown} body
   * @returns {{ ok: true, recorded: number, seen: number, skipped: number }}
   */
  function recordReports(body) {
    if (!isRecord(body) || !Array.isArray(body.reports) || body.reports.length > MAX_REPORTS) throw invalid();
    // Validate the whole batch first: an invalid report leaves receipts, signals and persistence unchanged.
    const prepared = body.reports.map(prepare);
    let recorded = 0;
    let seen = 0;
    let skipped = 0;
    for (const { reportId, at, id, passed, visit } of prepared) {
      if (Object.hasOwn(data.syncSeen, reportId)) {
        seen += 1;
        continue;
      }
      data.syncSeen[reportId] = at;
      const item = desk.items.getItem(id);
      if (!item) {
        skipped += 1;
        continue;
      }
      if (!desk.events.isPublic(item) || desk.labels?.isSensitive(item.id)) {
        skipped += 1;
        continue;
      }
      if (desk.learning.isLearningOff() || desk.learning.isLearningPaused()) {
        skipped += 1;
        continue;
      }
      const merged = addVisit(data.signals[item.id]?.visit, visit, item);
      desk.learning.observe(item.id, { visit: merged, ...(passed ? { passed: true } : {}), at });
      recorded += 1;
    }
    prune(data.syncSeen);
    desk.learning.relearn();
    desk.saved.saveSoon();
    if (recorded) desk.store.touch();
    return { ok: true, recorded, seen, skipped };
  }

  return { recordReports };
}
