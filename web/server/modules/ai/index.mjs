/**
 * Order, the front page, summaries and learning.
 *
 * The simple order is always available. An AI reads eligible Feed items in batches and saves its results.
 *
 * Each part has its own file and gets the desk: what they all work on, and the other parts. All of it, learning
 * included, sees only `desk.items`: the agents' door.
 */
import { isMachineIdle } from '../../idle.mjs';
import { resortIfDue } from './resort-upgrade.mjs';
import { createCredentialStore } from '../../credentials.mjs';
import { createAgentFirst, DEFAULT_AGENT_TIMEOUT_MS, isItemOpenForAgent } from './agent-first.mjs';
import { algorithm } from './algorithm.mjs';
import { effectiveUsageLevel } from './usage-level.mjs';
import { createExperience, reviewEnabled, reviewLimitFor } from './experience.mjs';
import { createAllowance, FIRST_BACKLOG_CEILING } from './attempts.mjs';
import { checkFirstBacklog, isFirstDay, noteSorter, sortingProgress } from './first-day.mjs';
import { createLanes } from './lanes.mjs';
import { createCalls, MAX_ITEM_AGE_MS, sorterOf } from './calls.mjs';
import { createFeedLabels } from './feed-labels.mjs';
import { createCatchUp } from './catch-up.mjs';
import { createChoices } from './choices.mjs';
import { followChanges } from './changes.mjs';
import { askClaudeCode, readClaudeLimits } from './claude-code.mjs';
import { selectivityOf } from './selectivity.mjs';
import { askCloud, checkKey, readCredit } from './cloud.mjs';
import { askCodex, readCodexLimits } from './codex.mjs';
import { keepEdition } from './left-out.mjs';
import { AiError } from './errors.mjs';
import { createEvents } from './events.mjs';
import { matchReports } from './event-groups.mjs';
import { createFrontPage } from './front-page.mjs';
import { createForYouRefill } from './for-you-refill.mjs';
import { createGoalRoutes } from './goal-routes.mjs';
import { activeBriefGoal } from './goals.mjs';
import { talkToClaude } from '../ask/claude.mjs';
import { learn } from './learning.mjs';
import { createAskModels } from './ask-models.mjs';
import { createAsk, createSender, JOBS } from './jobs.mjs';
import { createLabelRoutes } from './label-routes.mjs';
import { createLabels } from './labels.mjs';
import { createLearningSync } from './learning-sync.mjs';
import { createLimits, isExplorePlaces, SENT_KINDS } from './limits.mjs';
import { askLocalModel } from './local-model.mjs';
import { createMeter } from './meter.mjs';
import { createMissed } from './missed.mjs';
import { createOrder, feedResultIsCurrent } from './order.mjs';
import { createOverridesManager } from './overrides.mjs';
import { createProviders } from './providers.mjs';
import { createItemSummaries } from './item-summaries.mjs';
import { createSourceWeek } from './source-week.mjs';
import { createItemNotes } from './item-notes.mjs';
import { createResults } from './results.mjs';
import { createRoutes } from './routes.mjs';
import { createSaved, readSaved } from './saved.mjs';
import { createLearning } from './signals.mjs';
import { createStatus } from './status.mjs';
import { createTasteRoutes } from './taste-routes.mjs';
import { createTaste } from './taste.mjs';
import { createUsage } from './usage.mjs';
import { createVisits } from './visits.mjs';

export { DEFAULT_DAILY_ITEMS, DEFAULT_DAILY_OPENED, MAX_DAILY_ITEMS, MODES } from './limits.mjs';
export {
  BUDGET_EXHAUSTED_COMPACT,
  BUDGET_EXHAUSTED_NOTE,
  DEFAULT_AGENT_TIMEOUT_MS,
  DEFAULT_DAILY_CALL_BUDGET,
  FALLBACK_NOTE,
  FALLBACK_TOOLTIP,
  MAX_DAILY_CALL_BUDGET,
} from './agent-first.mjs';

/** @typedef {any} Desk   See `startAi` */

