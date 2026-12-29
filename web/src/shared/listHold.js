/**
 * The list keeps its place. While the person reads a list (scrolled, selected or opened something since it was last
 * put in order), newly sorted results do not move it: the order it showed stays, and "N newly sorted · Update list"
 * offers the new one. Priority also holds its first ranked order while the person simply looks at it.
 *
 * The Feed keeps the fields that place an item (who sorted it and where) as they were when the list was last put in
 * order; everything else of an item, such as a summary that arrived, shows at once. Mail keeps its places in the inbox
 * review (places/mail/inboxReview.js), which reads `reading` and `reveal` from the same kind of hold.
 */

/** What places a Feed item in Priority. The person's own choices (pin, section, lowered, done) are never held. */
export const FEED_PLACE_FIELDS = Object.freeze(['sortState', 'sortedByAgentAt', 'sortOrder', 'agentPriority', 'pagePlace', 'forYouPick', 'priority', 'lowPriority', 'belowLine', 'priorityInterest', 'priorityEvidence', 'feedPlace', 'score', 'why', 'publishedAt', 'sourceLabel', 'publisherName', 'feedUrl', 'author']);

/** @returns {{ reading: boolean, apply: boolean, shown: Map<string, object> | null, waiting: number, updates: number, moved: number, offered: number, isOffering: boolean, offeredAt: number, visibleOrder: boolean, scope: string, rendered?: object }} */
export const newHold = () => ({ reading: false, apply: false, shown: null, waiting: 0, updates: 0, moved: 0, offered: 0, isOffering: false, offeredAt: -Infinity, visibleOrder: false, scope: '' });

/** A new order of the same items is offered only when it changes what the person sees first, and not often. */
const FIRST_ITEMS = 10;
const LEAST_PLACES = 3;
const OFFER_GAP_MS = 5 * 60_000;

const idsInOrder = ({ first = [], knowing = [], more = [], lower = [], unsorted = [] }) =>
  [...first.map(({ item }) => item), ...knowing, ...more, ...lower, ...unsorted].map(({ id }) => id);

/** Whether one of the first items would move at least three places. What is in only one of the orders does not count. */
export function isBigMove(before, after) {
  const known = new Set(before);
  const next = new Map(after.filter((id) => known.has(id)).map((id, index) => [id, index]));
  return before.filter((id) => next.has(id)).slice(0, FIRST_ITEMS).some((id, index) => Math.abs(next.get(id) - index) >= LEAST_PLACES);
}

const placeOf = (item) => Object.fromEntries(FEED_PLACE_FIELDS.map((field) => [field, item[field]]));

function withPlace(item, place) {
  const copy = { ...item };
  for (const field of FEED_PLACE_FIELDS) {
    if (place[field] === undefined) delete copy[field];
    else copy[field] = place[field];
  }
  return copy;
}

/**
 * Put Feed items in order without moving what the person reads.
 * @template T
 * @param {ReturnType<typeof newHold>} hold   Mutated: the order shown and how many wait.
 * @param {any[]} items   The live items
 * @param {(items: any[]) => T} arrange   Makes the tiers from items
 * @param {(item: any) => boolean} isSorted
 * @returns {{ tiers: T, waiting: number }}   `tiers` hold the live items, placed as last shown
 */
export function holdFeedOrder(hold, items, arrange, isSorted, { visible = false, scope = '', openedId = null, now = Date.now() } = {}) {
  if (!hold.shown?.size || hold.apply || hold.scope !== scope || (!hold.reading && !hold.visibleOrder)) {
    const tiers = arrange(items);
    hold.shown = new Map(items.map((item) => [item.id, placeOf(item)]));
    hold.scope = scope;
    hold.apply = false;
    hold.waiting = 0;
    hold.updates = 0;
    hold.moved = 0;
    hold.offered = 0;
    hold.isOffering = false;
    hold.visibleOrder = visible && Boolean(tiers.first?.some(({ item }) => isSorted(item)) || tiers.knowing?.some(isSorted));
    return { tiers, waiting: 0 };
  }
  const live = new Map(items.map((item) => [item.id, item]));
  let waiting = 0;
  let updates = 0;
  let moved = 0;
  let rankChanged = false;
  const placed = items.flatMap((item) => {
    const place = hold.shown.get(item.id);
    if (!place) {
      if (!visible || item.id === openedId) {
        if (visible) hold.shown.set(item.id, placeOf(item));
        return [item];
      }
      waiting += 1;
      updates += 1;
      return [];
    }
    const before = withPlace(item, place);
    if (place.feedPlace?.rank !== item.feedPlace?.rank) rankChanged = true;
    if (!isSorted(before) && isSorted(item)) waiting += 1;
    else if (visible && (place.score !== item.score || place.feedPlace?.place !== item.feedPlace?.place)) {
      waiting += 1;
      updates += 1;
      moved += 1;
    }
    return [before];
  });
  if (waiting > 0 && placed.length === 0 && items.length > 0) {
    const tiers = arrange(items);
    hold.shown = new Map(items.map((item) => [item.id, placeOf(item)]));
    hold.scope = scope;
    hold.apply = false;
    hold.waiting = 0;
    hold.updates = 0;
    hold.moved = 0;
    hold.offered = 0;
    hold.isOffering = false;
    hold.visibleOrder = visible && Boolean(tiers.first?.some(({ item }) => isSorted(item)) || tiers.knowing?.some(isSorted));
    return { tiers, waiting: 0 };
  }
  if (visible && !waiting && rankChanged) {
    waiting = 1;
    updates = 1;
    moved = 1;
  }
  hold.waiting = waiting;
  hold.updates = updates;
  hold.moved = moved;
  const back = (value) => {
    if (Array.isArray(value)) return value.map(back);
    if (value && typeof value === 'object' && typeof value.id === 'string' && live.has(value.id)) return live.get(value.id);
    if (value && typeof value === 'object' && value.item) return { ...value, item: back(value.item) };
    return value;
  };
  const tiers = arrange(placed);
  // New and newly sorted items are always offered. Other places alone wait for the top of the list or the next visit.
  const fresh = waiting - moved;
  const isBig = moved > 0 && !fresh && isBigMove(idsInOrder(tiers), idsInOrder(arrange(items)));
  if (isBig && !hold.isOffering && now - hold.offeredAt >= OFFER_GAP_MS) {
    hold.isOffering = true;
    hold.offeredAt = now;
  } else if (!isBig) hold.isOffering = false;
  hold.offered = fresh || (hold.isOffering ? moved : 0);
  return { tiers: Object.fromEntries(Object.entries(tiers).map(([name, list]) => [name, back(list)])), waiting };
}

/** What waits, above the list: "N new · Show", "N newly sorted · Update list", or that the same items are in another order. */
export function renderUpdateList(waiting, list, kind = 'sorted') {
  if (!waiting) return '';
  const label = kind === 'order' ? 'Order updated · Show' : kind === 'new' ? `${waiting} new · Show` : `${waiting} newly sorted · Update list`;
  return `<button type="button" class="b sst-upd" data-action="sorting-update-list" data-list="${list}" data-key="sorting-update-${list}">${label}</button>`;
}

/** The same for a held list: only what is offered. */
export const renderHeldUpdate = (hold, list) => renderUpdateList(hold.offered, list, hold.isOffering ? 'order' : hold.updates > hold.moved ? 'new' : 'sorted');
