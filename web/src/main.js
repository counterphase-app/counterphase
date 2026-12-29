import { afterNextPaint } from './shared/afterPaint.js';
import { createDemoAdapter } from './adapter/demoAdapter.js';
import { anyBusyJob, nextResumeIn } from './shared/sortingStatus.js';
import {
  consumeTabCapability,
  createLiveReaderAdapter,
  createLiveRefreshController,
  LIVE_REFRESH_INTERVAL_MS,
} from './adapter/liveReaderAdapter.js';
import { resumeSession } from './adapter/rememberedBrowser.js';
import { createServerAdapter, openServerSession } from './adapter/serverAdapter.js';
import { followItemBodies } from './adapter/itemBodies.js';
import { createBuildReloadController, hasActiveDraftOrSend } from './frame/buildReload.js';
import { LIVE_READER_MODE } from './state/liveReaderMode.js';
import { SERVER_MODE } from './state/serverMode.js';
import { STAGED_PROPOSAL } from './state/stagedProposal.js';
import { createStore } from './state/store.js';
import { openAiSettings } from './places/settings/aiSettings.js';
import { openBrowserDialog } from './places/settings/browserDialog.js';
import { createAudioPlayer } from './player/audioPlayer.js';
import { followChapters } from './player/load-chapters.js';
import { createStage } from './player/stage.js';
import { bindVideoLinks } from './player/links.js';
import { openMailChanges } from './places/mail/changesDialog.js';
import { followAsk } from './places/ask/link.js';
import { resumeWaitingQuestion } from './places/ask/transcriptOffer.js';
import { followAskPage } from './places/ask/page.js';
import { followMail } from './places/mail/follow.js';
import { openMailSettings } from './places/settings/mailSettings.js';
import { createOpenedSummaries } from './reader/openedSummary.js';
import { watchJustIn } from './places/mail/justIn.js';
import { followAskIdeas } from './places/ask/ideas.js';
import { followFocusMode } from './reader/focus/page.js';
import { followHighlights } from './reader/highlights/page.js';
import { openItemNote } from './reader/highlights/noteWindow.js';
import { followFetchAhead } from './reader/fetchAhead.js';
import { followSummaryViewport } from './reader/summaryViewport.js';
import { followReaderLinks } from './reader/linkReader.js';
import { followXFrames } from './reader/xFrame.js';
import { followArticles } from './reader/opened.js';
import { loadPictures } from './reader/pictures.js';
import { openPhoneSettings, watchPhone } from './places/settings/phoneSettings.js';
import { openXSettings } from './places/settings/xSettings.js';
import { focusReader } from './frame/focus.js';
import { checkWhileHidden, followTabMarker } from './frame/tabMarker.js';
import { createOtherTabs } from './player/otherTabs.js';
import { PREFS_KEY, readPref } from './shared/prefs.js';
import { followNotices } from './places/calendar/notices.js';
import { followMessageNotices } from './places/messages/notices.js';
import { followCalendar } from './places/calendar/follow.js';
import { followCatchUpWeek } from './places/feed/catchUpWeek.js';
import { handleKeydown } from './frame/keyboard.js';
import { pressJump } from './frame/listJump.js';
import { sourceReturn } from './frame/sourceReturn.js';
import { followAddress, readInitialAddress } from './frame/address.js';
import { followFlow } from './places/feed/flow/page.js';
import { isCards, isFlow } from './places/feed/flow/state.js';
import { mountApp } from './frame/app.js';
import { followDictation } from './shared/dictation/page.js';
import { isNarrow } from './shared/widths.js';
import { hasUnsavedText } from './shared/drafts.js';
import { accountUseOf } from './places/start/model.js';
import { followStart } from './places/start/follow.js';
import { openPeopleDialog, takeSignIn } from './places/settings/peopleDialog.js';
import { openSourcesDialog } from './places/settings/sourcesDialog.js';
import { openSocialDialog } from './places/social/dialog.js';
import { paintProgress } from './player/views.js';
import { chaptersOf } from './player/chapters.js';
import { playerItem } from './player/playable.js';
import { createBar } from './agent/bar.js';
import { createQuick } from './agent/quick.js';
import { createHands } from './agent/hands.js';
import { followAgents } from './agent/link.js';
import { createAgentPage } from './agent/page.js';
import { touch } from './agent/touch.js';
import { createVisits, watchPage } from './places/algorithm/visits.js';

