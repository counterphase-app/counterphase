/** The parts of the Brief, in the order of the person. */
export const choicesOf = (state) => state.server?.brief?.choices || null;

const LEGACY_DEFAULT_ORDER = ['needs', 'deliveries', 'tasks', 'projects', 'reminders', 'journal', 'pinned', 'today', 'picks'];

export const PARTS = Object.freeze({ needs: 'Needs you', pinned: 'Pinned', tasks: 'Today', today: 'In your calendar', reminders: 'Reminders', projects: 'Projects', picks: 'From your feed', deliveries: 'Deliveries', journal: 'Journal', social: 'Social', trending: 'Trending' });

// Legacy sections remain valid in saved preferences and archived Brief helpers.
export const isOverviewPart = (id) => ['needs', 'today', 'reminders', 'pinned', 'picks', 'social', 'trending'].includes(id);

/** @returns {{ id: string, name: string, isHidden: boolean }[]} */
export function partsOf(state) {
  const { order = [], hidden = [] } = choicesOf(state)?.parts || {};
  const all = DEFAULT_ORDER;
  const known = order.filter((id) => PARTS[id]);
  // Hiding a part used to save the entire default order alongside the hidden IDs.
  if (known.length === LEGACY_DEFAULT_ORDER.length && known.every((id, index) => id === LEGACY_DEFAULT_ORDER[index])) {
    return all.map((id) => ({ id, name: PARTS[id], isHidden: hidden.includes(id) }));
  }
  // One that came with a newer version stands where it stands by itself, after the one before it.
  for (const id of all) if (!known.includes(id)) known.splice(known.indexOf(all[all.indexOf(id) - 1]) + 1, 0, id);
  return known.map((id) => ({ id, name: PARTS[id], isHidden: hidden.includes(id) }));
}

/** The default order can flow into two columns. A custom order stays in one continuous list. */
export function usesDefaultPartOrder(state) {
  return partsOf(state).every(({ id }, index) => id === DEFAULT_ORDER[index]);
}

const DEFAULT_ORDER = Object.keys(PARTS);

const chosen = (state) => ({ order: partsOf(state).map(({ id }) => id), hidden: choicesOf(state)?.parts?.hidden || [] });
/** Puts one part before another. */
export function movePart(state, id, beforeId) {
  const { order, hidden } = chosen(state);
  const next = order.filter((one) => one !== id);
  next.splice(next.indexOf(beforeId), 0, id);
  return { order: next, hidden };
}
export function hidePart(state, id, isHidden) {
  const { order, hidden } = chosen(state);
  return { order, hidden: [...hidden.filter((one) => one !== id), ...(isHidden ? [id] : [])] };
}
/** The parts that Settings lists. The Journal only while it is on. */
export const isListedPart = (state, id) => isOverviewPart(id) || (id === 'journal' && Boolean(state.server?.journal?.enabled));
export const hiddenPartNames = (state) => partsOf(state).filter(({ id, isHidden }) => isHidden && isListedPart(state, id)).map(({ name }) => name).join(', ').replace(/^(.+)$/, 'Hidden: $1') || 'All shown';
