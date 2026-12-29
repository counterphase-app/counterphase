import { isNarrow } from '../shared/widths.js';

/** On a phone the way back gets the focus when an item opens. */
export const focusReader = () => !isNarrow() && document.querySelector('.reader-in')?.focus({ preventScroll: true });

/** How long a setting is held in view while the rest of its page arrives. */
const SETTLES_MS = 3000;
let letGo = () => {};

/** Its control, or the row itself when there is nothing to change. */
export function focusSetting(id) {
  letGo();
  let isFocused = false;
  const focus = () => {
    const row = document.getElementById(`setting-${id}`);
    // A search result bears the same id as the row it leads to, and is about to be drawn away.
    if (!row || row.querySelector('.setting-open')) return;
    if (!isFocused) (row.querySelector(':is(button, select, input):enabled, a[href]') || row).focus({ preventScroll: true });
    isFocused = true;
    row.scrollIntoView?.({ block: 'center' });
  };
  focus();
  // The page is drawn in a microtask after the change (state/store.js), and only then is the row of another section there.
  queueMicrotask(focus);
  if (typeof MutationObserver === 'undefined') return;
  // The first time after a reload, lists above the row arrive from the server later and push it down. It is put back
  // until the page has had time to fill, or until the person scrolls, presses or types.
  const observer = new MutationObserver(focus);
  const events = ['wheel', 'pointerdown', 'keydown', 'touchstart'];
  const stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    for (const name of events) document.removeEventListener(name, stop, true);
  };
  const timer = setTimeout(stop, SETTLES_MS);
  for (const name of events) document.addEventListener(name, stop, { capture: true, passive: true });
  observer.observe(document.body, { childList: true, subtree: true });
  letGo = stop;
}

/**
 * Someone who only uses the keyboard must never lose their place. When the control they used is gone after a
 * change, the focus goes to the one they used before it, or else to the open row.
 */
export function followFocus(root) {
  const trail = [];
  // After a tap the page can give the focus to a button, such as the way back. Only the keyboard needs to see where.
  const page = document.documentElement;
  document.addEventListener('pointerdown', () => void (page.dataset.pointer = 'on'), { capture: true, passive: true });
  document.addEventListener('keydown', () => void delete page.dataset.pointer, { capture: true });
  root.addEventListener('focusin', ({ target }) => {
    trail.splice(0, trail.length, target, ...trail.filter((entry) => entry !== target && entry.isConnected).slice(0, 4));
  });
  // A click on the cross of a notice must not take the focus out of a text.
  root.addEventListener('mousedown', (event) => {
    if (event.target.closest('[data-action="dismiss-toast"]')) event.preventDefault();
  });
  return function restore(hadFocus) {
    if (!hadFocus || (document.activeElement && document.activeElement !== document.body)) return;
    const row = trail[0]?.closest('.choice-list li');
    const next = trail[0]?.isConnected && trail[0].disabled
      ? row?.querySelector('input:enabled, button:enabled')
      : trail.find((entry) => entry.isConnected && !entry.disabled && !entry.closest('[inert]') && entry.getClientRects().length);
    (next || root.querySelector('.modal-card input:enabled, .modal-card button:enabled') || root.querySelector('.item-card.is-selected :is(.item, .open), [data-feed-type].on .open'))?.focus({ preventScroll: true });
  };
}
