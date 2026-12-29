/**
 * Events and reminders in one form for every view.
 *
 * @typedef {{
 *   id: string, kind: 'event' | 'reminder', title: string, tone: string, day: string | null, lastDay: string | null,
 *   from: number | null, to: number | null, place?: string, isDone?: boolean, isOverdue?: boolean, source: any,
 * }} Entry   `from` and `to` are minutes of the first and the last day. Null for a whole day. A reminder has no `to`
 */
import { civil, clockOf, daysBetween, minuteOf } from './days.js';

let known = { events: null, calendars: null, reminders: null, tracking: null, taskApps: null, entries: [] };

/** @returns {Entry[]}   Sorted by time, and made again only when something changed */
export function entriesOf(state) {
  const { events, calendars } = state.calendar;
  const { reminders } = state;
  const tracking = state.server?.tracking || null;
  const taskApps = state.taskApps?.tasks || null;
  if (known.events === events && known.calendars === calendars && known.reminders === reminders && known.tracking === tracking && known.taskApps === taskApps) return known.entries;
  const tones = new Map(calendars.map(({ id, tone }) => [id, tone]));
  const entries = [...events.map((event) => ofEvent(event, tones.get(event.calendar) || 'today')), ...remindersOf(reminders), ...taskAppEntriesOf(state.taskApps), ...parcelsOf(tracking)].sort(byTime);
  known = { events, calendars, reminders, tracking, taskApps, entries };
  return entries;
}

const byTime = (a, b) => (a.day || '9').localeCompare(b.day || '9') || (a.from ?? -1) - (b.from ?? -1) || (b.lastDay || '').localeCompare(a.lastDay || '') || a.title.localeCompare(b.title);

function ofEvent(event, tone) {
  const { id, title, start, end, allDay, day, lastDay, place } = event;
  const base = { id, kind: /** @type {const} */ ('event'), title, tone, ...(place ? { place } : {}), source: event };
  if (allDay) return { ...base, day, lastDay, from: null, to: null };
  const [first, last] = [civil(start), civil(end)];
  // Until midnight is still the same day.
  const isMidnight = last.minute === 0 && end > start;
  return { ...base, day: first.day, lastDay: isMidnight ? civil(end - 1).day : last.day, from: first.minute, to: isMidnight ? 1440 : last.minute };
}

function remindersOf(reminders) {
  if (!reminders) return [];
  const shown = new Set(reminders.lists.filter(({ isShown }) => isShown).map(({ name }) => name));
  const make = (reminder) => {
    const due = reminder.hasTime ? civil(reminder.dueAt) : { day: reminder.day ?? null, minute: null };
    return {
      id: reminder.id, kind: /** @type {const} */ ('reminder'), title: reminder.title, tone: reminder.isOverdue ? 'overdue' : 'today', day: due.day, lastDay: due.day, from: due.minute, to: null,
      isDone: Boolean(reminder.doneAt), isOverdue: Boolean(reminder.isOverdue), source: reminder,
    };
  };
  return [...reminders.open, ...reminders.done.filter(({ day }) => day)].filter(({ list, doneAt }) => doneAt || shown.has(list)).map(make);
}

function taskAppEntriesOf(taskApps) {
  const anyOn = Boolean(taskApps?.todoist?.connected || (taskApps?.appleReminders?.available && taskApps?.appleReminders?.connected));
  if (!anyOn || !Array.isArray(taskApps.tasks)) return [];
  return taskApps.tasks.filter((task) => task && !task.done).map((task) => ({
    id: task.id,
    kind: /** @type {const} */ ('task-app'),
    title: task.title,
    tone: task.isOverdue ? 'overdue' : 'today',
    day: task.dueDay || null,
    lastDay: task.dueDay || null,
    from: task.dueTime ? minuteOf(task.dueTime) : null,
    to: null,
    place: task.project || '',
    isDone: false,
    isOverdue: Boolean(task.isOverdue),
    source: task,
  }));
}

/** Active deliveries with an expected date appear on their day in Upcoming/Calendar (Mac commit 9a49658b & mac-inventory.md). */
function parcelsOf(tracking) {
  const cards = tracking?.cards;
  if (!Array.isArray(cards)) return [];
  const out = [];
  for (const card of cards) {
    const t = card?.tracker;
    // Only a parcel that is really expected: an unclear one (old news, no state) stays in the parcel panel.
    if (!t || card.delivered || card.needsCheck || t.kind !== 'delivery') continue;
    if (typeof t.eta !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(t.eta)) continue;
    out.push({
      id: `parcel:${card.id}`,
      kind: /** @type {const} */ ('parcel'),
      title: card.title || 'A parcel',
      tone: 'saved',
      day: t.eta,
      lastDay: t.eta,
      from: null,
      to: null,
      place: t.carrier || t.status || '',
      isDone: false,
      isOverdue: Boolean(card.late),
      source: card,
    });
  }
  return out;
}

/** @param {Entry[]} entries @param {string} day */
export const onDay = (entries, day) => entries.filter((entry) => entry.day && entry.day <= day && entry.lastDay >= day);

