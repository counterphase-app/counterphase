import { assertAdapter } from '../adapter/contract.js';
import { isAgentAction } from '../shared/agentAction.js';
import { sectionRefreshSlice } from '../frame/sectionRefresh.js';
import { connectionSlice } from '../frame/connection.js';
import { modeSlice } from '../frame/mode.js';
import { navigationSlice } from '../frame/navigation.js';
import { placeOf } from '../frame/placeList.js';
import { resolveVisibleSections } from '../frame/sections.js';
import { snapshotsSlice } from '../frame/snapshots.js';
import { updatesSlice } from '../frame/updates.js';
import { viewSlice } from '../frame/view.js';
import { findSlice } from '../frame/find/state.js';
import { rulesSlice } from '../places/algorithm/ruleState.js';
import { agentsSlice } from '../places/agents/state.js';
import { algorithmSlice } from '../places/algorithm/state.js';
import { goalsSlice } from '../places/algorithm/goalsState.js';
import { peopleSlice } from '../places/algorithm/peopleState.js';
import { tasteSlice } from '../places/algorithm/tasteState.js';
import { describePage } from '../places/brief/page.js';
import { askSlice } from '../places/ask/state.js';
import { briefSlice } from '../places/brief/state.js';
import { journalSlice } from '../places/journal/state.js';
import { knowledgeSlice } from '../places/knowledge/state.js';
import { calendarSlice } from '../places/calendar/state.js';
import { editionItem, isFeedSection } from '../places/feed/edition.js';
import { feedSlice } from '../places/feed/state.js';
import { catchUpSlice } from '../places/feed/catchUp.js';
import { keptSlice } from '../places/keep/kept.js';
import { keepSlice } from '../places/keep/state.js';
import { mailDoingSlice } from '../places/mail/doing.js';
import { mailSelectionSlice } from '../places/mail/selection.js';
import { feedSelectionSlice } from '../places/feed/selection.js';
import { isInboxView } from '../places/mail/grouping.js';
import { inboxLookOf } from '../places/mail/highlights.js';
import { removeArchivedInboxRows } from '../places/mail/inboxReview.js';
import { importantMail, isFavouriteSendersOnly } from '../places/mail/list.js';
import { buildTrackingModel } from '../places/mail/trackingRoute.js';
import { mailFollowUpSlice } from '../places/mail/followUps.js';
import { mailSlice } from '../places/mail/state.js';
import { mailWritingSlice } from '../places/mail/writing.js';
import { progressSlice } from '../places/progress/state.js';
import { projectsPageSlice } from '../places/projects/store.js';
import { workSlice } from '../places/work/state.js';
import { messagesSlice } from '../places/messages/state.js';
import { sessionsSlice } from '../places/sessions/state.js';
import { taskAppsSlice } from '../places/taskApps/state.js';
import { remindersSlice } from '../places/reminders/state.js';
import { trackingSlice } from '../places/tracking/state.js';
import { savedSlice } from '../places/saved/state.js';
import { choicesSlice } from '../places/settings/choices.js';
import { settingsPlaceSlice } from '../places/settings/place.js';
import { startSlice } from '../places/start/state.js';
import { layoutSlice } from '../places/settings/layout.js';
import { reviewSlice } from '../places/settings/review.js';
import { serverLayoutSlice } from '../places/settings/serverLayout.js';
import { shortcutsSlice } from '../places/settings/shortcutsState.js';
import { panelSlice } from '../panel/state.js';
import { flowSlice } from '../places/feed/flow/state.js';
import { sleepSlice } from '../player/sleep.js';
import { playerSlice } from '../player/state.js';
import { focusSlice } from '../reader/focus/state.js';
import { highlightsSlice } from '../reader/highlights/state.js';
import { readerSlice } from '../reader/state.js';
import { moreSlice } from '../reader/more.js';
import { shareSlice } from '../places/share/state.js';
import { socialSlice } from '../places/social/state.js';
import { noteSlice } from '../reader/noteView.js';
import { mediaActsSlice } from '../player/mediaActs.js';
import { itemActionsSlice } from '../shared/itemActions.js';
import { computeCounts, computeListCandidates, isSavedList, savedItemsInOrder } from '../shared/lists.js';
import { dictationSlice } from '../shared/dictation/state.js';
import { transcribeSlice } from '../player/transcribe.js';
import { moreLessSlice } from '../shared/moreLess/state.js';
import { noticeSlice } from '../shared/notice.js';
import { createPrefs } from '../shared/prefs.js';
import {
  readSavedInterests,
  readSavedLooks,
  readSavedSections,
  readSavedShortcuts,
  readSavedTheme,
  readSeenChange,
  resolveSessionStorage,
  resolveThemeStorage,
} from '../shared/storage.js';
import { DEFAULT_SECTION_IDS, DEFAULT_THEME_ID, LIVE_DEFAULT_SECTION_IDS, SERVER_DEFAULT_SECTION_IDS } from './customization.js';
import { deriveSuggestedInterests } from './interests.js';

