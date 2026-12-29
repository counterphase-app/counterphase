/**
 * Reading a list: scrolling it, or touching or keying anything in it. Newly sorted results then wait
 * (shared/listHold.js). This runs on every wheel, touch, pointer-down and key, so it reads the state as it is kept
 * and works out nothing: no lists, counts or selection.
 *
 * @param {{ peek: () => any, invalidateState: () => void }} store
 */
export function markReading(store) {
  const state = store.peek();
  const hold = state.section === 'feed' ? state.feed?.sortHold
    : state.section === 'mail' ? state.mail?.inboxReview : null;
  if (!hold || hold.reading) return;
  hold.reading = true;
  store.invalidateState();
}
