/**
 * An event or a reminder that an agent suggests. Text that an agent has read can talk it into anything, so a suggestion
 * only waits. It is in no calendar, gives no notice and reaches no AI until the person has seen it and said yes.
 */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { looksLikeSecret } from '../../secrets-guard.mjs';
import { cleanLine } from '../../text.mjs';
import { readCivil } from '../calendar/wanted.mjs';

export const MAX_WAITING = 5;
const PER_HOUR = 10;
const HOUR_MS = 3_600_000;
const AGE_MS = 7 * 24 * HOUR_MS;
const FIELDS = ['title', 'day', 'time', 'end', 'place'];

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/** @typedef {{ id: string, at: number, by: string, declined?: true, suggested: { title: string, day?: string, time?: string, end?: string, place?: string } }} Suggestion */

/** @param {{ book: ReturnType<typeof import('./book.mjs').openReminders>, now: () => number }} options */
export function createSuggestions({ book, now }) {
  const asked = [];
  const current = () => book.suggestions().filter(({ at }) => now() - at < AGE_MS);
  const waiting = () => current().filter(({ declined }) => !declined).sort((a, b) => a.at - b.at);
  const save = (list) => book.setSuggestions(Object.fromEntries(list.slice(-100).map((one) => [one.id, one])));
  const keyOf = ({ title, day, time }) => `${title.toLowerCase()} ${day || ''} ${time || ''}`;

  function read(body) {
    if (!body || Object.keys(body).some((name) => !FIELDS.includes(name)) || FIELDS.some((name) => body[name] !== undefined && (typeof body[name] !== 'string' || body[name].length > 300))) {
      throw invalid('Give a title, and if needed a day, a time, an end time and a place.');
    }
    const title = cleanLine(body.title, 200);
    const place = cleanLine(body.place, 200);
    if (!title) throw invalid('Give a title.');
    if (/:\/\/|www\.|[<>]/i.test(`${title} ${place}`) || looksLikeSecret(title) || looksLikeSecret(place)) throw invalid('Give plain words, without links.');
    if (body.time && !body.day) throw invalid('Give the day as well.');
    if (body.end && !body.time) throw invalid('Give the time that it starts as well.');
    if (body.day) readCivil(body.day, { isDay: true });
    for (const time of [body.time, body.end]) if (time) readCivil(`${body.day}T${time}`, { isDay: false });
    return { title, ...(body.day ? { day: body.day } : {}), ...(body.time ? { time: body.time } : {}), ...(body.end ? { end: body.end } : {}), ...(place ? { place } : {}) };
  }

  return {
    waiting,
    /** @param {any} body @param {string} by */
    add(body, by) {
      const suggested = read(body);
      const at = now();
      while (asked.length && asked[0] <= at - HOUR_MS) asked.shift();
      if (asked.length >= PER_HOUR) throw new CounterphaseError(`An agent can suggest ${PER_HOUR} events and reminders an hour, and that limit is reached.`, 'conflict');
      asked.push(at);
      const known = current().find((one) => keyOf(one.suggested) === keyOf(suggested));
      if (known) throw invalid(known.declined ? 'The person chose “Not now” for that one.' : 'That is already suggested and waits for the person.');
      if (waiting().length >= MAX_WAITING) throw invalid(`${MAX_WAITING} suggestions already wait for the person. They have to answer those first.`);
      const suggestion = { id: `suggestion-${crypto.randomBytes(8).toString('hex')}`, at, by, suggested };
      save([...current(), suggestion]);
      return suggestion;
    },
    /** The page makes the event or reminder itself, as the person wants it, and then takes the suggestion away. */
    answer(id, isWanted) {
      if (!waiting().some((one) => one.id === id)) throw new CounterphaseError('That suggestion is no longer there.', 'conflict');
      save(isWanted ? current().filter((one) => one.id !== id) : current().map((one) => (one.id === id ? { ...one, declined: true } : one)));
    },
  };
}
