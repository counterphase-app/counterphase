/**
 * "Top" and "Bottom" over a long list or a long text, the Home and End keys (and ⌘↑ ⌘↓ on a Mac, Ctrl+Home and
 * Ctrl+End elsewhere), and the place's name in the header. They only scroll: the selection and the focus stay.
 */
import { isMacPlatform, keyCap } from '../shared/shortcuts.js';

/** Screens scrolled before "Top" shows, and how many screens long a list is before "Bottom" shows beside it. */
export const TOP_AFTER = 2;
export const BOTTOM_FROM = 5;

/** @param {{ top: number, height: number, full: number }} at   Scrolled by, on screen, and in all */
export function jumpButtons({ top, height, full }) {
  const isDown = height > 0 && top > height * TOP_AFTER;
  return { top: isDown, bottom: isDown && full > height * BOTTOM_FROM && full - top - height > height / 2 };
}

const isMac = () => !globalThis.window || isMacPlatform(globalThis.window.navigator);

/** 'top', 'bottom', or '' for a key that means neither. */
export function jumpOf({ key, metaKey, ctrlKey, altKey, shiftKey }, mac = isMac()) {
  if (altKey || shiftKey) return '';
  const where = key === 'Home' ? 'top' : key === 'End' ? 'bottom' : '';
  if (where) return (mac ? !metaKey && !ctrlKey : !metaKey) ? where : '';
  if (!mac || !metaKey || ctrlKey) return '';
  return key === 'ArrowUp' ? 'top' : key === 'ArrowDown' ? 'bottom' : '';
}

/** Where keys and dialogs of their own are. */
const ELSEWHERE = '.panel, dialog, .pop, [role="dialog"], [role="menu"]';
const WHAT = { list: 'the list', reader: 'the text' };

/** The page that is mounted, for the keys. */
let mounted = null;
export const pressJump = (where, target) => Boolean(mounted?.press(where, target));

/**
 * @param {HTMLElement} root
 * @param {() => Element | null} listScroller   The element that scrolls the list on screen
 */
export function createListJump(root, listScroller) {
  const scrollerOf = {
    // Only lists: not the Brief, Settings or one item at a time.
    list: () => {
      const scroller = listScroller();
      return scroller?.closest('.feed-col.is-list:not(.is-flow)') ? scroller : null;
    },
    reader: () => root.querySelector('.detail-col:not(.is-empty)'),
  };
  const boxes = Object.keys(scrollerOf).map((name) => {
    const box = document.createElement('div');
    box.className = 'list-jump';
    box.dataset.jumpFor = name;
    box.hidden = true;
    const button = (where, label, arrow) => {
      const keys = `${where === 'top' ? 'Home' : 'End'} or ${keyCap(isMac() ? (where === 'top' ? '⌘↑' : '⌘↓') : (where === 'top' ? '⌘Home' : '⌘End'))}`;
      return `<button type="button" data-jump="${where}" aria-label="Go to the ${where} of ${WHAT[name]}" title="${label} (${keys})"><span aria-hidden="true">${arrow}</span>${label}</button>`;
    };
    box.innerHTML = button('top', 'Top', '↑') + button('bottom', 'Bottom', '↓');
    root.append(box);
    return { name, box };
  });

  function refresh() {
    for (const { name, box } of boxes) {
      const scroller = scrollerOf[name]();
      const rect = scroller?.getBoundingClientRect();
      const show = rect?.width && rect.height
        ? jumpButtons({ top: scroller.scrollTop, height: scroller.clientHeight, full: scroller.scrollHeight })
        : { top: false, bottom: false };
      // A button that goes must not take the keyboard with it.
      const held = box.contains(document.activeElement) ? document.activeElement : null;
      for (const button of box.children) button.hidden = !show[button.dataset.jump];
      box.hidden = !show.top;
      if (held && (held.hidden || box.hidden)) {
        const other = [...box.children].find((button) => !button.hidden);
        if (other && !box.hidden) other.focus({ preventScroll: true });
        else scroller?.querySelector('.cu-row.on .cu-main, [data-action="select-item"][aria-current="true"], [data-action="select-item"]')?.focus({ preventScroll: true });
      }
      if (box.hidden) continue;
      box.style.right = `${Math.max(8, window.innerWidth - rect.right + 14)}px`;
      box.style.bottom = `${Math.max(8, window.innerHeight - rect.bottom + 14)}px`;
    }
  }

  /** Each new jump, and anything else the person does, is a new turn: an earlier "Bottom" then leaves the list alone. */
  let turn = 0;
  for (const type of ['keydown', 'pointerdown', 'wheel', 'touchstart']) window.addEventListener(type, () => { turn += 1; }, { capture: true, passive: true });

  /**
   * A long list draws only the rows near the screen, so its length is only known on the way down: a few more frames
   * reach the real end.
   */
  function go(name, where, mine = ++turn, tries = 0) {
    const scroller = scrollerOf[name]();
    if (!scroller) return false;
    const length = scroller.scrollHeight;
    scroller.scrollTop = where === 'top' ? 0 : length;
    if (where === 'bottom' && tries < 8) {
      requestAnimationFrame(() => {
        const now = scrollerOf[name]();
        if (mine === turn && now && (now.scrollHeight !== length || now.scrollHeight - now.scrollTop - now.clientHeight > 2)) go(name, where, mine, tries + 1);
      });
    }
    return true;
  }

  // A press with the pointer leaves the keyboard where it was.
  root.addEventListener('mousedown', (event) => {
    if (event.target.closest?.('.list-jump')) event.preventDefault();
  });
  root.addEventListener('click', ({ target }) => {
    const button = target.closest?.('.list-jump [data-jump]');
    if (button) return go(button.parentElement.dataset.jumpFor, button.dataset.jump);
    // The name of the place: over its list, or its own button in the header while it is already open.
    const name = target.closest?.('.feed-col .list-title > h1, [data-action="nav"][aria-current="page"]');
    // The name of Mail opens its accounts.
    if (!name || target.closest('.list-title h1 button')) return;
    // After what the press itself changes, such as the list going back to all.
    requestAnimationFrame(() => requestAnimationFrame(() => go('list', 'top')));
  }, true);
  root.addEventListener('scroll', refresh, { capture: true, passive: true });
  window.addEventListener('resize', refresh, { passive: true });

  mounted = {
    refresh,
    /** A key: on the text when the focus is in it or nothing else is on screen, else on the list. */
    press(where, target) {
      if (target?.closest?.(ELSEWHERE)) return false;
      const list = scrollerOf.list();
      const inReader = Boolean(target?.closest?.('.detail-col')) || (!list?.getBoundingClientRect().height && Boolean(scrollerOf.reader()));
      return go(inReader ? 'reader' : 'list', where);
    },
  };
  return mounted;
}
