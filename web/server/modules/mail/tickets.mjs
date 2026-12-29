/**
 * Ticket detection and parsing in mail (server-only).
 *
 * Reads Apple Wallet `.pkpass` archives and Google Wallet save links, plus JSON-LD and plain-text
 * ticket details, from untrusted mail. Every email byte and every `.pkpass` archive comes from a
 * stranger: nothing here throws, nothing here follows a remote URL, and every scan is bounded.
 */
import crypto from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

import { cleanLine, decodeEntities, htmlToText } from '../../text.mjs';
import { fileName, parseMessage, parseParameters, splitHeaders } from './mime.mjs';

export const MAX_PKPASS_BYTES = 5 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 100;
export const MAX_ENTRY_UNCOMPRESSED = 256 * 1024;

const EOCD_SIG = Buffer.from('PK\x05\x06', 'latin1');
const CENTRAL_SIG = Buffer.from('PK\x01\x02', 'latin1');
const LOCAL_SIG = Buffer.from('PK\x03\x04', 'latin1');

const REQUIRED_PKPASS_FILES = new Set(['pass.json', 'manifest.json', 'signature']);

/** @param {string} source @param {(string | number | undefined | null)[]} parts @returns {string} */
function stableId(source, parts) {
  const hash = crypto.createHash('sha256');
  hash.update(source);
  for (const part of parts) {
    hash.update('\u0000');
    hash.update(String(part ?? ''));
  }
  return `${source}-${hash.digest('hex').slice(0, 32)}`;
}

/**
 * Resolve a floating local wall-clock date/time to an instant in the local zone the Brief uses
 * (`toLocaleDateString('en-CA')` with no `timeZone`). `2026-12-20` + `20:00` means 20:00 on the
 * reader's own clock, so it is built from local components — never `Date.parse(... + 'Z')`, which
 * reads it as UTC and drifts the day in zones ahead of UTC. The `Date` constructor folds midnight
 * and DST gaps forward exactly as the Brief renders them.
 *
 * @param {string} dateIso @param {string | undefined} timeText @returns {number}
 */
