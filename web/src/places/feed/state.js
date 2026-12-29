import { computeVisibleItems } from '../../shared/lists.js';
import { captureEditionItems, countNew, importantArrivals, isChosenForYou, isChosenIn, isEdition, isFeedItem, isFeedSection, makeEdition, promoteInEdition, wantedFirst } from './edition.js';
import { connectedSocialNetworks, effectiveSocialNetwork, normalizeSocialNetwork, socialNetworkOf } from './socialNetworks.js';
import { isFavouritesOnly, isFeedSourceFilterList, isFromFavourite, matchesSourceFilter } from './sourceFilter.js';
import { favouriteSet, foldName, isFavouriteItem, normalizeFavourites, sourceNameOf, validGrouping } from './tiers.js';
import { effectiveMediaKind, matchesMediaKind, normalizeMediaKind } from './mediaKinds.js';
import { isSameTopic } from '../brief/trendingPart.js';
import { pickTopics } from './trending.js';
import { isViewValue } from '../../state/viewSettings.js';
import { newHold } from '../../shared/listHold.js';
import { sortingJobsOf, stageOf } from '../../shared/sortingStatus.js';
import { feedListOf } from './flow/state.js';

export const HIDE_TOPIC_MS = 3 * 86_400_000;
/** Held arrivals must never leave a Feed view empty or nearly empty while items wait for it. */
const MIN_HELD_ROWS = 3;
const FIRST_SCREEN_ROWS = 6;

