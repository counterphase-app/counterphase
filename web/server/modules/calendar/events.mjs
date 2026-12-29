/** The events that the page shows, and the changes that the person makes to them. Only for the person. */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { externalIdOf } from './account.mjs';
import { KEPT } from './dav.mjs';
import { changeEvent, newEvent, removeOccurrence } from './ics-edit.mjs';
import { toneOf } from './settings.mjs';
import { namedZone } from './time-zones.mjs';
import { readWanted, readZone } from './wanted.mjs';

const MAX_EVENTS = 12_000;
const NOTE_CHARS = 2000;
const conflict = (message) => new CounterphaseError(message, 'conflict');
const READ_ONLY = {
  web: 'This calendar comes from a web address, so it can only be read. Change the event where the calendar is kept.',
  file: 'This calendar comes from a file, so it can only be read.',
  dav: 'You may read this calendar, but not change it.',
};

/**
 * @param {{ book: ReturnType<typeof import('./book.mjs').openCalendarBook>, changes: ReturnType<typeof import('./changes.mjs').openChanges>,
 *   now: () => number, isConnected: (account: string) => boolean, isOn: () => boolean, settings: () => import('./settings.mjs').CalendarSettings,
 *   links?: { get: (key: string) => string[], set: (key: string, items: string[]) => void, isItem: (id: string) => boolean } | null }} options   `links`: the mail an event was added from
 */
