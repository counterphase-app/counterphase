/**
 * Parcel display projection for the Brief and mail rows.
 *
 * The tracking side panel already builds grouped cards (`buildTrackingView`). This module turns
 * those cards into small display entries that carry only what a calm row needs: carrier, status,
 * expected day, delivery window and locker/pickup code. Delivered and stale/unclear parcels stay
 * out of the Brief and mail rows via `filterActiveForDisplay`, so they keep dropping off under
 * the existing rules in `rules.mjs`.
 *
 * Privacy is respected the same way everywhere else: `isPrivate` / `isNoAI` entries are display-
 * only. Callers must send only `partitionForModel(...).modelSafe` to a model and attach the full
 * active list to JSON only after the model step has finished.
 */
import {
  buildTrackingView,
  formatCivilDate,
  parseIsoDate,
  refsOf,
} from './rules.mjs';

const MS_SEC = 1000;

/** Approved short day tags shown in Brief rows (values match `TRACKING_WORDS` / Comms wording). */
const DAY_LABELS = Object.freeze({ late: 'Late', collect: 'Collect', today: 'Today', tomorrow: 'Tomorrow' });

const toSec = (now) => Math.floor(Number(now) / MS_SEC);

function expectedDayLabel(card, timeZone) {
  if (card.briefDay && DAY_LABELS[card.briefDay]) return DAY_LABELS[card.briefDay];
  if (card.etaPhrase) return card.etaPhrase;
  const eta = parseIsoDate(card.tracker?.eta);
  if (eta) return formatCivilDate(eta, 'EEE d MMM');
  return '';
}

function mailRefsOf(tracker) {
  return refsOf(tracker).filter((ref) => ref.messageId);
}

function privacyOfEntry(tracker, privacyOf) {
  let isPrivate = Boolean(tracker.isPrivate || tracker.private);
  let isNoAI = Boolean(tracker.isNoAI);
  if (typeof privacyOf === 'function') {
    const refs = mailRefsOf(tracker);
    // A parcel with no resolvable source mail cannot be shown to be open: fail closed.
    if (!refs.length) {
      isNoAI = true;
    }
    for (const { accountId, messageId } of refs) {
      const flags = privacyOf(messageId, accountId);
      // Any reference whose openness we cannot prove (unknown) or which is explicitly denied
      // poisons the whole parcel for the model.
      if (!flags || flags.denied || flags.unknown) {
        isNoAI = true;
        continue;
      }
      if (flags.isPrivate) isPrivate = true;
      if (flags.isNoAI) isNoAI = true;
    }
  }
  return { isPrivate, isNoAI };
}

export function displayEntryOf(card, { nowSec, timeZone = 'UTC', privacyOf = null } = {}) {
  const t = card.tracker || {};
  const { isPrivate, isNoAI } = privacyOfEntry(t, privacyOf);
  return {
    id: card.id,
    title: card.title,
    merchant: t.merchant || '',
    carrier: t.carrier || '',
    status: t.status || '',
    expectedDay: expectedDayLabel(card, timeZone),
    etaPhrase: card.etaPhrase || '',
    etaDate: parseIsoDate(t.eta)?.iso || '',
    briefDay: card.briefDay || null,
    deliveryWindow: t.deliveryWindow || '',
    pickupCode: t.pickupCode || '',
    trackURL: t.trackURL || '',
    kind: t.kind || 'delivery',
    late: Boolean(card.late),
    isDelivered: Boolean(card.delivered),
    isStale: Boolean(card.needsCheck),
    isPrivate,
    isNoAI,
    mailRefs: mailRefsOf(t),
  };
}

/** Build display entries from resolved trackers + local marks, reusing the panel's own rules. */
export function buildDisplayEntries({
  trackers,
  marks = {},
  now = Date.now(),
  timeZone = 'UTC',
  privacyOf = null,
} = {}) {
  const nowSec = toSec(now);
  const view = buildTrackingView(trackers, marks, { nowSec, timeZone, hasAi: false });
  return view.cards.map((card) => displayEntryOf(card, { nowSec, timeZone, privacyOf }));
}

/** Active = not delivered and not stale/unclear. Delivered and stale entries drop off here. */
export function filterActiveForDisplay(entries, now = Date.now()) {
  void now;
  return (entries || []).filter((entry) => !entry.isDelivered && !entry.isStale);
}

