/** Keeps Flow at the item that is selected, and selects the item that the person scrolled to. */
const SETTLE_MS = 90;

const isStill = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const pagesOf = (flow) => /** @type {HTMLElement[]} */ ([...flow.querySelectorAll('.flow-page')]);
const pageAt = (flow) => pagesOf(flow).findLast((page) => page.offsetTop <= flow.scrollTop + flow.clientHeight / 2);

/** One page on, or back. @param {HTMLElement} flow */
export function stepFlow(flow, delta) {
  const pages = pagesOf(flow);
  const target = delta === 0 ? pages[0] : pages[pages.indexOf(/** @type {HTMLElement} */ (pageAt(flow))) + delta];
  if (target) flow.scrollTo({ top: target.offsetTop, behavior: isStill() || delta === 0 ? 'instant' : 'smooth' });
}

/** @param {HTMLElement} root @param {any} store */
export function followFlow(root, store) {
  let timer = null;
  let shown = null;
  /** What the person scrolled to, or what was asked for. */
  let at = null;
  let pagesBefore = '';
  let covered = false;

  function settle(flow) {
    if (covered) return;
    const id = pageAt(flow)?.dataset.id;
    // At the end nothing new is selected.
    if (!id || id === at) return;
    at = id;
    store.lookAt(id);
  }

  root.addEventListener('scroll', ({ target }) => {
    if (!target.matches?.('.flow')) return;
    clearTimeout(timer);
    timer = setTimeout(() => target.isConnected && target.clientHeight && settle(target), SETTLE_MS);
  }, { capture: true, passive: true });

  store.subscribe(({ selectedId, mobileDetailOpen }) => {
    covered = mobileDetailOpen;
    const flow = root.querySelector('.flow');
    const isNew = flow !== shown;
    shown = flow;
    if (!flow) return;
    const pages = pagesOf(flow);
    const ids = pages.map(({ dataset }) => dataset.id).join();
    // A page before this one can have gone.
    const isMoved = ids !== pagesBefore;
    pagesBefore = ids;
    if (!isNew && !isMoved && selectedId === at) return;
    const page = pages.find(({ dataset }) => dataset.id === selectedId);
    at = selectedId;
    if (!page) {
      // The next one is in the place of the one that went.
      if (isNew) flow.scrollTop = 0;
      else setTimeout(() => flow.isConnected && settle(flow));
      return;
    }
    // Where an item went away, the next one is already in its place.
    if (Math.abs(page.offsetTop - flow.scrollTop) > 2) flow.scrollTo({ top: page.offsetTop, behavior: 'instant' });
  });
}
