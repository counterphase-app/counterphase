/**
 * Makes and changes events as text. A change touches only the lines it is about, so what another program wrote stays.
 *
 * @typedef {{ title: string, place?: string, note?: string, allDay: boolean, start: number, end: number, alert?: number | null, repeat?: string | null }} Wanted
 *   `start` and `end` are the time on the clock of `zone`, written as if it were UTC. For whole days, `end` is the day after the last.
 *   `alert` is in minutes before the start. `repeat` is a rule such as `FREQ=WEEKLY`
 */
import { CounterphaseError } from '../../errors.mjs';
import { occurrenceKey, parseCalendar, parseLine, readTime, zonesOf } from './ics.mjs';
import { escapeText, lineOf, nameOf, readBlocks, replaceLines, writeBlocks } from './ics-text.mjs';
import { stamp, zoneBlock } from './zone-block.mjs';

const DAY_MS = 86_400_000;
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const TIMES = ['DTSTART', 'DTEND', 'DURATION'];
const OF_SERIES = ['RRULE', 'RDATE', 'EXDATE', 'EXRULE', 'RECURRENCE-ID'];

const cannot = (message) => new CounterphaseError(message, 'conflict');
const utcStamp = (at) => `${stamp(at)}Z`;
const dateOf = (civil) => stamp(civil).slice(0, 8);

/** @param {Wanted & { uid: string, zone: string, now: number }} wanted */
export function newEvent({ uid, zone, now, ...wanted }) {
  const event = { name: 'VEVENT', lines: [`UID:${uid}`, `CREATED:${utcStamp(now)}`], blocks: [] };
  const form = wanted.allDay ? { allDay: true } : { zone };
  event.lines.push(...timeLines(wanted, form), ...(wanted.repeat ? [`RRULE:${wanted.repeat}`] : []));
  writeText(event, wanted);
  if (wanted.alert !== undefined) writeAlert(event, wanted.alert, wanted.title);
  touch(event, now);
  const zones = wanted.allDay ? [] : [zoneBlock(zone, new Date(wanted.start).getUTCFullYear())];
  return writeBlocks({ name: 'VCALENDAR', lines: ['VERSION:2.0', 'PRODID:-//Counterphase//Calendar//EN', 'CALSCALE:GREGORIAN'], blocks: [...zones, event] });
}

/** `DTSTART` and `DTEND` in one form: whole days, a named zone, UTC, or the clock of whoever looks. */
function timeLines({ start, end }, form) {
  const line = (name, civil) => (form.allDay ? `${name};VALUE=DATE:${dateOf(civil)}` : form.zone ? `${name};TZID=${form.zone}:${stamp(civil)}` : `${name}:${stamp(civil)}${form.isUtc ? 'Z' : ''}`);
  return [line('DTSTART', start), line('DTEND', end)];
}

function writeText(event, { title, place, note }) {
  const write = (name, value) => value !== undefined && replaceLines(event, [name], value ? [`${name}:${escapeText(value)}`] : []);
  write('SUMMARY', title);
  write('LOCATION', place);
  write('DESCRIPTION', note);
}

function writeAlert(event, minutes, title) {
  event.blocks = event.blocks.filter(({ name }) => name !== 'VALARM');
  if (minutes === null) return;
  event.blocks.push({ name: 'VALARM', blocks: [], lines: ['ACTION:DISPLAY', `DESCRIPTION:${escapeText(title)}`, `TRIGGER:-PT${minutes}M`] });
}

/** Every change says when it was made and which number it has, so that other programs take the newest. */
function touch(event, now) {
  const sequence = Number(/:(\d{1,9})/.exec(lineOf(event, 'SEQUENCE') || '')?.[1] ?? -1) + 1;
  replaceLines(event, ['SEQUENCE'], [`SEQUENCE:${sequence}`]);
  replaceLines(event, ['DTSTAMP'], [`DTSTAMP:${utcStamp(now)}`]);
  replaceLines(event, ['LAST-MODIFIED'], [`LAST-MODIFIED:${utcStamp(now)}`]);
}

/** @param {string} text @param {string} timeZone   Of the person */
function openObject(text, timeZone) {
  const calendar = readBlocks(text);
  const parsed = calendar && parseCalendar(text);
  if (!parsed) throw cannot('This event is written in a way that Counterphase cannot change. Change it in your calendar app.');
  const zoneOf = zonesOf(parsed, timeZone);
  const events = calendar.blocks.filter(({ name }) => name === 'VEVENT');
  const time = (event, name) => {
    const line = lineOf(event, name);
    return line ? readTime(parseLine(line), zoneOf) : null;
  };
  const master = events.find((event) => !lineOf(event, 'RECURRENCE-ID'));
  const changed = (key) => events.find((event) => {
    const of = time(event, 'RECURRENCE-ID');
    return of && occurrenceKey(of, of.civil) === key;
  });
  return { calendar, events, master, changed, time, zoneOf };
}

