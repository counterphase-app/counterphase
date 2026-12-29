/**
 * Monthly money limit for X through Grok.
 *
 * Reserves the estimated cost synchronously and persists it before a request is sent, so:
 * - two concurrent requests cannot slip past the limit;
 * - a restart or crash mid-request cannot lose the spend;
 * - an answer that names no cost keeps the estimate, never zero.
 */

export const DEFAULT_MONTHLY_LIMIT_USD = 15;
export const MIN_MONTHLY_LIMIT_USD = 1;
export const MAX_MONTHLY_LIMIT_USD = 500;
export const WARN_SHARE = 0.8;
export const RUNS_PER_DAY = 2;
export const DAYS_PER_MONTH = 30;
/** Twice a day, with 10 minutes of slack so periodic checks do not drift. */
export const TWICE_DAILY_MS = 12 * 3_600_000 - 10 * 60_000;
const MONTH_MS = DAYS_PER_MONTH * 24 * 3_600_000;
const SLACK_MS = 10 * 60_000;
const MAX_RECENT_COSTS = 12;
const EPS = 1e-9;
const KEPT_MONTHS = 24;
const NOTHING = { spentUsd: 0, runs: 0, estimatedRuns: 0, reportedUsd: 0, reportedRuns: 0 };

export const ESTIMATE_PER_RUN_USD = Object.freeze({
  people: 0.20,
  topic: 0.15,
});

export class BudgetError extends Error {
  /** @param {'limit' | 'invalid'} kind @param {string} message @param {{ resetsAt?: number }} [extra] */
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = 'BudgetError';
    this.kind = kind;
    this.resetsAt = extra.resetsAt ?? null;
  }
}

export const monthKey = (atMs) => new Date(atMs).toISOString().slice(0, 7);

export function nextMonthAt(atMs) {
  const d = new Date(atMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0, 0);
}

export const roundUsd = (amount) => Math.round(Math.max(0, amount) * 10_000) / 10_000;

/**
 * Estimates monthly cost at twice-a-day cadence before switching on (or while running).
 * When `limitUsd` is provided, also computes the deliberate pacing plan that spreads the limit across the month.
 * @param {{ peopleCount?: number, topicCount?: number, recentCosts?: number[], limitUsd?: number }} [input]
 */
export function estimateMonthlyCost({ peopleCount = 0, topicCount = 0, recentCosts = [], limitUsd } = {}) {
  const safePeople = Math.max(0, Math.min(100, Math.trunc(Number(peopleCount) || 0)));
  const safeTopics = Math.max(0, Math.min(12, Math.trunc(Number(topicCount) || 0)));
  const batches = safePeople > 0 ? Math.ceil(safePeople / 20) : 0;
  const runsPerCycle = batches + safeTopics;
  const validRecent = (Array.isArray(recentCosts) ? recentCosts : []).filter((n) => typeof n === 'number' && Number.isFinite(n) && n > 0);
  const avgRecent = validRecent.length ? validRecent.reduce((a, b) => a + b, 0) / validRecent.length : null;
  const perCycleUsd = avgRecent !== null
    ? roundUsd(runsPerCycle * avgRecent)
    : roundUsd(batches * ESTIMATE_PER_RUN_USD.people + safeTopics * ESTIMATE_PER_RUN_USD.topic);
  const perDayUsd = roundUsd(perCycleUsd * RUNS_PER_DAY);
  const perMonthUsd = roundUsd(perDayUsd * DAYS_PER_MONTH);
  const base = {
    batches,
    topics: safeTopics,
    runsPerDay: runsPerCycle * RUNS_PER_DAY,
    perCycleUsd,
    perDayUsd,
    perMonthUsd,
    isFromRecent: avgRecent !== null,
  };
  if (typeof limitUsd === 'number' && Number.isFinite(limitUsd) && limitUsd > 0) {
    return { ...base, ...pacingForEstimate(base, limitUsd) };
  }
  return base;
}

/**
 * Computes how Counterphase paces X look-ups across the 30-day month so a limit lower than the
 * twice-a-day estimate spreads look-ups evenly instead of stopping mid-month.
 */
