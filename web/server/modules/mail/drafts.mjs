/**
 * What the person writes: replies and new mail, kept here while they type. Every save names the version that the window had,
 * so one window never writes over what another one saved. Drafts stay on this computer until they are sent.
 */
import crypto from 'node:crypto';

import { mailMarks, sameMarks } from '../../../src/shared/mail-format.js';
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import { MAX_ATTACHMENTS_BYTES, MAX_ATTACHMENTS_COUNT, mimeTypeOf, resolveAgentFile } from './attachments.mjs';
import { addressOf } from './outlet.mjs';
import { MAX_SUBJECT, MAX_TEXT, composeSubject, newMessageId, plainRefs, usableAddress } from './compose.mjs';
import { answerHeaders, splitHeaders } from './mime.mjs';
import { OPEN_STATES } from './outgoing-table.mjs';
import { asDataUrl, pictureKind } from './pictures.mjs';
import { replyAllPeople, replyIdentities } from './reply-all.mjs';
import { safeName } from './reading.mjs';
import { EXCERPT_BYTES, sizeLabel } from './sync.mjs';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MAX_LIST = 12_000;
/** From then on the page says that the mail server takes its time. */
const SLOW_MS = 20_000;
const REST = '\n\nThe rest of this message is in your mail program.';

const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const notFound = () => new CounterphaseError('This draft is no longer here.', 'not_found');
const isSame = (a, b) => a.toLowerCase() === b.toLowerCase();

/** As the person would type it. @param {import('./mime.mjs').Person} person */
export const asTyped = ({ name, address }) => (!name || isSame(name, address) ? address : `${/[,;:"<>@()[\]\\]/.test(name) ? `"${name.replace(/["\\]/g, '')}"` : name} <${address}>`);
/** @param {import('./mime.mjs').Person[]} people @param {(address: string) => string} nameOf   For those that came without a name */
const listOf = (people, nameOf) => people.map(({ name, address }) => asTyped({ name: name || nameOf(address), address })).join(', ');

/**
 * @param {{ table: ReturnType<typeof import('./table.mjs').openMailTable>, store: any, now: () => number, reading: ReturnType<typeof import('./reading.mjs').createReading>,
 *   accounts: () => { source: string, label: string }[], signInOf: (source: string) => Promise<import('./imap.mjs').SignIn>, withBox: any }} parts
 */
