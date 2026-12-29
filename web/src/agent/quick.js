/**
 * What the person says that needs no AI: it happens at once, through the same rows as the keys (frame/keys.js). Only
 * whole, exact sentences, and only when they do what they say: "archive this" never brings an archived item back.
 */
import { rowFor } from '../frame/keys.js';
import { scrollPage } from './hands.js';

const ORDINALS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, '1st': 1, '2nd': 2, '3rd': 3, '4th': 4, '5th': 5, one: 1, two: 2, three: 3, four: 4, five: 5, last: -1 };
const THIS = '(?: (?:this|it|that)(?: one)?)?';
const NO_EFFECT = 'That doesn’t do anything here.';
const noEffect = () => ({ says: NO_EFFECT, isProblem: true });

/** Lower case, without the punctuation that dictation adds, and without a "please" at either end. */
export const plainWords = (text) => String(text || '').toLowerCase().replace(/[’']/g, '').replace(/[.,!?;:]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^please /, '').replace(/ please$/, '');

/** @param {{ store: any, root: HTMLElement, hooks?: any }} parts @returns {(text: string) => { says: string, undo?: () => void, isProblem?: boolean } | null} */
export function createQuick({ store, root, hooks = {} }) {
  const now = () => store.getState();
  /** Through the row of a key, when it is there and does what was said. */
  const byKey = (key, says, isRight = () => true) => () => {
    const state = now();
    const row = rowFor(key, state);
    if (!row || !isRight(state)) return null;
    const was = new Set(state.undoStack);
    row.run({ store, state, hooks, event: {} });
    // A mail gets its entry only when its mailbox answered, so the first one after this is found at Undo. That one,
    // also when something else came after it, as in hands.js.
    function undo() {
      const mine = now().undoStack.find((entry) => !was.has(entry));
      if (!mine) return false;
      if (mine.run || mine.step) store.undoOne(mine);
      else if (now().undoStack.at(-1) === mine) store.undo();
      else return false;
      return true;
    }
    return { says, ...(row.group === 'item' ? { undo } : {}) };
  };
  const item = (state) => state.selectedItem;
  const rows = () => [...root.querySelectorAll('[data-action="select-item"]')].filter((one) => one.getClientRects().length && !one.closest('[inert], .agent-bar'));
  function openNth(n) {
    const all = rows();
    const el = n < 0 ? all.at(n) : all[n - 1];
    if (!el) return null;
    el.click();
    return { says: 'Opened' };
  }
  function goTo(name) {
    const place = now().places.find(({ id, label }) => label.toLowerCase() === name || (id === 'calendar' && name === 'calendar'));
    if (!place) return null;
    store.setSection(place.sections[0]);
    return { says: place.label };
  }
  function stepCalendar(count, says) {
    const before = now().calendar?.day;
    store.goToDay(count);
    return now().calendar?.day !== before ? { says } : noEffect();
  }
  const stepMove = (key, count, says) => () => {
    const state = now();
    if (state.place.id === 'calendar') return stepCalendar(count, says);
    const before = state.selectedId;
    const did = byKey(key, says)();
    if (!did) return noEffect();
    return now().selectedId !== before ? did : noEffect();
  };
  const stepBack = () => {
    if (now().place.id === 'calendar') return stepCalendar(-1, 'Back');
    return history.length > 1 ? (history.back(), { says: 'Back' }) : noEffect();
  };
  const openHere = () => {
    const state = now();
    const before = state.place.id === 'calendar' ? state.calendar?.card : { id: state.openedId, mobile: state.mobileDetailOpen, section: state.section };
    const did = byKey('o', 'Opened')();
    if (!did) return noEffect();
    const after = now();
    const changed = state.place.id === 'calendar'
      ? after.calendar?.card !== before
      : after.openedId !== before.id || after.mobileDetailOpen !== before.mobile || after.section !== before.section;
    return changed ? did : noEffect();
  };

  /** @type {[RegExp, (...found: string[]) => ({ says: string, undo?: () => void, isProblem?: boolean } | null)][]} */
  const SAID = [
    [/^(?:next|next one|the next one)$/, stepMove('j', 1, 'Next')],
    [/^(?:previous|previous one|the previous one)$/, stepMove('k', -1, 'Previous')],
    [new RegExp(`^open${THIS}$`), openHere],
    [/^open (?:the )?(\w+)(?: one| mail| item)?$/, (word) => (ORDINALS[word] ? openNth(ORDINALS[word]) : goTo(word))],
    [new RegExp(`^(?:archive|done with|mark${THIS} as done)${THIS}$`), byKey('e', 'Archived', (state) => item(state)?.status === 'active')],
    [new RegExp(`^save${THIS}(?: for later)?$`), byKey('q', 'Saved', (state) => item(state) && !item(state).saved)],
    [new RegExp(`^mark${THIS} (?:as )?read$`), byKey('m', 'Marked as read', (state) => item(state)?.kind === 'mail' && !item(state).read)],
    [new RegExp(`^mark${THIS} (?:as )?unread$`), byKey('m', 'Marked as unread', (state) => item(state)?.kind === 'mail' && Boolean(item(state).read))],
    [/^(?:go to|show|show me) (?:the )?(\w+)$/, (word) => goTo(word)],
    [/^back$/, stepBack],
    [/^go back$/, () => (history.length > 1 ? (history.back(), { says: 'Back' }) : noEffect())],
    [/^(?:play|play it|play this|pause|pause it|resume)$/, byKey('P', 'Play or pause')],
    [/^(?:undo|undo that|undo it)$/, () => (now().undoStack.length ? (store.undo(), { says: 'Undone' }) : null)],
    [/^more like this$/, byKey('+', 'More like this')],
    [/^less like this$/, byKey('-', 'Less like this')],
    [/^scroll (down|up)$|^scroll to the (top|bottom)$/, (way, end) => (scrollPage(root, /** @type {any} */ (way || end)), { says: 'Scrolled' })],
  ];

  return function quick(text) {
    const said = plainWords(text);
    const state = now();
    // Only the person can use a window that is open, and a page that only reads changes nothing.
    if (!said || said.length > 40 || document.querySelector('dialog[open]') || state.start?.isOpen) return null;
    for (const [pattern, run] of SAID) {
      const found = pattern.exec(said);
      if (found) return run(...found.slice(1));
    }
    return null;
  };
}
