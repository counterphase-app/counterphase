/**
 * One notification state on the server, for every kind of notification (agent messages, events, reminders, mail).
 * Handled states (read, dismissed, answered) always win over "new".
 *
 * @typedef {'question' | 'alert' | 'result' | 'event' | 'reminder' | 'mail'} NotificationKind
 * @typedef {'new' | 'read' | 'dismissed' | 'answered'} NotificationState
 * @typedef {{ id: string, kind: NotificationKind, state: NotificationState, updatedAt: number, seq: number }} NotificationEntry
 */
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';

export const NOTIFICATION_KINDS = Object.freeze(['question', 'alert', 'result', 'event', 'reminder', 'mail']);
export const NOTIFICATION_STATES = Object.freeze(['new', 'read', 'dismissed', 'answered']);
const RANK = Object.freeze({ new: 0, read: 1, dismissed: 2, answered: 3 });

const DAY_MS = 86_400_000;
const KEPT_MS = 90 * DAY_MS;
const MAX_ENTRIES = 2000;
const SEQ_ROW = '_seq';

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/** Whether `next` should replace `prev`: handled always wins over new; higher rank wins; same rank keeps latest timestamp. */
export function shouldReplace(prev, nextState, nextAt) {
  if (!prev) return true;
  const rPrev = RANK[prev.state] ?? 0;
  const rNext = RANK[nextState] ?? 0;
  if (rNext > rPrev) return true;
  if (rNext < rPrev) return false;
  return nextAt > (prev.updatedAt || 0);
}

/** Merge backup notifications with current ones on restore: handled always wins over new. */
export function mergeNotifications(table, nowRows) {
  const backupRows = new Map(table.read());
  const seq = Math.max(backupRows.get(SEQ_ROW)?.seq || 0, nowRows.get(SEQ_ROW)?.seq || 0) + 1;
  const ids = new Set([...backupRows.keys(), ...nowRows.keys()]);
  ids.delete(SEQ_ROW);
  for (const id of ids) {
    const b = backupRows.get(id);
    const n = nowRows.get(id);
    if (b && n) {
      const winner = shouldReplace(b, n.state, n.updatedAt) ? n : b;
      table.put(id, { ...winner, seq });
    } else if (n && (RANK[n.state] ?? 0) > 0) {
      // Preserve handled states from current DB so nothing already dismissed/read pops up again.
      table.put(id, { ...n, seq });
    }
  }
  if (ids.size) table.put(SEQ_ROW, { seq });
}

/** @param {{ store: any, now: () => number, onChange: () => void }} options */
export function openNotifications({ store, now, onChange }) {
  const { [SEQ_ROW]: meta, ...saved } = store.readRecords('notifications');
  /** @type {Record<string, NotificationEntry>} */
  let entries = saved;
  let seq = meta?.seq || 0;

  function prune(all) {
    const cutoff = now() - KEPT_MS;
    const list = Object.values(all).filter((one) => one && one.updatedAt > cutoff);
    const kept = list.length > MAX_ENTRIES
      ? list.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_ENTRIES)
      : list;
    return Object.fromEntries(kept.map((one) => [one.id, one]));
  }

  function persist(nextEntries) {
    const cleaned = prune(nextEntries);
    store.saveRecords({ notifications: { ...cleaned, [SEQ_ROW]: { seq } } });
    entries = cleaned;
    onChange();
  }

  function readUpdate(raw) {
    if (!raw || typeof raw !== 'object') throw invalid('Send an object with id, kind and state.');
    const id = typeof raw.id === 'string' ? cleanLine(raw.id, 160) : '';
    if (!id || id === SEQ_ROW) throw invalid('Notification "id" must be a non-empty string.');
    if (!NOTIFICATION_KINDS.includes(raw.kind)) throw invalid(`Notification "kind" must be one of: ${NOTIFICATION_KINDS.join(', ')}.`);
    if (!NOTIFICATION_STATES.includes(raw.state)) throw invalid(`Notification "state" must be one of: ${NOTIFICATION_STATES.join(', ')}.`);
    return { id, kind: raw.kind, state: raw.state };
  }

  return {
    seq: () => seq,

    /** All entries (or only those changed since `since`). */
    list(since = 0) {
      const result = {};
      for (const one of Object.values(entries)) {
        if (one.seq > since) result[one.id] = one;
      }
      return result;
    },

    /** Handled map for the snapshot: `{ [id]: { kind, state, updatedAt } }`. */
    handled() {
      const out = {};
      for (const one of Object.values(entries)) {
        if (one.state !== 'new') out[one.id] = { kind: one.kind, state: one.state, updatedAt: one.updatedAt };
      }
      return out;
    },

    get: (id) => (Object.hasOwn(entries, id) ? entries[id] : null),

    /** Apply one or more state updates. Handled wins over new. Returns whether anything changed. */
    handle(items) {
      const list = Array.isArray(items) ? items : [items];
      if (!list.length || list.length > 200) throw invalid('Send 1 to 200 notification updates.');
      const at = now();
      const next = { ...entries };
      let changed = false;
      for (const raw of list) {
        const { id, kind, state } = readUpdate(raw);
        const prev = next[id];
        if (!shouldReplace(prev, state, at)) continue;
        if (prev && prev.state === state) continue;
        seq += 1;
        next[id] = { id, kind, state, updatedAt: at, seq };
        changed = true;
      }
      if (changed) persist(next);
      return { changed, seq };
    },

    /** Clear a notification's handled state when the underlying item genuinely changed. */
    reopen(id) {
      if (!Object.hasOwn(entries, id)) return false;
      const next = { ...entries };
      delete next[id];
      seq += 1;
      persist(next);
      return true;
    },
  };
}