export { ALL_SECTIONS, SECTIONS } from '../frame/sections.js';
export { browserTimeZone, isOnShortPage } from '../places/brief/page.js';
export { canBeSummarised, computeCounts, computeVisibleItems, groupVisibleItems } from '../shared/lists.js';
export {
  DEMO_INTERESTS_STORAGE_KEY,
  DEMO_SECTIONS_STORAGE_KEY,
  SEEN_CHANGE_STORAGE_KEY,
  STAGED_PROPOSAL_SESSION_KEY,
} from '../shared/storage.js';

/** Each adds its own part of the state, gives `core` what other parts need, and answers what the page can call. */
const SLICES = [
  modeSlice, viewSlice, findSlice, choicesSlice, navigationSlice, settingsPlaceSlice, panelSlice, connectionSlice, sectionRefreshSlice, snapshotsSlice, updatesSlice, noticeSlice, itemActionsSlice, moreLessSlice,
  briefSlice, journalSlice, knowledgeSlice, feedSlice, catchUpSlice, flowSlice, feedSelectionSlice, algorithmSlice, rulesSlice, tasteSlice, peopleSlice, goalsSlice, savedSlice, layoutSlice, shortcutsSlice, serverLayoutSlice, calendarSlice, reviewSlice, readerSlice, noteSlice, focusSlice, highlightsSlice, playerSlice, mediaActsSlice, sleepSlice, moreSlice, socialSlice, shareSlice,
  agentsSlice, keepSlice, keptSlice, mailSlice, mailFollowUpSlice, mailSelectionSlice, mailDoingSlice, mailWritingSlice, dictationSlice, transcribeSlice, progressSlice, workSlice, messagesSlice, sessionsSlice, taskAppsSlice, remindersSlice, trackingSlice, askSlice, startSlice,
  projectsPageSlice,
];

/**
 * Create the reactive client state store backed by any DataAdapter.
 *
 * @param {import('../adapter/contract.js').DataAdapter} adapter
 * @param {{
 *   themeStorage?: Pick<Storage, 'getItem' | 'setItem'> | null,
 *   interestStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
 *   customizationStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
 *   proposalSessionStorage?: Pick<Storage, 'getItem' | 'setItem'> | null,
 * }} [options]
 */
