/**
 * Everything that Ask changes. It goes through the agents' door as `ask`, so it never counts as the taste of the person,
 * and it stands in “Recently changed” like every other change. Each one gives a receipt with an Undo of its own, which
 * puts back only what Ask did: when something changed the same thing later, Undo says so and leaves it.
 */
import crypto from 'node:crypto';

import { ACTIONS } from '../../contract.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { line, paragraphs } from './answer.mjs';

const KINDS = ['items', 'note', 'mail', 'highlighted', 'reminder', 'work'];
const MAX_NOTE = 20_000;
/** Of several items, the titles that a receipt or a card shows. */
export const MAX_NAMED = 4;
/** What an action on items is called once it is done, how Counterphase asks for many of them, and what it is for a mail in its mailbox. */
export const DOES = Object.freeze({
  save: { label: 'Saved', before: 'Save # items?' }, unsave: { label: 'Removed from Saved', before: 'Remove # items from Saved?' },
  pin: { label: 'Pinned to Brief', before: 'Pin # items to Brief?' }, unpin: { label: 'Unpinned', before: 'Unpin # items?' },
  addToBrief: { label: 'Added to today’s Brief', before: 'Add # items to today’s Brief?' }, removeFromBrief: { label: 'Removed from today’s Brief', before: 'Remove # items from today’s Brief?' },
  later: { label: 'Put off until later', before: 'Put off # items until later?', mail: 'later' }, done: { label: 'Marked as done', before: 'Mark # items as done?', mail: 'archive' },
  archive: { label: 'Archived', before: 'Archive # items?', mail: 'archive' }, restore: { label: 'Brought back', before: 'Bring back # items?', mail: 'inbox' },
  markRead: { label: 'Marked as read', before: 'Mark # items as read?', mail: 'read' }, markUnread: { label: 'Marked as unread', before: 'Mark # items as unread?', mail: 'unread' },
  delete: { label: 'Deleted', mail: 'bin' },
});

const gone = () => new CounterphaseError('That is no longer here.', 'not_found');

