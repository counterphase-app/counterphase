/**
 * Reads what is new in a mailbox: the inbox, and the folders for sent mail, drafts and archived mail. Newest first, a few
 * messages at a time. Each few are saved at once, so a connection that breaks goes on where it stopped.
 */
import crypto from 'node:crypto';

import { INITIAL_MAIL_DAYS, INTAKE_TRANCHE_SIZE, OLDER_MAIL_DAYS } from '../../../src/shared/intake.js';
import { isMachineIdle } from '../../idle.mjs';
import { itemIdOf } from '../../item-id.mjs';
import { ACTIVE_PLACE_LIMIT } from '../../item-modules.mjs';
import { storyLinks } from '../stories/copies.mjs';
import { classifyCategory } from './classify.mjs';
import { decodeHeader, fileName, parseMessage } from './mime.mjs';
import { readInvitation } from './invitation.mjs';
import { passEventMetadata } from './pass-metadata.mjs';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const SENT_CONVERSATION_LOOKUP = 30;
const MAX_CONVERSATION_IDS = 36;
/** How long a mail in the inbox is also an item, which is what the Brief, other lists and an allowed agent see. */
export const ITEM_DAYS = 30;
const MAX_PER_FOLDER = ACTIVE_PLACE_LIMIT;
/** For one connection. What is left follows with the next one. */
const MAX_PER_RUN = 400;
const FIRST_RUN = 30;
const MAX_BYTES_PER_RUN = 40 * 1024 * 1024;
/** Enough for the first lines. The rest of archived mail stays with the provider. */
export const EXCERPT_BYTES = 32 * 1024;
/** How long a search result stays cached outside the normal ranges. */
const FOUND_DAYS = 30;
const FOLLOWED = ['inbox', 'drafts', 'sent', 'archive'];
const MAX_FILES = 50;
/** Bounded archive body retention for recent delivery/order mail (Mac commits b15b9a63, 476ca9df, 34a9a815). */
const ARCHIVE_TRACKER_DAYS = 21;
const ARCHIVE_TRACKER_MAX_CHARS = 4000;
const ARCHIVE_TRACKER_RE = /\b(order|shipped|dispatched|delivered|delivery|parcel|package|tracking|out for delivery|ready (?:for|to) collect|return label|your return|refund|commande|colis|livraison|exp[ée]di|pedido|env[íi]o|bestellung|versandt|paket|sendung|spedizione|pacco)\b/i;

/**
 * @param {{
 *   box: import('./imap.mjs').Mailbox, table: ReturnType<typeof import('./table.mjs').openMailTable>, source: string, now: number, days?: number, fullInbox?: boolean,
 *   isFirst?: boolean, only?: string, oldIds?: Set<string>, memory?: object, isIdle?: () => boolean | Promise<boolean>,
 * }} options   `only` is the path of one other folder that the person opened. `oldIds` are ids of items from before mail had a table
 * @returns {Promise<{ hasMore: boolean }>}   Whether another run has something to do
 */
export async function syncMailbox({ fullInbox = false, box, table, source, now, days = INITIAL_MAIL_DAYS, isFirst = false, only, oldIds = new Set(), memory = {}, isIdle = isMachineIdle }) {
  table.saveFolders(source, await box.folders());
  const folders = table.folders(source);
  const wanted = only ? folders.filter(({ path }) => path === only) : FOLLOWED.map((role) => folders.find((folder) => folder.role === role)).filter(Boolean);
  const left = { messages: isFirst ? FIRST_RUN : MAX_PER_RUN, bytes: MAX_BYTES_PER_RUN };
  const isDefault = days === INITIAL_MAIL_DAYS && !only;
  const conversations = isDefault && !fullInbox ? await sentConversations({ box, folders, table, source, now, memory }) : null;
  let hasMore = false;
  for (const folder of isFirst ? wanted.slice(0, 1) : wanted) {
    try {
      hasMore = (await syncFolder({ box, table, source, folder, now, days, fullInbox, left, oldIds, conversations })) || hasMore;
    } catch (err) {
      // A folder that the server does not open must not stop the mail in the inbox.
      if (folder.role === 'inbox' || only || err.kind !== 'temporary' || err.isLost) throw err;
    }
  }
  if (!isFirst && !only) for (const folder of folders) if (!wanted.includes(folder)) await forgetMissing({ box, table, source, folder, now, days });
  if (isDefault && !isFirst && !hasMore && await isIdle()) {
    const older = { messages: INTAKE_TRANCHE_SIZE, bytes: MAX_BYTES_PER_RUN };
    for (const folder of wanted) {
      if (!older.messages || older.bytes <= 0 || !await isIdle()) break;
      if (fullInbox && folder.role === 'inbox') continue;
      try {
        await syncFolder({ box, table, source, folder, now, days, left: older, oldIds, backfill: true });
      } catch (err) {
        if (folder.role === 'inbox' || err.kind !== 'temporary' || err.isLost) throw err;
      }
    }
  }
  return { hasMore: hasMore || isFirst };
}