async function bootstrap() {
  const root = document.getElementById('app');
  if (!root) return;

  const isLive = Boolean(LIVE_READER_MODE && LIVE_READER_MODE.enabled);

  if (isLive) {
    // Immediately read and clear the random tab capability from the URL fragment.
    const initialCapability = consumeTabCapability(window.location, window.history);

    const liveAdapter = createLiveReaderAdapter({
      initialCapability,
      snapshotPath: LIVE_READER_MODE.snapshotPath,
      disconnectPath: LIVE_READER_MODE.disconnectPath,
      capabilityHeader: LIVE_READER_MODE.capabilityHeader,
    });

    // Live reader sessions never read or write any browser storage.
    const store = createStore(liveAdapter, {
      themeStorage: null,
      interestStorage: null,
      customizationStorage: null,
      proposalSessionStorage: null,
    });

    const refreshController = createLiveRefreshController({
      intervalMs:
        typeof LIVE_READER_MODE.refreshIntervalMs === 'number'
          ? LIVE_READER_MODE.refreshIntervalMs
          : LIVE_REFRESH_INTERVAL_MS,
      onRefresh: async () => {
        const res = await store.refreshLiveSnapshot();
        return Boolean(res && res.ok);
      },
    });

    store.subscribe((nextState) => {
      if (nextState.live.status === 'disconnected') {
        refreshController.stop();
      }
    });

    followReaderLinks({ store });
    mountApp(root, store, {
      refreshLive() {
        if (refreshController.isRunning()) {
          void refreshController.triggerNow();
        } else {
          void store.refreshLiveSnapshot();
        }
      },
      async disconnectLive() {
        refreshController.stop();
        await store.disconnectLiveReader({ notifyBridge: true, reason: 'user_disconnected' });
      },
    });

    bindGlobalKeyboard(store);

    // Clear the view before it can enter the back/forward cache, even during initial load.
    window.addEventListener('pagehide', () => {
      refreshController.stop();
      void store.disconnectLiveReader();
    }, { once: true });
    const state = await store.init();
    if (state.live.status === 'connected') {
      refreshController.start();
    }

    return;
  }

  if (SERVER_MODE.enabled) {
    await bootstrapServer(root);
    return;
  }

  const adapter = createDemoAdapter();
  const store = createStore(adapter);

  const links = followReaderLinks({ store });
  const address = followAddress(store, { isCover, linkIsOpen: links.isOpen });
  mountApp(root, store, { back: address.back });
  followFocusMode(root, store);
  followFlow(root, store);
  await store.init();
  address.go(readInitialAddress(window.location, store.getState()));
  if (STAGED_PROPOSAL) {
    store.openStagedProposal(STAGED_PROPOSAL);
  }

  bindGlobalKeyboard(store, address);

  // Simulated local podcast playback timer (no network audio stream)
  window.setInterval(() => {
    if (store.getState().podcast.playingId) {
      store.tickPodcast(1);
    }
  }, 1000);
}