/** How a time is written now, so that a new one can be written the same way. */
function formOf(line, zone) {
  const { params, value } = parseLine(line);
  if (/^\d{8}$/.test(value.trim())) return { allDay: true };
  if (/z$/i.test(value.trim())) return { isUtc: true };
  // A zone that only this file describes has no way from a moment to its clock.
  return params.TZID ? (zone.toCivil ? { zone: params.TZID } : { isUtc: true }) : {};
}

/** The time that the person chose, on the clock that the event is written in. */
function onClockOf({ start, end }, personZone, zone, form) {
  if (form.allDay) return { start, end };
  const toClock = (civil) => {
    const at = personZone.toUtc(civil);
    return form.isUtc ? at : zone.toCivil(at);
  };
  return { start: toClock(start), end: toClock(end) };
}

/** The start of one of a series, from its key, on the clock of the series. */
const civilOfKey = (key, { allDay, zone }) => (allDay ? Date.parse(`${key}T00:00:00Z`) : zone.toCivil ? zone.toCivil(Date.parse(key)) : null);

/**
 * @param {string} text
 * @param {{ key: string | null, scope: 'one' | 'all', wanted: Partial<Wanted>, timeZone: string, now: number }} change
 *   `key` is the one of a series that the person chose. Without `start`, the time stays
 * @returns {string}
 */
export function changeEvent(text, { key, scope, wanted, timeZone, now }) {
  const object = openObject(text, timeZone);
  const isOne = key !== null && scope === 'one';
  const event = isOne ? object.changed(key) || splitOff(object, key) : object.master || object.events[0];
  if (!event) throw cannot('That event is no longer there.');
  if (wanted.start !== undefined) {
    if (!isOne && key !== null) moveSeries(object, event, key, wanted, timeZone);
    else writeTimes(object, event, wanted, timeZone);
  }
  writeText(event, wanted);
  if (wanted.alert !== undefined) writeAlert(event, wanted.alert, wanted.title ?? '');
  if (wanted.repeat !== undefined && key === null) replaceLines(event, ['RRULE'], wanted.repeat ? [`RRULE:${wanted.repeat}`] : []);
  touch(event, now);
  return writeBlocks(object.calendar);
}

function writeTimes({ calendar, time, zoneOf }, event, wanted, timeZone) {
  const before = time(event, 'DTSTART');
  let form = formOf(lineOf(event, 'DTSTART'), before.zone);
  let { zone } = before;
  if (Boolean(form.allDay) !== wanted.allDay) {
    form = wanted.allDay ? { allDay: true } : { zone: timeZone };
    zone = zoneOf(timeZone);
    if (form.zone && !calendar.blocks.some((block) => block.name === 'VTIMEZONE' && lineOf(block, 'TZID') === `TZID:${timeZone}`)) {
      calendar.blocks.unshift(zoneBlock(timeZone, new Date(wanted.start).getUTCFullYear()));
    }
  }
  replaceLines(event, TIMES, timeLines(onClockOf(wanted, zoneOf(timeZone), zone, form), form));
}

/** An event of its own for one of a series, right after the others. */
function splitOff({ calendar, master, time }, key) {
  const first = master && time(master, 'DTSTART');
  const civil = first && civilOfKey(key, first);
  if (!first) throw cannot('That event is no longer there.');
  const form = formOf(lineOf(master, 'DTSTART'), first.zone);
  const start = form.isUtc ? Date.parse(key) : civil;
  const end = start + lengthOf({ time }, master, first);
  const [startLine, endLine] = timeLines({ start, end }, form);
  const event = {
    name: 'VEVENT',
    lines: master.lines.filter((line) => ![...OF_SERIES, ...TIMES].includes(nameOf(line))),
    blocks: structuredClone(master.blocks),
  };
  event.lines.splice(1, 0, startLine.replace('DTSTART', 'RECURRENCE-ID'), startLine, endLine);
  calendar.blocks.push(event);
  return event;
}

function lengthOf({ time }, event, start) {
  const end = time(event, 'DTEND');
  if (end) return end.civil - start.civil;
  const [, weeks = 0, days = 0, hours = 0, minutes = 0] = /^DURATION[^:]*:\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/i.exec(lineOf(event, 'DURATION') || '') || [];
  return (((Number(weeks) * 7 + Number(days)) * 24 + Number(hours)) * 60 + Number(minutes)) * 60_000 || (start.allDay ? DAY_MS : 0);
}

