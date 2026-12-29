/** What the person filled in about an event, checked. Times are on the clock of the zone that the person is in. */
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import { parseRule } from './recurrence.mjs';
import { namedZone } from './time-zones.mjs';

const DAY_MS = 86_400_000;
const MAX_LENGTH_MS = 366 * DAY_MS;
export const ALERTS = Object.freeze([null, 0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10_080]);

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/** `2026-12-14` or `2026-12-14T09:30`, as if it were UTC. A day that does not exist, such as 30 February, is refused. */
export function readCivil(value, { isDay }) {
  const text = String(value ?? '');
  const isRight = isDay ? /^\d{4}-\d\d-\d\d$/.test(text) : /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(text);
  const at = isRight ? Date.parse(isDay ? `${text}T00:00:00Z` : `${text}:00Z`) : NaN;
  if (!Number.isFinite(at) || new Date(at).toISOString().slice(0, text.length) !== text || at < Date.UTC(1970, 0, 1)) throw invalid(isDay ? 'Choose a day that exists.' : 'Choose a day and a time that exist.');
  return at;
}

/** @param {unknown} value */
export function readZone(value) {
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return typeof value === 'string' && value.length < 60 && /^[\w+-]+(?:\/[\w+-]+)*$/.test(value) && namedZone(value) ? value : here;
}

/**
 * @param {any} body @param {{ isNew: boolean }} options   Of an existing event only what is given changes
 * @returns {Partial<import('./ics-edit.mjs').Wanted>}
 */
export function readWanted(body, { isNew }) {
  if (!body || typeof body !== 'object') throw invalid('Say what the event is.');
  const wanted = {};
  if (isNew || body.title !== undefined) {
    wanted.title = cleanLine(body.title, 300);
    if (!wanted.title) throw invalid('Give the event a name.');
  }
  if (body.place !== undefined) wanted.place = cleanLine(body.place, 300);
  if (body.note !== undefined) {
    if (typeof body.note !== 'string' || body.note.length > 8000) throw invalid('That note is too long.');
    wanted.note = body.note.trim();
  }
  if (isNew || body.start !== undefined) {
    const allDay = body.allDay === true;
    const start = readCivil(body.start, { isDay: allDay });
    const end = body.end === undefined ? start + (allDay ? 0 : 3_600_000) : readCivil(body.end, { isDay: allDay });
    if (end < start) throw invalid('The event ends before it starts.');
    if (end - start > MAX_LENGTH_MS) throw invalid('An event can last a year at most.');
    Object.assign(wanted, { allDay, start, end: allDay ? end + DAY_MS : end });
  }
  if (body.alert !== undefined) {
    if (!ALERTS.includes(body.alert)) throw invalid('Choose one of the alerts.');
    wanted.alert = body.alert;
  }
  if (body.repeat !== undefined) wanted.repeat = readRepeat(body.repeat);
  return wanted;
}

/** @param {unknown} value @returns {string | null} */
export function readRepeat(value) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 200 || !/^FREQ=[A-Z0-9=;,-]+$/.test(value) || !parseRule(value)) throw invalid('That way to repeat is not known.');
  return value;
}