/** Real feeds from `counterphase serve` on this computer. */
async function bootstrapServer(root) {
  // The link from the server also uses what is behind the #, and takes it away.
  const requested = new URL(window.location.href);
  const launchCode = consumeTabCapability(window.location, window.history);
  if (launchCode && requested.pathname === '/') requested.hash = '';
  let tabStorage = null;
  try {
    tabStorage = window.sessionStorage;
  } catch {
    // A reload will then need a new link.
  }
  const token = await openServerSession({ launchCode, storage: tabStorage, resume: resumeSession });
  // Also after a restart of the server, while this page stays open.
  const resume = async () => {
    const next = await resumeSession();
    try {
      if (next) tabStorage?.removeItem('counterphase.web.server.token.v1');
    } catch {
      // Only affects the next reload.
    }
    return next;
  };
  let buildReload = null;
  const adapter = createServerAdapter({
    token,
    resume,
    onBuildId: (buildId) => void buildReload?.observe(buildId),
    onAccessLost: (message) => store.noteServerAccessLost(message),
    onTaught: () => pollAfterLearning(),
  });
  const store = createStore(adapter);
  buildReload = createBuildReloadController({
    store,
    adapter,
    isBusy: () => hasActiveDraftOrSend(root, store.peek()),
    reload: () => window.location.reload(),
    storage: tabStorage,
  });
  let visits = null;

  // A question that waited for a transcript while its page was closed.
  store.subscribe(() => resumeWaitingQuestion(store));
  window.addEventListener('pagehide', () => store.finishDeletingConversation());

  // The version-2 Projects page loads when the person enters Projects and is
  // cleared again when they leave, so a return always shows fresh data and a
  // lost-access or stale response never lingers.
  store.subscribe((next) => {
    if (next.section === 'progress') void store.loadProjectsPageIfShown();
    else store.clearProjectsPage();
  });

  let timer = null;
  // While the server does not answer, ask again quietly and more often, so the banner clears soon after it is back.
  let misses = 0;
  const RETRY_MS = [2000, 4000, 8000, 15_000, 30_000];
  async function poll(options) {
    window.clearTimeout(timer);
    if (store.peek().server.accessLost) return;
    const result = await store.syncServer(options);
    if (store.peek().server.accessLost) return;
    misses = result.ok ? 0 : misses + 1;
    // Look again soon while the server is still fetching feeds.
    const { frontPage, server } = store.peek();
    const editionState = server.brief?.edition?.state;
    const preparing = frontPage?.preparing || server.brief?.preparing || server.ai?.frontPage?.renewing
      || editionState === 'waiting' || editionState === 'writing' || Boolean(server.x?.running);
    // Faster while any sorting job of the status contract works, waits, or goes on shortly (docs/SORTING-STATUS.md).
    const delay = misses ? RETRY_MS[Math.min(misses, RETRY_MS.length) - 1]
      : result.refreshing || preparing ? 2000 : result.aiWorking || anyBusyJob(server) ? 4000
      : Math.min(SERVER_MODE.pollIntervalMs, waitingForAi(store) ? 10_000 : Infinity, nextResumeIn(server) ?? Infinity);
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (document.visibilityState === 'visible') void poll();
    }, delay);
    void listenToPhone();
  }

  // What the person reads, plays, saves or archives changes the order at once on the server. Ask for it when they pause,
  // rather than at the next regular look. The list on screen keeps its place, see shared/listHold.js.
  let learntTimer = null;
  function pollAfterLearning() {
    window.clearTimeout(learntTimer);
    learntTimer = window.setTimeout(() => {
      if (document.visibilityState === 'visible') void poll();
    }, 1500);
  }

  // A problem seen by any other request is checked again soon, also before the next regular look.
  // Likewise, when sorting or Brief writing wakes up (for example right after "Sort now"), shorten a long idle poll wait.
  let quickCheck = null;
  let wasBusy = false;
  store.subscribe((next) => {
    const editionState = next.server?.brief?.edition?.state;
    const busyNow = Boolean(
      next.frontPage?.preparing || next.server?.brief?.preparing || next.server?.ai?.frontPage?.renewing
      || editionState === 'waiting' || editionState === 'writing' || next.server?.x?.running
      || anyBusyJob(next.server),
    );
    if (busyNow && !wasBusy && !next.server?.accessLost && document.visibilityState === 'visible') {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (document.visibilityState === 'visible') void poll();
      }, 2000);
    }
    wasBusy = busyNow;
    if (!next.server?.problem || next.server.accessLost || misses || quickCheck) return;
    quickCheck = window.setTimeout(() => {
      quickCheck = null;
      if (store.getState().server.problem) void poll();
    }, RETRY_MS[0]);
  });

  const listenToPhone = watchPhone({
    call: adapter.callFeature,
    isWanted: () => document.visibilityState === 'visible' && Boolean(store.getState().server.phone) && store.getState().server.phone.state !== 'off',
    onNews: () => void poll(),
  });

  /** The last sign-in of each network, so that the list can be opened again without another one. */
  const signIns = new Map();
  /** In the setup nobody is followed before the start. Otherwise it counts at once. @param {any} network @param {string} [id]   The sign-in that the person comes back from @param {HTMLElement | null} [host]   Its place on the setup's own page */
  async function openPeople(network, id = signIns.get(network) || '', host = null) {
    const { start: setup } = store.getState();
    if (id) signIns.set(network, id);
    // Step by step it has a page of its own, and `fillStartForm` puts it there.
    if (setup.isOpen && setup.way === 'steps' && !host) return void store.openStartPage(`follow-${network}`);
    if (setup.isOpen) {
      const chosen = setup.added.filter(({ url, isPerson }) => isPerson && url.startsWith(`social:${network}:`)).map(({ url }) => url);
      return openPeopleDialog({
        network, id, call: adapter.callFeature, followed: setup.followed.filter((url) => url.startsWith('social:')), chosen: chosen.length ? chosen : null, go: 'Bring in', onChoose: (answer) => store.choosePeople(answer),
        host, onClose: (hasChosen) => host && store.openStartPage(hasChosen ? 'follow' : 'follow-social'),
      });
    }
    const { sources } = await adapter.callFeature('/api/sources/list').catch(() => ({ sources: [] }));
    return openPeopleDialog({
      network, id, call: adapter.callFeature, followed: sources.filter((one) => one.id.startsWith('social:')).map((one) => one.id), go: 'Follow',
      async onChoose({ people, ids }) {
        await adapter.callFeature('/api/sources/follow', { accounts: people.filter((one) => ids.includes(one.id)) });
        void poll();
      },
    });
  }
  /** Back in this tab from the page of Bluesky or Mastodon. The setup can open on that page by itself, so it knows the sign-in first. */
  const back = takeSignIn();
  if (back) signIns.set(back.network, back.id);
  async function comeBack() {
    if (!back) return;
    if (store.getState().start.isOpen) await store.readStart();
    await openPeople(back.network, back.id);
  }

  /** The setup's page leaves a place for the form it is about. The form is the one of Settings, and stays while the page is drawn again. */
  function fillStartForm() {
    const host = /** @type {HTMLElement | null} */ (root.querySelector('.start-account-form[data-form]:empty'));
    if (!host || document.querySelector('.ai-dialog')) return;
    const { form, provider = '' } = host.dataset;
    if (form === 'mail') return void openStartMail(host, provider);
    if (form === 'x') return void openXSettings({ call: adapter.callFeature, onChange: () => void poll(), host, onClose: (hasChanged) => store.openStartPage(hasChanged ? 'follow' : 'follow-social') });
    void openPeople(form, undefined, host);
  }
  const openStartMail = (host, provider) => openMailSettings({
    part: 'account', offers: ['mail', 'calendar'], call: adapter.callFeature, onChange: () => void poll(),
    setup: {
      host, provider,
      choice: () => accountUseOf(store.peek().start), choose: store.setStartAccountUse, connected: store.enableStartAccountPart,
      readsAgent: () => store.peek().start.accountAgent, chooseAgent: store.setStartAccountAgent,
      subscribe: store.subscribe, leave: store.previousStep,
      async done({ addresses, sources, said }) {
        await poll();
        store.showConnected({ from: `mail-${provider}`, said, addresses });
        // The page says what is being fetched, so it hears soon when that is in.
        if (sources.length) window.setTimeout(() => void poll(), 1500);
      },
    },
  });

  const openAi = (part) => void openAiSettings({ part, x: store.getState().server?.x, call: adapter.callFeature, onChange: () => void (store.getState().start.isOpen ? store.readStartAi() : poll().then(() => store.loadTasteIfShown())), openLearnt: () => store.openSetting('you.learning') });
  const links = followReaderLinks({ call: adapter.callFeature, store, loadArticle: (id) => articles.retry(id) });
  followXFrames(store);
  const address = followAddress(store, { isCover, linkIsOpen: links.isOpen });
  mountApp(root, store, {
    back: address.back,
    reloadPage: () => buildReload?.reloadNow(),
    seenItems: () => visits.seen(),
    openAi,
    refreshServer() {
      void store.renewFeedOrder(async () => {
        await visits?.tellExposures();
        await poll({ requestRefresh: true, manualBriefRefresh: store.getState().section === 'today' });
      });
      void adapter.callFeature('/api/mail/check', {}).catch(() => {});
      // Accounts are checked apart from feeds. Show their posts when they are in.
      adapter.callFeature('/api/sources/refresh', {}).then(() => poll(), () => {});
      void store.loadProjectsPageIfShown({ force: true });
    },
    retryConnectivity() {
      void adapter.callFeature('/api/mail/recover', {}).catch(() => {});
      void poll({ requestRefresh: true });
      adapter.callFeature('/api/sources/refresh', {}).then(() => poll(), () => {});
    },
    reconnectAccount(reconnect) {
      void openMailSettings({
        reconnect,
        offers: accountPartsOn(store.getState()),
        call: adapter.callFeature,
        onChange: () => void poll(),
      });
    },
    retryAccount({ id, type }) {
      const path = type === 'calendar' ? '/api/calendar/check' : '/api/mail/check';
      void adapter.callFeature(path, { id }).then(() => poll(), () => poll());
    },
    openSources: () => void openSourcesDialog({ call: adapter.callFeature, onChange: () => void poll({ requestRefresh: true }), onPeople: (network) => void openPeople(network) }),
    openPeople: (network) => void openPeople(network),
    openSocial: () => void openSocialDialog({ call: adapter.callFeature, onChange: () => void poll() }),
    retryArticle: (id) => articles.retry(id),
    noteHighlight: (id, anchor) => highlights.openNote(id, anchor),
    openBrowser: () => void openBrowserDialog({ call: adapter.callSession, openCommand: store.getState().server.openCommand }),
    mail: {
      find: () => mail.find(), retrySearch: () => mail.retrySearch(), rest: (id) => mail.rest(id), retryDetail: (id) => mail.retryDetail(id), more: (key) => mail.more(key), pictures: (id) => mail.pictures(id), summarise: (id) => mail.summarise(id), file: (...args) => mail.file(...args), refreshFolder: () => mail.refreshFolder(),
    },
    ticketWallet: {
      pass: (sourceMailId, attachmentId) => adapter.callFeature(`/api/brief/ticket-wallet/pkpass?sourceMailId=${encodeURIComponent(sourceMailId)}&attachmentId=${encodeURIComponent(attachmentId)}`),
      qr: (sourceMailId, ticketIndex) => adapter.callFeature(`/api/brief/ticket-wallet/qr?sourceMailId=${encodeURIComponent(sourceMailId)}&ticketIndex=${encodeURIComponent(ticketIndex)}`),
    },
    openMail(part) {
      void openMailSettings({ part, offers: accountPartsOn(store.getState()), call: adapter.callFeature, onChange: () => void poll() });
    },
    openMailChanges: () => void openMailChanges({ call: adapter.callFeature, onChange: () => void poll() }),
    openPhone: () => void openPhoneSettings({ call: adapter.callFeature, onChange: () => void poll() }),
    openX: () => void openXSettings({ call: adapter.callFeature, onChange: () => void poll() }),
  });
  store.subscribe(fillStartForm);
  followDictation({ store, call: adapter.callFeature });
  const highlights = followHighlights({ root, store, call: adapter.callFeature });
  bindGlobalKeyboard(store, { back: address.back, highlightSelected: highlights.highlightSelected });
  // After the page itself, so that it is drawn first. A lost report only costs one visit.
  visits = createVisits({ store, onNewVisit: (sent) => void store.renewFeedOrder(async () => { await sent; await poll(); }), view: watchPage(root, (state) => isCover(state || store.getState())), send: (report) => adapter.callFeature('/api/ai/visit', report).then((answer) => answer?.learnt && pollAfterLearning()).catch(() => {}) });
  followFocusMode(root, store);
  followFlow(root, store);
  bindPlayer(root, store, adapter, visits);
  const mail = followMail({ store, call: adapter.callFeature, isCover });
  followItemBodies({ store, fetchBody: adapter.fetchItemBody, findBodyMatches: adapter.findBodyMatches });
  loadPictures(root, adapter.callFeature);
  const visibleSummaryIds = followSummaryViewport(root, store, adapter.callFeature);
  followFetchAhead(store, adapter.callFeature, { visibleIds: visibleSummaryIds });
  const articles = followArticles({ root, store, call: adapter.callFeature, isCover: () => isCover(store.getState()) });
  createOpenedSummaries({
    store, call: adapter.callFeature, refresh: () => store.syncServer(),
  });
  followAskIdeas({ store, call: adapter.callFeature, refresh: () => store.syncServer() });
  watchJustIn({ store, call: adapter.callFeature });
  followStart(store);
  followCalendar(store);
  followCatchUpWeek({ store, call: adapter.callFeature });
  followNotices(store, adapter.callFeature);
  const messageNotices = followMessageNotices(store, adapter.callFeature);
  const { section } = store.getState();
  await store.init();
  // Who already went somewhere while the page was opening stays there.
  const at = store.getState().section;
  address.go(at === section ? readInitialAddress(requested, store.getState()) : { section: at, itemId: null, setting: null });
  // After the address, so that the place in front is the one that was asked for.
  followTabMarker(store);
  // Draw the held page while the server decides whether it is time for another one.
  void store.openFrontPage();
  store.startAsk();
  followAsk({ store, call: adapter.callFeature });
  followAskPage({ root, store });
  const agents = openToAgents({ root, store, call: adapter.callFeature, openAi });
  void poll().then(comeBack);
  const checkSourcesOnReturn = sourceReturn({
    online: () => navigator.onLine !== false,
    async check() {
      await Promise.allSettled([adapter.callFeature('/api/mail/recover', {}), store.refreshSection('feed')]);
      await poll();
    },
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') {
      store.passTime();
      void checkSourcesOnReturn();
    } else if (navigator.onLine !== false) void checkWhileHidden({ state: store.getState(), call: adapter.callFeature, poll });
  }, MINUTE_MS);
  // What another tab of this browser has seen is seen here too: "N new" beside Mail.
  window.addEventListener('storage', (event) => {
    if (event.key === PREFS_KEY) store.noteMailLookedElsewhere(readPref(event.newValue, 'mailLookedAt'));
  });
  const followChanges = followLayout(store, adapter, poll, agents.look, messageNotices);
  const followProjectChanges = followProgress(store, adapter);
  const checkReturn = watchReturn({ store, hasUnsavedText: () => hasUnsavedText(root, store.getState()) });
  store.notePageVisible(document.visibilityState === 'visible');
  document.addEventListener('visibilitychange', () => {
    store.notePageVisible(document.visibilityState === 'visible');
    store.saveDrafts();
    void checkReturn();
    if (document.visibilityState !== 'visible') return;
    if (!checkSourcesOnReturn()) void poll();
    void followChanges();
    void followProjectChanges();
  });
  window.addEventListener('focus', () => {
    store.rereadDrafts();
    if (store.getState().server.problem) void poll();
    void checkSourcesOnReturn({ visible: document.visibilityState === 'visible' });
  });
  let backOnlineTimer = null;
  window.addEventListener('offline', () => {
    window.clearTimeout(backOnlineTimer);
    store.setNetworkOffline(true);
  });
  window.addEventListener('online', () => {
    store.setNetworkOffline(false);
    void checkSourcesOnReturn({ restored: true });
    window.clearTimeout(backOnlineTimer);
    backOnlineTimer = window.setTimeout(() => store.clearBackOnline(), 6200);
  });
  window.addEventListener('beforeunload', (event) => {
    store.saveDrafts();
    if (adapter.hasUnsavedChanges() || hasUnsavedText(root, store.getState())) event.preventDefault();
  });
}

