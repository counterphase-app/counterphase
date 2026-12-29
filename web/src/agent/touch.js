/** A short ring around what an agent touches, so that the person sees where it is. It stands above the page and takes no clicks. */
const SHOWN_MS = 1100;

/** @param {Element} el */
export function touch(el) {
  const ring = document.createElement('div');
  ring.className = 'agent-touch';
  ring.setAttribute('aria-hidden', 'true');
  document.body.append(ring);
  const end = performance.now() + SHOWN_MS;
  (function follow() {
    const box = el.isConnected && el.getClientRects().length ? el.getBoundingClientRect() : null;
    if (!box || performance.now() > end) return ring.remove();
    const head = el.closest('.detail-col')?.querySelector('.reader-head');
    const minTop = head ? head.getBoundingClientRect().bottom : 0;
    const top = Math.max(box.top - 4, minTop);
    const height = Math.max(0, box.bottom + 4 - top);
    if (height < 8) {
      ring.style.opacity = '0';
    } else {
      ring.style.opacity = '';
      Object.assign(ring.style, { transform: `translate(${box.left - 4}px, ${top}px)`, width: `${box.width + 8}px`, height: `${height}px` });
    }
    return void setTimeout(follow, 30);
  })();
}
