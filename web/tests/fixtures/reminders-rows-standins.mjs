/**
 * Loaded with task-apps-standins.mjs: the Apple Reminders provider with an invented helper in place of the real one. It is never
 * launched and never asks macOS anything. The records have the fields the helper sends (RemindersHelperCore, ReminderTask):
 * what is not set is left out, and there is no field for a URL.
 */
import { registerHooks } from 'node:module';

const day = (offset) => {
  const at = new Date(Date.now() + offset * 86_400_000);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
};
export const LISTS = [{ id: 'l-home', name: 'Boat & home jobs ⛵️', isDefault: true }, { id: 'l-short', name: 'Shed', isDefault: false }];
const of = (id, title, extra = {}, list = LISTS[0]) => ({ id, title, recurring: false, listId: list.id, listName: list.name, done: false, ...extra });
const NOTES = Array.from({ length: 30 }, (_, line) => `Note line ${line + 1}: measure twice, cut once.`).join('\n');
export const RECORDS = [
  of('r-none', 'Sort the rope locker'),
  of('r-later', 'Order varnish', { dueDay: day(3) }),
  of('r-t1', 'Buy tea', { dueDay: day(0) }),
  of('r-t2', 'Ring the sailmaker about the torn genoa, the missing battens and the quote for a new cover before the yard closes', { dueDay: day(0) }),
  of('r-t3', 'Plan the shelf', { dueDay: day(0), note: NOTES }, LISTS[1]),
  of('r-t4', 'Read https://harbour.example/tide-tables/2027/january?view=full&station=inner-basin', { dueDay: day(0), note: 'https://harbour.example/a' }),
  of('r-t5', 'Water the plants', { dueDay: day(0), recurring: true }, LISTS[1]),
  of('r-o1', 'Pay the mooring fee', { dueDay: day(-1) }),
  of('r-o2', 'Return the ladder', { dueDay: day(-6), dueTime: '09:30', dueAtMs: new Date(`${day(-6)}T09:30`).getTime() }, LISTS[1]),
  of('r-o3', 'Renew the harbour pass', { dueDay: day(-2), note: NOTES }),
];

let tasks = RECORDS;
let refuseNext = process.env.COUNTERPHASE_REMINDERS_REFUSE || '';
export async function answer({ cmd, id }) {
  if (cmd === 'status') return { ok: true, state: 'authorized' };
  if (cmd === 'list') return { ok: true, lists: LISTS, tasks };
  if (cmd === 'complete') {
    if (id === refuseNext) {
      refuseNext = '';
      return { ok: false, error: 'failed', message: 'Apple Reminders could not complete that reminder.' };
    }
    tasks = tasks.filter((one) => one.id !== id);
    return { ok: true, id, recurring: false };
  }
  return { ok: false, error: 'invalid_request', message: 'Not in this stand-in.' };
}

if (process.env.COUNTERPHASE_REMINDERS_STANDINS === '1') {
  const target = new URL('../../server/modules/task-apps/providers/apple-reminders.mjs', import.meta.url).href;
  registerHooks({
    load(url, context, nextLoad) {
      if (url !== target) return nextLoad(url, context);
      const original = JSON.stringify(`${url}?reminders-original`);
      return { format: 'module', shortCircuit: true, source: `export * from ${original};
import { createAppleRemindersProvider as create } from ${original};
import { answer } from ${JSON.stringify(import.meta.url)};
export const createAppleRemindersProvider = (options) => create({ ...options, platform: 'darwin', available: true, sendCommand: answer,
  launchHelper: async () => { throw new Error('The real helper is never launched in a test.'); } });` };
    },
  });
}