/** The page for the person's own agent, and for the ones outside that may use it. */
function openToAgents({ root, store, call, openAi }) {
  const page = createAgentPage({ root, store });
  const hands = createHands({ page, touch, onAsk: (card) => bar.addCard(card) });
  const bar = createBar({ store, call, undo: hands.undo, halt: (agent, key) => link.stop(agent, key), quick: createQuick({ store, root }), openAi });
  // The bar has an Undo of its own. A question in the Ask panel gets it where the person looks.
  const link = followAgents({ store, call, page, hands, onOutside: (about) => bar.outside(about), onWrote: (key) => bar.isBusy() || store.agentWrote(() => hands.undo(key)) });
  store.connectAgentPage({ describe: page.describe, undo: hands.undo });
  return link;
}

/**
 * Someone who comes back to this tab after a while, or whose computer slept, may need another page. Someone who was
 * here all the time never does.
 */
function watchReturn({ store, hasUnsavedText: isWriting }) {
  let seenAt = Date.now();
  let wasVisible = document.visibilityState === 'visible';
  async function check() {
    const away = Date.now() - seenAt;
    const isVisible = document.visibilityState === 'visible';
    if (isVisible || wasVisible) seenAt = Date.now();
    wasVisible = isVisible;
    const { awayMinutes } = store.getState().server.ai || {};
    if (isVisible && away >= awayMinutes * 60_000 && !isWriting()) await store.returnToPage();
  }
  setInterval(check, RETURN_TICK_MS);
  return check;
}
const RETURN_TICK_MS = 30_000;
const MINUTE_MS = 60_000;

