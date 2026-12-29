/**
 * Every calendar of every account, with its events as the server has them, and the changes of the person that have not
 * arrived there yet. Those show at once.
 *
 * @typedef {{ id: string, account: string, kind: 'web' | 'file' | 'dav', name: string, href?: string, color?: string, canWrite: boolean }} Calendar
 *   `id` is the account and the calendar in it
 * @typedef {{ calendar: string, account: string, href: string, etag: string, text: string }} CalendarObject   One event or series. A subscribed calendar is one object
 * @typedef {{ id: string, at: number, account: string, calendar: string, href: string, text: string | null, before: string | null, etag: string | null,
 *   title: string, failed?: string, undo?: string }} PendingChange   `text` null removes it, `before` null makes it
 */
import { KEPT } from './dav.mjs';
import { listEvents, parseCalendar } from './ics.mjs';

const DAY_MS = 86_400_000;
/** For one calendar that was made to keep a computer busy. */
const MAX_WORK = 4_000_000;
const TABLES = { calendars: 'calendars', objects: 'calendar_objects', changes: 'calendar_changes' };

const keyOf = ({ calendar, href }) => `${calendar} ${href}`;

/** @param {{ store: any, now: () => number }} options */
export function openCalendarBook({ store, now }) {
  /** @type {Record<string, Calendar>} */
  let calendars = store.readRecords('calendars');
  /** @type {Record<string, CalendarObject>} */
  let objects = store.readRecords('calendar_objects');
  /** @type {Record<string, PendingChange>} */
  let changes = store.readRecords('calendar_changes');
  /** What each object says, worked out once. */
  let listed = new Map();
  let listedFor = '';
  /** Counts the changes made here, so that a check that began before one does not undo it. */
  let count = 0;
  const changedAt = new Map();

  function save(next) {
    store.saveRecords(Object.fromEntries(Object.entries(next).map(([name, records]) => [TABLES[name], records])));
    ({ calendars, objects, changes } = { calendars, objects, changes, ...next });
  }

  const without = (records, isOut) => Object.fromEntries(Object.entries(records).filter(([, value]) => !isOut(value)));
  const isWaiting = (change) => !change.failed;

  /** With the changes that are on their way. @param {string} calendar @returns {CalendarObject[]} */
  function objectsOf(calendar, from = Object.values(objects)) {
    const own = new Map(from.filter((one) => one.calendar === calendar).map((one) => [one.href, one]));
    for (const change of Object.values(changes)) {
      if (change.calendar !== calendar || !isWaiting(change)) continue;
      if (change.text === null) own.delete(change.href);
      else own.set(change.href, { calendar, account: change.account, href: change.href, etag: '', text: change.text });
    }
    return [...own.values()];
  }

  /** @returns {{ events: any[], unread: number }}   Everything in the time that is kept */
  function eventsOfObject(text, timeZone, budget) {
    const day = Math.floor(now() / DAY_MS);
    if (listedFor !== `${day} ${timeZone}`) {
      listed = new Map();
      listedFor = `${day} ${timeZone}`;
    }
    let found = listed.get(text);
    if (!found) {
      const calendar = parseCalendar(text);
      found = calendar ? listEvents(calendar, { from: day * DAY_MS - KEPT.before, to: day * DAY_MS + KEPT.after, timeZone, budget }) : { events: [], unread: 1 };
      listed.set(text, found);
    }
    return found;
  }

  return {
    /** @param {string} [account] @returns {Calendar[]} */
    calendars: (account) => Object.values(calendars).filter((one) => account === undefined || one.account === account),
    calendar: (id) => (Object.hasOwn(calendars, id) ? calendars[id] : null),
    object: (calendar, href) => objects[keyOf({ calendar, href })] || null,
    objectsOf,
    /** As the server has them, without changes on their way. */
    storedObjects: (calendar) => Object.values(objects).filter((one) => one.calendar === calendar),
    changes: () => Object.values(changes),
    change: (id) => (Object.hasOwn(changes, id) ? changes[id] : null),

    /**
     * Every event of a calendar between two moments, each with the object that it is in.
     * @param {string} calendar @param {{ from: number, to: number, timeZone?: string, objects?: CalendarObject[] }} range   `objects` for what is not kept yet
     */
    events(calendar, { from, to, timeZone, objects: other }) {
      const budget = { left: MAX_WORK };
      let unread = 0;
      const events = objectsOf(calendar, other).flatMap(({ href, text }) => {
        const found = eventsOfObject(text, timeZone, budget);
        unread += found.unread;
        return found.events.filter(({ start, end }) => start < to && (end > start ? end > from : start >= from)).map((event) => ({ ...event, href }));
      });
      return { events: events.sort((a, b) => a.start - b.start || Number(b.allDay) - Number(a.allDay) || a.title.localeCompare(b.title)), unread };
    },

    mark: () => count,
    /**
     * The result of a check. What was changed here after it began stays.
     * @param {string} account @param {{ calendars: Calendar[], objects: CalendarObject[], mark: number }} found
     */
    keep(account, found) {
      const isNewer = (one) => (changedAt.get(keyOf(one)) || 0) > found.mark;
      const next = without(objects, (one) => one.account === account && !isNewer(one));
      for (const one of found.objects) if (!isNewer(one)) next[keyOf(one)] = one;
      save({
        calendars: { ...without(calendars, (one) => one.account === account), ...Object.fromEntries(found.calendars.map((one) => [one.id, one])) },
        objects: next,
      });
    },
    forget(account) {
      const isOut = (one) => one.account === account;
      save({ calendars: without(calendars, isOut), objects: without(objects, isOut), changes: without(changes, isOut) });
    },

    /** @param {PendingChange} change */
    putChange: (change) => save({ changes: { ...changes, [change.id]: change } }),
    dropChange: (id) => save({ changes: without(changes, (one) => one.id === id) }),
    /** What the server has now, after a change arrived or was refused. @param {PendingChange} change @param {{ etag: string, text: string } | null} current */
    settle(change, current, { isKept = false } = {}) {
      const { calendar, account, href } = change;
      const key = keyOf(change);
      changedAt.set(key, (count += 1));
      const next = { ...objects };
      if (current) next[key] = { calendar, account, href, ...current };
      else delete next[key];
      save({ objects: next, changes: isKept ? changes : without(changes, (one) => one.id === change.id) });
    },
  };
}
