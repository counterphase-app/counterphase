import { openMenu } from '../../shared/menu.js';
import { isNarrow } from '../../shared/widths.js';
import { addDays, civil, clockOf, daysBetween, minuteOf } from './days.js';
import { toToday, toTomorrow } from '../reminders/record.js';
import { entriesOf } from './entries.js';
import { fieldsOf, homeOfNew, plannedOf, whyFixed } from './card.js';
import { readLine } from './plainWords.js';
import { VIEWS } from './state.js';
import { momentsFrom } from './when.js';

export const entryIn = (state, id = state.calendar.card?.id || state.calendar.selectedId) => entriesOf(state).find((entry) => entry.id === id);

/** @param {any} store @param {{ day?: string, time?: string }} [at] */
export const openAdd = (store, at = {}) => store.openCard({ kind: 'add', text: '', meaning: null, ...at });

function openForm(store, { entry = null, plan, ...more } = {}) {
  const state = store.getState();
  const detail = state.calendar.card?.detail;
  const fields = { ...fieldsOf(state, entry, plan), ...(entry && detail ? { note: detail.note || '' } : {}) };
  store.openCard({ kind: 'form', ...(entry ? { id: entry.id } : {}), fields, first: fields, isNoteCut: Boolean(entry?.source.isNoteCut || detail?.isNoteCut), ...more });
}

export async function editEntry(store, id) {
  const state = store.getState();
  const entry = entryIn(state, id);
  if (!entry) return;
  if (whyFixed(state, entry)) return store.openEntry(entry.id);
  // The note is not in the long lists, and must not be lost by saving the form.
  if (entry.kind === 'event' && !state.calendar.card?.detail) await store.openEntry(entry.id);
  const now = entryIn(store.getState(), entry.id);
  if (now) openForm(store, { entry: now });
}

export function removeEntry(store, anchor, id) {
  const state = store.getState();
  const entry = entryIn(state, id);
  if (!entry) return;
  if (whyFixed(state, entry)) return store.openEntry(entry.id);
  if (!entry.source.key) return void store.removeEntry(entry.id);
  openMenu(anchor, [
    { label: 'Only this one', icon: 'trash', act: () => void store.removeEntry(entry.id, 'one') },
    { label: 'The whole series', icon: 'trash', act: () => void store.removeEntry(entry.id, 'all') },
  ], 'Remove');
}

export function putOff(store, anchor, id) {
  const entry = entryIn(store.getState(), id);
  if (entry?.kind !== 'reminder' || entry.isDone) return;
  openMenu(anchor, [
    ...momentsFrom().map(({ label, note, to }) => ({ label, note, icon: 'clock', act: () => void store.snoozeReminder(entry.id, to) })),
    { label: 'Choose a day', icon: 'calendar', act: () => void editEntry(store, entry.id) },
  ], 'Later');
}

/** Reminder choices for an open mail, article or video. */
export function remindEntries(store, item) {
  const add = (to) => void store.addReminder({ title: item.title, items: [item.id], ...to });
  return [
    ...momentsFrom().map(({ label, note, to }) => ({ label, note, icon: 'clock', act: () => add(to) })),
    {
      label: 'Choose a day', icon: 'calendar',
      act() {
        store.setSection('event');
        openForm(store, { plan: { title: item.title, kind: 'reminder' }, items: [item.id] });
      },
    },
  ];
}

/** From an open mail, article or video. */
export function remindOf(store, anchor, item) {
  openMenu(anchor, remindEntries(store, item), 'Remind me');
}

/**
 * An event found in a mail (mail/smartActions.js): the event form, filled in, in the calendar the person chooses there.
 * Nothing is added before they save it, and the event links back to the mail.
 */
export function addEventOf(store, item, plan) {
  store.setSection('event');
  openForm(store, { plan: { ...plan, kind: 'event', ...(plan.time ? {} : { allDay: true }) }, items: [item.id] });
}