export function pacingForEstimate(estimate, limitUsd = DEFAULT_MONTHLY_LIMIT_USD) {
  const safeLimit = roundUsd(Math.max(0, Number(limitUsd) || 0));
  if (!(estimate?.perCycleUsd > 0) || safeLimit <= 0) {
    return { limitUsd: safeLimit, isPaced: false, belowOneCycle: false, cyclesPerMonth: 0, daysBetweenRuns: null, intervalMs: TWICE_DAILY_MS };
  }
  if (safeLimit >= estimate.perMonthUsd - EPS) {
    return {
      limitUsd: safeLimit,
      isPaced: false,
      belowOneCycle: false,
      cyclesPerMonth: RUNS_PER_DAY * DAYS_PER_MONTH,
      daysBetweenRuns: 0.5,
      intervalMs: TWICE_DAILY_MS,
    };
  }
  const belowOneCycle = safeLimit < estimate.perCycleUsd - EPS;
  const cyclesPerMonth = Math.max(1, Math.floor((safeLimit + EPS) / estimate.perCycleUsd));
  const daysBetweenRuns = roundUsd(DAYS_PER_MONTH / cyclesPerMonth);
  const intervalMs = Math.max(TWICE_DAILY_MS, Math.round(MONTH_MS / cyclesPerMonth) - SLACK_MS);
  return {
    limitUsd: safeLimit,
    isPaced: true,
    belowOneCycle,
    cyclesPerMonth,
    daysBetweenRuns,
    intervalMs,
  };
}

export function planMonthlyPacing({ peopleCount = 0, topicCount = 0, limitUsd = DEFAULT_MONTHLY_LIMIT_USD, recentCosts = [] } = {}) {
  return estimateMonthlyCost({ peopleCount, topicCount, recentCosts, limitUsd });
}

/**
 * Normalises persisted budget state.
 * @param {any} raw
 * @param {number} atMs
 */
export function normaliseBudgetState(raw, atMs) {
  const number = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0);
  const sumOf = (one) => ({
    spentUsd: roundUsd(number(one?.spentUsd)),
    runs: Math.trunc(number(one?.runs)),
    estimatedRuns: Math.trunc(number(one?.estimatedRuns)),
    reportedUsd: number(one?.reportedUsd),
    reportedRuns: Math.trunc(number(one?.reportedRuns)),
  });
  const isMonth = (key) => /^\d{4}-\d{2}$/.test(key);
  const limitUsd = typeof raw?.limitUsd === 'number' && Number.isFinite(raw.limitUsd) && raw.limitUsd >= MIN_MONTHLY_LIMIT_USD && raw.limitUsd <= MAX_MONTHLY_LIMIT_USD
    ? roundUsd(raw.limitUsd)
    : DEFAULT_MONTHLY_LIMIT_USD;
  const recentCosts = (Array.isArray(raw?.recentCosts) ? raw.recentCosts : [])
    .filter((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)
    .slice(-MAX_RECENT_COSTS);
  return {
    limitUsd,
    month: isMonth(raw?.month) ? raw.month : monthKey(atMs),
    ...sumOf(raw),
    past: Object.fromEntries(Object.entries(raw?.past || {}).filter(([key]) => isMonth(key)).map(([key, one]) => [key, sumOf(one)])),
    recentCosts,
  };
}

/**
 * Creates a concurrency-safe, restart-persistent monthly budget controller.
 * @param {{ state: ReturnType<typeof normaliseBudgetState>, save: () => Promise<void>, now?: () => number }} options
 */
