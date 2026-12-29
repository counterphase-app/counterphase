/** Repeating events (RFC 5545 RRULE). Works in wall-clock time; see time-zones.mjs. */

const DAY_MS = 86_400_000;
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];
/** Days to look at for one period. */
const WORK = { DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366 };
const KNOWN_PARTS = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'WKST', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'BYSETPOS']);

/**
 * @typedef {Object} Rule
 * @property {string} freq
 * @property {number} interval
 * @property {number} [count]
 * @property {string} [until]         As written. The caller turns it into a time
 * @property {{ day: number, nth: number }[]} days
 * @property {number[]} monthDays
 * @property {number[]} months
 * @property {number[]} positions
 * @property {number} weekStart
 */

/** @returns {Rule | null}  Null for a rule that is broken or uses parts that are not supported */
export function parseRule(text) {
  const parts = Object.create(null);
  for (const piece of text.toUpperCase().split(';').slice(0, 30)) {
    const [name, value] = piece.split('=');
    if (!name.trim()) continue;
    if (!KNOWN_PARTS.has(name.trim()) || !value) return null;
    parts[name.trim()] = value.trim();
  }
  if (!FREQUENCIES.includes(parts.FREQ)) return null;
  const numbers = (name, max) => {
    const list = (parts[name] || '').split(',').filter(Boolean).map(Number);
    return list.length <= 400 && list.every((value) => Number.isInteger(value) && value !== 0 && Math.abs(value) <= max) ? list : null;
  };
  const days = (parts.BYDAY || '').split(',').filter(Boolean).map((entry) => {
    const match = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(entry.trim());
    return match && { day: WEEKDAYS.indexOf(match[2]), nth: Number(match[1] || 0) };
  });
  const rule = {
    freq: parts.FREQ,
    interval: Number(parts.INTERVAL || 1),
    ...(parts.COUNT ? { count: Number(parts.COUNT) } : {}),
    ...(parts.UNTIL ? { until: parts.UNTIL } : {}),
    days,
    monthDays: numbers('BYMONTHDAY', 31),
    months: numbers('BYMONTH', 12),
    positions: numbers('BYSETPOS', 366),
    weekStart: parts.WKST ? WEEKDAYS.indexOf(parts.WKST) : 1,
  };
  const isValid =
    Number.isInteger(rule.interval) && rule.interval > 0 && rule.interval < 10_000 && (rule.count === undefined || (Number.isInteger(rule.count) && rule.count > 0)) &&
    days.length < 400 && days.every(Boolean) && rule.monthDays && rule.months && rule.months.every((month) => month > 0) && rule.positions && rule.weekStart >= 0 &&
    // A numbered weekday only has a meaning within a month or a year.
    (['MONTHLY', 'YEARLY'].includes(rule.freq) || days.every(({ nth }) => nth === 0));
  return isValid ? rule : null;
}

/**
 * Starts between `from` and `to`, in order. The first start always counts.
 *
 * @param {number} start   Wall-clock time
 * @param {Rule} rule
 * @param {{ from: number, to: number, budget: { left: number }, toUtc: (civil: number) => number, untilUtc?: number }} options
 *   `budget` is shared by a whole calendar, so that a hostile rule cannot keep the server busy
 */
export function* occurrences(start, rule, { from, to, budget, toUtc, untilUtc = untilTime(rule, toUtc) }) {
  const midnight = Math.floor(start / DAY_MS) * DAY_MS;
  const timeOfDay = start - midnight;
  const isPast = (time) => time >= to || (untilUtc !== undefined && toUtc(time) > untilUtc);
  let count = 1;
  if (isPast(start)) return;
  if (start >= from) yield start;
  // Without a number of times, years that are long over need no counting.
  const first = rule.count === undefined && from > start ? Math.max(0, Math.floor(periodsBetween(midnight, from, rule) / rule.interval) - 1) : 0;
  for (let index = first; ; index += 1) {
    const { begin, days } = period(midnight, rule, index * rule.interval);
    if (begin >= to) return;
    if ((budget.left -= WORK[rule.freq]) < 0) return;
    for (const day of days) {
      const time = day + timeOfDay;
      if (time <= start) continue;
      if ((rule.count !== undefined && count >= rule.count) || isPast(time)) return;
      count += 1;
      if (time >= from) yield time;
    }
  }
}