/**
 * @param {{ askClaude?: typeof askClaudeCode, askCodex?: typeof askCodex, askLocal?: typeof askLocalModel, askCloud?: typeof askCloud, talkClaude?: typeof talkToClaude | null,
 *   readClaude?: typeof readClaudeLimits | null, readCodex?: typeof readCodexLimits | null, readCloud?: typeof readCredit | null, checkKey?: typeof checkKey,
 *   credentials?: ReturnType<typeof createCredentialStore>, tickMs?: number, quietMs?: number,
 *   minBatch?: number, summaryTickMs?: number, sourceWeekGapMs?: number, settleMs?: number, agentTimeoutMs?: number, isIdle?: () => boolean | Promise<boolean> }} [options]  For tests
 * @returns {import('../../contract.mjs').ServerModule}
 */
export function createAiModule(options = {}) {
  const real = { askClaude: askClaudeCode, askCodex, askLocal: askLocalModel, askCloud, talkClaude: talkToClaude, readClaude: readClaudeLimits, readCodex: readCodexLimits, readCloud: readCredit, checkKey };
  // With one stand-in, everything that is not given is absent. So a test can't reach a person's own AI by accident.
  const isTest = Object.keys(real).some((name) => options[name] !== undefined);
  const absent = Object.fromEntries(Object.keys(real).map((name) => [name, name.startsWith('read') ? null : async () => { throw new Error(`This test has no ${name}.`); }]));
  return {
    id: 'ai',
    start: (ctx) => startAi(ctx, { credentials: createCredentialStore({ dataDir: ctx.dataDir }), tickMs: 10_000, summaryTickMs: 10_000, quietMs: 8000, minBatch: 4, paceAllowance: !isTest, isIdle: isTest ? () => false : isMachineIdle, settleMs: 3000, agentTimeoutMs: DEFAULT_AGENT_TIMEOUT_MS, ...(isTest ? absent : real), ...options }),
  };
}
export default createAiModule();