export function createStore(adapter, options = {}) {
  assertAdapter(adapter);
  const core = createCore(adapter, options);
  const { state, own, isServer } = core;
  const listeners = new Set();

  let version = 0;
  let published = null;
  let lastView = null;
  let lastViewItems = null;
  let inboxFrame = null;
  let publishedInboxFrame = null;
  let notifying = 0;
  let actionDepth = 0;
  let notificationQueued = false;
  const invalidateState = () => { version += 1; };

  // Slices also read while an action is still making changes. Those reads must see the draft.
  core.getState = deriveState;
  core.syncSilentItem = (id, patch) => {
    invalidateState();
    if (!lastView) return;
    const replace = (list) => {
      if (!Array.isArray(list)) return list;
      let changed = false;
      const next = list.map((item) => {
        if (item?.id !== id) return item;
        changed = true;
        return { ...item, ...patch };
      });
      return changed ? next : list;
    };
    lastView = {
      ...lastView,
      items: replace(lastView.items),
      visibleItems: replace(lastView.visibleItems),
      savedCandidates: replace(lastView.savedCandidates),
      selectedItem: lastView.selectedItem?.id === id ? { ...lastView.selectedItem, ...patch } : lastView.selectedItem,
    };
    lastViewItems = state.items;
  };
  core.notify = () => {
    invalidateState();
    if (notificationQueued) return;
    notificationQueued = true;
    queueMicrotask(deliver);
  };

  function deliver() {
    if (!notificationQueued) return;
    notificationQueued = false;
    core.saveLayout();
    core.followHand();
    core.syncBriefActivity();
    const inbox = inboxFrame?.version === version ? inboxFrame : null;
    inboxFrame = null;
    publishedInboxFrame = inbox;
    const snapshot = deriveState(inbox);
    core.followBriefReturn(snapshot);
    lastView = snapshot;
    lastViewItems = state.items;
    published = { version, snapshot };
    notifying += 1;
    try {
      for (const listener of listeners) listener(snapshot);
    } finally {
      notifying -= 1;
      if (!notifying) published = null;
    }
  }

  function getState() {
    // Reuse the published view during a notification. Outside dispatch, slices may have made
    // unpublished writes to the Mail review or other state and the clock may have advanced.
    if (published?.version === version) return published.snapshot;
    lastView = deriveState();
    lastViewItems = state.items;
    return lastView;
  }

  function inputView() {
    // Trusted browser events normally follow the just-painted view. Input can change the Brief row silently.
    if (!lastView || notificationQueued || lastView.section !== state.section || lastViewItems !== state.items) return getState();
    if (lastView.selectedId === state.selectedId) return lastView;
    const picked = ({ id }) => id === state.selectedId;
    const selectedItem = lastView.visibleItems.find(picked) || lastView.items.find(picked) || lastView.selectedItem;
    return { ...lastView, selectedId: state.selectedId, selectedItem };
  }

  // Mail actions need the order the person saw before removing a row.
  core.mailViewForAction = () => {
    if (!lastView || notificationQueued || lastViewItems !== state.items || lastView.section !== 'mail' || state.section !== 'mail') return;
    if (lastView.mail !== state.mail || lastView.server !== state.server || lastView.statusFilter !== state.statusFilter
      || lastView.query !== state.query || lastView.bodyMatches !== state.bodyMatches || lastView.selectedId !== state.selectedId
      || lastView.openedId !== state.openedId || lastView.revealId !== state.revealId) return;
    return lastView;
  };

  core.prepareInboxArchive = (ids) => {
    const view = core.mailViewForAction();
    if (!view || !isInboxView(view) || inboxLookOf(view) !== 'inbox') return null;
    const visibleItems = removeArchivedInboxRows(view.visibleItems, ids);
    return visibleItems && { view, visibleItems, isArchive: true };
  };
  core.prepareInboxOpen = (id) => {
    const view = core.mailViewForAction();
    if (!view || !isInboxView(view) || inboxLookOf(view) !== 'inbox' || view.mail.directItem || view.trackingBeforeArchive) return null;
    const review = view.mail.inboxReview;
    // Opening a new arrival can change which message represents its conversation. Use the full review then.
    if (!review?.ready || review.reveal || review.pendingArrivals || review.pendingSorted) return null;
    return view.visibleItems.some((item) => item.id === id) ? { view, visibleItems: view.visibleItems } : null;
  };
  core.notifyInboxFrame = (inbox, afterPaint) => {
    core.notify();
    const frame = { ...inbox, version };
    inboxFrame = frame;
    // An intervening update already publishes the current counts and Inbox. Only follow up if this frame was used.
    void afterPaint.then(() => {
      if (publishedInboxFrame === frame) core.notify();
    });
  };

  function deriveState(inbox = null) {
    const liveMode = core.isLiveMode();
    const snapshotMode = core.isSnapshotMode();
    const readerMode = liveMode || snapshotMode;
    const readOnly = core.isReadOnly();
    const interestMatchesById = core.currentMatches();
    const editionMatches = isFeedSection(state.section) && state.statusFilter === 'active' && !state.query.trim()
      ? state.feed?.editionMatches : null;
    const candidates = inbox?.visibleItems ?? computeListCandidates(listState(), interestMatchesById);
    const savedCandidates = isSavedList(state) ? candidates : null;
    const visibleItems = savedCandidates ? savedItemsInOrder(savedCandidates, state.savedFilters) : candidates;
    const items = core.ruledItems();
    const counts = inbox?.view.counts ?? computeCounts(items);
    const directMail = state.section === 'mail' && state.mail?.directItem?.id === state.selectedId ? state.mail.directItem : null;
    const isMailHome = isServer && isInboxView(state) && inboxLookOf(state) !== 'inbox';
    const selectedRow = visibleItems.find((item) => item.id === state.selectedId);
    const openedCopy = items.find((item) => item.id === state.openedId && item.id === state.selectedId && item.storyLead);
    // Mail home opens an explicit, scoped selection. The calendar has its own choice.
    const selected = isServer && state.section === 'event' ? null
      : isMailHome ? selectedRow || openedCopy || null
        : directMail || items.find((item) => item.id === state.selectedId) || selectedRow || visibleItems[0] || null;
    const selectedItem = selected && editionMatches
      ? editionItem(selected, state.feed) : selected;
    const page = inbox ? inbox.view.page : describePage(state);
    let unreadImportantMailIds = inbox?.view.unreadImportantMailIds ?? [];
    let waitingMail = inbox?.view.waitingMail;
    if (!inbox) {
      // The number next to Today is what is left on its page.
      if (page) counts.today = page.left;
      if (isServer) {
        const priorityInbox = isInboxView(state) && inboxLookOf(state) === 'inbox' && !isFavouriteSendersOnly(state);
        // Every account shared with the agent, whatever account Mail shows: the Brief and the badge use this one list.
        const replies = importantMail({ ...state, items, isServerMode: isServer }, Date.now(), { account: '', visibleInbox: priorityInbox ? visibleItems : null });
        if (state.server?.mail?.list?.length) waitingMail = replies;
        counts.mail = replies.length;
        if (state.server?.mail?.settings?.tabMarker) {
          unreadImportantMailIds = replies.filter(item => !item.read && !item.private).map(item => item.id);
        }
      }
      if (state.server?.mail?.readLater?.length) {
        const saved = new Set(items.filter((item) => item.saved).map((item) => item.id));
        for (const mail of state.server.mail.readLater) saved.add(mail.id);
        counts.saved = saved.size;
      }
    }
    const matching = state.items.filter((item) => item.status === 'active' && interestMatchesById.has(item.id));
    const allowedSectionIds = core.getAllowedSectionIds();
    const sections = core.sectionsShown();
    const visibleSections = resolveVisibleSections(sections, allowedSectionIds);
    const places = core.currentPlaces();
    const snapshot = {
      ...state,
      items,
      felt: core.feltNow(),
      live: { ...state.live },
      visibleSectionIds: [...state.visibleSectionIds],
      allowedSectionIds: [...allowedSectionIds],
      visibleSections,
      places,
      place: placeOf(places, state.section),
      interests: [...state.interests],
      shortcuts: { ...state.shortcuts },
      interestMatchesById: new Map(editionMatches || interestMatchesById),
      suggestedInterests: deriveSuggestedInterests(state.items, state.interests, readerMode || isServer),
      todayInterestMatchCount: matching.length,
      todaySurfacedCount: matching.filter((item) => !item.pinned && item.priority !== 'lifted').length,
      canUndoInterests: own.layoutBase
        ? Boolean(state.server.layout.versions[0]?.fields.every((field) => field === 'interests'))
        : !core.isLiveDisconnected() && core.getActiveInterestUndo().length > 0,
      canCustomizeLayout: core.canCustomizeLayout(),
      ...core.describeLayoutChanges(),
      visibleItems,
      savedCandidates,
      counts,
      unreadImportantMailIds,
      waitingMail,
      page,
      ...(inbox?.isArchive ? { trackingBeforeArchive: buildTrackingModel(inbox.view) } : {}),
      selectedItem,
      isReadOnly: readOnly,
      isSnapshotMode: snapshotMode,
      isLiveMode: liveMode,
      isServerMode: isServer,
      canUndo: !readOnly && state.undoStack.length > 0,
    };
    return { ...snapshot, mailSelection: core.reconcileMailSelection(snapshot), feedSelection: core.reconcileFeedSelection(snapshot) };
  }

  const listState = () => core.withParts(state);

  const actions = {};
  core.actions = actions;
  const methods = Object.assign({}, ...SLICES.map((slice) => slice(core)));
  for (const [name, act] of Object.entries(methods)) {
    actions[name] = function (...args) {
      if (notifying) invalidateState();
      actionDepth += 1;
      try {
        return act.apply(this, args);
      } finally {
        actionDepth -= 1;
        // The reading tracker uses the agent's synchronous action scope.
        if (!actionDepth && !notifying && isAgentAction()) deliver();
      }
    };
  }
  return Object.assign(actions, {
    invalidateState,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState,
    inputView,
    /**
     * The state as it is kept, without working out lists, counts, the Brief or the selection that `getState` adds.
     * For what runs on every scroll, key or tick and needs one plain value. Read only.
     */
    peek: () => state,
  });
}

