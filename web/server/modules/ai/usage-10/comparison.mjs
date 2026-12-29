/** Daily comparison bands for AI usage (Run 10). Pure and content-free: counts and hourly token totals only. */

const LOW_SHARE = 0.75;
const HIGH_SHARE = 1.25;

export const BANDS = Object.freeze(['Low', 'Normal', 'High']);

const isFiniteCount = (value) => Number.isFinite(value) && value >= 0;

function numberCount(value) {
  const number = Number(value ?? 0);
  return Number.isFinite(number) && number >= 0 ? Math.trunc(number) : 0;
}

function configKeyOf(day) {
  if (typeof day?.configKey === 'string' && day.configKey.length > 0) return day.configKey;
  const config = day?.config || {};
  return ['origin', 'role', 'job', 'provider', 'model', 'scope', 'settingsVersion']
    .map((field) => {
      const value = config[field];
      return value === undefined || value === null ? '' : String(value);
    })
    .join('\u001F');
}

function countsOf(day) {
  const counts = day?.counts || {};
  return {
    automaticRequests: numberCount(counts.automaticRequests),
    limit: counts.limit === null || counts.limit === undefined ? null : numberCount(counts.limit),
    tokensReported: numberCount(counts.tokensReported),
    unreportedRequests: numberCount(counts.unreportedRequests),
  };
}

function isCompleteDay(day) {
  return Boolean(day) && day.complete !== false && day.missing !== true;
}

/** Sums the first `hours` hourly token buckets, or `null` when any hour in the window is missing. */
function windowTotal(day, hours) {
  const hourly = Array.isArray(day?.hourlyTokens) ? day.hourlyTokens : [];
  let sum = 0;
  for (let hour = 0; hour < hours; hour += 1) {
    if (!isFiniteCount(hourly[hour])) return null;
    sum += hourly[hour];
  }
  return sum;
}

export function bandOf(ratio) {
  if (!Number.isFinite(ratio) || ratio < 0) return null;
  if (ratio < LOW_SHARE) return 'Low';
  if (ratio <= HIGH_SHARE) return 'Normal';
  return 'High';
}

/**
 * @param {{ today: any, baselineDays?: any[], elapsedHours?: number }} options
 * @returns {{ mode: 'band' | 'counts', reason?: string, band?: 'Low' | 'Normal' | 'High', ratio?: number,
 *   baselineMean?: number, todayWindow?: number, elapsedHours?: number, counts: any }}
 */
export function compareDailyUsage({ today, baselineDays = [], elapsedHours = 0 }) {
  const counts = countsOf(today);
  const key = configKeyOf(today);
  const baseline = baselineDays.filter((day) => configKeyOf(day) === key).slice(-7);

  if (baseline.length < 7) return { mode: 'counts', reason: 'insufficient-history', counts };
  if (baseline.some((day) => !isCompleteDay(day))) return { mode: 'counts', reason: 'missing-data', counts };
  if (baseline.some((day) => !isFiniteCount(countsOf(day).tokensReported))) {
    return { mode: 'counts', reason: 'missing-data', counts };
  }

  if (isCompleteDay(today)) {
    const baselineMean = baseline.reduce((sum, day) => sum + countsOf(day).tokensReported, 0) / baseline.length;
    if (!isFiniteCount(baselineMean) || baselineMean === 0) return { mode: 'counts', reason: 'zero-baseline', counts };
    const ratio = counts.tokensReported / baselineMean;
    return { mode: 'band', band: bandOf(ratio), ratio, baselineMean, counts };
  }

  if (!Number.isInteger(elapsedHours) || elapsedHours <= 0) {
    return { mode: 'counts', reason: 'elapsed-hours-zero', counts };
  }

  const baselineWindows = baseline.map((day) => windowTotal(day, elapsedHours));
  if (baselineWindows.some((value) => value === null)) return { mode: 'counts', reason: 'missing-data', counts };
  const baselineMean = baselineWindows.reduce((sum, value) => sum + value, 0) / baselineWindows.length;
  if (baselineMean === 0) return { mode: 'counts', reason: 'zero-baseline', counts };

  const todayWindow = windowTotal(today, elapsedHours);
  if (todayWindow === null) return { mode: 'counts', reason: 'missing-data', counts };

  const ratio = todayWindow / baselineMean;
  return { mode: 'band', band: bandOf(ratio), ratio, baselineMean, todayWindow, elapsedHours, counts };
}

export { HIGH_SHARE, LOW_SHARE };
