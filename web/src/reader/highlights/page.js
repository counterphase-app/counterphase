/**
 * Highlights on the page. The browser paints them over the text (CSS Custom Highlight API), so the text itself never
 * changes and they work in an article, a post, a mail and the notes of an episode alike.
 */
import { focusAsk } from '../../places/ask/actions.js';
import { closeMenu } from '../../shared/menu.js';
import { openPassageNote } from './noteWindow.js';
import { createSelectionBar } from './selectionBar.js';
import { describePassage, findPassages, joinRanges, overlap } from './passage.js';
import { highlightsOf } from './state.js';

const TEXTS = '.reader-in .tx, .reader-in .prose, .reader-in .article-text, .focus-scroll .prose, .focus-scroll .tx';
const PAINTS = typeof CSS !== 'undefined' && 'highlights' in CSS;
const MAX_QUOTE = 4000;

/** @param {{ root: HTMLElement, store: any, call: (path: string, body?: unknown) => Promise<any> }} options */
export function followHighlights({ root, store, call }) {
  let known = null;
  /** What the last answer of the server said. It can be a moment behind `known`. */
  let seen = null;
  let sending = Promise.resolve();
  let waiting = 0;
  /** @type {{ highlight: any, range: Range }[]} */
  let painted = [];
  let isPlanned = false;

  async function load() {
    const { highlights, changes } = await call('/api/reading/highlights');
    // A change of this page that is on its way counts first. Then it looks again.
    known = waiting ? null : changes;
    store.setHighlights(waiting ? store.getState().highlights : highlights, send);
  }

  function send(id, highlight, { isWish = false } = {}) {
    waiting += 1;
    sending = sending.then(() => (highlight ? call('/api/reading/highlight', highlight) : call('/api/reading/highlight/remove', { id, isWish })))
      .then(({ changes }) => {
        // Another device changed something in between.
        known = known === null || changes > known + 1 ? null : changes;
      }, () => {
        known = null;
        store.tellHighlightProblem();
      })
      .then(() => {
        waiting -= 1;
        if (!waiting && known === null) return load();
      }).catch(() => {});
  }

  const textOnPage = () => root.querySelector(TEXTS);
  let shown;

  function paint() {
    isPlanned = false;
    const state = shown || store.getState();
    const text = textOnPage();
    const own = state.selectedItem && text ? highlightsOf(state, state.selectedItem.id) : [];
    const ranges = own.length ? findPassages(/** @type {Element} */ (text), own) : [];
    painted = own.map((highlight, n) => ({ highlight, range: ranges[n] })).filter(({ range }) => range);
    if (PAINTS) {
      CSS.highlights.set('kept', new Highlight(...painted.filter(({ highlight }) => !highlight.note).map(({ range }) => range)));
      CSS.highlights.set('noted', new Highlight(...painted.filter(({ highlight }) => highlight.note).map(({ range }) => range)));
    }
    goToSought(state);
  }
  const paintSoon = () => {
    if (isPlanned) return;
    isPlanned = true;
    requestAnimationFrame(paint);
  };

  function goToSought({ soughtHighlight, selectedItem, articles }) {
    if (!soughtHighlight || !selectedItem) return;
    const found = painted.find(({ highlight }) => highlight.id === soughtHighlight);
    const isComing = !articles[selectedItem.id] || articles[selectedItem.id].state === 'loading';
    // It can be in the part that is still on its way.
    if (!found && isComing && selectedItem.kind === 'reading') return;
    store.foundHighlight();
    if (!found) return;
    const targetEl = found.range.startContainer.nodeType === 1 ? found.range.startContainer : found.range.startContainer.parentElement;
    const column = targetEl?.closest('.focus-scroll, .route-feed-reader, .route-mail-reader, .detail-col, .rd') || root.querySelector('.focus-scroll, .detail-col');
    if (column && column.scrollHeight > column.clientHeight + 2) {
      column.scrollTop += found.range.getBoundingClientRect().top - column.getBoundingClientRect().top - column.clientHeight / 3;
    } else {
      targetEl?.scrollIntoView?.({ block: 'center', behavior: 'instant' });
    }
  }

  /** The passage that the person selected, when it is in the text of the open item. */
  function selectedPassage() {
    const selection = window.getSelection();
    const text = textOnPage();
    const { isServerMode, isReadOnly, selectedItem } = store.getState();
    if (!selection?.rangeCount || selection.isCollapsed || !text || !selectedItem || !isServerMode || isReadOnly || selectedItem.kind === 'note') return null;
    const range = selection.getRangeAt(0);
    if (!text.contains(range.startContainer) || !text.contains(range.endContainer)) return null;
    const { quote } = describePassage(text, range);
    return quote && quote.length <= MAX_QUOTE ? { text, range, item: selectedItem.id } : null;
  }

  /** What it touches becomes one highlight with it. */
  function keep({ text, range, item }, note = '') {
    const joins = painted.filter((one) => overlap(one.range, range));
    const whole = joins.reduce((all, one) => joinRanges(all, one.range), range);
    store.addHighlight({ item, ...describePassage(text, whole) }, { note, joins: joins.map(({ highlight }) => highlight.id) });
    window.getSelection()?.removeAllRanges();
  }

  const bar = createSelectionBar({
    find: selectedPassage,
    highlight: (passage) => keep(passage),
    ask({ text, range, item }) {
      store.askAboutPassage({ item, text: describePassage(text, range).quote });
      focusAsk();
    },
    canAsk: () => Boolean(store.getState().server.ask) && !store.getState().selectedItem?.private,
    note: (passage) => openPassageNote({ rect: passage.range.getBoundingClientRect(), quote: describePassage(passage.text, passage.range).quote, save: (note) => keep(passage, note) }),
  });

  function openAt(event) {
    if (!painted.length || event.target.closest('a, button, summary') || !event.target.closest(TEXTS) || !window.getSelection()?.isCollapsed) return;
    const found = painted.find(({ range }) => [...range.getClientRects()].some((box) => event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom));
    if (found) openExisting(found.highlight, found.range.getBoundingClientRect());
  }

  function openExisting(highlight, rect) {
    openPassageNote({ rect, quote: highlight.quote, note: highlight.note, save: (note) => store.noteHighlight(highlight.id, note), remove: () => store.removeHighlight(highlight.id) });
  }

  root.addEventListener('click', openAt);
  new MutationObserver(paintSoon).observe(root, { childList: true, subtree: true, characterData: true });
  store.subscribe((state) => {
    shown = state;
    const { highlights: changes } = state.server.reading || {};
    if (changes !== undefined && changes !== seen) {
      seen = changes;
      if (changes !== known && !waiting) {
        void load().catch(() => {
          seen = null;
        });
      }
    }
    paintSoon();
  });

  return {
    /** The H key. */
    highlightSelected() {
      const passage = selectedPassage();
      if (passage) keep(passage);
      else store.tellToSelect();
      bar.hide();
    },
    openNote(id, anchor) {
      const highlight = store.getState().highlights.find((one) => one.id === id);
      closeMenu();
      if (highlight) openExisting(highlight, anchor.getBoundingClientRect());
    },
  };
}