function floatingLocalMs(dateIso, timeText) {
  const [year, month, day] = dateIso.split('-').map(Number);
  const [hour = 0, minute = 0] = (timeText || '00:00').split(':').map(Number);
  // Do not let invalid calendar components silently roll into another event day.
  if (month < 1 || month > 12 || day < 1 || day > new Date(year, month, 0).getDate()
    || hour > 23 || minute > 59) return NaN;
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

/** @param {string} raw @returns {boolean} An explicit `Z` or `±HH:MM`/`±HHMM` offset names a real instant. */
function hasZoneDesignator(raw) {
  return /(?:Z|[+-]\d{2}:?\d{2})\s*$/i.test(raw);
}

/**
 * Local calendar day of an instant, matching how the Brief names its days (`en-CA`). Shared by
 * calendar matching and the Brief so a floating local day and a calendar event never drift apart.
 * @param {number} ms @returns {string | null}
 */
export function localDayOfMs(ms) {
  return Number.isFinite(ms) ? new Date(ms).toLocaleDateString('en-CA') : null;
}

/** @param {unknown} value @returns {{ startsAt?: number, dateIso?: string, timeText?: string }} */
function startsFrom(value) {
  if (typeof value !== 'string') return {};
  const raw = value.trim();
  const day = /(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!day) return {};
  const dateIso = `${day[1]}-${day[2]}-${day[3]}`;
  const clock = /T(\d{2}):(\d{2})/.exec(raw);
  const timeText = clock ? `${clock[1]}:${clock[2]}` : undefined;
  // An explicit offset is a real instant and is kept exactly; anything else is a floating local
  // wall-clock, resolved in the local zone instead of being read as UTC.
  const startsAt = hasZoneDesignator(raw) ? Date.parse(raw) : floatingLocalMs(dateIso, timeText);
  return Number.isFinite(startsAt)
    ? { startsAt, dateIso, ...(timeText ? { timeText } : {}) }
    : { dateIso, ...(timeText ? { timeText } : {}) };
}

// -------------------------------------------------------------------------------------------------
// A. Safe bounded `.pkpass` ZIP reader & parser
// -------------------------------------------------------------------------------------------------

/**
 * Read a signed or unsigned Apple Wallet pass from a ZIP buffer. Returns null unless `pass.json`
 * is present and is a valid JSON object. Never throws.
 *
 * @param {Buffer | Uint8Array} input
 * @returns {object | null}
 */
export function parsePkpass(input) {
  if (!input || (typeof Buffer !== 'undefined' && !Buffer.isBuffer(input) && !(input instanceof Uint8Array))) return null;
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buffer.length === 0 || buffer.length > MAX_PKPASS_BYTES) return null;

  const eocd = buffer.lastIndexOf(EOCD_SIG);
  if (eocd < 0 || eocd + 22 > buffer.length) return null;
  const disk = buffer.readUInt16LE(eocd + 4);
  const cdDisk = buffer.readUInt16LE(eocd + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocd + 8);
  const entriesTotal = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (disk !== 0 || cdDisk !== 0 || entriesOnDisk !== entriesTotal) return null;
  if (entriesTotal === 0 || entriesTotal > MAX_ZIP_ENTRIES) return null;
  if (!Number.isSafeInteger(cdOffset) || !Number.isSafeInteger(cdSize)) return null;
  if (cdOffset + cdSize > buffer.length) return null;

  const found = Object.create(null);
  let pos = cdOffset;
  for (let i = 0; i < entriesTotal; i += 1) {
    if (pos + 46 > buffer.length || !buffer.subarray(pos, pos + 4).equals(CENTRAL_SIG)) return null;
    const method = buffer.readUInt16LE(pos + 10);
    const packedSize = buffer.readUInt32LE(pos + 20);
    const unpackedSize = buffer.readUInt32LE(pos + 24);
    const nameLength = buffer.readUInt16LE(pos + 28);
    const extraLength = buffer.readUInt16LE(pos + 30);
    const commentLength = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);
    const nameStart = pos + 46;
    const entryEnd = nameStart + nameLength + extraLength + commentLength;
    if (entryEnd > buffer.length) return null;
    const name = buffer.toString('utf8', nameStart, nameStart + nameLength);
    if (unsafeZipName(name)) return null;
    pos = entryEnd;

    if (!REQUIRED_PKPASS_FILES.has(name)) continue;
    if (!Number.isSafeInteger(localOffset) || !Number.isSafeInteger(packedSize)) continue;
    if (unpackedSize > MAX_ENTRY_UNCOMPRESSED || packedSize > buffer.length) continue;
    if (localOffset + 30 > buffer.length || !buffer.subarray(localOffset, localOffset + 4).equals(LOCAL_SIG)) continue;
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + packedSize;
    if (dataStart > buffer.length || dataEnd > buffer.length) continue;

    const slice = buffer.subarray(dataStart, dataEnd);
    let bytes;
    try {
      if (method === 0) {
        bytes = Buffer.from(slice);
      } else if (method === 8) {
        bytes = inflateRawSync(slice, { maxOutputLength: MAX_ENTRY_UNCOMPRESSED });
      } else {
        continue;
      }
    } catch {
      continue;
    }
    if (bytes.length > MAX_ENTRY_UNCOMPRESSED) continue;
    found[name] = bytes;
  }

  const passBytes = found['pass.json'];
  if (!passBytes) return null;
  let pass;
  try {
    pass = JSON.parse(passBytes.toString('utf8'));
  } catch {
    return null;
  }
  if (!pass || typeof pass !== 'object' || Array.isArray(pass)) return null;

  let manifest = null;
  if (found['manifest.json']) {
    try {
      const parsed = JSON.parse(found['manifest.json'].toString('utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length > 0) manifest = parsed;
    } catch {
      manifest = null;
    }
  }
  const signature = found['signature'];
  const hasSignature = Buffer.isBuffer(signature) && signature.length > 0;
  const applePassSigned = Boolean(manifest && hasSignature);

  const fields = passFields(pass);
  const primary = firstPrimary(pass);
  const organization = cleanLine(pass.organizationName, 200);
  const title = cleanLine(pass.description, 300) || fieldValue(primary) || organization || undefined;
  const kind = kindOfPass(pass, title, organization);
  const starts = startsFrom(pass.relevantDate);
  const venue = locationOfPass(pass, fields);
  const seat = assembleSeat(fields);
  const bookingRef = fieldValue(findField(fields, ['confirmation', 'booking', 'reference', 'order', 'ticket'])) || cleanLine(pass.serialNumber, 200) || undefined;
  const barcode = readBarcode(pass);
  const passTypeIdentifier = cleanLine(pass.passTypeIdentifier, 200) || undefined;
  const serialNumber = cleanLine(pass.serialNumber, 200) || undefined;

  const ticket = {
    source: 'pkpass',
    id: stableId('pkpass', [passTypeIdentifier, serialNumber, title, starts.dateIso, starts.timeText, venue, seat, bookingRef, barcode?.format, barcode?.message]),
    ...(title ? { title } : {}),
    ...(organization ? { organization } : {}),
    kind,
    ...starts,
    ...(venue ? { venue } : {}),
    ...(seat ? { seat } : {}),
    ...(bookingRef ? { bookingRef } : {}),
    ...(barcode ? { barcode } : {}),
    ...(passTypeIdentifier ? { passTypeIdentifier } : {}),
    ...(serialNumber ? { serialNumber } : {}),
    wallet: { applePassAvailable: applePassSigned },
  };
  return ticket;
}

/** @param {string} name @returns {boolean} */
function unsafeZipName(name) {
  return name.includes('\u0000') || name.includes('..') || name.startsWith('/') || name.startsWith('\\');
}

/** @param {object} pass @returns {object[]} */
function passFields(pass) {
  const out = [];
  for (const style of ['eventTicket', 'boardingPass', 'coupon', 'storeCard', 'generic']) {
    const section = pass[style];
    if (!section || typeof section !== 'object') continue;
    for (const group of ['primaryFields', 'secondaryFields', 'auxiliaryFields', 'backFields', 'headerFields']) {
      if (Array.isArray(section[group])) out.push(...section[group].filter((field) => field && typeof field === 'object'));
    }
  }
  return out;
}

/** @param {object} pass @returns {object | null} */
function firstPrimary(pass) {
  for (const style of ['eventTicket', 'boardingPass', 'coupon', 'storeCard', 'generic']) {
    const section = pass[style];
    if (section && Array.isArray(section.primaryFields) && section.primaryFields[0]) return section.primaryFields[0];
  }
  return null;
}

/** @param {object | null} field @returns {string} */
function fieldValue(field) {
  if (!field) return '';
  return cleanLine(field.value ?? field.label ?? '', 300);
}

/** @param {object[]} fields @param {string[]} names @returns {object | null} */
function findField(fields, names) {
  for (const field of fields) {
    const key = cleanLine(field.key, 100).toLowerCase();
    const label = cleanLine(field.label, 100).toLowerCase();
    for (const name of names) {
      if (key === name || label === name || key.includes(name) || label.includes(name)) return field;
    }
  }
  return null;
}

/** @param {object} pass @param {string} title @param {string} organization @returns {string} */
function kindOfPass(pass, title, organization) {
  let kind = 'ticket';
  if (pass.eventTicket && typeof pass.eventTicket === 'object') kind = 'event';
  else if (pass.boardingPass && typeof pass.boardingPass === 'object') {
    const transit = String(pass.boardingPass.transitType || '');
    if (transit === 'PKTransitTypeAir') kind = 'flight';
    else if (transit === 'PKTransitTypeTrain') kind = 'train';
  }
  if ((kind === 'event' || kind === 'ticket') && /\b(cinema|film|screening)\b/i.test(`${title} ${organization}`)) kind = 'cinema';
  return kind;
}

/** @param {object} pass @param {object[]} fields @returns {string | undefined} */
function locationOfPass(pass, fields) {
  if (Array.isArray(pass.locations)) {
    for (const location of pass.locations) {
      const value = location && typeof location === 'object' ? cleanLine(location.relevantText, 200) : '';
      if (value) return value;
    }
  }
  const field = findField(fields, ['venue', 'location', 'place', 'theatre', 'theater', 'cinema', 'stadium', 'hall', 'origin']);
  const value = fieldValue(field);
  return value || undefined;
}

/** @param {object[]} fields @returns {string | undefined} */
function assembleSeat(fields) {
  const parts = [];
  for (const [name, display] of [['section', 'Section'], ['row', 'Row'], ['seat', 'Seat'], ['gate', 'Gate'], ['door', 'Door']]) {
    const field = findField(fields, [name]);
    const value = fieldValue(field);
    if (value) parts.push(`${display} ${value}`);
  }
  return parts.length ? parts.join(', ') : undefined;
}

/** @param {object} pass @returns {{ format: string, message: string, altText?: string } | undefined} */
function readBarcode(pass) {
  const raw = (Array.isArray(pass.barcodes) && pass.barcodes[0]) || pass.barcode;
  if (!raw || typeof raw !== 'object') return undefined;
  const format = cleanLine(raw.format, 100);
  // A barcode is opaque data. Text cleanup or truncation would produce a different code.
  const message = raw.message;
  if (typeof message !== 'string' || message.length > 4096 || !message.isWellFormed()) return undefined;
  if (!format || !message) return undefined;
  const altText = cleanLine(raw.altText, 200);
  const messageEncoding = cleanLine(raw.messageEncoding, 100);
  const barcode = { format, message };
  if (altText) barcode.altText = altText;
  if (messageEncoding) barcode.messageEncoding = messageEncoding;
  return barcode;
}

// -------------------------------------------------------------------------------------------------
// B. Raw MIME `.pkpass` attachment extractor
// -------------------------------------------------------------------------------------------------

const MAX_MIME_DEPTH = 10;
const MAX_MIME_PARTS = 200;
const MAX_PKPASS_ATTACHMENTS = 20;

/**
 * Find `.pkpass` attachments in a raw MIME message and decode their bytes. Never throws.
 *
 * @param {Buffer | Uint8Array} rawMimeBuffer
 * @returns {{ name: string, bytes: Buffer }[]}
 */
export function extractPkpassAttachments(rawMimeBuffer) {
  if (!rawMimeBuffer) return [];
  const raw = Buffer.isBuffer(rawMimeBuffer) ? rawMimeBuffer : Buffer.from(rawMimeBuffer);
  if (raw.length === 0) return [];
  const found = [];
  walk(raw, 0);
  return found;

  function walk(part, depth) {
    if (depth > MAX_MIME_DEPTH || found.length >= MAX_PKPASS_ATTACHMENTS) return;
    const { headers, body } = splitHeaders(part);
    const type = parseParameters(headers.get('content-type') || 'text/plain');
    const disposition = parseParameters(headers.get('content-disposition') || '');
    const mime = /^[\w.+-]+\/[\w.+-]+$/.test(type.value) ? type.value : 'text/plain';

    if (mime.startsWith('multipart/')) {
      const boundary = type.params.boundary;
      if (boundary && boundary.length <= 200) {
        for (const inner of splitPartsBounded(body, boundary, MAX_MIME_PARTS)) walk(inner, depth + 1);
      }
      return;
    }

    const rawName = disposition.params.filename || type.params.name || '';
    const isPkpass = mime === 'application/vnd.apple.pkpass' || /\.pkpass$/i.test(rawName);
    if (!isPkpass) return;

    const encoding = String(headers.get('content-transfer-encoding') || '').trim().toLowerCase();
    let bytes = null;
    if (encoding === 'base64') bytes = decodeBase64Bounded(body, MAX_PKPASS_BYTES);
    else if (body.length <= MAX_PKPASS_BYTES) bytes = Buffer.from(body);
    if (!bytes || bytes.length === 0 || bytes.length > MAX_PKPASS_BYTES) return;
    found.push({ name: fileName(rawName) || 'ticket.pkpass', bytes });
  }
}

/** @param {Buffer} body @param {number} maxBytes @returns {Buffer | null} */
function decodeBase64Bounded(body, maxBytes) {
  let count = 0;
  for (const byte of body) if (byte > 32 && byte !== 61) count += 1;
  if (Math.floor((count * 3) / 4) > maxBytes) return null;
  try {
    return Buffer.from(body.toString('latin1'), 'base64');
  } catch {
    return null;
  }
}

/** @param {Buffer} body @param {string} boundary @param {number} limit @returns {Buffer[]} */
function splitPartsBounded(body, boundary, limit) {
  const marker = Buffer.from(`--${boundary}`, 'utf8');
  const parts = [];
  let start = -1;
  for (let at = body.indexOf(marker); at !== -1 && parts.length < limit; at = body.indexOf(marker, at + marker.length)) {
    if (at > 0 && body[at - 1] !== 10) continue;
    let next = at + marker.length;
    const isEnd = body[next] === 45 && body[next + 1] === 45;
    if (!isEnd) {
      while (body[next] === 32 || body[next] === 9 || body[next] === 13) next += 1;
      if (next < body.length && body[next] !== 10) continue;
    }
    if (start !== -1) {
      const end = Math.max(start, at - (body[at - 2] === 13 ? 2 : 1));
      if (end > start) parts.push(body.subarray(start, end));
    }
    if (isEnd) return parts;
    start = next + 1;
  }
  if (start !== -1 && start < body.length) parts.push(body.subarray(start));
  return parts;
}

// -------------------------------------------------------------------------------------------------
// C. Save to Google Wallet link extractor
// -------------------------------------------------------------------------------------------------

const HREF_RE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const WALLET_PATH_RE = /(?:https?:\/\/)?pay\.google\.com\/gp\/v\/save\/[^\s<>"')\]]+/gi;

/**
 * Extract strictly validated `https://pay.google.com/gp/v/save/...` links from HTML and plain text.
 * Nothing is fetched and lookalike hosts are rejected.
 *
 * @param {{ html?: string, text?: string }} [parts]
 * @returns {string[]}
 */
export function extractGoogleWalletLinks({ html = '', text = '' } = {}) {
  const out = [];
  const seen = new Set();

  if (typeof html === 'string') {
    const source = html.slice(0, 512_000);
    for (const match of source.matchAll(HREF_RE)) {
      push(decodeEntities(match[1] ?? match[2] ?? match[3] ?? ''));
    }
  }
  if (typeof text === 'string') {
    const source = text.slice(0, 256_000);
    for (const match of source.matchAll(WALLET_PATH_RE)) {
      const before = match.index ? source[match.index - 1] : '';
      // Never let `pay.google.com` be lifted out of a larger host such as `evilpay.google.com`.
      if (before && /[A-Za-z0-9.-]/.test(before)) continue;
      push(match[0]);
    }
  }

  function push(raw) {
    const url = validateGoogleWalletUrl(raw);
    if (url && !seen.has(url)) {
      seen.add(url);
      out.push(url);
    }
  }
  return out;
}

/** @param {string} raw @returns {string | null} */
function validateGoogleWalletUrl(raw) {
  let value = String(raw ?? '').trim().replace(/[.,;:!?)\]}>]+$/g, '');
  if (!value) return null;
  if (value.startsWith('//')) value = `https:${value}`;
  else if (/^pay\.google\.com\//i.test(value)) value = `https://${value}`;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.hostname.toLowerCase() !== 'pay.google.com') return null;
  const prefix = '/gp/v/save/';
  if (!url.pathname.startsWith(prefix)) return null;
  const token = url.pathname.slice(prefix.length);
  if (token.length < 8) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(token)) return null;
  return url.href;
}

