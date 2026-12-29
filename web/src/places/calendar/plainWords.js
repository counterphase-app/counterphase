/**
 * Understands one line such as "Dinner with Noor Friday 19:30", on this computer. The page shows at once what it means,
 * so a guess can be seen and changed before anything is kept. Days and times are written as if the clock were UTC.
 *
 * @typedef {{
 *   kind: 'event' | 'reminder', title: string, day: string | null, time: string | null, endDay?: string, endTime?: string,
 *   repeat: string | null, place?: string, isSure: boolean,
 * }} Meaning   `isSure` is false when something in the line looks like a day or a time that was not understood
 */

import { writeSpokenTimes } from './spokenTimes.js';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const NUMBERS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

const WEEKDAY = '(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?)';
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const COUNT = `(\\d{1,3}|${Object.keys(NUMBERS).join('|')})`;
const CLOCK = '(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)?';
/** What can stand around a piece that was understood. */
const START = '(?<![\\p{L}\\p{N}:/.-])';
const END = '(?![\\p{L}\\p{N}:/])';

/**
 * "Tomorrow 9" and "Friday 14" say an hour: it is read as if "at" stood there. Only where the number ends the line or a
 * phrase, so "tomorrow 9 eggs" and "buy 9 eggs tomorrow" keep their number.
 */
const HOUR_AFTER_DAY = new RegExp(`${START}((?:today|tomorrow|tmrw|${WEEKDAY})(?: (?:morning|afternoon|evening|night))?) ([01]?\\d|2[0-3])(?=\\s*$|\\s*[,;.](?!\\d)|\\s+(?:for|with|at)\\b)`, 'giu');

const piece = (source) => new RegExp(`${START}(?:${source})${END}`, 'iu');
const starting = (list, word) => list.findIndex((one) => one.startsWith(word.toLowerCase().slice(0, 3)));
const count = (word) => NUMBERS[word.toLowerCase()] ?? Number(word);
export const toDay = (at) => new Date(at).toISOString().slice(0, 10);
export const toTime = (at) => new Date(at).toISOString().slice(11, 16);
const midnight = (at) => Math.floor(at / DAY_MS) * DAY_MS;

/** A day that exists, or null: 29 February only in some years. */
function dayIn(year, month, day) {
  const at = Date.UTC(year, month, day);
  return new Date(at).getUTCMonth() === month && new Date(at).getUTCDate() === day ? at : null;
}

/** The next time that this date comes, also when that is in four years. */
function nextDate(month, day, year, today) {
  if (year !== undefined) return dayIn(year < 100 ? 2000 + year : year, month, day);
  const from = new Date(today).getUTCFullYear();
  for (let one = from; one <= from + 8; one += 1) {
    const at = dayIn(one, month, day);
    if (at !== null && at >= today) return at;
  }
  return null;
}

/** Minutes after midnight, or null. An hour alone is in the daytime: 7 is seven in the evening, 8 is eight in the morning. */
function minutesOf(hourText, minuteText, half, { isBare = false } = {}) {
  let hour = Number(hourText);
  const minute = Number(minuteText || 0);
  if (minute > 59 || hour > (half ? 12 : 24) || (half && hour < 1)) return null;
  if (half) hour = (hour % 12) + (/^p/i.test(half) ? 12 : 0);
  else if (isBare && hour >= 1 && hour <= 7) hour += 12;
  return hour * 60 + minute <= 1440 ? hour * 60 + minute : null;
}