export function createBudget({ state, save, now = Date.now }) {
  let writeChain = Promise.resolve();
  const persist = () => {
    const next = writeChain.then(() => save());
    writeChain = next.catch(() => {});
    return next;
  };

  function roll() {
    const current = monthKey(now());
    if (state.month === current) return;
    // Every month keeps its own sum, so a clock that was wrong for a while gives no second limit.
    const { spentUsd, runs, estimatedRuns, reportedUsd, reportedRuns } = state;
    state.past[state.month] = { spentUsd, runs, estimatedRuns, reportedUsd, reportedRuns };
    Object.assign(state, state.past[current] || NOTHING, { month: current });
    delete state.past[current];
    for (const month of Object.keys(state.past).sort().slice(0, -KEPT_MONTHS)) delete state.past[month];
  }

  function status() {
    roll();
    const limitUsd = state.limitUsd;
    const spentUsd = roundUsd(state.spentUsd);
    const remainingUsd = roundUsd(Math.max(0, limitUsd - spentUsd));
    const share = limitUsd > 0 ? spentUsd / limitUsd : 1;
    const isStopped = limitUsd <= 0 || spentUsd >= limitUsd - EPS;
    const isWarning = !isStopped && share >= WARN_SHARE - EPS;
    return {
      month: state.month,
      limitUsd,
      spentUsd,
      remainingUsd,
      share,
      isWarning,
      isStopped,
      runs: state.runs,
      estimatedRuns: state.estimatedRuns,
      reportedUsd: state.reportedUsd,
      reportedRuns: state.reportedRuns,
      resetsAt: nextMonthAt(now()),
    };
  }

  /** Never less than the dearest look-up of late, so that the last one of a month stays within the limit. */
  const expect = (kind, custom) => Math.max(estimateFor(kind, custom), ...state.recentCosts);

  function canAfford(kind, customEstimateUsd) {
    roll();
    const estimateUsd = expect(kind, customEstimateUsd);
    return state.limitUsd > 0 && state.spentUsd + estimateUsd <= state.limitUsd + EPS;
  }

  /** How many more look-ups of this kind the limit of this month still takes, by what one is expected to cost. */
  function runsLeft(kind) {
    roll();
    return state.limitUsd > 0 ? Math.max(0, Math.floor((state.limitUsd - state.spentUsd + EPS) / expect(kind))) : 0;
  }

  function setLimit(limitUsd) {
    if (typeof limitUsd !== 'number' || !Number.isFinite(limitUsd) || limitUsd < MIN_MONTHLY_LIMIT_USD || limitUsd > MAX_MONTHLY_LIMIT_USD) {
      throw new BudgetError('invalid', `Choose a monthly limit between $${MIN_MONTHLY_LIMIT_USD} and $${MAX_MONTHLY_LIMIT_USD}.`);
    }
    roll();
    state.limitUsd = roundUsd(limitUsd);
    return persist();
  }

  /**
   * Synchronously reserves the estimated cost before any await, then persists before returning.
   * @param {'people' | 'topic'} kind
   * @param {{ estimateUsd?: number }} [options]
   */
  async function reserve(kind, { estimateUsd: customEstimateUsd } = {}) {
    roll();
    const estimateUsd = expect(kind, customEstimateUsd);
    if (state.limitUsd <= 0 || state.spentUsd + estimateUsd > state.limitUsd + EPS) {
      throw new BudgetError('limit', 'Your monthly X limit has been reached. Counterphase will pause X lookups until next month.', { resetsAt: nextMonthAt(now()) });
    }

    const reservedMonth = state.month;
    state.spentUsd = roundUsd(state.spentUsd + estimateUsd);
    state.runs += 1;
    state.estimatedRuns += 1;

    try {
      await persist();
    } catch (err) {
      const sum = state.month === reservedMonth ? state : state.past[reservedMonth];
      if (sum) {
        sum.spentUsd = roundUsd(Math.max(0, sum.spentUsd - estimateUsd));
        sum.runs = Math.max(0, sum.runs - 1);
        sum.estimatedRuns = Math.max(0, sum.estimatedRuns - 1);
      }
      throw err;
    }

    let settled = false;
    return {
      estimateUsd,
      /**
       * Reconciles the reservation once the request finishes.
       * When `actualCostUsd` is missing, null, non-finite or <= 0 (and not `free`), keeps `estimateUsd` — never zero.
       * @param {{ actualCostUsd?: number | null, free?: boolean }} [result]
       */
      async settle({ actualCostUsd = null, free = false } = {}) {
        if (settled) return;
        settled = true;
        roll();
        const sum = state.month === reservedMonth ? state : (state.past[reservedMonth] ??= { ...NOTHING });

        const hasReportedCost = typeof actualCostUsd === 'number' && Number.isFinite(actualCostUsd) && actualCostUsd >= 0;
        if (!free && hasReportedCost) {
          sum.reportedUsd += actualCostUsd;
          sum.reportedRuns += 1;
        }

        if (free) {
          sum.spentUsd = roundUsd(Math.max(0, sum.spentUsd - estimateUsd));
          sum.runs = Math.max(0, sum.runs - 1);
          sum.estimatedRuns = Math.max(0, sum.estimatedRuns - 1);
        } else if (hasReportedCost && actualCostUsd > 0) {
          const actual = roundUsd(actualCostUsd);
          sum.spentUsd = roundUsd(Math.max(0, sum.spentUsd - estimateUsd + actual));
          sum.estimatedRuns = Math.max(0, sum.estimatedRuns - 1);
          state.recentCosts = [...state.recentCosts, actual].slice(-MAX_RECENT_COSTS);
        }
        // Otherwise: answer named no cost -> keep estimateUsd, never zero.
        await persist();
      },
    };
  }

  return { status, canAfford, runsLeft, setLimit, reserve, flush: () => writeChain };
}

function estimateFor(kind, customEstimateUsd) {
  if (typeof customEstimateUsd === 'number' && Number.isFinite(customEstimateUsd) && customEstimateUsd > 0) {
    return roundUsd(customEstimateUsd);
  }
  return ESTIMATE_PER_RUN_USD[kind] ?? ESTIMATE_PER_RUN_USD.people;
}
