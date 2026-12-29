import { civil } from './days.js';

/** Loads what the calendar shows when the person is there, or when the server says that something changed. */
export function followCalendar(store) {
  let seen = '';
  store.subscribe(({ section, calendar, panel }) => {
    const month = panel.isOpen && panel.order.includes('month');
    if (section !== 'event' && section !== 'today' && !month) {
      seen = '';
      return;
    }
    const next = `${section} ${month} ${civil(Date.now()).day} ${calendar.version}`;
    if (next === seen || calendar.version === null) return;
    seen = next;
    queueMicrotask(() => void store.loadCalendar());
  });
}
