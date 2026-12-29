/**
 * Final Brief ticket-wallet cards from sender `.pkpass` attachments, plus the legacy text/Google
 * items that `buildTicketWalletBriefItems` already found.
 *
 * `buildPassCards` is pure: it takes the already-filtered same-day `items` (text/Google tickets and,
 * when bytes were present, pass tickets) and the person's `mailMessages`, whose `.pkpass`
 * `attachments` now carry the minimal `event` metadata from `mail/pass-metadata` (never a barcode,
 * serial, pass type identifier or any pass bytes). It turns those into the final Brief items, each
 * with its exact attachment identity, so the two person-only routes and the page all agree:
 *
 *   - `wallet.applePass.attachmentId` is the sender file's own `n`, so `/pkpass?attachmentId=n`
 *     reads exactly that file.
 *   - the card's `:ticket:N` id gives `ticketIndexOf(card)`, so `/qr?ticketIndex=k` resolves to the
 *     same file through `createTicketWalletRefs`'s per-item references.
 *
 * Nothing here reads bytes, and the returned status shape carries `size: 0` and `barcode: null`, so
 * no pass bytes or barcode values ever reach status.
 */
import { APPLE_PASS_CONTENT_TYPE } from './tickets-wallet.mjs';
import { localDayOfMs, matchTicketToCalendarEvents } from '../mail/tickets.mjs';

/** A pass attachment, the way the resolver names one: a `.pkpass` file with a valid file index. */
const PASS_FILENAME_RE = /\.pkpass$/i;

