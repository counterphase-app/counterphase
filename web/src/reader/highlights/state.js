import { truncate } from '../../shared/text.js';

/** @typedef {{ id: string, item: string, quote: string, before: string, note: string, at: number, title: string, source: string, url?: string }} Highlight */

const makeId = () => `hl-${[...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;

/** Passages that the person marked, on the server so that all their devices have them. */
export function highlightsSlice(core) {
  const { state } = core;
  Object.assign(state, {
    highlights: /** @type {Highlight[]} */ ([]),
    /** Saved shows its items, or the highlights. */
    showsHighlights: false,
    /** The passage that was opened from the list: the page goes there. */
    soughtHighlight: /** @type {string | null} */ (null),
    hasHighlightsDrawer: false,
  });
  /** Sends one change. Set by the page. @type {(id: string, highlight: Highlight | null, options?: { isWish?: boolean }) => void} */
  let send = () => {};

  function put(id, highlight, options) {
    const others = state.highlights.filter((one) => one.id !== id);
    state.highlights = highlight ? [...others, highlight] : others;
    send(id, highlight, options);
  }

  /** Undo takes all of it back in one step, also that the item was saved. */
  function change(label, message, changes, { savesItem = null, isWish = false } = {}) {
    const before = changes.map(([id]) => [id, state.highlights.find((one) => one.id === id) || null]);
    for (const [id, highlight] of changes) put(id, highlight, { isWish });
    core.mutateItems(label, (items) => {
      const item = savesItem && items.find(({ id }) => id === savesItem);
      if (item && !item.saved) Object.assign(item, { saved: true, savedBucket: item.savedBucket || 'top-picks' });
      return { selectId: state.selectedId };
    }, message);
    state.undoStack.at(-1).highlights = before;
  }

  Object.assign(core, {
    undoHighlights: (changes = []) => changes.forEach(([id, highlight]) => put(id, highlight)),
  });

  return {
    /** @param {Highlight[]} list @param {typeof send} sendChange */
    setHighlights(list, sendChange = send) {
      send = sendChange;
      state.highlights = list;
      core.notify();
    },

    /**
     * @param {{ item: string, quote: string, before: string }} passage
     * @param {{ note?: string, joins?: string[] }} [options]   `joins` are older ones that this passage takes in
     */
    addHighlight({ item: itemId, quote, before }, { note = '', joins = [] } = {}) {
      const item = state.items.find(({ id }) => id === itemId);
      if (!item || core.guardReadOnly()) return;
      const taken = state.highlights.filter(({ id }) => joins.includes(id));
      const highlight = {
        id: makeId(), item: itemId, quote, before, note: [...taken.map((one) => one.note), note.trim()].filter(Boolean).join('\n\n'),
        at: Date.now(), title: item.title, source: item.sourceLabel, ...(item.sourceUrl ? { url: item.sourceUrl } : {}),
      };
      change(`Highlighted in ${item.title}`, note ? 'Note saved with the highlight' : 'Highlight saved', [...taken.map(({ id }) => [id, null]), [highlight.id, highlight]], { savesItem: itemId });
    },

    noteHighlight(id, note) {
      const highlight = state.highlights.find((one) => one.id === id);
      if (!highlight || highlight.note === note.trim()) return;
      change(`Note on a highlight in ${highlight.title}`, 'Note saved', [[id, { ...highlight, note: note.trim() }]]);
    },

    removeHighlight(id) {
      const highlight = state.highlights.find((one) => one.id === id);
      if (highlight) change(`Removed “${truncate(highlight.quote, 30)}”`, 'Highlight removed', [[id, null]], { isWish: true });
    },

    showHighlights(value) {
      state.showsHighlights = value;
      if (value) state.showsInProgress = false;
      core.notify();
    },

    /** Opens the text at this passage. */
    openHighlight(id) {
      const highlight = state.highlights.find((one) => one.id === id);
      if (!highlight || !state.items.some((item) => item.id === highlight.item)) return;
      state.soughtHighlight = id;
      this.selectItem(highlight.item, { openMobile: !state.focus.isOpen });
    },

    foundHighlight() {
      state.soughtHighlight = null;
    },

    tellToSelect() {
      core.setToast('Select some text first', false);
      core.notify();
    },

    tellHighlightProblem() {
      core.setToast('The highlight could not be saved. Try again in a moment.', false);
      core.notify();
    },

    toggleHighlightsDrawer() {
      // In a narrower window Ask lies over the side section of Focus, so asking for that section closes Ask.
      if (state.focus?.isAsking && globalThis.matchMedia?.('(max-width: 1100px)').matches) {
        core.actions.closeFocusAsk();
        if (state.hasHighlightsDrawer) return;
      }
      state.hasHighlightsDrawer = !state.hasHighlightsDrawer;
      core.notify();
    },
  };
}

export const highlightsOf = (state, itemId) => (state.highlights || []).filter(({ item }) => item === itemId).sort((a, b) => a.at - b.at);
