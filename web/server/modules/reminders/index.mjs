/**
 * Counterphase's own reminders. Each has one home, here: a reminder of another app would be read there and never copied.
 * A new one goes where the person chose under “New reminders go to” (the task apps feature knows that): then it is made
 * in that app and never kept here as well.
 * A reminder made from items is for agents only while they may see every one of those, also after an item is gone.
 */
import { MAX_BASIS } from '../../based-on.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { readZone } from '../calendar/wanted.mjs';
import { openReminders, readWhen } from './book.mjs';
import { dayAt, describeDue, dueAt, isOverdue, whenOf } from './due.mjs';
import { createSuggestions } from './suggestions.mjs';

const DAY_MS = 86_400_000;
const DONE_SHOWN_MS = 30 * DAY_MS;
const MAX_DONE_SHOWN = 200;
const TICK_MS = 20_000;
const AGENT_LIMIT = 100;

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/** @param {{ tickMs?: number }} [options]  For tests @returns {import('../../contract.mjs').ServerModule} */
export function createRemindersModule({ tickMs = TICK_MS } = {}) {
  return { id: 'reminders', start: async (ctx) => startReminders(ctx, tickMs) };
}
export default createRemindersModule();

/** @param {import('../../contract.mjs').ModuleContext} ctx @param {number} tickMs */
async function startReminders(ctx, tickMs) {
  const { store, now } = ctx;
  const saved = await ctx.settings.read();
  /** `zone` is where the person was last, for reminders of a whole day. */
  let settings = { hidden: Array.isArray(saved?.hidden) ? saved.hidden : [], zone: readZone(saved?.zone) };
  const here = () => settings.zone;
  const isOn = () => store.choices.isOn('reminders');
  const book = openReminders({ store, now, here, onChange: () => store.touch() });
  const suggestions = createSuggestions({ book, now });

  async function write(next) {
    settings = { ...settings, ...next };
    await ctx.settings.write(settings);
    store.touch();
  }

  const isDue = (reminder) => {
    const at = dueAt(whenOf(reminder), here());
    return at !== null && at <= now();
  };
  const viewOf = (reminder) => {
    const when = whenOf(reminder);
    const { id, title, note, list, repeat, items, doneAt, changedAt } = reminder;
    return {
      id, title, list, ...(note ? { note } : {}), ...(repeat ? { repeat } : {}), ...(items ? { items } : {}), ...(doneAt ? { doneAt } : {}), ...(changedAt ? { changedAt } : {}),
      ...(when ? { dueAt: dueAt(when, here()), day: when.time ? dayAt(dueAt(when, here()), here()) : when.day, hasTime: Boolean(when.time), isDue: !doneAt && isDue(reminder), isOverdue: !doneAt && isOverdue(when, now(), here()), due: describeDue(when, now(), here()) } : {}),
      ...(reminder.later ? { isLater: true } : {}),
    };
  };
  const byDue = (a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) || a.title.localeCompare(b.title);
  const isShown = ({ list }) => !settings.hidden.includes(list);
  /** @param {import('../../door.mjs').Door} door */
  const maySee = (door) => ({ items = [], basedOn = [] }) => door.name === 'person' || (items.every((id) => door.getItem(id)) && !store.privacy.isAnyPrivate(basedOn));

  // ---- The moment that one is due: the page and "Needs you" change without anybody doing something ----
  let dueBefore = '';
  const timer = setInterval(() => {
    if (!isOn()) return;
    const due = book.open().filter(isDue).map((one) => `${one.id} ${isOverdue(whenOf(one), now(), here())}`).join();
    if (due !== dueBefore) store.touch();
    dueBefore = due;
  }, tickMs);
  timer.unref();

  // ---- What the person does -----------------------------------------------------------------------

  /** Times are meant on the clock of the page. */
  async function withZone(body) {
    if (!isOn()) throw new CounterphaseError('Reminders are switched off. Switch them on first.', 'conflict');
    if (body?.zone === undefined) return here();
    const zone = readZone(body.zone);
    if (zone !== settings.zone) await write({ zone });
    return zone;
  }

  /**
   * Where a new reminder goes. Only Counterphase keeps repeats and its own lists.
   * @returns {Promise<{ provider: string, label: string, listId?: string, list?: string }>}
   */
  async function homeOfNew(body) {
    const own = { provider: 'counterphase', label: 'Counterphase' };
    if (body?.repeat || body?.list) return own;
    const status = await ctx.request('GET', '/api/task-apps/status', undefined, 'person').catch(() => null);
    return status?.newIn || own;
  }

  /** A time alone is the next time that the clock says so. */
  function dayFor(time, zone) {
    const day = dayAt(now(), zone);
    return dueAt({ day, time, zone }, zone) > now() ? day : new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  }

  /** @param {any} body @param {import('../../door.mjs').Door} door @param {'person' | 'ask'} [by] */
  async function add(body, door, by = 'person') {
    const zone = await withZone(body);
    const items = body?.items === undefined ? [] : body.items;
    if (!Array.isArray(items) || !items.every((id) => typeof id === 'string')) throw invalid('That reminder is about something unknown.');
    if (!items.every((id) => door.getItem(id))) throw new CounterphaseError('That item is no longer there.', 'not_found');
    const basedOn = by === 'ask' && Array.isArray(body.basedOn) ? body.basedOn.filter((id) => typeof id === 'string').slice(0, MAX_BASIS) : [];
    let wanted = body;
    if (body?.time && !body.day) {
      readWhen({ day: dayAt(now(), zone), time: body.time }, zone);
      wanted = { ...body, day: dayFor(body.time, zone) };
    }
    const home = await homeOfNew(wanted);
    if (home.provider === 'counterphase') return { ...book.add({ ...wanted, zone }, items, by, basedOn), where: { provider: home.provider, label: home.label } };
    // Ask reaches this only after the person pressed “Add reminder”, so the task apps see the person.
    const answer = await ctx.request('POST', '/api/task-apps/create', {
      provider: home.provider, title: wanted.title, zone, items, basedOn, projectId: home.listId || '',
      ...(wanted.note ? { note: wanted.note } : {}), ...(wanted.day ? { dueDay: wanted.day, ...(wanted.time ? { dueTime: wanted.time } : {}) } : {}),
    }, 'person');
    if (!answer?.ok) throw new CounterphaseError(answer?.message || `${home.label} could not add that reminder.`, answer?.code === 'invalid' ? 'invalid_request' : 'unavailable');
    return {
      id: answer.task.id, undo: answer.undo || null, external: true, where: { provider: home.provider, label: home.label, list: home.list },
      ...(answer.warning ? { warning: answer.warning } : {}),
    };
  }

  /** @param {any} body   `to` is a day and perhaps a time, as the page worked out from "tomorrow" or "this evening" */
  async function snooze(body) {
    const zone = await withZone(body);
    if (body?.to === 'tomorrow') return book.snooze(body.id, tomorrow(body.id, zone));
    return book.snooze(body?.id, readWhen(body?.to || {}, zone));
  }
  /** At its own time, and for a whole day as it was. */
  function tomorrow(id, zone) {
    const when = whenOf(book.find(id));
    const day = new Date(Date.parse(`${dayAt(now(), zone)}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
    return when?.time ? { day, time: when.time, zone: when.zone || zone } : { day };
  }

  async function choose(body) {
    const { show, hide, ...more } = body || {};
    if (Object.keys(more).length || [show, hide].every((list) => list === undefined) || ![show, hide].every((list) => list === undefined || book.lists().includes(list))) throw invalid('That list does not exist.');
    await write({ hidden: [...settings.hidden.filter((list) => list !== show), ...(hide === undefined ? [] : [hide])] });
    return {};
  }

  const post = (name, work, door = /** @type {const} */ ('person')) => ({ method: /** @type {const} */ ('POST'), path: `/api/reminders/${name}`, door, handle: async ({ body, by, door: way }) => ({ body: await work(body, way, by) }) });
  return {
    routes: [
      {
        method: 'GET', path: '/api/reminders/list', door: 'caller',
        handle: async ({ door }) => ({ body: { reminders: isOn() ? book.open().filter(maySee(door)).map(viewOf).sort(byDue).slice(0, AGENT_LIMIT).map(({ items, ...one }) => one) : [] } }),
      },
      post('add', (body, door) => add(body, door)),
      // For the person, by Ask. Any other program can only suggest one.
      post('asked', async (body, door, by) => {
        if (by !== 'ask') throw new CounterphaseError('Only the person can do this, on the page.', 'not_allowed');
        return add(body, door, 'ask');
      }, 'agents'),
      post('change', async (body) => { await withZone(body); return book.change(body?.id, { ...body, zone: here() }); }),
      post('done', async (body) => { await withZone(body); return body?.done === false ? book.reopen(body.id) : book.tick(body?.id); }),
      post('snooze', snooze),
      post('remove', async (body) => {
        await withZone(body);
        const result = await book.remove(body?.id);
        store.scrubDeleted();
        return result;
      }),
      post('undo', async (body) => { book.undo(body?.id); return {}; }),
      post('settings', choose),
      { ...post('suggest', async (body, _door, by) => {
        if (!isOn()) throw new CounterphaseError('Reminders are switched off, so nothing can be suggested.', 'conflict');
        suggestions.add(body, by);
        return { waiting: suggestions.waiting().length };
      }, 'none'), asksPerson: true },
      post('answer', async (body) => { suggestions.answer(body?.id, body?.isWanted === true); return {}; }),
    ],
    status(door) {
      if (door?.name !== 'person') return undefined;
      const oldest = now() - DONE_SHOWN_MS;
      return {
        open: book.open().map(viewOf).sort(byDue),
        done: book.done().filter(({ doneAt }) => doneAt > oldest).slice(0, MAX_DONE_SHOWN).map(viewOf),
        lists: book.lists().map((name) => ({ name, isShown: !settings.hidden.includes(name) })),
        suggestions: suggestions.waiting().map(({ id, at, by, suggested }) => ({ id, at, by, ...suggested })),
      };
    },
    findable: () => ({
      key: isOn() ? `${book.version()} ${here()}` : '',
      list: () => (isOn() ? [...book.open(), ...book.done()] : []).map((one) => ({ id: one.id, kind: 'reminder', title: one.title, note: one.note, source: one.list, at: one.doneAt ?? dueAt(whenOf(one), here()) ?? one.createdAt })),
      isPrivate: (id) => [...book.open(), ...book.done()].some((one) => one.id === id && !maySee(ctx.doors.agents)(one)),
    }),
    /** For "Needs you" in the Brief: what is due, until it is done. Dismissing the page or a day passing takes nothing away. */
    needs({ door }) {
      if (!isOn()) return [];
      return book.open().filter((one) => isDue(one) && isShown(one)).filter(maySee(door)).map((reminder) => {
        const { id, title, dueAt: due, items, due: detail } = viewOf(reminder);
        const item = items?.find((one) => door.getItem(one));
        return {
          id: `reminder:${id}`, kind: /** @type {const} */ ('reminder'), title, detail, dueAt: due, ...(item ? { item } : {}),
          actions: [
            { label: 'Done', icon: 'check', path: '/api/reminders/done', body: { id } },
            { label: 'Tomorrow', icon: 'clock', path: '/api/reminders/snooze', body: { id, to: 'tomorrow' } },
          ],
        };
      }).sort((a, b) => a.dueAt - b.dueAt);
    },
    async stop() {
      clearInterval(timer);
    },
  };
}
