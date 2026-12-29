import { cloneData } from '../adapter/contract.js';
import { LiveReaderDisconnectError, makeLiveDisconnectError } from '../adapter/liveReaderAdapter.js';
import { matchesQuery } from '../shared/lists.js';
import { formatLocalClockTime } from '../shared/text.js';
import { LIVE_DEFAULT_SECTION_IDS, DEFAULT_THEME_ID } from '../state/customization.js';

export function connectionSlice(core) {
  const { state, own, isServer } = core;
  /** Bodies fetched on open, kept across polls and deltas so opened items never flicker empty. */
  const MAX_LOADED_BODIES = 80;
  const loadedBodies = new Map();
  /** Canonical server item order from the last accepted snapshot or delta. */
  let lastServerOrder = [];
  function rememberBody(id, body) {
    if (loadedBodies.has(id)) loadedBodies.delete(id);
    loadedBodies.set(id, body);
    if (loadedBodies.size > MAX_LOADED_BODIES) loadedBodies.delete(loadedBodies.keys().next().value);
  }
  function hydrateBody(item) {
    if (!item?.bodyOmitted || !loadedBodies.has(item.id)) return item;
    return { ...item, body: loadedBodies.get(item.id), bodyOmitted: false };
  }
  Object.assign(state, {
    live: {
      status: core.isLiveMode() ? 'connecting' : 'idle', // 'idle' | 'connecting' | 'connected' | 'refreshing' | 'disconnected'
      lastUpdatedAtMs: /** @type {number | null} */ (null),
      lastUpdatedLabel: /** @type {string | null} */ (null),
      disconnectReason: /** @type {string | null} */ (null),
      disconnectTitle: /** @type {string | null} */ (null),
      disconnectMessage: /** @type {string | null} */ (null),
    },
    server: {
      refreshing: false,
      problem: /** @type {string | null} */ (null),
      health: null,
      snapshotProblem: null,
      accessLost: false,
      buildId: null,
      buildUpdateAvailable: false,
    },
    network: {
      offline: typeof navigator !== 'undefined' && navigator.onLine === false,
      backOnlineUntil: 0,
      dismissedAiKey: '',
    },
    bodyMatches: { query: '', ids: null },
  });

  function showServerProblem(err) {
    if (state.server.accessLost) return;
    const problem = err && typeof err.message === 'string' ? err.message : 'Changes could not be saved.';
    if (err?.code === 'rejected') core.setToast(problem, false);
    else state.server = { ...state.server, problem };
    core.notify();
  }

  function applyItemDelta(delta) {
    const upserted = core.recallPlayed(cloneData(delta.upserted)).map(hydrateBody);
    const upsertedById = new Map(upserted.map((item) => [item.id, item]));
    const removedSet = new Set(delta.removed);
    for (const id of removedSet) loadedBodies.delete(id);
    let nextItems = [];
    for (const item of state.items) {
      if (removedSet.has(item.id)) continue;
      if (upsertedById.has(item.id)) {
        nextItems.push(upsertedById.get(item.id));
        upsertedById.delete(item.id);
      } else {
        nextItems.push(item);
      }
    }
    for (const item of upsertedById.values()) nextItems.push(item);
    if (delta.order) {
      const byId = new Map(nextItems.map((item) => [item.id, item]));
      const ordered = [];
      for (const id of delta.order) {
        const item = byId.get(id);
        if (item) {
          ordered.push(item);
          byId.delete(id);
        }
      }
      nextItems = ordered;
      lastServerOrder = ordered.map((item) => item.id);
    } else if (delta.orderMoves?.length) {
      const byId = new Map(nextItems.map((item) => [item.id, item]));
      const movedIds = new Set(delta.orderMoves.map(([id]) => id));
      const baseIds = lastServerOrder.length === nextItems.length && lastServerOrder.every((id) => byId.has(id))
        ? lastServerOrder
        : nextItems.map((item) => item.id);
      const kept = [];
      for (const id of baseIds) {
        if (!movedIds.has(id)) kept.push(byId.get(id));
      }
      const ordered = [];
      let keptIdx = 0;
      let moveIdx = 0;
      const total = kept.length + delta.orderMoves.length;
      for (let pos = 0; pos < total; pos += 1) {
        if (moveIdx < delta.orderMoves.length && delta.orderMoves[moveIdx][1] === pos) {
          const item = byId.get(delta.orderMoves[moveIdx][0]);
          if (item) ordered.push(item);
          moveIdx += 1;
        } else if (keptIdx < kept.length) {
          ordered.push(kept[keptIdx++]);
        }
      }
      while (keptIdx < kept.length) ordered.push(kept[keptIdx++]);
      nextItems = ordered;
      lastServerOrder = ordered.map((item) => item.id);
    } else if (lastServerOrder.length) {
      const byId = new Map(nextItems.map((item) => [item.id, item]));
      if (lastServerOrder.length === nextItems.length && lastServerOrder.every((id) => byId.has(id))) {
        nextItems = lastServerOrder.map((id) => byId.get(id));
      } else {
        lastServerOrder = nextItems.map((item) => item.id);
      }
    } else {
      lastServerOrder = nextItems.map((item) => item.id);
    }
    nextItems = nextItems.map((item, index) => (item.sortOrder === index ? item : { ...item, sortOrder: index }));
    const transcript = state.podcast.publisherTranscript;
    if (transcript && !nextItems.some((item) => item.id === transcript.id && !item.private && item.transcriptRevision === transcript.revision)) {
      state.podcast = { ...state.podcast, publisherTranscript: null };
    }
    core.rebaseUndo(nextItems);
    state.items = keepPlayingEpisode(nextItems);
  }

  function applyServerSnapshot(snapshot) {
    state.greeting = snapshot.greeting;
    state.briefDateLabel = snapshot.briefDateLabel;
    state.atAGlance = snapshot.atAGlance;
    if (snapshot.items) {
      const items = core.recallPlayed(cloneData(snapshot.items)).map(hydrateBody);
      core.rebaseUndo(items);
      const transcript = state.podcast.publisherTranscript;
      if (transcript && !items.some((item) => item.id === transcript.id && !item.private && item.transcriptRevision === transcript.revision)) {
        state.podcast = { ...state.podcast, publisherTranscript: null };
      }
      state.items = keepPlayingEpisode(items);
      lastServerOrder = items.map((item) => item.id);
    } else if (snapshot.itemsDelta) {
      applyItemDelta(snapshot.itemsDelta);
    }
    own.serverIsRefreshing = snapshot.refreshing;
    if (!snapshot.refreshing && !own.manualRefreshPending) state.manualBriefRefresh = false;
    state.server = { ...state.server, refreshing: own.serverIsRefreshing, problem: null, snapshotProblem: null, health: snapshot.health || null, ask: snapshot.ask, page: snapshot.page, version: snapshot.version, openCommand: snapshot.openCommand || state.server.openCommand, buildId: snapshot.buildId ?? state.server.buildId, ai: snapshot.ai, people: snapshot.people, mail: snapshot.mail, phone: snapshot.phone, speech: core.applySpeech(snapshot.speech), reading: snapshot.reading, sources: snapshot.sources, socialActions: snapshot.socialActions, checks: snapshot.checks, needs: snapshot.needs, brief: snapshot.brief, taskApps: snapshot.taskApps, tracking: snapshot.tracking, journal: snapshot.journal, keep: snapshot.keep, knowledge: snapshot.knowledge, trending: snapshot.trending, updates: snapshot.updates, progress: snapshot.progress, work: snapshot.work, messages: snapshot.messages, sessions: snapshot.sessions, x: snapshot.x, agents: snapshot.agents, signIn: snapshot.signIn || null };
    core.applyProgress?.(snapshot.progress);
    core.applyTaskApps?.(snapshot.taskApps);
    core.applyWork(snapshot.work);
    core.applyPlayer(snapshot.reading);
    core.applyPanel(snapshot.brief);
    core.applyCalendar(snapshot);
    state.rules = snapshot.rules;
    core.applyServerMail(snapshot);
    core.applyChosen(snapshot.chosen);
    core.applyStart(snapshot.start);
    core.applyKept(snapshot.keep);
    void core.forgetRemoved();
    core.applyServerLayout(snapshot.layout);
    core.applyFrontPage(snapshot.ai?.frontPage || null);
    core.followEdition(snapshot);
    core.syncGettingStarted?.();
    state.ready = true;
    core.ensureSelection();
  }

  // The player knows its position better than the last save on the server. Keep an episode that
  // left the feed until its player closes, including while paused.
  function keepPlayingEpisode(items) {
    const { currentId } = state.podcast;
    const current = currentId && state.items.find((item) => item.id === currentId);
    if (!current) return items;
    const fresh = items.find((item) => item.id === currentId);
    if (fresh && core.wentOnElsewhere(fresh)) state.podcast = { ...state.podcast, seekId: currentId, seekSeq: state.podcast.seekSeq + 1 };
    else if (fresh) Object.assign(fresh, { positionSec: current.positionSec, durationSec: fresh.durationSec || current.durationSec });
    else {
      const { transcriptRevision: _expired, ...retained } = current;
      items.push(retained);
    }
    return items;
  }

  function applyLiveDisconnect(disconnectErr) {
    own.liveSessionRevision += 1;
    own.reviewRevision += 1;
    if (typeof own.activeAdapter.clearCapability === 'function') {
      own.activeAdapter.clearCapability();
    }
    state.items = [];
    loadedBodies.clear();
    lastServerOrder = [];
    state.bodyMatches = { query: '', ids: null };
    state.greeting = '';
    state.briefDateLabel = '';
    state.atAGlance = '';
    own.liveSections = [...LIVE_DEFAULT_SECTION_IDS];
    state.visibleSectionIds = [...LIVE_DEFAULT_SECTION_IDS];
    state.section = 'today';
    state.statusFilter = 'active';
    state.selectedId = null;
    state.mobileDetailOpen = false;
    state.query = '';
    state.transcriptQuery = '';
    own.snapshotTheme = DEFAULT_THEME_ID;
    state.theme = DEFAULT_THEME_ID;
    state.readerScale = 'normal';
    state.showShortcuts = false;
    own.snapshotInterests = [];
    own.snapshotInterestUndo = [];
    state.interests = [];
    state.interestsEditorOpen = false;
    state.interestNotice = null;
    own.liveCustomizationUndo = [];
    state.customizationOpen = false;
    state.customizationAdvancedOpen = false;
    state.customizationDraftText = '';
    state.customizationReview = null;
    state.customizationError = null;
    state.undoStack = [];
    state.podcast.playingId = null;
    state.podcast.publisherTranscript = null;
    state.toast = null;
    state.ready = true;
    state.info = Object.freeze({
      ...state.info,
      label: 'Disconnected · data cleared',
    });
    state.live = {
      status: 'disconnected',
      lastUpdatedAtMs: null,
      lastUpdatedLabel: null,
      disconnectReason: disconnectErr.code,
      disconnectTitle: disconnectErr.title,
      disconnectMessage: disconnectErr.userMessage,
    };
    core.notify();
  }

  async function refreshLiveSnapshot({ initial = false } = {}) {
    if (!core.isLiveMode()) {
      return { ok: false, reason: 'not_live' };
    }
    if (state.live.status === 'disconnected') {
      return { ok: false, disconnected: true, reason: state.live.disconnectReason };
    }

    const reqRevision = own.liveSessionRevision;
    state.live = {
      ...state.live,
      status: initial ? 'connecting' : 'refreshing',
    };
    core.notify();

    try {
      const snapshot = await own.activeAdapter.load();
      if (reqRevision !== own.liveSessionRevision || state.live.status === 'disconnected') {
        return { ok: false, superseded: true };
      }
      state.info = snapshot.info;
      state.greeting = snapshot.greeting;
      state.briefDateLabel = snapshot.briefDateLabel;
      state.atAGlance = snapshot.atAGlance;
      state.items = cloneData(snapshot.items);
      state.ready = true;
      core.ensureSelection();
      if (!state.selectedId) {
        state.mobileDetailOpen = false;
      }
      const updatedAtMs = Date.now();
      state.live = {
        status: 'connected',
        lastUpdatedAtMs: updatedAtMs,
        lastUpdatedLabel: formatLocalClockTime(updatedAtMs),
        disconnectReason: null,
        disconnectTitle: null,
        disconnectMessage: null,
      };
      core.notify();
      return { ok: true, count: state.items.length };
    } catch (err) {
      if (reqRevision !== own.liveSessionRevision) {
        return { ok: false, superseded: true };
      }
      const disconnectErr =
        err instanceof LiveReaderDisconnectError
          ? err
          : makeLiveDisconnectError(
              err && typeof err.code === 'string' ? err.code : 'upstream_error',
              err && typeof err.message === 'string' ? err.message : '',
            );
      applyLiveDisconnect(disconnectErr);
      return { ok: false, disconnected: true, reason: disconnectErr.code };
    }
  }

  Object.assign(core, { showServerProblem, applyServerSnapshot, keepPlayingEpisode, applyLiveDisconnect, refreshLiveSnapshot });

  /** The sync on its way, and the one more that follows it for everyone who asked meanwhile. */
  let syncing = null;
  let again = null;

  /**
   * Fetch newer items from `counterphase serve`. Keeps the current items when it cannot be reached.
   * @param {{ requestRefresh?: boolean, manualBriefRefresh?: boolean }} [syncOptions]  Also ask the server to check its feeds now
   */
  async function syncOnce({ requestRefresh = false, manualBriefRefresh = false } = {}) {
    if (!isServer || state.server.accessLost) return { ok: false };
    try {
      if (requestRefresh) {
        state.server = { ...state.server, refreshing: true };
        if (manualBriefRefresh) {
          own.manualRefreshPending = (own.manualRefreshPending || 0) + 1;
          state.manualBriefRefresh = true;
        }
        core.notify();
        try {
          await own.activeAdapter.requestRefresh();
        } finally {
          if (manualBriefRefresh) own.manualRefreshPending--;
        }
      }
      // What was changed here goes first, also when an earlier try failed.
      own.layoutFailed = false;
      core.saveLayout();
      while (own.layoutSaving) await own.layoutSaving;
      const snapshot = await own.activeAdapter.sync();
      if (state.server.accessLost) return { ok: false };
      const hadProblem = Boolean(state.server.problem || state.server.snapshotProblem);
      if (snapshot) applyServerSnapshot(snapshot);
      else state.server = { ...state.server, refreshing: own.serverIsRefreshing, problem: null, snapshotProblem: null };
      if (!state.server.refreshing && !own.manualRefreshPending) state.manualBriefRefresh = false;
      if (snapshot || hadProblem || requestRefresh) core.notify();
      return { ok: true, refreshing: state.server.refreshing, aiWorking: state.server.ai?.state === 'working' };
    } catch (err) {
      if (state.server.accessLost) return { ok: false };
      state.server = { ...state.server, refreshing: false, snapshotProblem: err?.code || 'unreachable' };
      if (!own.manualRefreshPending) state.manualBriefRefresh = false;
      showServerProblem(err);
      return { ok: false, refreshing: false };
    }
  }

  /**
   * Polls, Mail, the Brief and actions all ask for syncs, often at once. Only one is on its way at a time. One asked for
   * meanwhile may know of a change made after that one left, so one more follows it, shared by all who asked meanwhile.
   * Asking the server to check its feeds first stays a sync of its own.
   */
  function syncServer(syncOptions = {}) {
    if (!isServer) return Promise.resolve({ ok: false });
    if (syncOptions.requestRefresh) return syncOnce(syncOptions);
    if (!syncing) {
      syncing = syncOnce().finally(() => { syncing = null; });
      return syncing;
    }
    again ||= syncing.then(() => {
      again = null;
      return syncServer();
    });
    return again;
  }

  core.syncServer = syncServer;

  return {
    noteServerAccessLost(message) {
      if (state.server.accessLost) return;
      state.server = { ...state.server, accessLost: true, problem: message, snapshotProblem: null, refreshing: false };
      state.manualBriefRefresh = false;
      core.notify();
    },
    async init() {
      if (core.isLiveMode()) {
        await refreshLiveSnapshot({ initial: true });
        return core.getState();
      }
      if (isServer) {
        await this.syncServer();
        state.ready = true;
        core.notify();
        return core.getState();
      }
      const snapshot = await own.activeAdapter.load();
      state.info = snapshot.info;
      state.greeting = snapshot.greeting;
      state.briefDateLabel = snapshot.briefDateLabel;
      state.atAGlance = snapshot.atAGlance;
      state.items = cloneData(snapshot.items);
      state.ready = true;
      core.ensureSelection();
      core.notify();
      return core.getState();
    },

    setItemBody(id, body, { silent = false } = {}) {
      if (typeof id !== 'string' || typeof body !== 'string') return;
      rememberBody(id, body);
      const index = state.items.findIndex((item) => item.id === id);
      if (index < 0) return;
      const current = state.items[index];
      if (!current.bodyOmitted && current.body === body) return;
      const next = state.items.slice();
      next[index] = { ...current, body, bodyOmitted: false };
      state.items = next;
      if (silent) core.syncSilentItem?.(id, { body, bodyOmitted: false });
      else core.notify();
    },

    setBodyMatches(query, ids) {
      const q = String(query || '').trim().toLowerCase();
      const activeQuery = String(state.query || '').trim().toLowerCase();
      if (!q) {
        if (!state.bodyMatches?.query && !state.bodyMatches?.ids?.size) return;
        state.bodyMatches = { query: '', ids: null };
        if (!activeQuery) return;
        core.notify();
        return;
      }
      if (q !== activeQuery) return;
      const nextIds = new Set(Array.isArray(ids) ? ids : []);
      const prev = state.bodyMatches?.query === q ? state.bodyMatches.ids : null;
      // Avoid a redundant render/flicker when the server matches add or remove no rows beyond local matching.
      const itemsById = new Map(state.items.map((item) => [item.id, item]));
      let visualChange = false;
      for (const id of nextIds) {
        if (prev?.has(id)) continue;
        const item = itemsById.get(id);
        if (item && !matchesQuery(item, q)) {
          visualChange = true;
          break;
        }
      }
      if (!visualChange && prev) {
        for (const id of prev) {
          if (nextIds.has(id)) continue;
          const item = itemsById.get(id);
          if (item && !matchesQuery(item, q)) {
            visualChange = true;
            break;
          }
        }
      }
      state.bodyMatches = { query: q, ids: nextIds };
      if (visualChange) core.notify();
    },

    setNetworkOffline(offline) {
      const wasOffline = Boolean(state.network?.offline);
      const nextOffline = Boolean(offline);
      if (wasOffline === nextOffline) return;
      state.network = {
        ...state.network,
        offline: nextOffline,
        backOnlineUntil: !nextOffline && wasOffline ? Date.now() + 6000 : 0,
      };
      core.notify();
    },

    clearBackOnline() {
      if (!state.network?.backOnlineUntil) return;
      state.network = { ...state.network, backOnlineUntil: 0 };
      core.notify();
    },

    dismissAiBanner(key) {
      state.network = { ...state.network, dismissedAiKey: String(key || '') };
      core.notify();
    },

    setBuildUpdateAvailable(available) {
      const next = Boolean(available);
      if (Boolean(state.server.buildUpdateAvailable) === next) return;
      state.server = { ...state.server, buildUpdateAvailable: next };
      core.notify();
    },

    refreshLiveSnapshot,

    /**
     * Fetch newer items from `counterphase serve`. Keeps the current items when it cannot be reached.
     * @param {{ requestRefresh?: boolean, manualBriefRefresh?: boolean }} [syncOptions]  Also ask the server to check its feeds now
     */
    syncServer,

    async disconnectLiveReader({ notifyBridge = true, reason = 'user_disconnected', message = '' } = {}) {
      if (!core.isLiveMode()) return false;
      if (state.live.status === 'disconnected') return false;
      const disconnectErr = makeLiveDisconnectError(reason, message);
      const bridgePromise =
        notifyBridge && typeof own.activeAdapter.disconnect === 'function'
          ? Promise.resolve(own.activeAdapter.disconnect()).catch(() => false)
          : Promise.resolve(false);
      applyLiveDisconnect(disconnectErr);
      await bridgePromise;
      return true;
    },
  };
}
