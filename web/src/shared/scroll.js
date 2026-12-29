/** Scrolling that stays in the pane. `scrollIntoView` moves every box around an element, also the frame of the page. */

const scrollerOf = (el) => {
  for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
    if (box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY)) return box;
  }
  return null;
};

/** As little as is needed to see it, with the room that its style asks for around it. @param {Element | null | undefined} el */
export function scrollInPane(el) {
  const box = el?.getClientRects().length ? scrollerOf(el) : null;
  if (!el || !box) return;
  const area = el.getBoundingClientRect();
  const { top } = box.getBoundingClientRect();
  const style = getComputedStyle(el);
  const above = area.top - (parseFloat(style.scrollMarginTop) || 0) - top;
  const below = area.bottom + (parseFloat(style.scrollMarginBottom) || 0) - top - box.clientHeight;
  if (above < 0 && below < 0) box.scrollBy({ top: Math.max(above, below) });
  else if (above > 0 && below > 0) box.scrollBy({ top: Math.min(above, below) });
}

/**
 * The frame fills the window and never scrolls: only its panes do. Its style says so (frame/shell.css). This takes back
 * what an older browser or something outside the frame still moves. On a phone the keyboard may move the page.
 * @param {HTMLElement} root @param {() => boolean} isPhone
 */
export function keepFrameStill(root, isPhone) {
  document.addEventListener('scroll', ({ target }) => {
    const box = target === document ? document.scrollingElement : target;
    if ((box !== root && box !== document.scrollingElement) || isPhone()) return;
    if (box.scrollTop || box.scrollLeft) box.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, { capture: true, passive: true });
}
