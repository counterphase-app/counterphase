import { openPostPicture } from './postCard.js';
import { hasAi } from '../places/ask/words.js';
import { downloadHighlights } from './highlights/markdown.js';
import { isNarrow } from '../shared/widths.js';
import { summaryOf } from './focus/keep.js';
import { openDrawer } from './focus/drawer.js';
import { requestSummary } from './summaryControl.js';
import { noteActions } from './noteView.js';
import { focusSoon } from '../shared/focusSoon.js';
import { openTextLook } from './textLook.js';
import { openFocusSound } from './focus/look.js';

export const readerActions = {
  ...noteActions,
  'summarise-item': ({ store }) => requestSummary(store),
  'summary-longer': ({ store, id }) => store.expandSummary(id),
  'summary-open'({ store, root }) {
    store.setSummaryOpen(true);
    focusSoon(root, '.ai-sum [data-action="summary-minimise"]');
  },
  'summary-minimise'({ store, root }) {
    store.setSummaryOpen(false);
    focusSoon(root, '.ai-sum [data-action="summary-open"]');
  },
  'summary-retry': ({ store }) => store.retrySummary(),
  'summary-shorter': ({ store }) => store.expandSummary(null),
  /** Ask on the card: a new conversation with this item, ready to type in. */
  'summary-ask'({ store, id }) {
    store.openAsk(id, { isNew: true });
    // The cursor goes in the box on a phone too: Ask was pressed to type a question.
    focusSoon(document, '#ask-input');
  },
  'show-x-post': ({ store, id }) => void store.showXPost(id),
  'show-x-frame': ({ store, id }) => store.showXFrame(id),
  'show-x-always'({ store, id }) {
    store.showXFrame(id);
    void store.setXOwnView(true);
  },
  'close-detail': ({ store, hooks }) => (hooks.back ? hooks.back(() => store.closeMobileDetail()) : store.closeMobileDetail()),
  'open-text-look': ({ store, el }) => openTextLook(el, store),
  'open-focus'({ store, id }) {
    if (id && id !== store.getState().selectedId) store.selectItem(id);
    store.toggleFocus(true);
  },
  'focus-timer-toggle': ({ store }) => store.toggleFocusTimer(),
  'focus-sound-open': ({ store, el }) => openFocusSound(el, store),
  'focus-summarise'({ store, event }) {
    if (!event?.isTrusted) return;
    if (!summaryOf(store.getState().selectedItem)) store.summariseInFocus();
    void openDrawer(store).then(() => document.getElementById('focus-keep-summary')?.scrollIntoView({ block: 'nearest' }));
  },
  'leave-focus': ({ store }) => store.toggleFocus(false),
  'focus-ask': ({ store }) => store.toggleFocusAsk(),
  'focus-ask-close': ({ store }) => store.closeFocusAsk(),
  'focus-stay': ({ store }) => store.stayInFocus(),
  'focus-go': ({ store }) => store.leaveFocusFor(),
  'focus-read-aloud': ({ store, el, event }) => {
    if (!event?.isTrusted || store.getState().selectedItem?.kind !== 'reading') return;
    const scroll = el.closest('.focus.is-reading')?.querySelector('.focus-scroll');
    store.toggleReadAloud(scroll?.querySelector('article > .prose'), scroll?.dataset.key);
  },
  'focus-read-aloud-stop': ({ store, event }) => {
    if (event?.isTrusted) store.stopReadAloud();
  },
  'focus-read-aloud-speed': ({ store, event }) => {
    if (event?.isTrusted) store.cycleReadAloudRate();
  },
  'open-post-picture': ({ store, root, el, id }) => openPostPicture(root, store.getState().items.find((item) => item.id === id), Number(el.dataset.at)),
  'focus-next': ({ store }) => store.stepFocus(1),
  'focus-done': ({ store }) => store.doneInFocus(),
  'toggle-highlights': ({ store }) => store.toggleHighlightsDrawer(),
  'open-highlight'({ store, id }) {
    const state = store.getState();
    if (isNarrow() && state.focus.isOpen && state.hasHighlightsDrawer) {
      store.toggleHighlightsDrawer();
      document.querySelector('.focus-scroll')?.focus({ preventScroll: true });
    }
    store.openHighlight(id);
  },
  'ask-note-topic'({store,event}) {
    const state = store.getState();
    const topic = state.query.trim();
    if (!event?.isTrusted || !hasAi(state) || state.isReadOnly || !topic || topic.length > 200) return;
    // Only prepare the question. The agent retrieves permitted notes after the person submits it.
    const draft = `Summarise my shared notes about ${JSON.stringify(topic)}. Search with notesOnly enabled and read the matching notes. Group my ideas, open questions and next steps. Cite each source and keep playback times. Exclude publisher text and say if coverage is incomplete. Do not save or change anything.`;
    store.openAsk(undefined, {isNew:true, draft, exampleLabel:true});
  },
  'download-highlights': ({ store, id }) => downloadHighlights(store.getState(), id),
  'remove-highlight': ({ store, id }) => store.removeHighlight(id),
  'note-highlight': ({ hooks, id, el }) => hooks.noteHighlight?.(id, el),
  'saved-view'({ store, el }) {
    const state = store.getState();
    if (state.section === 'feed' && state.statusFilter === 'saved') {
      store.showHighlights(el.dataset.view === 'highlights');
      return;
    }
    store.setSection('saved');
    store.showInProgress?.(el.dataset.view === 'in-progress');
    store.showHighlights(el.dataset.view === 'highlights');
    store.showJournal?.(el.dataset.view === 'journal');
  },
  'retry-article': ({ hooks, id }) => hooks.retryArticle?.(id),
  // The same, under a name of its own: with automatic fetching off, only the person asks the site.
  'get-article': ({ hooks, id }) => hooks.retryArticle?.(id),
};