// -------------------------------------------------------------------------------------------------
// D. JSON-LD & plain ticket text parser
// -------------------------------------------------------------------------------------------------

const MAX_TICKET_TEXT_CHARS = 100_000;
const SCRIPT_LD_RE = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;
const TICKET_TYPES = new Set(['eventreservation', 'ticket', 'flightreservation', 'trainreservation']);

/**
 * Parse the first schema.org ticket reservation in HTML. Read-only; nothing is fetched.
 *
 * @param {string} html
 * @returns {object | null}
 */
export function parseTicketMarkup(html) {
  if (typeof html !== 'string') return null;
  const source = html.slice(0, 512_000);
  if (!source.toLowerCase().includes('ld+json')) return null;
  let blocks = 0;
  for (const match of source.matchAll(SCRIPT_LD_RE)) {
    if ((blocks += 1) > 20) break;
    let raw = (match[1] || '').trim();
    if (raw.startsWith('<!--')) raw = raw.slice(4);
    if (raw.endsWith('-->')) raw = raw.slice(0, -3);
    raw = raw.slice(0, 256_000);
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      continue;
    }
    const node = findTicketNode(json);
    if (node) return buildJsonLdTicket(node);
  }
  return null;
}

/** @param {unknown} node @returns {object | null} */
function findTicketNode(node) {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findTicketNode(item);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  if (nodeTypes(node).some((type) => TICKET_TYPES.has(type))) return node;
  if (Array.isArray(node['@graph'])) {
    for (const item of node['@graph']) {
      const found = findTicketNode(item);
      if (found) return found;
    }
  }
  return null;
}