async function sentConversations({ box, folders, table, source, now, memory }) {
  const sent = folders.find(({ role }) => role === 'sent');
  const ids = new Set();
  const add = ({ messageId, inReplyTo, refs }) => {
    for (const id of [messageId, inReplyTo, refs?.at(-1), refs?.[0]]) if (id) ids.add(id);
  };
  for (const { n } of table.recentByRole(source, 'sent', SENT_CONVERSATION_LOOKUP)) add(table.read(n).data);
  const inbox = folders.find(({ role }) => role === 'inbox');
  if (!sent || !inbox || memory.scanIntakeSent !== true || ids.size >= MAX_CONVERSATION_IDS) return [...ids].slice(0, MAX_CONVERSATION_IDS);
  // With consent, look for older conversations even before there is any local Sent mail.
  await box.open(inbox.path);
  if (!(await box.listBefore(now - INITIAL_MAIL_DAYS * DAY_MS)).length) return [...ids].slice(0, MAX_CONVERSATION_IDS);
  try {
    await box.open(sent.path);
    const uids = (await box.listSince(now - OLDER_MAIL_DAYS * DAY_MS)).slice(0, SENT_CONVERSATION_LOOKUP);
    await box.fetchHeaders(uids, ({ rawHeaders, receivedAt }) => {
      if (receivedAt && receivedAt <= now) add(parseMessage(rawHeaders));
    }, { idsOnly: true });
  } catch (err) {
    if (err.kind !== 'temporary' || err.isLost) throw err;
  }
  return [...ids].slice(0, MAX_CONVERSATION_IDS);
}

/** Other folders are read when the person opens one. What the mailbox itself threw away since then goes here too. */
async function forgetMissing({ box, table, source, folder, now, days }) {
  if (now - (folder.checkedAt || 0) < HOUR_MS || !table.known(source, folder.path).size) return;
  try {
    await syncFolder({ box, table, source, folder, now, days, left: { messages: 0, bytes: 0 }, oldIds: new Set() });
  } catch (err) {
    if (err.kind !== 'temporary' || err.isLost) throw err;
  }
}

async function syncFolder({ fullInbox = false, box, table, source, folder, now, days, left, oldIds, conversations = null, backfill = false }) {
  const { uidValidity } = await box.open(folder.path);
  // Reset cached rows if UIDVALIDITY changed, but only stamp `checkedAt` once the sync completes.
  table.openFolder(source, folder.path, { uidValidity });
  const cutoff = now - days * DAY_MS;
  const recent = backfill ? await box.listBetween(now - OLDER_MAIL_DAYS * DAY_MS, cutoff)
    : fullInbox && folder.role === 'inbox' ? await box.listInbox()
      : (await box.listSince(cutoff)).slice(0, MAX_PER_FOLDER);
  const priority = !backfill && conversations && ['inbox', 'archive'].includes(folder.role)
    ? (await box.listPriorityBefore(cutoff, conversations)).slice(0, MAX_PER_FOLDER) : [];
  const listed = [...recent, ...priority];
  const isPriority = new Set(priority);
  const known = table.known(source, folder.path);

  if (!backfill) {
    // The date range controls fetching, not preservation. Ask by UID before forgetting any cached mail.
    const inRange = new Set(listed);
    const isExpiredSearch = (uid, { foundAt, id }) => foundAt && foundAt <= now - FOUND_DAYS * DAY_MS && !inRange.has(uid)
      && !(folder.role === 'sent' && table.followUps.has(source, id));
    const monitored = [...known].filter(([uid, row]) => !isExpiredSearch(uid, row)).map(([uid]) => uid);
    const flags = await box.flags(monitored);
    table.drop(source, folder.path, [...known.keys()].filter((uid) => !flags.has(uid)));
    table.mark(source, folder.path, new Map([...flags].filter(([uid, { isSeen, isAnswered }]) => known.get(uid).isSeen !== isSeen || known.get(uid).isAnswered !== isAnswered)));
  }
  const unread = listed.filter((uid) => !known.has(uid));
  const isArchive = !['inbox', 'drafts', 'sent'].includes(folder.role);
  let hasMore = false;
  for (let at = 0; at < unread.length; at += 10) {
    if (left.messages <= 0 || left.bytes <= 0) {
      hasMore = true;
      break;
    }
    const rows = [];
    const some = unread.slice(at, at + Math.min(10, left.messages));
    await box.fetch(some, (message) => {
      left.bytes -= message.raw.length;
      const oldId = `${uidValidity}:${message.uid}`;
      rows.push(toRow(message, { source, now, isArchive, backfill, priority: isPriority.has(message.uid), ...(folder.role === 'inbox' && oldIds.has(oldId) ? { externalId: oldId } : {}) }));
    }, isArchive ? { bytes: EXCERPT_BYTES } : {});
    left.messages -= some.length;
    table.add(source, folder.path, rows);
    if (some.length < Math.min(10, unread.length - at)) {
      hasMore = true;
      break;
    }
  }
  table.openFolder(source, folder.path, { uidValidity, at: now });
  return hasMore;
}