export function createDrafts({ table, store, now, reading, accounts, signInOf, withBox, attachments, attachFolders = () => [] }) {
  const { outgoing } = table;
  const readable = (row) => (row && !['binned', 'gone'].includes(row.state) ? row : null);
  const ownAddress = async (source) => addressOf(await signInOf(source));

  function add(source, address, data) {
    outgoing.dropUnused(now() - HOUR_MS);
    outgoing.dropSettled(now() - 365 * 24 * HOUR_MS);
    return outgoing.add({ id: `out-${crypto.randomBytes(12).toString('hex')}`, source, at: now(), data: { to: '', cc: '', bcc: '', subject: '', text: '', hasQuote: false, createdAt: now(), messageId: newMessageId(address), ...data } });
  }

  /** @param {{ answers?: string, account?: string }} about   The id of the mail to answer, or which account to write from */
  async function start({ answers, account }) {
    if (answers !== undefined) return reply(answers);
    const source = accounts().find((one) => one.source === account)?.source ?? (account ? undefined : accounts()[0]?.source);
    if (!source) throw new CounterphaseError('That account is not connected.', 'not_found');
    return add(source, await ownAddress(source), { isFresh: true });
  }

  async function replyAll({ id }) {
    if (typeof id !== 'string') throw invalid('Choose a message to reply to.');
    return reply(id, { all: true });
  }

  async function reply(id, { all = false } = {}) {
    const place = reading.placeOf(id);
    const isOpen = (row) => row.data.reply?.id === id && ['draft', 'refused', 'waiting', 'queued', 'sending', 'text', 'unsure'].includes(row.state);
    const before = outgoing.all().find(isOpen);
    const changeMode = before?.state === 'draft' && before.data.isFresh && Boolean(before.data.reply.all) !== all;
    if (before && !changeMode) return before;
    const { source, data } = place;
    const signIn = await signInOf(source);
    const own = addressOf(signIn);
    const { replyTo, refs } = data.refs && data.replyTo ? data : await readHeaders(place);
    let recipients;
    let others = [];
    if (all) {
      const otherSignIns = await Promise.all(accounts().filter((one) => one.source !== source)
        .map((one) => signInOf(one.source).catch(() => null)));
      recipients = replyAllPeople(data, replyTo, replyIdentities([signIn, ...otherSignIns.filter(Boolean)]), place.role === 'sent');
    } else {
      const isOwn = (person) => isSame(person.address, own);
      const isMine = place.role === 'sent' || isOwn(data.from);
      const to = isMine ? data.to : replyTo.length ? replyTo : [data.from];
      others = [...(isMine ? [] : data.to), ...data.cc].filter((person, index, all) => person.address && !isOwn(person) && !to.some((one) => isSame(one.address, person.address)) && all.findIndex((one) => isSame(one.address, person.address)) === index);
      recipients = { to, cc: [], isElsewhere: !isMine && replyTo.some((one) => !isSame(one.address, data.from.address)) };
    }
    const text = await textOf(place);
    if (all && !accounts().some((one) => one.source === source)) {
      throw new CounterphaseError('That account is no longer connected.', 'not_found');
    }
    const known = new Map(ranked().map(({ name, address }) => [address.toLowerCase(), name]));
    const nameOf = (address) => known.get(address.toLowerCase()) || '';
    const fields = {
      isFresh: true, to: listOf(recipients.to, nameOf), cc: listOf(recipients.cc, nameOf), subject: composeSubject(data.title), hasQuote: Boolean(text), ...(text ? { quote: { intro: introOf(place), text } } : {}),
      reply: {
        id, ...reading.privateMark(place), title: data.title, author: data.author, messageId: data.messageId, refs: plainRefs(refs), thread: place.thread, everyone: listOf(others, nameOf),
        ...(all ? { all: true } : {}),
        ...(recipients.isElsewhere ? { isElsewhere: true } : {}),
      },
    };
    // Another window may have started or edited this reply while the mailbox was checked.
    const current = outgoing.all().find(isOpen);
    if (!current) return add(source, own, fields);
    if (changeMode && current.id === before.id && current.version === before.version) {
      return outgoing.step(current.id, { from: ['draft'], version: current.version }, { data: fields }, now()) || outgoing.get(current.id);
    }
    return current;
  }

  /** A forward owns its attachment copies and has no reply headers or inherited recipients. */
  async function forward({ id, withoutAttachments = false }) {
    if (typeof id !== 'string' || typeof withoutAttachments !== 'boolean') throw invalid('Choose a message to forward.');
    const place = reading.placeOf(id);
    const { source, data } = place;
    const openForward = () => outgoing.all().find((row) => row.data.forward?.origin === id
      && ['draft', 'refused', 'waiting', 'queued', 'sending', 'text', 'unsure'].includes(row.state));
    const previous = openForward();
    if (previous) return previous;
    const address = await ownAddress(source);
    // The original HTML and message headers never enter the draft.
    const original = data.text === undefined || data.isCut ? await reading.rest(id) : data;
    const sender = cleanLine(data.author) || 'Unknown sender';
    const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(place.at);
    const title = cleanLine(data.title, MAX_SUBJECT) || '(no subject)';
    const subject = composeSubject(title, 'forward');
    const headers = [
      `From: ${asTyped(data.from) || sender}`, `Date: ${date}`, `Subject: ${title}`,
      ...(data.to?.length ? [`To: ${listOf(data.to, () => '')}`] : []),
      ...(data.cc?.length ? [`Cc: ${listOf(data.cc, () => '')}`] : []),
    ];
    const text = original.isCut ? original.text.replace(REST, '') + '\n\n[Original message truncated]' : original.text;
    const originals = (data.files || []).filter(({ name }) => name);
    const files = [];
    try {
      if (!withoutAttachments && originals.length) {
        if (!attachments) throw new CounterphaseError('Couldn’t add the original attachments.', 'forward_attachments');
        if (originals.length > MAX_ATTACHMENTS_COUNT) {
          throw new CounterphaseError(`The original has more than ${MAX_ATTACHMENTS_COUNT} attachments.`, 'forward_attachments');
        }
        let bytesSoFar = 0;
        for (const file of originals) {
          const name = safeName(file.name);
          const bytes = await reading.readFile(place, file).catch(() => {
            throw new CounterphaseError('Couldn’t load all the original attachments.', 'forward_attachments');
          });
          bytesSoFar += bytes.length;
          if (bytesSoFar > MAX_ATTACHMENTS_BYTES) {
            throw new CounterphaseError('The original attachments exceed the 25 MB limit.', 'forward_attachments');
          }
          files.push({ ...await attachments.save(bytes), name, type: mimeTypeOf(name, file.mime) });
        }
      }
      if (!accounts().some((account) => account.source === source)) {
        throw new CounterphaseError('That account is no longer connected.', 'not_found');
      }
      const existing = openForward();
      if (existing) {
        await Promise.all(files.map((file) => attachments.remove(file.id)));
        return existing;
      }
      const row = add(source, address, {
        subject, hasQuote: true, quote: { intro: `Forwarded message from ${sender} on ${date}\n${headers.join('\n')}`, text },
        forward: { origin: id, address, ...reading.privateMark(place), ...(withoutAttachments && originals.length ? { omittedAttachments: true } : {}) },
        files,
      });
      store.touch();
      return row;
    } catch (err) {
      await Promise.all(files.map((file) => attachments.remove(file.id)));
      throw err;
    }
  }

  /** Mail from before answers could be written was kept without these. */
  async function readHeaders({ source, folder, uid }) {
    let headers;
    await withBox(source, async (box) => {
      await box.open(folder);
      await box.fetch([uid], ({ raw }) => ({ headers } = splitHeaders(raw)), { bytes: EXCERPT_BYTES });
    });
    if (!headers) throw new CounterphaseError('This mail is no longer here.', 'not_found');
    return answerHeaders(headers);
  }

  /** Never with a part left out in silence: what is not here is fetched, and otherwise there is no quote. */
  async function textOf({ id, data }) {
    if (data.text !== undefined && !data.isCut) return data.text;
    const { text = '', isCut } = await reading.rest(id).catch(() => ({}));
    return isCut ? text.replace(REST, '\n\n[…]') : text;
  }
  const introOf = ({ at, data }) => `On ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' }).format(at)} at ${new Intl.DateTimeFormat('en-GB', { timeStyle: 'short' }).format(at)}, ${data.from.name || data.from.address} wrote:`;

  // ---- Writing ------------------------------------------------------------------------------------

  function readFields({ to = '', cc = '', bcc = '', subject = '', text = '', hasQuote = false, byAgent = '', unsigned = '', marks }) {
    if ([to, cc, bcc, subject, text, byAgent, unsigned].some((one) => typeof one !== 'string') || typeof hasQuote !== 'boolean') throw invalid('This draft could not be read.');
    if (to.length + cc.length + bcc.length + byAgent.length > 2 * MAX_LIST || to.length + cc.length + bcc.length > MAX_LIST) throw invalid('These are too many addresses for one mail.');
    if (subject.length > MAX_SUBJECT) throw invalid(`The subject can have ${MAX_SUBJECT} characters at most.`);
    if (text.length > MAX_TEXT) throw invalid('This mail is too long to be sent in one piece.');
    return { to, cc, bcc, subject, text, hasQuote, byAgent, ...(unsigned ? { unsigned: '1' } : {}), marks: mailMarks(text, marks) };
  }

  /**
   * @param {any} body   What is on the page, with the id and the version that it started from. With `asOther` it becomes a draft of its own.
   *   With `isRenewed` it gets a new version also without a change, so that a click on Send that is still under way no longer counts
   * @returns {Promise<{ row: import('./outgoing-table.mjs').Outgoing, isConflict?: boolean }>}   In a conflict it is what the other window saved
   */
  async function save({ id, version, account, asOther, isRenewed, ...body }) {
    const row = readable(outgoing.get(id));
    if (!row) throw notFound();
    // An app that doesn't know the mark must not take it away.
    const fields = readFields({ marks: body.text === row.data.text ? row.data.marks : undefined, byAgent: row.data.byAgent, bcc: row.data.bcc, unsigned: row.data.unsigned, ...body });
    // The person took the signature out of this mail, or put it back.
    if (row.data.unsigned && !fields.unsigned) fields.unsigned = '';
    const source = account === undefined ? row.source : accounts().find((one) => one.source === account)?.source;
    if (!source) throw new CounterphaseError('That account is not connected.', 'not_found');
    const changedAddress = source !== row.source ? await ownAddress(source) : null;
    const answer = row.data.reply && changedAddress ? { ...row.data.reply, ...reading.markOfDraft(row) } : row.data.reply;
    const forward = row.data.forward && changedAddress ? { ...row.data.forward, address: changedAddress } : row.data.forward;
    if (asOther) {
      const { quote, forward: forwarded } = row.data;
      if (forwarded) {
        const address = await ownAddress(source);
        const copied = [];
        let other;
        try {
          for (const file of row.data.files || []) {
            const bytes = await attachments.read(file.id);
            copied.push({ ...file, ...await attachments.save(bytes) });
          }
          other = add(source, address, { ...fields, quote, forward, files: copied });
        } catch (err) {
          await Promise.all(copied.map((file) => attachments.remove(file.id)));
          throw err;
        }
        store.touch();
        return { row: other };
      }
      const copied = [];
      if (attachments && row.data.files?.length) {
        for (const file of row.data.files) {
          const bytes = await attachments.read(file.id).catch(() => null);
          if (bytes) {
            const savedFile = await attachments.save(bytes);
            copied.push({ ...file, id: savedFile.id, bytes: savedFile.bytes });
          }
        }
      }
      return { row: add(source, await ownAddress(source), { ...fields, ...(quote ? { quote } : {}), ...(answer ? { reply: answer } : {}), ...(copied.length ? { files: copied } : {}) }) };
    }
    // The answer to an earlier save can get lost, and then the page asks again.
    if (!isRenewed && source === row.source && Object.entries(fields).every(([name, value]) => name === 'marks' ? sameMarks(row.data.marks, value) : (row.data[name] ?? '') === value)) return { row };
    // What came out of an older copy may have been sent as it was. Changed, it is another mail, and finding the old one says nothing about it.
    const isOther = row.data.mayBeSent && (['to', 'cc', 'bcc', 'subject', 'text', 'hasQuote'].some((name) => fields[name] !== (row.data[name] ?? '')) || !sameMarks(fields.marks, row.data.marks));
    const moved = isOther ? { messageId: newMessageId(changedAddress || await ownAddress(source)), pastIds: undefined, mayBeSent: undefined, earlierIds: [...(row.data.pastIds || []), row.data.messageId] } : !changedAddress ? {} : { messageId: newMessageId(changedAddress), pastIds: [...(row.data.pastIds || []), row.data.messageId].slice(-10) };
    const saved = outgoing.step(id, { from: OPEN_STATES, version }, { state: 'draft', source, data: { ...fields, ...moved, ...(forward ? { forward } : {}), ...(answer ? { reply: answer } : {}), isFresh: undefined, problem: undefined } }, now());
    if (!saved) return { row: readable(outgoing.get(id)) || row, isConflict: true };
    if (row.data.isFresh || row.state === 'refused' || row.data.to !== fields.to || row.data.subject !== fields.subject) store.touch();
    return { row: saved };
  }

  /** Undo brings it back for a day. */
  function bin({ id }) {
    const row = readable(outgoing.get(id));
    if (!row) return;
    if (!outgoing.step(id, { from: OPEN_STATES }, { state: 'binned' }, now())) throw new CounterphaseError('This mail is on its way, so it cannot be deleted here.', 'conflict');
    store.touch();
  }
  function unbin({ id }) {
    const row = outgoing.step(id, { from: ['binned'] }, { state: 'draft' }, now());
    if (!row) throw notFound();
    store.touch();
    return row;
  }

  // ---- Attachments -------------------------------------------------------------------------------

  const changedDraft = () => new CounterphaseError('This draft changed in the meantime. Try again.', 'conflict');
  const totalBytes = (files = []) => files.reduce((sum, file) => sum + (file.bytes || 0), 0);

  /** @param {{ id: string, name: string, type?: string, data: string | Buffer, addedBy?: string, inline?: boolean, version?: number }} input */
  async function attach({ id, name, type, data, addedBy, inline, version }) {
    if (!attachments) throw new CounterphaseError('Attachments are not available here.', 'unavailable');
    const row = readable(outgoing.get(id));
    if (!row) throw notFound();
    if (version !== undefined && version !== row.version) throw changedDraft();
    if (!OPEN_STATES.includes(row.state)) throw new CounterphaseError('This mail is already on its way.', 'conflict');
    const bytes = Buffer.isBuffer(data) ? data : (typeof data === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(data) ? Buffer.from(data, 'base64') : null);
    if (!bytes) throw invalid('That file could not be read.');
    const existing = row.data.files || [];
    if (existing.length >= MAX_ATTACHMENTS_COUNT) throw invalid(`A mail can have ${MAX_ATTACHMENTS_COUNT} attachments at most.`);
    if (totalBytes(existing) + bytes.length > MAX_ATTACHMENTS_BYTES) {
      throw new CounterphaseError('Attachments can be 25 MB in total at most.', 'payload_too_large');
    }
    const kind = inline === true ? pictureKind(bytes) : undefined;
    if (inline === true && !kind) throw invalid('This image cannot be placed in the message. Attach it as a file.');
    const clean = safeName(name || 'file');
    const saved = await attachments.save(bytes);
    const entry = { id: saved.id, name: clean, bytes: saved.bytes, type: kind || mimeTypeOf(clean, type), ...(kind ? { cid: `${crypto.randomBytes(16).toString('hex')}@inline.counterphase` } : {}), ...(addedBy ? { addedBy: String(addedBy).slice(0, 80) } : {}) };
    const current = outgoing.get(id);
    const currentFiles = current?.data.files || [];
    const fits = currentFiles.length < MAX_ATTACHMENTS_COUNT && totalBytes(currentFiles) + bytes.length <= MAX_ATTACHMENTS_BYTES;
    const next = current && fits && outgoing.step(id, { from: OPEN_STATES, version: version ?? current.version }, {
      state: 'draft',
      data: { isFresh: undefined, problem: undefined, files: [...currentFiles, entry] },
    }, now());
    if (!next) {
      await attachments.remove(saved.id);
      throw changedDraft();
    }
    store.touch();
    return next;
  }

  async function inlineImage({ id, cid }) {
    const row = open(id);
    const file = row.data.files?.find((one) => one.cid && one.cid === cid);
    if (!file || !attachments) throw notFound();
    const bytes = await attachments.read(file.id);
    const kind = pictureKind(bytes);
    if (!kind) throw notFound();
    return { picture: asDataUrl(kind, bytes) };
  }

  function unattach({ id, fileId, version }) {
    const row = readable(outgoing.get(id));
    if (!row) throw notFound();
    if (version !== undefined && version !== row.version) throw changedDraft();
    const found = (row.data.files || []).find((file) => file.id === fileId);
    if (!found) return row;
    const next = outgoing.step(id, { from: OPEN_STATES }, {
      state: 'draft',
      data: (cur) => ({
        ...cur,
        files: (cur.files || []).filter((file) => file.id !== fileId),
        removedFiles: [...(cur.removedFiles || []).filter((file) => file.id !== fileId), found].slice(-25),
      }),
    }, now());
    if (!next) throw new CounterphaseError('This mail is already on its way.', 'conflict');
    store.touch();
    return next;
  }

  function reattach({ id, fileId, version }) {
    const row = readable(outgoing.get(id));
    if (!row) throw notFound();
    if (version !== undefined && version !== row.version) throw changedDraft();
    const found = (row.data.removedFiles || []).find((file) => file.id === fileId);
    if (!found) throw new CounterphaseError('That attachment can no longer be restored.', 'not_found');
    const existing = row.data.files || [];
    if (existing.length >= MAX_ATTACHMENTS_COUNT) throw invalid(`A mail can have ${MAX_ATTACHMENTS_COUNT} attachments at most.`);
    if (totalBytes(existing) + found.bytes > MAX_ATTACHMENTS_BYTES) {
      throw new CounterphaseError('Attachments can be 25 MB in total at most.', 'payload_too_large');
    }
    const next = outgoing.step(id, { from: OPEN_STATES }, {
      state: 'draft',
      data: (cur) => ({
        ...cur,
        files: [...(cur.files || []), found],
        removedFiles: (cur.removedFiles || []).filter((file) => file.id !== fileId),
      }),
    }, now());
    if (!next) throw new CounterphaseError('This mail is already on its way.', 'conflict');
    store.touch();
    return next;
  }

  /**
   * Attaches a file to an open draft on behalf of an agent (Ask or an approved outside agent).
   * Accepts either an attachment from a mail the agent may see (`fromMail: { id, n }`), or a file inside
   * one of the folders the person chose under Settings, "Folders agents may attach files from" (`file` or `name`).
   * Every file added by an agent is marked with `addedBy` until the person sends the mail.
   */
  async function attachToDraft({ draftId, fromMail, file, name, door, agentName = 'your agent' }) {
    const row = readable(outgoing.get(draftId));
    if (!row) throw notFound();
    if (!OPEN_STATES.includes(row.state)) throw new CounterphaseError('This mail is already on its way.', 'conflict');
    if (reading.markOfDraft(row).private) {
      throw new CounterphaseError('This draft is private, so your agent cannot attach files to it.', 'not_allowed');
    }
    async function attachIfNew({ name: fileName, type, bytes }) {
      const clean = safeName(fileName || 'file');
      for (const existing of row.data.files || []) {
        if (existing.name === clean && existing.bytes === bytes.length && attachments) {
          const prev = await attachments.read(existing.id).catch(() => null);
          if (prev && Buffer.compare(prev, bytes) === 0) return { ...row, alreadyAttached: true, attachedName: existing.name };
        }
      }
      return attach({ id: draftId, name: fileName, type, data: bytes, addedBy: agentName });
    }
    if (fromMail) {
      const mailId = String(fromMail.id || '');
      const n = Number(fromMail.n);
      if (!door || door.getItem(mailId)?.kind !== 'mail') {
        throw new CounterphaseError('That mail is not available to your agent.', 'not_found');
      }
      const fetched = await reading.file({ id: mailId, n, toSave: true });
      return attachIfNew({ name: fetched.name, bytes: fetched.data });
    }
    const found = await resolveAgentFile(attachFolders(), { file, name });
    return attachIfNew({ name: found.name, type: found.type, bytes: found.bytes });
  }

  function tidy() {
    for (const { id, state, changedAt, data } of outgoing.all()) {
      if (state === 'binned' && now() - changedAt > DAY_MS) {
        outgoing.step(id, { from: ['binned'] }, { state: 'gone', data: ({ messageId, createdAt }) => ({ to: '', cc: '', bcc: '', subject: '', text: '', hasQuote: false, messageId, createdAt }) }, now());
        if (attachments) {
          for (const f of [...(data.files || []), ...(data.removedFiles || [])]) void attachments.remove(f.id);
        }
      }
    }
  }
  tidy();

  // ---- For the page -------------------------------------------------------------------------------

  function shown(row) {
    const { id, version, source, state, changedAt, data } = row;
    const { to, cc, bcc = '', subject, text, hasQuote, byAgent = '', quote, reply: answered, forward: forwarded, problem, sendAt, sentAt, askAt, lookedAt, isFresh, queuedAt, nextTryAt, files = [] } = data;
    const marks = mailMarks(text || '', data.marks);
    return {
      id, version, account: source, changedAt, to, cc, bcc, subject, text, hasQuote, byAgent, ...(marks.length ? { marks } : {}), ...(quote ? { quote } : {}), ...(isFresh ? { isFresh } : {}), ...(data.unsigned ? { unsigned: data.unsigned } : {}), ...reading.markOfDraft(row),
      files: files.map(({ id: fileId, name, bytes, type, addedBy, cid }) => ({ id: fileId, name, bytes, size: sizeLabel(bytes), type, ...(cid ? { cid } : {}), ...(addedBy ? { addedBy } : {}) })),
      state: state === 'text' ? 'sending' : state,
      ...(forwarded ? { forward: { origin: forwarded.origin, address: forwarded.address, omittedAttachments: Boolean(forwarded.omittedAttachments) } } : {}),
      ...(answered ? { reply: { id: answered.id, title: answered.title, author: answered.author, everyone: answered.everyone, isElsewhere: Boolean(answered.isElsewhere), ...(answered.all ? { all: true } : {}) } } : {}),
      ...(problem && state !== 'draft' ? { problem } : {}), ...(state === 'waiting' ? { leftMs: Math.min(Math.max(0, sendAt - now()), 10_000) } : {}), ...(state === 'sent' ? { sentAt } : {}),
      ...(state === 'queued' || (row.data.isQueued && ['sending', 'text'].includes(state)) ? { ...(queuedAt ? { queuedAt } : {}), ...(state === 'queued' && nextTryAt ? { nextTryAt } : {}) } : {}),
      ...(state === 'text' && now() - row.data.textAt > SLOW_MS ? { isSlow: true } : {}),
      ...(state === 'unsure' ? { canAsk: now() >= (askAt || 0), hasLooked: Boolean(lookedAt) } : {}),
    };
  }
  function open(id) {
    const row = readable(outgoing.get(id));
    if (!row) throw notFound();
    return row;
  }

  let people = null;
  /** Whom the person wrote to, then who wrote to them. Only from the mail that is here. */
  function ranked() {
    const version = table.contentVersion();
    if (people?.from !== version) people = { from: version, list: rankPeople(table.people(), now()) };
    return people.list;
  }
  /** For suggestions. */
  async function suggest() {
    const own = await Promise.all(accounts().map(({ source }) => ownAddress(source).catch(() => '')));
    return { people: ranked().filter(({ address }) => !own.includes(address.toLowerCase())) };
  }

  /** For an agent: only who is in mail that it may see. `isKnown`: the person wrote to them. @param {import('../../door.mjs').Door} door */
  async function known(door) {
    const own = await Promise.all(accounts().map(({ source }) => ownAddress(source).catch(() => '')));
    return { people: rankPeople(table.people().filter(({ id, source }) => door.seesSource(source) && door.getItem(id)), now(), { isWhole: true }).filter(({ address }) => !own.includes(address.toLowerCase())) };
  }

  return { start, replyAll, forward, save, bin, unbin, attach, inlineImage, unattach, reattach, attachToDraft, open, shown, suggest, known };
}


