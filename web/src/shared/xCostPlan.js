/**
 * Shared plain-English cost, monthly limit and budget-pacing copy for X through Grok,
 * used identically in Settings and Setup before enabling.
 */

const DAYS_PER_MONTH = 30;

const formatUsd = (amount) => `$${Number(amount || 0).toFixed(2)}`;
const formatLimit = (amount) => {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return '$0';
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
};

function cadenceWords(cyclesPerMonth, daysBetweenRuns) {
  if (cyclesPerMonth >= 55) return 'twice a day';
  if (daysBetweenRuns < 1.5) return 'about once a day';
  if (daysBetweenRuns < 2.5) return 'about once every two days';
  if (daysBetweenRuns <= 10) return `about once every ${Math.round(daysBetweenRuns)} days`;
  if (cyclesPerMonth >= 2) return `about ${cyclesPerMonth} times a month`;
  return 'about once a month';
}

function pacingFromEstimate(estimate, limitUsd) {
  const perCycleUsd = Number(estimate?.perCycleUsd || 0);
  const perMonthUsd = Number(estimate?.perMonthUsd || 0);
  const limit = Number(limitUsd);
  if (!(perCycleUsd > 0) || !Number.isFinite(limit) || limit <= 0) return null;
  if (limit >= perMonthUsd) {
    return { limitUsd: limit, isPaced: false, belowOneCycle: false, cyclesPerMonth: 60, daysBetweenRuns: 0.5 };
  }
  const belowOneCycle = limit < perCycleUsd;
  const cyclesPerMonth = Math.max(1, Math.floor(limit / perCycleUsd));
  const daysBetweenRuns = DAYS_PER_MONTH / cyclesPerMonth;
  return { limitUsd: limit, isPaced: true, belowOneCycle, cyclesPerMonth, daysBetweenRuns };
}

/**
 * Formats what the twice-a-day estimate is, what the monthly limit is, and how Counterphase paces
 * look-ups across the month when the limit is below the full twice-a-day estimate.
 */
export function formatXCostPlan(estimate, limitUsdOverride = null) {
  if (!(estimate?.runsPerDay > 0)) {
    return 'Add people or a topic to see an estimate.';
  }
  const hasPeople = (estimate.batches || 0) > 0;
  const hasTopics = (estimate.topics || 0) > 0;
  const subject = hasPeople && hasTopics
    ? 'Your accounts and topics'
    : hasPeople ? 'Your accounts' : 'Your topics';
  const basis = estimate.isFromRecent
    ? 'based on recent xAI costs'
    : 'estimate, refined once xAI reports actual costs';
  const fullSentence = `${subject} would cost about ${formatUsd(estimate.perMonthUsd)} a month (${formatUsd(estimate.perDayUsd)} a day) at two look-ups a day (${basis}).`;

  const limit = Number.isFinite(Number(limitUsdOverride)) && Number(limitUsdOverride) > 0
    ? Number(limitUsdOverride)
    : Number.isFinite(Number(estimate.limitUsd)) && Number(estimate.limitUsd) > 0
      ? Number(estimate.limitUsd)
      : null;
  if (limit === null) return fullSentence;

  const plan = pacingFromEstimate(estimate, limit);
  const limitLabel = formatLimit(limit);
  const limitSentence = `Your limit is ${limitLabel} a month.`;
  if (!plan || !plan.isPaced) {
    return `${fullSentence} ${limitSentence} With a ${limitLabel} limit Counterphase looks up X twice a day.`;
  }
  if (plan.belowOneCycle) {
    return `${fullSentence} ${limitSentence} One full look-up costs about ${formatUsd(estimate.perCycleUsd)}; raise the limit or follow fewer accounts.`;
  }
  const cadence = cadenceWords(plan.cyclesPerMonth, plan.daysBetweenRuns);
  return `${fullSentence} ${limitSentence} With a ${limitLabel} limit Counterphase looks up X ${cadence} so your budget lasts the month.`;
}

/** Plain-English spent / remaining summary for the current month. */
export function formatXBudgetProgress(budget) {
  if (!budget || !Number.isFinite(Number(budget.limitUsd))) return '';
  const spent = Number(budget.spentUsd || 0);
  const limit = Number(budget.limitUsd || 0);
  const left = Number.isFinite(Number(budget.remainingUsd)) ? Number(budget.remainingUsd) : Math.max(0, limit - spent);
  return `Spent so far this month: ${formatUsd(spent)} · ${formatUsd(left)} left of your ${formatLimit(limit)} limit.`;
}
