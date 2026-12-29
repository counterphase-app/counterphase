/** What clients are told about the AI, in one plain sentence. */
import { learningStage } from './learning-stage.mjs';
import { classifyAiPauseReason, dayOf } from './limits.mjs';
import { MAX_DAILY_CALL_BUDGET } from './agent-first.mjs';
import { DAILY_LIMIT_MESSAGE } from './jobs.mjs';
import { effectiveExperienceLimit, effectiveUsageLevel } from './usage-level.mjs';
import { reviewLimitOf, sameModel } from './experience.mjs';

const SHORT_PAUSE_MS = 10 * 60_000;

/** @param {import('./index.mjs').Desk} desk */
export function createStatus(desk) {
  const { now, data, weights } = desk;

  const clock = (time) => new Date(time).toLocaleString('en-GB', {
    ...(dayOf(time) === dayOf(now()) ? {} : { weekday: 'short' }), hour: '2-digit', minute: '2-digit',
  });

  /** On the first day a person has to hear at once that the AI they picked gives nothing. */
  const neverWorked = (ai) => !Object.values(data.results).some(({ state, by }) => state === 'ok' && by === ai.label);

  /** Feed and Mail sorting, for the person's snapshot. See docs/SORTING-STATUS.md. */
  function sortingJobs(items) {
    const jobs = {};
    try { jobs.feed = desk.calls.job(); } catch { /* Status is only information. */ }
    try {
      const mail = desk.mailSortingJob?.();
      if (mail) jobs.mail = mail;
    } catch { /* Status is only information. */ }
    try { jobs.intelligence = intelligenceJob(items); } catch { /* Status is only information. */ }
    try { if (desk.feedLabels) jobs.labels = desk.feedLabels.job(); } catch { /* Status is only information. */ }
    return jobs;
  }

  /** Intelligence: coverage for the items the person can see in the lists. See docs/SORTING-STATUS.md. */
  function intelligenceJob(items) {
    const at = now();
    const ai = desk.describe(desk.config.ai);
    const coverage = items && desk.itemSummaries?.coverage(items);
    const feed = desk.calls.intelligenceCoverage();
    let mail = null;
    try { mail = desk.mailIntelligenceCoverage?.() || null; } catch { mail = null; }
    if (coverage) {
      Object.assign(feed, coverage.feed);
      mail = { ...mail, ...coverage.mail };
    }
    const sorter = desk.limits.provider('read');
    const viaSorting = Boolean(ai && sorter && sameModel(ai, sorter));
    const limit = reviewLimitOf(desk);
    const reviews = desk.allowance?.reviewsToday?.(ai) || { used: 0, limit };
    const covered = feed.covered + (mail?.covered || 0);
    const visible = feed.visible + (mail?.visible || 0);
    const failed = (feed.failed || 0) + (mail?.failed || 0);
    const nothing = (feed.nothing || 0) + (mail?.nothing || 0);
    const pending = (feed.pending || 0) + (mail?.pending || 0);
    // What a decision-only sorter was unsure of waits for Intelligence too.
    const unsure = (feed.unsure || 0) + (mail?.unsure || 0);
    const base = {
      covered, visible, unsure, ...(coverage ? { scope: 'lists', nothing, pending } : {}), ...(failed ? { failed } : {}), feed, ...(mail ? { mail } : {}),
      model: ai?.supported ? ai.label : null,
      source: viaSorting ? 'sorting' : 'review',
      ...(viaSorting ? {} : { allowance: { pool: 'subscription', used: reviews.used, limit: limit ?? null } }),
    };
    if (!ai) return { ...base, state: 'off', reason: 'no_model' };
    if (!ai.supported) return { ...base, state: 'off', reason: 'unsupported' };
    if (desk.config.isSettingUp) return { ...base, state: 'off', reason: 'setting_up' };
    if (data.mode !== 'background') return { ...base, state: 'off', reason: data.mode === 'open' ? 'open_only' : 'ai_off' };
    const done = (coverage ? pending === 0 : covered + failed + nothing >= visible) && unsure === 0;
    // One model for everything: its sorting writes the summaries and replies, and it reviews what it sorted lean.
    if (viaSorting && done) return { ...base, state: 'done' };
    if (desk.learning.isLearningOff()) return { ...base, state: 'off', reason: 'learning_off' };
    // The person paused learning: Intelligence waits until the time they chose, or until they go on (null).
    if (desk.learning.isLearningPaused()) return { ...base, state: 'held', reason: 'learning_paused', resumesAt: data.learningPause?.until ?? null };
    if (limit === 0) return { ...base, state: 'off', reason: 'review_off' };
    const summaryState = desk.itemSummaries?.providerState();
    const pause = desk.limits.blockedBy(ai, { job: 'read', experience: true })
      || (pending > 0 && summaryState?.state === 'paused' ? summaryState : null);
    if (pause) {
      const reason = pause.reason || classifyAiPauseReason(null, pause.message);
      if (pause.until !== null) return { ...base, state: 'held', reason, resumesAt: pause.until ?? null, ...(pause.usagePause ? { usagePause: pause.usagePause } : {}) };
      return { ...base, state: 'failed', reason, message: pause.message, resumesAt: pause.until ?? null };
    }
    if (desk.reviewsInFlight || desk.itemSummaries?.working?.()) return { ...base, state: 'working' };
    if (done) return { ...base, state: 'done' };
    const midnight = new Date(at).setHours(24, 0, 0, 0);
    if (typeof limit === 'number' && reviews.used >= limit) return { ...base, state: 'limit', reason: 'review_limit', resetsAt: midnight };
    const daily = desk.allowance?.limit(ai);
    if (typeof daily === 'number' && desk.allowance.usedToday() >= daily) return { ...base, state: 'limit', reason: 'daily', resetsAt: midnight };
    if (desk.allowance?.isPaced(ai, 'brief')) return { ...base, state: 'held', reason: 'pace', resumesAt: desk.allowance.resumesAt(ai, 'brief') };
    return { ...base, state: 'queued', ...(desk.itemSummaries?.sortingBusy?.() ? { reason: 'sorting_first' } : {}) };
  }

  return function status(door, { items } = {}) {
    const ai = desk.limits.provider();
    const view = desk.briefSignal?.().aborted ? null : desk.frontPage.view();
    const isPerson = door?.name === 'person';
    const jobs = isPerson ? sortingJobs(items) : null;
    const base = {
      mode: data.mode,
      longerStoryEvidence: data.longerStoryEvidence === true,
      usedToday: desk.limits.used('items'), dailyItems: data.dailyItems, openedToday: desk.limits.used('opened'), dailyOpened: data.dailyOpened,
      // Held work is still waiting: pacing, a daily limit or a pause never makes it done.
      waiting: data.mode !== 'background' ? 0 : (jobs?.feed?.pending ?? desk.waiting),
      ...(ai ? { label: ai.label, ...(ai.model ? { model: ai.model } : {}) } : {}),
      ...(view ? { frontPage: view } : {}),
      usage: desk.usage.overview({ isPerson }),
      ...(isPerson && desk.limits.roleStatus ? { roles: desk.limits.roleStatus(), mailSortingLabel: desk.limits.mailSortingLabel?.() } : {}),
      // Goes up when what is said under a favourite in Catch up changes.
      ...(isPerson && desk.sourceWeek?.revision() ? { sourceWeek: desk.sourceWeek.revision() } : {}),
      awayMinutes: desk.weights.edition.awayMinutes,
      learningOff: desk.learning.isLearningOff(),
      ...(isPerson ? { replacesSeen: data.replacesSeen, learningStage: learningStage(desk, Boolean(ai)) } : {}),
      explorePlaces: desk.explorePlaces(),
      ...(isPerson ? { subscriptionPausePercent: data.subscriptionPausePercent, subscriptionPauseChosen: data.subscriptionPauseChosen === true, ...(desk.limits.isFirstBriefLiftActive?.() ? { liftedForFirstBrief: true } : {}), experienceLimit: data.experienceLimit ?? 0, experienceLimitChosen: data.experienceLimitChosen, experienceUnlimited: effectiveExperienceLimit(desk) === null || reviewLimitOf(desk) === null } : {}),
      ...(isPerson && desk.agentFirst ? {
        usageLevel: effectiveUsageLevel(desk),
        // Unlimited is Infinity inside; clients have always read a number here, so they get the legacy 200, never 0 or null.
        agentSortingBudget: Number.isFinite(desk.agentFirst.budget()) ? desk.agentFirst.budget() : MAX_DAILY_CALL_BUDGET,
        agentSortingUsed: desk.agentFirst.callsToday(),
        directUsedToday: desk.allowance ? desk.allowance.sharesToday().direct : 0,
        agentSortingSaved: desk.agentFirst.savedToday(),
        fallback: desk.agentFirst.fallbackSummary(),
        metrics: desk.agentFirst.metrics(),
      } : {}),
      ...(isPerson && desk.labels ? { localLabels: desk.labels.statusSummary() } : {}),
      ...(jobs ? { sortingJobs: jobs } : {}),
      ...(isPerson && desk.overrides ? {
        goals: {
          count: desk.overrides.activeGoals().length,
          proposals: desk.pendingGoalProposalsCount?.() || 0,
        },
        overrides: {
          revisionCount: desk.overrides.state().revisionCount,
          proposals: desk.pendingOverrideProposalsCount?.() || 0,
          hasErrors: Object.values(desk.overrides.state().errors).some(Boolean),
        },
      } : {}),
      // Without this a browser measures nothing.
      ...(desk.learning.isLearningOff()
        ? {}
        : desk.learning.isLearningPaused()
          ? { learningPause: { until: data.learningPause.until } }
          : { measure: { generation: data.visitGeneration, idleSeconds: desk.weights.visit.idleSeconds, seenShare: desk.weights.visit.seenShare, seenSeconds: desk.weights.visit.seenSeconds } }),
    };
    const as = (state, message) => ({ ...base, state, message });
    if (!ai) return as('none', 'Counterphase needs an AI. Choose one in Settings.');
    if (!ai.supported) return as('unsupported', `${ai.label} is saved as your choice, but Counterphase can't use it. Choose another AI in Settings.`);
    if (data.mode === 'off') return as('off', `${ai.label} is switched off. Summaries that were already made stay.`);
    if (desk.calls.isSent()) return as('working', `${ai.label} is reading…`);
    const pause = desk.limits.pauseOf();
    if (pause) {
      const when = pause.until === null ? '' : ` It goes on at ${clock(pause.until)}.`;
      const said = `${when ? pause.message.replace(' Counterphase tries again later.', '') : pause.message}${when}`;
      const reason = pause.reason || classifyAiPauseReason(null, pause.message);
      // One short break needs no words on the page. The second time in a row something is wrong.
      const isLong = pause.until === null || pause.until - now() > SHORT_PAUSE_MS || neverWorked(ai);
      return { ...as(pause.until === null ? 'attention' : 'paused', said), reason, resumesAt: pause.until, ...(pause.usagePause ? { usagePause: pause.usagePause } : {}), ...(isLong && reason !== 'usage_pause' ? { notice: said } : {}) };
    }
    const [main] = desk.limits.candidates();
    if (ai.key !== main.key) {
      const mainPause = desk.limits.blockedBy(main);
      const reason = mainPause ? (mainPause.reason || classifyAiPauseReason(null, mainPause.message)) : 'other';
      return {
        ...as('ready', `${ai.label} helps out. ${mainPause?.message || `${main.label} can't be used.`}`),
        helpsFor: main.label,
        backupReason: reason,
        resumesAt: mainPause?.until ?? null,
      };
    }
    if (data.mode === 'open') return as('ready', `${ai.label} summarises an item when you open it, and does nothing in the background.`);
    const allowanceLimit = desk.allowance ? desk.allowance.limit() : null;
    const allowanceExhausted = desk.allowance
      // The first backlog's sorting is kept out of the daily total.
      ? (allowanceLimit !== null && desk.allowance.usedToday() >= allowanceLimit && !desk.allowance.isExempt(ai, 'read'))
      : Boolean(desk.agentFirst?.isOverBudget());
    if (desk.waiting && allowanceExhausted) return as('limit', DAILY_LIMIT_MESSAGE);
    if (desk.waiting && desk.isResting) return as('ready', `${ai.label} has read enough for now. The rest of today's limit is kept for items that arrive later.`);
    return as('ready', `${ai.label} reads what could be on your front page, and summarises other items when you open them.`);
  };
}
