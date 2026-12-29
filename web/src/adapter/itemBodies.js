/**
 * Fetches omitted bodies on open and ahead for nearby rows, and resolves server-side body-text matches
 * for the active list filter without blocking typing.
 */
import { createPrefetchRows } from '../shared/prefetchRows.js';

const PREFETCH_SECTIONS = new Set(['today', 'feed', 'mail', 'reading', 'podcast', 'video', 'saved']);
const FILTER_DEBOUNCE_MS = 120;
const PREFETCH_LIMIT = 2;

/**
 * @param {{
 *   store: any,
 *   fetchBody: (id: string) => Promise<{ body?: string }>,
 *   findBodyMatches?: (query: string, options?: { signal?: AbortSignal }) => Promise<{ q?: string, ids?: string[] }>,
 *   filterDebounceMs?: number,
 * }} options
 */
export function followItemBodies({ store, fetchBody, findBodyMatches, filterDebounceMs = FILTER_DEBOUNCE_MS }) {
  const inflight = new Set();
  const failed = new Set();
  const prefetchRows = createPrefetchRows();
  let stopped = false;
  let selectedId = '';
  let lastQuery = '';
  let lastItemsRef = null;
  let filterTimer = null;
  let filterAbort = null;

  function needsBody(state, item) {
    if (!item?.bodyOmitted) return false;
    // Server Mail already loads the full message through `/api/mail/message` when opened.
    if (item.kind === 'mail' && state.mail?.isOn) return false;
    return true;
  }

  function load(id) {
    if (stopped || !id || inflight.has(id) || failed.has(id)) return;
    inflight.add(id);
    void Promise.resolve(fetchBody(id))
      .then((answer) => {
        if (stopped) return;
        if (typeof answer?.body === 'string') store.setItemBody(id, answer.body, { silent: id !== selectedId });
      })
      .catch(() => {
        failed.add(id);
      })
      .finally(() => {
        inflight.delete(id);
      });
  }

  function cancelFilter() {
    clearTimeout(filterTimer);
    filterTimer = null;
    filterAbort?.abort();
    filterAbort = null;
  }

  function scheduleBodyMatch(q) {
    cancelFilter();
    if (!q || !findBodyMatches) {
      store.setBodyMatches?.('', []);
      return;
    }
    const run = () => {
      if (stopped || lastQuery !== q) return;
      const controller = new AbortController();
      filterAbort = controller;
      void Promise.resolve(findBodyMatches(q, { signal: controller.signal }))
        .then((answer) => {
          if (stopped || controller.signal.aborted || lastQuery !== q) return;
          if (Array.isArray(answer?.ids)) store.setBodyMatches?.(q, answer.ids);
        })
        .catch(() => {});
    };
    if (filterDebounceMs <= 0) run();
    else filterTimer = setTimeout(run, filterDebounceMs);
  }

  function update(state) {
    if (stopped || !state.isServerMode || !state.ready || state.isReadOnly) return;
    const selected = state.selectedItem;
    selectedId = selected?.id || '';
    if (needsBody(state, selected)) load(selected.id);
    if (PREFETCH_SECTIONS.has(state.section) && inflight.size < PREFETCH_LIMIT) {
      for (const item of prefetchRows(state.visibleItems || [], selectedId)) {
        if (inflight.size >= PREFETCH_LIMIT) break;
        if (needsBody(state, item)) load(item.id);
      }
    }
    if (findBodyMatches) {
      const q = String(state.query || '').trim().toLowerCase();
      if (q !== lastQuery || (q && state.items !== lastItemsRef)) {
        lastQuery = q;
        lastItemsRef = state.items;
        scheduleBodyMatch(q);
      }
    }
  }

  const unsubscribe = store.subscribe(update);
  update(store.getState());
  return {
    stop() {
      stopped = true;
      cancelFilter();
      unsubscribe();
    },
  };
}
