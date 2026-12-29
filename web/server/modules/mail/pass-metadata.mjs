/**
 * Minimal event metadata for sender-supplied `.pkpass` attachments, read only from the raw MIME
 * bytes that the mail sync already fetched. Nothing is downloaded again and no new IMAP part is
 * asked for: a pass is only read here when its complete bytes are already in hand.
 *
 * Only the fields that describe the event itself are kept. A barcode, serial number, pass type
 * identifier, the pass bytes and any wallet link are never returned and never stored here. When the
 * bytes do not line up with the file list (a pass is missing, was cut off, or the count disagrees)
 * nothing is guessed and no metadata is attached. Never throws.
 */
import { extractPkpassAttachments, parsePkpass } from './tickets.mjs';

export const APPLE_PASS_MIME = 'application/vnd.apple.pkpass';

/**
 * @typedef {{ kind: string, name: string | null, startsAt: string | null, location: string | null, seat: string | null }} PassEvent
 *   `kind` is `event` | `flight` | `train` | `cinema` | `ticket`. `startsAt` is an ISO 8601 UTC string.
 */

/**
 * A file is a pass when its MIME type says so, or when its (already decoded) name ends in `.pkpass`.
 * @param {{ name?: string, mime?: string }} file
 * @returns {boolean}
 */
export function isPassFile(file) {
  if (!file) return false;
  return file.mime === APPLE_PASS_MIME || /\.pkpass$/i.test(String(file.name || ''));
}

/**
 * The minimal event metadata for each pass file of a message, keyed by its index (`n`) in `data.files`.
 *
 * @param {Buffer | Uint8Array | undefined} raw   The raw MIME bytes already fetched for the message.
 * @param {{ name?: string, mime?: string }[]} files   The files of the message, in MIME order.
 * @returns {Map<number, PassEvent> | null}   `null` when the association cannot be made safely, so the
 *   caller stores nothing. An empty map means there are no pass files.
 */
export function passEventMetadata(raw, files) {
  if (!raw || !Array.isArray(files)) return null;
  const passIndexes = [];
  files.forEach((file, n) => {
    if (isPassFile(file)) passIndexes.push(n);
  });
  if (passIndexes.length === 0) return new Map();

  const extracted = extractPkpassAttachments(raw);
  // The file list and the raw MIME are both in document order, so a pass and its file match by
  // position. A different count means something is missing, duplicated or cut off: do not guess.
  if (extracted.length !== passIndexes.length) return null;

  const byIndex = new Map();
  for (let i = 0; i < passIndexes.length; i += 1) {
    const ticket = parsePkpass(extracted[i].bytes);
    if (!ticket) continue; // invalid or truncated pass: omit, never guess.
    byIndex.set(passIndexes[i], eventOf(ticket));
  }
  return byIndex;
}

/** The event fields of a parsed pass, and only those. @param {object} ticket @returns {PassEvent} */
function eventOf(ticket) {
  return {
    kind: typeof ticket.kind === 'string' && ticket.kind ? ticket.kind : 'ticket',
    name: typeof ticket.title === 'string' && ticket.title ? ticket.title : null,
    startsAt: Number.isFinite(ticket.startsAt) ? new Date(ticket.startsAt).toISOString() : null,
    location: typeof ticket.venue === 'string' && ticket.venue ? ticket.venue : null,
    seat: typeof ticket.seat === 'string' && ticket.seat ? ticket.seat : null,
  };
}
