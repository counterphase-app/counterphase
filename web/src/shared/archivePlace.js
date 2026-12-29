/**
 * Shared screen-order selection preservation after removing or archiving an item in Mail or Feed.
 * Always computes the next row from what was on screen before the removal, never from a re-sorted
 * or re-grouped list, and holds sort order so an arrival or sort result landing in the same frame
 * cannot change the selection.
 */
import { isFeedSection } from '../places/feed/edition.js';
import { computeVisibleItems } from './lists.js';

/** Stands for a folded group in `rowsOnScreen(…, { folds: true })`: what is below it is not on screen. */
export const FOLD = Object.freeze({ id: null, isFold: true });

/**
 * Pick the row that was directly below `place` on screen before removal, or the row directly above
 * when it was the last row before a closed fold or the end of the list.
 */
export function pickNextAfterRemoval(order, place, remains, fallback = null) {
  if (place < 0 || !remains?.size) return null;
  const firstLeft = (list) => {
    for (const row of list) {
      if (row.isFold) return null;
      if (remains.has(row.id)) return row;
    }
    return null;
  };
  return firstLeft(order.slice(place + 1))
    || firstLeft(order.slice(0, place).reverse())
    || order.find((row) => !row.isFold && remains.has(row.id))
    || fallback;
}

/**
 * Run `change()` while preserving the person's screen place and selection across Mail and Feed.
 */
export function keepScreenPlace(core, {
  view = null,
  visibleBefore = null,
  change,
  visibleAfter = null,
  onAfterChange = null,
} = {}) {
  const { state } = core;
  const wasSelected = state.selectedId;
  const wasOpened = Boolean(wasSelected && state.openedId === wasSelected);
  const beforeView = view ?? core.withParts(state);
  const rowsBefore = visibleBefore ?? beforeView.visibleItems ?? computeVisibleItems(beforeView, core.currentMatches?.());
  const order = core.rowsOnScreen(beforeView, rowsBefore, { folds: true, slideUp: true });
  const place = wasSelected ? core.placeOfSelected(order) : -1;

  // Hold the current list order so a sort result or arrival landing in the same frame cannot reshuffle.
  if (state.section === 'mail' && state.mail?.inboxReview) {
    state.mail.inboxReview.reading = true;
  } else if (isFeedSection(state.section) && state.feed?.sortHold) {
    state.feed.sortHold.reading = true;
    state.feed.sortHold.apply = false;
  }

  const result = change();

  // Clear any pending reveal for the removed item so holdList runs and followSelection never jumps.
  if (state.revealId && state.revealId === wasSelected) state.revealId = null;

  onAfterChange?.(result);

  if (result && typeof result.selectId === 'string') {
    state.selectedId = result.selectId;
    state.selectionIsAuto = false;
    if (wasOpened) state.openedId = result.selectId;
    return result;
  }

  const visible = visibleAfter ? visibleAfter() : computeVisibleItems(core.withParts(state), core.currentMatches?.());
  if (visible?.length && !visible.some(({ id }) => id === state.selectedId)) {
    const remains = new Set(visible.map(({ id }) => id));
    let nextId = null;
    if (place >= 0) {
      nextId = pickNextAfterRemoval(order, place, remains, visible[0])?.id ?? null;
    } else if (state.section === 'mail' && state.mail?.returnListId && remains.has(state.mail.returnListId)) {
      nextId = state.mail.returnListId;
      state.mail = { ...state.mail, returnListId: null };
    }
    if (nextId) {
      state.selectedId = nextId;
      state.selectionIsAuto = false;
      if (wasOpened || (state.focus?.isOpen && state.openedId === wasSelected)) {
        state.openedId = nextId;
      }
    }
  }
  core.ensureSelection(visible);
  return result;
}
