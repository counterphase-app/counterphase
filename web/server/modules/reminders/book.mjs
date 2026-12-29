/**
 * The reminders of the person, each in one list. What they ticked off stays for a year. A repeating one that is ticked
 * off leaves a copy behind and moves on to its next time.
 *
 * @typedef {import('./due.mjs').Reminder} Reminder
 */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import { readCivil, readRepeat } from '../calendar/wanted.mjs';
import { dayAt, nextWhen, whenOf } from './due.mjs';

const DAY_MS = 86_400_000;
const DONE_MS = 365 * DAY_MS;
const MAX_OPEN = 1000;
const MAX_ITEMS = 10;
/** What “Recently changed” calls it. */
const ROW = 'reminder';
const TICKED = 'Ticked off a reminder';
export const FIRST_LIST = 'Reminders';

const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const newId = () => `reminder-${crypto.randomBytes(8).toString('hex')}`;

/** @param {any} body @param {string} zone @returns {import('./due.mjs').When} */
export function readWhen({ day, time }, zone) {
  if (time === undefined || time === null || time === '') {
    readCivil(day, { isDay: true });
    return { day };
  }
  readCivil(`${day}T${time}`, { isDay: false });
  return { day, time, zone };
}

/** @param {{ store: any, now: () => number, here: () => string, onChange: () => void }} options */
export function openReminders({ store, now, here, onChange }) {
  const saved = store.readRecords('reminders');
  /** @type {Record<string, Reminder>} */
  let reminders = Object.fromEntries(Object.entries(saved).filter(([, one]) => one.title));
  /** Suggestions of agents, see suggestions.mjs. */
  let suggestions = Object.fromEntries(Object.entries(saved).filter(([, one]) => !one.title));

  let version = 0;
  function write(next) {
    version += 1;
    const oldest = now() - DONE_MS;
    const value = { reminders, suggestions, ...next };
    value.reminders = Object.fromEntries(Object.entries(value.reminders).filter(([, one]) => !one.doneAt || one.doneAt > oldest));
    store.saveRecords({ reminders: { ...value.reminders, ...value.suggestions } });
    for (const id of Object.keys(value.reminders)) if (!reminders[id]) store.markDeleted(ROW, id, false);
    ({ reminders, suggestions } = value);
    onChange();
  }

  const withPatch = (patch) => ({ reminders: Object.fromEntries(Object.entries({ ...reminders, ...patch }).filter(([, one]) => one)) });

  /** Changes some reminders together. Null removes one. @param {string} label @param {Record<string, Reminder | null>} patch @param {'person' | 'ask'} [by] @returns {string}   For Undo */
  function change(label, patch, by = 'person') {
    const id = crypto.randomBytes(8).toString('hex');
    const was = Object.fromEntries(Object.keys(patch).map((one) => [one, reminders[one] || null]));
    const gone = Object.keys(patch).filter((one) => !patch[one]);
    write(withPatch(patch));
    // A backup must not bring back what the person deleted.
    for (const one of gone) store.markDeleted(ROW, one);
    const keyed = (value) => Object.fromEntries(Object.keys(patch).map((one) => [`${ROW}:${one}`, value]));
    store.recordChange({
      kind: ROW, by, label, title: (Object.values(patch).find(Boolean) || Object.values(was).find(Boolean)).title,
      before: keyed(null), after: keyed(id), undo: { path: '/api/reminders/undo', body: { id }, was, ...(gone.length ? { gone } : {}) },
    });
    return id;
  }

  const open = () => Object.values(reminders).filter(({ doneAt }) => !doneAt);
  function find(id) {
    const reminder = typeof id === 'string' && Object.hasOwn(reminders, id) ? reminders[id] : null;
    if (!reminder) throw new CounterphaseError('That reminder is no longer there.', 'not_found');
    return reminder;
  }

  /** @param {any} body @param {Partial<Reminder>} [before] @returns {Partial<Reminder>} */
  function readFields(body, before = {}) {
    const next = { ...before };
    if (body.title !== undefined || !before.title) next.title = cleanLine(body.title, 300);
    if (!next.title) throw invalid('Say what to remind you of.');
    if (body.note !== undefined) {
      if (typeof body.note !== 'string' || body.note.length > 8000) throw invalid('That note is too long.');
      next.note = body.note.trim();
    }
    if (body.list !== undefined || !before.list) next.list = cleanLine(body.list, 40) || FIRST_LIST;
    if (body.day !== undefined) {
      delete next.later;
      delete next.first;
      if (body.day) next.when = readWhen(body, body.zone);
      else delete next.when;
    }
    if (body.repeat !== undefined) next.repeat = readRepeat(body.repeat);
    if (next.repeat) {
      next.when ||= { day: dayAt(now(), here()) };
      next.first ||= next.when.day;
    }
    for (const name of ['note', 'repeat']) if (!next[name]) delete next[name];
    return next;
  }

  return {
    open,
    /** Another number after every change. */
    version: () => version,
    done: () => Object.values(reminders).filter(({ doneAt }) => doneAt).sort((a, b) => b.doneAt - a.doneAt),
    find,
    lists: () => [...new Set([FIRST_LIST, ...open().map(({ list }) => list)])],
    suggestions: () => Object.values(suggestions),
    setSuggestions: (next) => write({ suggestions: next }),

    /** @param {any} body @param {string[]} items @param {'person' | 'ask'} [by] @param {string[]} [basedOn]   What Ask knew when it wrote this */
    add(body, items, by, basedOn = []) {
      if (open().length >= MAX_OPEN) throw invalid(`There can be ${MAX_OPEN} open reminders. Tick some off first.`);
      const at = now();
      const id = newId();
      const reminder = { id, ...readFields(body), ...(items.length ? { items: items.slice(0, MAX_ITEMS) } : {}), ...(basedOn.length ? { basedOn } : {}), createdAt: at, changedAt: at };
      return { undo: change('Added a reminder', { [id]: reminder }, by), id };
    },
    change: (id, body) => ({ undo: change('Changed a reminder', { [id]: { ...find(id), ...without(find(id), readFields(body, find(id))), changedAt: now() } }), id }),
    remove: (id) => ({ undo: change('Deleted a reminder', { [find(id).id]: null }), id }),
    tick(id) {
      const reminder = find(id);
      const at = now();
      if (reminder.doneAt) return { undo: null, id };
      const next = nextWhen(reminder, at, here());
      if (!next) return { undo: change(TICKED, { [id]: { ...reminder, doneAt: at, changedAt: at } }), id };
      const { later, ...rest } = reminder;
      const copy = { ...rest, id: newId(), of: id, when: whenOf(reminder), doneAt: at, changedAt: at };
      delete copy.repeat;
      delete copy.first;
      return { undo: change(TICKED, { [id]: { ...rest, when: next, changedAt: at }, [copy.id]: copy }), id, next };
    },
    /** Back on the list, without its repeat when that went on by itself. */
    reopen(id) {
      const { doneAt, of, ...rest } = find(id);
      return { undo: change('Brought back a reminder', { [id]: { ...rest, changedAt: now() } }), id };
    },
    snooze: (id, when) => ({ undo: change('Put off a reminder', { [id]: { ...find(id), later: when, changedAt: now() } }), id }),
    /** For 30 days, see “Recently changed”. Not when the same reminder was changed again since. */
    undo(id) {
      const rows = store.findChanges(ROW);
      const at = rows.findIndex(({ undo }) => undo.body.id === id);
      if (at < 0) throw new CounterphaseError('That change can no longer be undone.', 'conflict');
      const { n, keys, undo } = rows[at];
      if (rows.slice(at + 1).some((later) => later.keys.some((key) => keys.includes(key)))) throw new CounterphaseError('This reminder was changed again since. Undo that first.', 'conflict');
      write(withPatch(undo.was));
      for (const [one, before] of Object.entries(undo.was)) if (!before) store.markDeleted(ROW, one);
      store.endChange(n, { isUndone: true });
    },
  };
}

/** Fields that the change took away are set to undefined, so that they leave. */
const without = (before, next) => ({ ...Object.fromEntries(Object.keys(before).filter((name) => !(name in next)).map((name) => [name, undefined])), ...next });
