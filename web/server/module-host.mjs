/** Starts the server features. One that fails is left out and reported; the feed still works. */
import { createStoryEvidence } from './story-evidence.mjs';
import { storyEligible } from '../src/places/feed/stories.js';
import fs from 'node:fs/promises';
import path from 'node:path';

import { ACCOUNTS_FILE, openAccountBook } from './account-book.mjs';
import { createCredentialStore } from './credentials.mjs';
import { createSignInKeeper } from './sign-in/keeper.mjs';
import { agentItem, EVENTS } from './contract.mjs';
import { guardRoute, withoutItems } from './door.mjs';
import { CounterphaseError } from './errors.mjs';
import { REFRESH_INTERVAL_MS } from './refresher.mjs';
import { collectNeeds } from './needs.mjs';
import { judgeSource } from './source-checks.mjs';
import { AiError } from './modules/ai/errors.mjs';
import { JsonFile } from './storage.mjs';

/**
 * @param {import('./contract.mjs').ServerModule[]} modules
 * @param {Omit<import('./contract.mjs').ModuleContext, 'store' | 'settings' | 'accounts' | 'request' | 'askAi' | 'listView' | 'checkSources' | 'listNeeds' | 'listCaches' | 'getFollowed'>
 *   & { store: any, getAllFeeds?: () => Promise<import('./config.mjs').FeedConfig[]> }} ctx   `getAllFeeds` also has those of modules that are off
 */
