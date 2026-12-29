/** The day of the person. It starts at four in the morning, so that a late evening belongs to the day before. */
import { algorithm } from './algorithm.mjs';

const MAX_ZONE_CHARS = 64;

/**
 * @param {number} at
 * @param {string} [timeZone]   Of the browser. Without it, that of this computer
 * @returns {string}   For example 2026-12-13
 */
export function dayOf(at, timeZone) {
  // From what the clock shows and not by subtracting hours, so that it also holds when the clocks change.
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric' }).formatToParts(at);
  const { year, month, day, hour } = Object.fromEntries(parts.map(({ type, value }) => [type, Number(value)]));
  return new Date(Date.UTC(year, month - 1, hour < algorithm().edition.dayStartsHour ? day - 1 : day)).toISOString().slice(0, 10);
}

/** A name that a browser sent, or undefined when this computer does not know it. @param {unknown} name */
export function readTimeZone(name) {
  if (typeof name !== 'string' || !name || name.length > MAX_ZONE_CHARS) return undefined;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}