/**
 * Show a change by the person's agent, or in another browser, at once instead of at the next poll. The
 * server answers when something changed. Only while the page is visible, with one request at a time.
 */
function followLayout(store, adapter, poll, onNews, messageNotices) {
  let following = false;
  /** How many arrivals of new mail the server had counted when this page last looked. */
  let mailSeen = null;
  /** How many agent news wakes the server had counted when this page last looked (not tied to item revision). */
  let newsSeen = null;
  let controller = null;
  const shouldWait = ({ server } = store.peek()) =>
    Boolean(server.layout) && (document.visibilityState === 'visible' || server.messages?.notices?.isOn);

  async function follow(state) {
    if (following || !shouldWait(state)) return;
    following = true;
    while (shouldWait()) {
      const layout = store.getState().server.layout;
      const { seq } = layout;
      const news = newsSeen === null ? (layout.news ?? 0) : newsSeen;
      const now = () => store.getState().server.layout;
      controller = new AbortController();
      try {
        // New mail is shown within seconds, also when it was filed out of sight: see Just in.
        const sinceMail = mailSeen === null ? '' : `&mail=${mailSeen}`;
        const change = await adapter.callFeature(`/api/layout/wait?after=${seq}&news=${news}${sinceMail}`, undefined, { signal: controller.signal });
        controller = null;
        if (!shouldWait()) break;
        const hasMail = mailSeen !== null && change.mail !== undefined && change.mail !== mailSeen;
        if (change.mail !== undefined) mailSeen = change.mail;
        const hasNews = change.news !== undefined && change.news !== news;
        if (change.news !== undefined) newsSeen = change.news;
        if (hasMail && change.seq === now().seq && !hasNews) {
          await poll();
          await pause(300);
        } else if (change.seq !== now().seq || hasNews) {
          onNews();
          await poll({ requestRefresh: change.sources });
          // The server was started again with other data, or the page could not be updated. Otherwise only a breath: an agent can send a lot.
          await pause(change.seq !== now().seq && now().seq === seq ? 5000 : 300);
        }
      } catch (err) {
        controller = null;
        if (err.code === 'aborted') break;
        if (err.code === 'access_denied') break;
        messageNotices?.markOffline?.();
        await pause(10_000);
      }
    }
    following = false;
  }
  store.subscribe((state) => {
    if (shouldWait(state)) void follow(state);
    else controller?.abort();
  });
  void follow();
  return follow;
}

