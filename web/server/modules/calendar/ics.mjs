/**
 * Events from an iCalendar file (RFC 5545). The file is untrusted: an event that cannot be read is left
 * out and counted, and repeating events share one limit on the work they may cause.
 */
import crypto from 'node:crypto';

import { cleanLine, cleanParagraphs, clip, htmlToText, safeHttpUrl } from '../../text.mjs';
import { occurrences, parseRule } from './recurrence.mjs';
import { describedZone, namedZone, UTC } from './time-zones.mjs';

const DAY_MS = 86_400_000;
const MAX_LINES = 400_000;
const MAX_LINE_CHARS = 100_000;
const MAX_EVENTS = 20_000;
const MAX_WORK = 2_000_000;
const READ_BLOCKS = new Set(['VEVENT', 'VALARM', 'VTIMEZONE', 'STANDARD', 'DAYLIGHT']);

/**
 * @typedef {Object} CalendarEvent
 * @property {string} id          Stable for one occurrence, also when it is moved
 * @property {string} title
 * @property {number} start       Milliseconds. For a whole day, midnight on this computer
 * @property {number} end
 * @property {boolean} allDay
 * @property {string} place
 * @property {string} description
 * @property {string} organizer
 * @property {string} [url]
 * @property {string} uid         Of the event or the whole series
 * @property {string | null} key  Which one of a series, null for an event that does not repeat
 * @property {boolean} isInvited  Others are invited, or someone invited the person
 * @property {number | null} alert  Minutes before the start, of the first alert
 */

/** @returns {{ events: any[], zones: Map<string, any>, unread: number } | null}  Null when this is not a calendar */
export function parseCalendar(text) {
  if (!/^\ufeff?\s*BEGIN:VCALENDAR\s*$/im.test(text.slice(0, 1000))) return null;
  const events = [];
  const zones = new Map();
  let unread = 0;
  /** @type {{ name: string, props: any[], children: any[] }[]} */
  const stack = [];
  let lines = 0;
  for (const line of unfold(text)) {
    if ((lines += 1) > MAX_LINES) break;
    const begin = /^BEGIN:([\w-]{1,40})\s*$/i.exec(line)?.[1];
    const end = /^END:([\w-]{1,40})\s*$/i.exec(line)?.[1];
    if (begin) {
      if (stack.length > 20) break;
      stack.push({ name: begin.toUpperCase(), props: [], children: [] });
    } else if (end) {
      const block = stack.pop();
      if (!block) break;
      if (block.name === 'VEVENT') {
        if (events.length < MAX_EVENTS) events.push(block.props);
        else unread += 1;
      } else if (block.name === 'VALARM' && stack.at(-1)?.name === 'VEVENT') {
        const trigger = block.props.find(({ name }) => name === 'TRIGGER');
        if (trigger) stack.at(-1).props.push({ name: 'X-COUNTERPHASE-TRIGGER', params: {}, value: trigger.value });
      } else if (block.name === 'VTIMEZONE') {
        const id = block.props.find(({ name }) => name === 'TZID')?.value;
        if (id && zones.size < 200) zones.set(id, block.children);
      } else if (['STANDARD', 'DAYLIGHT'].includes(block.name) && stack.length) stack.at(-1).children.push(block.props);
    } else if (stack.length && READ_BLOCKS.has(stack.at(-1).name)) {
      const prop = parseLine(line);
      if (prop && stack.at(-1).props.length < 2000) stack.at(-1).props.push(prop);
    }
  }
  return { events, zones, unread };
}

export function* unfold(text) {
  let current = null;
  let from = 0;
  while (from < text.length) {
    let end = text.indexOf('\n', from);
    if (end === -1) end = text.length;
    const line = text.slice(from, text[end - 1] === '\r' ? end - 1 : end);
    from = end + 1;
    if (line[0] === ' ' || line[0] === '\t') {
      if (current !== null && current.length < MAX_LINE_CHARS) current += line.slice(1);
    } else {
      if (current) yield current;
      current = line;
    }
  }
  if (current) yield current;
}

/** `NAME;PARAM=x;PARAM="y:z":value` */
export function parseLine(line) {
  const params = Object.create(null);
  let isQuoted = false;
  let start = 0;
  const pieces = [];
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') isQuoted = !isQuoted;
    else if (!isQuoted && (ch === ';' || ch === ':')) {
      pieces.push(line.slice(start, i));
      start = i + 1;
      if (ch === ':') {
        for (const piece of pieces.slice(1, 30)) {
          const equals = piece.indexOf('=');
          if (equals > 0) params[piece.slice(0, equals).toUpperCase()] = piece.slice(equals + 1).replaceAll('"', '');
        }
        return { name: pieces[0].toUpperCase(), params, value: line.slice(start) };
      }
    }
  }
  return null;
}

