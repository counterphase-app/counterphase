/**
 * An invitation in a mail (a `text/calendar` part), read here with the calendar's own reader and never by a model, so that
 * its event can be offered for the person's calendar, also for private mail and accounts without an AI. Nothing is added
 * by itself; the page opens the event form.
 */
import { listEvents, parseCalendar } from '../calendar/ics.mjs';

const DAY_MS = 86_400_000;
/** Larger calendar parts are not invitations. */
export const MAX_INVITATION_BYTES = 256 * 1024;

const dayOf = (utc) => new Date(utc).toISOString().slice(0, 10);
const clockOf = (utc) => new Date(utc).toISOString().slice(11, 16);

/**
 * @param {string} text   The calendar part @param {{ now: number }} options
 * @returns {{ title: string, place?: string, allDay: boolean, start?: number, end?: number, day?: string, time?: string, endDay?: string, endTime?: string } | null}
 *   `start` and `end` are moments; an event without a zone (floating) has its day and clock as written instead
 */
export function readInvitation(text, { now }) {
  if (typeof text !== 'string' || !text || text.length > MAX_INVITATION_BYTES) return null;
  const calendar = parseCalendar(text);
  if (!calendar?.events.length) return null;
  if (/^METHOD:\s*CANCEL\s*$/im.test(text)) return null;
  // In UTC: a whole day stays its day, and a time with a zone is a moment.
  const { events } = listEvents(calendar, { from: now - DAY_MS, to: now + 730 * DAY_MS, timeZone: 'UTC', budget: { left: 200_000 } });
  const event = events[0];
  if (!event) return null;
  const start = calendar.events.flat().find(({ name }) => name === 'DTSTART');
  const floating = !event.allDay && !/z\s*$/i.test(start?.value || '') && !start?.params?.TZID;
  const when = event.allDay
    ? { day: dayOf(event.start), endDay: dayOf(Math.max(event.start, event.end - DAY_MS)) }
    : floating
      ? { day: dayOf(event.start), time: clockOf(event.start), ...(event.end > event.start ? { endDay: dayOf(event.end), endTime: clockOf(event.end) } : {}) }
      : { start: event.start, ...(event.end > event.start ? { end: event.end } : {}) };
  return { title: event.title, ...(event.place ? { place: event.place } : {}), allDay: event.allDay, ...when };
}
