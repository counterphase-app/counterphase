import { usesDesign } from '../design/production.js';
import { isSide } from '../shared/widths.js';
import { playerItem } from './playable.js';

/**
 * What starts to play opens the side panel on Glance, where its card is, wherever the person is in the designed places
 * and wherever the panel fits beside the page. Once the person closes the panel while it plays, it stays closed until
 * playback stops or the person starts something else. A panel open on Context or Ask keeps its tab: the strip at its top
 * carries what plays. Opening by itself changes nothing else: not the open item, the place in it, nor the focus.
 * @param {ReturnType<import('../state/store.js').createStore>} store
 * @returns {() => void}   How to stop
 */
export function followPlayerSide(store) {
  let before = store.getState();
  let leftClosed = false;
  return store.subscribe((state) => {
    const { podcast, panel } = state;
    const was = before;
    before = state;
    if (!podcast.currentId) {
      leftClosed = false;
      return;
    }
    if ((panel.closedByPerson || 0) !== (was.panel.closedByPerson || 0)) leftClosed = true;
    // Starting is playing another item, or one again after it was stopped. Play after pause is not a start.
    const hasNewItem = podcast.currentId !== was.podcast.currentId;
    const opensLink = hasNewItem && podcast.linkedVideo?.id === podcast.currentId;
    const starts = hasNewItem && (podcast.playingId === podcast.currentId || opensLink);
    if (!starts) return;
    if (podcast.playOrigin === 'person' || opensLink) leftClosed = false;
    if (leftClosed || panel.isOpen || state.isReadOnly || !usesDesign(state) || !isSide()) return;
    const item = playerItem(state);
    if (!item) return;
    queueMicrotask(() => {
      const now = store.getState();
      if (!now.panel.isOpen && now.podcast.currentId === item.id) store.openPanel('glance');
    });
  });
}
