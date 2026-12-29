/** Browser connectivity is the signal for optional background fetching. A closed tab grants no further requests. */
export function connectionOf(navigator) {
  const connection = navigator.connection;
  return {
    online: navigator.onLine !== false,
    metered: Boolean(connection?.saveData || connection?.metered || connection?.type === 'cellular'),
  };
}

export function followFetchAhead(store, call, { view = window, visibleIds = () => [] } = {}) {
  let pending = null;
  let state = store.getState();
  const stopIfRestricted = () => {
    const { online, metered } = connectionOf(view.navigator);
    if (!online || metered || !state.getsArticles || state.isReadOnly) pending?.abort();
  };
  const tick = async () => {
    const connection = connectionOf(view.navigator);
    const ids = visibleIds();
    if (!ids.length || pending || !state.ready || !state.server?.reading || !state.getsArticles || state.isReadOnly || state.start?.isOpen
      || !connection.online || connection.metered) return;
    pending = new AbortController();
    try {
      await call('/api/reading/fetch-ahead', { ...connection, ids }, { signal: pending.signal });
    } catch {
      // The next tick can try again after the local server or connection returns.
    } finally {
      pending = null;
    }
  };
  store.subscribe((next) => {
    state = next ?? store.getState();
    stopIfRestricted();
  });
  view.navigator.connection?.addEventListener?.('change', stopIfRestricted);
  view.addEventListener('offline', stopIfRestricted);
  let timer = view.setInterval(tick, 8000);
  view.addEventListener('pagehide', () => { view.clearInterval(timer); pending?.abort(); });
  view.addEventListener('pageshow', ({ persisted }) => {
    if (persisted) timer = view.setInterval(tick, 8000);
  });
}
