/**
 * What the person does with mail: archive, move, to the bin, read or unread, and back. The page shows it at once. The
 * mailbox gets each change once, in order, also when the connection breaks or Counterphase stops. Nothing here can delete a
 * mail for good, and only the person can ask for any of it, on the page or through Ask.
 */
import { CounterphaseError } from '../../errors.mjs';
import { clip } from '../../text.mjs';
import { deliver } from './deliver.mjs';

const DAY_MS = 86_400_000;
export const UNDO_DAYS = 30;
const LOG_DAYS = 365;
/** One command to the mailbox takes this many, so a change is done or it is not. */
const PER_CHANGE = 200;
const MAX_ASKED = 1000;
const RETRY_MS = [1000, 5000, 30_000, 120_000, 600_000];
/** The page waits this long for the mailbox, so that it can say at once when it refuses. */
const ANSWER_MS = 4000;
const TO_ROLE = { archive: { role: 'archive', name: 'Archive' }, bin: { role: 'bin', name: 'Bin' }, inbox: { role: 'inbox', name: 'Inbox' } };
/** A row of its own in “Recently changed” says it already, or the clock did it. */
const UNWRITTEN = { by: /** @type {const} */ ('person'), isRecorded: false };
const OWN_FOLDERS = ['drafts', 'sent'];

const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());

/**
 * @param {{ table: ReturnType<typeof import('./table.mjs').openMailTable>, store: any, door: import('../../door.mjs').Door, now: () => number, labelOf: (source: string) => string,
 *   accounts: () => string[], withBox: <T>(source: string, work: (box: import('./imap.mjs').Mailbox) => Promise<T>) => Promise<T>,
 *   refresh: (source: string) => Promise<void>, retryMs?: number[], answerMs?: number, tickMs?: number }} parts
 *   `withBox` is the only one in that mailbox while it works. `refresh` brings the items of an account up to date with the table
 */
