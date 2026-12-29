/** Days as the person has them, where they are. A day is text such as 2026-12-14, so summer time changes nothing in it. */
import { dayAt } from '../reminders/due.mjs';

const DAY_MS = 86_400_000;
export { dayAt };

/** @param {string} value */
export const isDay = (value) => /^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00Z`)) && new Date(`${value}T00:00Z`).toISOString().startsWith(value);

/** @param {string} day @param {number} days */
export const addDays = (day, days) => new Date(Date.parse(`${day}T00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
/** The Monday of its week. @param {string} day */
export const mondayOf = (day) => addDays(day, -((new Date(`${day}T00:00Z`).getUTCDay() + 6) % 7));

/**
 * Where a task stands now. What was planned for a day that is over is left over. It never moves by itself.
 * @param {{ span: 'today' | 'week' | 'later', day?: string }} when @param {string} today
 * @returns {'today' | 'left' | 'week' | 'later'}
 */
export function groupOf({ span, day }, today) {
  const monday = mondayOf(today);
  if (span === 'later' || !day) return 'later';
  if (span === 'week') return day === monday ? 'week' : day < monday ? 'left' : 'later';
  if (day === today) return 'today';
  return day < today ? 'left' : day < addDays(monday, 7) ? 'week' : 'later';
}
