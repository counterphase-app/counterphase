import { hasUnsavedText } from '../shared/drafts.js';

const RELOAD_GUARD_KEY = 'counterphase.web.reloadedBuildId.v1';
const IN_FLIGHT_SEND_STATES = new Set(['waiting', 'sending']);

/**
 * Returns true when reloading the page would interrupt typing, an open composer, or an in-flight mail send.
 * @param {ParentNode | null | undefined} root
 * @param {any} state
 */
export function hasActiveDraftOrSend(root, state) {
  if (!state) return false;
  if (root && hasUnsavedText(root, state)) return true;
  if (state.composerOpen) return true;
  if (state.mail?.writing) return true;
  for (const entry of Object.values(state.mail?.drafts || {})) {
    if (entry?.save) return true;
    const draftState = entry?.draft?.state || entry?.state;
    if (IN_FLIGHT_SEND_STATES.has(draftState)) return true;
  }
  for (const item of state.server?.mail?.writing || []) {
    if (IN_FLIGHT_SEND_STATES.has(item?.state)) return true;
  }
  return false;
}

/**
 * Watches the server's `buildId` and reloads the tab once when the server restarts into a new build.
 * Always flushes pending adapter writes first, and never reloads while a draft is open or a send is in flight
 * (deferring with a notice until the tab is idle).
 *
 * @param {{
 *   store: any,
 *   adapter: { flush?: () => Promise<any>, hasUnsavedChanges?: () => boolean },
 *   isBusy?: () => boolean,
 *   reload?: () => void,
 *   storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
 * }} options
 */
export function createBuildReloadController({
  store,
  adapter,
  isBusy = () => hasActiveDraftOrSend(null, store.peek()),
  reload = () => globalThis.window?.location?.reload(),
  storage = null,
}) {
  let initialBuildId = '';
  let pendingBuildId = '';
  let reloading = false;
  let deferredNotified = false;

  function setDeferred(flag) {
    if (deferredNotified === flag) return;
    deferredNotified = flag;
    store.setBuildUpdateAvailable?.(flag);
  }

  function alreadyReloadedFor(buildId) {
    try {
      return storage?.getItem(RELOAD_GUARD_KEY) === buildId;
    } catch {
      return false;
    }
  }

  function rememberReloaded(buildId) {
    try {
      storage?.setItem(RELOAD_GUARD_KEY, buildId);
    } catch {
      // Best-effort loop guard.
    }
  }

  async function tryReload({ force = false } = {}) {
    if (!pendingBuildId || reloading) return false;
    if (isBusy()) {
      setDeferred(true);
      return false;
    }
    if (!force && alreadyReloadedFor(pendingBuildId)) {
      setDeferred(true);
      return false;
    }
    reloading = true;
    try {
      if (adapter?.hasUnsavedChanges?.() || adapter?.flush) {
        await adapter.flush?.();
      }
    } catch {
      reloading = false;
      setDeferred(true);
      return false;
    }
    if (isBusy()) {
      reloading = false;
      setDeferred(true);
      return false;
    }
    rememberReloaded(pendingBuildId);
    reload();
    return true;
  }

  function observe(buildId) {
    if (typeof buildId !== 'string' || !buildId) return Promise.resolve(false);
    if (!initialBuildId) {
      initialBuildId = buildId;
      return Promise.resolve(false);
    }
    if (buildId === initialBuildId) return Promise.resolve(false);
    pendingBuildId = buildId;
    return tryReload();
  }

  const unsubscribe = store.subscribe?.(() => {
    if (pendingBuildId && !reloading && !isBusy()) {
      void tryReload();
    }
  }) || (() => {});

  return {
    observe,
    tryReload,
    reloadNow: () => tryReload({ force: true }),
    getPendingBuildId: () => pendingBuildId,
    stop: unsubscribe,
  };
}
