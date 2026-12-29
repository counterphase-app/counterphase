/**
 * What the one-page Brief keeps up by itself: the header's clock, which changes its own text node once a minute and
 * nothing else (no render, no state), and the keys of a focused row (one listener for the page, none per row). The same
 * minute keeps every item's time on the page true (shared/itemTime.js); a hidden page waits until it is seen again.
 * It also tells the store which picks are on the screen, so that a later arrival never moves them, and which rows were
 * there for a few seconds, so that they are not New any more. That look runs only after the list changed or scrolled.
 * Neither derives the view: both read the store's raw state at most. The cleanup goes back through mountApp.
 */
import { clock } from '../../shared/text.js';
import { tickTimes } from '../../shared/itemTime.js';
import { FRESH_AWAY_MS, isReadingBrief } from './freshEdition.js';
import { boardActions, briefRowKey } from './boardActions.js';

/** Milliseconds to the start of the next minute. */
export const toNextMinute = (now = Date.now()) => 60_000 - (now % 60_000) + 5;

/** Sets the time in every Brief clock on the page. Only text nodes change. */
export function tickClock(root, now = Date.now()) {
  const text = clock(now);
  for (const node of root.querySelectorAll('[data-brief-clock]')) {
    if (node.firstChild?.nodeType === 3) {
      if (node.firstChild.nodeValue !== text) node.firstChild.nodeValue = text;
    } else node.textContent = text;
  }
}

/** The picks and the tiles down to the last one that can be seen now, in the order they stand: what stands above it cannot move without moving it. */
export function briefOnScreen(root) {
  const seen = (selector) => {
    const shown = [...root.querySelectorAll(selector)].map((node) => ({ id: node.dataset.id, box: node.getBoundingClientRect() })).filter(({ box }) => box.height > 0);
    return shown.slice(0, shown.findLastIndex(({ box }) => box.bottom > 0 && box.top < window.innerHeight) + 1).map(({ id }) => id);
  };
  return { rows: seen('.bd-rows > li[data-kind="feed"]'), tiles: seen('.mt-list > li') };
}

/** A row counts as seen when it was on the screen at this many looks in a row, this far apart: 4.5 seconds. */
const LOOKS = 3;
const LOOK_MS = 1500;

/** The rows drawn, and those of them with their middle inside the window and the box that scrolls them. */
export function rowsOnScreen(root) {
  const drawn = [...root.querySelectorAll('.bd-rows > li')].map((node) => ({ node, box: node.getBoundingClientRect() })).filter(({ box }) => box.height > 0);
  const frame = drawn[0]?.node.closest('.bd-rowsbox')?.getBoundingClientRect();
  const idOf = ({ node }) => node.dataset.id;
  return {
    drawn: drawn.map(idOf),
    onScreen: drawn.filter(({ box }) => {
      const middle = (box.top + box.bottom) / 2;
      return middle > Math.max(0, frame.top) && middle < Math.min(window.innerHeight, frame.bottom);
    }).map(idOf),
  };
}

export function followBrief(root, store) {
  let timer = null;
  let hiddenAt = null;
  const isHidden = () => document.visibilityState === 'hidden';
  const tick = () => {
    clearTimeout(timer);
    timer = null;
    if (isHidden()) return;
    tickClock(root);
    tickTimes(root);
    timer = setTimeout(tick, toNextMinute());
  };
  timer = setTimeout(tick, toNextMinute());
  store.setBriefSight?.(() => briefOnScreen(root));
  let looking = null;
  let looked = new Map();
  const look = () => {
    looking = null;
    if (isHidden() || store.peek().section !== 'today') {
      looked = new Map();
      return;
    }
    const { drawn, onScreen } = rowsOnScreen(root);
    looked = new Map(onScreen.map((id) => [id, (looked.get(id) || 0) + 1]));
    if (onScreen.some((id) => looked.get(id) < LOOKS)) lookSoon();
    else if (onScreen.length) store.seeBriefRows?.(onScreen, { drawn });
  };
  const lookSoon = () => { looking ||= setTimeout(look, LOOK_MS); };
  let listed = [];
  const stopFollowing = store.subscribe?.(() => {
    const { section, items, briefHold, briefPicks } = store.peek();
    const now = [section, items, briefHold, briefPicks];
    if (now.every((one, index) => one === listed[index])) return;
    listed = now;
    if (section === 'today') lookSoon();
    else looked = new Map();
  });
  if (store.peek().section === 'today') lookSoon();
  // Opened or acted on: seen. After the press itself, so that its own row is still there for it.
  const onClick = ({ target }) => {
    const id = target instanceof Element && target.closest('.br.is-new')?.dataset.id;
    if (id) setTimeout(() => store.seeBriefRows?.([id]), 0);
  };
  const run = (act, context) => boardActions[act]?.(context);
  // Raw state only (store.peek): a key anywhere in the app must not derive the view.
  const onKey = (event) => {
    if (store.peek().section !== 'today') return;
    store.holdBrief?.();
    briefRowKey(event, { store, root, run });
  };
  const onPress = () => {
    if (store.peek().section === 'today') store.holdBrief?.();
  };
  // What was seen and scrolled past stays too.
  let frame = 0;
  const onScroll = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      onPress();
      if (store.peek().section === 'today') lookSoon();
    });
  };
  const onVisible = () => {
    if (isHidden()) {
      hiddenAt = Date.now();
      return;
    }
    tick();
    lookSoon();
    // Back after a while: nobody remembers where a row stood, so the picks are the ones of now.
    if (hiddenAt && Date.now() - hiddenAt >= FRESH_AWAY_MS && !isReadingBrief(store.peek())) store.showNewInBrief?.();
    hiddenAt = null;
  };
  root.addEventListener('keydown', onKey, true);
  root.addEventListener('pointerdown', onPress, true);
  root.addEventListener('click', onClick, true);
  root.addEventListener('scroll', onScroll, { capture: true, passive: true });
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    clearTimeout(timer);
    clearTimeout(looking);
    stopFollowing?.();
    store.setBriefSight?.(null);
    root.removeEventListener('keydown', onKey, true);
    root.removeEventListener('pointerdown', onPress, true);
    root.removeEventListener('click', onClick, true);
    root.removeEventListener('scroll', onScroll, true);
    cancelAnimationFrame(frame);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
