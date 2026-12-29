/**
 * Writes a change to the calendar server, once. It is written down here first, so a lost connection or a restart never
 * loses it. When nobody knows whether it arrived, the server is asked before anything is sent again.
 */
import crypto from 'node:crypto';

import { AccountError } from '../../account-error.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { readObject, writeObject } from './dav.mjs';
import { restoreText } from './ics-edit.mjs';
import { listEvents, parseCalendar } from './ics.mjs';

const RETRY_MS = 60_000;
const MAX_RETRY_MS = 30 * RETRY_MS;
/** What “Recently changed” calls it. */
const ROW = 'event';
const DAY_MS = 86_400_000;

/** Those of an account that is removed go with it. @param {any} store @param {string} account */
export function forgetChanges(store, account) {
  for (const { n, undo } of store.findChanges(ROW, { withUndone: true })) if (undo.was.account === account) store.endChange(n, { isUndone: false });
}

/**
 * @param {{ store: any, book: ReturnType<typeof import('./book.mjs').openCalendarBook>, now: () => number, tickMs: number,
 *   open: (account: string) => Promise<ReturnType<typeof import('./dav-request.mjs').openDav>>, onChange: (account: string) => Promise<void> }} options
 */
export function openChanges({ store, book, now, tickMs, open, onChange }) {
  let queue = Promise.resolve();
  let pause = RETRY_MS;
  let nextAt = 0;
  let isStopped = false;

  /** One change at a time, so that two never meet. */
  function inTurn(work) {
    const result = queue.then(() => {
      if (isStopped) throw new CounterphaseError('Counterphase is stopping.', 'unavailable');
      return work();
    });
    queue = result.catch(() => {});
    return result;
  }

  /** A change that arrived, for as long as it can be undone. */
  const findDone = (id) => store.findChanges(ROW).find(({ undo }) => undo.body.id === id);

  function writeDown({ id, calendar, account, href, title, before, text }, current) {
    const key = `${ROW}:${calendar}:${href}`;
    store.recordChange({
      kind: ROW, by: 'person', label: before === null ? 'Added an event' : text === null ? 'Deleted an event' : 'Changed an event', title,
      before: { [key]: null }, after: { [key]: id },
      undo: { path: '/api/calendar/undo', body: { id }, was: { calendar, account, href, title, before, after: current?.text ?? null } },
    });
  }

  async function finish(change, current) {
    book.settle(change, current);
    if (change.undo) {
      const undone = findDone(change.undo);
      if (undone) store.endChange(undone.n, { isUndone: true });
    } else writeDown(change, current);
    await onChange(change.account);
    return { id: change.id, state: /** @type {const} */ ('done') };
  }

  async function lose(change, current, message) {
    const failed = { ...change, failed: message };
    book.putChange(failed);
    book.settle(failed, current, { isKept: true });
    await onChange(change.account);
    return failed;
  }

  const CHANGED = 'This event was changed somewhere else in the meantime, so your change was not saved.';

  /** @param {import('./book.mjs').PendingChange} change @param {boolean} isFirst   Nothing was sent yet */
  async function send(change, isFirst) {
    const request = await open(change.account);
    if (!isFirst) {
      const current = await readObject(request, change.href);
      if (hasArrived(change, current)) return finish(change, current);
      const isSame = change.before === null ? !current : current?.etag === change.etag;
      if (!isSame) return lose(change, current, CHANGED);
    }
    const answer = await writeObject(request, { href: change.href, text: change.text, etag: change.etag });
    const current = change.text === null && answer === 'done' ? null : await readObject(request, change.href);
    // A server can refuse the second of two equal requests, of which the first one arrived.
    return answer === 'done' || hasArrived(change, current) ? finish(change, current) : lose(change, current, CHANGED);
  }

  /** @param {Omit<import('./book.mjs').PendingChange, 'id' | 'at'>} wanted */
  async function apply(wanted) {
    if (book.changes().some(({ href, failed }) => href === wanted.href && !failed)) {
      throw new CounterphaseError('An earlier change to this event is still on its way. Try again in a moment.', 'conflict');
    }
    const change = { id: crypto.randomBytes(8).toString('hex'), at: now(), ...wanted };
    book.putChange(change);
    await onChange(change.account);
    try {
      const result = await send(change, true);
      if (!result.failed) return result;
      book.dropChange(change.id);
      await onChange(change.account);
      throw new CounterphaseError(result.failed, 'conflict');
    } catch (err) {
      if (!(err instanceof AccountError)) throw err;
      if (err.kind === 'refused') {
        book.dropChange(change.id);
        await onChange(change.account);
        throw new CounterphaseError(err.message, 'conflict');
      }
      nextAt = now() + pause;
      return { id: change.id, state: /** @type {const} */ ('waiting'), message: err.message };
    }
  }

  async function retry() {
    let isHeld = false;
    for (const change of book.changes().filter(({ failed }) => !failed)) {
      try {
        await send(change, false);
      } catch (err) {
        if (!(err instanceof AccountError)) throw err;
        if (err.kind === 'refused') await lose(change, book.object(change.calendar, change.href), err.message);
        else isHeld = true;
      }
    }
    pause = isHeld ? Math.min(MAX_RETRY_MS, pause * 2) : RETRY_MS;
    nextAt = now() + pause;
  }

  async function undo(id) {
    if (book.change(id) && !book.change(id).failed) {
      await retry();
      if (book.change(id)) throw new CounterphaseError('The calendar server cannot be reached, so this cannot be undone yet.', 'unavailable');
    }
    const change = findDone(id)?.undo.was;
    if (!change) throw new CounterphaseError('That change can no longer be undone.', 'conflict');
    const current = book.object(change.calendar, change.href);
    if ((current?.text ?? null) !== change.after) throw new CounterphaseError('This event was changed again in the meantime, so that change cannot be undone.', 'conflict');
    const { calendar, account, href, title, before } = change;
    return apply({ calendar, account, href, title, etag: current?.etag ?? null, before: current?.text ?? null, text: before === null ? null : restoreText(before, current?.text, now()), undo: id });
  }

  const timer = setInterval(() => {
    if (nextAt <= now() && book.changes().some(({ failed }) => !failed)) {
      nextAt = now() + pause;
      void inTurn(retry).catch(() => {});
    }
  }, tickMs);
  timer.unref();

  return {
    apply: (wanted) => inTurn(() => apply(wanted)),
    undo: (id) => inTurn(() => undo(id)),
    retry: () => inTurn(retry),
    async stop() {
      clearInterval(timer);
      isStopped = true;
      await queue;
    },
  };
}

function hasArrived({ text }, current) {
  if (text === null || !current) return text === null && !current;
  return current.text === text || saysOf(current.text) === saysOf(text);
}

/** What an event says, apart from how a server writes it. */
function saysOf(text) {
  const calendar = parseCalendar(text);
  if (!calendar) return null;
  const first = Math.min(...calendar.events.map((props) => Date.parse(/(\d{4})(\d\d)(\d\d)/.exec(props.find(({ name }) => name === 'DTSTART')?.value || '')?.slice(1).join('-') || '') || 0));
  return JSON.stringify(listEvents(calendar, { from: first - 2 * DAY_MS, to: first + 800 * DAY_MS, timeZone: 'UTC' }).events);
}