/** @param {import('./imap.mjs').Fetched} fetched */
export function toRow({ uid, receivedAt, totalBytes, raw, parts, isSeen, isAnswered }, { source, now, isArchive = false, foundAt, maxChars, backfill = false, priority = false, externalId = identify(raw) }) {
  const message = parseMessage(raw, { totalBytes, ...(maxChars ? { maxChars } : {}) });
  const { name, address } = message.from;
  const files = filesOf(parts, message);
  // Event metadata for sender `.pkpass` files, only from the bytes already fetched. Never guessed.
  const passEvents = passEventMetadata(raw, files);
  if (passEvents?.size) for (const [n, event] of passEvents) files[n] = { ...files[n], event };
  const rawAt = receivedAt ?? message.date ?? now;
  const isFutureDate = Number.isFinite(rawAt) && rawAt > now + 10 * 60_000;
  const invitation = message.calendar ? readInvitation(message.calendar, { now }) : null;
  const at = Math.min(rawAt, now);
  const keepArchiveTrackerText = isArchive && at >= now - ARCHIVE_TRACKER_DAYS * DAY_MS && ARCHIVE_TRACKER_RE.test(`${message.subject} ${message.excerpt}`);
  return {
    uid,
    id: itemIdOf(source, externalId),
    // The server's own time. The sender can write any date.
    at,
    isSeen,
    isAnswered,
    // Keys, to find the rest of a conversation. An answer needs the ids themselves, in `refs`.
    thread: message.ids.map((id) => crypto.createHash('sha256').update(id).digest('hex').slice(0, 24)),
    // Archived mail can be found by all of its words, also those that are not kept to read.
    ...(isArchive ? { words: message.text } : {}),
    data: {
      externalId,
      ...(backfill ? { intakeBackfill: true } : {}),
      ...(priority ? { intakePriority: true } : {}),
      title: message.subject,
      // Both, so that a familiar name with a strange address stands out.
      author: name && address && name.toLowerCase() !== address.toLowerCase() ? `${name} <${address}>` : address || name || 'Unknown sender',
      from: message.from, to: message.to, cc: message.cc, excerpt: message.excerpt, messageId: message.messageId, replyTo: message.replyTo, refs: message.refs, files, ...(foundAt ? { foundAt } : {}),
      ...(isArchive
        ? (keepArchiveTrackerText ? { text: message.text.slice(0, ARCHIVE_TRACKER_MAX_CHARS) } : {})
        : { text: message.text, ...(message.rich ? { rich: message.rich } : {}), ...(message.html ? { html: message.html } : {}), ...(message.isTextCut ? { isCut: true } : {}) }),
      ...unsubscribeOf(message.lists),
      ...(message.lists.isBulk ? { isBulk: true } : {}),
      ...(message.lists.isList ? { isList: true } : {}),
      ...(message.inReplyTo ? { inReplyTo: message.inReplyTo } : {}),
      ...(message.isAutomated ? { isAutomated: true } : {}),
      ...(isFutureDate ? { isFutureDate: true } : {}),
      ...(invitation ? { invitation } : {}),
    },
  };
}