async function startAi(ctx, options) {
  const { store, now, onWarning, getFollowed = async () => (await ctx.getFeeds()).map(({ url }) => url) } = ctx;
  let weights;
  try {
    weights = algorithm();
  } catch (err) {
    onWarning(err.message);
    throw err;
  }
  const { data, isFirstStart } = await readSaved(ctx);

  /** @type {Desk} */
  const desk = {
    ...ctx, ...options, getFollowed, data, weights,
    /** The Mail sorting job, from the Mail feature. */
    mailSortingJob: () => ctx.mailSortingJob?.() || null,
    /** Whether the Brief writes an edition or still owes the first one, from the Brief feature. */
    briefBusy: () => Boolean(ctx.briefBusy?.()),
    ctxMailFirstPass: () => ctx.mailFirstPass?.() || null,
    items: ctx.doors.agents,
    abort: new AbortController(),
    config: await ctx.readConfig(),
    feeds: await ctx.getFeeds(),
    /** Topics the person, or their agent, wants more and less of. The layout feature keeps them. */
    topics: { interests: [], less: [] },
    lessons: learn({}, now()),
    /** What the rules of the person say about an item. The rules feature keeps them. */
    ruleOf: () => null,
    /** Feed author lift from the local people store. The people feature keeps this. */
    peopleLift: null,
    /** What the person let go of or corrected, until the server stops. See taste-routes.mjs. */
    undos: new Map(),
    /** The last comparison by words, and which item leads which on the page that clients have. */
    matches: matchReports([]),
    groups: { members: new Map(), leads: new Map() },
    lastAddedAt: 0,
    lastRunAt: 0,
    /** How many items wait for an AI, and whether it rests to keep some of today's limit. */
    waiting: 0,
    isResting: false,
    /** Whether a client has asked for the list since the start. */
    wasListed: false,
    explorePlaces: () => (isExplorePlaces(data.explorePlaces) ? data.explorePlaces : weights.page.newPlaces),
    /** How much Feed or Mail shows, the person's choice that the layout feature keeps. See selectivity.mjs. */
    selectivity: (place) => selectivityOf(ctx.selectivity?.(place)),
    /** Starred favourite sources and authors, from the sources feature. Only a flag of it is ever sent. */
    favourites: () => ctx.favourites?.() || [],
    favouritesRankHigher: () => ctx.favouritesRankHigher?.() !== false,
  };
  desk.overrides = createOverridesManager({
    dataDir: ctx.dataDir,
    now,
    standard: weights,
    hasPersonId: (id) => (desk.peopleLift?.hasPersonId ? desk.peopleLift.hasPersonId(id) : true),
    onWarning,
    onApply(nextState, changedFile) {
      desk.weights = nextState.weights;
      if ((changedFile === 'algorithm.jsonc' || changedFile === 'all') && nextState.algorithm.mode) {
        const mode = nextState.algorithm.mode;
        if (mode === 'off') {
          data.learningOff = true;
          data.learningPause = null;
          desk.labels?.onLearningOff();
          store.events.emit('learning-changed', { off: true, paused: false });
        } else if (mode === 'paused') {
          data.learningOff = false;
          data.learningPause = { until: null };
          store.events.emit('learning-changed', { off: false, paused: true });
        } else if (mode === 'on') {
          data.learningOff = false;
          data.learningPause = null;
          store.events.emit('learning-changed', { off: false, paused: false });
        }
        desk.saved?.saveSoon();
      }
      if ((changedFile === 'people.jsonc' || changedFile === 'all') && desk.peopleLift?.applyOverridePreferences) {
        desk.peopleLift.applyOverridePreferences(nextState.people.preferences);
      }
      desk.learning?.relearn();
    },
  });
  await desk.overrides.load();
  desk.weights = desk.overrides.effectiveWeights();
  desk.explorePlaces = () => (isExplorePlaces(data.explorePlaces) ? data.explorePlaces : desk.weights.page.newPlaces);

  desk.saved = createSaved(desk);
  desk.learning = createLearning(desk);
  desk.events = createEvents(desk);
  desk.taste = createTaste(desk);
  desk.describe = createProviders(desk);
  desk.meter = createMeter(desk);
  desk.limits = createLimits(desk);
  desk.limits.forgetOldPauses();
  noteSorter(desk, { isFirstStart });
  desk.isFirstDay = () => isFirstDay(desk);
  desk.hasTriedAllFeeds = () => desk.config.feeds.every(({ url, module }) => store.getFeedStatus(url) || !desk.items.seesSource(url, module));
  /** The first backlog after setup goes on: its sorting is kept out of the daily total. See first-day.mjs. */
  let backlogSeen = { at: -Infinity, active: true };
  let checkingBacklog = false;
  desk.firstBacklog = () => {
    const backlog = data.firstBacklog;
    if (!backlog || backlog.doneAt !== undefined) return false;
    // Status reads ask often: once a second is enough. The Mail job asks back while it is read here.
    if (checkingBacklog || Math.abs(now() - backlogSeen.at) < 1000) return backlogSeen.active;
    checkingBacklog = true;
    try {
      let mailWaiting = 0;
      try { mailWaiting = Number(ctx.mailSortingJob?.()?.pending) || 0; } catch { mailWaiting = 0; }
      const active = checkFirstBacklog(desk, {
        feedWaiting: desk.waiting || 0, mailWaiting, hasLooked: Boolean(desk.sortingLookedAt), triedAll: desk.hasTriedAllFeeds(),
        ceilingReached: (desk.allowance?.backlogUsed() ?? 0) >= FIRST_BACKLOG_CEILING,
      });
      backlogSeen = { at: now(), active };
      return active;
    } finally {
      checkingBacklog = false;
    }
  };
  desk.allowance = store.aiAttempts
    ? createAllowance({
      getExperienceLimit: (provider) => reviewLimitFor(desk, provider), attempts: store.aiAttempts, pace: options.paceAllowance,
      level: (provider) => effectiveUsageLevel(desk, provider), now, hasBacklog: () => Boolean(desk.catchUp?.hasWork()),
      firstDay: desk.isFirstDay,
      keepMailReserve: Boolean(ctx.mailSortingJob),
      waitingFor: (job) => (job === 'mail' ? Number(ctx.mailSortingJob?.()?.pending) || 0 : desk.waiting),
      firstBacklog: desk.firstBacklog,
      sorterFor: (job) => desk.limits.provider(job),
    })
    : null;
  desk.agentFirst = createAgentFirst({
    now,
    data,
    door: desk.items,
    store,
    allowance: desk.allowance,
    timeoutMs: options.agentTimeoutMs,
    // The dispatch ledger owns sorting allowances, including the personal Mail reserve and manual continuation.
    hasOwnPool: (job) => Boolean(desk.allowance) && (job === 'mail' || job === 'read'),
    hasAi: () => data.mode !== 'off' && Boolean(desk.limits.provider()?.supported),
    isWeakOrLocal: (job = 'read') => {
      const ai = desk.limits.provider(job);
      return Boolean(ai?.isLocal || ai?.staysLocal);
    },
    onChange: () => {
      desk.saved.saveSoon();
      store.touch();
    },
  });
  desk.labels = createLabels(desk);
  desk.order = createOrder(desk);
  desk.lanes = createLanes({ now });
  desk.send = createSender(desk);
  desk.ask = createAsk(desk);
  desk.agentFirst.enrich = createExperience(desk);
  // Mail ranking gets the rule approved for Feed sorting: only the topics the person chose, none when none were chosen;
  // never the topics of the sources they follow (Test 8 runs 4 and 5).
  desk.agentFirst.reviewContext = () => desk.calls.reader({ includeHabits: false, includeSourceTopics: false });
  desk.agentFirst.reviewEnabled = job => reviewEnabled(desk, job);
  desk.agentFirst.allowsPriorityReview = item => !desk.ruleOf(item) && !desk.labels.priorityOf(item.id);
  desk.forYouRefill = createForYouRefill(desk);
  desk.usage = createUsage(desk);
  desk.calls = createCalls(desk);
  desk.feedLabels = createFeedLabels(desk);
  desk.articleText ||= item => ctx.articleTextOf?.(item.id);
  desk.transcriptText ||= item => ctx.transcriptOf?.(item.id);
  desk.transcriptCues ||= item => ctx.transcriptCuesOf?.(item.id);
  desk.itemSummaries = createItemSummaries(desk);
  desk.sourceWeek = createSourceWeek(desk, { refreshGapMs: options.sourceWeekGapMs });
  desk.itemNotes = createItemNotes(desk);
  desk.results = createResults(desk);
  if (desk.results.prune() > 0) desk.saved.saveSoon();
  desk.visits = createVisits(desk);
  desk.sync = createLearningSync(desk);
  desk.missed = createMissed(desk);
  desk.status = createStatus(desk);

  if (isFirstStart) for (const { id } of desk.items.listItems(desk.feeds)) desk.learning.observe(id);
  desk.learning.relearn();
  desk.changes = followChanges(desk);
  desk.labels.classifyVisible();

  let settleTimer = null;
  desk.frontPage = createFrontPage({
    briefSignal: desk.briefSignal,
    data, now, settleMs: options.settleMs,
    topics: () => desk.topics.interests,
    newPlaces: desk.explorePlaces,
    briefGoal: () => activeBriefGoal(desk.overrides.activeGoals()),
    getWeights: () => desk.weights,
    lastAddedAt: () => desk.lastAddedAt,
    hasTriedAllFeeds: desk.hasTriedAllFeeds,
    isThere: (id) => desk.items.getItem(id) !== null || !store.hasItem(id),
    canBeScored: ({ kind }) => data.mode === 'background' && SENT_KINDS.includes(kind) && Boolean(desk.limits.provider()?.supported),
    isFirstRun: () => desk.isFirstDay() && data.mode === 'background' && Boolean(desk.limits.provider()?.supported),
    firstPassSettled: () => {
      try { return desk.calls.firstPass().settled; } catch { return true; }
    },
    onCommit(edition) {
      keepEdition(data.checks, edition);
      store.setHeld({});
      desk.agentFirst.recordBriefReady({
        at: edition.at,
        sortedByAgent: Boolean(data.page?.isSorted),
        fallback: Boolean(desk.agentFirst.fallbackFor('brief')?.active),
      });
      if (data.leaving.length) void desk.changes.finishLeaving().catch((err) => onWarning(err.message));
      desk.saved.saveSoon();
    },
    onWaiting() {
      desk.agentFirst.markBriefStart(now());
      if (settleTimer || desk.abort.signal.aborted) return;
      settleTimer = setTimeout(() => {
        settleTimer = null;
        store.touch();
      }, 1000);
      settleTimer.unref();
    },
  });

  const isPrivateForCatchUp = (item) => Boolean(item && store.privacy.isPrivate(item.id));
  let cachedRuleOf = null;
  let cachedRuleCues = null;
  function ruleCuesForCatchUp() {
    if (cachedRuleOf !== desk.ruleOf) {
      cachedRuleOf = desk.ruleOf;
      cachedRuleCues = {
        explicitMore: (item) => cachedRuleOf?.(item)?.effect === 'more',
        explicitLess: (item) => {
          const rule = cachedRuleOf?.(item);
          return Boolean(rule) && rule.effect !== 'more';
        },
      };
    }
    return cachedRuleCues;
  }

  function buildCatchUpCues() {
    const learningOff = Boolean(desk.learning?.isLearningOff?.());
    const learnedSources = {};
    const learnedTopics = {};
    if (!learningOff && desk.lessons?.all) {
      for (const lesson of desk.lessons.all()) {
        if (lesson.type === 'source') learnedSources[lesson.key] = lesson.points;
        else if (lesson.type === 'topic') learnedTopics[lesson.key] = lesson.points;
      }
    }
    const { explicitMore, explicitLess } = ruleCuesForCatchUp();
    return {
      goals: desk.overrides?.activeGoals?.() || [],
      interests: desk.topics.interests,
      less: desk.topics.less,
      learningOff,
      peoplePrefs: desk.overrides?.peoplePreferences?.() || {},
      ...(desk.peopleLift?.matchItemPerson ? { matchPerson: desk.peopleLift.matchItemPerson } : {}),
      ...(!learningOff && (Object.keys(learnedSources).length || Object.keys(learnedTopics).length)
        ? { learned: { sources: learnedSources, topics: learnedTopics } }
        : {}),
      explicitMore,
      explicitLess,
      isPrivate: isPrivateForCatchUp,
    };
  }

  const rawCatchUp = createCatchUp({
    items: () => {
      const all = [];
      for (const entry of desk.items.listAll().values()) {
        if (!entry.isHere || entry.kind === 'note') continue;
        const raw = desk.items.getItem(entry.id);
        if (raw) all.push(raw);
      }
      return all;
    },
    isAllowed: (item) => {
      const result = data.results[item.id];
      return isItemOpenForAgent(item, { door: desk.items, store })
        // A copy of a story can't be sent on its own, so it is never offered. See calls.mjs.
        && desk.calls.maySort(item.id)
        && SENT_KINDS.includes(item.kind || 'reading')
        && now() - item.publishedAt > MAX_ITEM_AGE_MS
        // Interrupted calls keep their paid-attempt guard. Completed bad answers with a retry stay eligible.
        && !(result?.at && result.state !== 'sent' && !Number.isFinite(result.retryAt) && result.catchUpFailures !== 1 && feedResultIsCurrent(item, result));
    },
    cues: buildCatchUpCues,
    load: () => data.catchUp,
    save: (nextState) => {
      data.catchUp = nextState;
      desk.saved.saveSoon();
    },
    now,
  });
  desk.catchUp = rawCatchUp;
  if (desk.catchUp.forget((id) => store.privacy.isPrivate(id) || (store.hasItem(id) && !desk.items.getItem(id)))) {
    desk.saved.writeRecords();
  }
  desk.catchUp.start({ at: now(), force: true });

  // A build that sorts differently, or `counterphase resort`, sorts everything again once. See resort-upgrade.mjs.
  const resortWhenDue = async () => {
    const reason = await resortIfDue({
      data, dataDir: ctx.dataDir, now,
      canSort: () => data.mode === 'background' && desk.calls.job().state !== 'off',
      hasSorted: () => Object.values(data.results).some((result) => result?.state === 'ok'),
    }).catch((err) => { onWarning?.(`Could not check whether Feed and Mail need sorting again (${err.code || err.message}).`); return null; });
    await desk.saved.save();
    if (!reason) return;
    store.events.emit('ai-retry');
    store.touch();
    desk.calls.wake();
  };
  await resortWhenDue();
  const onSettingsForResort = () => void resortWhenDue();
  store.events.on('ai-settings-changed', onSettingsForResort);
  const onBriefEditionReady = ({ thin } = {}) => {
    if (thin) return;
    if (desk.limits.endFirstBriefLift()) store.touch();
  };
  store.events.on('brief-edition-ready', onBriefEditionReady);

  desk.nextRoundAt = now() + options.tickMs;
  const timer = setInterval(() => {
    desk.nextRoundAt = now() + options.tickMs;
    desk.calls.wake();
  }, options.tickMs);
  timer.unref();
  const summaryTimer = setInterval(() => { void desk.itemSummaries.wake(); void desk.sourceWeek.wake(); }, options.summaryTickMs);
  summaryTimer.unref();

  const choices = createChoices(desk);

  return {
    routes: [...createRoutes(desk), ...createTasteRoutes(desk), ...createLabelRoutes(desk), ...createGoalRoutes(desk), ...choices.routes],
    askModels: createAskModels(desk, choices.connected),
    sortGeneration: () => data.sortGeneration || 0,
    decorate: (items, door) => desk.itemSummaries.decorate(desk.order.decorate(items, door), door),
    decorateAsync: async (items, door) => {
      const ordered = await desk.order.decorateAsync(items, door);
      await new Promise((resolve) => setImmediate(resolve));
      return desk.itemSummaries.decorate(ordered, door);
    },
    storyEvents: desk.events.storyEvents,
    hasItemSummary: desk.itemSummaries.has,
    /** For the Brief: a summary that was written from what is said in an episode, and never the transcript itself. */
    spokenSummaryOf(id) {
      const item = desk.items.getItem(id);
      const [shown] = item ? desk.itemSummaries.decorate([item], { name: 'person' }) : [];
      return shown?.overviewWriter?.from === 'transcript' ? { overview: shown.overview, ...shown.contextSummary } : undefined;
    },
    storySelection(id) {
      if (isItemOpenForAgent(desk.items.getItem(id), { door: desk.items, store })) return data.results[id]?.storySelection;
    },
    status: desk.status,
    /** One function for every client. The route only checks its form. */
    summarise: desk.results.summarise,
    agentFirst: desk.agentFirst,
    /** `{ label, pool, used, limit }` of the sorter for a job. Counts only. */
    sorterFor: (job = 'read') => sorterOf(desk, job),
    /** Feed and Mail sorting over the newest 48 hours: real counts, and whether sorting can go no further now. */
    sortingProgress: () => sortingProgress(desk),
    /** Lanes of the sorter for a job, shared by Feed and Mail. See lanes.mjs. */
    sortingLane: {
      capacity: (job = 'mail') => desk.lanes.capacity(desk.limits.provider(job)),
      acquire: (job = 'mail', signal) => desk.lanes.acquire(desk.limits.provider(job), job, signal),
      isBehind: (job = 'mail') => desk.lanes.isBehind(desk.limits.provider(job), job),
    },
    usesMailClassifier: () => {
      const sorter = desk.limits.provider('mail');
      return sorter?.decision ? sorter.account : false;
    },
    activeGoals: () => desk.overrides?.activeGoals?.() || [],
    forYouRefill: desk.forYouRefill,
    caches: () => [{ id: 'results', name: 'Summaries and ratings by your AI', note: 'Your AI makes them again for what is in your lists.', ...desk.results.cache }],
    editionCache: {
      read: () => data.writtenEdition,
      write(value) { data.writtenEdition = value; desk.saved.saveSoon(); },
    },
    localEdition: () => desk.limits.provider('brief')?.isLocal === true,
    editionBlocker: () => desk.limits.pauseOf('brief'),
    editionPaused: () => Boolean(desk.limits.pauseOf('brief')),
    editionToolPaused: () => desk.limits.pauseOf('brief')?.reason === 'codex_tool_blocked',
    canWriteEdition: () => data.mode === 'background' && !desk.config.isSettingUp && Boolean(desk.limits.provider('brief')?.supported),
    async askAs(...question) {
      if (data.mode === 'off') throw new AiError('attention', 'Your AI is switched off.');
      if (data.mode === 'open' && JOBS[question[0]]?.isBackground) throw new AiError('attention', 'Your AI only works on what you open.');
      return desk.ask(...question);
    },
    // Wait for active sorting and any immediately queued follow-up without aborting it.
    async drain() {
      for (let job = desk.calls.finished(); job; job = desk.calls.finished()) await job;
      await desk.saved.flushIfDirty();
    },
    async stop() {
      store.events.off('ai-settings-changed', onSettingsForResort);
      store.events.off('brief-edition-ready', onBriefEditionReady);
      clearInterval(timer);
      clearInterval(summaryTimer);
      clearTimeout(settleTimer);
      desk.abort.abort();
      desk.changes.stop();
      await Promise.allSettled([desk.calls.finished(), desk.itemSummaries.finished(), desk.sourceWeek.finished(), desk.send.finished()]);
      await desk.saved.save();
    },
  };
}
