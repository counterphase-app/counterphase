/** One reminder in one form, wherever it lives: Counterphase, Todoist or Apple Reminders. */
import { addDays, civil, clockOf, minuteOf, weekdayOf } from '../calendar/days.js';

const OUTSIDE = /^(?:todoist|apple-reminders):/;
/** Kept in a connected app, and not in Counterphase. */
export const isOutside = (id) => OUTSIDE.test(String(id));
export const appOf = (id) => (String(id).startsWith('todoist:') ? 'Todoist' : String(id).startsWith('apple-reminders:') ? 'Apple Reminders' : 'Counterphase');

/** @returns {{ id: string, title: string, note: string, day: string | null, time: string | null, app: string, isRepeating: boolean } | null} */
export function recordOf(state, id) {
  if (isOutside(id)) {
    const task = state.taskApps?.tasks.find((one) => one.id === id);
    return task ? { id, title: task.title, note: task.note || '', day: task.dueDay || null, time: task.dueTime || null, app: appOf(id), isRepeating: Boolean(task.recurring) } : null;
  }
  const one = state.reminders?.open.find((reminder) => reminder.id === id);
  if (!one) return null;
  const at = one.hasTime ? civil(one.dueAt) : { day: one.day ?? null, minute: null };
  return { id, title: one.title, note: one.note || '', day: at.day, time: at.minute === null ? null : clockOf(at.minute), app: 'Counterphase', isRepeating: Boolean(one.repeat) };
}

/** The late ones that can be moved together. One that repeats in another app keeps its date there. */
export function overdueIds(state) {
  const hidden = new Set((state.reminders?.lists || []).filter(({ isShown }) => isShown === false).map(({ name }) => name));
  const own = (state.reminders?.open || []).filter((one) => one.isOverdue && !hidden.has(one.list)).map(({ id }) => id);
  const outside = (state.taskApps?.tasks || []).filter((task) => task.isOverdue && !task.done && !task.recurring).map(({ id }) => id);
  return [...own, ...outside];
}

/** A time came today and the reminder is still open: it stands above everything else. */
export const isDueNow = (one, now = Date.now()) => Boolean(one.hasTime && one.dueAt <= now && civil(one.dueAt).day === civil(now).day);

/** "Today" keeps a time that is still to come. A time that has passed is dropped, so it is not late at once. */
export function toToday(record, now = Date.now()) {
  const { day, minute } = civil(now);
  return { day, time: record.time && minuteOf(record.time) > minute ? record.time : null };
}
export const toTomorrow = (record, now = Date.now()) => ({ day: addDays(civil(now).day, 1), time: record.time });
/** Monday of next week. */
export const toNextWeek = (record, now = Date.now()) => {
  const { day } = civil(now);
  return { day: addDays(day, ((8 - weekdayOf(day)) % 7) || 7), time: record.time };
};
