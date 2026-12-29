/** When a reminder is due, and what comes after it. Days and times are written as a person says them, with the zone of then. */
import { occurrences, parseRule } from '../calendar/recurrence.mjs';
import { namedZone } from '../calendar/time-zones.mjs';

const DAY_MS = 86_400_000;

/**
 * @typedef {{ day: string, time?: string, zone?: string }} When   Without `time` it is for the whole day, wherever the person is.
 * @typedef {{
 *   id: string, title: string, note?: string, list: string, when?: When, first?: string, later?: When, repeat?: string, items?: string[],
 *   createdAt: number, changedAt: number, doneAt?: number, of?: string,
 * }} Reminder   `later` is what the person put it off to. `first` is the first day of one that repeats. `of` is the repeating reminder that this one was ticked off from
 */

const civilOf = ({ day, time }) => Date.parse(`${day}T${time || '00:00'}:00Z`);
export const dayAt = (at, zone) => new Date(namedZone(zone).toCivil(at)).toISOString().slice(0, 10);

/** @param {Reminder} reminder @returns {When | undefined} */
export const whenOf = ({ later, when }) => later || when;

/** The moment, or null for one without a day. @param {When | undefined} when @param {string} here   The zone that the person is in */
export function dueAt(when, here) {
  return when ? namedZone((when.time && when.zone) || here).toUtc(civilOf(when)) : null;
}

/** One for a whole day is late from the next day. @param {When | undefined} when */
export function isOverdue(when, at, here) {
  if (!when) return false;
  return when.time ? dueAt(when, here) < at : when.day < dayAt(at, here);
}

/**
 * The next time of a repeating reminder after it was ticked off: after this one, and never one that is already past.
 * It counts from the first time, so that "ten times" and "the 31st" keep their meaning.
 * @param {Reminder} reminder @returns {When | null}   Null when it was the last
 */
export function nextWhen({ when, first, repeat }, at, here) {
  const rule = repeat && parseRule(repeat);
  if (!rule || !when) return null;
  const { toUtc } = namedZone((when.time && when.zone) || here);
  const today = civilOf({ day: dayAt(at, here) });
  const range = { from: civilOf(when) + 1, to: Math.max(civilOf(when), today) + 9 * 366 * DAY_MS, budget: { left: 200_000 }, toUtc };
  for (const civil of occurrences(civilOf({ ...when, day: first || when.day }), rule, range)) {
    if (when.time ? toUtc(civil) > at : civil >= today) return { ...when, day: new Date(civil).toISOString().slice(0, 10) };
  }
  return null;
}

/** How a line says when it was, or is, due. */
export function describeDue(when, at, here) {
  if (!when) return '';
  const due = dueAt(when, here);
  const [day, today] = [when.time ? dayAt(due, here) : when.day, dayAt(at, here)];
  const days = Math.round((Date.parse(today) - Date.parse(day)) / DAY_MS);
  const clock = when.time ? new Date(due).toLocaleTimeString('en-GB', { timeZone: here, hour: '2-digit', minute: '2-digit' }) : '';
  const name = (options) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...options });
  if (days === 0) return clock ? (due <= at ? `Was due at ${clock}` : `Due at ${clock}`) : 'Due today';
  if (days === 1) return clock ? `Was due yesterday at ${clock}` : 'Was due yesterday';
  if (days > 1) return `Was due on ${days < 7 ? name({ weekday: 'long' }) : name({ day: 'numeric', month: 'long' })}`;
  return days === -1 ? `Due tomorrow${clock ? ` at ${clock}` : ''}` : `Due on ${name({ weekday: 'long', day: 'numeric', month: 'long' })}${clock ? ` at ${clock}` : ''}`;
}