/** @param {object} node @returns {string[]} */
function nodeTypes(node) {
  const raw = node['@type'];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.filter((type) => typeof type === 'string').map((type) => type.split('/').pop().toLowerCase());
}

/** @param {object} node @returns {object} */
function buildJsonLdTicket(node) {
  const types = nodeTypes(node);
  const isFlight = types.includes('flightreservation');
  const isTrain = types.includes('trainreservation');
  const reserved = isObject(node.reservedTicket) ? node.reservedTicket : null;
  const reservationFor = isObject(node.reservationFor) ? node.reservationFor : null;
  const title = ldText(reservationFor?.name) || (typeof node.reservationFor === 'string' ? cleanLine(node.reservationFor, 200) : '') || ldText(node.name) || undefined;
  const starts = startsFrom(ldText(reservationFor?.startDate) || ldText(node.startDate));
  const venue = locationText(reservationFor?.location) || locationText(node.location) || undefined;
  const seat = assembleSeatFromJsonLd(reserved?.ticketedSeat || node.ticketedSeat);
  const bookingRef = ldText(node.reservationNumber) || ldText(node.ticketNumber) || ldText(reserved?.ticketNumber) || undefined;
  const token = ldText(reserved?.ticketToken) || ldText(node.ticketToken) || undefined;
  const barcode = token ? { message: token } : undefined;
  const isStandaloneTicket = types.includes('ticket') && !types.includes('eventreservation') && !isFlight && !isTrain;
  const kind = isFlight ? 'flight' : isTrain ? 'train' : inferKind(`${title} ${venue}`, isStandaloneTicket ? 'ticket' : 'event');

  return {
    source: 'json-ld',
    id: stableId('json-ld', [title, starts.dateIso, starts.timeText, venue, seat, bookingRef, token]),
    ...(title ? { title } : {}),
    kind,
    ...starts,
    ...(venue ? { venue } : {}),
    ...(seat ? { seat } : {}),
    ...(bookingRef ? { bookingRef } : {}),
    ...(barcode ? { barcode } : {}),
    wallet: { applePassAvailable: false },
  };
}