/** @param {unknown} value @returns {string} Lower-case, alphanumeric-only fold for comparison. */
function fold(value) {
  return String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** The Brief's local day of an ISO start, or null when there is no usable start. */
function dayOf(startsAt) {
  if (typeof startsAt !== 'string' || !startsAt) return null;
  return localDayOfMs(Date.parse(startsAt));
}

/**
 * Whether two event records describe the same ticket. The start must agree on the local day (when
 * both have one), and then one strong signal — the venue, the seat, or the name — must match. Used
 * only to merge a legacy text/Google card with the pass it already describes, never to guess an
 * ambiguous attachment.
 */
function sameTicket(a, b) {
  if (!a || !b) return false;
  const aDay = dayOf(a.startsAt);
  const bDay = dayOf(b.startsAt);
  if (aDay && bDay && aDay !== bDay) return false;
  const aLocation = fold(a.location);
  const bLocation = fold(b.location);
  const aSeat = fold(a.seat);
  const bSeat = fold(b.seat);
  const aName = fold(a.name);
  const bName = fold(b.name);
  if (aLocation && aLocation === bLocation) return true;
  if (aSeat && aSeat === bSeat) return true;
  if (aName && bName && (aName === bName || aName.includes(bName) || bName.includes(aName))) return true;
  return false;
}

/** @param {{ flags?: { private?: boolean, noAI?: boolean } }} message @returns {boolean} */
function excludeOf(message) {
  const flags = message && typeof message.flags === 'object' ? message.flags : {};
  return Boolean(flags.private || flags.noAI);
}

/** The status-only pass identity: name, file index and content type. Never bytes or a barcode. */
function applePassOf(pass) {
  return { attachmentId: pass.attachmentId, filename: pass.filename, contentType: APPLE_PASS_CONTENT_TYPE, size: 0, barcode: null };
}

/**
 * @param {{
 *   id: string,
 *   accountId?: string,
 *   subject: string,
 *   text: string,
 *   html: string,
 *   attachments?: { attachmentId: string, filename: string, contentType: string, event?: object | null }[],
 *   flags?: { private?: boolean, noAI?: boolean }
 * }} message
 * @param {{ attachmentId: string, filename: string, event: object | null }} pass
 * @param {number} ticketIndex   0-based position of the pass within this mail's same-day pass list.
 * @param {any[]} calendarEvents
 * @returns {object}
 */
function passCard(message, pass, ticketIndex, calendarEvents) {
  const sourceMailId = String(message.id ?? '');
  const event = pass.event && typeof pass.event === 'object' ? pass.event : {};
  const startsAt = typeof event.startsAt === 'string' && event.startsAt ? event.startsAt : null;
  const matched = startsAt && Number.isFinite(Date.parse(startsAt))
    ? matchTicketToCalendarEvents({ title: event.name ?? undefined, startsAt: Date.parse(startsAt), venue: event.location ?? undefined }, calendarEvents)
    : null;
  return {
    id: `${sourceMailId}:ticket:${ticketIndex + 1}`,
    sourceMailId,
    subject: typeof message.subject === 'string' ? message.subject : '',
    event: {
      name: typeof event.name === 'string' && event.name ? event.name : null,
      startsAt,
      endsAt: null,
      location: typeof event.location === 'string' && event.location ? event.location : null,
      seat: typeof event.seat === 'string' && event.seat ? event.seat : null,
      calendarEventId: matched?.id ?? null,
    },
    wallet: { applePass: applePassOf(pass), googleWallet: null },
    excludeFromAgent: excludeOf(message),
    isToday: true,
  };
}

/** Attach the pass to an existing legacy item, keeping its event and Google link, and re-align `id`. */
function withApplePass(item, pass, ticketIndex) {
  const wallet = item && typeof item.wallet === 'object' && item.wallet ? item.wallet : {};
  return {
    ...item,
    id: `${String(item.sourceMailId ?? '')}:ticket:${ticketIndex + 1}`,
    wallet: { ...wallet, applePass: applePassOf(pass) },
  };
}

/** Strip any bytes or barcode an incoming item's applePass may carry, keeping only its identity. */
function sanitized(item) {
  const wallet = item && typeof item.wallet === 'object' && item.wallet ? item.wallet : null;
  const applePass = wallet && typeof wallet.applePass === 'object' && wallet.applePass ? wallet.applePass : null;
  if (!applePass) return item;
  return {
    ...item,
    wallet: { ...wallet, applePass: applePassOf({ attachmentId: String(applePass.attachmentId ?? ''), filename: String(applePass.filename ?? '') }) },
  };
}

/**
 * Build the final Brief items for one day from the same-day `items` of `buildTicketWalletBriefItems`
 * and the person's `mailMessages` (with `.pkpass` attachments carrying `event` metadata). Returns a
 * plain items array; empty when nothing belongs on `date`.
 *
 * @param {{ date: string, mailMessages: any[], calendarEvents?: any[], items: any[] }} args
 * @returns {any[]}
 */
export function buildPassCards({ date, mailMessages, calendarEvents = [], items } = {}) {
  const events = Array.isArray(calendarEvents) ? calendarEvents : [];
  const list = Array.isArray(items) ? items : (items && Array.isArray(items.items) ? items.items : []);
  const messages = Array.isArray(mailMessages) ? mailMessages : [];

  const output = [];
  const knownMailIds = new Set();

  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    const sourceMailId = String(message.id ?? '');
    if (!sourceMailId) continue;
    knownMailIds.add(sourceMailId);

    // Only the attachments the resolver would name: a `.pkpass` filename with a valid file index.
    const passes = [];
    for (const attachment of Array.isArray(message.attachments) ? message.attachments : []) {
      if (!attachment || typeof attachment !== 'object') continue;
      if (typeof attachment.attachmentId !== 'string') continue;
      if (!PASS_FILENAME_RE.test(String(attachment.filename ?? ''))) continue;
      const n = Number(attachment.attachmentId);
      if (!Number.isSafeInteger(n) || n < 0 || String(n) !== attachment.attachmentId) continue;
      passes.push({
        attachmentId: attachment.attachmentId,
        filename: String(attachment.filename ?? ''),
        event: attachment.event && typeof attachment.event === 'object' ? attachment.event : null,
      });
    }

    // Passes whose own metadata names this local day, and passes that carry no usable day.
    const onDate = passes.filter((pass) => pass.event && dayOf(pass.event.startsAt) === date);
    const undated = passes.filter((pass) => !pass.event || !dayOf(pass.event.startsAt));

    const legacy = list.filter((item) => item && String(item.sourceMailId ?? '') === sourceMailId);

    // Only fall back to position for a single undated attachment. When metadata is
    // available the match must be unique in both directions, regardless of input order.
    const legacyToPass = new Map();
    if (passes.length === 1 && undated.length === 1 && legacy.length === 1) {
      legacyToPass.set(legacy[0], undated[0]);
    } else {
      for (const item of legacy) {
        const matches = onDate.filter(pass => sameTicket(pass.event, item.event));
        if (matches.length !== 1) continue;
        const pass = matches[0];
        if (legacy.filter(other => sameTicket(pass.event, other.event)).length === 1) {
          legacyToPass.set(item, pass);
        }
      }
    }

    // Same-day passes become their own cards, in sender order, merged with their legacy card when one exists.
    onDate.forEach((pass, index) => {
      const item = [...legacyToPass.entries()].find(([, matched]) => matched === pass)?.[0];
      if (item) output.push(withApplePass(item, pass, index));
      else output.push(passCard(message, pass, index, events));
    });

    // Legacy cards: those merged with an undated pass keep their pass; the rest pass through sanitized.
    let nextIndex = onDate.length;
    for (const item of legacy) {
      const pass = legacyToPass.get(item);
      if (pass && !onDate.includes(pass)) output.push(withApplePass(item, pass, 0));
      else if (!pass) {
        const card = sanitized(item);
        output.push(onDate.length ? { ...card, id: `${sourceMailId}:ticket:${++nextIndex}` } : card);
      }
    }
  }

  // Defensive: keep any item whose mail is absent from `mailMessages` (it cannot gain a pass).
  for (const item of list) {
    if (item && !knownMailIds.has(String(item.sourceMailId ?? ''))) output.push(sanitized(item));
  }

  return output;
}
