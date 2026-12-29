/** Days as `2026-12-14`, without a clock or a zone, so that no change of the clocks can move them. */
const DAY_MS = 86_400_000;

const dateOf = (day) => new Date(`${day}T00:00:00Z`);
const toDay = (at) => new Date(at).toISOString().slice(0, 10);
const two = (number) => String(number).padStart(2, '0');

export const addDays = (day, count) => toDay(dateOf(day).getTime() + count * DAY_MS);
export const daysBetween = (from, to) => Math.round((dateOf(to).getTime() - dateOf(from).getTime()) / DAY_MS);
/** 0 is Sunday. */
export const weekdayOf = (day) => dateOf(day).getUTCDay();
export const daysFrom = (day, count) => Array.from({ length: count }, (_, index) => addDays(day, index));
export const firstOfMonth = (day) => `${day.slice(0, 7)}-01`;
export const addMonths = (day, count) => {
  const date = dateOf(firstOfMonth(day));
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + count + 1, 0)).getUTCDate();
  return toDay(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + count, Math.min(last, Number(day.slice(8)))));
};
/** @param {string} day @param {number} first   The weekday that a week starts on */
export const startOfWeek = (day, first) => addDays(day, -((weekdayOf(day) - first + 7) % 7));
/** Whole weeks that hold this month. */
export function weeksOfMonth(day, first) {
  const start = startOfWeek(firstOfMonth(day), first);
  const end = addDays(addMonths(firstOfMonth(day), 1), -1);
  return daysFrom(start, Math.ceil((daysBetween(start, end) + 1) / 7) * 7);
}

/** The day and the minute on the clock of this browser. */
export function civil(at) {
  const date = new Date(at);
  return { day: `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`, minute: date.getHours() * 60 + date.getMinutes() };
}
/** The moment that a day starts here. */
export const momentOf = (day, minute = 0) => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8)), 0, minute).getTime();

export const clockOf = (minute) => `${two(Math.floor(minute / 60) % 24)}:${two(minute % 60)}`;
export const minuteOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
export const named = (day, options) => dateOf(day).toLocaleDateString('en-GB', { timeZone: 'UTC', ...options });
export const longDay = (day) => named(day, { weekday: 'long', day: 'numeric', month: 'long' });

/** "Today", "Tomorrow", a weekday of this week, or the date. */
export function shortDay(day, today) {
  const days = daysBetween(today, day);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  if (days > 1 && days < 7) return named(day, { weekday: 'long' });
  return named(day, { weekday: 'short', day: 'numeric', month: 'short', ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });
}

/** What the person chose, or the custom of the country of this browser. */
export function firstWeekday(choice, locale = globalThis.navigator?.language || 'en-GB') {
  if (choice === 'monday') return 1;
  if (choice === 'sunday') return 0;
  try {
    const info = new Intl.Locale(locale);
    return (info.getWeekInfo?.() || info.weekInfo).firstDay % 7;
  } catch {
    return 1;
  }
}