export function createChanges({ table, store, door, now, labelOf, accounts, withBox, refresh, handlingGeneration = () => null, onAct = null, onUndo = null, retryMs = RETRY_MS, answerMs = ANSWER_MS, tickMs = 5000 }) {
  const { changes } = table;
  /** @type {Map<string, { running: Promise<void> | null, failures: number, nextAt: number, signInAt?: number }>} */
  const lines = new Map();
  const lineOf = (source) => lines.get(source) || lines.set(source, { running: null, failures: 0, nextAt: 0 }).get(source);
  let isStopped = false;
  /** The batch of each recent change by the key the page chose, so that its Undo need not wait for the answer. */
  const keyed = new Map();

  // ---- To the mailbox ---------------------------------------------------------------------------

  const waiting = (source) => changes.open().find((change) => change.source === source);
  /** A refused sign-in is not tried again, because that can lock an account. A later check that works opens the way. */
  const isShut = (source, line) => line.signInAt && !((store.getFeedStatus(source)?.lastSuccessAt || 0) > line.signInAt);

  function wake(source) {
    const line = lineOf(source);
    if (isStopped || line.running || !waiting(source) || line.nextAt > Date.now() || isShut(source, line) || !accounts().includes(source)) return line.running;
    line.running = send(source, line).finally(() => {
      line.running = null;
      store.touch();
    });
    return line.running;
  }

  async function send(source, line) {
    try {
      await withBox(source, async (box) => {
        for (let change = waiting(source); change && !isStopped; change = waiting(source)) await sendOne(box, change);
      });
      Object.assign(line, { failures: 0, nextAt: 0, signInAt: undefined });
    } catch (err) {
      if (isStopped) return;
      if (err.kind === 'signin') line.signInAt = now();
      line.nextAt = Date.now() + retryMs[Math.min(line.failures, retryMs.length - 1)];
      line.failures += 1;
      if (!err.kind) process.emitWarning('A change of mail could not be sent.');
    }
    if (line.failures && !isStopped) setTimeout(() => void wake(source), Math.max(0, line.nextAt - Date.now())).unref();
  }

  async function sendOne(box, change) {
    changes.update(change.n, { state: 'sending' });
    let result;
    try {
      result = await deliver({ box, table, change });
    } catch (err) {
      if (!['refused', 'gone', 'attention'].includes(err.kind)) throw err;
      changes.update(change.n, { state: 'refused', message: err.message });
      if (change.undoes) {
        changes.update(change.undoes, { undoneBy: undefined });
        remember(changes.get(change.undoes));
      }
      if (change.to?.role === 'inbox') await putAway(change);
      await refresh(change.source);
      if (change.from?.role === 'inbox') await restore(change);
      return;
    }
    const { rows, gone, to } = result;
    const isAllGone = gone.length === change.mails.length;
    const learnedRow = !gone.length && change.learnHandling !== undefined
      && change.learnHandling === handlingGeneration()
      && table.lightById(change.mails[0].id)?.find(({ n }) => n === change.mails[0].n);
    if (learnedRow && !changes.get(change.n)?.undoneBy) onAct?.([learnedRow], change.kind);
    if (!gone.length && changes.get(change.undoes)?.learnHandling !== undefined) onUndo?.(change.mails.map(({ id }) => id));
    changes.update(change.n, { state: 'done', ...(to ? { to } : {}), ...(isAllGone ? { message: 'Another program had already taken it away.' } : {}) }, () => table.settle(change.source, [...rows, ...gone.map((n) => ({ n }))]));
    if (!isAllGone) remember({ ...change, ...(to ? { to } : {}) });
    if (gone.length) await refresh(change.source);
  }

  /** In “Recently changed”. Read and unread are not, as for every other item. */
  function remember(change) {
    if (change.undoes || !change.to) return;
    const { n, mails, from, to, title, count, by = 'person' } = change;
    const places = ({ path }) => Object.fromEntries(mails.map(({ id }) => [`${id}:folder`, path]));
    store.recordChange({ kind: 'mail', by, label: whatWasDone(change), title, count, before: places(from), after: places(to), undo: { path: '/api/mail/undo', body: { n } } });
  }
  function forgetInList(n) {
    const row = store.findChanges('mail').find(({ undo }) => undo?.body.n === n);
    if (row) store.endChange(row.n, { isUndone: true });
  }

  // ---- What the person asks ---------------------------------------------------------------------

  /** The messages the person means: these, and what came before them in the same conversation and folder. */
  function rowsOf(ids, inboxOnly = false) {
    const found = new Map();
    const later = inboxOnly ? changes.later() : null;
    const at = now();
    const inActiveInbox = (row) => row.role === 'inbox' && (later?.get(row.id)?.until ?? 0) <= at;
    for (const id of ids) {
      const row = table.lightById(id)?.[0];
      if (!row || (inboxOnly && !inActiveInbox(row))) continue;
      for (const one of table.conversationOf(row)) {
        if (one.source !== row.source || one.folder !== row.folder || one.at > row.at) continue;
        if (inboxOnly && (!inActiveInbox(one) || (one.at === row.at && one.n > row.n))) continue;
        found.set(one.n, one);
      }
    }
    return [...found.values()];
  }

  /**
   * @param {{ ids: string[], to: string, folder?: string, inboxOnly?: boolean, includeArchived?: boolean, key?: string }} asked
   *   `key` names this change for an Undo that the page sends before the answer has come
   * @param {'person' | 'ask'} [by]   Ask does it for the person, see `asked` in index.mjs
   */
  async function act({ ids, to: kind, folder: path, inboxOnly, includeArchived, key } = {}, by = 'person', inboxView) {
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_ASKED || !ids.every((id) => typeof id === 'string')) throw invalid('Choose which mail.');
    if (!(kind in TO_ROLE) && !['move', 'read', 'unread'].includes(kind)) throw invalid('Choose what to do with this mail.');
    const rows = inboxView ? selectedRows(ids, kind, inboxView) : rowsOf(ids, inboxOnly === true && kind === 'archive');
    if (!rows.length) throw new CounterphaseError('This mail is no longer here.', 'not_found');
    const groups = new Map();
    for (const row of rows) {
      if (OWN_FOLDERS.includes(row.role)) throw invalid('Drafts and sent mail can only be read here.');
      const key = `${row.source}\n${row.folder}`;
      groups.set(key, [...(groups.get(key) || []), row]);
    }
    const archiveReceipt = by === 'person' && kind === 'archive' && includeArchived === true;
    const made = [...groups.values()].flatMap((group) => changesFor(group, kind, path));
    if (!made.length) {
      if (isKey(key)) rememberKey(key, { batch: undefined, followed: null });
      return archiveReceipt ? { state: 'done', archived: [] } : { state: 'done' };
    }
    const generation = by === 'person' && ids.length === 1 && rows.length === 1 && !(door.storyMembers?.(rows[0].id).length > 1)
      && (kind === 'archive' || kind === 'bin') ? handlingGeneration() : null;
    const added = changes.add(made.map((change) => ({
      ...change,
      ...(by === 'person' ? {} : { by }),
      ...(generation === null ? {} : { learnHandling: generation }),
    })));
    const state = kind === 'read' ? { read: true } : kind === 'unread' ? { read: false }
      : kind === 'archive' ? { status: 'done' } : kind === 'inbox' ? { status: 'active' } : null;
    if (state) {
      const linked = [...new Set(rows.map(({ id }) => id))].filter((id) => door.storyMembers?.(id).length > 1);
      if (linked.length) await door.applyChanges({ changes: linked.map((id) => ({ id, ...state })) }, { by, isRecorded: false });
    }
    const followed = follow(added);
    if (isKey(key)) rememberKey(key, { batch: added[0].batch, followed: followed.catch(() => {}) });
    await followed;
    const answer = await answerFor(added[0].batch);
    if (!archiveReceipt || answer.state === 'refused') return answer;
    const archived = [...new Set(rows.map(({ id }) => id))].flatMap((id) => {
      const place = table.lightById(id)?.[0];
      // If there is a copy in another Inbox, leave that copy for the next Mail refresh.
      if (place?.role === 'inbox') return [];
      const kept = door.getItem(id);
      return [{ id, ...(kept && {
        kept: true, status: kept.state.status, pinned: kept.state.pinned, private: Boolean(store.privacy.isPrivate(id)),
        box: place?.role || 'archive', folder: place?.folder || '',
      }) }];
    });
    return { ...answer, archived };
  }

  /** Selection supplies the exact IDs. Never expand them to other messages in the conversation. */
  function selectedRows(ids, kind, view) {
    if (!['archive', 'bin', 'read', 'unread', 'later'].includes(kind)) throw invalid('Choose what to do with this mail.');
    const visible = new Map(view.filter((item) => item.kind === 'mail' && item.status === 'active'
      && item.mail?.box === 'inbox' && !item.hiddenBy).map((item) => [item.id, item]));
    const later = changes.later();
    const at = now();
    return [...new Set(ids)].map((id) => {
      const item = visible.get(id);
      const row = item && table.lightById(id)?.find((one) => one.role === 'inbox' && one.source === item.mail.account);
      if (!row || (later.get(id)?.until ?? 0) > at) {
        throw new CounterphaseError('The inbox changed. Select the messages again.', 'conflict');
      }
      return row;
    });
  }

  function changesFor(rows, kind, path) {
    const { source, folder, role } = rows[0];
    const folders = table.folders(source);
    const from = placeOf(folders.find((one) => one.path === folder)) || { path: folder, name: folder, role };
    const isMark = kind === 'read' || kind === 'unread';
    const to = isMark ? undefined : targetOf(source, folders, kind, path);
    if (to && (to.path ? to.path === folder : to.role === role)) return [];
    const some = isMark ? rows.filter(({ isSeen }) => isSeen !== (kind === 'read')) : rows;
    const list = [];
    for (let at = 0; at < some.length; at += PER_CHANGE) {
      const part = some.slice(at, at + PER_CHANGE);
      list.push({
        source, at: now(), kind, title: clip(table.read(part[0].n).data.title, 200), count: new Set(part.map(({ conversation }) => conversation)).size, account: labelOf(source), from, ...(to ? { to } : {}),
        mails: part.map(({ n, id, at: sentAt }) => {
          const { externalId, messageId } = table.read(n).data;
          return { n, id, at: sentAt, externalId, messageId };
        }),
        ...(to && from.role === 'inbox' ? { was: statesOf(part.map(({ id }) => id)) } : {}),
      });
    }
    return list;
  }
  const placeOf = (folder) => folder && { path: folder.path, name: folder.role === 'inbox' ? 'Inbox' : folder.name, role: folder.role };

  function targetOf(source, folders, kind, path) {
    if (kind === 'move') {
      const folder = folders.find((one) => one.path === path);
      if (!folder || OWN_FOLDERS.includes(folder.role)) throw invalid('Choose another folder.');
      return placeOf(folder);
    }
    const folder = placeOf(folders.find(({ role }) => role === TO_ROLE[kind].role));
    if (!folder && kind !== 'archive') throw new CounterphaseError(`${labelOf(source)} has no folder for that.`, 'conflict');
    return folder || { path: '', ...TO_ROLE[kind] };
  }

  /** What Counterphase itself knows of an item, to give back with Undo. */
  function statesOf(ids) {
    const states = {};
    for (const id of ids) {
      const item = door.getItem(id);
      if (!item) continue;
      const { status = 'active', pinned = false } = item.state || {};
      const until = changes.later().get(id)?.until;
      if (status !== 'active' || pinned) states[id] = { status, pinned, ...(until ? { until } : {}) };
    }
    return states;
  }

  /** The items and the page after a change, before the mailbox has it. */
  async function follow(added) {
    for (const change of added) {
      if (change.to && change.from?.role === 'inbox') await putAway(change);
      await refresh(change.source);
      if (change.to?.role === 'inbox') await restore(change);
    }
    store.touch();
    for (const source of new Set(added.map((change) => change.source))) {
      if (lineOf(source).failures) lineOf(source).nextAt = 0;
      void wake(source);
    }
  }

  async function putAway({ source, mails }) {
    const list = mails.flatMap(({ id }) => {
      const item = door.getItem(id);
      if (!item || door.storyMembers?.(id).length > 1) return [];
      // What the person saved stays an item, and is then no longer in the inbox.
      const isKept = item.state?.saved || item.state?.userNote;
      return isKept || (item.state?.status ?? 'active') !== 'active' || item.state?.pinned ? [{ id, status: isKept ? 'done' : 'active', pinned: false }] : [];
    });
    changes.setLater(mails.map(({ id }) => id).filter((id) => changes.later().has(id)), source, null);
    if (list.length) await door.applyChanges({ changes: list }, UNWRITTEN);
  }

  /** As it was before, for mail that is in the inbox again. */
  async function restore({ mails, source, was = {}, to }) {
    if (!to) return;
    const list = mails.filter(({ id }) => door.getItem(id)).map(({ id }) => {
      const { status = 'active', pinned = false, until } = was[id] || {};
      if (until > now()) changes.setLater([id], source, until);
      return { id, status: status === 'later' && until && until <= now() ? 'active' : status, pinned };
    });
    if (list.length) await door.applyChanges({ changes: list }, UNWRITTEN);
  }

  async function answerFor(batch) {
    const isOpen = () => changes.batch(batch).some(({ state }) => state === 'waiting' || state === 'sending');
    for (const end = Date.now() + answerMs; isOpen() && Date.now() < end && !isStopped;) await pause(20);
    const all = changes.batch(batch);
    const refused = all.filter(({ state }) => state === 'refused');
    changes.updateMany(refused.map(({ n }) => [n, { isNoted: true }]));
    return { batch, state: refused.length ? 'refused' : isOpen() ? 'waiting' : 'done', ...(refused.length ? { message: refusal(refused), canUndo: all.some(canUndo) } : {}) };
  }

  const isKey = (key) => typeof key === 'string' && key.length > 0 && key.length <= 100;
  function rememberKey(key, entry) {
    keyed.set(key, entry);
    if (keyed.size > 200) keyed.delete(keyed.keys().next().value);
  }
  /** The Undo can arrive before the change it takes back, when the page sent both at once. It waits until the items have followed that change. */
  async function batchOfKey(key) {
    for (const end = Date.now() + answerMs; !keyed.has(key) && Date.now() < end && !isStopped;) await pause(20);
    const { batch, followed } = keyed.get(key) || {};
    await followed;
    return batch;
  }

  /** @param {{ n?: number, batch?: number, key?: string }} asked */
  async function undo({ n, batch: askedBatch, key } = {}) {
    const batch = askedBatch === undefined && n === undefined && isKey(key) ? await batchOfKey(key) : askedBatch;
    const asked = n === undefined ? changes.batch(batch) : [changes.get(n)].filter(Boolean);
    const able = asked.filter(canUndo);
    if (!able.length) throw new CounterphaseError('This can no longer be undone.', 'conflict');
    const back = [];
    for (const change of able) {
      const { source, mails, from, to, kind, title, count, account, was } = change;
      if (change.state === 'waiting') {
        changes.update(change.n, { state: 'undone' });
        await refresh(source);
        await restore(change);
        continue;
      }
      back.push({ source, at: now(), title, count, account, mails, undoes: change.n, ...(to ? { kind: from.role === 'inbox' ? 'inbox' : 'move', from: to, to: from, ...(was ? { was } : {}) } : { kind: kind === 'read' ? 'unread' : 'read', from }) });
    }
    store.touch();
    if (!back.length) return { state: 'done' };
    const added = changes.add(back);
    changes.updateMany(added.map(({ undoes, n }) => [undoes, { undoneBy: n }]));
    for (const { undoes } of added) forgetInList(undoes);
    await follow(added);
    const answer = await answerFor(added[0].batch);
    // “Recently changed” and the log hear it as an error. The page itself waits for the whole answer.
    if (n !== undefined && answer.state === 'refused') throw new CounterphaseError(answer.message, 'conflict');
    return answer;
  }

  const canUndo = ({ state, kind, undoneBy, undoes, at }) =>
    ['waiting', 'sending', 'done'].includes(state) && kind !== 'unsubscribe' && !undoneBy && !undoes && now() - at < UNDO_DAYS * DAY_MS;

  // ---- Later ------------------------------------------------------------------------------------

  /** Only in Counterphase. The mail stays in the inbox of the mailbox. @param {{ ids: string[], until: number | null, onlyThese?: boolean }} asked @param {'person' | 'ask'} [by] */
  async function later({ ids, until, onlyThese } = {}, by = 'person', inboxView) {
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_ASKED || !ids.every((id) => typeof id === 'string')) throw invalid('Choose which mail.');
    if (until !== null && !(Number.isSafeInteger(until) && until > now() && until < now() + LOG_DAYS * DAY_MS)) throw invalid('Choose a time that is still to come.');
    const candidates = inboxView ? selectedRows(ids, 'later', inboxView)
      : onlyThese === true && by === 'person' ? [...new Set(ids)].flatMap((id) => table.lightById(id)?.find(({ role }) => role === 'inbox') || []) : rowsOf(ids);
    const rows = candidates.filter(({ id, role }) => role === 'inbox' && door.getItem(id));
    if (!rows.length) throw new CounterphaseError('This mail is no longer in your inbox.', 'not_found');
    for (const source of new Set(rows.map((row) => row.source))) changes.setLater(rows.filter((row) => row.source === source).map(({ id }) => id), source, until);
    await door.applyChanges({ changes: rows.map(({ id }) => ({ id, status: until ? 'later' : 'active' })) }, { by });
    return { state: 'done' };
  }

  async function bringBack() {
    const due = [...changes.later()].filter(([, { until, isBack }]) => !isBack && until <= now()).map(([id]) => id);
    if (!due.length) return;
    changes.markBack(due);
    const list = due.filter((id) => door.getItem(id)?.state?.status === 'later').map((id) => ({ id, status: 'active' }));
    if (list.length) await door.applyChanges({ changes: list }, UNWRITTEN);
  }

  // ---- What the person sees ---------------------------------------------------------------------

  const refusal = (refused) => `${refused[0].message} ${refused.length > 1 || refused[0].count > 1 ? 'The mail is back where it was.' : `“${clip(refused[0].title, 60)}” is back where it was.`}`;
  /** Refused after the page had stopped waiting. It stays until the person has seen it. */
  const unseen = () => changes.list().filter(({ state, isNoted }) => state === 'refused' && !isNoted);

  function tick() {
    void bringBack().catch(() => {});
    for (const { source } of changes.open()) void wake(source);
  }
  changes.tidy(now() - LOG_DAYS * DAY_MS);
  const timer = setInterval(tick, tickMs);
  timer.unref();
  tick();

  return {
    act, undo, later,
    recover() {
      for (const { source } of changes.open()) {
        const line = lineOf(source);
        if (line.failures) line.nextAt = 0;
        void wake(source);
      }
    },
    log: () => ({
      changes: changes.list().map((change) => ({
        n: change.n, at: change.at, label: labelOfChange(change), account: change.account, state: change.undoneBy ? 'undone' : change.state,
        ...(change.message ? { message: change.message } : {}), ...(canUndo(change) ? { canUndo: true } : {}),
      })),
    }),
    /** @returns {{ waiting?: number, refused?: string }} */
    status() {
      const late = changes.open().filter(({ source }) => lineOf(source).failures);
      const refused = unseen();
      return { ...(late.length ? { waiting: late.length } : {}), ...(refused.length ? { refused: refusal(refused) } : {}) };
    },
    noted() {
      changes.updateMany(unseen().map(({ n }) => [n, { isNoted: true }]));
      store.touch();
    },
    untilOf: (id) => changes.later().get(id),
    async stop() {
      isStopped = true;
      clearInterval(timer);
      await Promise.all([...lines.values()].map(({ running }) => running));
    },
  };
}

/** Without the mail itself. @param {import('./change-table.mjs').Change} change */
const whatWasDone = ({ kind, to }) => ({ archive: 'Archived', bin: 'Moved to the bin', inbox: 'Moved back to the inbox' })[kind] || `Moved to ${to.name}`;

/** In the past and short. @param {import('./change-table.mjs').Change} change */
export function labelOfChange({ kind, title, count, to, state }) {
  const what = count > 1 ? `${count} mails` : `“${clip(title, 80)}”`;
  if (kind === 'unsubscribe') return state === 'refused' ? `Not unsubscribed from ${clip(title, 80)}` : `Unsubscribed from ${clip(title, 80)}`;
  if (state === 'refused') return `Not changed: ${what}`;
  if (kind === 'archive') return `Archived ${what}`;
  if (kind === 'bin') return `Moved ${what} to the bin`;
  if (kind === 'inbox') return `Moved ${what} back to the inbox`;
  if (kind === 'move') return `Moved ${what} to ${to.name}`;
  return `Marked ${what} as ${kind}`;
}
