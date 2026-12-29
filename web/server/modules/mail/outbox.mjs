/**
 * Sends what the person wrote, once, and only after Send on the page.
 *
 * `send` is the only way into `waiting`, and the only route to it answers nobody but the page (see index.mjs). Nothing here
 * ever starts a sending by itself: what did not go out is told to the person, also after a restart. What may have gone out is
 * looked for in the mailbox by its Message-ID, and only when that gives no answer the person is asked.
 *
 * This keeps out agents with their own access, Ask, the phone, rules and other websites. It cannot keep out a program that runs
 * as the same user of this computer: that one can open the page as the person does, and press Send there.
 */
import crypto from 'node:crypto';

import { AccountError } from '../../account-error.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { MAX_ATTACHMENTS_BYTES } from './attachments.mjs';
import { composeMail, MAX_PEOPLE, readPeople } from './compose.mjs';
import { createSentCopies } from './sent-copies.mjs';
import { addressOf, outletOf } from './outlet.mjs';
import { BUSY_STATES, OPEN_STATES } from './outgoing-table.mjs';
import { transmit } from './smtp.mjs';

const UNDO_MS = 10_000;
/** A timer that comes later than this slept, and by then the person may think otherwise. */
const LATE_MS = 15_000;
/** Signing in to a slow server takes a while. After this long the person no longer expects it. */
const LAST_START_MS = 2 * 60_000;
/** A clock is set right by less than this all the time. More means that it was changed, or that the computer slept. */
const CLOCKS_MS = 5000;
/** When to look in the mailbox after the connection broke. It can take a moment before a mail is there. */
const LOOKS_MS = [0, 10_000, 30_000];
const LOOK_MS = 15_000;
/** Longer than a server may take to accept a mail (ACCEPT_MS in smtp.mjs). Until then another Counterphase may still hear that it went out. */
export const SURE_MS = 11 * 60_000;
/**
 * How long a queued offline mail may wait before asking the person again.
 * Outgoing email goes stale faster than triage choices (7 days on iPhone): after 24 hours a reply about plans or times
 * needs confirmation before leaving.
 */
export const QUEUE_HOLD_MS = 24 * 3_600_000;
const QUEUE_RETRY_MS = [5_000, 15_000, 60_000, 300_000];
/** How long the text of one mail may still go out when Counterphase stops. */
const LAST_MS = 10_000;
const AGAIN_MS = 5000;

const CLOSED = { text: 'Counterphase was closed before this went out.', kind: 'stopped' };
const LATE = { text: 'This did not go out in time. This computer may have been asleep, or its clock was changed.', kind: 'stopped' };
const SWITCHED_OFF = { text: 'Mail was switched off before this went out.', kind: 'stopped' };
const OTHER_ADDRESS = { text: 'The address of this account has changed since you pressed Send. Check it, and send again.', kind: 'changed' };
const OVERDUE = { text: 'This waited more than 24 hours. Check it, then press Send if you still want it to go.', kind: 'overdue' };
const accountAttentionFor = (accounts, source) => ({
  text: `Sign in to ${accounts().find((one) => one.source === source)?.label || 'this mail account'} again to send this.`,
  kind: 'signin',
});
const SENT_BEFORE = { text: 'An earlier version of this mail was sent already. Press Send again if this one should go out too.', kind: 'earlier' };
const TOO_MANY = `A mail can go to ${MAX_PEOPLE} people at most, To and Cc together.`;
const LOOK_FIRST = { text: 'This draft came from a backup. Counterphase couldn’t check your Sent folder. Check it before sending again.', kind: 'temporary' };
const conflict = (message) => new CounterphaseError(message, 'conflict');
const notFound = () => new CounterphaseError('This draft is no longer here.', 'not_found');

const stoppedBy = ({ text, kind }) => Object.assign(new AccountError(kind, text), { kind });
const clearQueue = () => ({ isQueued: undefined, queuedAt: undefined, nextTryAt: undefined, queueAttempts: undefined });
/** Retry only when delivery definitely did not happen and the error is a temporary transport/server issue. */
const isRetryableQueueError = (err) => err instanceof AccountError && err.kind === 'temporary' && !/allows in one day/.test(err.message);

/** Something may have gone out already, so it is never said that nothing did. */
const backTo = (data) => (data.wasUnsure ? 'unsure' : 'refused');