export function openEvents({ book, changes, now, isConnected, isOn, settings, links = null }) {
  const calendars = () => book.calendars().filter(({ account }) => isConnected(account)).map(({ id, account, kind, name, canWrite, color }, index) => ({
    id, account, kind, name, canWrite, tone: toneOf(settings(), { id, color }, index), isShown: !settings().hidden.includes(id),
  }));

  const itemsOf = (calendar, uid) => {
    const items = links?.get(`${calendar} ${uid}`) || [];
    return items.length ? { items } : {};
  };

  /** @param {any} body   `from` and `to` in milliseconds, `zone` is where the person is now */
  async function range(body) {
    if (!isOn()) return { from: 0, to: 0, calendars: [], events: [], waiting: [], isCut: false };
    const at = now();
    const from = Math.max(Number(body?.from) || at, at - KEPT.before);
    const to = Math.min(Number(body?.to) || at, at + KEPT.after);
    const timeZone = readZone(body?.zone);
    const civil = namedZone(timeZone).toCivil;
    const dayOf = (time) => new Date(civil(time)).toISOString().slice(0, 10);
    const all = calendars();
    const hasNotes = to - from < 50 * 86_400_000;
    const events = all.filter(({ isShown }) => isShown).flatMap((calendar) => book.events(calendar.id, { from, to, timeZone }).events.map((event) => ({
      id: `${calendar.id} ${event.id}`, calendar: calendar.id, href: event.href, key: event.key, title: event.title, start: event.start, end: event.end, allDay: event.allDay,
      // A whole day is a day, wherever the person is.
      day: dayOf(event.start), lastDay: dayOf(Math.max(event.start, event.end - 1)),
      ...(event.isBusy === false ? { isBusy: false } : {}),
      ...(event.place ? { place: event.place } : {}), ...(event.url ? { url: event.url } : {}), ...(event.organizer ? { organizer: event.organizer } : {}),
      ...(event.alert !== null ? { alert: event.alert } : {}), ...(event.isInvited ? { isInvited: true } : {}),
      ...(hasNotes && event.description ? { note: event.description.slice(0, NOTE_CHARS), isNoteCut: event.description.length > NOTE_CHARS } : {}),
      ...itemsOf(calendar.id, event.uid),
    })));
    events.sort((a, b) => a.start - b.start || Number(b.allDay) - Number(a.allDay) || a.title.localeCompare(b.title));
    return {
      from, to, zone: timeZone, calendars: all, events: events.slice(0, MAX_EVENTS), isCut: events.length > MAX_EVENTS,
      waiting: book.changes().map(({ id, href, title, text, failed }) => ({ id, href, title, isRemoval: text === null, ...(failed ? { failed } : {}) })),
    };
  }

  function writable(id) {
    const calendar = book.calendar(id);
    if (!isOn() || !calendar || !isConnected(calendar.account)) throw new CounterphaseError('That calendar is not connected.', 'not_found');
    if (!calendar.canWrite) throw conflict(READ_ONLY[calendar.kind]);
    return calendar;
  }

  /** Where a new event goes: the choice of the person, or the first calendar that can be changed. */
  function homeOfNew(chosen) {
    if (chosen) return writable(chosen);
    const all = calendars().filter(({ canWrite }) => canWrite);
    const first = all.find(({ id }) => id === settings().newIn) || all.find(({ isShown }) => isShown) || all[0];
    if (!first) throw conflict('None of your calendars can be changed here. Connect a calendar server in Settings, or make it a reminder.');
    return writable(first.id);
  }

  /** @param {any} body */
  async function change(body) {
    const zone = readZone(body?.zone);
    if (body?.action === 'add') return add(body, zone);
    const calendar = writable(String(body?.calendar));
    const object = book.objectsOf(calendar.id).find(({ href }) => href === body.href);
    const key = body.key === undefined || body.key === null ? null : String(body.key).slice(0, 40);
    const event = object && book.events(calendar.id, { from: 0, to: Infinity, timeZone: zone }).events.find((one) => one.href === object.href && one.key === key);
    if (!event) throw new CounterphaseError('That event is no longer there.', 'not_found');
    // A server tells the others about a change, and that is not for Counterphase to do yet.
    if (event.isInvited) throw conflict('Other people are invited to this event. Change it in your calendar app, so that they hear of it.');
    if (key !== null && !['one', 'all'].includes(body.scope)) throw new CounterphaseError('Choose this event or the whole series.', 'invalid_request');
    const { scope } = body;
    let text;
    if (body.action === 'remove') text = key !== null && scope === 'one' ? removeOccurrence(object.text, { key, timeZone: zone, now: now() }) : null;
    else if (body.action === 'change') {
      const wanted = readWanted(body.wanted, { isNew: false });
      text = changeEvent(object.text, { key, scope, wanted: { ...wanted, ...(wanted.alert !== undefined && !wanted.title ? { title: event.title } : {}) }, timeZone: zone, now: now() });
    } else throw new CounterphaseError('That is not a change to an event.', 'invalid_request');
    return changes.apply({ calendar: calendar.id, account: calendar.account, href: object.href, title: event.title, text, before: object.text, etag: object.etag });
  }

  async function add(body, zone) {
    const calendar = homeOfNew(body.calendar);
    const wanted = readWanted(body.wanted, { isNew: true });
    const uid = crypto.randomUUID();
    const alert = wanted.alert === undefined ? (wanted.allDay ? null : settings().alert) : wanted.alert;
    const text = newEvent({ ...wanted, alert, uid, zone, now: now() });
    const items = Array.isArray(body.items) ? body.items.filter((id) => typeof id === 'string' && id.length <= 200 && links?.isItem(id)).slice(0, 3) : [];
    const result = await changes.apply({ calendar: calendar.id, account: calendar.account, href: new URL(`${uid}.ics`, calendar.href).href, title: wanted.title, text, before: null, etag: null });
    if (items.length) links.set(`${calendar.id} ${uid}`, items);
    return { ...result, calendar: calendar.id, name: calendar.name };
  }

  /** What each entry for Find came from. @type {Map<string, { account: string, items: string[] }>} */
  let origins = new Map();

  /** For Find. A series is one, at its time nearest to now, and what is still to come goes first. @param {string} [zone] */
  function listFindable(zone) {
    origins = new Map();
    if (!isOn()) return [];
    const at = now();
    const isNearer = (one, other) => (one >= at) !== (other >= at) ? one >= at : Math.abs(one - at) < Math.abs(other - at);
    const found = new Map();
    for (const { id, name, isShown, account, kind } of calendars()) {
      if (!isShown) continue;
      for (const event of book.events(id, { from: at - KEPT.before, to: at + KEPT.after, timeZone: readZone(zone) }).events) {
        const key = `${id} ${event.key === null ? event.id : event.uid}`;
        const time = { at: event.start, event: `${id} ${event.id}` };
        const origin = origins.get(key) || { account, items: [] };
        origin.items.push(externalIdOf(kind, id, event));
        origins.set(key, origin);
        const one = found.get(key);
        if (one) one.times.push(time);
        if (one && !isNearer(event.start, one.at)) continue;
        found.set(key, {
          id: key, kind: 'event', title: event.title, author: event.organizer || '', source: name, note: event.place || '', text: event.description || '',
          place: event.place || '', isAllDay: event.allDay, ...time, times: one?.times || [time],
        });
      }
    }
    return [...found.values()];
  }

  return { calendars, range, change, homeOfNew, listFindable, originOf: (id) => origins.get(id) };
}
