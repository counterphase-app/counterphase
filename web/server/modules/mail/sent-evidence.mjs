/**
 * L3 Mail by person: headers-only Sent evidence matching.
 *
 * - Reads ONLY Sent headers (recipients, Message-ID, In-Reply-To, References, Date, bulk/auto flags) — never bodies or subjects.
 * - Matches replies locally to permitted incoming messages by reply IDs.
 * - Skips unverifiable history (unmatched reply IDs, invalid/forged dates, private or uncertain items).
 * - Feeds verified matches through `peopleApi.recordEvidence`, respecting direct-recipient credit split and all caps.
 */
import { cleanLine } from '../../text.mjs';
import { parseAddress, parsePeople, splitHeaders } from './mime.mjs';

export const DAY_MS = 86_400_000;
export const SENT_HISTORY_DAYS = 30;
const MAX_SCAN_UIDS = 2000;
const MAX_FUTURE_SKEW_MS = 10 * 60_000;
const ASIDE_ROLES = new Set(['sent', 'drafts', 'bin', 'junk']);

const EMAIL_RE = /^[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+$/;
const MSG_ID_RE = /<[^<>\s\u0000-\u001f\u007f]{1,500}>/g;
const BULK_PRECEDENCE_RE = /^\s*(?:bulk|list|junk|auto[-_]?reply|auto[-_]?submitted)\b/i;

/** Normalise an RFC 5322 Message-ID for local reply matching. */
export function normalizeMessageId(raw) {
  const match = /<[^<>\s\u0000-\u001f\u007f]{1,500}>/.exec(String(raw || '').trim());
  return match ? match[0].toLowerCase() : '';
}

function extractMessageIds(raw, max = 20) {
  const found = String(raw || '').match(MSG_ID_RE) || [];
  const unique = [];
  const seen = new Set();
  for (const id of found) {
    const clean = id.toLowerCase();
    if (seen.has(clean)) continue;
    seen.add(clean);
    unique.push(clean);
    if (unique.length >= max) break;
  }
  return unique;
}

function cleanDisplayName(rawName, address) {
  // Strip control characters and invisible formatting characters so hostile headers cannot inject noise.
  const stripped = String(rawName || '').replace(/[\u0000-\u001f\u007f\u00ad\u034f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, ' ');
  const cleaned = cleanLine(stripped, 100);
  return cleaned || address;
}

function withoutComments(text) {
  let out = '';
  let depth = 0;
  for (const ch of String(text || '')) {
    if (ch === '(') depth += 1;
    else if (ch === ')' && depth) depth -= 1;
    else if (!depth) out += ch;
  }
  return out;
}

/**
 * Parse ONLY the allowed Sent headers (never bodies, never subjects).
 * Prefers server INTERNALDATE (`receivedAt`) when valid; rejects unverifiable or future-forged dates.
 *
 * @param {Buffer} rawHeaders
 * @param {number | null} receivedAt
 * @param {number} now
 */
export function parseSentHeaders(rawHeaders, receivedAt, now) {
  const { headers } = splitHeaders(Buffer.isBuffer(rawHeaders) ? rawHeaders : Buffer.from(String(rawHeaders || ''), 'utf8'));
  const from = parseAddress(headers.get('from') || headers.get('sender') || '');
  const to = parsePeople(headers.get('to') || '').map((p) => ({
    address: p.address.toLowerCase(),
    name: cleanDisplayName(p.name, p.address.toLowerCase()),
  })).filter((p) => EMAIL_RE.test(p.address));
  const cc = parsePeople(headers.get('cc') || '').map((p) => ({
    address: p.address.toLowerCase(),
    name: cleanDisplayName(p.name, p.address.toLowerCase()),
  })).filter((p) => EMAIL_RE.test(p.address));

  const messageId = normalizeMessageId(headers.get('message-id') || '');
  const inReplyTo = extractMessageIds(headers.get('in-reply-to') || '', 5);
  const references = extractMessageIds(headers.get('references') || '', 20);

  const parsedHeaderDate = Date.parse(withoutComments(headers.get('date') || ''));
  const validReceived = Number.isFinite(receivedAt) && receivedAt > 0 && receivedAt <= now + MAX_FUTURE_SKEW_MS ? receivedAt : null;
  const validHeaderDate = Number.isFinite(parsedHeaderDate) && parsedHeaderDate > 0 && parsedHeaderDate <= now + MAX_FUTURE_SKEW_MS ? parsedHeaderDate : null;
  const at = validReceived ?? validHeaderDate;

  const autoSubmitted = cleanLine(headers.get('auto-submitted') || '', 60).toLowerCase();
  const precedence = cleanLine(headers.get('precedence') || '', 60).toLowerCase();
  const isAutomated = Boolean((autoSubmitted && autoSubmitted !== 'no') || headers.has('x-autoreply') || headers.has('x-autorespond'));
  const isList = Boolean(headers.has('list-id') || headers.has('list-unsubscribe'));
  const isBulk = isList || BULK_PRECEDENCE_RE.test(precedence);

  return {
    from: { address: from.address.toLowerCase(), name: cleanDisplayName(from.name, from.address.toLowerCase()) },
    to,
    cc,
    messageId,
    inReplyTo,
    references,
    at,
    isAutomated,
    precedence,
    isList,
    isBulk,
  };
}

/**
 * Collect lightweight incoming mail metadata (never body text) from the local mail table for reply matching.
 * @param {ReturnType<typeof import('./table.mjs').openMailTable>} table
 * @param {string} source
 */
export function collectIncomingRows(table, source) {
  const rows = [];
  const seenIds = new Set();
  for (const light of table.all()) {
    if (light.source !== source || ASIDE_ROLES.has(light.role)) continue;
    if (seenIds.has(light.id)) continue;
    seenIds.add(light.id);
    const full = table.read(light.n);
    const data = full?.data || {};
    const fromAddress = String(data.from?.address || '').trim().toLowerCase();
    const messageId = normalizeMessageId(data.messageId || '');
    const refs = Array.isArray(data.refs) ? data.refs.map(normalizeMessageId).filter(Boolean) : [];
    rows.push({
      id: light.id,
      source,
      folder: light.role === 'inbox' ? 'INBOX' : light.folder,
      role: light.role,
      at: light.at,
      conversation: light.conversation || light.id,
      thread: Array.isArray(light.thread) ? light.thread : [],
      fromAddress,
      messageId,
      refs,
      isBulk: Boolean(data.isBulk),
      hasUnsubscribe: Boolean(data.unsubscribe),
    });
  }
  return rows;
}

/**
 * Collect Sent-folder rows from the local mail table with `at >= minAt` as header-only records (never body text).
 * @param {ReturnType<typeof import('./table.mjs').openMailTable>} table
 * @param {string} source
 * @param {number} minAt
 */
export function collectTableSentHeaders(table, source, minAt) {
  const out = [];
  for (const light of table.all()) {
    if (light.source !== source || light.role !== 'sent' || light.at < minAt) continue;
    const full = table.read(light.n);
    const data = full?.data || {};
    if (data.isFutureDate || data.isAutomated) continue;
    const to = (Array.isArray(data.to) ? data.to : [])
      .map((p) => ({ address: String(p?.address || '').trim().toLowerCase(), name: cleanDisplayName(p?.name, String(p?.address || '').trim().toLowerCase()) }))
      .filter((p) => EMAIL_RE.test(p.address));
    const cc = (Array.isArray(data.cc) ? data.cc : [])
      .map((p) => ({ address: String(p?.address || '').trim().toLowerCase(), name: cleanDisplayName(p?.name, String(p?.address || '').trim().toLowerCase()) }))
      .filter((p) => EMAIL_RE.test(p.address));
    const fromAddr = String(data.from?.address || '').trim().toLowerCase();
    const refs = Array.isArray(data.refs) ? data.refs.map(normalizeMessageId).filter(Boolean) : [];
    const messageId = normalizeMessageId(data.messageId || '');
    out.push({
      from: { address: fromAddr, name: cleanDisplayName(data.from?.name, fromAddr) },
      to,
      cc,
      messageId,
      inReplyTo: refs.length ? [refs.at(-1)] : [],
      references: refs,
      at: light.at,
      isAutomated: false,
      precedence: '',
      isList: Boolean(data.unsubscribe),
      isBulk: Boolean(data.isBulk || data.unsubscribe),
    });
  }
  return out;
}

function directRecipientsOf(toList, selfSet) {
  const unique = [];
  const seen = new Set();
  for (const person of toList || []) {
    const address = String(person?.address || '').trim().toLowerCase();
    if (!EMAIL_RE.test(address) || selfSet.has(address) || seen.has(address)) continue;
    seen.add(address);
    unique.push({ address, name: cleanDisplayName(person?.name, address) });
  }
  return unique;
}

/**
 * Match Sent headers locally against permitted incoming messages by reply IDs and feed verified matches to People.
 *
 * Fail-closed guarantees:
 * - Closed / No AI accounts produce 0 evidence.
 * - Private items, private folders, private senders/domains, private threads produce 0 evidence.
 * - Unmatched / unverifiable reply IDs or impossible timestamps (reply before parent) are skipped.
 * - Cc, self, bulk, list and automated mail are ignored.
 * - Direct recipients share credit equally (`directRecipients: directTo.length`).
 *
 * @param {{
 *   sentHeaders: ReturnType<typeof parseSentHeaders>[],
 *   incomingRows: ReturnType<typeof collectIncomingRows>,
 *   source: string,
 *   selfAddresses?: string[],
 *   privacy: any,
 *   peopleApi: any,
 *   now: number,
 *   minAt?: number,
 *   maxAgeMs?: number,
 * }} params
 */
export function matchSentHeaders({ sentHeaders, incomingRows, source, selfAddresses = [], privacy, peopleApi, now, minAt = 0, maxAgeMs = 0 }) {
  const stats = { scanned: sentHeaders.length, matched: 0, recorded: 0, skipped: 0 };
  if (!peopleApi || !privacy || !source) {
    stats.skipped = sentHeaders.length;
    return stats;
  }
  if (typeof privacy.isSourceOpen !== 'function' || !privacy.isSourceOpen(source)) {
    stats.skipped = sentHeaders.length;
    return stats;
  }
  if (peopleApi.effectiveMode?.(now)?.mode !== 'on') {
    stats.skipped = sentHeaders.length;
    return stats;
  }

  const selfSet = new Set();
  for (const addr of selfAddresses) {
    const clean = String(addr || '').trim().toLowerCase();
    if (EMAIL_RE.test(clean)) {
      selfSet.add(clean);
      peopleApi.addSelfIdentity?.({ kind: 'email', address: clean });
    }
  }
  for (const sent of sentHeaders) {
    if (EMAIL_RE.test(sent.from?.address || '')) {
      selfSet.add(sent.from.address);
      peopleApi.addSelfIdentity?.({ kind: 'email', address: sent.from.address });
    }
  }

  const isRowPrivate = (row, senderOverride) => Boolean(privacy.causeOfMail?.({
    id: row.id || '',
    sourceId: source,
    sender: senderOverride ?? row.fromAddress ?? '',
    folder: row.folder || 'INBOX',
    thread: row.thread || [],
  }));

  /** @type {Map<string, any>} */
  const permittedById = new Map();
  /** @type {Set<string>} */
  const privateIds = new Set();
  /** @type {Set<string>} */
  const privateThreadKeys = new Set();
  /** @type {Map<string, any[]>} */
  const permittedRepliesTo = new Map();

  for (const row of incomingRows) {
    const priv = isRowPrivate(row);
    if (priv) {
      if (row.messageId) privateIds.add(row.messageId);
      for (const ref of row.refs || []) privateIds.add(ref);
      for (const key of row.thread || []) privateThreadKeys.add(key);
      continue;
    }
    if (row.isBulk || row.hasUnsubscribe) continue;
    if (row.messageId && !permittedById.has(row.messageId)) {
      permittedById.set(row.messageId, row);
    }
    for (const ref of row.refs || []) {
      const list = permittedRepliesTo.get(ref) || [];
      list.push(row);
      permittedRepliesTo.set(ref, list);
    }
  }

  const hasPrivateThread = (row) => (row.thread || []).some((key) => privateThreadKeys.has(key));

  for (const sent of sentHeaders) {
    if (!sent || sent.isAutomated || sent.isBulk || sent.isList) {
      stats.skipped += 1;
      continue;
    }
    if (!Number.isFinite(sent.at) || sent.at < minAt || sent.at > now + MAX_FUTURE_SKEW_MS) {
      stats.skipped += 1;
      continue;
    }
    if (maxAgeMs > 0 && now - sent.at > maxAgeMs) {
      stats.skipped += 1;
      continue;
    }

    const directTo = directRecipientsOf(sent.to, selfSet);
    if (!directTo.length) {
      stats.skipped += 1;
      continue;
    }

    const replyCandidates = [...(sent.inReplyTo || []), ...[...(sent.references || [])].reverse()];
    if (replyCandidates.length > 0) {
      // Fail closed if any referenced message in the chain is private.
      if (replyCandidates.some((id) => privateIds.has(id))) {
        stats.skipped += 1;
        continue;
      }
      const matched = replyCandidates.map((id) => permittedById.get(id)).find(Boolean);
      if (!matched || hasPrivateThread(matched) || isRowPrivate(matched)) {
        // Unverifiable history or private parent -> skip.
        stats.skipped += 1;
        continue;
      }
      if (sent.at < matched.at) {
        // Reply cannot precede the incoming message it answers -> unverifiable timestamp.
        stats.skipped += 1;
        continue;
      }
      const replyMs = sent.at - matched.at;
      // Use a stable RFC Message-ID root first so conversation refId stays identical across headers-only scan, syncs and devices.
      const refId = matched.refs?.[0] || matched.messageId || sent.references?.[0] || sent.inReplyTo?.[0] || matched.conversation;
      let anyRecorded = false;
      for (const recipient of directTo) {
        if (isRowPrivate(matched, recipient.address)) continue;
        const result = peopleApi.recordEvidence(
          { kind: 'email', address: recipient.address, label: recipient.name },
          'replied',
          sent.at,
          {
            sourceId: source,
            itemId: matched.id,
            refId,
            folder: matched.folder,
            threadIds: matched.thread,
            directRecipients: directTo.length,
            role: 'to',
            replyMs,
            isAutomated: false,
            isList: false,
            isBulk: false,
          },
        );
        if (result?.recorded) {
          stats.recorded += 1;
          anyRecorded = true;
        }
      }
      if (anyRecorded) stats.matched += 1;
      else stats.skipped += 1;
      continue;
    }

    // No In-Reply-To / References: only verifiable if a permitted incoming reply answered this Sent Message-ID.
    if (!sent.messageId || privateIds.has(sent.messageId)) {
      stats.skipped += 1;
      continue;
    }
    const replies = (permittedRepliesTo.get(sent.messageId) || [])
      .filter((r) => r.at >= sent.at && !hasPrivateThread(r) && !isRowPrivate(r))
      .sort((a, b) => a.at - b.at);
    const verifiedReply = replies[0];
    if (!verifiedReply) {
      stats.skipped += 1;
      continue;
    }
    const refId = sent.messageId || verifiedReply.refs?.[0] || verifiedReply.conversation;
    let anyRecorded = false;
    for (const recipient of directTo) {
      if (isRowPrivate(verifiedReply, recipient.address)) continue;
      const result = peopleApi.recordEvidence(
        { kind: 'email', address: recipient.address, label: recipient.name },
        'started-thread',
        sent.at,
        {
          sourceId: source,
          itemId: verifiedReply.id,
          refId,
          folder: verifiedReply.folder,
          threadIds: verifiedReply.thread,
          directRecipients: directTo.length,
          role: 'to',
          isAutomated: false,
          isList: false,
          isBulk: false,
        },
      );
      if (result?.recorded) {
        stats.recorded += 1;
        anyRecorded = true;
      }
    }
    if (anyRecorded) stats.matched += 1;
    else stats.skipped += 1;
  }

  return stats;
}

/**
 * Headers-only 30-day Sent scan over IMAP (`BODY.PEEK[HEADER.FIELDS (...)]`), never reading bodies.
 * Fails closed when the account is closed to AI or learning is paused/off.
 */
export async function scanSentHeaders({ box, source, selfAddress = '', table, privacy, peopleApi, now, days = SENT_HISTORY_DAYS }) {
  if (!peopleApi || !privacy || !source) return { scanned: 0, matched: 0, recorded: 0, skipped: 0 };
  if (typeof privacy.isSourceOpen !== 'function' || !privacy.isSourceOpen(source)) {
    return { scanned: 0, matched: 0, recorded: 0, skipped: 0 };
  }
  if (peopleApi.effectiveMode?.(now)?.mode !== 'on') {
    return { scanned: 0, matched: 0, recorded: 0, skipped: 0 };
  }

  const folders = await box.folders();
  const sentFolder = folders.find(({ role }) => role === 'sent');
  if (!sentFolder) return { scanned: 0, matched: 0, recorded: 0, skipped: 0 };

  await box.open(sentFolder.path);
  const minAt = now - days * DAY_MS;
  const uids = (await box.listSince(minAt)).slice(0, MAX_SCAN_UIDS);
  if (!uids.length) return { scanned: 0, matched: 0, recorded: 0, skipped: 0 };

  const sentHeaders = [];
  await box.fetchHeaders(uids, ({ receivedAt, rawHeaders }) => {
    sentHeaders.push(parseSentHeaders(rawHeaders, receivedAt, now));
  });

  const incomingRows = collectIncomingRows(table, source);
  return matchSentHeaders({
    sentHeaders,
    incomingRows,
    source,
    selfAddresses: selfAddress ? [selfAddress] : [],
    privacy,
    peopleApi,
    now,
    minAt,
    maxAgeMs: days * DAY_MS,
  });
}

/**
 * Record verified evidence when the person sends a future permitted mail directly from Counterphase's outbox.
 */
export function recordOutboxSend({ row, table, source, selfAddress = '', privacy, peopleApi, now }) {
  if (!row || !peopleApi || !privacy || !source) return { recorded: 0 };
  if (typeof privacy.isSourceOpen !== 'function' || !privacy.isSourceOpen(source)) return { recorded: 0 };
  if (peopleApi.effectiveMode?.(now)?.mode !== 'on') return { recorded: 0 };

  const data = row.data || {};
  const sentAt = Number.isFinite(data.sentAt) ? data.sentAt : now;
  const selfSet = new Set();
  for (const addr of [selfAddress, data.from]) {
    const clean = String(addr || '').trim().toLowerCase();
    if (EMAIL_RE.test(clean)) {
      selfSet.add(clean);
      peopleApi.addSelfIdentity?.({ kind: 'email', address: clean });
    }
  }

  const parsedTo = parsePeople(data.to || '').map((p) => ({
    address: p.address.toLowerCase(),
    name: cleanDisplayName(p.name, p.address.toLowerCase()),
  }));
  const directTo = directRecipientsOf(parsedTo, selfSet);
  if (!directTo.length) return { recorded: 0 };

  const reply = data.reply || null;
  let recorded = 0;

  if (reply?.id) {
    const parentLight = table.lightById(reply.id)?.[0];
    if (!parentLight) return { recorded: 0 };
    const parentFull = table.read(parentLight.n);
    const parentData = parentFull?.data || {};
    if (parentData.isBulk || parentData.unsubscribe) return { recorded: 0 };
    const folder = parentLight.role === 'inbox' ? 'INBOX' : parentLight.folder;
    const thread = parentLight.thread || reply.thread || [];
    const parentSender = String(parentData.from?.address || '').trim().toLowerCase();
    if (privacy.causeOfMail?.({ id: parentLight.id, sourceId: source, sender: parentSender, folder, thread })) {
      return { recorded: 0 };
    }
    if (sentAt < parentLight.at) return { recorded: 0 };
    const replyMs = sentAt - parentLight.at;
    // Use the same parent reference as a subsequent Sent copy yields.
    const parentRefs = Array.isArray(parentData.refs) ? parentData.refs.map(normalizeMessageId).filter(Boolean) : [];
    const refId = parentRefs[0] || normalizeMessageId(parentData.messageId || reply.messageId)
      || parentLight.conversation || parentLight.id;
    for (const recipient of directTo) {
      if (privacy.causeOfMail?.({ id: parentLight.id, sourceId: source, sender: recipient.address, folder, thread })) continue;
      const res = peopleApi.recordEvidence(
        { kind: 'email', address: recipient.address, label: recipient.name },
        'replied',
        sentAt,
        {
          sourceId: source,
          itemId: parentLight.id,
          refId,
          folder,
          threadIds: thread,
          directRecipients: directTo.length,
          role: 'to',
          replyMs,
        },
      );
      if (res?.recorded) recorded += 1;
    }
    return { recorded };
  }

  // Starting a new direct thread from Counterphase (person-initiated, non-private).
  const msgId = normalizeMessageId(data.messageId || '') || row.id;
  for (const recipient of directTo) {
    if (privacy.causeOfMail?.({ id: row.id, sourceId: source, sender: recipient.address, folder: 'Sent', thread: [] })) continue;
    const res = peopleApi.recordEvidence(
      { kind: 'email', address: recipient.address, label: recipient.name },
      'started-thread',
      sentAt,
      {
        sourceId: source,
        itemId: row.id,
        refId: msgId,
        folder: 'Sent',
        directRecipients: directTo.length,
        role: 'to',
      },
    );
    if (res?.recorded) recorded += 1;
  }
  return { recorded };
}