export function feedSlice(core) {
  const { state, prefs, own, isServer } = core;
  const savedEdition = isServer ? prefs.get('feedEdition', null) : null;
  Object.assign(state, {
    feed: {
      /** @type {import('./edition.js').Edition | null} */
      edition: isEdition(savedEdition) ? savedEdition : null,
      /** Arrived after this edition was made. */
      newCount: 0,
      importantIds: [],
      arrivalReader: null,
      /** The Priority order kept while the person reads, see shared/listHold.js. */
      sortHold: newHold(),
      presentation: prefs.get('feedPresentation', ''),
      /** Cards or List for Read, Listen & watch and Social, each its own (All keeps the shared choice above). */
      presentations: prefs.get('feedPresentationLists', {}) || {},
      showsTrending: prefs.get('showsTrending', true),
      /** Video, podcast and social cards on a light tint of their kind. Kept in this browser. */
      tintsCards: prefs.get('feedTintsCards', true),
      /** Trending at the top of the Feed as one quiet line. Kept in this browser. */
      foldsTrending: prefs.get('feedFoldsTrending', false),
      /** @type {import('./trending.js').Topic[]} */
      trending: [],
      /** Whether "+N" was clicked to show up to 8 topics. */
      trendingExpanded: false,
      /** 'refresh' | 'find-new' | null */
      trendingBusy: null,
      /** Quiet note under the Trending title. */
      trendingNotice: '',
      /** How many server topics are currently hidden for 3 days. */
      hiddenTopicCount: 0,
      /** Only the stories of this topic. @type {import('./trending.js').Topic | null} */
      topic: null,
      /** The topic whose row in the Brief or card in the strip is open in place (brief/topicMore.js). */
      openTopic: null,
      /** What the person just asked more or less of, while it is still selected. @type {string | null} */
      inHand: null,
      /** Starred source and author names (person-level, synced to server in server mode). @type {string[]} */
      favourites: normalizeFavourites(prefs.get('feedFavourites', [])),
      /** Whether favourites receive a bounded within-group ranking lift (on by default). */
      favouritesRankHigher: prefs.get('feedFavouritesRankHigher', true) !== false,
      /** Inline edit mode for "Your favourites" in Settings › Feed. */
      editingFavourites: false,
      /** How the "More" section groups items: 'source' | 'topic' | 'type'. */
      moreGrouping: validGrouping(prefs.get('feedMoreGrouping', 'latest')),
      /** Folded source runs currently expanded in place (e.g. 'run:forYou:the verge'). @type {string[]} */
      expandedRuns: [],
      /** Collapsed "More" group rows currently opened in place (e.g. 'source:the verge'). @type {string[]} */
      openMoreGroups: [],
      /** Whether the Manage Favourites sheet is open. */
      manageFavouritesOpen: false,
      /** Remembered social network filter per device: 'all' | 'x' | 'bluesky' | 'mastodon'. */
      socialNetwork: normalizeSocialNetwork(prefs.get('socialNetwork', 'all')),
      /** Listen & watch: 'all' | 'podcast' | 'video'. Only in this browser. */
      mediaKind: normalizeMediaKind(prefs.get('mediaKind', 'all')),
      /** Active source filter within Feed (not persisted across places or reloads). */
      sourceFilter: null,
      /** The star beside the sources: only favourite sources and authors. Kept in this browser. */
      favouritesOnly: prefs.get('feedFavouritesOnly', false) === true,
      /** Whether a server-side "For you" refill is in flight. */
      refillBusy: false,
      /** True when a refill ran and found nothing to pick (or no unread feed items remain). */
      forYouEmpty: false,
    },
  });
  let isFirstLook = true;
  let lastRefillAttemptKey = '';
  const viewedArrivals = new Set();

  const set = (patch) => {
    state.feed = { ...state.feed, ...patch };
  };

  /** The Brief and the Feed are one morning: another page of the Brief is another edition. */
  const keyNow = () => (state.frontPage ? `page:${state.frontPage.id}` : `day:${new Date().toDateString()}`);

  function keepEdition(edition) {
    const felt = core.feltNow();
    set({ edition, felt, editionMatches: core.currentMatches(), editionItems: captureEditionItems(state.items, edition, felt) });
  }

  function showingEdition() {
    return isFeedSection(state.section) && state.statusFilter === 'active' && !state.query.trim();
  }

  const feedSortStage = () => stageOf(sortingJobsOf(state.server).feed);
  const isFeedSorting = () => {
    const stage = feedSortStage();
    return Boolean(stage && !['done', 'off'].includes(stage));
  };

  function renew(isFilling) {
    const matches = core.currentMatches();
    const everything = { ...state, section: 'feed', statusFilter: 'all', query: '', feed: null, feedParts: [...new Set(state.items.filter(isFeedItem).map(({ kind }) => kind))] };
    const isFirst = (item) => item.pagePlace !== undefined || item.priority === 'lifted' || Boolean(item.forYouPick) || (!item.private && !item.lowered && Boolean(item.why || matches.has(item.id)));
    const isWanted = (item) => !item.private && !item.lowered && !item.read && item.status === 'active' && matches.has(item.id);
    const isSorting = isFeedSorting();
    const edition = makeEdition(wantedFirst(computeVisibleItems(everything, matches), isWanted), isFirst, {
      key: keyNow(),
      at: Date.now(),
      ...(isFilling ? { isFilling } : {}),
      ...(isSorting ? { isSorting } : {}),
    });
    prefs.set('feedEdition', edition);
    keepEdition(edition);
    viewedArrivals.clear();
  }

  /**
   * When unread "For you" picks run out in server mode, ask the server to refill from unread
   * feed items (within the daily agent budget, or rule-based fallback when budget is spent / AI is off).
   */
  async function refillForYou({ force = false } = {}) {
    if (!isServer || state.feed.refillBusy || core.isReadOnly()) return null;
    const edition = state.feed.edition;
    const known = edition ? new Set([...edition.first, ...edition.rest]) : null;
    const favs = favouriteSet(state.feed.favourites);
    const excludeIds = [
      ...(edition?.first || []),
      ...state.items.filter((item) => isFeedItem(item) && (isFavouriteItem(item, favs) || (known && !known.has(item.id)))).map(({ id }) => id),
    ];
    const applyPicks = (picks) => {
      if (!picks.length || state.feed.edition !== edition || showingEdition()) return;
      const pickMap = new Map(picks.map((pick) => [pick.id, pick]));
      state.items = state.items.map((item) => {
        const pick = pickMap.get(item.id);
        if (!pick) return item;
        return {
          ...item,
          forYouPick: true,
          ...(!item.why && pick.why ? { why: pick.why } : {}),
        };
      });
      const nextEdition = promoteInEdition(state.feed.edition, picks.map(({ id }) => id));
      if (nextEdition && nextEdition !== state.feed.edition) {
        prefs.set('feedEdition', nextEdition);
        keepEdition(nextEdition);
      }
      lastRefillAttemptKey = '';
    };

    const runLocalFallback = () => {
      // Server refill unavailable (e.g. AI module not mounted or transient error): fall back locally
      // to diverse unread feed items in edition order so "For you" does not run dry while unread items exist.
      const excludeSet = new Set(excludeIds);
      const byId = new Map(state.items.map((item) => [item.id, item]));
      // Stay inside the frozen edition: new arrivals wait for the person.
      const ordered = state.feed.edition
        ? state.feed.edition.rest.map((id) => byId.get(id)).filter(Boolean)
        : state.items;
      const candidates = ordered.filter((item) => isFeedItem(item) && item.status === 'active' && !item.read && !item.hiddenBy && !item.lowered && !excludeSet.has(item.id));
      const localPicks = pickDiverseFallback(candidates, 6);
      applyPicks(localPicks);
      set({ refillBusy: false, forYouEmpty: localPicks.length === 0 });
      core.ensureSelection();
      core.notify();
      return null;
    };

    if (!state.server?.ai) return runLocalFallback();

    set({ refillBusy: true });
    core.notify();

    try {
      const answer = await own.activeAdapter.callFeature('/api/ai/for-you/refill', {
        excludeIds: [...new Set(excludeIds)],
      });
      const picks = Array.isArray(answer?.picks) ? answer.picks : [];
      applyPicks(picks);
      if (answer?.fallback && state.server?.ai) {
        const prevAreas = state.server.ai.fallback?.areas || {};
        state.server = {
          ...state.server,
          ai: {
            ...state.server.ai,
            fallback: {
              ...(state.server.ai.fallback || {}),
              active: true,
              note: answer.fallback.note,
              tooltip: answer.fallback.tooltip,
              budgetUsedUp: Boolean(answer.fallback.budgetUsedUp),
              budgetLine: answer.fallback.budgetLine,
              budgetCompact: answer.fallback.compact,
              areas: { ...prevAreas, feed: answer.fallback },
            },
          },
        };
      }
      set({ refillBusy: false, forYouEmpty: picks.length === 0 });
      core.ensureSelection();
      core.notify();
      return answer;
    } catch {
      return runLocalFallback();
    }
  }

  /** Deterministic client fallback when the server refill route is unavailable: up to `count` items, max 2 per source first. */
  function pickDiverseFallback(candidates, count = 6) {
    const chosen = [];
    const chosenIds = new Set();
    const bySource = new Map();
    for (const item of candidates) {
      if (chosen.length >= count) break;
      const src = foldName(sourceNameOf(item));
      const used = src ? (bySource.get(src) || 0) : 0;
      if (src && used >= 2) continue;
      chosen.push({ id: item.id, why: '' });
      chosenIds.add(item.id);
      if (src) bySource.set(src, used + 1);
    }
    if (chosen.length < count) {
      for (const item of candidates) {
        if (chosen.length >= count) break;
        if (chosenIds.has(item.id)) continue;
        chosen.push({ id: item.id, why: '' });
        chosenIds.add(item.id);
      }
    }
    return chosen;
  }

  function maybeRefillForYou() {
    if (!isServer || state.feed.refillBusy || core.isReadOnly()) return;
    const edition = state.feed.edition;
    const known = edition ? new Set([...edition.first, ...edition.rest]) : null;
    const activeFeed = state.items.filter((item) => !item.storyLead && isFeedItem(item) && item.status === 'active' && !item.hiddenBy && (!known || known.has(item.id)));
    if (!activeFeed.length) {
      if (!state.feed.forYouEmpty) set({ forYouEmpty: true });
      return;
    }
    const favs = favouriteSet(state.feed.favourites);
    const nonFavs = activeFeed.filter((item) => !isFavouriteItem(item, favs));
    const matches = core.currentMatches();
    const isFirst = state.feed.edition
      ? isChosenIn(state.feed.edition, state.feed.inHand)
      : (item) => isChosenForYou(item, (one) => one.priority === 'lifted' || (!one.private && !one.lowered && Boolean(one.forYouPick || one.why || matches.has(one.id))));
    const unreadForYou = nonFavs.filter((item) => !item.read && isFirst(item));
    if (unreadForYou.length > 0) {
      if (state.feed.forYouEmpty) set({ forYouEmpty: false });
      lastRefillAttemptKey = '';
      return;
    }
    const remainingUnread = nonFavs.filter((item) => !item.read && !item.lowered && item.sectionChoice !== 'more' && !isFirst(item));
    if (!remainingUnread.length) {
      if (!state.feed.forYouEmpty) set({ forYouEmpty: true });
      return;
    }
    const attemptKey = remainingUnread.map(({ id }) => id).sort().join(',');
    if (attemptKey === lastRefillAttemptKey) return;
    lastRefillAttemptKey = attemptKey;
    void refillForYou();
  }

  function findTopics() {
    const now = Date.now();
    const hidden = Object.entries(prefs.get('hiddenTopics', {})).filter(([, until]) => until > now).map(([key]) => key);
    const { edition } = state.feed;
    const known = edition && new Set([...edition.first, ...edition.rest]);
    // What was archived does not count: a topic never opens on an empty list.
    const pool = state.items.filter(({ id, status }) => status !== 'done' && (!known || known.has(id)));
    const raw = state.server?.trending?.topics || [];
    const unfiltered = pickTopics(raw, pool, []);
    const trending = pickTopics(raw, pool, hidden);
    const active = state.feed.topic ? trending.find((one) => one.key === state.feed.topic.key) || null : null;
    const hiddenKeys = new Set(hidden);
    const hiddenTopicItemIds = [...new Set(raw.filter(({ key }) => hiddenKeys.has(key)).flatMap(({ ids }) => ids))];
    const openTopic = state.feed.openTopic && trending.find((one) => isSameTopic(one, state.feed.openTopic)) || null;
    set({ trending, topic: active, openTopic, hiddenTopicItemIds, hiddenTopicCount: Math.max(0, unfiltered.length - trending.length) });
  }

  function activeFeedItems() {
    const parts = core.withParts({ ...state, section: 'feed' }).feedParts;
    const disabled = new Set(state.chosen?.modules?.filter(({ on }) => on === false).map(({ id }) => id));
    return state.items.filter((item) => !item.storyLead && parts?.includes(item.kind) && item.status === 'active'
      && !item.hiddenBy && !disabled.has(item.module) && !state.feed.hiddenTopicItemIds?.includes(item.id)
      && !(state.server?.x?.enabled === false && socialNetworkOf(item) === 'x'));
  }

  /** Items that belong to the Feed tab and active filters currently on screen. */
  function itemsInCurrentView(available) {
    const socialNet = state.section === 'social' ? effectiveSocialNetwork(state) : 'all';
    const mediaKind = effectiveMediaKind(state);
    const sourceFilter = isFeedSourceFilterList(state) ? state.feed.sourceFilter || null : null;
    const favs = isFavouritesOnly({ ...state, isServerMode: isServer }) ? favouriteSet(state.feed.favourites) : null;
    const media = ['podcast', 'video'];
    return available.filter((item) => {
      // All shows every kind, saved items too.
      if (media.includes(state.section)) {
        if (!media.includes(item.kind)) return false;
      } else if (state.section !== 'feed' && item.kind !== state.section) {
        return false;
      }
      if (socialNet !== 'all' && socialNetworkOf(item) !== socialNet) return false;
      if (!matchesMediaKind(item, mediaKind)) return false;
      if (favs && !isFromFavourite(item, favs)) return false;
      if (sourceFilter && !matchesSourceFilter(item, sourceFilter)) return false;
      return true;
    });
  }

  function shouldAutoReleaseView(edition, shownCount, heldCount) {
    if (!edition || heldCount <= 0) return false;
    if (shownCount < MIN_HELD_ROWS) return true;
    // While the person is actively reading or archiving a non-empty list, never reshuffle under them.
    if (state.feed.sortHold?.reading) return false;
    if ((edition.isFilling || edition.isSorting) && shownCount < FIRST_SCREEN_ROWS) return true;
    return shownCount < FIRST_SCREEN_ROWS && heldCount >= FIRST_SCREEN_ROWS;
  }

  function updateArrivals({ allowRelease = true } = {}) {
    let edition = state.feed.edition;
    const available = activeFeedItems();
    if (showingEdition()) {
      const inView = itemsInCurrentView(available);
      if (edition) {
        const known = new Set([...edition.first, ...edition.rest]);
        let shownCount = 0;
        let heldCount = 0;
        for (const item of inView) {
          if (known.has(item.id)) shownCount += 1;
          else heldCount += 1;
        }
        if (allowRelease && shouldAutoReleaseView(edition, shownCount, heldCount)) {
          renew(Boolean(state.server?.refreshing));
          if (state.feed.sortHold) state.feed.sortHold.apply = true;
          edition = state.feed.edition;
          findTopics();
        }
      }
      const importantIds = importantArrivals(inView, edition, viewedArrivals).map(({ id }) => id);
      set({ importantIds, newCount: countNew(inView, edition) });
      return;
    }
    const importantIds = importantArrivals(available, edition, viewedArrivals).map(({ id }) => id);
    set({ importantIds, newCount: countNew(available, edition) });
  }

  /** Switching Feed tab, place or filter releases held arrivals so the new view opens current. */
  function releaseFeedHold() {
    if (state.feed.sortHold) {
      Object.assign(state.feed.sortHold, { visibleOrder: false, reading: false, apply: true });
    }
    const edition = state.feed.edition;
    if (edition && state.items.some(isFeedItem)) {
      const available = activeFeedItems();
      const sortFinished = Boolean(edition.isSorting) && feedSortStage() === 'done';
      if (countNew(available, edition) > 0 || edition.isFilling || sortFinished) {
        renew(Boolean(state.server?.refreshing));
        set({ arrivalReader: null });
        findTopics();
      }
    }
    updateArrivals({ allowRelease: true });
  }

  /** After every answer of the server. Keeps the edition unless there is a reason for another. */
  function followEdition({ refreshing }) {
    const { edition } = state.feed;
    const hasItems = state.items.some(isFeedItem);
    // On the same day the key without an AI stays. Someone who reads through midnight keeps their list.
    const isOther = edition && edition.key !== keyNow() && (isFirstLook || Boolean(state.frontPage));
    const sortFinished = Boolean(edition?.isSorting) && feedSortStage() === 'done';
    const wasCaptured = Boolean(state.feed.editionItems);
    const canRenew = !wasCaptured || (!showingEdition() && (edition?.key !== keyNow() || !refreshing || sortFinished));
    if (hasItems && (!edition || (canRenew && (isOther || edition.isFilling || sortFinished)))) {
      if (sortFinished && !showingEdition() && state.feed.sortHold) {
        Object.assign(state.feed.sortHold, { visibleOrder: false, reading: false, apply: true });
      }
      renew(Boolean(refreshing));
    } else if (edition && !wasCaptured) {
      keepEdition(edition);
    }
    set({ felt: core.feltNow() });
    if (hasItems) isFirstLook = false;
    const serverFavs = state.server?.sources?.favourites;
    if (Array.isArray(serverFavs)) {
      const normalized = normalizeFavourites(serverFavs);
      prefs.set('feedFavourites', normalized);
      set({ favourites: normalized });
    }
    if (state.server?.sources) {
      const rankHigher = state.server.sources.favouritesRankHigher !== false;
      prefs.set('feedFavouritesRankHigher', rankHigher);
      if (state.feed.favouritesRankHigher !== rankHigher) set({ favouritesRankHigher: rankHigher });
    }
    const hasServerNetworks = Array.isArray(state.server?.sources?.networks) || state.server?.x != null;
    if (hasServerNetworks && state.feed.socialNetwork !== 'all') {
      const connected = connectedSocialNetworks(state);
      if (connected.length < 2 || !connected.includes(state.feed.socialNetwork)) {
        prefs.set('socialNetwork', 'all');
        set({ socialNetwork: 'all' });
      }
    }
    if (!wasCaptured || !showingEdition()) findTopics();
    updateArrivals({ allowRelease: true });
    if (!showingEdition()) maybeRefillForYou();
  }

  Object.assign(core, {
    holdPlace: (id) => id === state.selectedId && set({ inHand: id }),
    followHand: () => state.feed.inHand && state.feed.inHand !== state.selectedId && set({ inHand: null }),
  });
  function showFeedView({ showsTrending, feedPresentation }) {
    if (showsTrending !== undefined) {
      prefs.set('showsTrending', showsTrending);
      set({ showsTrending, ...(showsTrending ? {} : { topic: null, trendingExpanded: false, trendingNotice: '' }) });
    }
    if (isViewValue('feedPresentation', feedPresentation)) {
      prefs.set('feedPresentation', feedPresentation);
      set({ presentation: feedPresentation });
    }
  }

  Object.assign(core, {
    followEdition, showFeedView,
    releaseFeedHold,
    refreshFeedArrivals: (opts) => updateArrivals({ allowRelease: opts?.allowRelease ?? true }),
    leaveTopic: () => set({ topic: null, openTopic: null }),
    clearFeedSourceLocal: () => { if (state.feed.sourceFilter) set({ sourceFilter: null }); },
    maybeRefillForYou,
  });

  let selectedBeforeTopic = null;

  async function runTrending(kind, path, { collapse = false } = {}) {
    if (!isServer || state.feed.trendingBusy) return;
    set({ trendingBusy: kind, trendingNotice: '' });
    core.notify();
    try {
      const answer = await own.activeAdapter.callFeature(path, {});
      if (state.server) {
        const prev = state.server.trending || {};
        state.server = {
          ...state.server,
          trending: {
            ...prev,
            ...(Array.isArray(answer.topics) ? { topics: answer.topics } : {}),
            ...(Number.isFinite(answer.updatedAt) ? { updatedAt: answer.updatedAt } : {}),
            ...(typeof answer.hasAi === 'boolean' ? { hasAi: answer.hasAi } : {}),
          },
        };
      }
      set({
        trendingBusy: null,
        trendingNotice: answer?.notice || '',
        ...(collapse ? { trendingExpanded: false } : {}),
      });
      findTopics();
    } catch {
      set({ trendingBusy: null, trendingNotice: 'The model could not be reached. Try again in a moment.' });
    }
    core.notify();
  }

  return {
    /**
     * A new visit, or Refresh: fetches, and then puts an open Feed in its present order. When the person has begun to
     * read the list by then it stays, and "Order updated · Show" offers the new one.
     */
    async renewFeedOrder(fetchLatest) {
      const hold = state.section === 'feed' ? state.feed.sortHold : null;
      if (hold) hold.reading = false;
      await fetchLatest();
      if (!hold || state.section !== 'feed' || hold !== state.feed.sortHold || hold.reading) return;
      Object.assign(hold, { visibleOrder: false, apply: true });
      core.notify();
    },

    /** "Update list": apply the newly sorted order of the Feed or of Mail. The selection stays. */
    updateSortedList(list) {
      if (list === 'mail') {
        if (!state.mail?.inboxReview) return;
        state.mail.inboxReview.reveal = 'sorted';
      } else {
        state.feed.sortHold.apply = true;
      }
      core.notify();
    },

    viewNextFeedArrival({ openMobile = false } = {}) {
      if (state.section !== 'feed' || !showingEdition() || state.feed.topic) return;
      updateArrivals();
      const [id] = state.feed.importantIds;
      if (!id) return;
      viewedArrivals.add(id);
      const prior = state.feed.arrivalReader;
      const returnTo = prior?.id === state.openedId ? prior.returnTo : state.selectedId;
      set({ arrivalReader: { id, returnTo } });
      updateArrivals();
      core.actions.selectItem(id, { openMobile });
    },

    /** What arrived since. */
    showNewInFeed() {
      renew(false);
      if (state.feed.sortHold) {
        Object.assign(state.feed.sortHold, { visibleOrder: false, reading: false, apply: true });
      }
      set({ newCount: 0, importantIds: [], arrivalReader: null, topic: null });
      state.openedId = null;
      state.mobileDetailOpen = false;
      findTopics();
      state.selectedId = null;
      core.ensureSelection();
      core.notify();
      lastRefillAttemptKey = '';
      if (!showingEdition()) maybeRefillForYou();
    },

    /** Opens a topic in place, one at a time; null closes it. Looking is not a visit: that is `noteTopicVisit` and `showTopic`. */
    openTopicMore(key) {
      set({ openTopic: state.feed.trending.find((one) => one.key === key) || null });
      core.notify();
    },
    noteTopicVisit: () => { if (state.feed.openTopic) core.noteTopicOpened?.(state.feed.openTopic); },

    showTopic(key) {
      const topic = state.feed.trending.find((one) => one.key === key);
      if (!topic) return;
      if (state.section !== 'feed') core.openSection('feed');
      const isOpening = state.feed.topic?.key !== key;
      if (isOpening && !state.feed.topic) selectedBeforeTopic = state.selectedId;
      // A topic open in the strip stays open for the way back, so that the list has the same place again.
      set({ topic: isOpening ? topic : null });
      if (isOpening) core.noteTopicOpened?.(topic);
      state.selectedId = null;
      core.ensureSelection();
      core.notify();
    },

    showAllOfFeed() {
      set({ topic: null });
      // Nothing was opened in the topic: the list is as it was, with its own selection and no other section unfolded.
      if (!state.openedId && selectedBeforeTopic) state.selectedId = selectedBeforeTopic;
      selectedBeforeTopic = null;
      core.ensureSelection();
      core.notify();
    },

    /** Not this topic, for three days. */
    hideTopic(key) {
      const now = Date.now();
      const kept = Object.fromEntries(Object.entries(prefs.get('hiddenTopics', {})).filter(([, until]) => until > now));
      prefs.set('hiddenTopics', { ...kept, [key]: now + HIDE_TOPIC_MS });
      if (state.feed.topic?.key === key) set({ topic: null });
      findTopics();
      core.ensureSelection();
      core.setToast('This topic is hidden for three days.', false);
      core.notify();
    },

    toggleTrendingMore() {
      set({ trendingExpanded: !state.feed.trendingExpanded });
      core.notify();
    },

    dismissTrendingNotice() {
      set({ trendingNotice: '' });
      core.notify();
    },

    refreshTrending: () => runTrending('refresh', '/api/trending/refresh'),

    findNewTrending: () => runTrending('find-new', '/api/trending/find-new', { collapse: true }),

    setFeedPresentation(feedPresentation) {
      const list = feedListOf(state.section);
      if (list !== 'all' && state.statusFilter !== 'saved') {
        if (!isViewValue('feedPresentation', feedPresentation)) return;
        const presentations = { ...state.feed.presentations, [list]: feedPresentation };
        prefs.set('feedPresentationLists', presentations);
        set({ presentations });
      } else showFeedView({ feedPresentation });
      core.notify();
    },

    foldTrending(foldsTrending) {
      if (foldsTrending === state.feed.foldsTrending) return;
      prefs.set('feedFoldsTrending', foldsTrending);
      set({ foldsTrending });
      core.notify();
    },

    setCardTints(tintsCards) {
      prefs.set('feedTintsCards', tintsCards);
      set({ tintsCards });
      core.notify();
    },

    setTrending(showsTrending, { isTold = false } = {}) {
      showFeedView({ showsTrending });
      if (isTold) core.setToast('Trending is hidden. Use “Show trending” in the Feed header to bring it back.', false);
      else if (showsTrending && state.toast?.message?.startsWith('Trending is hidden')) core.actions.dismissToast?.();
      core.notify();
    },

    /** Star or unstar a source or author (person-level). Syncs to server in server mode. */
    async toggleFavourite(rawName, forceOn, { recordUndo = true } = {}) {
      const name = typeof rawName === 'string' ? rawName.trim() : '';
      if (!name || core.isReadOnly()) return;
      const key = foldName(name);
      const current = state.feed.favourites || [];
      const has = current.some((entry) => foldName(entry) === key);
      const on = typeof forceOn === 'boolean' ? forceOn : !has;
      const without = current.filter((entry) => foldName(entry) !== key);
      const next = on ? [...without, name] : without;
      prefs.set('feedFavourites', next);
      set({ favourites: next });
      if (recordUndo) {
        state.undoStack = [
          ...state.undoStack.slice(-39),
          {
            label: on ? `${name} is a favourite.` : `Removed ${name} from favourites.`,
            step: { undo: () => void core.actions.toggleFavourite(name, has, { recordUndo: false }) },
          },
        ];
      }
      core.setToast(on ? `${name} is a favourite.` : `Removed ${name} from favourites.`, recordUndo);
      core.notify();
      if (isServer) {
        try {
          const answer = await own.activeAdapter.callFeature('/api/sources/favourites', { name, on });
          if (Array.isArray(answer?.favourites)) {
            const saved = normalizeFavourites(answer.favourites);
            prefs.set('feedFavourites', saved);
            set({ favourites: saved });
            if (state.server) {
              state.server = { ...state.server, sources: { ...(state.server.sources || {}), favourites: saved } };
            }
            core.notify();
          }
        } catch {
          // Keep optimistic local state if the server call fails transiently.
        }
      }
    },

    /** Turn the bounded favourite ranking lift on or off (stars and filter remain). */
    async setFavouritesRankHigher(on) {
      if (core.isReadOnly()) return;
      const value = Boolean(on);
      prefs.set('feedFavouritesRankHigher', value);
      set({ favouritesRankHigher: value });
      if (state.server?.sources) {
        state.server = { ...state.server, sources: { ...state.server.sources, favouritesRankHigher: value } };
      }
      core.notify();
      if (isServer) {
        try {
          const answer = await own.activeAdapter.callFeature('/api/sources/favourites', { rankHigher: value });
          const saved = answer?.favouritesRankHigher !== false;
          prefs.set('feedFavouritesRankHigher', saved);
          set({ favouritesRankHigher: saved });
          if (state.server?.sources) {
            state.server = { ...state.server, sources: { ...state.server.sources, favouritesRankHigher: saved } };
          }
          core.notify();
        } catch {
          // Keep optimistic local state if the server call fails transiently.
        }
      }
    },

    toggleEditFavourites(force) {
      const next = typeof force === 'boolean' ? force : !state.feed.editingFavourites;
      set({ editingFavourites: next });
      core.notify();
    },

    /** Change how the "More" section groups items: 'source' | 'topic' | 'type'. */
    setMoreGrouping(grouping) {
      const next = validGrouping(grouping);
      prefs.set('feedMoreGrouping', next);
      set({ moreGrouping: next, openMoreGroups: [] });
      core.notify();
    },

    /** Expand or collapse a folded source run ("N more from {source}"). */
    toggleFeedRun(key) {
      if (!key) return;
      const current = state.feed.expandedRuns || [];
      const expandedRuns = current.includes(key) ? current.filter((k) => k !== key) : [...current, key];
      set({ expandedRuns });
      core.notify();
    },

    /** Open or close a collapsed group row in "More" in place. */
    toggleMoreGroup(key) {
      if (!key) return;
      const current = state.feed.openMoreGroups || [];
      const openMoreGroups = current.includes(key) ? current.filter((k) => k !== key) : [...current, key];
      set({ openMoreGroups });
      core.notify();
    },

    /** Open or close the Manage Favourites sheet. */
    openManageFavourites(open) {
      const next = typeof open === 'boolean' ? open : !state.feed.manageFavouritesOpen;
      set({ manageFavouritesOpen: next });
      core.notify();
    },

    /** Filter Social by one connected network (remembered per device; falls back to 'all' if disconnected). */
    setSocialNetwork(network) {
      const next = normalizeSocialNetwork(network);
      const connected = connectedSocialNetworks(state);
      const chosen = next !== 'all' && connected.length >= 2 && connected.includes(next) ? next : 'all';
      prefs.set('socialNetwork', chosen);
      set({ socialNetwork: chosen });
      releaseFeedHold();
      core.ensureSelection();
      core.notify();
    },

    /** Filter Listen & watch by podcasts or videos (remembered per device). */
    setMediaKind(kind) {
      const mediaKind = normalizeMediaKind(kind);
      prefs.set('mediaKind', mediaKind);
      set({ mediaKind });
      releaseFeedHold();
      core.ensureSelection();
      core.notify();
    },

    /** Only favourite sources and authors, in every Feed list and together with any source, network or words. */
    setFeedFavouritesOnly(on) {
      if (state.feed.favouritesOnly === Boolean(on)) return;
      prefs.set('feedFavouritesOnly', Boolean(on));
      set({ favouritesOnly: Boolean(on) });
      releaseFeedHold();
      core.ensureSelection();
      core.notify();
    },

    /** "All sources": neither one source nor favourites only. */
    showWholeFeed() {
      core.actions.setFeedFavouritesOnly(false);
      core.actions.clearFeedSource();
    },

    /** Filter the active Feed lists by one source or a network. */
    setFeedSource(filter) {
      set({ sourceFilter: filter || null });
      releaseFeedHold();
      core.ensureSelection();
      core.notify();
    },

    clearFeedSource() {
      if (!state.feed.sourceFilter) return;
      set({ sourceFilter: null });
      releaseFeedHold();
      core.ensureSelection();
      core.notify();
    },
    /** Refill "For you" picks from unread feed items via the server. */
    refillForYou,
  };
}
