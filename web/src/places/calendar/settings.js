/** The rows of the calendar in Settings. The server keeps them for every device, except the notifications. */
import { escapeHtml } from '../../shared/html.js';
import { homeOfNew, homesOf } from './card.js';
import { ALERTS } from './when.js';

const TONES = [['green', 'Green'], ['blue', 'Blue'], ['amber', 'Amber'], ['violet', 'Violet'], ['coral', 'Coral'], ['teal', 'Teal'], ['rose', 'Rose'], ['grey', 'Grey']];
const hasCalendars = (state) => Boolean(state.calendar?.calendars.length);
const setOf = (name, read = (value) => value) => ({ store }, value) => void store.chooseForCalendar({ [name]: read(value) });
const canNotify = () => typeof globalThis.Notification === 'function';

const toggle = (action, id, label, isOn) => `<button type="button" role="switch" class="switch" id="${action}-${escapeHtml(id)}" data-action="${action}" data-id="${escapeHtml(id)}" aria-checked="${isOn}" aria-label="${escapeHtml(label)}"><i></i></button>`;

const renderCalendars = ({ calendar }) => `
  <ul class="choice-list">${calendar.calendars.map(({ id, name, tone, isShown, canWrite }) => `
    <li data-key="calendar-${escapeHtml(id)}"><b class="cal-colour tone-${tone}">${escapeHtml(name)}</b>${canWrite ? '' : '<span class="setting-note">Read-only</span>'}
      <span class="choice-tools"><select id="calendar-tone-${escapeHtml(id)}" data-action="calendar-tone" data-id="${escapeHtml(id)}" aria-label="Colour of ${escapeHtml(name)}">${TONES.map(([value, label]) => `<option value="${value}" ${value === tone ? 'selected' : ''}>${label}</option>`).join('')}</select>
        ${toggle('toggle-calendar', id, name, isShown)}</span></li>`).join('')}</ul>`;

const renderLists = ({ reminders }) => `
  <ul class="choice-list">${reminders.lists.map(({ name, isShown }) => `<li data-key="list-${escapeHtml(name)}"><b>${escapeHtml(name)}</b>${toggle('toggle-list', name, name, isShown)}</li>`).join('')}</ul>`;