/** A line that starts like one of these is something to do, whatever else it says. */
const TO_DO = /^(?:please )?(?:remind me|reminder:|remember to|don[’']?t forget|call|ring|phone|renew|buy|pay|order|cancel|send|email|e-mail|return|collect|pick up|take out|water|check|submit|file)(?![\p{L}\p{N}-])/iu;
export const soundsLikeReminder = (text) => TO_DO.test(text.trim()) || /\bremind me\b/i.test(text);

/**
 * The guess for the switch "Event | Reminder", without a model. A thing to do is a reminder. What has a time or lasts
 * some days takes place, so it is an event. A day alone, or nothing at all, is a reminder.
 * @param {string} text @param {Meaning} meaning @returns {'event' | 'reminder'}
 */
export function guessKind(text, meaning) {
  if (soundsLikeReminder(text)) return 'reminder';
  return meaning.time || meaning.endDay || meaning.kind === 'event' ? 'event' : 'reminder';
}

/**
 * A line typed in this browser, read by its clock and its way of writing dates. Every box that takes a sentence reads
 * it through this, so that one sentence means the same everywhere.
 */
export const readLine = (text) => readPlainWords(text, {
  now: Date.now() - new Date().getTimezoneOffset() * 60_000,
  dayFirst: !/^en-US/.test(globalThis.navigator?.language || ''),
});

/**
 * @param {string} text
 * @param {{ now: number, dayFirst?: boolean }} options   `now` is the time on the clock of the person, as if it were UTC.
 *   `dayFirst` reads 3/4 as 3 April
 * @returns {Meaning}
 */
export function readPlainWords(text, { now, dayFirst = true }) {
  const today = midnight(now);
  let rest = ` ${writeSpokenTimes(text.replace(/\s+/g, ' ').trim())} `.replace(HOUR_AFTER_DAY, '$1 at $3');
  /** Takes the first fitting piece out of the line. `read` can refuse it. */
  const take = (source, read) => {
    const found = piece(source).exec(rest);
    if (!found || read(found) === false) return false;
    rest = `${rest.slice(0, found.index)} ${rest.slice(found.index + found[0].length)}`;
    return true;
  };

  const isAsked = take('(?:please )?remind me(?: to| about| of| that)?|reminder:?(?: to)?', () => true);
  let day = null;
  let from = null;
  let to = null;
  let length = null;
  let repeat = null;
  let exact = null;

  const weekdayFrom = (word, isNextWeek) => {
    const wanted = starting(WEEKDAYS, word);
    const ahead = (wanted - new Date(today).getUTCDay() + 7) % 7;
    if (!isNextWeek) return today + ahead * DAY_MS;
    const toMonday = ((8 - new Date(today).getUTCDay()) % 7) || 7;
    return today + (toMonday + ((wanted + 6) % 7)) * DAY_MS;
  };

  // ---- How often ----
  take(`every other ${WEEKDAY}`, ([, word]) => { day = weekdayFrom(word); repeat = `FREQ=WEEKLY;INTERVAL=2;BYDAY=${CODES[starting(WEEKDAYS, word)]}`; })
    || take('every weekday|on weekdays|every working day', () => { repeat = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'; })
    || take(`(?:every|each) ${WEEKDAY}s?(?:(?:,| and|, and) ${WEEKDAY}s?)?`, ([, first, second]) => {
      day = Math.min(...[first, second].filter(Boolean).map((word) => weekdayFrom(word)));
      repeat = `FREQ=WEEKLY;BYDAY=${[first, second].filter(Boolean).map((word) => CODES[starting(WEEKDAYS, word)]).join(',')}`;
    })
    || take('every other (day|week|month|year)', ([, unit]) => { repeat = `${FREQUENCY[unit.toLowerCase()]};INTERVAL=2`; })
    || take(`every ${COUNT} (day|week|month|year)s`, ([, number, unit]) => { repeat = `${FREQUENCY[unit.toLowerCase()]};INTERVAL=${count(number)}`; })
    || take('(?:every|each) (day|week|month|year)|(daily|weekly|monthly|yearly|annually)', ([, unit, word]) => { repeat = FREQUENCY[(unit || word).toLowerCase()]; });

  // ---- Which day ----
  const part = { morning: 540, afternoon: 840, evening: 1140, night: 1200 };
  const partOf = (word) => { from ??= part[word.toLowerCase()]; };
  let isPart = false;
  take(`in ${COUNT} (minute|min|hour|hr)s?`, ([, number, unit]) => { exact = now + count(number) * (/^m/i.test(unit) ? 1 : 60) * MINUTE_MS; })
    || take('in half an hour', () => { exact = now + 30 * MINUTE_MS; })
    || take(`in ${COUNT} (day|week|month)s?`, ([, number, unit]) => {
      const date = new Date(today);
      day = /^m/i.test(unit) ? addMonths(date, count(number)) : today + count(number) * (/^w/i.test(unit) ? 7 : 1) * DAY_MS;
    })
    || take('(?:the )?day after tomorrow', () => { day = today + 2 * DAY_MS; })
    || take('(?:on )?(\\d{4})-(\\d{1,2})-(\\d{1,2})', ([, year, month, date]) => (day = dayIn(Number(year), Number(month) - 1, Number(date))) !== null)
    || take(`(?:on )?(?:${WEEKDAY},? )?(?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH}\\.?(?:,? (\\d{4}))?`, ([, , date, month, year]) => (day = nextDate(starting(MONTHS, month), Number(date), year && Number(year), today)) !== null)
    || take(`(?:on )?(?:${WEEKDAY},? )?${MONTH}\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?`, ([, , month, date, year]) => (day = nextDate(starting(MONTHS, month), Number(date), year && Number(year), today)) !== null)
    || take('(?:on )?(\\d{1,2})/(\\d{1,2})(?:/(\\d{2}|\\d{4}))?', ([, one, two, year]) => {
      const [date, month] = dayFirst ? [one, two] : [two, one];
      return (day = Number(month) <= 12 ? nextDate(Number(month) - 1, Number(date), year && Number(year), today) : null) !== null;
    })
    || take(`(?:on )?the (\\d{1,2})(?:st|nd|rd|th)`, ([, date]) => {
      for (let month = 0; month < 12 && day === null; month += 1) {
        const at = dayIn(new Date(today).getUTCFullYear(), new Date(today).getUTCMonth() + month, Number(date));
        if (at !== null && at >= today) day = at;
      }
      return day !== null;
    });
  if (day === null && exact === null) {
    take('(tonight)|(today|tomorrow|tmrw)(?: (morning|afternoon|evening|night))?', ([, tonight, word, when]) => {
      day = !tonight && /^tom|^tmr/i.test(word) ? today + DAY_MS : today;
      if (tonight || when) { partOf(tonight ? 'evening' : when); isPart = true; }
    })
      || take('this (morning|afternoon|evening)', ([, when]) => { day = today; partOf(when); isPart = true; })
      || take(`(?:on |this )?(next )?${WEEKDAY}(?: (morning|afternoon|evening|night))?`, ([, next, word, when]) => {
        day = weekdayFrom(word, Boolean(next));
        if (when) { partOf(when); isPart = true; }
      })
      || take('next week', () => { day = weekdayFrom('mon', true); })
      || take('next month', () => { day = addMonths(new Date(today), 1); });
  }

  // ---- What time ----
  if (exact === null) {
    const setTimes = (first, last) => { from = first; to = last; isPart = false; };
    const range = ([, h1, m1, half1, h2, m2, half2]) => {
      // "7 to 9pm" says it once for both.
      const last = minutesOf(h2, m2, half2, { isBare: !m2 && !half2 });
      let first = minutesOf(h1, m1, half1 || (half2 && Number(h1) <= Number(h2) ? half2 : undefined), { isBare: !m1 && !half1 && !half2 });
      if (first !== null && last !== null && first > last && !half1 && first - 720 < last && first >= 720 && !m1) first -= 720;
      if (first === null || last === null) return false;
      setTimes(first, last);
      return true;
    };
    take(`from ${CLOCK} ?(?:to|until|till|-|–) ?${CLOCK}`, range)
      || take(`(?:at )?(\\d{1,2})[:.](\\d{2})\\s*(am|pm)? ?(?:to|until|till|-|–) ?${CLOCK}`, range)
      || take(`(?:at )?(\\d{1,2})()\\s*(am|pm)? ?(?:to|until|till|-|–) ?(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm)`, range)
      || take(`(?:at )?(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)`, ([, h, m, half]) => minutesOf(h, m, half) !== null && setTimes(minutesOf(h, m, half), null) !== false)
      || take('(?:at )?([01]?\\d|2[0-4]):([0-5]\\d)', ([, h, m]) => minutesOf(h, m) !== null && setTimes(minutesOf(h, m), null) !== false)
      || take('at (\\d{1,2})(?:\\.(\\d{2}))?(?: o\'clock)?', ([, h, m]) => minutesOf(h, m, undefined, { isBare: !m }) !== null && setTimes(hourIn(h, m, from), null) !== false)
      || take('(?:at )?(noon|midday|midnight)', ([, word]) => setTimes(/^midn/i.test(word) ? 1440 : 720, null) !== false);
  }
  take(`for ${COUNT} ?(hour|hr|h|minute|min|day)s?`, ([, number, unit]) => { length = count(number) * (/^h/i.test(unit) ? 60 : /^d/i.test(unit) ? 1440 : 1); })
    || take('for half an hour', () => { length = 30; })
    || take('for an? hour and a half', () => { length = 90; });

  // ---- Where ----
  let place;
  take('(?:at|@) ((?:the )?\\p{Lu}[^,;]{1,80})', (found) => {
    place = found[1].trim();
    return /\S/.test(rest.slice(0, found.index));
  });
  if (place && !/\S/.test(rest)) place = undefined;

  const title = tidy(isAsked ? rest.replace(/^\s*(?:to|about)\s/i, ' ') : rest);
  if (exact !== null) {
    day = midnight(exact);
    from = (exact - day) / MINUTE_MS;
  }
  const start = startOf({ day, from, repeat, now, today });
  const isEvent = !isAsked && exact === null && start.time !== null;
  /** @type {Meaning} */
  const meaning = { kind: isEvent ? 'event' : 'reminder', title, day: start.day === null ? null : toDay(start.day), time: start.time === null ? null : toTime(start.time * MINUTE_MS), repeat, isSure: !looksLikeTime(title) && Boolean(title) };
  if (place) meaning.place = place;
  const isWholeDays = start.time === null && length !== null && length % 1440 === 0 && start.day !== null;
  if (isEvent || isWholeDays) {
    const begin = start.day + (start.time ?? 0) * MINUTE_MS;
    let end = isWholeDays ? begin + length * MINUTE_MS - DAY_MS : to !== null ? start.day + to * MINUTE_MS : begin + (length ?? 60) * MINUTE_MS;
    if (end < begin) end += DAY_MS;
    meaning.kind = 'event';
    meaning.endDay = toDay(end);
    if (!isWholeDays) meaning.endTime = toTime(end);
  }
  return meaning;
}

const FREQUENCY = {
  day: 'FREQ=DAILY', daily: 'FREQ=DAILY', week: 'FREQ=WEEKLY', weekly: 'FREQ=WEEKLY', month: 'FREQ=MONTHLY', monthly: 'FREQ=MONTHLY',
  year: 'FREQ=YEARLY', yearly: 'FREQ=YEARLY', annually: 'FREQ=YEARLY',
};

/** "Tomorrow evening at 8" is eight in the evening, and "tomorrow morning at 7" is seven in the morning. */
function hourIn(hour, minute, part) {
  const bare = minutesOf(hour, minute, undefined, { isBare: part === null && !minute });
  return part !== null && part >= 720 && bare < 720 ? bare + 720 : bare;
}

/** The last day of a shorter month stands for a day that it does not have. */
function addMonths(date, months) {
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months + 1, 0)).getUTCDate();
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, Math.min(last, date.getUTCDate()));
}

/** A time without a day is the next time that the clock says so. A weekday is today only while that time is still ahead. */
function startOf({ day, from, repeat, now, today }) {
  let at = day;
  if (at === null && (from !== null || repeat)) at = today;
  if (at === null) return { day: null, time: null };
  const isOver = from !== null && at + from * MINUTE_MS <= now;
  if (isOver && at === today) {
    const days = /BYDAY=([A-Z,]+)/.exec(repeat || '')?.[1].split(',');
    if (days) do at += DAY_MS; while (!days.includes(CODES[new Date(at).getUTCDay()]));
    else if (day === null) at += DAY_MS;
  }
  const days = /BYDAY=([A-Z,]+)/.exec(repeat || '')?.[1].split(',');
  if (days) while (!days.includes(CODES[new Date(at).getUTCDay()])) at += DAY_MS;
  // Midnight at the end of a day is the start of the next.
  return from === 1440 ? { day: at + DAY_MS, time: 0 } : { day: at, time: from };
}

function tidy(text) {
  const bare = text.replace(/\s+/g, ' ').replace(/\s+([,.;:])/g, '$1').replace(/^[\s,;:–-]+|[\s,;:–-]+$/g, '').replace(/\s+(?:on|at|from|in|by)$/i, '').replace(/^(?:on|at)\s+(?=\S)/i, '').trim();
  return bare ? bare[0].toUpperCase() + bare.slice(1) : '';
}

/** What is left in the title and still sounds like a day or a time. */
const looksLikeTime = (title) => new RegExp(`${START}(?:${WEEKDAY}|today|tomorrow|tonight|noon|midnight|\\d{1,2}:\\d{2}|\\d{1,2} ?(?:am|pm)|every|weekend|fortnight|o'clock|(?:at|from|until|before|after) \\d{1,2})${END}`, 'iu').test(title);