/** The clock that a time in this calendar is written in. Without a name it is the one of the person. */
export function zonesOf(calendar, timeZone) {
  const local = namedZone(timeZone) || UTC;
  const described = new Map();
  return (id) => {
    if (!id) return local;
    const known = namedZone(id) || namedZone(/[A-Z][A-Za-z_]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?$/.exec(id)?.[0] || 'none');
    if (known) return known;
    if (!described.has(id)) described.set(id, readZone(calendar.zones.get(id)));
    return described.get(id) || local;
  };
}

/**
 * Everything that takes place between two moments.
 *
 * @param {NonNullable<ReturnType<typeof parseCalendar>>} calendar
 * @param {{ from: number, to: number, timeZone?: string, budget?: { left: number } }} options   `timeZone` is the one of this computer
 * @returns {{ events: CalendarEvent[], unread: number }}
 */
export function listEvents(calendar, { from, to, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone, budget = { left: MAX_WORK } }) {
  const zoneOf = zonesOf(calendar, timeZone);
  let { unread } = calendar;
  /** uid -> { masters, changed } */
  const series = new Map();
  for (const props of calendar.events) {
    const event = readEvent(props, zoneOf);
    if (!event) {
      unread += 1;
      continue;
    }
    const entry = series.get(event.uid) || { master: null, changed: new Map() };
    if (event.changes) {
      const previous = entry.changed.get(event.changes);
      if (!previous || event.sequence >= previous.sequence) entry.changed.set(event.changes, event);
    } else if (!entry.master || event.sequence >= entry.master.sequence) entry.master = event;
    series.set(event.uid, entry);
  }

  const found = [];
  const add = (event, civil, id) => {
    const start = event.zone.toUtc(civil);
    const end = event.allDay ? event.zone.toUtc(civil + event.length) : start + event.length;
    // An event without a length still has its moment.
    if (start >= to || (end > start ? end <= from : start < from)) return;
    const { title, place, description, organizer, url, allDay, uid, isInvited, alert, isBusy } = event;
    const key = id === uid ? null : id.slice(uid.length + 1);
    found.push({ id, uid, key, title, start, end, allDay, place, description, organizer, isInvited, alert, ...(isBusy ? {} : { isBusy: false }), ...(url ? { url } : {}) });
  };
  for (const [uid, { master, changed }] of series) {
    if (master && !master.isCancelled) {
      if (!master.isRepeating) add(master, master.start, uid);
      else {
        const margin = master.length + 2 * DAY_MS;
        const window = { from: from - margin, to: to + 2 * DAY_MS, budget, toUtc: master.zone.toUtc };
        const starts = new Set(master.rule ? occurrences(master.start, master.rule, window) : [master.start]);
        for (const extra of master.extraStarts) starts.add(extra);
        for (const civil of starts) {
          const key = occurrenceKey(master, civil);
          if (!changed.has(key) && !master.skipped.has(key) && !master.skipped.has(dayKey(civil))) add(master, civil, `${uid} ${key}`);
        }
        if (master.hasUnknownRule) unread += 1;
      }
    }
    for (const [key, event] of changed) if (!event.isCancelled && !(master?.isCancelled)) add(event, event.start, `${uid} ${key}`);
  }
  if (budget.left < 0) unread += 1;
  return { events: found.sort((a, b) => a.start - b.start || Number(b.allDay) - Number(a.allDay) || a.title.localeCompare(b.title)), unread };
}

const dayKey = (civil) => new Date(Math.floor(civil / DAY_MS) * DAY_MS).toISOString().slice(0, 10);
export const occurrenceKey = ({ allDay, zone }, civil) => (allDay ? dayKey(civil) : new Date(zone.toUtc(civil)).toISOString());