/**
 * @param {{
 *   table: ReturnType<typeof import('./table.mjs').openMailTable>, store: any, now: () => number, isOn: () => boolean,
 *   signInOf: (source: string) => Promise<import('./imap.mjs').SignIn>, visit: <T>(source: string, work: (box: import('./imap.mjs').Mailbox) => Promise<T>, maxMs?: number) => Promise<T>,
 *   alone: <T>(source: string, work: () => Promise<T>) => Promise<T>, readFolder: (box: import('./imap.mjs').Mailbox, source: string, path: string) => Promise<void>,
 *   isAccountAttention?: (source: string) => boolean,
 *   steady?: () => number, undoMs?: number, lateMs?: number, lastStartMs?: number, againMs?: number, looksMs?: number[], sureMs?: number, lastMs?: number, copiesMs?: number[],
 *   holdMs?: number, queueRetryMs?: number[], smtpOptions?: object,
 * }} parts   `steady` is a clock that nobody can set. From there on for tests
 */
export function createOutbox({
  table, store, now, isOn, signInOf, visit, alone, readFolder, attachments, onSent,
  accounts = () => [],
  isAccountAttention = () => false,
  steady = () => performance.now(), undoMs = UNDO_MS, lateMs = LATE_MS, lastStartMs = LAST_START_MS, againMs = AGAIN_MS,
  looksMs = LOOKS_MS, sureMs = SURE_MS, lastMs = LAST_MS, copiesMs, holdMs = QUEUE_HOLD_MS, queueRetryMs = QUEUE_RETRY_MS, smtpOptions,
}) {
  const { outgoing } = table;
  let isStopping = false;
  /** @type {Set<NodeJS.Timeout>} */
  const timers = new Set();
  /** What talks to a mail server now. @type {Map<string, { abort: AbortController, isText: boolean, done: Promise<void> }>} */
  const running = new Map();
  /** When each Send was pressed, on the clock that nobody can set. @type {Map<string, number>} */
  const pressed = new Map();
  const copies = createSentCopies({ table, now, after, alone, visit, signInOf, readFolder, attachments, onChange: () => store.touch(), copiesMs });

  function after(ms, work) {
    if (isStopping) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      // What fails at once must not get out of the timer either: that would end the whole server.
      void Promise.resolve().then(work).catch(() => {});
    }, Math.max(0, ms));
    timer.unref();
    timers.add(timer);
  }
  /** For what has to be written down. With a full or locked database it is tried until that works. */
  function insist(work) {
    try {
      return work();
    } catch {
      after(againMs, () => insist(work));
    }
  }
  function step(id, expected, next) {
    const row = outgoing.step(id, expected, next, now());
    if (row) store.touch();
    return row;
  }

  // ---- What the person does -----------------------------------------------------------------------

  /**
   * The click. Only for what the person saw: a draft that another window changed since is not sent.
   * @param {{ id?: string, version?: number, again?: boolean, whenOnline?: boolean }} about   `again` is the answer to the question whether it went out; `whenOnline` queues it in the outbox to send once when online
   */
  async function send({ id, version, again, whenOnline = false }) {
    const row = outgoing.get(id);
    if (!row || ['binned', 'gone'].includes(row.state)) throw notFound();
    // A second click is the same click.
    if ([...BUSY_STATES, 'queued', 'sent'].includes(row.state)) return row;
    if (isStopping || !isOn()) throw new CounterphaseError('Mail is switched off. Switch it on first.', 'unavailable');
    if (row.state === 'unsure') return whenOnline ? null : sendAgain(row, again);
    if (row.version !== version) return null;
    if ([row.data.messageId, ...(row.data.pastIds || [])].some((one) => table.isSent(row.source, one))) throw conflict('This mail has already been sent. It is in your Sent folder.');
    const { data } = row;
    const seen = new Set();
    const recipientsIn = (field) => readPeople(field || '').filter(({ address }) => {
      const key = address.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const [to, cc, bcc] = [data.to, data.cc, data.bcc].map(recipientsIn);
    const recipients = [...to, ...cc, ...bcc].map(({ address }) => address);
    if (recipients.length > MAX_PEOPLE) throw new CounterphaseError(TOO_MANY, 'invalid_request');
    if (!recipients.length) throw new CounterphaseError('Enter who this goes to.', 'invalid_request');
    if (!data.text.trim() && !data.subject.trim() && !(data.files?.length)) throw new CounterphaseError('Write something first.', 'invalid_request');
    const attached = [];
    if (data.files?.length) {
      let sum = 0;
      for (const file of data.files) {
        if (!attachments) throw new CounterphaseError('Attachments are not available here.', 'unavailable');
        const bytes = await attachments.read(file.id);
        sum += bytes.length;
        if (sum > MAX_ATTACHMENTS_BYTES) throw new CounterphaseError('Attachments can be 25 MB in total at most.', 'payload_too_large');
        attached.push({ name: file.name, type: file.type, cid: file.cid, bytes });
      }
    }
    if ((data.earlierIds || []).some((one) => table.isSent(row.source, one))) {
      return step(id, { from: OPEN_STATES, version }, { state: 'refused', data: { problem: SENT_BEFORE, earlierIds: undefined } });
    }
    const signIn = await signInOf(row.source);
    const address = addressOf(signIn);
    if (data.forward && address !== data.forward.address) throw conflict('The address of this mail account changed. Open the original message and forward it again.');
    const raw = composeMail({
      from: { name: table.nameOf(address), address }, to, cc, subject: data.subject, text: data.text, marks: data.marks, quote: data.hasQuote ? data.quote : null, at: now(),
      messageId: data.messageId, ...(data.reply ? { answers: data.reply.messageId, refs: data.reply.refs } : {}), attachments: attached,
    });
    if (whenOnline) {
      const queuedAt = now();
      const delay = queueRetryMs[0] ?? 5_000;
      const queued = step(id, { from: OPEN_STATES, version }, {
        state: 'queued',
        claim: null,
        data: { raw, from: address, recipients, isQueued: true, queuedAt, nextTryAt: queuedAt + delay, queueAttempts: 0, sendAt: undefined, problem: undefined },
      });
      if (queued) scheduleQueued(queued.id, delay);
      return queued;
    }
    return wait(step(id, { from: OPEN_STATES, version }, { state: 'waiting', claim: null, data: { raw, from: address, recipients, sendAt: now() + undoMs, ...clearQueue(), problem: undefined } }));
  }

  /** The same mail with the same Message-ID, so that a mailbox that already has it can tell. */
  function sendAgain(row, again) {
    if (again !== true || now() < (row.data.askAt || 0)) return null;
    return wait(step(row.id, { from: ['unsure'], version: row.version }, { state: 'waiting', claim: null, data: { sendAt: now() + undoMs, wasUnsure: true, ...clearQueue(), problem: undefined } }));
  }

  function wait(row) {
    if (row) {
      pressed.set(row.id, steady());
      after(undoMs, () => run(row.id));
    }
    return row;
  }

  function cancel({ id }) {
    const row = outgoing.get(id);
    if (!row) throw notFound();
    const back = step(id, { from: ['waiting', 'queued'] }, {
      state: row.data.wasUnsure ? 'unsure' : 'draft',
      claim: null,
      data: { sendAt: undefined, ...clearQueue(), problem: undefined },
    });
    if (!back && !OPEN_STATES.includes(row.state)) throw conflict('Too late to cancel. It’s already sending.');
    return back || row;
  }

  function unsend({ id }) {
    const row = outgoing.get(id);
    if (!row) throw notFound();
    const back = step(id, { from: ['waiting', 'queued'] }, {
      state: row.data.wasUnsure ? 'unsure' : 'draft',
      claim: null,
      data: { sendAt: undefined, ...clearQueue(), problem: undefined },
    });
    if (!back && !OPEN_STATES.includes(row.state)) throw conflict('It is too late to undo this. The mail is on its way.');
    return back || row;
  }

  /** The person knows that it went out. */
  function arrived({ id }) {
    const row = step(id, { from: ['unsure'] }, { state: 'sent', data: { sentAt: now(), copy: 'waiting', problem: undefined } });
    if (!row) throw conflict('This has changed in the meantime. Look again.');
    onSent?.(row);
    copies.follow(row);
    return row;
  }

  async function lookNow({ id }) {
    const row = outgoing.get(id);
    if (row?.state === 'unsure') await look(id, true);
    return outgoing.get(id) || row;
  }

  // ---- Sending ------------------------------------------------------------------------------------

  /** Why a mail that was sent off `allowedMs` ago at most must not go out any more. Both clocks have to agree on when that was. */
  function reasonToHold({ id, data }, allowedMs) {
    if (!isOn()) return SWITCHED_OFF;
    const real = steady() - (pressed.get(id) ?? -Infinity);
    const told = now() - (data.sendAt - undoMs);
    return Math.abs(told - real) > CLOCKS_MS || Math.max(told, real) > undoMs + allowedMs ? LATE : null;
  }

  /** @param {string} [claim]   The same one when it is tried again */
  function run(id, claim = crypto.randomUUID()) {
    try {
      return start(id, claim);
    } catch {
      after(againMs, () => run(id, claim));
    }
  }

  function start(id, claim) {
    const row = outgoing.get(id);
    if (isStopping || !row || running.has(id)) return;
    // It was written down the last time, and only that was not heard. Nothing has gone out.
    if (row.state === 'sending' && row.claim === claim) return hold(row, LATE);
    if (row.state !== 'waiting') return;
    const left = undoMs - (steady() - pressed.get(id));
    if (left > 0) return after(left, () => run(id, claim));
    const reason = reasonToHold(row, lateMs);
    if (reason) return hold(row, reason);
    // From here Undo is too late. Of two servers with the same folder only one gets past this.
    const mine = step(id, { from: ['waiting'] }, { state: 'sending', claim });
    if (!mine) return;
    return launchDelivery(mine, claim);
  }

  /** @param {string} id @param {number} delayMs */
  function scheduleQueued(id, delayMs) {
    after(Math.max(0, delayMs), () => runQueued(id));
  }

  function runQueued(id, claim = crypto.randomUUID(), { force = false } = {}) {
    try {
      return startQueued(id, claim, { force });
    } catch {
      after(againMs, () => runQueued(id, claim, { force }));
    }
  }

  function startQueued(id, claim, { force = false } = {}) {
    const row = outgoing.get(id);
    if (isStopping || !row || running.has(id)) return;
    if (row.state === 'sending' && row.claim === claim) return hold(row, LATE, clearQueue());
    if (row.state !== 'queued') return;
    if (!isOn()) return hold(row, SWITCHED_OFF, clearQueue());
    const waited = now() - (row.data.queuedAt || 0);
    if (waited >= holdMs) return hold(row, OVERDUE, clearQueue());
    if (isAccountAttention(row.source)) return hold(row, accountAttentionFor(accounts, row.source), clearQueue());
    if (!force && row.data.nextTryAt && now() < row.data.nextTryAt) {
      return scheduleQueued(id, row.data.nextTryAt - now());
    }
    const mine = step(id, { from: ['queued'] }, { state: 'sending', claim, data: { isQueued: true } });
    if (!mine) return;
    return launchDelivery(mine, claim);
  }

  function launchDelivery(mine, claim) {
    const job = { abort: new AbortController(), isText: false, done: Promise.resolve() };
    running.set(mine.id, job);
    job.done = deliver(mine, claim, job).catch(() => {}).finally(() => running.delete(mine.id));
    return job.done;
  }

  async function deliver(row, claim, job) {
    const { id, data } = row;
    let isThere = null;
    try {
      if (isAccountAttention(row.source)) throw stoppedBy(accountAttentionFor(accounts, row.source));
      const signIn = await signInOf(row.source);
      if (addressOf(signIn) !== data.from) throw stoppedBy(OTHER_ADDRESS);
      isThere = await isInMailbox(row).catch(() => null);
      if (isThere === null && data.mayBeSent && !data.wasUnsure) throw stoppedBy(LOOK_FIRST);
      if (!isThere) {
        await transmit(outletOf(signIn), { from: data.from, recipients: data.recipients, raw: data.raw }, {
          ...smtpOptions, signal: job.abort.signal,
          // The last moment at which it can be held. Everything before this can have taken hours, when the computer slept.
          beforeText() {
            if (isStopping) throw stoppedBy(CLOSED);
            if (data.isQueued) {
              if (!isOn()) throw stoppedBy(SWITCHED_OFF);
              if (now() - (data.queuedAt || 0) >= holdMs) throw stoppedBy(OVERDUE);
            } else {
              const reason = reasonToHold(row, lastStartMs);
              if (reason) throw stoppedBy(reason);
            }
            if (!step(id, { from: ['sending'], claim }, { state: 'text', data: { textAt: now() } })) throw stoppedBy(CLOSED);
            job.isText = true;
          },
        });
      }
    } catch (err) {
      return insist(() => failed(id, claim, err));
    }
    if (isThere) return insist(() => found(id, ['sending']));
    const sentAt = now();
    // Until this is written down it stays in `text`, and the next start would look in the mailbox.
    insist(() => tookIt(id, claim, sentAt));
  }

  function tookIt(id, claim, sentAt) {
    const sent = step(id, { from: ['text', 'unsure'], claim }, { state: 'sent', data: { sentAt, copy: 'waiting', ...clearQueue(), problem: undefined } });
    if (sent) {
      onSent?.(sent);
      copies.follow(sent);
    }
  }

  function failed(id, claim, err) {
    if (err.isOut) {
      // Delivery is uncertain after DATA started: ALWAYS go to `unsure` with Sent check, NEVER auto-retry.
      const row = step(id, { from: ['text'], claim }, { state: 'unsure', data: { askAt: now() + Math.max(...looksMs), lookedAt: undefined, ...clearQueue(), problem: undefined } });
      if (row) lookLater(id);
      return;
    }
    const current = outgoing.get(id);
    if (!current) return;
    // Retry ONLY when delivery definitely did not happen (`state === 'sending'`, before `beforeText`) AND failure was temporary.
    if (current.state === 'sending' && current.data.isQueued) {
      if (isStopping) {
        step(id, { from: ['sending'], claim }, { state: 'queued', claim: null });
        return;
      }
      if (isRetryableQueueError(err)) {
        if (now() - (current.data.queuedAt || 0) >= holdMs) {
          step(id, { from: ['sending'], claim }, { state: 'refused', claim: null, data: { ...clearQueue(), problem: OVERDUE } });
          return;
        }
        const attempts = (current.data.queueAttempts || 0) + 1;
        const waitMs = queueRetryMs[Math.min(attempts - 1, queueRetryMs.length - 1)] ?? 5_000;
        const nextTryAt = now() + waitMs;
        const requeued = step(id, { from: ['sending'], claim }, {
          state: 'queued',
          claim: null,
          data: { queueAttempts: attempts, nextTryAt, problem: { text: err.message, kind: 'temporary' } },
        });
        if (requeued) scheduleQueued(id, waitMs);
        return;
      }
    }
    const problem = err instanceof AccountError ? (err.kind === 'stopped' && isStopping ? CLOSED : { text: err.message, kind: err.kind })
      : { text: err instanceof CounterphaseError ? err.message : 'Something unexpected went wrong.', kind: 'temporary' };
    step(id, { from: ['sending', 'text'], claim }, { state: backTo(current.data), claim: null, data: { ...clearQueue(), problem } });
  }

  /** It stays here until the person looks at it. */
  const hold = (row, problem, extra = {}) => void step(row.id, { from: ['waiting', 'queued', 'sending'], version: row.version }, { state: backTo(row.data), claim: null, data: { problem, ...extra } });

  // ---- Whether it went out ------------------------------------------------------------------------

  /** Asks the mailbox itself. Without a folder for sent mail nothing was ever put there. */
  const isInMailbox = ({ source, data }) => visit(source, async (box) => {
    const sent = (await box.folders()).find(({ role }) => role === 'sent');
    if (!sent) return false;
    await box.open(sent.path);
    for (const one of [data.messageId, ...(data.pastIds || [])]) if ((await box.findId(one)).length) return true;
    return false;
  }, LOOK_MS);

  function found(id, from) {
    const row = step(id, { from }, (({ data }) => ({ state: 'sent', claim: null, data: { sentAt: data.textAt || data.sendAt || data.queuedAt || now(), copy: 'waiting', ...clearQueue(), problem: undefined } }))(outgoing.get(id)));
    if (row) {
      onSent?.(row);
      copies.follow(row);
    }
  }

  async function look(id, isLast) {
    const row = outgoing.get(id);
    const isOpen = row?.state === 'unsure' || (row?.state === 'refused' && row.data.mayBeSent);
    if (!isOpen) return;
    const isThere = await isInMailbox(row).catch(() => null);
    if (isThere) found(id, [row.state]);
    // Its text can be on the page, so a draft only changes when there is something to say.
    else if (isLast && row.state === 'unsure') step(id, { from: ['unsure'], version: row.version }, { data: { lookedAt: isThere === false ? now() : undefined } });
  }
  const lookLater = (id) => looksMs.forEach((ms, index) => after(ms, () => look(id, index === looksMs.length - 1)));

  /** Trigger queued outbox items on connectivity recovery (staggered slightly across items). */
  function recover(source = '') {
    if (isStopping || !isOn()) return;
    const queued = outgoing.all().filter((row) => row.state === 'queued' && (!source || row.source === source));
    queued.forEach((row, index) => {
      if (now() - (row.data.queuedAt || 0) >= holdMs) {
        hold(row, OVERDUE, clearQueue());
        return;
      }
      if (!running.has(row.id)) after(index * 150, () => runQueued(row.id, crypto.randomUUID(), { force: true }));
    });
  }

  /** After the mailbox was read. Mail that is there went out, wherever it was sent from. */
  function notice(source = '') {
    let hasQueued = false;
    for (const row of outgoing.all()) {
      if (row.state === 'sent' && row.data.copy === 'waiting' && table.isSent(row.source, row.data.messageId)) copies.settled(row.id);
      if (['unsure', 'refused', 'queued'].includes(row.state) && table.isSent(row.source, row.data.messageId)) found(row.id, [row.state]);
      else if (row.state === 'queued' && (!source || row.source === source)) hasQueued = true;
    }
    if (hasQueued) recover(source);
  }

  const SETTLED_MAX_AGE_MS = 365 * 86_400_000;
  /** What was going on when Counterphase stopped. Waiting/sending never start again; approved `queued` mail stays queued unless overdue or restored from backup. */
  function resume() {
    outgoing.dropSettled(now() - SETTLED_MAX_AGE_MS);
    const isOld = Boolean(store.restoredAt);
    for (const row of outgoing.all()) {
      const { id, state, data } = row;
      if (isOld && ['waiting', 'sending', 'text'].includes(state)) outgoing.step(id, { from: [state] }, { state: 'unsure', claim: null, data: { ...clearQueue(), askAt: now() } }, now());
      else if (isOld && state === 'queued') outgoing.step(id, { from: ['queued'] }, { state: 'refused', claim: null, data: { ...clearQueue(), mayBeSent: true, problem: LOOK_FIRST } }, now());
      else if (isOld && [...OPEN_STATES, 'binned'].includes(state)) outgoing.step(id, { from: [state] }, { data: { mayBeSent: true } }, now());
      else if (state === 'waiting' || state === 'sending') hold(row, CLOSED, { ...clearQueue(), mayBeSent: true });
      else if (state === 'queued') {
        if (now() - (data.queuedAt || 0) >= holdMs) hold(row, OVERDUE, clearQueue());
        else scheduleQueued(id, Math.max(0, (data.nextTryAt || now()) - now()));
      }
      // The claim stays. When another Counterphase is still sending this, its answer counts.
      else if (state === 'text') outgoing.step(id, { from: ['text'] }, { state: 'unsure', data: { ...clearQueue(), askAt: (data.textAt || 0) + sureMs } }, now());
      const left = outgoing.get(id);
      if (left.state === 'unsure' || (left.state === 'refused' && left.data.mayBeSent)) lookLater(id);
      // From then on the page can ask.
      if (left.state === 'unsure') after((left.data.askAt || 0) - now(), () => store.touch());
      if (left.state === 'sent' && left.data.copy === 'waiting') copies.follow(left);
    }
  }
  resume();

  return {
    send, unsend, cancel, arrived, look: lookNow, notice, recover,
    async stop() {
      isStopping = true;
      for (const timer of timers) clearTimeout(timer);
      const jobs = [...running.values()];
      for (const { abort, isText } of jobs) if (!isText) abort.abort();
      const timer = setTimeout(() => jobs.forEach(({ abort }) => abort.abort()), lastMs);
      await Promise.all(jobs.map(({ done }) => done));
      clearTimeout(timer);
      // When this can't be written down, the next start holds it. Queued mail stays queued across restarts.
      try {
        for (const row of outgoing.all()) if (row.state === 'waiting') hold(row, CLOSED);
      } catch {}
    },
  };
}
