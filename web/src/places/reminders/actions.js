/** Clicks, changes and forms of reminders: the row menu, its window, "Move all to today" and the one-line add. */
import { isInside } from '../../frame/actions.js';
import { openMenu } from '../../shared/menu.js';
import { civil, shortDay } from '../calendar/days.js';
import { readLine } from '../calendar/plainWords.js';
import { recordOf, toNextWeek, toToday, toTomorrow } from './record.js';


export function openReminderMenu(store, anchor, id) {
  const record = recordOf(store.getState(), id);
  if (!record) return;
  const today = civil(Date.now()).day;
  const move = (label, to) => ({
    label, note: [shortDay(to.day, today), to.time].filter(Boolean).join(' · '), icon: 'clock',
    act: () => void store.reminderMove(id, to),
  });
  openMenu(anchor, [
    move('Today', toToday(record)),
    move('Tomorrow', toTomorrow(record)),
    move('Next week', toNextWeek(record)),
    { label: 'Pick date and time', icon: 'calendar', act: () => store.openReminderDialog('when', id) },
    null,
    { label: 'Edit', icon: 'text', act: () => store.openReminderDialog('edit', id) },
    { label: 'Delete', icon: 'trash', act: () => store.openReminderDialog('delete', id) },
  ], 'Change reminder');
}

export const remindersActions = {
  'reminder-menu': ({ store, el, id }) => openReminderMenu(store, el, id),
  'reminders-all-today': ({ store }) => void store.moveOverdueToToday(),
  'close-reminder-dialog'({ store, el, event }) {
    if (el?.matches?.('.modal-backdrop') && isInside(el, event)) return;
    store.closeReminderDialog();
  },
};

export const remindersChanges = {
  'reminders-new-app': ({ store, el }) => void store.chooseNewReminders(el.value),
  'reminders-new-list': ({ store, el }) => void store.chooseNewReminders(el.dataset.app, el.value),
};

export const remindersForms = {
  'reminder-row-form'({ store, form }) {
    const { dialog } = store.getState().reminderRows;
    if (!dialog) return;
    const read = (name) => form.elements[name]?.value;
    store.closeReminderDialog();
    if (dialog.kind === 'delete') return void store.reminderDelete(dialog.id);
    const time = read('time') || null;
    // A time without a date is the next time that the clock says so.
    const day = read('day') || (time ? (toToday({ time }).time ? civil(Date.now()).day : toTomorrow({ time }).day) : null);
    if (dialog.kind === 'when') return void store.reminderMove(dialog.id, { day, time: day ? time : null });
    void store.reminderEdit(dialog.id, { title: read('title').trim(), note: read('note'), day, time: day ? time : null });
  },
  'glance-reminder-form'({ store, form }) {
    const field = form.elements.line;
    const line = field.value.trim();
    if (!line) return;
    const { title, day, time, repeat, place } = readLine(line);
    field.value = '';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    void store.addReminder({ title: title || 'Reminder', ...(day ? { day } : {}), ...(day && time ? { time } : {}), ...(repeat ? { repeat } : {}), ...(place ? { note: place } : {}) });
  },
};
