/**
 * Reads a line of the person with the AI, when the plain words on this computer were not enough. Only for a calendar that
 * is open to AI. The answer is only filled in on the page: the person adds it, or not.
 */
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import { readCivil, readRepeat, readZone } from './wanted.mjs';
import { namedZone } from './time-zones.mjs';

const MAX_TEXT = 300;
const text = (description) => ({ type: 'string', description });

const SYSTEM = `You read one line that a person typed for their calendar, and say which event or reminder they mean.
Answer with JSON only: {"title": "", "day": "YYYY-MM-DD", "time": "HH:MM", "end_day": "YYYY-MM-DD", "end_time": "HH:MM", "place": "", "repeat": ""}.
Leave a value empty when the line does not say it. The title is in the words of the person, without the day, the time and the place.
"repeat" is an iCalendar rule such as FREQ=WEEKLY;BYDAY=MO, or empty. Never make anything up.`;
const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['title', 'day', 'time', 'end_day', 'end_time', 'place', 'repeat'],
  properties: { title: text('What it is'), day: text('YYYY-MM-DD or empty'), time: text('HH:MM or empty'), end_day: text('YYYY-MM-DD or empty'), end_time: text('HH:MM or empty'), place: text('Where, or empty'), repeat: text('iCalendar rule, or empty') },
};

const unclear = () => new CounterphaseError('Counterphase couldn’t find a date or time. Enter the date and time yourself.', 'conflict');

/**
 * @param {{ askAi: Function, now: () => number, homeOfNew: (id?: string) => { id: string, account: string, name: string }, isOpen: (account: string) => boolean }} options
 */
export function createReader({ askAi, now, homeOfNew, isOpen }) {
  /** @param {any} body @returns {Promise<import('../../../src/places/calendar/plainWords.js').Meaning & { by: string }>} */
  return async function understand(body) {
    const line = typeof body?.text === 'string' ? cleanLine(body.text, MAX_TEXT) : '';
    if (!line) throw new CounterphaseError('Type what it is first.', 'invalid_request');
    const calendar = homeOfNew(body.calendar);
    if (!isOpen(calendar.account)) throw new CounterphaseError(`“${calendar.name}” is private for AI, so the AI does not read this. Fill it in yourself.`, 'conflict');
    const today = new Date(namedZone(readZone(body.zone)).toCivil(now()));
    const day = today.toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'long' });
    const { text: answer, by } = await askAi('event', {
      ids: [], systemPrompt: SYSTEM, schema: SCHEMA, prompt: `It is now ${day} ${today.toISOString().slice(0, 16).replace('T', ', ')}.\nThe line: ${JSON.stringify(line)}`,
    }, { isAsked: true });
    return { ...readAnswer(answer), by };
  };
}

/** An answer is text of a model, so every value is checked like one that a person typed. */
export function readAnswer(answer) {
  let found;
  try {
    found = JSON.parse(/\{[\s\S]*\}/.exec(answer)?.[0] || '');
  } catch {
    throw unclear();
  }
  const day = (value) => attempt(() => new Date(readCivil(value, { isDay: true })).toISOString().slice(0, 10));
  const time = (value) => attempt(() => new Date(readCivil(`2026-01-01T${value}`, { isDay: false })).toISOString().slice(11, 16));
  const title = cleanLine(typeof found.title === 'string' ? found.title : '', MAX_TEXT);
  const start = day(found.day);
  if (!title || !start) throw unclear();
  const at = time(found.time);
  const place = cleanLine(typeof found.place === 'string' ? found.place : '', MAX_TEXT);
  let endDay = day(found.end_day) || start;
  let endTime = at ? time(found.end_time) : null;
  if (at && !endTime) endTime = new Date(Date.parse(`${start}T${at}:00Z`) + 3_600_000).toISOString().slice(11, 16);
  if (endDay < start) endDay = start;
  if (at && `${endDay}${endTime}` < `${start}${at}`) endDay = new Date(Date.parse(`${endDay}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return {
    kind: at || endDay > start ? 'event' : 'reminder', title, day: start, time: at, repeat: attempt(() => readRepeat(found.repeat)), isSure: true,
    ...(at || endDay > start ? { endDay } : {}), ...(endTime ? { endTime } : {}), ...(place ? { place } : {}),
  };
}

function attempt(read) {
  try {
    return read();
  } catch {
    return null;
  }
}
