const ROW = '[data-action="select-item"][data-id]';
const MAX_VISIBLE = 48;
const NEARBY_ROWS = 4;
const IDLE_MS = 30_000;
const REPORT_MS = 8000;

/** Report only item ids that are visible in the current list. This also works when the list mounts rows as it scrolls. */
export function followSummaryViewport(root, store, call) {
  const list = root.querySelector('[data-part="list"]');
  const viewer = crypto.randomUUID();
  const seen = new Set();
  let lastInput = Date.now();
  let pending = null;
  const ids = () => [...new Set([...seen].filter(node => list.contains(node))
    .sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
    .map(node => node.dataset.id))].slice(0, MAX_VISIBLE);
  const active = () => document.visibilityState === 'visible' && !store.peek().start.isOpen;

  function nearby(visible) {
    if (!visible.length) return [];
    const rows = [...new Set([...list.querySelectorAll(ROW)]
      .filter((row) => !row.closest('details:not([open])')).map((row) => row.dataset.id))];
    const first = rows.indexOf(visible[0]);
    const last = rows.indexOf(visible.at(-1));
    if (first < 0 || last < first) return [];
    return [...rows.slice(Math.max(0, first - NEARBY_ROWS), first), ...rows.slice(last + 1, last + 1 + NEARBY_ROWS)];
  }

  function report() {
    clearTimeout(pending);
    pending = null;
    const { ready, server, items } = store.peek();
    if (!ready || !server.ai) return;
    const socialIds = new Set((items || []).filter(item => item?.kind === 'social').map(item => item.id));
    const nonSocial = list => list.filter(id => !socialIds.has(id));
    const shown = active();
    const visible = shown ? nonSocial(ids()) : [];
    const priority = shown ? nonSocial(JSON.parse(list.querySelector('[data-summary-top]')?.dataset.summaryTop || '[]')) : [];
    void call('/api/ai/visible-summaries', {
      viewer, ids: visible, priority, nearby: nonSocial(nearby(visible)), idle: !shown || Date.now() - lastInput >= IDLE_MS,
    }).catch(() => {});
  }
  /** A hidden page shows nothing: it says so once, when it goes behind, and asks no more until it is back. */
  const reportIfSeen = () => {
    if (document.visibilityState !== 'hidden') report();
  };
  function soon() {
    if (pending === null) pending = setTimeout(() => { pending = null; reportIfSeen(); }, 250);
  }
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) seen.add(entry.target);
      else seen.delete(entry.target);
    }
    soon();
  });
  const rowsIn = (node) => node instanceof Element
    ? [...(node.matches(ROW) ? [node] : []), ...node.querySelectorAll(ROW)] : [];
  const changes = new MutationObserver((entries) => {
    for (const entry of entries) {
      for (const node of entry.removedNodes) for (const row of rowsIn(node)) {
        seen.delete(row);
        observer.unobserve(row);
      }
      for (const node of entry.addedNodes) for (const row of rowsIn(node)) observer.observe(row);
    }
  });
  changes.observe(list, { childList: true, subtree: true });
  for (const row of list.querySelectorAll(ROW)) observer.observe(row);
  let whenIdle = null;
  function onInput(event) {
    if (!event.isTrusted) return;
    const wasIdle = Date.now() - lastInput >= IDLE_MS;
    lastInput = Date.now();
    if (wasIdle) soon();
    clearTimeout(whenIdle);
    whenIdle = setTimeout(reportIfSeen, IDLE_MS);
  }
  for (const event of ['pointerdown', 'keydown', 'wheel', 'touchmove']) {
    root.addEventListener(event, onInput, { capture: true, passive: true });
  }
  document.addEventListener('visibilitychange', report);
  let heartbeat = setInterval(reportIfSeen, REPORT_MS);
  window.addEventListener('pagehide', () => {
    clearInterval(heartbeat);
    clearTimeout(whenIdle);
    clearTimeout(pending);
  });
  window.addEventListener('pageshow', ({ persisted }) => {
    if (persisted) heartbeat = setInterval(reportIfSeen, REPORT_MS);
  });
  return () => active() ? ids() : [];
}