/** The calendar only exists where a server keeps it. */
export const calendarActions = {
  'calendar-view': ({ store, el }) => store.setCalendarView(el.dataset.view, el.dataset.day),
  'calendar-day': ({ store, el }) => store.goToDay(el.dataset.day),
  'calendar-step': ({ store, el }) => store.goToDay(Number(el.dataset.count)),
  'calendar-today': ({ store }) => store.goToToday(),
  'pick-calendar-view': ({ store, el }) =>
    openMenu(el, VIEWS.map(({ id, label }) => ({ label, isOn: store.getState().calendar.view === id, act: () => store.setCalendarView(id) })), 'View'),
  'jump-to-day': ({ root, el }) => root.querySelector(`.cal-week-days [data-day="${el.dataset.day}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
  'add-entry': ({ store, el }) => openAdd(store, el.dataset.day ? { day: el.dataset.day } : {}),
  'add-on-day': ({ store, el }) => openAdd(store, { day: el.dataset.day }),
  /** An empty hour: to the half hour. */
  'add-at'({ store, el, event }) {
    const { top, height } = el.getBoundingClientRect();
    const minute = Math.min(1410, Math.max(0, Math.floor(((event.clientY - top) / height) * 48) * 30));
    openAdd(store, { day: el.dataset.day, time: clockOf(minute) });
  },
  'open-entry'({ store, id }) {
    if (typeof id === 'string' && id.startsWith('parcel:')) {
      void store.trackingOpenMail(id.slice(7), { isNarrow: isNarrow() });
      return;
    }
    void store.openEntry(id);
  },
  'close-card': ({ store }) => store.closeCard(),
  'tick-reminder': ({ store, id }) => void store.tickReminder(id),
  'agenda-key': ({ store, el }) => store.toggleAgendaKey(el.dataset.key),
  'put-off': ({ store, el, id }) => putOff(store, el, id),
  'edit-entry': ({ store }) => void editEntry(store),
  'remove-entry': ({ store, el }) => removeEntry(store, el),
  'open-linked': ({ store, id }) => store.openInPlace(id, { isNarrow: isNarrow() }),
  'ask-about-line': ({ store }) => void store.askAboutLine(store.getState().calendar.card.text),
  'line-kind': ({ store, el }) => store.changeCard({ chosenKind: el.dataset.kind }),
  'open-form'({ store }) {
    const state = store.getState();
    const { card } = state.calendar;
    openForm(store, { plan: plannedOf(state, card) || { day: card.day, time: card.time }, day: card.day, time: card.time });
  },
  'form-kind': ({ store, el, root }) => store.changeCard({ fields: { ...typed(root, store), kind: el.dataset.kind } }),
  'dismiss-waiting': ({ store, id }) => void store.dismissWaiting(id),
  'drop-suggestion': ({ store, id }) => void store.answerReminder(id, false),
  'take-suggestion'({ store, id }) {
    const one = store.getState().reminders.suggestions.find((suggestion) => suggestion.id === id);
    if (!one) return;
    const { title, day = null, time = null, end, place } = one;
    const [endDay, endTime] = end?.includes('T') ? end.split('T') : [undefined, end];
    openForm(store, { plan: { title, day, time, place, ...(endDay ? { endDay } : {}), ...(endTime ? { endTime } : {}), kind: day && homeOfNew(store.getState()) ? 'event' : 'reminder' }, suggestion: id });
  },
};

/** What is in the form now, also what was not sent yet. */
function typed(root, store) {
  const { fields } = store.getState().calendar.card;
  const form = root.querySelector('#cal-form');
  const data = Object.fromEntries([...new FormData(form)].filter(([name]) => name !== 'scope'));
  return { ...fields, ...data, allDay: form.elements.allDay.checked, ...(data.alert === undefined ? {} : { alert: data.alert === '' ? null : Number(data.alert) }) };
}

export const calendarChanges = {
  'form-all-day': ({ store, root, el }) => store.changeCard({ fields: { ...typed(root, store), allDay: el.checked } }),
  /** The end moves along with the start. */
  'form-start'({ store, root }) {
    const before = store.getState().calendar.card.fields;
    const now = typed(root, store);
    if (now.kind === 'event' && now.day) {
      const at = (day, time) => daysBetween('2000-01-01', day) * 1440 + (now.allDay ? 0 : minuteOf(time));
      const end = at(now.day, now.time) + Math.max(0, at(now.endDay || now.day, now.endTime) - at(before.day || now.day, before.time));
      Object.assign(now, { endDay: addDays('2000-01-01', Math.floor(end / 1440)), ...(now.allDay ? {} : { endTime: clockOf(end % 1440) }) });
    }
    store.changeCard({ fields: now });
  },
};

export const calendarTyping = {
  'cal-line': ({ store, el }) => store.changeCard({ text: el.value, isAsked: false, error: '', meaning: el.value.trim() ? readLine(el.value) : null }),
};

export const calendarForms = {
  async 'cal-line-form'({ store }) {
    const state = store.getState();
    const plan = plannedOf(state, state.calendar.card);
    if (!plan) return;
    const { title, day, time, endDay, endTime, repeat, place } = plan;
    if (plan.kind === 'event') await store.addEvent(wantedOf({ title, allDay: !time, day, time, endDay: endDay || day, endTime: endTime || null, place, repeat, alert: state.calendar.settings.alert }));
    else await store.addReminder({ title, ...(day ? { day } : {}), ...(day && time ? { time } : {}), ...(repeat ? { repeat } : {}), ...(place ? { note: place } : {}) });
  },
  async 'cal-form'({ store, root, form }) {
    const { card } = store.getState().calendar;
    const now = typed(root, store);
    const scope = new FormData(form).get('scope') || 'all';
    let answer;
    if (card.id) {
      const fields = now.kind === 'event' ? changedEvent(card.first, now, card) : reminderOf(now, card);
      if (!Object.keys(fields).length) return store.closeCard();
      answer = await store.changeEntry(card.id, fields, scope);
    } else if (now.kind === 'event') answer = await store.addEvent(wantedOf(now), { ...(now.calendar ? { calendar: now.calendar } : {}), ...(card.items ? { items: card.items } : {}) });
    else answer = await store.addReminder({ ...reminderOf(now, card), ...(card.items ? { items: card.items } : {}) });
    if (answer && card.suggestion) await store.answerReminder(card.suggestion, true);
  },
};

/** As the server wants it. */
function wantedOf({ title, allDay, day, time, endDay, endTime, place, note, repeat, alert }) {
  const times = allDay ? { start: day, end: endDay } : { start: `${day}T${time}`, ...(endTime ? { end: `${endDay}T${endTime}` } : {}) };
  return { title, allDay, ...times, ...(place ? { place } : {}), ...(note ? { note } : {}), ...(repeat ? { repeat } : {}), alert: alert ?? null };
}

/** Only what is different goes to the calendar, so a rule or an alert that this form cannot show stays as it was. */
function changedEvent(first, now, { isNoteCut }) {
  const changed = {};
  for (const name of ['title', 'place', ...(isNoteCut ? [] : ['note'])]) if (now[name] !== first[name]) changed[name] = now[name];
  if (now.alert !== first.alert) changed.alert = now.alert;
  if (now.repeat !== first.repeat) changed.repeat = now.repeat || null;
  if (['allDay', 'day', 'endDay', ...(now.allDay ? [] : ['time', 'endTime'])].some((name) => now[name] !== first[name])) {
    const { allDay, start, end } = wantedOf(now);
    Object.assign(changed, { allDay, start, end });
  }
  return changed;
}

const reminderOf = ({ title, day, allDay, time, repeat, note, list }) => {
  const at = !allDay && time ? time : null;
  // A time without a date is the next time that the clock says so.
  const date = day || (at ? (toToday({ time: at }).time ? civil(Date.now()).day : toTomorrow({ time: at }).day) : null);
  return { title, day: date, time: date ? at : null, repeat: repeat || null, note: note || '', ...(list ? { list } : {}) };
};

/** The backing store item for the open or selected calendar event, if any. */
export function eventItemOf(state, id = state.calendar.card?.id || state.calendar.selectedId) {
  const entry = entryIn(state, id);
  if (!entry || entry.kind !== 'event') return null;
  return state.items.find((one) => one.kind === 'event' && (one.extra?.event === entry.id || one.id === entry.id)) || null;
}

const YEAR_STEPS = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

export function moveYearFocus(event, store) {
  const button = event.target?.closest?.('[data-year-day]');
  if (!button || !Object.hasOwn(YEAR_STEPS, event.key)) return false;
  const day = addDays(button.dataset.day, YEAR_STEPS[event.key]);
  const target = button.closest('.cal-year').querySelector(`[data-year-day][data-day="${day}"]`);
  event.preventDefault?.();
  if (target) {
    store.pointAtYearDay(day);
    target.focus();
  }
  return true;
}

/** What the keys do, see frame/keys.js. */
export const calendarKeys = {
  open: ({ store }) => void store.openEntry(),
  tick: ({ store, state }) => void store.tickReminder(state.calendar.selectedId),
  edit: ({ store }) => void editEntry(store),
  later: ({ store }) => putOff(store, anchorOf(store)),
  pin({ store, state }) {
    const item = eventItemOf(state);
    if (item) store.togglePin(item.id);
  },
  addToBrief({ store, state }) {
    const item = eventItemOf(state);
    if (item) store.toggleBriefToday(item.id);
  },
  remove: ({ store }) => removeEntry(store, anchorOf(store)),
  add: ({ store }) => openAdd(store),
};
const anchorOf = (store) => document.querySelector(`.cal [data-id="${CSS.escape(store.getState().calendar.selectedId || '')}"]`) || document.querySelector('.cal-add');