const renderNewEvents = (state) => `<select id="calendar-new" data-action="calendar-new" aria-label="New events go to">${homesOf(state).map(({ id, name }) => `<option value="${escapeHtml(id)}" ${id === homeOfNew(state).id ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('')}</select>`;

/** Counterphase, and the connected apps with their lists or projects. */
function placesForReminders({ taskApps }) {
  return [
    ...(taskApps?.appleReminders?.available && taskApps.appleReminders.connected ? [{ id: 'apple-reminders', name: 'Apple Reminders', word: 'List', lists: taskApps.appleReminders.lists, first: 'Default list' }] : []),
    ...(taskApps?.todoist?.connected ? [{ id: 'todoist', name: 'Todoist', word: 'Project', lists: taskApps.todoist.projects, first: 'Inbox' }] : []),
    { id: 'counterphase', name: 'Counterphase', lists: [] },
  ];
}
const newRemindersIn = (state) => placesForReminders(state).find(({ id }) => id === state.taskApps?.newIn?.provider) || placesForReminders(state).at(-1);

function renderNewReminders(state) {
  const to = newRemindersIn(state);
  const listId = state.taskApps?.newIn?.listId || '';
  const option = (value, label, isOn) => `<option value="${escapeHtml(value)}" ${isOn ? 'selected' : ''}>${escapeHtml(label)}</option>`;
  const main = (to.lists || []).find((list) => list.isInbox);
  return `<span class="choice-tools"><select id="reminders-new-app" data-action="reminders-new-app" aria-label="New reminders go to">${placesForReminders(state).map(({ id, name }) => option(id, name, id === to.id)).join('')}</select>${to.word
    ? `<select id="reminders-new-list" data-action="reminders-new-list" data-app="${to.id}" aria-label="${to.word} for new reminders">${[option('', main?.name || to.first, !listId), ...(to.lists || []).filter((list) => !list.isInbox).map(({ id, name }) => option(id, name, id === listId))].join('')}</select>` : ''}</span>`;
}

export const calendarControls = { calendars: renderCalendars, newEvents: renderNewEvents, newReminders: renderNewReminders, reminderLists: renderLists };

/** @type {any[]} */
export const CALENDAR_SETTINGS = [
  {
    id: 'brief.calendars', title: 'Calendars', note: 'Which ones you see, and their colour. A calendar that is off stays connected.',
    synonyms: ['agenda', 'show', 'hide', 'colour', 'color', 'events', 'ical', 'caldav'],
    isShown: hasCalendars, value: ({ calendar }) => `${calendar.calendars.filter(({ isShown }) => isShown).length} of ${calendar.calendars.length}`, control: { kind: 'custom', name: 'calendars' },
  },
  {
    id: 'brief.lists', title: 'Lists of reminders', note: 'A list that is off is not in your calendar and not under “Needs you”.',
    synonyms: ['reminder', 'to do', 'task', 'todo', 'hide', 'show'],
    isShown: (state) => Boolean(state.reminders), value: ({ reminders }) => `${reminders.lists.filter(({ isShown }) => isShown).length} of ${reminders.lists.length}`, control: { kind: 'custom', name: 'reminderLists' },
  },
  {
    id: 'brief.newReminders', title: 'New reminders go to',
    note: 'Also the ones that Ask or an agent adds. Counterphase can only alert you while it is running. A connected reminders app alerts you on all your devices.',
    synonyms: ['default list', 'project', 'alert', 'where to add'],
    isShown: (state) => Boolean(state.isServerMode && state.reminders),
    value: (state) => newRemindersIn(state).name, control: { kind: 'custom', name: 'newReminders' },
  },
  {
    id: 'brief.newIn', title: 'New events go to', note: 'Only calendars that you can change are in this list.',
    synonyms: ['default calendar', 'add', 'create', 'appointment'],
    isShown: (state) => homesOf(state).length > 1,
value: (state) => homeOfNew(state).name, control: { kind: 'custom', name: 'newEvents' },
  },
  {
    id: 'brief.alert', title: 'Alert for new events', note: 'You can choose another one for each event.',
    synonyms: ['alarm', 'reminder before', 'warning', 'minutes before'],
    isShown: hasCalendars,
    control: {
      kind: 'choice', options: ALERTS.filter(([id]) => [null, 5, 10, 15, 30, 60].includes(id)).map(([id, label]) => ({ value: String(id), label })),
      value: ({ calendar }) => String(calendar.settings.alert), set: setOf('alert', (value) => (value === 'null' ? null : Number(value))),
    },
  },
  {
    id: 'brief.weekStart', title: 'The week starts on', note: '',
    synonyms: ['monday', 'sunday', 'first day', 'week', 'locale'],
    isShown: (state) => Boolean(state.calendar) && state.calendar.version !== null,
    control: { kind: 'choice', options: [{ value: 'locale', label: 'As in your country' }, { value: 'monday', label: 'Monday' }, { value: 'sunday', label: 'Sunday' }], value: ({ calendar }) => calendar.settings.weekStart, set: setOf('weekStart') },
  },
  {
    id: 'brief.notifications', title: 'Notifications', note: 'Get event and reminder notifications in this browser while Counterphase is open.',
    synonyms: ['alert', 'sound', 'pop-up', 'notify', 'message', 'browser'],
    isShown: (state) => Boolean(state.isServerMode && state.reminders),
    control: {
      kind: 'switch', value: ({ calendar }) => calendar.hasNotices,
      set: ({ store }, isOn) => void chooseNotices(store, isOn),
    },
  },
];

async function askPermission() {
  if (!canNotify() || typeof globalThis.Notification.requestPermission !== 'function') return 'denied';
  try {
    return (await globalThis.Notification.requestPermission()) || 'denied';
  } catch {
    return 'denied';
  }
}

/** The browser asks the person itself, and only after a click. @returns {Promise<boolean>} Whether it is as they chose */
export async function chooseNotices(store, isOn) {
  const isAllowed = isOn && (await askPermission()) === 'granted';
  store.setNotices(isAllowed, isOn && !isAllowed ? 'Your browser does not allow notifications for Counterphase. Change that in the settings of your browser first.' : undefined);
  return isAllowed === isOn;
}

export const calendarSettingsChanges = {
  'calendar-new': ({ store, el }) => void store.chooseForCalendar({ newIn: el.value }),
  'calendar-tone': ({ store, el }) => void store.chooseForCalendar({ tone: { calendar: el.dataset.id, tone: el.value } }),
};
/** Switches are buttons, so they are clicks. */
export const calendarSettingsActions = {
  'toggle-calendar': ({ store, el, id }) => void store.chooseForCalendar({ [el.getAttribute('aria-checked') === 'true' ? 'hide' : 'show']: id }),
  'toggle-list': ({ store, el, id }) => void store.chooseForCalendar({ [el.getAttribute('aria-checked') === 'true' ? 'hide' : 'show']: id }, 'reminders'),
};