function readEvent(props, zoneOf) {
  const first = (name) => props.find((prop) => prop.name === name);
  const text = (name) => unescapeText(first(name)?.value || '');
  const start = readTime(first('DTSTART'), zoneOf);
  if (!start) return null;
  const title = cleanLine(text('SUMMARY'), 300) || '(no title)';
  const end = readTime(first('DTEND'), zoneOf);
  const duration = readDuration(first('DURATION')?.value);
  const { civil, zone, allDay } = start;
  let length = allDay ? DAY_MS : 0;
  if (end) length = allDay ? Math.round((end.civil - civil) / DAY_MS) * DAY_MS || DAY_MS : end.zone.toUtc(end.civil) - zone.toUtc(civil);
  else if (duration !== null) length = allDay ? Math.max(DAY_MS, Math.round(duration / DAY_MS) * DAY_MS) : duration;
  if (!(length >= 0) || length > 3660 * DAY_MS) length = allDay ? DAY_MS : 0;

  const rules = props.filter((prop) => prop.name === 'RRULE');
  const rule = rules.length === 1 ? parseRule(rules[0].value) : null;
  const times = (name) =>
    props.filter((prop) => prop.name === name).flatMap((prop) => prop.value.split(',', 2000).map((value) => readTime({ ...prop, value: value.split('/')[0] }, zoneOf))).filter(Boolean);
  const extraTimes = times('RDATE');
  const changes = readTime(first('RECURRENCE-ID'), zoneOf);
  const keyOf = (time) => occurrenceKey(time, time.civil);
  const description = text('DESCRIPTION').slice(0, 20_000);
  return {
    uid: shortId(first('UID')?.value || `${title} ${first('DTSTART').value}`),
    sequence: Number(first('SEQUENCE')?.value) || 0,
    isCancelled: /^cancelled$/i.test(first('STATUS')?.value.trim() || ''),
    changes: changes ? keyOf(changes) : null,
    start: civil, zone, allDay, length,
    isRepeating: rules.length > 0 || extraTimes.length > 0,
    rule,
    hasUnknownRule: rules.length > 0 && !rule,
    // In the event's own clock, so that the length and the zone stay the same.
    extraStarts: extraTimes.map((time) => (time.zone === zone || allDay || !zone.toCivil ? time.civil : zone.toCivil(time.zone.toUtc(time.civil)))),
    skipped: new Set(times('EXDATE').map(keyOf)),
    title,
    place: cleanLine(text('LOCATION'), 300),
    description: clip(cleanParagraphs(/<(?:br|p|div|a|html|b|ul|span)\b/i.test(description) ? htmlToText(description.replaceAll('\u0130', '&#304;')) : description), 8000),
    organizer: cleanLine(first('ORGANIZER')?.params.CN, 120),
    url: safeHttpUrl(first('URL')?.value),
    isBusy: !/^transparent$/i.test(first('TRANSP')?.value.trim() || ''),
    isInvited: props.some((prop) => prop.name === 'ATTENDEE'),
    alert: alertOf(first('X-COUNTERPHASE-TRIGGER')?.value),
  };
}

/** Calendars can carry very long ids. */
const shortId = (uid) => (uid.length <= 200 ? uid : crypto.createHash('sha256').update(uid).digest('hex'));

/** @returns {{ civil: number, zone: any, allDay: boolean } | null} */
export function readTime(prop, zoneOf) {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/i.exec(prop?.value.trim() || '');
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map((value) => Number(value || 0));
  if (year < 1600 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 24 || minute > 59 || second > 60) return null;
  const civil = Date.UTC(year, month - 1, day, hour, minute, second);
  const allDay = match[4] === undefined;
  return { civil, allDay, zone: allDay ? zoneOf() : match[7] ? UTC : zoneOf(prop.params.TZID) };
}

/** `PT1H30M`, `P1D`, `P2W`, in milliseconds, or null. */
function readDuration(value = '') {
  const match = /^\+?P(?:(\d{1,4})W)?(?:(\d{1,5})D)?(?:T(?:(\d{1,5})H)?(?:(\d{1,6})M)?(?:(\d{1,8})S)?)?$/i.exec(value.trim());
  if (!match) return null;
  const [weeks, days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part || 0));
  return (((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60_000 + seconds * 1000;
}

/** `-PT10M` is ten minutes before. One at a fixed moment, or after the start, is not shown. */
function alertOf(trigger = '') {
  const before = /^-/.test(trigger) || /^\+?PT?0[SMHD]$/i.test(trigger) ? readDuration(trigger.replace(/^-/, '')) : null;
  return before === null ? null : Math.round(before / 60_000);
}

function readZone(blocks = []) {
  const offset = (value = '') => {
    const match = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(value.trim());
    return match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 3600 + Number(match[3]) * 60 + Number(match[4] || 0)) * 1000 : null;
  };
  const rules = [];
  for (const props of blocks.slice(0, 200)) {
    const first = (name) => props.find((prop) => prop.name === name);
    const start = readTime(first('DTSTART'), () => UTC);
    const [from, to] = [offset(first('TZOFFSETFROM')?.value), offset(first('TZOFFSETTO')?.value)];
    const rrule = first('RRULE')?.value;
    if (!start || from === null || to === null) continue;
    const dates = props.filter((prop) => prop.name === 'RDATE').flatMap((prop) => prop.value.split(',', 500).map((value) => readTime({ ...prop, value }, () => UTC)?.civil)).filter(Number.isFinite);
    rules.push({ start: start.civil, from, to, rule: rrule ? parseRule(rrule) : null, dates });
  }
  return rules.length ? describedZone(rules) : null;
}

const unescapeText = (value) => value.replace(/\\([\;,nN])/g, (_, ch) => (ch === 'n' || ch === 'N' ? '\n' : ch));
