/**
 * Run 1 · Catch-up item selection contract.
 *
 * Pure, synchronous selection of already-computed server catch-up nominations
 * for the Brief's "Worth catching up" group. This does not rank, score, call a
 * model, or touch a route: it sanitises and deduplicates nominations the server
 * has already computed, in server order, and returns only sanitised display
 * items. No user-facing strings live here.
 */

export const CATCH_UP_BRIEF_LIMIT = 3;
/** Section heading for the Brief's catch-up group. Final wording owned by Comms. */
export const CATCH_UP_BRIEF_TITLE = 'Worth catching up';

const CATCH_UP_NOMINATION_KINDS = new Set(['mail', 'feed']);
const CATCH_UP_NOMINATION_ACTIONS = new Set(['open', 'reply', 'ask']);
const CATCH_UP_FLAG_KEYS = new Set(['private', 'noAI']);

const isCatchUpPlainRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function hasUnknownFlagKey(flags) {
  const keys = Object.keys(flags);
  return keys.length !== 2 || keys.some((key) => !CATCH_UP_FLAG_KEYS.has(key));
}

function setIntersects(a, b) {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const key of small) if (large.has(key)) return true;
  return false;
}

/**
 * Sanitise one raw catch-up nomination into a display item.
 *
 * Returns null when the nomination is invalid: missing required fields, an
 * invalid kind or action, missing or non-object flags, unknown flag keys, or
 * non-boolean `private`/`noAI` values. The returned item never carries
 * `flags`, `threadKey`, or `storyKey`.
 *
 * @param {any} raw
 * @returns {{ id: string, kind: 'mail' | 'feed', externalId: string, originalDate: string,
 *   reason: string, action: 'open' | 'reply' | 'ask', title: string, href: string } | null}
 */
export function normaliseCatchUpNomination(raw) {
  if (!isCatchUpPlainRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id) return null;
  if (typeof raw.kind !== 'string' || !CATCH_UP_NOMINATION_KINDS.has(raw.kind)) return null;
  if (typeof raw.externalId !== 'string' || !raw.externalId) return null;
  if (typeof raw.originalDate !== 'string' || !raw.originalDate) return null;
  if (typeof raw.reason !== 'string' || !raw.reason) return null;
  if (typeof raw.action !== 'string' || !CATCH_UP_NOMINATION_ACTIONS.has(raw.action)) return null;
  if (typeof raw.title !== 'string' || !raw.title) return null;
  if (typeof raw.href !== 'string' || !raw.href) return null;
  if (!isCatchUpPlainRecord(raw.flags)) return null;
  if (hasUnknownFlagKey(raw.flags)) return null;
  if (typeof raw.flags.private !== 'boolean' || typeof raw.flags.noAI !== 'boolean') return null;

  return {
    id: raw.id,
    kind: raw.kind,
    externalId: raw.externalId,
    originalDate: raw.originalDate,
    reason: raw.reason,
    action: raw.action,
    title: raw.title,
    href: raw.href,
  };
}

/**
 * Every stable identifier a nomination or Brief reference can match on. Each
 * non-empty string among `id`, `externalId`, `threadKey`, and `storyKey` is
 * added as `${kind}:${value}` so all four fields are compared, not one
 * fallback key.
 *
 * @param {{ id?: string, kind?: string, externalId?: string, threadKey?: string, storyKey?: string }} item
 * @returns {Set<string>}
 */
export function catchUpItemKeys(item) {
  const keys = new Set();
  if (!item || typeof item !== 'object') return keys;
  const { kind } = item;
  for (const field of ['id', 'externalId', 'threadKey', 'storyKey']) {
    const value = item[field];
    if (typeof value === 'string' && value) keys.add(`${kind}:${value}`);
  }
  return keys;
}

/**
 * Select up to `CATCH_UP_BRIEF_LIMIT` sanitised catch-up display items, in
 * server order, from nominations the server has already computed.
 *
 * @param {{ nominations: any[], briefItems: any[], dismissedItemIds: Set<string>,
 *   handledItemIds: Set<string>, now?: string }} input
 * @returns {Array<{ id: string, kind: 'mail' | 'feed', externalId: string, originalDate: string,
 *   reason: string, action: 'open' | 'reply' | 'ask', title: string, href: string }>}
 */
export function selectCatchUpBriefItems(input) {
  const nominations = Array.isArray(input?.nominations) ? input.nominations : [];
  const briefItems = Array.isArray(input?.briefItems) ? input.briefItems : [];
  const dismissed = input?.dismissedItemIds instanceof Set
    ? input.dismissedItemIds
    : new Set(Array.isArray(input?.dismissedItemIds) ? input.dismissedItemIds : []);
  const handled = input?.handledItemIds instanceof Set
    ? input.handledItemIds
    : new Set(Array.isArray(input?.handledItemIds) ? input.handledItemIds : []);

  const briefKeys = new Set();
  for (const ref of briefItems) {
    for (const key of catchUpItemKeys(ref)) briefKeys.add(key);
  }

  const selected = [];
  const claimed = new Set();
  for (const raw of nominations) {
    if (normaliseCatchUpNomination(raw) === null) continue;
    if (raw.flags.private === true || raw.flags.noAI === true) continue;
    if (typeof raw.id === 'string' && (dismissed.has(raw.id) || handled.has(raw.id))) continue;
    const keys = catchUpItemKeys(raw);
    if (setIntersects(keys, briefKeys)) continue;
    if (setIntersects(keys, claimed)) continue;
    for (const key of keys) claimed.add(key);
    selected.push(raw);
  }

  return selected.slice(0, CATCH_UP_BRIEF_LIMIT).map((raw) => normaliseCatchUpNomination(raw));
}

/**
 * Attach the Brief's "Worth catching up" group to a Brief payload.
 *
 * Returns a new `brief` object. Non-catch-up groups are reused by reference and
 * keep their order; any group whose `id === 'catch-up'` is removed, and at most
 * one replacement group is appended when `selectCatchUpBriefItems(input)` finds
 * something to show. Empty means hidden: with no selected items the returned
 * Brief has no catch-up group.
 *
 * @param {{ groups?: Array<{ id: string, title: string, items: any[] }> }} [brief]
 * @param {{ nominations: any[], briefItems: any[], dismissedItemIds: Set<string>, handledItemIds: Set<string> }} input
 * @returns {{ groups: Array<{ id: string, title: string, items: any[] }> }}
 */
export function attachCatchUpGroup(brief, input) {
  const base = isCatchUpPlainRecord(brief) ? brief : {};
  const groups = Array.isArray(base.groups) ? base.groups : [];
  const kept = groups.filter((group) => group?.id !== 'catch-up');
  const items = selectCatchUpBriefItems(input);
  if (items.length === 0) return { ...base, groups: kept };
  return {
    ...base,
    groups: [...kept, { id: 'catch-up', title: CATCH_UP_BRIEF_TITLE, items }],
  };
}
