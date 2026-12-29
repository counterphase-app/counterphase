/**
 * Brief ticket-wallet section: the person-only routes that serve only sender-supplied, already-validated
 * wallet material — raw `.pkpass` attachment bytes and barcode data — on demand. No signing, no
 * certificate, no signing service, and nothing is fetched here: the raw bytes stay in the mailbox and are
 * read through the mail module's `reading.readFile` only when the person asks.
 */
import { parsePkpass } from '../mail/tickets.mjs';
import { safeName } from '../mail/reading.mjs';

export const APPLE_PASS_CONTENT_TYPE = 'application/vnd.apple.pkpass';

const APPLE_BARCODE_FORMATS = new Map([
  ['PKBarcodeFormatQR', 'QRCode'],
  ['PKBarcodeFormatPDF417', 'PDF417'],
  ['PKBarcodeFormatAztec', 'Aztec'],
  ['PKBarcodeFormatCode128', 'Code128'],
]);

/** @param {object} item @returns {number} 0-based ticket position within its source mail. */
export function ticketIndexOf(item) {
  const match = /:ticket:(\d+)$/.exec(String(item?.id || ''));
  return match ? Math.max(0, Number(match[1]) - 1) : 0;
}

/**
 * Ownership-verified references behind the two local routes, built from the current, visible,
 * same-day Brief items rather than from every cached mail. A reference exists only for an item the
 * Brief is showing right now, with the exact account, mail and attachment it names — a non-ticket
 * mail, a stale mail, or an attachment that is no longer shown is never served. Nothing here holds
 * attachment bytes.
 *
 * @param {any[]} items  The Brief's same-day ticket-wallet items.
 * @param {Map<string, string>} [accountById]  Mail id -> account id.
 * @returns {{
 *   pass: (sourceMailId: string, attachmentId: string) => { mailId: string, accountId: string, n: number, filename: string } | null,
 *   passForTicket: (sourceMailId: string, ticketIndex: number) => { mailId: string, accountId: string, n: number, filename: string } | null,
 * }}
 */
export function createTicketWalletRefs(items, accountById) {
  const accounts = accountById instanceof Map ? accountById : new Map();
  const byPass = new Map();
  const byTicket = new Map();

  for (const item of Array.isArray(items) ? items : []) {
    const applePass = item && typeof item === 'object' ? item.wallet?.applePass : null;
    if (!applePass || typeof applePass !== 'object') continue;
    const sourceMailId = String(item.sourceMailId ?? '');
    const attachmentId = String(applePass.attachmentId ?? '');
    const filename = String(applePass.filename ?? '');
    const n = Number(attachmentId);
    if (!sourceMailId || !Number.isSafeInteger(n) || n < 0 || String(n) !== attachmentId || !/\.pkpass$/i.test(filename)) continue;
    if (typeof accounts.get(sourceMailId) !== 'string' || !accounts.get(sourceMailId)) continue;
    const ref = { mailId: sourceMailId, accountId: String(accounts.get(sourceMailId) ?? ''), n, filename };
    byPass.set(`${sourceMailId}\u0000${attachmentId}`, ref);
    const ticketIndex = ticketIndexOf(item);
    if (!byTicket.has(`${sourceMailId}\u0000${ticketIndex}`)) byTicket.set(`${sourceMailId}\u0000${ticketIndex}`, ref);
  }

  return {
    pass(sourceMailId, attachmentId) {
      return byPass.get(`${sourceMailId}\u0000${attachmentId}`) ?? null;
    },
    passForTicket(sourceMailId, ticketIndex) {
      return byTicket.get(`${sourceMailId}\u0000${ticketIndex}`) ?? null;
    },
  };
}

/**
 * Read the scannable barcode from a validated `.pkpass`, or null. Only a signed pass
 * (`applePassAvailable`) whose bytes parse is trusted; nothing is fetched and nothing is signed here.
 *
 * @param {Uint8Array} bytes
 * @returns {{ format: string, message: string, encoding: string | null } | null}
 */
export function readPkpassBarcode(bytes) {
  let parsed = null;
  try {
    parsed = parsePkpass(bytes);
  } catch {
    parsed = null;
  }
  if (!parsed || parsed.wallet?.applePassAvailable !== true) return null;
  const barcode = parsed.barcode;
  if (!barcode || !barcode.format || !barcode.message) return null;
  const format = APPLE_BARCODE_FORMATS.get(String(barcode.format)) || String(barcode.format);
  return { format, message: barcode.message, encoding: barcode.messageEncoding ?? null };
}

/**
 * Confirm the bytes the mail module returned for a download before they are served: the returned
 * name must still name the same sender-supplied file, and the bytes must be a bounded, parseable
 * Apple Wallet pass. Returns the safe download name, or null to fail closed. The bytes themselves
 * are never rewritten, re-signed or invented.
 *
 * @param {string} filename  The filename the current Brief item recorded.
 * @param {string} returnedName  The name the mail module returned.
 * @param {string} dataBase64  The base64 bytes the mail module returned.
 * @returns {string | null}
 */
export function confirmPassDownload(filename, returnedName, dataBase64) {
  const expected = safeName(String(filename ?? ''));
  if (!expected || expected !== String(returnedName ?? '')) return null;
  let bytes = null;
  try {
    bytes = Buffer.from(String(dataBase64 ?? ''), 'base64');
  } catch {
    bytes = null;
  }
  if (!bytes || bytes.length === 0) return null;
  if (parsePkpass(bytes) === null) return null;
  return expected;
}