const MACHINE_RE = /^(no-?reply|do-?not-?reply|bounces?|mailer-daemon|notifications?|postmaster)\b|[-+.]?no-?reply@/i;
function rankPeople(rows, at, { isWhole = false } = {}) {
  const found = new Map();
  for (const row of rows) {
    const isMine = row.role === 'sent';
    if (!isMine && row.isBulk) continue;
    for (const { name, address } of isMine ? [...row.to, ...row.cc] : [row.from]) {
      const usable = usableAddress(address);
      if (!usable || usable === 'letters' || MACHINE_RE.test(address)) continue;
      const key = usable.toLowerCase();
      const one = found.get(key) || { name: '', address: usable, score: 0, isKnown: false };
      if (isMine && !one.isKnown) one.name = name || one.name;
      one.name ||= name;
      one.isKnown ||= isMine;
      one.score += (isMine ? 5 : 1) / (1 + Math.max(0, at - row.at) / (30 * DAY_MS));
      found.set(key, one);
    }
  }
  // Whoever only wrote here can be anybody, also with the name of somebody else.
  return [...found.values()].sort((a, b) => Number(b.isKnown) - Number(a.isKnown) || b.score - a.score).slice(0, 500).map(({ name, address, isKnown }) => ({ name, address, ...(isWhole ? { isKnown } : {}) }));
}