/** @param {unknown} value @returns {string} */
function ldText(value) {
  if (typeof value === 'string' || typeof value === 'number') return cleanLine(value, 200);
  if (Array.isArray(value)) {
    for (const item of value) {
      const text = ldText(item);
      if (text) return text;
    }
    return '';
  }
  if (value && typeof value === 'object') return ldText(value.name) || ldText(value.address?.streetAddress) || '';
  return '';
}

/** @param {unknown} value @returns {string} */
function locationText(value) {
  if (!value) return '';
  if (typeof value === 'string') return cleanLine(value, 300);
  if (Array.isArray(value)) {
    for (const item of value) {
      const text = locationText(item);
      if (text) return text;
    }
    return '';
  }
  if (typeof value !== 'object') return '';
  const name = ldText(value.name);
  const address = isObject(value.address) ? value.address : null;
  const addressText = address
    ? [address.streetAddress, address.addressLocality, address.addressRegion].map((part) => cleanLine(part, 200)).filter(Boolean).join(', ')
    : '';
  return cleanLine([name, addressText].filter(Boolean).join(', '), 300);
}

/** @param {unknown} value @returns {string | undefined} */
function assembleSeatFromJsonLd(value) {
  if (!isObject(value)) return undefined;
  const parts = [];
  const section = ldText(value.seatSection);
  const row = ldText(value.seatRow);
  const number = ldText(value.seatNumber) || ldText(value.seatLocation);
  if (section) parts.push(`Section ${section}`);
  if (row) parts.push(`Row ${row}`);
  if (number) parts.push(`Seat ${number}`);
  return parts.length ? parts.join(', ') : undefined;
}

/** @param {unknown} value @returns {boolean} */
function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** @param {string} text @param {string} [fallback] @returns {string} */
function inferKind(text, fallback = 'ticket') {
  const value = text.toLowerCase();
  if (/\b(flight|airline|airport|departure gate|boarding)\b/.test(value)) return 'flight';
  if (/\b(train|railway|rail|platform|station)\b/.test(value)) return 'train';
  if (/\b(cinema|film|screening|movie)\b/.test(value) || /\bscreen\s*\d/i.test(value)) return 'cinema';
  if (/\b(concert|gig|festival|theatre|theater|music|orchestra|ballet|opera|show)\b/.test(value)) return 'concert';
  if (/\b(match|fixture|game|stadium)\b/.test(value)) return 'event';
  return fallback;
}

const PROMO_RE = /\b(tickets? on sale|buy (?:your )?tickets?|book now|get your tickets?|win tickets?|early bird|\d+\s*%\s*off)\b/i;
const PARCEL_RE = /\b(parcels?|packages?|shipments?|dispatched|dispatch|delivery|courier|tracking (?:number|no\.?)|dpd|dhl|ups|fedex|evri|hermes|yodel|royal mail|usps|postnl)\b/i;
const TICKET_SIGNAL_RE = /\b(your (?:[a-z]+ ){0,4}tickets?|e-?tickets?|booking confirmation|ticket confirmation|order confirmed for|boarding pass|admit one|your seats?|qr code for entry|qr code is your ticket|mobile ticket|ticket (?:is|has been) confirmed)\b/i;
const SEAT_COMPONENTS = [['screen', 'Screen'], ['section', 'Section'], ['row', 'Row'], ['seat', 'Seat'], ['gate', 'Gate'], ['door', 'Door']];
const BOOKING_REF_RE = /\b(?:booking\s*(?:reference|ref)|confirmation\s*(?:number|code|ref)|ticket\s*(?:number|no|ref)|reservation\s*(?:number|code|ref)|order\s*(?:number|ref|#|id)|reference|ref)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/._-]{3,30})\b/i;

/**
 * Detect a confirmed ticket in plain text and return normalized fields, or null for mail that is
 * clearly marketing, shipping, or not a ticket.
 *
 * @param {{ subject?: string, text?: string, html?: string, from?: string, date?: number | null }} [mail]
 * @returns {object | null}
 */
export function parseTicketText({ subject = '', text = '', html = '', from = '', date = null } = {}) {
  const htmlSource = (typeof html === 'string' ? html : '').slice(0, 512_000);
  const markup = parseTicketMarkup(htmlSource);
  if (markup) return markup;

  const plain = (typeof text === 'string' && text.trim() ? text : htmlToText(htmlSource)).slice(0, MAX_TICKET_TEXT_CHARS).replace(/\r\n?/g, '\n');
  const head = `${subject}\n${plain}`;
  if (PROMO_RE.test(head)) return null;
  const evidence = TICKET_SIGNAL_RE.test(head);
  if (PARCEL_RE.test(head) && !evidence) return null;
  if (!evidence) return null;

  const details = extractTextTicketDetails(subject, plain);
  if (!details.hasConcrete) return null;

  const title = cleanLine(subject, 200) || deriveTitle(plain) || undefined;
  return {
    source: 'text',
    id: stableId('text', [title, details.dateIso, details.timeText, details.venue, details.seat, details.bookingRef]),
    ...(title ? { title } : {}),
    kind: details.kind,
    ...(details.startsAt !== undefined ? { startsAt: details.startsAt } : {}),
    ...(details.dateIso ? { dateIso: details.dateIso } : {}),
    ...(details.timeText ? { timeText: details.timeText } : {}),
    ...(details.venue ? { venue: details.venue } : {}),
    ...(details.seat ? { seat: details.seat } : {}),
    ...(details.bookingRef ? { bookingRef: details.bookingRef } : {}),
    wallet: { applePassAvailable: false },
  };
}

/** @param {string} subject @param {string} plain @returns {object} */
function extractTextTicketDetails(subject, plain) {
  const dateIso = extractDateIso(plain);
  const timeText = extractTimeText(plain);
  const venue = extractVenue(plain);
  const seat = extractSeat(plain);
  const bookingRef = extractBookingRef(plain);
  const startsAt = dateIso ? floatingLocalMs(dateIso, timeText) : undefined;
  return {
    kind: inferKind(`${subject}\n${plain}`),
    startsAt: Number.isFinite(startsAt) ? startsAt : undefined,
    dateIso,
    timeText,
    venue,
    seat,
    bookingRef,
    hasConcrete: Boolean(dateIso || timeText || venue || seat || bookingRef),
  };
}

/** @param {string} text @returns {string | undefined} */
function extractDateIso(text) {
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return iso[0];
  const named = /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{4})\b/i.exec(text);
  if (!named) return undefined;
  const month = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }[named[2].toLowerCase()];
  return `${named[3]}-${String(month).padStart(2, '0')}-${String(named[1]).padStart(2, '0')}`;
}

