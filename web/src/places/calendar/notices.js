/**
 * Notifications of this browser, only after the person switched them on, and only while Counterphase is open in it. The
 * browser makes them itself: nothing is sent to anybody.
 */
import { clockOf, civil } from './days.js';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
/** Alerts are at most a week before an event. */
const AHEAD_MS = 8 * DAY_MS;
const READ_AGAIN_MS = 30 * MINUTE_MS;
/** What was due longer ago, while the computer slept, is in "Needs you" and not a surprise. */
const LATE_MS = 10 * MINUTE_MS;
const KEY = 'counterphase.web.notices.v1';

/** What has to be said now. @param {{ events: any[], reminders: any[], now: number }} about */
export function noticesNow({ events, reminders, now }) {
  const isNow = (at) => at <= now && at > now - LATE_MS;
  return [
    ...events.filter(({ alert, allDay }) => Number.isFinite(alert) && !allDay)
      .filter(({ start, alert }) => isNow(start - alert * MINUTE_MS))
      .map(({ id, title, start, place }) => ({ id: `event ${id} ${start}`, title, body: [`${civil(start).day === civil(now).day ? 'Today' : new Date(start).toLocaleDateString('en-GB', { weekday: 'long' })} at ${clockOf(civil(start).minute)}`, place].filter(Boolean).join(', ') })),
    ...reminders.filter(({ hasTime, dueAt }) => hasTime && isNow(dueAt)).map(({ id, title, dueAt, note }) => ({ id: `reminder ${id} ${dueAt}`, title, body: note?.split('\n')[0] || 'Reminder' })),
  ];
}

export function followNotices(store, call) {
  let events = [];
  let readAt = 0;
  let version = null;

  async function look() {
    const { calendar, reminders, server } = store.getState();
    if (!calendar.hasNotices || globalThis.Notification?.permission !== 'granted') return;
    const handled = server?.messages?.notifications?.handled || {};
    const now = Date.now();
    if (calendar.version !== null && (version !== calendar.version || now - readAt > READ_AGAIN_MS)) {
      const answer = await call('/api/calendar/range', { from: now - DAY_MS, to: now + AHEAD_MS, zone: Intl.DateTimeFormat().resolvedOptions().timeZone }).catch(() => null);
      if (answer) [events, version, readAt] = [answer.events, calendar.version, now];
    }
    for (const notice of noticesNow({ events, reminders: reminders?.open || [], now })) {
      if (handled[notice.id]) continue;
      if (isFirst(notice.id)) show(notice);
    }
  }

  function show({ id, title, body }) {
    const kind = id.startsWith('reminder ') ? 'reminder' : 'event';
    const notice = new Notification(title, { body, tag: id });
    notice.onclick = () => {
      window.focus();
      store.setSection('event');
      notice.close();
      void call('/api/messages/notifications/handle', { id, kind, state: 'read' }).catch(() => {});
    };
    notice.onclose = () => {
      void call('/api/messages/notifications/handle', { id, kind, state: 'dismissed' }).catch(() => {});
    };
  }
  setInterval(() => void look(), 20_000);
}

/** Two open tabs say it once. */
function isFirst(id) {
  try {
    const said = JSON.parse(localStorage.getItem(KEY)) || [];
    if (said.includes(id)) return false;
    localStorage.setItem(KEY, JSON.stringify([...said, id].slice(-200)));
  } catch {
    // Then the tag of the notification still keeps it to one.
  }
  return true;
}