/** The whole series goes as far as the one that the person moved, with its exceptions. */
function moveSeries({ events, time, zoneOf, changed }, master, key, wanted, timeZone) {
  const first = time(master, 'DTSTART');
  const form = formOf(lineOf(master, 'DTSTART'), first.zone);
  if (Boolean(form.allDay) !== wanted.allDay) throw cannot('A whole series cannot change between a time and the whole day here. Change it in your calendar app.');
  if (form.isUtc && first.zone.toCivil === undefined) throw cannot('This series uses a time zone that only its calendar knows. Change it in your calendar app.');
  const next = onClockOf(wanted, zoneOf(timeZone), first.zone, form);
  // One that was moved before is seen where it is now.
  const own = changed(key);
  const at = own && time(own, 'DTSTART');
  const from = !at ? civilOfKey(key, first) : at.allDay || at.zone === first.zone || !first.zone.toCivil ? at.civil : first.zone.toCivil(at.zone.toUtc(at.civil));
  const moved = next.start - from;
  const days = Math.floor((first.civil + moved) / DAY_MS) - Math.floor(first.civil / DAY_MS);
  if (days) moveRule(master, days);
  const start = first.civil + moved;
  replaceLines(master, TIMES, timeLines({ start, end: start + (next.end - next.start) }, form));
  if (!moved) return;
  const shifted = (line) => {
    const { value } = parseLine(line);
    const head = line.slice(0, line.length - value.length);
    return head + value.split(',').map((one) => {
      const at = readTime({ ...parseLine(line), value: one }, zoneOf);
      if (!at) return one;
      // Written in another clock than the series: the same distance on the clock of the series.
      const civil = at.allDay || at.zone === first.zone ? at.civil + moved : at.zone.toCivil?.(first.zone.toUtc(first.zone.toCivil(at.zone.toUtc(at.civil)) + moved)) ?? at.civil + moved;
      return at.allDay ? dateOf(civil) : `${stamp(civil)}${/z$/i.test(one.trim()) ? 'Z' : ''}`;
    }).join(',');
  };
  master.lines = master.lines.map((line) => {
    if (['EXDATE', 'RDATE'].includes(nameOf(line))) return shifted(line);
    // The last one still counts when the series starts later on the day.
    return nameOf(line) === 'RRULE' ? line.replace(/UNTIL=(\d{8}(?:T\d{6}Z?)?)/i, (_, until) => `UNTIL=${shiftUntil(until, moved)}`) : line;
  });
  for (const event of events) if (event !== master) event.lines = event.lines.map((line) => (nameOf(line) === 'RECURRENCE-ID' ? shifted(line) : line));
}

function shiftUntil(until, moved) {
  const [, year, month, day, hour = '0', minute = '0', second = '0'] = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d))?/i.exec(until);
  const isDay = until.length === 8;
  const next = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)) + (isDay ? Math.round(moved / DAY_MS) * DAY_MS : moved);
  return isDay ? dateOf(next) : `${stamp(next)}${/z$/i.test(until) ? 'Z' : ''}`;
}

/** "Every Monday" becomes "every Tuesday". What cannot be moved without a guess is refused. */
function moveRule(event, days) {
  const line = lineOf(event, 'RRULE') || '';
  if (!/[:;]BY/i.test(line)) return;
  const isPlainWeek = /FREQ=WEEKLY/i.test(line) && (line.match(/[:;]BY/gi) || []).length === 1 && /BYDAY=[A-Z,]+(?:;|\s*$)/i.test(line);
  if (!isPlainWeek) throw cannot('This series has a rule for its days. Move it to other days in your calendar app.');
  const move = (day) => DAYS[(((DAYS.indexOf(day) + days) % 7) + 7) % 7];
  replaceLines(event, ['RRULE'], [line.replace(/BYDAY=([A-Z,]+)/i, (_, list) => `BYDAY=${list.toUpperCase().split(',').map(move).join(',')}`)]);
}

/**
 * Takes one out of a series.
 * @param {string} text @param {{ key: string, timeZone: string, now: number }} which
 * @returns {string | null}   Null when nothing is left, so that the whole event goes
 */
export function removeOccurrence(text, { key, timeZone, now }) {
  const { calendar, events, master, changed, time } = openObject(text, timeZone);
  const own = changed(key);
  calendar.blocks = calendar.blocks.filter((block) => block !== own);
  if (!master) return events.length > 1 ? writeBlocks(calendar) : null;
  const first = time(master, 'DTSTART');
  const form = formOf(lineOf(master, 'DTSTART'), first.zone);
  const civil = form.isUtc ? Date.parse(key) : civilOfKey(key, first);
  master.lines.push(timeLines({ start: civil, end: civil }, form)[0].replace('DTSTART', 'EXDATE'));
  touch(master, now);
  return writeBlocks(calendar);
}

/** The version from before a change, with a number that is higher, so that other programs take it. */
export function restoreText(before, after, now) {
  const calendar = readBlocks(before);
  if (!calendar) return before;
  const numbers = [...(after || '').matchAll(/^SEQUENCE:(\d{1,9})/gim)].map(([, value]) => Number(value));
  for (const event of calendar.blocks.filter(({ name }) => name === 'VEVENT')) {
    if (numbers.length) replaceLines(event, ['SEQUENCE'], [`SEQUENCE:${Math.max(...numbers)}`]);
    touch(event, now);
  }
  return writeBlocks(calendar);
}