function untilTime(rule, toUtc) {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(rule.until || '');
  if (!match) return undefined;
  const [, year, month, day, hour, minute, second, isUtc] = match;
  // A date without a time includes that whole day.
  const civil = hour === undefined
    ? Date.UTC(Number(year), Number(month) - 1, Number(day) + 1) - 1
    : Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
  return isUtc ? civil : toUtc(civil);
}

function periodsBetween(midnight, time, rule) {
  if (rule.freq === 'DAILY') return Math.floor((time - midnight) / DAY_MS);
  if (rule.freq === 'WEEKLY') return Math.floor((time - midnight) / (7 * DAY_MS));
  const [a, b] = [new Date(midnight), new Date(time)];
  const years = b.getUTCFullYear() - a.getUTCFullYear();
  return rule.freq === 'YEARLY' ? years : years * 12 + b.getUTCMonth() - a.getUTCMonth();
}

/** The days of one period, sorted, before anything earlier than the first start is left out. */
function period(midnight, rule, steps) {
  const date = new Date(midnight);
  const [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()];
  const inMonths = (time) => !rule.months.length || rule.months.includes(new Date(time).getUTCMonth() + 1);
  let begin;
  let days;
  if (rule.freq === 'DAILY') {
    begin = midnight + steps * DAY_MS;
    days = [begin].filter((time) => inMonths(time) && matchesMonthDay(time, rule) && (!rule.days.length || rule.days.some((entry) => entry.day === new Date(time).getUTCDay())));
  } else if (rule.freq === 'WEEKLY') {
    begin = midnight - ((date.getUTCDay() - rule.weekStart + 7) % 7) * DAY_MS + steps * 7 * DAY_MS;
    const wanted = rule.days.length ? rule.days.map((entry) => entry.day) : [date.getUTCDay()];
    days = weekDaysFrom(begin, 7).filter((time) => wanted.includes(new Date(time).getUTCDay()) && inMonths(time) && matchesMonthDay(time, rule));
  } else if (rule.freq === 'MONTHLY') {
    begin = Date.UTC(year, month + steps, 1);
    days = inMonths(begin) ? daysOfSpan(begin, Date.UTC(year, month + steps + 1, 1), rule, day) : [];
  } else {
    begin = Date.UTC(year + steps, 0, 1);
    if (rule.days.length && !rule.months.length && !rule.monthDays.length) days = daysOfSpan(begin, Date.UTC(year + steps + 1, 0, 1), rule, day);
    else {
      const months = rule.months.length ? [...new Set(rule.months)].sort((a, b) => a - b) : rule.monthDays.length ? Array.from({ length: 12 }, (_, i) => i + 1) : [month + 1];
      days = months.flatMap((number) => daysOfSpan(Date.UTC(year + steps, number - 1, 1), Date.UTC(year + steps, number, 1), rule, day));
    }
  }
  if (rule.positions.length) {
    days = days.filter((_, index) => rule.positions.includes(index + 1) || rule.positions.includes(index - days.length));
  }
  return { begin, days };
}

const weekDaysFrom = (begin, length) => Array.from({ length }, (_, i) => begin + i * DAY_MS);

/** Days of a month or a year that match. Without any rule, the day of the month of the first start. */
function daysOfSpan(begin, end, rule, startDay) {
  const all = weekDaysFrom(begin, Math.round((end - begin) / DAY_MS));
  if (!rule.days.length && !rule.monthDays.length) return startDay <= all.length ? [all[startDay - 1]] : [];
  const firstDay = new Date(begin).getUTCDay();
  return all.filter((time, index) => {
    if (!matchesMonthDay(time, rule)) return false;
    if (!rule.days.length) return true;
    const weekday = (firstDay + index) % 7;
    const nth = Math.floor(index / 7) + 1;
    const nthFromEnd = -(Math.floor((all.length - 1 - index) / 7) + 1);
    return rule.days.some((entry) => entry.day === weekday && (entry.nth === 0 || entry.nth === nth || entry.nth === nthFromEnd));
  });
}

function matchesMonthDay(time, rule) {
  if (!rule.monthDays.length) return true;
  const date = new Date(time);
  const day = date.getUTCDate();
  const length = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  return rule.monthDays.includes(day) || rule.monthDays.includes(day - length - 1);
}