/** @param {string} text @returns {string | undefined} */
function extractTimeText(text) {
  const match = /\b(\d{1,2}):(\d{2})(?:\s*(am|pm))?\b/i.exec(text);
  if (!match) return undefined;
  let hour = Number(match[1]);
  const minute = match[2];
  const meridiem = (match[3] || '').toLowerCase();
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;
  if (hour > 23) return undefined;
  return `${String(hour).padStart(2, '0')}:${minute}`;
}

/** @param {string} text @returns {string | undefined} */
function extractVenue(text) {
  const labelled = /\b(?:venue|location|where)\s*[:：-]\s*([^\n,;]{3,120})/i.exec(text);
  if (labelled) {
    const value = labelled[1]
      .split(/\s+(?=\d{4}-\d{2}-\d{2})/)[0]
      .split(/\s+(?=\d{1,2}:\d{2})/)[0]
      .split(/\s+(?=\b(?:at|on|from|this|for)\b)/i)[0]
      .replace(/[.,;:!?]+$/, '')
      .trim();
    return value ? cleanLine(value, 200) : undefined;
  }
  const at = /\bat\s+(?:the\s+)?([A-Z][A-Za-z0-9 '&.-]{2,80})(?=\s+(?:on|at|from|this|for|,|\.|\n|$))/i.exec(text);
  if (at) return cleanLine(at[1], 200);
  return undefined;
}

/** @param {string} text @returns {string | undefined} */
function extractSeat(text) {
  const parts = [];
  for (const [name, display] of SEAT_COMPONENTS) {
    const match = new RegExp(`\\b${name}\\s*[:#-]?\\s*([A-Za-z0-9][A-Za-z0-9/]{0,15})`, 'i').exec(text);
    if (match) parts.push(`${display} ${cleanLine(match[1], 20)}`);
  }
  return parts.length ? parts.join(', ') : undefined;
}

/** @param {string} text @returns {string | undefined} */
function extractBookingRef(text) {
  const match = BOOKING_REF_RE.exec(text);
  if (!match) return undefined;
  return cleanLine(match[1], 40).replace(/[.,;:!?]+$/, '');
}

/** @param {string} plain @returns {string | undefined} */
function deriveTitle(plain) {
  const match = /\b(?:your (?:e-?)?ticket|e-?ticket|booking confirmation|order confirmed for)\s+(?:for|to)\s+([^\n,.;]{3,120})/i.exec(plain);
  return match ? cleanLine(match[1], 120) : undefined;
}

// -------------------------------------------------------------------------------------------------
// E. Combined mail ticket detector & calendar matcher
// -------------------------------------------------------------------------------------------------

/**
 * Detect every ticket carried by one mail and merge Wallet options into one record when a `.pkpass`
 * and a Google Wallet link arrive together.
 *
 * @param {{ id?: string, subject?: string, from?: string, date?: number | null, text?: string, html?: string, raw?: Buffer | Uint8Array, pkpassBuffers?: (Buffer | Uint8Array)[] }} mail
 * @returns {object[]}
 */
export function detectTicketsInMail(mail = {}) {
  const pkpassBuffers = mail.pkpassBuffers !== undefined ? mail.pkpassBuffers : extractRawPkpassBuffers(mail.raw);
  const pkpassTickets = [];
  for (const bytes of pkpassBuffers || []) {
    const ticket = parsePkpass(bytes);
    if (ticket) pkpassTickets.push(ticket);
  }

  const html = typeof mail.html === 'string' ? mail.html : '';
  const text = typeof mail.text === 'string' ? mail.text : '';
  const derived = deriveMailText(mail, html, text);
  const links = extractGoogleWalletLinks({ html: derived.html || html, text: derived.text || text });
  const textTicket = parseTicketText({
    subject: mail.subject || '',
    text: derived.text || text,
    html: derived.html || html,
    from: mail.from || '',
    date: mail.date ?? null,
  });

  const tickets = [];
  if (pkpassTickets.length) {
    for (let i = 0; i < pkpassTickets.length; i += 1) {
      const ticket = pkpassTickets[i];
      const link = links.length === 1 ? (i === 0 ? links[0] : undefined) : links[i];
      if (link) ticket.wallet = { ...ticket.wallet, googleWalletUrl: link };
      tickets.push(ticket);
    }
  } else if (links.length) {
    for (let i = 0; i < links.length; i += 1) {
      tickets.push(buildGoogleWalletTicket(links[i], i === 0 ? textTicket : null, mail));
    }
  } else if (textTicket) {
    tickets.push(textTicket);
  }

  const seen = new Set();
  const out = [];
  for (const ticket of tickets) {
    if (!ticket || !ticket.id || seen.has(ticket.id)) continue;
    if (ticket.dateIso) ticket.highlightDay = ticket.dateIso;
    seen.add(ticket.id);
    out.push(ticket);
  }
  return out;
}

/** @param {Buffer | Uint8Array | undefined} raw @returns {Buffer[]} */
function extractRawPkpassBuffers(raw) {
  if (!raw) return [];
  return extractPkpassAttachments(raw).map(({ bytes }) => bytes);
}

/** @param {object} mail @param {string} html @param {string} text @returns {{ html: string, text: string }} */
function deriveMailText(mail, html, text) {
  if (!mail.raw || (html && text)) return { html: '', text: '' };
  const raw = Buffer.isBuffer(mail.raw) ? mail.raw : Buffer.from(mail.raw);
  const derived = { html: '', text: '' };
  if (!html) derived.html = raw.toString('latin1');
  if (!text) {
    try {
      derived.text = parseMessage(raw).text || '';
    } catch {
      derived.text = '';
    }
  }
  return derived;
}

/** @param {string} link @param {object | null} textTicket @param {object} mail @returns {object} */
function buildGoogleWalletTicket(link, textTicket, mail) {
  const subject = cleanLine(mail.subject, 200);
  const mailHtml = (typeof mail.html === 'string' ? mail.html : '').slice(0, 512_000);
  const plain = (typeof mail.text === 'string' && mail.text.trim() ? mail.text : htmlToText(mailHtml)).slice(0, MAX_TICKET_TEXT_CHARS).replace(/\r\n?/g, '\n');
  const details = textTicket || extractTextTicketDetails(subject, plain);
  const title = details.title || subject || undefined;
  return {
    source: 'google-wallet',
    id: stableId('google-wallet', [link]),
    ...(title ? { title } : {}),
    kind: details.kind || 'ticket',
    ...(details.startsAt !== undefined ? { startsAt: details.startsAt } : {}),
    ...(details.dateIso ? { dateIso: details.dateIso } : {}),
    ...(details.timeText ? { timeText: details.timeText } : {}),
    ...(details.venue ? { venue: details.venue } : {}),
    ...(details.seat ? { seat: details.seat } : {}),
    ...(details.bookingRef ? { bookingRef: details.bookingRef } : {}),
    ...(details.barcode ? { barcode: details.barcode } : {}),
    wallet: { applePassAvailable: false, googleWalletUrl: link },
  };
}

/**
 * Find the calendar event that belongs to a ticket: the same day plus a matching title, venue, or
 * start time within 90 minutes. Returns the best event, or null.
 *
 * @param {{ title?: string, dateIso?: string, startsAt?: number, venue?: string }} ticket
 * @param {{ id: string, title?: string, startsAt?: number, endsAt?: number, location?: string, start?: number, place?: string }[]} events
 * @returns {object | null}
 */
export function matchTicketToCalendarEvents(ticket, events) {
  if (!ticket || !Array.isArray(events)) return null;
  // An offset-bearing timestamp can fall on a different local day than its printed date.
  const ticketDate = localDayOfMs(ticket.startsAt) || ticket.dateIso;
  let best = null;
  let bestScore = -1;
  let bestDistance = Infinity;
  for (const event of events) {
    if (!event) continue;
    const eventStart = event.startsAt ?? event.start;
    const eventDate = localDayOfMs(eventStart);
    if (ticketDate && eventDate && ticketDate !== eventDate) continue;
    let score = 0;
    let distance = Infinity;
    if (ticket.title && event.title && sameText(ticket.title, event.title)) score += 1;
    const eventPlace = event.location ?? event.place ?? '';
    if (ticket.venue && eventPlace && sameText(ticket.venue, eventPlace)) score += 1;
    if (Number.isFinite(ticket.startsAt) && Number.isFinite(eventStart)) {
      const gap = Math.abs(ticket.startsAt - eventStart);
      if (gap <= 90 * 60_000) {
        score += 1;
        distance = gap;
      }
    }
    if (score === 0) continue;
    if (score > bestScore || (score === bestScore && distance < bestDistance)) {
      best = event;
      bestScore = score;
      bestDistance = distance;
    }
  }
  return best;
}

/** @param {string} a @param {string} b @returns {boolean} */
function sameText(a, b) {
  const fold = (value) => String(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const left = fold(a);
  const right = fold(b);
  return Boolean(left && right) && (left === right || left.includes(right) || right.includes(left));
}

// -------------------------------------------------------------------------------------------------
// F. Wallet asset extraction for one parsed mail message (sender-supplied passes only)
// -------------------------------------------------------------------------------------------------

const APPLE_BARCODE_FORMATS = new Map([
  ['PKBarcodeFormatQR', 'QRCode'],
  ['PKBarcodeFormatPDF417', 'PDF417'],
  ['PKBarcodeFormatAztec', 'Aztec'],
  ['PKBarcodeFormatCode128', 'Code128'],
]);

/**
 * Extract ticket wallet assets from one parsed mail message: sender-attached Apple Wallet passes
 * (no signing verification is performed) and verified Google Wallet save links. Private/No AI mail
 * is flagged for exclusion from agent paths but remains visible to local rule-based UI.
 *
 * @param {{
 *   id: string,
 *   accountId?: string,
 *   subject: string,
 *   text: string,
 *   html: string,
 *   attachments?: { attachmentId: string, filename: string, contentType: string, content: Uint8Array }[],
 *   flags?: { private?: boolean, noAI?: boolean }
 * }} [mailMessage]
 * @returns {{
 *   id: string,
 *   sourceMailId: string,
 *   subject: string,
 *   event: { name: string | null, startsAt: string | null, endsAt: string | null, location: string | null, seat: string | null },
 *   wallet: {
 *     applePass: null | { attachmentId: string, filename: string, contentType: 'application/vnd.apple.pkpass', size: number, barcode: null | { format: string, message: string, encoding: string | null } },
 *     googleWallet: null | { saveUrl: string }
 *   },
 *   excludeFromAgent: boolean
 * }[]}
 */
export function extractTicketWalletAssets(mailMessage = {}) {
  try {
    const mailId = typeof mailMessage.id === 'string' ? mailMessage.id : '';
    const subject = typeof mailMessage.subject === 'string' ? mailMessage.subject : '';
    const flags = mailMessage.flags && typeof mailMessage.flags === 'object' ? mailMessage.flags : {};
    const excludeFromAgent = Boolean(flags.private || flags.noAI);

    const pkpassInfos = [];
    for (const attachment of Array.isArray(mailMessage.attachments) ? mailMessage.attachments : []) {
      if (!attachment || typeof attachment !== 'object') continue;
      const filename = typeof attachment.filename === 'string' ? attachment.filename : '';
      const contentType = typeof attachment.contentType === 'string' ? attachment.contentType : '';
      if (contentType !== 'application/vnd.apple.pkpass' && !/\.pkpass$/i.test(filename)) continue;
      const content = attachment.content;
      if (!(content instanceof Uint8Array)) continue;
      let parsed = null;
      try {
        parsed = parsePkpass(content);
      } catch {
        parsed = null;
      }
      pkpassInfos.push({
        attachmentId: typeof attachment.attachmentId === 'string' ? attachment.attachmentId : '',
        filename: filename || 'ticket.pkpass',
        content,
        parsed,
      });
    }

    const applePassById = new Map();
    const pkpassBuffers = [];
    for (const info of pkpassInfos) {
      if (!info.parsed) continue;
      pkpassBuffers.push(info.content);
      if (info.parsed.wallet?.applePassAvailable === true) applePassById.set(info.parsed.id, info);
    }

    const detected = detectTicketsInMail({
      id: mailId,
      subject,
      text: typeof mailMessage.text === 'string' ? mailMessage.text : '',
      html: typeof mailMessage.html === 'string' ? mailMessage.html : '',
      pkpassBuffers,
    });

    const items = [];
    let n = 0;
    for (const ticket of detected) {
      n += 1;
      let applePass = null;
      if (ticket.source === 'pkpass') {
        const info = applePassById.get(ticket.id);
        if (info) applePass = walletApplePass(info);
      }
      const googleWallet = verifiedGoogleWallet(ticket.wallet?.googleWalletUrl);
      items.push({
        id: `${mailId}:ticket:${n}`,
        sourceMailId: mailId,
        subject,
        event: {
          name: typeof ticket.title === 'string' && ticket.title ? ticket.title : null,
          startsAt: Number.isFinite(ticket.startsAt) ? new Date(ticket.startsAt).toISOString() : null,
          endsAt: null,
          location: typeof ticket.venue === 'string' && ticket.venue ? ticket.venue : null,
          seat: typeof ticket.seat === 'string' && ticket.seat ? ticket.seat : null,
        },
        wallet: { applePass, googleWallet },
        excludeFromAgent,
      });
    }
    return items;
  } catch {
    return [];
  }
}

/** @param {{ attachmentId: string, filename: string, content: Uint8Array, parsed: object }} info */
function walletApplePass(info) {
  const barcode = info.parsed.barcode?.format && info.parsed.barcode?.message
    ? {
      format: walletBarcodeFormat(info.parsed.barcode.format),
      message: info.parsed.barcode.message,
      encoding: info.parsed.barcode.messageEncoding ?? null,
    }
    : null;
  return {
    attachmentId: info.attachmentId,
    filename: info.filename,
    contentType: 'application/vnd.apple.pkpass',
    size: info.content.length,
    barcode,
  };
}

/**
 * Re-verify a candidate Google Wallet save URL with the same strict extractor used for detection.
 * Only an exact `https://pay.google.com/gp/v/save/...` match is kept.
 *
 * @param {string | undefined} candidate
 * @returns {{ saveUrl: string } | null}
 */
function verifiedGoogleWallet(candidate) {
  if (typeof candidate !== 'string' || !candidate) return null;
  const links = extractGoogleWalletLinks({ text: candidate });
  return links.length === 1 && links[0] === candidate ? { saveUrl: candidate } : null;
}

/** @param {string} format @returns {string} */
function walletBarcodeFormat(format) {
  const cleaned = cleanLine(format, 100);
  return APPLE_BARCODE_FORMATS.get(cleaned) || cleaned;
}