/** The same message has the same headers in every folder, and nobody else can send one that has them. */
export function identify(raw) {
  const end = raw.indexOf('\r\n\r\n');
  return `m-${crypto.createHash('sha256').update(raw.subarray(0, end === -1 ? Math.min(raw.length, EXCERPT_BYTES) : Math.min(end, EXCERPT_BYTES))).digest('hex').slice(0, 32)}`;
}

/**
 * As the server lists them, so that a large message has all of them. Pictures inside the text are part of its design, so
 * those have no name here, only the id by which the text calls them.
 * @param {import('./imap-parse.mjs').Part[]} parts @returns {import('./table.mjs').MailFile[]}
 */
function filesOf(parts, message) {
  if (!parts.length) return message.attachments;
  const files = [];
  for (const { path, mime, encoding, bytes, name, cid, isAttachment } of parts) {
    const isText = mime.startsWith('text/') && mime !== 'text/calendar';
    if ((isText && !isAttachment && !name) || /^application\/(pgp-|(x-)?pkcs7-signature)/.test(mime) || files.length >= MAX_FILES) continue;
    const isInside = mime.startsWith('image/') && cid && !isAttachment;
    files.push({
      name: isInside ? '' : fileName(decodeHeader(name)) || { 'message/rfc822': 'Forwarded message', 'text/calendar': 'Invitation' }[mime] || 'Unnamed file',
      bytes: encoding === 'base64' ? Math.floor((bytes * 0.975 * 3) / 4) : bytes, mime, path, encoding, ...(isInside ? { cid } : {}),
    });
  }
  return files;
}

/** Only the standard way, which needs no page to be opened (RFC 8058). */
function unsubscribeOf({ unsubscribe, post }) {
  const url = [...unsubscribe.matchAll(/<\s*(https:\/\/[^<>\s]{1,1500})\s*>/gi)][0]?.[1];
  return url && /^\s*List-Unsubscribe\s*=\s*One-Click\s*$/i.test(post) ? { unsubscribe: { url } } : {};
}

/**
 * The recent mail of the inbox as items of an account.
 * @param {ReturnType<typeof import('./table.mjs').openMailTable>} table @param {string} source @param {string} label @param {number} now
 * @returns {import('../../contract.mjs').SourceEntry[]}
 */
export function itemsOf(table, source, label, now) {
  const isBack = table.changes.later();
  const recent = table.recentInboxForItems(source, now - ITEM_DAYS * DAY_MS, new Set(isBack.keys()));
  const entries = new Map();
  for (const { n, id } of recent) {
    if (entries.size >= ACTIVE_PLACE_LIMIT) break;
    if (!entries.has(id)) entries.set(id, toEntry(table.read(n), label));
  }
  return [...entries.values()];
}

function toEntry({ data, at, thread, isSeen, isAnswered }, label) {
  const subscription = Boolean(data.unsubscribe || data.isList);
  const isNewsletter = subscription && !isAnswered && !data.inReplyTo && !data.refs?.length && thread.length <= 1
    && classifyCategory({ ...data, hasUnsubscribe: subscription }) === 'newsletter';
  const links = isNewsletter ? storyLinks(data.text, data.html?.body) : [];
  if (data.isCut && links.length === 1) links.push('');
  const files = data.files.filter(({ name }) => name).map(({ name, bytes }) => `${name} (${sizeLabel(bytes)})`);
  const address = data.from.address.toLowerCase();
  return {
    externalId: data.externalId, kind: 'mail', folder: 'INBOX', ...(address ? { sender: address } : {}), thread,
    sourceLabel: label, title: data.title, author: data.author, excerpt: data.excerpt, body: data.text ?? data.excerpt, publishedAt: at,
    ...(links.length ? { storyMail: { links, seen: isSeen, replyTo: data.replyTo?.map(({ address }) => address.toLowerCase()) } } : {}),
    ...(files.length || data.intakeBackfill ? { extra: { ...(files.length ? { attachments: files.join('\n') } : {}), ...(data.intakeBackfill ? { intakeBackfill: true } : {}) } } : {}),
  };
}

export function sizeLabel(bytes) {
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < 999_500) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}
