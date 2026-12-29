/** What clients can ask of this feature. */
import { isSubscriptionPausePercent } from '../../../src/shared/subscriptionUsage.js';
import { CounterphaseError } from '../../errors.mjs';
import { isDailyCallBudget } from './agent-first.mjs';
import { MAX_REFILL_COUNT } from './for-you-refill.mjs';
import { readTimeZone } from './day.mjs';
import { publicGoalsForPrompt } from './goals.mjs';
import { listEditions } from './left-out.mjs';
import { isDailyItems, isExplorePlaces, MODES } from './limits.mjs';
import { SUMMARY_PRIORITY_LIMIT } from '../../../src/shared/feed-decision.js';
import { MAX_NEARBY_SUMMARIES, MAX_VISIBLE_SUMMARIES } from './item-summaries.mjs';
import { MAX_SOURCES } from './source-week.mjs';
import { markBrowserActive } from '../../idle.mjs';
import { translationRoute } from './translate.mjs';
import { isUsageLevel, legacyBudgetOf, migrateUsageLevel, normalizeUsageLevel } from './usage-level.mjs';

const MAX_SEEN = 200;
const MAX_WEEK_IDS = 2000;
const MAX_LEARNING_PAUSE_MS = 366 * 86_400_000;

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** @param {import('./index.mjs').Desk} desk @returns {import('../../contract.mjs').Route[]} */
export function createRoutes(desk) {
  const { store, now, data, readConfig } = desk;

  const answer = (door) => ({
    body: { ok: true, status: desk.status(door), learnt: desk.lessons.list(), failed: Object.values(data.results).filter(({ state }) => state === 'failed').length },
  });

  return [
    translationRoute(desk),
    {
      method: 'POST',
      path: '/api/ai/setup-probe',
      door: 'person',
      async handle({ body }) {
        if (!['claude', 'codex'].includes(body?.host)) throw new CounterphaseError('Choose a supported setup host.', 'invalid_request');
        const provider = desk.describe({ type: 'cli', cli: body.host, model: 'default' });
        let verified = false;
        try {
          if (!provider?.supported || desk.limits.blockedBy(provider)) return { body: { ok: true, verified } };
          const result = await desk.send('setupProbe', provider, {
            ids: [],
            origin: 'automatic',
            systemPrompt: 'Reply with exactly COUNTERPHASE_READY.',
            prompt: 'Reply with exactly COUNTERPHASE_READY.',
            signal: AbortSignal.timeout(30_000),
            timeoutMs: 30_000,
          });
          verified = result.text.trim() === 'COUNTERPHASE_READY';
        } catch {
          // Provider output can contain account details. Return only the outcome.
        }
        return { body: { ok: true, verified } };
      },
    },
    {
      // A detailed note about one item, for the person only. Asked again while it is written.
      method: 'POST',
      path: '/api/ai/note',
      door: 'person',
      handle({ body, door }) {
        if (!isRecord(body)) throw new CounterphaseError('That request is not valid.', 'invalid_request');
        return { body: { ok: true, ...desk.itemNotes.request({ id: body.id, door, retry: body.retry === true, fromTranscript: body.fromTranscript === true }) } };
      },
    },
    {
      // It spends the person's AI allowance, so only the person asks: from the page, a phone or a transcript of theirs.
      method: 'POST',
      path: '/api/ai/summary',
      door: 'person',
      async handle({ body, door, by }) {
        if (!isRecord(body) || typeof body.viewer !== 'string' || !/^[\w-]{8,64}$/.test(body.viewer)) throw new CounterphaseError('That request is not valid.', 'invalid_request');
        if (body.itemSummary === true) {
          if (by !== 'person' || door.name !== 'person') throw new CounterphaseError('Only the person can request an item summary.', 'not_allowed');
          if (body.id !== null && (typeof body.id !== 'string' || body.id.length > 500)) throw new CounterphaseError('That request is not valid.', 'invalid_request');
          const result = desk.itemSummaries.request({ id: body.id, viewer: body.viewer, door, detail: body.detail === true, retry: body.retry === true, fromTranscript: body.fromTranscript === true, automatic: body.automatic === true });
          return { body: { ok: true, ...result } };
        }
        return { body: { ok: true, ...desk.results.summarise({ id: body.id, viewer: body.viewer, door }) } };
      },
    },
    {
      method: 'POST',
      path: '/api/ai/visible-summaries',
      door: 'person',
      async handle({ body }) {
        const nearby = body?.nearby ?? [];
        const priority = body?.priority ?? [];
        const valid = (ids, max) => Array.isArray(ids) && ids.length <= max
          && ids.every(id => typeof id === 'string' && id && id.length <= 500);
        if (!isRecord(body) || typeof body.viewer !== 'string' || !/^[\w-]{8,64}$/.test(body.viewer) || typeof body.idle !== 'boolean'
          || !valid(body.ids, MAX_VISIBLE_SUMMARIES) || !valid(nearby, MAX_NEARBY_SUMMARIES) || !valid(priority, SUMMARY_PRIORITY_LIMIT)) {
          throw new CounterphaseError('That request is not valid.', 'invalid_request');
        }
        if (!body.idle) markBrowserActive();
        desk.itemSummaries.reportView({
          viewer: body.viewer, ids: [...new Set(body.ids)], priority: [...new Set(priority)], nearby: [...new Set(nearby)], idle: body.idle,
        });
        return { body: { ok: true } };
      },
    },
    {
      // Catch up is on screen: its favourites and the items of their week. See source-week.mjs.
      method: 'POST',
      path: '/api/ai/source-week',
      door: 'person',
      async handle({ body }) {
        const isIds = (ids) => Array.isArray(ids) && ids.length <= MAX_WEEK_IDS && ids.every((id) => typeof id === 'string' && id && id.length <= 500);
        const sources = body?.sources;
        if (!Array.isArray(sources) || sources.length > MAX_SOURCES || !sources.every((source) => isRecord(source)
          && typeof source.key === 'string' && source.key && source.key.length <= 500 && isIds(source.ids) && isIds(source.fresh))) {
          throw new CounterphaseError('That request is not valid.', 'invalid_request');
        }
        return { body: { ok: true, ...desk.sourceWeek.request(sources.map(({ key, ids, fresh }) => ({ key, ids, fresh }))) } };
      },
    },
    {
      // The person opened Ask on a Feed item: its suggestions, or a review at the front of the queue. See calls.mjs.
      method: 'POST',
      path: '/api/ai/asks',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || typeof body.id !== 'string' || body.id.length > 500) throw new CounterphaseError('That request is not valid.', 'invalid_request');
        return { body: { ok: true, ...desk.calls.wantAsks(body.id) } };
      },
    },
    {
      // Show the next front page. Only a person's action or a newly opened page asks for it.
      method: 'POST',
      path: '/api/ai/front-page',
      door: 'agents',
      async handle({ body, by }) {
        // Other programs can change what the next page is made of, but not when it comes.
        if (by === 'agent') throw new CounterphaseError('Only the person can ask for the next page.', 'not_allowed');
        const isValid = isRecord(body) && ['open', 'return', 'new', 'topics'].includes(body.reason)
          && (body.timeZone === undefined || (typeof body.timeZone === 'string' && body.timeZone.length <= 100))
          && (body.seen === undefined || (Array.isArray(body.seen) && body.seen.length <= MAX_SEEN && body.seen.every((id) => typeof id === 'string')));
        if (!isValid) throw new CounterphaseError('That request is not valid.', 'invalid_request');
        const active = desk.briefSignal?.();
        const disabled = { body: { ok: true, id: null } };
        if (active?.aborted) return disabled;
        await desk.changes.readFeeds();
        if (active?.aborted) return disabled;
        const before = data.page;
        const timeZone = readTimeZone(body.timeZone);
        if (timeZone) store.setBriefTimeZone?.(timeZone);
        const canCurateWithAgent = data.mode === 'background'
          && !desk.calls.isSent()
          && Boolean(desk.limits.provider('brief')?.supported)
          && Boolean(desk.ask);
        const curateCtx = canCurateWithAgent
          ? {
            active,
            askAi: desk.ask,
            agentFirst: desk.agentFirst,
            door: desk.items,
            store,
            interests: desk.topics.interests,
            less: desk.topics.less,
            goals: publicGoalsForPrompt(desk.overrides?.activeGoals?.() || [], { door: desk.items }),
            habits: !desk.learning.isLearningOff()
              ? desk.lessons.habits({ isPublicSource: (sourceKey) => !/^(?:mail|calendar|social|note):/i.test(String(sourceKey || '')) && desk.items.seesSource(sourceKey) })
              : null,
          }
          : null;
        await desk.frontPage.renewWithAgent(
          desk.order.listEntries({ isChoosing: true }),
          { reason: body.reason, from: body.from, timeZone, by: by === 'ask' ? 'ask' : 'person' },
          curateCtx,
        );
        if (active?.aborted) return disabled;
        if (body.seen && by === 'person' && body.reason === 'new' && before && before !== data.page) desk.visits.recordPassed(body.seen, before);
        await desk.saved.save();
        store.touch();
        desk.calls.wake();
        // Someone came back to a page that another browser already replaced. It only makes way when its own time is up.
        const held = body.reason === 'return' && before && body.from !== before.id && listEditions(data.checks).find(({ id }) => id === body.from);
        const isStaying = Boolean(held) && !desk.frontPage.isOld(held, timeZone);
        return { body: { ok: true, id: isStaying ? body.from : data.page?.id || null } };
      },
    },
    {
      method: 'GET',
      path: '/api/ai/status',
      door: 'agents',
      async handle({ door }) {
        desk.config = await readConfig();
        return answer(door);
      },
    },
    {
      method: 'POST',
      path: '/api/ai/settings',
      door: 'person',
      async handle({ body }) {
        const isValid = isRecord(body) && Object.keys(body).length && Object.entries(body).every(([key, value]) =>
          (key === 'mode' && MODES.includes(value))
          || (['dailyItems', 'dailyOpened'].includes(key) && isDailyItems(value))
          || (key === 'agentSortingBudget' && isDailyCallBudget(value))
          || (key === 'usageLevel' && isUsageLevel(value))
          || (key === 'localUnlimitedDefault' && value === true && body.usageLevel?.preset === 'unlimited')
          || (['longerStoryEvidence', 'replacesSeen'].includes(key) && typeof value === 'boolean')
          || (key === 'experienceLimit' && [null, 0, 8, 24, 48, 72].includes(value))
          || (key === 'subscriptionPausePercent' && isSubscriptionPausePercent(value))
          || (key === 'explorePlaces' && isExplorePlaces(value)));
        if (!isValid) throw new CounterphaseError('Check the setting and try again.', 'invalid_request');
        Object.assign(data, body);
        if (body.experienceLimit !== undefined) {
          data.experienceLimitChosen = body.experienceLimit !== null;
          data.experienceLimit = body.experienceLimit ?? 0;
        }
        if (body.subscriptionPausePercent !== undefined) {
          data.subscriptionPauseChosen = true;
        }
        if (body.usageLevel !== undefined || body.agentSortingBudget !== undefined) {
          data.localUnlimitedDefault = body.localUnlimitedDefault === true;
        }
        if (body.longerStoryEvidence === false) {
          for (const result of Object.values(data.results)) {
            if (result.storySelection?.extended) delete result.storySelection;
          }
        }
        if (body.usageLevel !== undefined) {
          data.usageLevel = normalizeUsageLevel(body.usageLevel);
          data.agentSortingBudget = legacyBudgetOf(data.usageLevel);
        } else if (body.agentSortingBudget !== undefined) {
          data.usageLevel = migrateUsageLevel({ agentSortingBudget: body.agentSortingBudget });
          data.agentSortingBudget = legacyBudgetOf(data.usageLevel);
        }
        if ((body.agentSortingBudget !== undefined || body.usageLevel !== undefined) && desk.agentFirst && !desk.agentFirst.isOverBudget()) {
          for (const area of ['brief', 'feed', 'mail', 'missed', 'trending', 'rules', 'goals']) {
            if (desk.agentFirst.fallbackFor(area)?.reason === 'budget' || desk.agentFirst.fallbackFor(area)?.reason === 'off') {
              desk.agentFirst.clearFallback(area);
            }
          }
        }
        await desk.saved.save();
        store.events.emit('ai-settings-changed');
        store.touch();
        desk.calls.wake();
        return answer(desk.doors.person);
      },
    },
    {
      method: 'POST',
      path: '/api/ai/resort',
      door: 'person',
      async handle() {
        if (data.mode !== 'background' || desk.calls.job().state === 'off') {
          throw new CounterphaseError('Turn on automatic requests in Settings to re-sort.', 'unavailable');
        }
        data.sortGeneration = (data.sortGeneration || 0) + 1;
        await desk.saved.save();
        store.events.emit('ai-retry');
        store.touch();
        desk.calls.wake();
        return { body: { ok: true } };
      },
    },
    {
      // "Sort now": the next round starts at once. Unlike `retry` it lifts nothing, so pauses, limits, pacing and
      // retry times hold. The job as it was tells the page why nothing could start.
      method: 'POST',
      path: '/api/ai/sort-now',
      door: 'person',
      async handle({ body } = {}) {
        if (!['read', 'mail'].includes(body?.scope)) throw new CounterphaseError('Choose Feed or Mail.', 'invalid_request');
        const job = (body.scope === 'mail' ? desk.mailSortingJob() : desk.calls.job()) || null;
        desk.lastRunAt = 0;
        desk.calls.wake();
        store.events.emit('sort-now');
        return { body: { job } };
      },
    },
    {
      // The person asks for this, so items that gave no usable answer may be paid for again.
      method: 'POST',
      path: '/api/ai/retry',
      door: 'person',
      async handle({ body } = {}) {
        const scope = body?.scope === 'brief-tool' ? 'brief' : body?.scope;
        const isSortingScope = !scope || ['read', 'mail', 'brief'].includes(scope);
        let retryCatchUp = false;
        for (const [id, { catchUpFailures, ...result }] of Object.entries(data.results)) {
          if (result.state !== 'failed') continue;
          const { retryAt, retrySize, failedTries, ...retry } = result;
          if (!isSortingScope) continue;
          data.results[id] = { ...retry, at: 0, revision: 0 };
          if (catchUpFailures) retryCatchUp = true;
        }
        if (retryCatchUp) desk.catchUp.start({ force: true, restartScan: true });
        const wasUsagePaused = ['read', 'mail', 'brief'].some((job) => {
          const pause = desk.limits.pauseOf(job);
          return pause?.reason === 'usage_pause' && !pause.usagePause?.exhausted;
        });
        const needsFirstBrief = isSortingScope && Boolean(desk.briefNeedsFirstEdition?.());
        const lifted = desk.limits.retry(scope, { untilFirstBrief: needsFirstBrief });
        desk.allowance?.retry?.({ today: body?.today === true });
        if (!scope || scope === 'feedLabels') desk.feedLabels?.retry?.();
        if (!scope || scope === 'review') {
          desk.agentFirst?.enrich?.retry?.();
          void desk.itemSummaries?.retry();
          void desk.sourceWeek?.retry();
        }
        desk.calls.clearRefusal?.();
        store.events.emit('ai-retry', body?.today || isSortingScope ? undefined : scope);
        desk.lastRunAt = 0;
        await desk.saved.save();
        store.touch();
        desk.calls.wake();
        const message = lifted.untilFirstBrief && wasUsagePaused
          ? 'Pause lifted for Feed, Mail and your first Brief. The pause applies again once your first Brief is ready.'
          : isSortingScope && wasUsagePaused
            ? 'Pause lifted for Feed and Mail sorting.'
            : undefined;
        const reply = answer(desk.doors.person);
        return { ...reply, body: { ...reply.body, ...(lifted.untilFirstBrief ? { lifted: 'first-brief' } : {}), ...(message ? { message } : {}) } };
      },
    },
    {
      method: 'POST',
      path: '/api/ai/learning/reset',
      door: 'person',
      async handle() {
        data.visitGeneration += 1;
        store.markDeleted('learning', 'all');
        data.signals = {};
        data.checks = {};
        data.untaught = [];
        data.taste = {};
        data.learningRow = null;
        desk.labels?.clearAll();
        desk.learning.clearLocalOnly();
        desk.undos.clear();
        desk.learning.relearn();
        await desk.saved.save();
        store.events.emit('learning-reset', {});
        void store.eraseLearnt(['all']);
        store.touch();
        return answer(desk.doors.person);
      },
    },
    {
      // The learning row in Glance: closed for good, or its question was answered.
      method: 'POST',
      path: '/api/ai/learning/row',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || Object.keys(body).length !== 1 || (body.closed !== true && body.asked !== true)) throw new CounterphaseError('That request is not valid.', 'invalid_request');
        data.learningRow = { ...data.learningRow, ...body };
        await desk.saved.save();
        store.touch();
        return answer(desk.doors.person);
      },
    },
    {
      // Nothing is recorded until this time, or until the person goes on. What was learnt before stays.
      method: 'POST',
      path: '/api/ai/learning/pause',
      door: 'person',
      async handle({ body, by }) {
        const until = isRecord(body) ? body.until : undefined;
        if (until !== null && !(Number.isSafeInteger(until) && until > now() && until <= now() + MAX_LEARNING_PAUSE_MS)) {
          throw new CounterphaseError('Choose a time in the coming year.', 'invalid_request');
        }
        data.learningOff = false;
        data.visitGeneration += 1;
        data.learningPause = { until };
        desk.learning.relearn();
        await desk.saved.save();
        store.events.emit('learning-changed', { off: false, paused: true });
        store.touch();
        return answer(desk.doors.person);
      },
    },
    {
      method: 'POST',
      path: '/api/ai/learning/resume',
      door: 'person',
      async handle() {
        data.learningOff = false;
        data.learningPause = null;
        desk.learning.relearn();
        await desk.saved.save();
        store.events.emit('learning-changed', { off: false, paused: false });
        store.touch();
        return answer(desk.doors.person);
      },
    },
    {
      // Off stops learning and removes learned effects everywhere, while keeping explicit rules and topics.
      method: 'POST',
      path: '/api/ai/learning/off',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || typeof body.off !== 'boolean') throw new CounterphaseError('Say whether learning should be off.', 'invalid_request');
        if (body.off && !data.learningOff) data.visitGeneration += 1;
        data.learningOff = body.off;
        if (body.off) {
          data.learningPause = null;
          desk.labels?.onLearningOff();
        }
        desk.learning.relearn();
        await desk.saved.save();
        store.events.emit('learning-changed', { off: data.learningOff, paused: false });
        store.touch();
        return answer(desk.doors.person);
      },
    },
    {
      method: 'POST',
      path: '/api/ai/learning/sync',
      door: 'person',
      async handle({ body }) {
        return { body: desk.sync.recordReports(body) };
      },
    },
    {
      method: 'POST',
      path: '/api/ai/for-you/refill',
      door: 'person',
      async handle({ body }) {
        const payload = body === undefined || body === null ? {} : body;
        const isValid = isRecord(payload)
          && (payload.excludeIds === undefined || (Array.isArray(payload.excludeIds) && payload.excludeIds.length <= MAX_SEEN && payload.excludeIds.every((id) => typeof id === 'string')))
          && (payload.count === undefined || (Number.isInteger(payload.count) && payload.count >= 1 && payload.count <= MAX_REFILL_COUNT));
        if (!isValid) throw new CounterphaseError('That request is not valid.', 'invalid_request');
        const result = await desk.forYouRefill.refill({
          excludeIds: payload.excludeIds,
          count: payload.count,
        });
        return { body: { ok: true, ...result } };
      },
    },
    {
      method: 'GET',
      path: '/api/ai/metrics',
      door: 'person',
      async handle() {
        return { body: { ok: true, ...desk.agentFirst.metrics(), usage: desk.usage.overview() } };
      },
    },
    {
      method: 'GET',
      path: '/api/ai/left-out',
      door: 'person',
      async handle({ query }) {
        return { body: { ok: true, ...desk.missed.leftOut(query.get('edition') ?? undefined) } };
      },
    },
    {
      method: 'POST',
      path: '/api/ai/mattered',
      door: 'person',
      async handle({ body, by }) {
        const isText = (value) => typeof value === 'string' && value.length > 0 && value.length <= 2000;
        const isValid = isRecord(body) && isText(body.id) !== isText(body.url) && [undefined, true, false].includes(body.undo);
        if (!isValid) throw new CounterphaseError('Name one item or its address.', 'invalid_request');
        const result = desk.visits.sayMattered(body);
        await desk.saved.save();
        store.touch();
        return { body: { ok: true, ...result } };
      },
    },
    {
      method: 'POST',
      path: '/api/ai/visit',
      door: 'person',
      async handle({ body }) {
        const hasLearnt = isRecord(body) && Object.hasOwn(body, 'exposed') ? desk.visits.recordExposures(body) : desk.visits.recordVisit(body);
        return { body: { ok: true, ...(hasLearnt ? { learnt: true } : {}) } };
      },
    },
    {
      method: 'POST',
      path: '/api/ai/consumed',
      door: 'agents',
      async handle({ body, by }) {
        if (by === 'person') throw new CounterphaseError('Only an agent can report consumed items from chat.', 'not_allowed');
        if (!isRecord(body)) throw new CounterphaseError('Name one item and how it was finished.', 'invalid_request');
        const result = desk.visits.recordConsumed({ id: body.id, consumed: body.consumed });
        await desk.saved.save();
        store.touch();
        return { body: { ok: true, ...result } };
      },
    },
  ];
}