/**
 * Fail-closed No-AI gate. A mail is No AI unless its account is shown to be open to agents:
 * an empty source id, a missing `isSourceOpen`, or a per-message `noAi`/`ai: "none"` mark all
 * count as No AI, so the parcel's details never reach a model.
 */
export function isNoAiMail(mail, sourceId, isSourceOpen) {
  const perMailNoAi = Boolean(mail?.noAi || mail?.ai === 'none' || mail?.ai === 'no-ai');
  const open = Boolean(sourceId) && typeof isSourceOpen === 'function' && isSourceOpen(sourceId);
  return perMailNoAi || !open;
}

/**
 * Split entries into what a model may see and what stays display-only.
 * Private and No-AI entries are never in `modelSafe`.
 */
export function partitionForModel(entries) {
  const modelSafe = (entries || []).filter((entry) => !entry.isPrivate && !entry.isNoAI);
  return { modelSafe, allActive: entries || [] };
}

/** Compact prompt lines for the model-safe subset. Empty lines are dropped. */
export function modelPromptLinesFor(entries) {
  return (entries || []).map((entry) => [
    entry.carrier,
    entry.status,
    entry.expectedDay,
    entry.deliveryWindow,
    entry.pickupCode,
  ].filter(Boolean).join(' · ')).filter(Boolean);
}

/** Display-only projection for the client: no privacy flags, no internal mail refs. */
export function publicEntry(entry) {
  return {
    id: entry.id,
    title: entry.title,
    merchant: entry.merchant,
    carrier: entry.carrier,
    status: entry.status,
    expectedDay: entry.expectedDay,
    etaPhrase: entry.etaPhrase,
    ...(entry.etaDate ? { etaDate: entry.etaDate } : {}),
    briefDay: entry.briefDay,
    deliveryWindow: entry.deliveryWindow,
    pickupCode: entry.pickupCode,
    trackURL: entry.trackURL,
    kind: entry.kind,
    late: entry.late,
  };
}

/** Composite key so two accounts can each have a message with the same id. */
export const mailKey = (accountId, messageId) => `${accountId || ''}\u0000${messageId || ''}`;

/** The account id of a mail item, wherever the page keeps it. */
export const accountOf = (item) => item?.mail?.account ?? item?.account ?? '';

/** Map each `accountId + messageId` to the active display entry that covers it (first one wins). */
export function activeParcelsByMail(activeDisplayEntries) {
  const byMail = {};
  for (const entry of activeDisplayEntries || []) {
    for (const ref of entry.mailRefs || []) {
      const key = mailKey(ref.accountId, ref.messageId);
      if (ref.messageId && !byMail[key]) byMail[key] = publicEntry(entry);
    }
  }
  return byMail;
}

/** Attach a parcel (or null) to each mail item from a composite-keyed lookup of public entries. */
function attachWithLookup(mailItems, lookup) {
  return (mailItems || []).map((item) => {
    // Only mail rows carry a parcel strip. Everything else passes through untouched.
    if (!item || item.kind !== 'mail') return item;
    const parcel = lookup(mailKey(accountOf(item), item.id));
    return { ...item, activeParcel: parcel || null };
  });
}

/**
 * Attach `activeParcel` to each mail item matched by `mailRef` (`accountId` + message id), never by
 * message id alone: two accounts can share a message id, and a parcel must never be shown on the
 * wrong account's mail. Pure: never mutates the input items and never sends anything to a model.
 * Callers must run this only after any model-bound mail step, so private/No-AI parcel data never
 * reaches a prompt.
 */
export function attachActiveParcelToMail({ mailItems, activeDisplayEntries }) {
  const byMail = new Map();
  for (const entry of activeDisplayEntries || []) {
    for (const ref of entry.mailRefs || []) {
      const key = mailKey(ref.accountId, ref.messageId);
      if (ref.messageId && !byMail.has(key)) byMail.set(key, publicEntry(entry));
    }
  }
  return attachWithLookup(mailItems, (key) => byMail.get(key) || null);
}

/** Attach `activeParcel` from a serialised `display.byMail` map (composite-keyed public entries). */
export function attachActiveParcelFromMap({ mailItems, byMail }) {
  return attachWithLookup(mailItems, (key) => byMail?.[key] || null);
}