/** Live STATUS.md updates: server answers when a watched project file changes. */
function followProgress(store, adapter) {
  let following = false;
  async function follow(on = store.peek().server.progress?.on) {
    if (following) return;
    if (document.visibilityState !== 'visible' || !on) return;
    following = true;
    while (document.visibilityState === 'visible' && store.getState().server.progress?.on) {
      const seq = store.getState().server.progress.seq || 0;
      try {
        const change = await adapter.callFeature(`/api/progress/wait?after=${seq}`);
        if (change.seq !== (store.getState().server.progress?.seq || 0)) await store.refreshProgress();
      } catch (err) {
        if (err.code === 'access_denied') break;
        await pause(5000);
      }
    }
    following = false;
  }
  store.subscribe((state) => {
    if (state.server.progress?.on) void follow(true);
  });
  void follow();
  return follow;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function bindPlayer(root, store, adapter, visits) {
  store.connectPlayer(adapter.callFeature);
  setInterval(() => store.tickSleep(), 1000);
  const stage = createStage(root, store);
  bindVideoLinks(root, store, stage.rememberOpener);
  const others = createOtherTabs(store, {
    latest: async (id) => (await adapter.callFeature('/api/items?bodies=0')).items?.find((item) => item.id === id)?.positionSec,
  });
  const player = createAudioPlayer({
    store,
    others,
    mediaFor: stage.mediaFor,
    resolveAudio: (id) => adapter.callFeature(`/api/sources/audio-url?id=${encodeURIComponent(id)}`),
    // A missed save only costs a few seconds of position.
    savePosition(id, positionSec, { watched, finished, durationSec, linkedVideo } = {}) {
      if (linkedVideo) return store.rememberLinkedVideo(linkedVideo, positionSec, watched);
      if (store.skipsSaveOf(id)) return;
      store.rememberPlayed(id, positionSec);
      store.savedPosition(id, positionSec, { finished });
      void adapter.callFeature('/api/sources/position', {
        id,
        positionSec,
        ...(watched && { watched }),
        ...(finished && { finished }),
        ...(Number.isFinite(durationSec) && durationSec > 0 && { durationSec }),
      }).catch(() => {});
    },
    onProgress(id, positionSec, details) {
      const state = store.getState();
      const item = playerItem(state, id);
      if (details?.ended) {
        const dur = Number.isFinite(details.durationSec) && details.durationSec > 0 ? Math.round(details.durationSec) : 0;
        store.savedPosition(id, 0, { finished: true });
        void adapter.callFeature('/api/sources/position', {
          id,
          positionSec: 0,
          finished: true,
          ...(dur ? { durationSec: dur } : {}),
        }).catch(() => {});
      }
      paintProgress(root, id, positionSec, {
        chapters: item ? chaptersOf(state, item) : null,
        seeked: Boolean(details?.seeked || details?.ended),
      });
      visits.onProgress(id, positionSec, details);
    },
  });
  // After the player, so that it has acted on a change before the other tabs hear of it.
  others.connect(player);
  window.addEventListener('pagehide', () => {
    player.saveNow();
    others.leave();
  });

  followChapters(store, adapter);
}

/** New items will get their summaries soon, so the page looks again earlier. */
function waitingForAi(store) {
  const ai = store.getState().server.ai;
  return ai?.state === 'ready' && ai.mode === 'background' && (ai.waiting > 0 || ai.usedToday === 0);
}

function bindGlobalKeyboard(store, { back = (close) => close(), highlightSelected } = {}) {
  const hooks = {
    highlightSelected,
    isNarrow,
    focusSearch() {
      const { section } = store.getState();
      if (section === 'settings') return focusField('settings-search');
      if (section === 'today' || section === 'event') return store.openFind();
      store.showFilter(true);
      // Where the filter was hidden, its field is drawn by the next render: focus it then, unless it already has focus.
      const focusFilter = () => document.activeElement?.id === 'search-input' || focusField('search-input');
      focusFilter();
      void (afterNextPaint() || Promise.resolve()).then(focusFilter);
    },
    focusNote() {
      if (focusField('note-edit-body')) return;
      const current = store.getState();
      const item = current.selectedItem;
      if (current.isReadOnly || !item || item.kind === 'note' || !current.items.some(({ id }) => id === item.id)) return;
      const anchor = document.querySelector('.focus-head [data-menu="focus-more"], [data-reader-toolbar] [data-menu="item"], [data-reader-toolbar], .detail-col .reader-in, [data-part="list"] .on, [data-part="list"] .is-selected');
      const rect = anchor?.getBoundingClientRect() || new DOMRect(window.innerWidth / 2 - 160, 120, 320, 32);
      openItemNote({
        id: item.id, rect,
        save: (text) => {
          if (text.trim() && !store.getState().isReadOnly) store.addItemNote(item.id, text);
        },
      });
    },
    focusReader,
    openOriginal: () => document.querySelector('.detail-col .source-link-pill')?.click(),
    blurActive: () => document.activeElement?.blur?.(),
    back,
    jump: pressJump,
  };
  window.addEventListener('keydown', (event) => handleKeydown(event, store, hooks));
}

function focusField(id) {
  const field = document.getElementById(id);
  field?.focus();
  field?.select?.();
  return Boolean(field);
}

/** Below the list on a phone, and over the Brief or Feed Cards/Flow everywhere, the open item covers what was there. */
const isCover = (state) => isNarrow() || state.section === 'today' || isCards(state) || isFlow(state);

void bootstrap();

/** Which accounts can be connected now. During the setup the parts are what was chosen there. */
function accountPartsOn({ start, chosen }) {
  const isOn = (part) => (start?.isOpen && start.isReady ? start.use[part] : chosen?.modules?.find(({ id }) => id === part)?.on ?? true);
  const on = /** @type {('mail' | 'calendar')[]} */ (['mail', 'calendar']).filter(isOn);
  return on.length ? on : undefined;
}