export async function startModules(modules, ctx) {
  const dir = path.join(ctx.dataDir, 'modules');
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  /** @type {{ id: string, running: import('./contract.mjs').RunningModule }[]} */
  const started = [];
  const accounts = await openAccountBook(new JsonFile(path.join(dir, ACCOUNTS_FILE), { now: ctx.now }));
  // Mail and calendar of one Google account share one sign-in, so there is one keeper for every feature. Tests bring their own.
  const signIns = ctx.signIns || createSignInKeeper({ credentials: createCredentialStore({ dataDir: ctx.dataDir }), fetchFn: ctx.fetchFn, now: ctx.now });
  // A layout belongs to this server. Each new period of Brief activity gets a
  // fresh signal so an old reply cannot become current after a quick off/on.
  let brief = new AbortController();
  const briefSignal = () => brief.signal;
  function setBriefEnabled(enabled) {
    if (!enabled) brief.abort();
    else if (brief.signal.aborted) brief = new AbortController();
  }
  const routes = new Map();
  const request = async (method, pathname, body, by) => {
    const [cleanPath, rawQuery = ''] = pathname.split('?');
    const route = routes.get(cleanPath)?.[method];
    if (!route) throw new CounterphaseError('That part of Counterphase is not running.', 'unavailable');
    if (route.onlyPage || route.auth === 'local-token') throw new CounterphaseError('Only the person can do this, on the page.', 'not_allowed');
    return (await route.handle({ body, query: new URLSearchParams(rawQuery), by })).body;
  };
  const askAi = async (...question) => {
    const ai = started.find(({ running }) => running.askAs)?.running;
    if (!ai) throw new AiError('attention', 'Counterphase needs an AI. Choose one in Settings.');
    return ai.askAs(...question);
  };
  const canWriteEdition = () => Boolean(started.find(({ running }) => running.canWriteEdition)?.running.canWriteEdition());
  const hasAi = () => {
    const ai = started.find(({ running }) => running.askAs)?.running;
    if (!ai) return false;
    try {
      const current = ai.status?.(ctx.doors.agents, { isLook: false });
      return !current || !['none', 'unsupported', 'off'].includes(current.state);
    } catch {
      return false;
    }
  };
  const getAgentFirst = () => started.find(({ running }) => running.agentFirst)?.running.agentFirst || null;
  const usesMailClassifier = () => started.find(({ running }) => running.usesMailClassifier)?.running.usesMailClassifier() || false;
  const findRunning = (name) => started.find(({ running }) => running[name])?.running;
  /** `{ label, pool, used, limit }` of the sorter for a job, from the AI feature. */
  const sorterFor = (job) => findRunning('sorterFor')?.sorterFor(job) || null;
  /** The Mail sorting job and its newest 48 hours, from the Mail feature. */
  const mailSortingJob = () => findRunning('mailSortingJob')?.mailSortingJob() || null;
  const sortGeneration = () => findRunning('sortGeneration')?.sortGeneration() || 0;
  const mailFirstPass = () => findRunning('mailFirstPass')?.mailFirstPass() || null;
  /** Whether the Brief is writing an edition or still owes the first one, from the Brief feature. */
  const briefBusy = () => Boolean(findRunning('briefBusy')?.briefBusy());
  /** Whether the first written Brief edition has not been written yet, from the Brief feature. */
  const briefNeedsFirstEdition = () => Boolean(findRunning('briefNeedsFirstEdition')?.briefNeedsFirstEdition());
  const mailIntelligenceCoverage = () => findRunning('mailIntelligenceCoverage')?.mailIntelligenceCoverage() || null;
  /** Feed and Mail sorting over the newest 48 hours, from the AI feature. */
  const sortingProgress = () => findRunning('sortingProgress')?.sortingProgress() || null;
  /** Lanes of the sorter, shared by Feed and Mail, from the AI feature. Without it one request at a time. */
  const sortingLane = {
    capacity: (job) => findRunning('sortingLane')?.sortingLane.capacity(job) ?? 1,
    acquire: (job, signal) => findRunning('sortingLane')?.sortingLane.acquire(job, signal) ?? Promise.resolve(() => {}),
    isBehind: (job) => findRunning('sortingLane')?.sortingLane.isBehind?.(job) ?? false,
  };
  /** How much Feed or Mail shows (calm, balanced, more), from the layout feature. Sorting follows it too. */
  const selectivity = (place) => findRunning('selectivity')?.selectivity(place);
  /** Starred favourite sources and authors, from the sources feature. */
  const favourites = () => findRunning('favourites')?.favourites() || [];
  const favouritesRankHigher = () => findRunning('favouritesRankHigher')?.favouritesRankHigher() !== false;
  ctx.store.setStoryFavourites?.(favourites);
  const getActiveGoals = () => started.find(({ running }) => running.activeGoals)?.running.activeGoals() || [];
  const everyModule = Promise.withResolvers();
  const storyEvidenceOf = createStoryEvidence();
  ctx.store.events?.on(EVENTS.madePrivate, storyEvidenceOf.forget);
  ctx.store.events?.on(EVENTS.sourceRemoved, storyEvidenceOf.forget);
  const yieldTick = () => new Promise((resolve) => setImmediate(resolve));
  const listView = async (door, options) => {
    await everyModule.promise;
    const listed = door.listItemsAsync ? await door.listItemsAsync(await ctx.getFeeds(), options) : door.listItems(await ctx.getFeeds(), options);
    return decorateAsync(listed, door);
  };
  /** Mail for Ask, also archived. The mail feature decides about each one. Only Ask and its search get this. */
  const mailForAsk = () => findRunning('agentMail')?.agentMail;
  const agentMail = {
    item: (id) => mailForAsk()?.item(id) || null,
    refusal: (id) => mailForAsk()?.refusal(id) || '',
    pictures: (id) => mailForAsk()?.pictures(id) || [],
    text: async (id) => {
      const mail = mailForAsk();
      if (!mail) throw new CounterphaseError('That part of Counterphase is not running.', 'unavailable');
      return mail.text(id);
    },
  };
  const articleTextOf = (id) => {
    const item = ctx.doors.agents.getItem(id);
    return item ? findRunning('articleTextOf')?.articleTextOf(item) : undefined;
  };
  const getFollowed = async () => {
    await everyModule.promise;
    return [...(await (ctx.getAllFeeds || ctx.getFeeds)()).map(({ url }) => url), ...ownSources().map(({ id }) => id)];
  };
  const checkSources = async () => {
    await everyModule.promise;
    return judge(await ctx.getFeeds());
  };
  /** Each with the name of its feature before its own, so that two can have the same. */
  const listCaches = async () => {
    await everyModule.promise;
    return started.flatMap(({ id, running }) => (running.caches?.() || []).map((cache) => ({ ...cache, id: `${id}.${cache.id}` })));
  };
  const listNeeds = async (door) => collectNeeds(started, { door, items: await listView(door), checks: (await checkSources()).filter(({ id, type }) => door.seesSource(id, type === 'feed' ? undefined : type)), at: ctx.now() });
  const moduleStatus = async (door) => {
    await everyModule.promise;
    return statusAsync(door, { isLook: false });
  };
  const listFindable = (about) => started.flatMap(({ id, running }) => {
    try {
      return running.findable ? [{ id, findable: running.findable(about) }] : [];
    } catch {
      return [];
    }
  });
  for (const { id, start } of modules) {
    let running;
    try {
      running = await start({ ...ctx, briefSignal, ...(id === 'brief' ? {
        canWriteEdition,
        editionBlocker: () => findRunning('editionBlocker')?.editionBlocker(),
        editionPaused: () => started.some(({ running }) => running.editionPaused?.()),
        editionToolPaused: () => started.some(({ running }) => running.editionToolPaused?.()),
        editionCache: () => started.find(({ running }) => running.editionCache)?.running.editionCache,
        trendingTopics: () => findRunning('trendingTopics')?.trendingTopics() || [],
        localEdition: () => started.some(({ running }) => running.localEdition?.()),
        hasPreparedTranscript: (id, revision) => started.some(({ running }) => running.hasPreparedTranscript?.(id, revision)),
        preparedTranscriptText: (id, revision) => findRunning('preparedTranscriptText')?.preparedTranscriptText(id, revision),
        spokenSummaryOf: (id) => findRunning('spokenSummaryOf')?.spokenSummaryOf(id),
      } : {}), ...(id === 'ai' ? {
        mailSummaryBody: item => findRunning('mailSummaryBody')?.mailSummaryBody(item),
        mailIsIssue: itemId => Boolean(findRunning('mailIsIssue')?.mailIsIssue(itemId)),
        loadMailText: async itemId => findRunning('loadMailText')?.loadMailText(itemId),
        mailLearningCount: () => findRunning('mailLearningCount')?.mailLearningCount() || 0,
        transcriptOf: itemId => findRunning('transcriptOf')?.transcriptOf(itemId),
        transcriptCuesOf: itemId => findRunning('transcriptCuesOf')?.transcriptCuesOf(itemId),
        mailSummaryRank: itemId => findRunning('mailSummaryRank')?.mailSummaryRank(itemId),
      } : {}), ...(id === 'speech' ? { keepMadeTranscript: async (...made) => Boolean(await findRunning('keepMadeTranscript')?.keepMadeTranscript(...made)), transcriptOf: (itemId) => findRunning('transcriptOf')?.transcriptOf(itemId) } : {}), ...(id === 'layout' ? { setBriefEnabled } : {}), ...(id === 'mail' || id === 'tracking' ? { mailbox: ctx.store.mail } : {}), ...(id === 'mail' ? { hasItemSummary: itemId => Boolean(findRunning('hasItemSummary')?.hasItemSummary(itemId)) } : {}), ...(id === 'search' ? { listFindable } : {}), ...(id === 'ask' || id === 'search' ? { agentMail } : {}), ...(id === 'ask' ? { transcriptOf: (itemId) => findRunning('transcriptOf')?.transcriptOf(itemId), transcriptStanding: (itemId) => findRunning('transcriptStanding')?.transcriptStanding(itemId), canTranscribeItem: (itemId) => Boolean(findRunning('canTranscribeItem')?.canTranscribeItem(itemId)), askModels: async () => (await findRunning('askModels')?.askModels()) || { defaultId: '', defaultStaysLocal: false, groups: [] } } : {}), store: withoutItems(ctx.store), getFollowed, accounts, signIns, request, askAi, hasAi, usesMailClassifier, sorterFor, sortGeneration, mailSortingJob, mailFirstPass, briefBusy, briefNeedsFirstEdition, mailIntelligenceCoverage, sortingProgress, sortingLane, selectivity, favourites, favouritesRankHigher, getAgentFirst, getActiveGoals, articleTextOf, listView, checkSources, listNeeds, listCaches, moduleStatus, settings: new JsonFile(path.join(dir, `${id}.json`), { now: ctx.now }) });
      const own = (running.routes || []).map((route) => guardRoute(route, ctx.doors));
      started.push({ id, running });
      for (const route of own) {
        if (route.path !== `/api/${id}` && !route.path.startsWith(`/api/${id}/`)) throw new Error('Route outside its module.');
        const methods = routes.get(route.path) || {};
        if (methods[route.method]) throw new Error('Route defined twice.');
        routes.set(route.path, { ...methods, [route.method]: route });
      }
    } catch {
      if (!started.some((one) => one.id === id)) await running?.stop?.().catch(() => {});
      ctx.onWarning(`The ${id} part of Counterphase could not start. Everything else keeps working.`);
    }
  }
  everyModule.resolve(undefined);

  function decorate(items, door) {
    let result = items;
    for (const { running } of started) {
      if (!running.decorate) continue;
      try {
        const next = running.decorate(result, door);
        // A feature may reorder, never lose or invent items.
        const ids = new Set(next.map((item) => item.id));
        if (next.length === result.length && result.every((item) => ids.has(item.id))) result = next;
      } catch {
        // Keep the order without this feature.
      }
    }
    const storySelection = started.find(({ running }) => running.storySelection)?.running.storySelection;
    const ordered = result.map(({ storyText, ...item }, index) => {
      const raw = storyEligible(item) ? door?.getItem(item.id) : null;
      const publicRaw = raw && !ctx.store.privacy?.isPrivate(item.id) ? raw : null;
      const selection = publicRaw && !storyText ? storySelection?.(item.id) : undefined;
      const storyEvidence = storyEvidenceOf(item, publicRaw, storyText, selection);
      return { ...item, sortOrder: index, ...(storyEvidence ? { storyEvidence } : {}) };
    });
    const events = started.find(({ running }) => running.storyEvents)?.running.storyEvents(ordered);
    const localEvents = storyEvidenceOf.localEvents(ordered);
    return ordered.map((item) => {
      const pairings = events?.get(item.id) || { same: [], different: [] };
      const local = localEvents.get(item.id);
      const view = local || pairings.same.length || pairings.different.length
        ? { ...item, storyEvents: { ...pairings, ...(local ? { local } : {}) } } : item;
      return door?.name === 'agents' ? agentItem(view) : view;
    });
  }

  async function decorateAsync(items, door) {
    let result = items;
    for (const { running } of started) {
      if (!running.decorate && !running.decorateAsync) continue;
      await yieldTick();
      try {
        const next = running.decorateAsync
          ? await running.decorateAsync(result, door)
          : running.decorate(result, door);
        const ids = new Set(next.map((item) => item.id));
        if (next.length === result.length && result.every((item) => ids.has(item.id))) result = next;
      } catch {
        // Keep the order without this feature.
      }
    }
    const storySelection = started.find(({ running }) => running.storySelection)?.running.storySelection;
    const ordered = new Array(result.length);
    for (let index = 0; index < result.length; index += 1) {
      if (index > 0 && index % 200 === 0) await yieldTick();
      const { storyText, ...item } = result[index];
      const raw = storyEligible(item) ? door?.getItem(item.id) : null;
      const publicRaw = raw && !ctx.store.privacy?.isPrivate(item.id) ? raw : null;
      const selection = publicRaw && !storyText ? storySelection?.(item.id) : undefined;
      const storyEvidence = storyEvidenceOf(item, publicRaw, storyText, selection);
      ordered[index] = { ...item, sortOrder: index, ...(storyEvidence ? { storyEvidence } : {}) };
    }
    await yieldTick();
    const events = started.find(({ running }) => running.storyEvents)?.running.storyEvents(ordered);
    const localEvents = storyEvidenceOf.localEvents(ordered);
    return ordered.map((item) => {
      const pairings = events?.get(item.id) || { same: [], different: [] };
      const local = localEvents.get(item.id);
      const view = local || pairings.same.length || pairings.different.length
        ? { ...item, storyEvents: { ...pairings, ...(local ? { local } : {}) } } : item;
      return door?.name === 'agents' ? agentItem(view) : view;
    });
  }

  /** Accounts and other sources that a feature checks itself, also when they are switched off. */
  function ownSources() {
    return started.flatMap(({ running }) => {
      try {
        return running.sources?.() || [];
      } catch {
        return [];
      }
    });
  }

  /** @param {import('./config.mjs').FeedConfig[]} feeds */
  function judge(feeds) {
    const time = { at: ctx.now(), awakeSince: ctx.awakeSince?.() ?? 0 };
    const own = ownSources().filter(({ id }) => ctx.doors.person.seesSource(id));
    return [...feeds.map(({ url, title }) => ({ id: url, title, type: 'feed', everyMs: REFRESH_INTERVAL_MS })), ...own]
      .map((source) => judgeSource(source, ctx.store.getFeedStatus(source.id), time));
  }

  /** `isLook` is false when another feature asks, and not a page that a person has in front. */
  function status(door, { isLook = true, items } = {}) {
    const result = {};
    for (const { id, running } of started) {
      try {
        if (running.status) result[id] = running.status(door, { isLook, items });
      } catch {
        // Status is only information.
      }
    }
    return result;
  }

  async function statusAsync(door, { isLook = true, items } = {}) {
    const result = {};
    for (const { id, running } of started) {
      if (!running.status) continue;
      await yieldTick();
      try {
        result[id] = running.status(door, { isLook, items });
      } catch {
        // Status is only information.
      }
    }
    return result;
  }

  return {
    checkSources: judge,
    /** Handlers by method, or undefined. */
    getRoutes: (pathname) => routes.get(pathname),
    /**
     * @param {string} pathname @param {URLSearchParams} query
     * @returns {boolean | Promise<string>} whether this is a place where a browser comes back, or the words for that tab when the feature has some
     */
    land(pathname, query) {
      const landing = started.find(({ running }) => running.landing?.path === pathname)?.running.landing;
      if (!landing) return false;
      const words = landing.land(query);
      return words instanceof Promise ? words.then((text) => (typeof text === 'string' ? text : 'Back to Counterphase.'), () => 'Back to Counterphase.') : true;
    },
    decorate,
    decorateAsync,
    feeds(feeds) {
      let result = feeds;
      for (const { running } of started) {
        try {
          if (running.feeds) result = running.feeds(result);
        } catch {
          // Keep the feeds without this feature.
        }
      }
      return result;
    },
    /** @param {import('./door.mjs').Door} door */
    status,
    statusAsync,
    needs: (about) => collectNeeds(started, about),
    async stop() {
      ctx.store.events?.off(EVENTS.madePrivate, storyEvidenceOf.forget);
      ctx.store.events?.off(EVENTS.sourceRemoved, storyEvidenceOf.forget);
      await Promise.allSettled(started.map(({ running }) => running.stop?.()));
    },
  };
}
