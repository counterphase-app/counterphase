import { countGettingStartedDone, dismissedGettingStartedSteps, gettingStartedSteps, isGettingStartedHidden } from './gettingStarted.js';
import { GETTING_STARTED_WORDS } from './gettingStartedWords.js';
import { isOfflineState } from '../../state/connectivity.js';
import { briefOverview, browserTimeZone, isOnShortPage } from './page.js';
import { feedTopIds } from './picks.js';
import { importantMail } from '../mail/list.js';
import { noteOpened, readTopicMemory } from './trendingPart.js';
import { watchBriefReturn } from './freshEdition.js';
import { canRefreshBrief, REFRESH_NOTE_MS, refreshHeld, refreshNote } from './refresh.js';
import { editionKey } from './editionName.js';
import { sortingJobsOf, stageOf } from '../../shared/sortingStatus.js';

/** How many seen rows are remembered: far more than a Brief and what waits under it. */
const SEEN_ROWS = 600;

export function briefSlice(core) {
  const { state, own, isServer, prefs } = core;
  Object.assign(state, {
    // Today in `counterphase serve`: a short page that stays as it is until the person asks for the next one.
    frontPage: /** @type {null | { id: string, preparing: boolean, top: string[], more: string[] }} */ (null),
    briefEditionOrder: null,
    /** Which trending topics were opened (trendingPart.js). Only in this browser. */
    briefTopics: readTopicMemory(prefs.get('brief.topics', null)),
    writtenEditionSlot: null,
    briefShortRead: false,
    briefPrioritiesOpen: false,
    briefActivity: false,
    manualBriefRefresh: false,
    nextPage: { newCount: 0, hasSorted: false },
    restOpen: false,
    /** The "Waiting for you" card whose reply is open on the Brief (Test 7, B7). */
    briefReplyId: null,
    /** The row opened in place on the one-page Brief (Test 8, decision 3), and whether the lead shows the whole edition. */
    briefOpenId: null,
    briefOpenSize: null,
    briefLonger: false,
    /** The cards with "Longer" pressed: whether it is open, and what the server last said. */
    briefSummaries: /** @type {Record<string, { isOpen: boolean, state: string, message?: string, reason?: string }>} */ ({}),
    /** Refresh was pressed: `busy` until the server answers, then what to say for a few seconds. */
    briefRefresh: { busy: false, note: null },
    /** The edition whose fuller text was asked for, until the server answers. */
    briefLongerAsked: null,
    /** Every item as it stood when a thumb was pressed on the Brief: the page stays as it is until the person leaves it. */
    briefFelt: /** @type {null | Map<string, any>} */ (null),
    /** What was said about paragraphs, by edition and paragraph. In this tab only; the server keeps counts alone. */
    briefEditionNoted: /** @type {Record<string, 'useful' | 'tooLong' | 'wrong'>} */ ({}),
    /**
     * The rows the person has seen, so that the others are marked New. Null until the first Brief of this browser is
     * sorted: then everything would be new. Ids only, and only in this browser.
     */
    briefSeen: /** @type {null | Set<string>} */ (Array.isArray(prefs.get('brief.seenRows', null)) ? new Set(prefs.get('brief.seenRows', null)) : null),
    /** What "N new · Show" brought onto the page, shown first in Your day (Test 7, B8). */
    briefFresh: null,
    pinsOpen: false,
    /** The line about a Brief without an AI, once the person has read it. */
    briefWithoutAiHidden: prefs.get('brief.withoutAiHidden', false) === true,
    /** What the person has on the screen of the Brief, which later arrivals never move: "1 new" in the heading instead. */
    briefHold: /** @type {null | { rows: string[], tiles: string[], known: Set<string> }} */ (null),
    missedDismissed: /** @type {Record<string, boolean>} */ ({}),
    gettingStarted: {
      hidden: prefs.get('brief.gettingStartedHidden', false) === true,
      dismissed: prefs.get('brief.gettingStartedDismissed', []),
      stayThisVisit: false,
      shapeOpen: false,
      journalOpen: false,
      journalShare: false,
    },
  });

  /** Ask the server for the next front page and show it. */
  async function renewFrontPage(reason, details = {}) {
    if (!isServer || !state.server.ai || (!state.frontPage && reason !== 'open') || typeof own.activeAdapter.callFeature !== 'function') return false;
    let watch;
    let checking;
    try {
      // The server chooses with the topics it has, so they go first.
      core.saveLayout();
      while (own.layoutSaving) await own.layoutSaving;
      if (!state.visibleSectionIds.includes('today')) return false;
      // The renewal response arrives after curation. Look for its dispatch while the request is still open.
      watch = setInterval(() => {
        if (state.section === 'today' && !checking) {
          checking = core.actions.syncServer().finally(() => { checking = null; });
        }
      }, 750);
      watch.unref?.();
      const { id } = await own.activeAdapter.callFeature('/api/ai/front-page', { reason, from: state.frontPage?.id, timeZone: browserTimeZone(), ...details });
      clearInterval(watch);
      await checking;
      own.expectedPageId = id;
      const snapshot = await own.activeAdapter.sync({ force: true });
      if (snapshot) core.applyServerSnapshot(snapshot);
      core.notify();
      return true;
    } catch (err) {
      core.showServerProblem(err);
      return false;
    } finally {
      clearInterval(watch);
    }
  }

  let activityTimer = null;
  function syncEditionOrder() {
    if (!isServer || !isOnShortPage(state) || state.frontPage.preparing) return;
    const edition = state.frontPage.id;
    const held = state.briefEditionOrder?.edition === edition ? state.briefEditionOrder : null;
    const { attention, mail } = briefOverview(
      { ...core.withParts(state), isServerMode: true, briefEditionOrder: held }, undefined, Date.now(), { includeRelated: false },
    );
    state.briefEditionOrder = {
      edition,
      attention: attention.map(({ id }) => id),
      mail: mail.map(({ id }) => id),
    };
  }

  /**
   * Worth opening on the board: the Feed's own top in the Feed's rank, less a place for each day of age. It follows
   * every sorting; what the person has on the screen is held apart (`briefHold`) and does not move, and a newer pick
   * that belongs above it waits behind "1 new" in the heading. Once, when the first sorting of the Feed is done, that
   * hold is dropped, because the first picks were chosen when only the newest items were sorted (Test 8, CTO run 4).
   * The row the person has open stays.
   */
  let picksFrom = null;
  let sortedBefore = new Set();
  const sortedIds = () => new Set(state.items.filter(({ feedPlace }) => feedPlace && feedPlace.place !== 'waiting' && !feedPlace.provisional).map(({ id }) => id));
  /** Adds what is on the screen now to what is held. `own.briefSight` is the page's (clock.js); without it nothing is. */
  function holdSeen(known) {
    const seen = state.section === 'today' && own.pageVisible !== false ? own.briefSight?.() : null;
    if (!seen || (!seen.rows.length && !seen.tiles.length)) return;
    const held = state.briefHold || { rows: [], tiles: [], known };
    const rows = [...new Set([...held.rows, ...seen.rows])];
    const tiles = [...new Set([...held.tiles, ...seen.tiles])];
    if (state.briefHold && rows.length === held.rows.length && tiles.length === held.tiles.length) return;
    state.briefHold = { ...held, rows, tiles };
  }
  function syncBoardPicks() {
    if (!isServer) return;
    if (state.section !== 'today' && state.briefHold) state.briefHold = null;
    const done = ['done', 'off'].includes(stageOf(sortingJobsOf(state.server).feed));
    const held = state.briefPicks;
    if (picksFrom === state.items && held && held.done === done) return;
    picksFrom = state.items;
    const at = Date.now();
    const live = feedTopIds(state.briefFelt ? core.ruledItems() : state.items, at);
    holdSeen(sortedBefore);
    sortedBefore = sortedIds();
    // Without the server's decision, or before anything is in its top, the board keeps the page as it was.
    if (!live.length && !held?.ids.length) { state.briefPicks = null; return; }
    let ids = live;
    // One the person kept scrolling past in the Feed gives way there and here. What is on the screen now waits for the
    // next edition, for Refresh or until they come back to the Brief.
    const edition = editionKey(state.server.brief?.edition || {}) ?? null;
    if (state.briefHold && held?.edition === edition) {
      const inTop = new Set(live);
      const onScreen = new Set([...state.briefHold.rows, ...state.briefHold.tiles]);
      ids = [...live, ...state.items.filter((item) => onScreen.has(item.id) && !inTop.has(item.id) && item.feedPlace?.rested
        && (item.pageView?.status ?? item.status) === 'active' && !item.lowered && !item.hiddenBy).map(({ id }) => id)];
    }
    if (held && !held.done && done) {
      state.briefHold = null;
      if (state.briefOpenId && held.ids.includes(state.briefOpenId) && !live.includes(state.briefOpenId)) ids = [state.briefOpenId, ...live];
    }
    state.briefPicks = { ids, at, edition, done: done || Boolean(held?.done) };
  }

  const keepTopics = (memory) => {
    if (memory === state.briefTopics) return;
    state.briefTopics = memory;
    prefs.set('brief.topics', memory);
  };
  core.noteTopicOpened = (topic) => keepTopics(noteOpened(state.briefTopics, topic));

  function syncBriefActivity() {
    if (state.briefFelt && state.section !== 'today') {
      state.briefFelt = null;
      picksFrom = null;
    }
    syncBoardPicks();
    syncEditionOrder();
    const { server, frontPage } = state;
    const fetchingFirstEdition = !frontPage && server.brief?.isFirstBrief && server.refreshing;
    const busy = isServer && state.section === 'today' && !server.problem && !isOfflineState(state)
      && (fetchingFirstEdition || frontPage?.preparing || server.ai?.frontPage?.renewing || server.brief?.preparing || state.manualBriefRefresh);
    if (!busy) {
      clearTimeout(activityTimer);
      activityTimer = null;
      state.briefActivity = false;
    } else if (!activityTimer && !state.briefActivity) {
      activityTimer = setTimeout(() => {
        activityTimer = null;
        state.briefActivity = true;
        core.notify();
      }, 350);
      activityTimer.unref?.();
    }
  }

  function applyFrontPage(incoming) {
    const held = state.frontPage;
    // Ask changed it, at the request of the person.
    const isReplaced = held && incoming?.replaces?.includes(held.id);
    if (!incoming || !held || held.preparing || incoming.id === held.id || incoming.id === own.expectedPageId || isReplaced) {
      if (held?.id !== incoming?.id) state.briefEditionOrder = null;
      state.frontPage = incoming && { id: incoming.id, preparing: incoming.preparing, top: incoming.top, more: incoming.more };
      state.nextPage = { newCount: incoming?.newCount || 0, hasSorted: Boolean(incoming?.hasSorted), hasTopics: Boolean(incoming?.hasTopics) };
      return;
    }
    // Another browser asked for the next page. This one waits for its own reader.
    const known = new Set([...held.top, ...held.more]);
    const unseen = [...incoming.top, ...incoming.more].filter((id) => !known.has(id)).length;
    state.nextPage = { newCount: unseen + incoming.newCount, hasSorted: true, hasTopics: false };
  }

  let choicesChain = Promise.resolve();
  let choicesSeq = 0;

  /** Work for the Brief on the server, and what the page shows after it. */
  async function callBrief(path, body = {}) {
    try {
      const answer = await own.activeAdapter.callFeature(`/api/brief/${path}`, body);
      const snapshot = await own.activeAdapter.sync({ force: true });
      if (snapshot) core.applyServerSnapshot(snapshot);
      core.notify();
      return answer;
    } catch (err) {
      core.showServerProblem(err);
      return null;
    }
  }

  function syncGettingStarted() {
    const viewState = { ...state, felt: core.feltNow?.() || {} };
    const hidden = isGettingStartedHidden(viewState);
    if (hidden) {
      if (state.gettingStarted.stayThisVisit) state.gettingStarted = { ...state.gettingStarted, stayThisVisit: false };
      return;
    }
    const required = gettingStartedSteps(viewState).filter((step) => !step.optional);
    if (required.length > 0 && countGettingStartedDone(viewState) < required.length && !state.gettingStarted.stayThisVisit) {
      state.gettingStarted = { ...state.gettingStarted, stayThisVisit: true };
    }
  }

  // A fresh written edition when the person comes back to a Brief that no longer agrees with Waiting (freshEdition.js).
  const lookAtBrief = watchBriefReturn({ ask: (reason) => void callBrief('edition/fresh', { reason }) });
  /** @param {any} view The view just published. */
  function followBriefReturn(view) {
    if (isServer) lookAtBrief(view, { isVisible: own.pageVisible !== false });
  }

  let noteTimer;
  function sayOfRefresh(note) {
    clearTimeout(noteTimer);
    state.briefRefresh = { busy: false, note };
    core.notify();
    if (!note) return;
    noteTimer = setTimeout(() => sayOfRefresh(null), REFRESH_NOTE_MS);
    noteTimer.unref?.();
  }

  Object.assign(core, { renewFrontPage, applyFrontPage, callBrief, syncBriefActivity, syncGettingStarted, followBriefReturn });

  return {
    hideWithoutAi() {
      prefs.set('brief.withoutAiHidden', true);
      state.briefWithoutAiHidden = true;
      core.notify();
    },
    chooseWrittenEdition(slot) {
      state.writtenEditionSlot = slot === editionKey(state.server.brief?.edition) ? null : slot;
      core.notify();
    },
    toggleBriefShortRead() {
      state.briefShortRead = !state.briefShortRead;
      core.notify();
    },
    toggleBriefPriorities() {
      state.briefPrioritiesOpen = !state.briefPrioritiesOpen;
      core.notify();
    },
    retryWrittenEdition: () => callBrief('edition/retry'),
    /** Refresh in the Brief: a new edition now. The one there stays until it is written. */
    async refreshBriefEdition() {
      if (!canRefreshBrief({ server: state.server, isServerMode: isServer, isReadOnly: core.isReadOnly() }) || state.briefRefresh.busy) return;
      const held = refreshHeld(state.server.brief.edition);
      if (held) return sayOfRefresh({ why: held.why, availableAt: held.availableAt });
      clearTimeout(noteTimer);
      state.briefRefresh = { busy: true, note: null };
      core.notify();
      const answer = await callBrief('edition/refresh');
      // The new edition is the one to read next.
      if (answer?.started) state.writtenEditionSlot = null;
      sayOfRefresh(answer && !answer.started ? refreshNote(answer) : null);
    },
    /** The page says what of the Brief is on the screen (clock.js). */
    setBriefSight(look) { own.briefSight = look; },
    /** The person does something on the Brief: what they look at stays where it is. */
    holdBrief: () => holdSeen(sortedBefore),
    /** "1 new", or a return after a while: the picks as they are now. `part` is `rows` or `tiles`; without it, both. */
    showNewInBrief(part) {
      if (!state.briefHold) return;
      const next = part ? { ...state.briefHold, [part]: [] } : null;
      state.briefHold = next && (next.rows.length || next.tiles.length) ? next : null;
      core.notify();
    },
    /**
     * Rows that were on the screen for a few seconds, or that the person acted on: no longer New, also after a reload.
     * After such a look the other picks that were already waiting under the last row are not new either: one that takes
     * a free place later did not just arrive. What came since the hold began still is (`briefHold.known`).
     * @param {string[]} ids @param {{ drawn?: string[] | null }} [look]   Every row that is drawn, when this was a look
     */
    seeBriefRows(ids, { drawn = null } = {}) {
      if (!isServer) return;
      const before = state.briefSeen;
      const isSorted = [null, 'done', 'off'].includes(stageOf(sortingJobsOf(state.server).feed)) || Boolean(state.briefPicks?.done);
      if (!before && (!drawn || !isSorted || !ids.length)) return;
      let passed = [];
      if (drawn) {
        const now = this.getState();
        const known = before && state.briefHold?.known;
        const shown = new Set(drawn);
        passed = [...(state.briefPicks?.ids || [...(state.frontPage?.top || []), ...(state.frontPage?.more || [])]).filter((id) => !known || known.has(id)), ...(now.waitingMail || importantMail(now, Date.now())).map(({ id }) => id)].filter((id) => !shown.has(id));
      }
      const seen = [...passed, ...ids];
      const isChanged = !before || seen.some((id) => !before.has(id));
      if (!isChanged) return;
      const fresh = new Set(seen);
      state.briefSeen = new Set([...[...(before || [])].filter((id) => !fresh.has(id)), ...fresh].slice(-SEEN_ROWS));
      prefs.set('brief.seenRows', [...state.briefSeen]);
      core.notify();
    },
    /** Whether the page can be seen: a Brief in a hidden tab is not being looked at. */
    notePageVisible(isVisible) {
      if ((own.pageVisible !== false) === Boolean(isVisible)) return;
      own.pageVisible = Boolean(isVisible);
      core.notify();
    },
    /** Someone comes back to this tab after a while. The server decides whether it is time for another page. */
    openFrontPage: () => renewFrontPage('open'),
    returnToPage: () => renewFrontPage('return'),

    /**
     * Show what arrived, or the page as an AI sorted it.
     * @param {string[]} [seen]   Items that the person saw on this page
     */
    /** Takes the next page, and remembers what it brought that the last page did not have. */
    async showNextPage(seen) {
      const before = state.frontPage;
      const known = new Set(before ? [...before.top, ...before.more] : []);
      const isShown = await renewFrontPage('new', seen?.length ? { seen } : {});
      const page = state.frontPage;
      if (isShown && page && page.id !== before?.id) {
        state.briefFresh = { pageId: page.id, ids: [...page.top, ...page.more].filter((id) => !known.has(id)) };
        core.notify();
      }
      return isShown;
    },

    /** What depends on the time of day, such as the clock and what starts soon. */
    passTime: () => core.notify(),

    /** One of the buttons of a line under "Needs you". The feature that sent the line does the work. */
    async doNeed(id, at) {
      const line = state.server.needs?.find((one) => one.id === id);
      const { actions } = line || {};
      if (!actions?.[at] || core.doNeedOfMail?.(line, actions[at])) return;
      try {
        await own.activeAdapter.callFeature(actions[at].path, actions[at].body ?? {});
        const snapshot = await own.activeAdapter.sync({ force: true });
        if (snapshot) core.applyServerSnapshot(snapshot);
        core.notify();
      } catch (err) {
        core.showServerProblem(err);
      }
    },

    /** The row that the next key is about. Nothing on the page changes, and nothing counts as read. */
    pointAt(id) {
      if (state.section === 'today') state.selectedId = id;
    },

    nextGreeting: () => callBrief('greeting'),

    /** It shows at once, and goes back when the server cannot keep it. */
    async chooseForBrief(patch) {
      const before = state.server.brief;
      if (!before) return;
      const seq = ++choicesSeq;
      state.server = { ...state.server, brief: { ...before, choices: { ...before.choices, ...patch } } };
      core.notify();
      const task = choicesChain.then(async () => {
        try {
          const answer = await own.activeAdapter.callFeature('/api/brief/choices', patch);
          if (seq !== choicesSeq) return answer;
          const snapshot = await own.activeAdapter.sync({ force: true });
          if (snapshot && seq === choicesSeq) core.applyServerSnapshot(snapshot);
          core.notify();
          return answer;
        } catch (err) {
          if (seq === choicesSeq) {
            state.server = { ...state.server, brief: before };
            core.showServerProblem(err);
          }
          return null;
        }
      });
      choicesChain = task.then(() => {}, () => {});
      return task;
    },

    setBriefSummary(id, value) {
      if (JSON.stringify(state.briefSummaries[id]) === JSON.stringify(value)) return;
      state.briefSummaries = { ...state.briefSummaries, [id]: value };
      core.notify();
    },
    /** The reader's own route. With no id, this card's viewer no longer wants anything. */
    askBriefSummary(id, viewer, retry, detail = true) {
      return core.own.activeAdapter.callFeature('/api/ai/summary', { id, viewer, itemSummary: true, detail, retry }).catch(() => ({ state: 'failed' }));
    },

    togglePins() {
      state.pinsOpen = !state.pinsOpen;
      state.selectedId = null;
      core.notify();
    },

    /** Opens one row in place, or none. One at a time. */
    openBriefRow(id = null, { quiet = false } = {}) {
      if (state.briefOpenId === id) return;
      state.briefOpenId = id;
      core.endAssists?.();
      if (!quiet) core.notify();
    },
    /** What the open row really adds to a row's height, measured once it is drawn, so the rows under it keep the rest. */
    noteBriefOpenSize(id, px) {
      if (state.briefOpenId !== id || (state.briefOpenSize?.id === id && Math.abs(state.briefOpenSize.px - px) < 4)) return;
      state.briefOpenSize = { id, px };
      core.notify();
    },
    /** The whole edition, or its first lines. The first time for an edition the server writes its fuller text. */
    async toggleBriefLonger({ mayWrite = false } = {}) {
      state.briefLonger = !state.briefLonger;
      const edition = state.server.brief?.edition;
      const shown = [edition, ...(edition?.history || [])].find((one) => one && editionKey(one) === state.writtenEditionSlot) || edition;
      const asks = mayWrite && state.briefLonger && !state.briefLongerAsked && !shown?.isLongerWritten && !edition?.longer?.writing
        && canRefreshBrief({ server: state.server, isServerMode: isServer, isReadOnly: core.isReadOnly() });
      if (asks) state.briefLongerAsked = editionKey(shown);
      core.notify();
      if (!asks) return;
      await callBrief('edition/longer', { edition: editionKey(shown) });
      state.briefLongerAsked = null;
      core.notify();
    },

    /**
     * "Useful", "Too long" or "Wrong" about a paragraph, or the same again to take it back. The server adds to a count and
     * keeps no words, no items and no edition. The edition stays as it is written.
     * @param {string} part @param {'useful' | 'tooLong' | 'wrong'} reason
     */
    async noteEdition(part, reason) {
      if (!isServer || core.guardReadOnly()) return;
      const swap = async (from, to) => {
        const answer = await callBrief('edition/feedback', { ...(to ? { add: to } : {}), ...(from ? { remove: from } : {}) });
        if (!answer) return false;
        const { [part]: _before, ...rest } = state.briefEditionNoted;
        state.briefEditionNoted = to ? { ...rest, [part]: to } : rest;
        return true;
      };
      const before = state.briefEditionNoted[part];
      const next = before === reason ? undefined : reason;
      if (!await swap(before, next)) return;
      const label = next ? `Noted: ${{ useful: 'useful', tooLong: 'too long', wrong: 'wrong' }[next]}` : 'Choice removed';
      core.pushUndo(label);
      Object.assign(state.undoStack.at(-1), { step: { undo: async () => {
        if (!await swap(next, before)) return;
        core.setToast(`Undid: ${label}`, state.undoStack.length > 0);
        core.notify();
      } } });
      core.setToast(label, true);
      core.notify();
    },

    /** Opens or closes the reply on a "Waiting for you" card. */
    showBriefReply(id = null) {
      state.briefReplyId = id;
      core.notify();
    },

    /** Everything that is not on the short page of Today. */
    toggleRest(force) {
      if (!state.frontPage) return;
      state.restOpen = typeof force === 'boolean' ? force : !state.restOpen;
      core.notify();
    },

    /** Hide Getting started at once and persist that choice, with Undo. */
    async hideGettingStarted() {
      if (core.isReadOnly?.()) return;
      state.gettingStarted = { ...state.gettingStarted, hidden: true, stayThisVisit: false };
      prefs.set('brief.gettingStartedHidden', true);
      core.pushUndo('Hide Getting started');
      Object.assign(state.undoStack.at(-1), {
        step: {
          undo: async () => {
            state.gettingStarted = { ...state.gettingStarted, hidden: false, stayThisVisit: true };
            prefs.set('brief.gettingStartedHidden', false);
            if (isServer && state.server?.brief) {
              await this.chooseForBrief({ gettingStartedHidden: false });
            } else {
              core.notify();
            }
          },
        },
      });
      core.setToast(GETTING_STARTED_WORDS.hideToast, true);
      if (isServer && state.server?.brief) {
        await this.chooseForBrief({ gettingStartedHidden: true });
        return;
      }
      core.notify();
    },

    /** Dismiss one Getting started step and persist that choice, with Undo. */
    async dismissGettingStartedStep(stepId) {
      if (!stepId || core.isReadOnly?.()) return;
      const before = dismissedGettingStartedSteps(state);
      if (before.includes(stepId)) return;
      const next = [...before, stepId];
      state.gettingStarted = { ...state.gettingStarted, dismissed: next, stayThisVisit: true };
      prefs.set('brief.gettingStartedDismissed', next);
      core.pushUndo('Hide step');
      Object.assign(state.undoStack.at(-1), {
        step: {
          undo: async () => {
            const restored = dismissedGettingStartedSteps(state).filter((id) => id !== stepId);
            state.gettingStarted = { ...state.gettingStarted, dismissed: restored, stayThisVisit: true };
            prefs.set('brief.gettingStartedDismissed', restored);
            if (stepId === 'journal' && isServer && state.server?.journal) {
              await core.actions.setJournalSettings?.({ inviteDeclined: false });
            }
            if (isServer && state.server?.brief) {
              await this.chooseForBrief({ gettingStartedDismissed: restored });
            } else {
              core.notify();
            }
          },
        },
      });
      core.setToast(GETTING_STARTED_WORDS.stepDismissToast, true);
      if (stepId === 'journal' && isServer && state.server?.journal) {
        await core.actions.setJournalSettings?.({ inviteDeclined: true });
      }
      if (isServer && state.server?.brief) {
        await this.chooseForBrief({ gettingStartedDismissed: next });
        return;
      }
      core.notify();
    },

    /** Toggle the in-place Shape your Brief picture (local UI state only, not saved). */
    toggleGettingStartedShape(next) {
      const shapeOpen = typeof next === 'boolean' ? next : !state.gettingStarted?.shapeOpen;
      state.gettingStarted = { ...state.gettingStarted, shapeOpen };
      core.notify();
    },

    /** Toggle the in-place Journal setup panel inside Getting started (local UI state only). */
    toggleGettingStartedJournal(next) {
      const journalOpen = typeof next === 'boolean' ? next : !state.gettingStarted?.journalOpen;
      state.gettingStarted = { ...state.gettingStarted, journalOpen };
      core.notify();
    },

    /** Toggle whether the agent may read the journal before enabling it from Getting started. */
    toggleGettingStartedJournalShare(next) {
      const journalShare = typeof next === 'boolean' ? next : !state.gettingStarted?.journalShare;
      state.gettingStarted = { ...state.gettingStarted, journalShare };
      core.notify();
    },

    /** Bring Getting started back on the Brief from What Counterphase can do. */
    async showGettingStarted() {
      if (core.isReadOnly?.()) return;
      state.gettingStarted = { ...state.gettingStarted, hidden: false, stayThisVisit: true };
      prefs.set('brief.gettingStartedHidden', false);
      // With every step done the Brief has no checklist to show, so don't say it is back.
      const viewState = { ...state, felt: core.feltNow?.() || {} };
      const required = gettingStartedSteps(viewState).filter((step) => !step.optional);
      const isDone = required.length > 0 && countGettingStartedDone(viewState) === required.length;
      core.setToast(isDone ? GETTING_STARTED_WORDS.restoreDoneToast : GETTING_STARTED_WORDS.restoreToast, false);
      core.actions.setSection?.('today');
      if (isServer && state.server?.brief) {
        await this.chooseForBrief({ gettingStartedHidden: false });
        return;
      }
      core.notify();
    },

    /** Dismiss a "You might have missed" item as not important (teaches on server when learning is on) with Undo. */
    async dismissMissed(id) {
      if (!id || core.isReadOnly?.()) return false;
      state.missedDismissed = { ...state.missedDismissed, [id]: true };
      const label = 'Marked not important';
      if (!isServer || typeof own.activeAdapter?.callFeature !== 'function') {
        core.pushUndo(label);
        Object.assign(state.undoStack.at(-1), {
          step: {
            undo: async () => {
              const next = { ...state.missedDismissed };
              delete next[id];
              state.missedDismissed = next;
              core.setToast('Put back in You might have missed.', state.undoStack.length > 0);
              core.notify();
            },
          },
        });
        core.setToast('Dismissed as not important.', true);
        core.notify();
        return true;
      }
      core.notify();
      try {
        const answer = await own.activeAdapter.callFeature('/api/brief/missed/dismiss', { id });
        const undoId = answer?.undoId || '';
        const toastMsg = answer?.learnt
          ? 'Not important. Similar items will rank lower.'
          : 'Dismissed as not important.';
        const snapshot = await own.activeAdapter.sync({ force: true });
        if (snapshot) core.applyServerSnapshot(snapshot);
        if (undoId) {
          core.pushUndo(label);
          Object.assign(state.undoStack.at(-1), {
            step: {
              undo: async () => {
                try {
                  await own.activeAdapter.callFeature('/api/brief/missed/undo', { undoId });
                  const next = { ...state.missedDismissed };
                  delete next[id];
                  state.missedDismissed = next;
                  const snap = await own.activeAdapter.sync({ force: true });
                  if (snap) core.applyServerSnapshot(snap);
                  core.setToast('Put back in You might have missed.', state.undoStack.length > 0);
                  core.notify();
                } catch (err) {
                  core.showServerProblem(err);
                }
              },
            },
          });
        }
        const next = { ...state.missedDismissed };
        delete next[id];
        state.missedDismissed = next;
        core.setToast(toastMsg, Boolean(undoId));
        core.notify();
        return true;
      } catch (err) {
        const next = { ...state.missedDismissed };
        delete next[id];
        state.missedDismissed = next;
        core.showServerProblem(err);
        core.notify();
        return false;
      }
    },
  };
}
