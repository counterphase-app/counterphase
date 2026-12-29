/**
 * Client-side sync for the single server notification state across all open browsers.
 * - Dismissed or read in one browser closes the notice in all others as soon as the server snapshot updates.
 * - An offline browser asks what is handled before showing anything; handled wins over new.
 */

const RANK = { new: 0, read: 1, dismissed: 2, answered: 3 };

/**
 * @param {{
 *   call: (path: string, body?: any) => Promise<any>,
 *   NotificationCtor?: typeof Notification,
 *   onOpen?: (notice: { id: string, kind: string }) => void,
 * }} options
 */
export function createNotificationSync({ call, NotificationCtor = globalThis.Notification, onOpen = () => {} }) {
  /** @type {Map<string, { close?: () => void }>} */
  const openNotices = new Map();
  /** @type {Map<string, { kind: string, state: string, updatedAt: number }>} */
  const handled = new Map();
  /** @type {Map<string, { id: string, kind: string, state: string }>} Pending updates while offline */
  const pending = new Map();
  let isReady = false;
  let needsReconcile = false;
  let reconciling = null;
  let lastSeq = 0;

  const isHandled = (id) => {
    const entry = handled.get(id);
    return Boolean(entry && (RANK[entry.state] ?? 0) > 0);
  };

  /** Mark connection as interrupted so no new notices are shown until reconciled with the server. */
  function markOffline() {
    isReady = false;
    needsReconcile = true;
  }

  /** Apply handled map from server snapshot or GET /api/messages/notifications. Closes any now-handled open notices. */
  function applyHandled(serverHandled = {}, seq = lastSeq) {
    if (seq < lastSeq) return;
    lastSeq = seq;
    for (const id of [...handled.keys()]) {
      if (!Object.hasOwn(serverHandled, id) && !pending.has(id)) handled.delete(id);
    }
    for (const [id, entry] of Object.entries(serverHandled)) {
      const prev = handled.get(id);
      if (!prev || (RANK[entry.state] ?? 0) >= (RANK[prev.state] ?? 0)) {
        handled.set(id, entry);
      }
      if ((RANK[entry.state] ?? 0) > 0 && openNotices.has(id)) {
        try { openNotices.get(id)?.close?.(); } catch { /* ignore */ }
        openNotices.delete(id);
      }
    }
    if (!needsReconcile && !pending.size) isReady = true;
  }

  /** Ask the server what is already handled before showing anything (especially after being offline). */
  function reconcile() {
    if (reconciling) return reconciling;
    reconciling = (async () => {
      try {
        const res = await call('/api/messages/notifications');
        if (pending.size) {
          const queued = [...pending.values()];
          const updates = queued.filter(({ id, state }) =>
            (RANK[state] ?? 0) > (RANK[res?.handled?.[id]?.state] ?? 0));
          const sent = updates.length ? await call('/api/messages/notifications/handle', { updates }) : res;
          for (const entry of queued) if (pending.get(entry.id) === entry) pending.delete(entry.id);
          needsReconcile = false;
          if (sent?.handled) applyHandled(sent.handled, sent.seq ?? lastSeq);
          else if (res?.handled) applyHandled(res.handled, res.seq ?? lastSeq);
        } else {
          needsReconcile = false;
          if (res?.handled) applyHandled(res.handled, res.seq ?? lastSeq);
        }
        isReady = true;
        return true;
      } catch {
        markOffline();
        return false;
      } finally {
        reconciling = null;
      }
    })();
    return reconciling;
  }

  /** Report a local dismiss/read to the server (or queue if offline). */
  async function report(id, kind, state = 'dismissed') {
    const prev = handled.get(id);
    if (!prev || (RANK[state] ?? 0) > (RANK[prev.state] ?? 0)) {
      handled.set(id, { kind, state, updatedAt: Date.now() });
    }
    if (openNotices.has(id)) {
      try { openNotices.get(id)?.close?.(); } catch { /* ignore */ }
      openNotices.delete(id);
    }
    try {
      const res = await call('/api/messages/notifications/handle', { id, kind, state });
      if (res?.handled) applyHandled(res.handled, res.seq ?? lastSeq);
      return true;
    } catch {
      pending.set(id, { id, kind, state });
      markOffline();
      return false;
    }
  }

  /** Show a browser notification only if the server state has been checked and it is not already handled. */
  function show({ id, kind, title, body }) {
    if (!isReady || isHandled(id) || openNotices.has(id)) return null;
    if (!NotificationCtor || NotificationCtor.permission !== 'granted') return null;
    const notice = new NotificationCtor(title, { body, tag: id });
    openNotices.set(id, notice);
    notice.onclick = () => {
      try { globalThis.window?.focus?.(); } catch { /* ignore */ }
      onOpen({ id, kind });
      void report(id, kind, 'read');
    };
    notice.onclose = () => {
      if (openNotices.get(id) === notice) {
        openNotices.delete(id);
        if (!isHandled(id)) void report(id, kind, 'dismissed');
      }
    };
    return notice;
  }

  return {
    applyHandled,
    markOffline,
    reconcile,
    report,
    show,
    isHandled,
    isReady: () => isReady,
    openIds: () => [...openNotices.keys()],
    pendingCount: () => pending.size,
  };
}
