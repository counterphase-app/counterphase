import { afterNextPaint } from '../../shared/afterPaint.js';

/** Opens the side section when it is closed. What is to be done in it waits until it is drawn. */
export async function openDrawer(store) {
  const { isServerMode, hasHighlightsDrawer } = store.getState();
  if (!isServerMode) return;
  if (hasHighlightsDrawer) {
    // It may lie under Ask.
    if (store.getState().focus.isAsking && globalThis.matchMedia?.('(max-width: 1100px)').matches) store.closeFocusAsk();
    return;
  }
  store.toggleHighlightsDrawer();
  await afterNextPaint();
}
