import { focusSoon } from '../../shared/focusSoon.js';
import { formatTime } from '../../shared/html.js';
import { focusTurn } from './state.js';

const RETURN_MS = 2500;

/** What Focus needs besides its HTML: the clock, and the focus of the keyboard on the text so that the space bar scrolls. */
export function followFocusMode(root, store) {
  let shownFor = null;
  let before = null;
  let ticking = null;
  let wasAsking = false;
  let wasLeaving = false;

  const paintClock = () => {
    const left = store.tickFocus();
    const clock = root.querySelector('[data-focus-clock]');
    if (clock) clock.textContent = formatTime(left);
    const turn = root.querySelector('.focus-turn');
    if (turn) turn.setAttribute('stroke-dashoffset', String(100 - (focusTurn(store.getState().focus) || 0) * 100));
  };

  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || !store.getState().focus.isOpen) return;
    const dialog = event.target.closest('.focus');
    if (!dialog) return;
    const controls = [...dialog.querySelectorAll('button:enabled, textarea:enabled, a[href], [tabindex="0"]')]
      .filter((element) => element.getClientRects().length);
    const edge = event.shiftKey ? controls[0] : controls.at(-1);
    if (event.target !== edge) return;
    event.preventDefault();
    (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
  });

  const stop = new AbortController();
  const { signal } = stop;
  const silence = () => {
    store.stopReadAloud();
    store.silenceFocus();
  };

  // Where the open mail was scrolled to. Its frame is drawn again after Focus, and has its height only a moment later.
  // An article goes back to the passage by itself (reader/position.js).
  let place = null;
  let returning = null;
  root.addEventListener('scroll', ({ target }) => {
    if (!returning && target.matches?.('.detail-col:not(.link-pane)') && !store.getState().focus.isOpen) place = { id: store.getState().selectedId, top: target.scrollTop };
  }, { capture: true, passive: true, signal });
  function returnToPlace() {
    const { id, top } = place || {};
    if (!top || id !== store.getState().selectedId || store.getState().selectedItem?.kind !== 'mail') return;
    const until = performance.now() + RETURN_MS;
    const here = returning = new AbortController();
    const end = () => {
      here.abort();
      if (returning === here) returning = null;
    };
    const again = () => {
      if (here.signal.aborted) return;
      const column = root.querySelector('.detail-col:not(.link-pane)');
      if (store.getState().focus.isOpen || store.getState().selectedId !== id) return end();
      // The page is drawn a frame later than the state changes.
      if (column && Math.abs(column.scrollTop - top) > 1) column.scrollTop = top;
      if (performance.now() < until) requestAnimationFrame(again);
      else end();
    };
    requestAnimationFrame(() => {
      // Only now: the press that left Focus is still on its way.
      for (const name of ['wheel', 'touchstart', 'keydown', 'pointerdown']) root.addEventListener(name, end, { once: true, capture: true, passive: true, signal: here.signal });
      again();
    });
  }

  // A picture opens larger. Escape or a click closes it, and Focus stays.
  root.addEventListener('click', (event) => {
    const image = event.target.closest?.('.focus-scroll article img');
    if (!image || image.matches('.is-sign') || image.closest('a, button') || !image.closest('.prose')) return;
    const box = document.createElement('dialog');
    box.className = 'focus-lightbox';
    box.setAttribute('aria-label', image.alt || 'Picture');
    const large = new Image();
    large.src = image.src;
    large.alt = image.alt;
    const words = document.createElement('p');
    words.textContent = image.alt;
    box.append(large, words);
    box.addEventListener('click', () => box.close());
    box.addEventListener('keydown', (one) => one.stopPropagation());
    box.addEventListener('close', () => box.remove(), { once: true });
    document.body.append(box);
    box.showModal();
  }, { signal });
  globalThis.speechSynthesis?.addEventListener('voiceschanged', store.refreshReadAloudVoices, { signal });
  document.addEventListener('play', silence, { capture: true, signal });
  document.addEventListener('visibilitychange', () => {
    // The background sound and the timer go on behind another tab.
    if (document.hidden) store.stopReadAloud();
  }, { signal });
  window.addEventListener('pagehide', silence, { signal });

  const unsubscribe = store.subscribe((state) => {
    if (store.checkReadAloud()) return;
    if ((!state.focus.isOpen || !state.selectedItem || state.podcast.playingId || state.podcast.loading) && store.silenceFocus()) return;
    const id = state.focus.isOpen ? state.selectedId : null;
    if (state.focus.runningSince !== null && !ticking) ticking = setInterval(paintClock, 1000);
    if (state.focus.runningSince === null && ticking) ticking = clearInterval(ticking);
    if (state.focus.runningSince !== null) queueMicrotask(paintClock);
    // Ask is about the item it was opened on. Another one in Focus closes it.
    if (state.focus.isAsking && state.focus.askFor !== state.selectedId) return store.closeFocusAsk();
    if (state.focus.isOpen && Boolean(state.focus.isAsking) !== wasAsking) {
      wasAsking = Boolean(state.focus.isAsking);
      // The cursor goes in its box, and back to the text, where the space bar scrolls.
      if (wasAsking) requestAnimationFrame(() => (root.querySelector('.focus-ask #ask-input') || root.querySelector('.focus-ask [data-action="focus-ask-close"]'))?.focus({ preventScroll: true }));
      else focusSoon(root, '.focus-scroll');
    } else if (!state.focus.isOpen) wasAsking = false;
    // “This leaves Focus.” starts on Stay; after it the cursor is back in the box.
    const isLeaving = Boolean(state.focus.isAsking && state.focus.isLeaving);
    if (isLeaving !== wasLeaving) focusSoon(root, isLeaving ? '.focus-ask-leave .btn' : '.focus-ask #ask-input');
    wasLeaving = isLeaving;
    if (id === shownFor) return;
    const wasOpen = shownFor !== null;
    shownFor = id;
    if (id) {
      if (!wasOpen) before = document.activeElement;
      root.querySelector('.focus-scroll')?.focus({ preventScroll: true });
    } else {
      const target = before?.isConnected ? before : root.querySelector('.reader-in, .item-card.is-selected .item');
      target?.focus({ preventScroll: true });
      before = null;
      returnToPlace();
    }
  });
  return () => {
    stop.abort();
    unsubscribe();
    clearInterval(ticking);
    silence();
  };
}