/** What the parts share: the state the page sees, and what it does not see. */
function createCore(adapter, options) {
  const storage = (name, fallback) => (options[name] === undefined ? fallback() : options[name]);
  const themeStorage = storage('themeStorage', resolveThemeStorage);
  const interestStorage = storage('interestStorage', resolveThemeStorage);
  const customizationStorage = storage('customizationStorage', resolveThemeStorage);
  const proposalSessionStorage = storage('proposalSessionStorage', resolveSessionStorage);

  const mode = adapter.getInfo()?.mode;
  const isReader = mode === 'live' || mode === 'snapshot';
  // `counterphase serve` is writable like the demo, with its own set of sections.
  const isServer = mode === 'server';
  const baseSectionIds = isServer ? SERVER_DEFAULT_SECTION_IDS : DEFAULT_SECTION_IDS;
  const demoTheme = isReader ? DEFAULT_THEME_ID : readSavedTheme(themeStorage);
  const demoLooks = readSavedLooks(isReader ? null : themeStorage);
  const demoSections = isReader ? [...DEFAULT_SECTION_IDS] : readSavedSections(customizationStorage, baseSectionIds);
  const demoShortcuts = isReader ? {} : readSavedShortcuts(customizationStorage);
  const own = {
    activeAdapter: adapter,
    demoTheme,
    demoLooks,
    demoShortcuts,
    snapshotTheme: demoTheme,
    demoSections,
    liveSections: [...LIVE_DEFAULT_SECTION_IDS],
    demoInterests: isReader ? [] : readSavedInterests(interestStorage),
    snapshotInterests: /** @type {string[]} */ ([]),
    demoInterestUndo: /** @type {Array<{ label: string, interests: string[] }>} */ ([]),
    snapshotInterestUndo: /** @type {Array<{ label: string, interests: string[] }>} */ ([]),
    demoCustomizationUndo: /** @type {Array<{ label: string, sections: string[], theme: string, interests: string[] }>} */ ([]),
    liveCustomizationUndo: /** @type {Array<{ label: string, sections: string[], theme: string, interests: string[] }>} */ ([]),
    reviewRevision: 0,
    liveSessionRevision: 0,
    toastSeq: 0,
    serverIsRefreshing: false,
    expectedPageId: null,
    // `counterphase serve` keeps the layout, so that every browser shows the same. Browser storage only
    // remembers the last one, for the first moment after opening.
    /** What the server has, or has been sent. Null without a server layout. */
    layoutBase: /** @type {import('./customization.js').ServerLayout | null} */ (null),
    layoutSaving: /** @type {Promise<void> | null} */ (null),
    layoutFailed: false,
    /** How this browser shows things, as it was before the server kept it: still to send, and what the server refused. */
    toCarry: /** @type {Record<string, any>} */ ({}),
    keptHere: /** @type {Record<string, any>} */ ({}),
    /** Arrived while a change was on its way, so it may be from before that change. */
    heldLayout: null,
    /** The last change that this browser has shown. */
    seenChange: isServer ? readSeenChange(customizationStorage) : 0,
  };
  const core = {
    baseAdapter: adapter,
    themeStorage, interestStorage, customizationStorage, proposalSessionStorage,
    isServer,
    baseSectionIds,
    firstSections: mode === 'live' ? LIVE_DEFAULT_SECTION_IDS : mode === 'snapshot' ? DEFAULT_SECTION_IDS : demoSections,
    own,
    state: {
      ready: false,
      info: adapter.getInfo(),
      greeting: '',
      briefDateLabel: '',
      atAGlance: '',
      items: /** @type {import('../adapter/contract.js').CounterphaseItem[]} */ ([]),
    },
  };
  // A live session never reads or writes the storage of the browser.
  core.prefs = createPrefs(mode === 'live' ? null : themeStorage, { canWrite: () => !core.isReaderSession() });
  return core;
}