/** Something without an hour on this day: a whole day, the days between, a reminder for the day. */
export const isAnyTime = (entry, day) => entry.from === null || (entry.day < day && entry.lastDay > day);
export const fromOn = (entry, day) => (entry.day < day ? 0 : entry.from);
export const toOn = (entry, day) => (entry.kind === 'reminder' ? entry.from : entry.lastDay > day ? 1440 : entry.to);

/** What a person still has to do, with what was left from before on today. */
export function dayOf(state, day, today) {
  const all = onDay(entriesOf(state), day);
  const isLateHere = (entry) => entry.kind === 'reminder' || (entry.kind === 'parcel' && entry.source?.briefDay === 'late');
  const late = day === today ? entriesOf(state).filter((entry) => isLateHere(entry) && !entry.isDone && entry.day && entry.day < today) : [];
  return {
    any: [...late, ...all.filter((entry) => isAnyTime(entry, day))],
    timed: all.filter((entry) => !isAnyTime(entry, day)).sort((a, b) => fromOn(a, day) - fromOn(b, day) || toOn(b, day) - toOn(a, day)),
  };
}

/** The gaps of two hours or more between eight and twenty-two, that are not over yet. */
export function freeTime(timed, day, { from = 480 } = {}) {
  const gaps = [];
  let at = Math.max(480, from);
  for (const entry of timed.filter(({ kind }) => kind === 'event')) {
    const start = fromOn(entry, day);
    if (start - at >= 120) gaps.push({ from: at, to: start });
    at = Math.max(at, toOn(entry, day));
  }
  if (1320 - at >= 120) gaps.push({ from: at, to: 1320 });
  return gaps;
}

/** Without a calendar nobody knows what is free, so nothing is said about it. */
export function calendarCoversDay(calendar, day) {
  const range = calendar?.loaded;
  return Boolean(range && range.version === calendar.version && range.from <= day && day < range.to
    && range.zone === Intl.DateTimeFormat().resolvedOptions().timeZone);
}

export const knowsFree = (state) => state.calendar.calendars.some(({ isShown }) => isShown !== false);

/** One line for a day: "Free all day", "Free until 11:00", "Free after 17:15". */
export function describeFree(timed, any, day, options) {
  const events = timed.filter(({ kind }) => kind === 'event');
  if (!events.length) return any.some(({ kind }) => kind === 'event') ? '' : 'Free all day';
  const gaps = freeTime(timed, day, options);
  const last = gaps.at(-1);
  if (last?.to === 1320) return `Free after ${clockOf(last.from)}`;
  const [first] = gaps;
  return first ? (first.from <= Math.max(480, options?.from ?? 0) ? `Free until ${clockOf(first.to)}` : `Free ${clockOf(first.from)} to ${clockOf(first.to)}`) : 'A full day';
}

/** Describe the current calendar state before looking further ahead. */
export function describeNow(entries, day, minute) {
  const events = entries.filter(entry => entry.kind === 'event' && entry.source?.isBusy !== false);
  const current = events.filter(entry => isAnyTime(entry, day) || (fromOn(entry, day) <= minute && toOn(entry, day) > minute));
  const timed = current.filter(entry => !isAnyTime(entry, day));
  if (timed.length) return `Busy until ${clockOf(Math.max(...timed.map(entry => toOn(entry, day))))}`;
  if (current.length) return 'Busy all day';
  const next = events.filter(entry => fromOn(entry, day) > minute).sort((a, b) => fromOn(a, day) - fromOn(b, day))[0];
  if (next) return `Clear until ${clockOf(fromOn(next, day))} · ${next.title}`;
  return events.length ? 'Clear for the rest of today' : 'Clear all day';
}

/**
 * Beside each other when they take place at the same time.
 * @param {{ from: number, to: number }[]} blocks   Sorted by start @returns {{ lane: number, lanes: number }[]}
 */
export function layOut(blocks) {
  const places = [];
  let group = [];
  let until = -1;
  const close = () => {
    const lanes = Math.max(0, ...group.map((index) => places[index].lane + 1));
    for (const index of group) places[index].lanes = lanes;
    group = [];
  };
  blocks.forEach((block, index) => {
    if (block.from >= until && group.length) close();
    const taken = new Set(group.filter((other) => blocks[other].to > block.from).map((other) => places[other].lane));
    let lane = 0;
    while (taken.has(lane)) lane += 1;
    places[index] = { lane, lanes: 1 };
    group.push(index);
    until = Math.max(group.length === 1 ? -1 : until, block.to);
  });
  close();
  return places;
}

/** When it is, in words: `10:00 to 11:00`, `All day`, `Friday 18 December to Sunday 20 December`. */
export function hoursOf(entry) {
  if (entry.kind === 'reminder') return entry.from === null ? '' : clockOf(entry.from);
  if (entry.from === null) return daysBetween(entry.day, entry.lastDay) ? `${daysBetween(entry.day, entry.lastDay) + 1} days` : 'All day';
  return entry.source.end > entry.source.start ? `${clockOf(entry.from)} to ${clockOf(entry.to)}` : clockOf(entry.from);
}