/** @param {{ ctx: any, newId: () => string }} options */
export function createActions({ ctx, newId }) {
  const { store, request, doors } = ctx;
  const door = doors.agents;

  /** What “Recently changed” got from this. Something that the person did in the same moment has other keys. */
  async function recorded(isMine, work) {
    const all = () => KINDS.flatMap((kind) => store.findChanges(kind).map((row) => ({ ...row, kind })));
    const beforeRows = all();
    const before = new Set(beforeRows.map(({ n }) => n));
    const answer = await work();
    const afterRows = all();
    const after = new Set(afterRows.map(({ n }) => n));
    const rows = afterRows.filter(({ n, keys, undo }) => !before.has(n) && isMine(keys, undo)).map(({ n }) => n);
    const undid = beforeRows.filter(({ n, keys, undo }) => !after.has(n) && isMine(keys, undo)).map(({ n }) => n);
    return { answer, rows, undid };
  }
  const areOf = (ids) => (keys) => keys.some((key) => ids.includes(key.split(':')[0]) || ids.includes(key.split(':')[1]));
  const receipt = (about) => ({ id: newId(), ...about });

  /** Tomorrow at eight, or the day that was asked, on the clock of the person. */
  function laterAt(day, zone) {
    const civil = /^\d{4}-\d{2}-\d{2}$/.test(day || '') ? day : new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(ctx.now() + 86_400_000);
    const guess = Date.parse(`${civil}T08:00:00Z`);
    const shown = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23', day: '2-digit' }).formatToParts(guess);
    const part = (type) => Number(shown.find((one) => one.type === type).value);
    const days = part('day') - Number(civil.slice(8));
    return guess - ((days > 1 ? -1 : days < -1 ? 1 : days) * 24 + part('hour') - 8) * 3_600_000;
  }

  return {
    /**
     * @param {string} action   One of DOES @param {any[]} items   As clients see them @param {{ day?: string, zone: string }} when
     * @returns {Promise<any[]>} Receipts, one for the mailboxes and one for everything else
     */
    async change(action, items, { day, zone }) {
      const receipts = [];
      const { label, mail: to } = DOES[action];
      const mails = to ? items.filter(({ kind }) => kind === 'mail') : [];
      const others = items.filter((item) => !mails.includes(item));
      const about = (some) => ({ title: line(some.slice(0, MAX_NAMED).map(({ title }) => line(title, some.length === 1 ? 200 : 60)).join(' · '), 300), count: some.length });
      if (mails.length) {
        const ids = mails.map(({ id }) => id);
        if (to === 'later') {
          const { rows } = await recorded(areOf(ids), () => request('POST', '/api/mail/asked', { ids, until: laterAt(day, zone) }, 'ask'));
          receipts.push(receipt({ label, ...about(mails), rows }));
        } else {
          const { batch, state, message } = await request('POST', '/api/mail/asked', { ids, to }, 'ask');
          if (state === 'refused') throw new CounterphaseError(message, 'conflict');
          // Nothing had to change.
          if (batch === undefined) return receipts;
          receipts.push(receipt({ label: action === 'done' ? 'Archived' : label, ...about(mails), ...(to === 'bin' ? { label: 'Moved to the bin' } : {}), ...(state === 'waiting' ? { detail: 'This change is waiting to sync with your mailbox.' } : {}), undo: { path: '/api/mail/undo', body: { batch } } }));
        }
      }
      if (others.length) {
        const ids = others.map(({ id }) => id);
        const input = action === 'delete' ? { deletedNotes: ids } : { changes: ids.map((id) => ({ id, ...ACTIONS[action === 'archive' ? 'done' : action] })) };
        const { rows, undid } = await recorded(areOf(ids), () => door.applyChanges(input, { by: 'ask' }));
        if (rows.length || undid.length || ['markRead', 'markUnread'].includes(action)) receipts.push(receipt({ label: action === 'archive' ? 'Marked as done' : label, ...about(others), ...(rows.length ? { rows } : {}) }));
      }
      return receipts;
    },

    /** @param {{ title: string, text: string, basedOn: string[] }} note */
    async addNote({ title, text, basedOn }) {
      const id = `note-local-${crypto.randomUUID()}`;
      const note = { id, title: line(title, 200), body: paragraphs(text).slice(0, MAX_NOTE), status: 'active' };
      if (!note.title || !note.body) throw new CounterphaseError('A note needs a title and text.', 'invalid_request');
      const { rows } = await recorded(areOf([id]), () => door.applyChanges({ notes: [note] }, { by: 'ask' }));
      store.setBasis('note', id, basedOn);
      return receipt({ label: 'Wrote a note', title: note.title, rows, item: id });
    },
    /** At the end of what the person wrote on an item. That item becomes private with what the text was made from. */
    async addToNote(item, text, basedOn) {
      const own = door.getItem(item.id)?.state?.userNote || '';
      const added = paragraphs(text).slice(0, MAX_NOTE);
      if (!added) throw new CounterphaseError('There is nothing to add.', 'invalid_request');
      const { rows } = await recorded(areOf([item.id]), () => door.applyChanges({ changes: [{ id: item.id, userNote: own ? `${own.trimEnd()}\n\n${added}` : added }] }, { by: 'ask' }));
      store.addBasis('note', item.id, basedOn);
      return receipt({ label: 'Added to your note', title: line(item.title, 200), rows });
    },
    async highlight(item, quote, mayFetch) {
      const { rows } = await recorded((_keys, undo) => undo?.path === '/api/reading/highlight/remove', () => request('POST', '/api/reading/asked', { item: item.id, quote, mayFetch }, 'ask'));
      return receipt({ label: 'Highlighted', title: line(item.title, 200), detail: line(quote, 160), rows });
    },
    async remind({ title, day, time, ids, zone, basedOn }) {
      const { id, undo, external, where, warning } = await request('POST', '/api/reminders/asked', { title, zone, items: ids, basedOn, ...(day ? { day, ...(time ? { time } : {}) } : {}) }, 'ask');
      const about = { label: 'Added a reminder', title: line(title, 200), detail: [day, time, warning].filter(Boolean).join(' '), ...(where ? { where: [where.label, where.list].filter(Boolean).join(' · ') } : {}) };
      // One that another app keeps is not in “Recently changed”: it is taken back where it is.
      if (external) return receipt({ ...about, ...(undo ? { undo: { path: '/api/task-apps/undo', body: { id: undo } } } : {}) });
      const row = store.findChanges('reminder').find(({ undo: step }) => step?.path === '/api/reminders/undo' && step.body?.id === undo);
      return receipt({ ...about, rows: row ? [row.n] : [], reminder: id });
    },
    async updateWork(body) {
      const { answer, rows } = await recorded((_keys, undo) => undo?.path === '/api/work/undo', () => request('POST', '/api/work/update', body, 'ask'));
      const count = (answer.stored?.length || 0) + (answer.removed?.length || 0);
      const tasks = body?.tasks || [];
      const projects = body?.projects || [];
      const titles = [...tasks, ...projects].map((one) => one?.title).filter(Boolean);
      let title = line(titles.slice(0, MAX_NAMED).map((one) => line(one, titles.length === 1 ? 200 : 60)).join(' · '), 300);
      let label = 'Updated tasks and projects';
      if (count === 1) {
        const entry = answer.stored?.[0];
        if (entry) {
          const project = projects.find(({ id }) => id === entry.id);
          const task = tasks.find(({ id }) => id === entry.id);
          const kind = project ? 'Project' : 'Task';
          label = `${kind} ${entry.revision === 1 ? 'added' : 'updated'}`;
          title = line((project || task)?.title, 200);
        } else {
          label = 'Removed a task or project';
          title = '';
        }
      }
      const rec = rows.length
        ? receipt({ label, ...(title ? { title } : {}), ...(count > 1 ? { count } : {}), rows })
        : null;
      return { answer, receipt: rec };
    },

    /** Always as the person, who pressed it. @param {import('./book.mjs').Receipt} one */
    async undo({ rows = [], undo, undos = [], undone }) {
      const steps = undos.length ? undos : undo ? [undo] : [];
      if (undone || (!rows.length && !steps.length)) throw new CounterphaseError('This can no longer be undone.', 'conflict');
      for (const step of steps) await request('POST', step.path, step.body, 'person');
      for (const n of [...rows].reverse()) await request('POST', '/api/keep/changes/undo', { n }, 'person');
    },
    /** Undone somewhere else, such as in “Recently changed”. */
    isUndone: ({ rows = [], undone }) => Boolean(undone) || (rows.length > 0 && !rows.some((n) => KINDS.some((kind) => store.findChanges(kind).some((row) => row.n === n)))),
    gone,
  };
}
