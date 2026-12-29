/** What the page itself has to do for Ask: where the conversation stands, and which text is selected. */
import { isAskShown } from './screen.js';

const TEXTS = '.reader-in .prose, .focus-scroll .prose';
/** The conversation's own scroller: in Focus beside the text, else in the side panel. */
const askBody = (root) => root.querySelector('.focus-ask-body') || root.querySelector('.panel-body.is-ask');
const SETTLE_MS = 150;
const MAX_SELECTED = 6000;
const GROWS_ITSELF = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content');

/** Pre-fill the Ask textarea with `draft` and place the cursor at the end without sending. */
export function applyAskDraft(box, draft, { keepExisting = false } = {}) {
  if (!box || typeof draft !== 'string' || !draft) return false;
  if (keepExisting && box.value) {
    box.focus?.({ preventScroll: true });
    box.setSelectionRange?.(box.value.length, box.value.length);
    return false;
  }
  box.value = draft;
  box.focus?.({ preventScroll: true });
  box.setSelectionRange?.(draft.length, draft.length);
  return true;
}

/** @param {{ root: HTMLElement, store: any }} options */
export function followAskPage({ root, store }) {
  let shown = '';
  let waiting = '';
  let appliedDraftSeq = 0;
  let timer;

  /** A new question goes to the top, and then its answer grows below it. Nothing moves while someone reads. */
  function standStill(state) {
    const { ask } = state;
    const isOpen = isAskShown(state);
    const next = isOpen ? `${ask.id} ${ask.conversation?.turns.at(-1)?.id || ''}` : '';
    if (next === shown) return;
    shown = next;
    const body = isOpen && askBody(root);
    if (!body) return;
    const last = /** @type {HTMLElement | null} */ (body.querySelector('.ask-turn:last-child'));
    body.scrollTop = last && last.previousElementSibling ? last.offsetTop - body.offsetTop - 12 : 0;
  }

  /** What waits for the person has its buttons in view, also on a phone. */
  function showCard(state) {
    const { ask } = state;
    const last = ask.conversation?.turns.at(-1);
    const card = last?.cards.findLast((one) => one.state === 'waiting');
    const next = isAskShown(state) && card ? `${card.id} ${last.state}` : '';
    if (next === waiting) return;
    waiting = next;
    if (next) askBody(root)?.querySelector(`[data-key="card-${card.id}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  function growBox() {
    const box = document.getElementById('ask-input');
    if (GROWS_ITSELF || !box) return;
    box.style.height = 'auto';
    box.style.height = `${box.scrollHeight}px`;
  }

  /** A click into the box of Ask takes the selection away from the text. It still counts until something else is selected there. */
  function noteSelection() {
    const selection = window.getSelection();
    const text = root.querySelector(TEXTS);
    const { selectedItem } = store.getState();
    if (!selection?.rangeCount || !text || !selectedItem) return;
    const range = selection.getRangeAt(0);
    if (!text.contains(range.commonAncestorContainer)) return;
    const words = selection.toString().trim();
    store.noteSelected(words && !selection.isCollapsed ? { item: selectedItem.id, text: words.slice(0, MAX_SELECTED) } : null);
  }

  function applyDraft(state) {
    const { ask } = state;
    if (!isAskShown(state) || !ask.draft || ask.draftSeq <= appliedDraftSeq) return;
    const box = document.getElementById('ask-input');
    if (!box) return;
    appliedDraftSeq = ask.draftSeq;
    const applied = applyAskDraft(box, ask.draft, { keepExisting: Boolean(ask.exampleLabel) });
    if (!applied && ask.exampleLabel) store.setAskExampleLabel?.(false);
    growBox();
  }

  /** The chooser names the model, so it is read again when the conversation, its last answer or the AI changes. */
  function followModels(state) {
    const { ask, server } = state;
    if (!isAskShown(state) || !server?.ask) return;
    const last = ask.conversation?.turns.at(-1);
    const assistant = server.ai?.roles?.assistant;
    const key = JSON.stringify([ask.id, ask.model, last?.id, last?.state, assistant?.label, assistant?.model, assistant?.state]);
    if (ask.modelsKey === key) return;
    ask.modelsKey = key;
    void store.loadAskModels?.();
  }

  store.subscribe((state) => {
    followModels(state);
    standStill(state);
    showCard(state);
    applyDraft(state);
    growBox();
  });
  root.addEventListener('input', (event) => {
    growBox();
    if (event?.target?.id === 'ask-input' && store.getState().ask?.exampleLabel) {
      store.setAskExampleLabel?.(false);
    }
  });
  document.addEventListener('selectionchange', () => {
    clearTimeout(timer);
    timer = setTimeout(noteSelection, SETTLE_MS);
  });
}
