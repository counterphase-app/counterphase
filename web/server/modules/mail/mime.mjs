/**
 * Read one raw email message into plain text.
 *
 * The sender controls every byte, so nothing here throws, every list has a limit and every scan is
 * linear. HTML becomes data and text (see safe-html.mjs). Links, images and scripts in it are never followed, loaded or run.
 */
import { clip, cleanLine, cleanParagraphs } from '../../text.mjs';
import { prepareMailHtml } from './html-document.mjs';
import { blocksToText, readHtml } from './safe-html.mjs';

export const MAX_BODY_CHARS = 20_000;
const MAX_HEADER_BYTES = 128 * 1024;
const MAX_HEADERS = 500;
const MAX_HEADER_CHARS = 8000;
const MAX_DEPTH = 10;
const MAX_PARTS = 100;
const MAX_ATTACHMENTS = 30;
const MAX_PEOPLE = 100;

const ENCRYPTED = 'This message is encrypted. Open it in your mail program.';
const NO_TEXT = 'This message has no text.';

/**
 * @typedef {{ name: string, bytes: number, isEstimate?: boolean }} Attachment
 * @typedef {{
 *   subject: string, from: { name: string, address: string }, date: number | null, text: string, excerpt: string,
 *   attachments: Attachment[], isCut: boolean, ids: string[], to: Person[], cc: Person[], replyTo: Person[], refs: string[], inReplyTo: string, messageId: string, rich?: object[],
 *   lists: { unsubscribe: string, post: string, isBulk: boolean, isList: boolean },
 * }} Message   `ids` are its own id and those of the messages it answers. `rich` is there for a message with HTML: what the page
 *   draws, see safe-html.mjs, where "plain" is a piece of plain text
 * @typedef {{ name: string, address: string }} Person
 */

/**
 * @param {Buffer} raw            The message, or its first part
 * @param {{ totalBytes?: number, maxChars?: number }} [options]   Size of the whole message on the server, and how much text to give
 * @returns {Message}
 */
export function parseMessage(raw, { totalBytes = raw.length, maxChars = MAX_BODY_CHARS } = {}) {
  const missingBytes = Math.max(0, totalBytes - raw.length);
  const found = { texts: [], rich: [], htmlParts: [], attachments: [], parts: 0, encrypted: false, last: null };
  const { headers, body } = splitHeaders(raw);
  readPart(headers, body, found, 0);
  if (missingBytes && found.last?.name) {
    // Only the part that was cut off can be larger than what was read.
    found.last.bytes += found.last.isBase64 ? Math.round(missingBytes * 0.73) : missingBytes;
    found.last.isEstimate = true;
  }
  const full = cleanParagraphs(found.texts.map(withoutPadding).filter(Boolean).join('\n\n'));
  const isLong = full.length > maxChars;
  const isTextCut = isLong || (missingBytes > 0 && Boolean(found.last?.isText));
  const date = Date.parse(withoutComments(headers.get('date') || ''));
  return {
    subject: cleanLine(decodeHeader(headers.get('subject')), 300) || '(no subject)',
    from: parseAddress(headers.get('from') || headers.get('sender') || ''),
    date: Number.isFinite(date) ? date : null,
    text: full
      ? `${clip(full, maxChars)}${isTextCut ? '\n\nThe rest of this message is in your mail program.' : ''}`
      : found.encrypted ? ENCRYPTED : NO_TEXT,
    excerpt: cleanLine(full.slice(0, 1000), 220) || (found.encrypted ? ENCRYPTED : NO_TEXT),
    attachments: found.attachments.map(({ name, bytes, isEstimate }) => ({ name, bytes, ...(isEstimate ? { isEstimate } : {}) })),
    isCut: missingBytes > 0,
    isTextCut,
    ids: messageIds(headers),
    to: parsePeople(headers.get('to')),
    cc: parsePeople(headers.get('cc')),
    ...answerHeaders(headers),
    inReplyTo: /^\s*(<[^<>\s]{1,250}>)\s*$/.exec(headers.get('in-reply-to') || '')?.[1] || '',
    messageId: /<[^<>\s]{1,500}>/.exec(headers.get('message-id') || '')?.[0] || '',
    ...(found.rich.some(({ t }) => t !== 'plain') ? { rich: found.rich } : {}),
    ...(found.htmlParts.length ? { html: mergePreparedHtml(found.htmlParts) } : {}),
    lists: { unsubscribe: headers.get('list-unsubscribe') || '', post: headers.get('list-unsubscribe-post') || '', isList: headers.has('list-unsubscribe') || headers.has('list-id'), isBulk: ['list-unsubscribe', 'list-id', 'feedback-id'].some((name) => headers.has(name)) || /^\s*(bulk|list|junk)\b/i.test(headers.get('precedence') || '') },
    ...(found.calendar ? { calendar: found.calendar } : {}),
    isAutomated: Boolean(((headers.get('auto-submitted') || '').trim() && (headers.get('auto-submitted') || '').trim().toLowerCase() !== 'no') || headers.has('x-autoreply') || headers.has('x-autorespond')),
  };
}

/** Where an answer goes and what it names, so that it lands in the same conversation everywhere. @param {Map<string, string>} headers @returns {{ replyTo: Person[], refs: string[] }} */
export function answerHeaders(headers) {
  const ids = (name) => (headers.get(name) || '').match(/<[^<>\s]{1,250}>/g) || [];
  const references = ids('references');
  const all = references.length ? references : ids('in-reply-to').slice(0, 1);
  return { replyTo: parsePeople(headers.get('reply-to')).slice(0, 20), refs: all.length > 20 ? [all[0], ...all.slice(-19)] : all };
}

/** The first and the last references are enough to find a long conversation. */
function messageIds(headers) {
  const read = (name) => (headers.get(name) || '').match(/<[^<>\s]{1,500}>/g) || [];
  const [own, answered, references] = ['message-id', 'in-reply-to', 'references'].map(read);
  return [...new Set([...own.slice(0, 1), ...answered.slice(0, 3), ...references.slice(0, 5), ...references.slice(-15)])];
}

/** Headers with lower-case names. The first of a repeated header counts. */
export function splitHeaders(raw) {
  const head = raw.subarray(0, MAX_HEADER_BYTES);
  let end = -1;
  let bodyStart = raw.length;
  if (head[0] === 10 || (head[0] === 13 && head[1] === 10)) {
    end = 0;
    bodyStart = head[0] === 10 ? 1 : 2;
  } else {
    for (let at = head.indexOf(10); at !== -1; at = head.indexOf(10, at + 1)) {
      if (head[at + 1] === 10 || (head[at + 1] === 13 && head[at + 2] === 10)) {
        end = at;
        bodyStart = at + (head[at + 1] === 10 ? 2 : 3);
        break;
      }
    }
    if (end === -1) end = head.length;
  }
  const headers = new Map();
  const lines = decodeUnlabelled(head.subarray(0, end)).replace(/\r?\n[ \t]/g, ' ').split(/\r?\n/, MAX_HEADERS);
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 1 || colon > 100) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!headers.has(name)) headers.set(name, line.slice(colon + 1, colon + 1 + MAX_HEADER_CHARS).trim());
  }
  return { headers, body: raw.subarray(Math.min(bodyStart, raw.length)) };
}

function readPart(headers, body, found, depth) {
  found.parts += 1;
  const type = parseParameters(headers.get('content-type') || 'text/plain');
  const disposition = parseParameters(headers.get('content-disposition') || '');
  const mime = /^[\w.+-]+\/[\w.+-]+$/.test(type.value) ? type.value : 'text/plain';
  const encoding = withoutComments(headers.get('content-transfer-encoding') || '').trim().toLowerCase();
  found.last = null;

  if (mime.startsWith('multipart/')) {
    if (mime === 'multipart/encrypted') found.encrypted = true;
    const parts = type.params.boundary && depth < MAX_DEPTH ? splitParts(body, type.params.boundary, MAX_PARTS - found.parts) : [];
    if (mime === 'multipart/alternative') return readAlternative(parts, found, depth);
    for (const part of parts) {
      if (found.parts >= MAX_PARTS) break;
      const inner = splitHeaders(part);
      readPart(inner.headers, inner.body, found, depth + 1);
    }
    return;
  }

  const rawName = disposition.params.filename || type.params.name || '';
  const isAttachment = disposition.value === 'attachment' || rawName !== '' || !mime.startsWith('text/') || mime === 'text/calendar';
  if (!isAttachment) {
    found.last = { isText: true };
    const bytes = decodeTransfer(body, encoding);
    const text = decodeCharset(bytes, type.params.charset);
    if (mime === 'text/html') {
      const blocks = readHtml(text);
      found.texts.push(blocksToText(blocks));
      found.rich.push(...blocks);
      const prepared = prepareMailHtml(text);
      if (prepared) found.htmlParts.push(prepared);
    } else {
      const plain = withoutPadding(type.params.format?.toLowerCase() === 'flowed' ? unflow(text, type.params.delsp?.toLowerCase() === 'yes') : text);
      found.texts.push(plain);
      if (plain) found.rich.push({ t: 'plain', c: clip(plain, MAX_BODY_CHARS) });
    }
    return;
  }
  if (/^application\/(x-)?pkcs7-mime$/.test(mime) && type.params['smime-type'] !== 'signed-data') found.encrypted = true;
  if (found.encrypted || mime === 'application/pgp-signature' || mime === 'application/pkcs7-signature') return;
  // Pictures inside the text are part of its design, not files that someone attached.
  if (mime.startsWith('image/') && headers.has('content-id') && disposition.value !== 'attachment') return;
  if (found.attachments.length >= MAX_ATTACHMENTS) return;
  const isBase64 = encoding === 'base64';
  // The first invitation, to be read as an event (invitation.mjs).
  if (mime === 'text/calendar' && found.calendar === undefined && body.length <= 512 * 1024) {
    found.calendar = decodeCharset(decodeTransfer(body, encoding), type.params.charset);
  }
  const attachment = {
    name: fileName(rawName) || { 'message/rfc822': 'Forwarded message', 'text/calendar': 'Invitation' }[mime] || 'Unnamed file',
    bytes: isBase64 ? base64Bytes(body) : body.length,
    isBase64,
  };
  found.attachments.push(attachment);
  found.last = attachment;
}

/**
 * Several versions of the same text. The one with HTML is what the person reads, so it is also the one for the list, for
 * search and for their AI: a sender could write something else in the other.
 */
function readAlternative(parts, found, depth) {
  let chosen = { texts: [], rich: [], htmlParts: [] };
  for (const part of parts) {
    if (found.parts >= MAX_PARTS) break;
    const { headers, body } = splitHeaders(part);
    const inner = { ...found, texts: [], rich: [], htmlParts: [] };
    readPart(headers, body, inner, depth + 1);
    Object.assign(found, inner, { texts: found.texts, rich: found.rich, htmlParts: found.htmlParts });
    const isHtml = inner.rich.some(({ t }) => t !== 'plain');
    if (inner.texts.some((text) => text.trim()) && (isHtml || !chosen.texts.length)) chosen = inner;
  }
  found.texts.push(...chosen.texts);
  found.rich.push(...chosen.rich);
  found.htmlParts.push(...chosen.htmlParts);
}

/** Combine multiple prepared HTML parts (rare, e.g. multipart/mixed with two HTML parts) while re-indexing image slots. */
function mergePreparedHtml(parts) {
  if (parts.length === 1) return parts[0];
  const slots = [];
  const seen = new Set();
  const images = [];
  const bodies = [];
  for (const part of parts) {
    const offset = slots.length;
    slots.push(...part.slots);
    for (const img of part.images) {
      if (!seen.has(img)) { seen.add(img); images.push(img); }
    }
    bodies.push(offset === 0 ? part.body : part.body.replace(/<!--cp-img-slot:(\d+)-->/g, (_, n) => `<!--cp-img-slot:${offset + Number(n)}-->`));
  }
  return { body: bodies.join('<hr>'), slots, images };
}

/** @returns {Buffer[]} */
function splitParts(body, boundary, limit) {
  if (boundary.length > 200) return [];
  const marker = Buffer.from(`--${boundary}`, 'utf8');
  const parts = [];
  let start = -1;
  for (let at = body.indexOf(marker); at !== -1; at = body.indexOf(marker, at + marker.length)) {
    if (at > 0 && body[at - 1] !== 10) continue;
    let next = at + marker.length;
    const isEnd = body[next] === 45 && body[next + 1] === 45;
    if (!isEnd) {
      while (body[next] === 32 || body[next] === 9 || body[next] === 13) next += 1;
      // A longer boundary that starts with this one belongs to another part.
      if (next < body.length && body[next] !== 10) continue;
    }
    if (start !== -1) parts.push(body.subarray(start, Math.max(start, at - (body[at - 2] === 13 ? 2 : 1))));
    if (isEnd || parts.length >= limit) return parts;
    start = next + 1;
  }
  if (start !== -1 && start < body.length) parts.push(body.subarray(start));
  return parts;
}

/** `value; name=x; name*=utf-8''x; name*0="x"`, with lower-case names. */
export function parseParameters(header) {
  const pieces = [];
  let piece = '';
  let isQuoted = false;
  for (let i = 0; i < header.length; i += 1) {
    const ch = header[i];
    if (isQuoted && ch === '\\' && i + 1 < header.length) piece += header[(i += 1)];
    else if (ch === '"') isQuoted = !isQuoted;
    else if (ch === ';' && !isQuoted) {
      pieces.push(piece);
      piece = '';
    } else piece += ch;
  }
  pieces.push(piece);
  const params = Object.create(null);
  const continued = Object.create(null);
  for (const entry of pieces.slice(1, 60)) {
    const equals = entry.indexOf('=');
    if (equals < 1) continue;
    const name = entry.slice(0, equals).trim().toLowerCase();
    const value = entry.slice(equals + 1).trim();
    const [, base, index, star] = /^([^*]+)(?:\*(\d{1,2}))?(\*)?$/.exec(name) || [];
    if (!base) continue;
    if (index === undefined && !star) params[base] ??= value;
    else (continued[base] ||= []).push({ index: Number(index || 0), isEncoded: Boolean(star), value });
  }
  for (const [name, list] of Object.entries(continued)) {
    list.sort((a, b) => a.index - b.index);
    const charset = list[0].isEncoded ? /^([^']*)'[^']*'/.exec(list[0].value) : null;
    if (charset) list[0].value = list[0].value.slice(charset[0].length);
    const bytes = Buffer.concat(list.map(({ isEncoded, value }) => (isEncoded ? percentBytes(value) : Buffer.from(value, 'utf8'))));
    params[name] = decodeCharset(bytes, charset?.[1]);
  }
  return { value: withoutComments(pieces[0]).trim().toLowerCase(), params };
}

function percentBytes(value) {
  return Buffer.from(value.replace(/[^\x00-\xff]/g, '?').replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))), 'latin1');
}

/**
 * The real address is found before the name is decoded, and a name cannot contain brackets, so a name
 * cannot pass itself off as an address.
 */
export function parseAddress(header) {
  let outside = '';
  let quoted = '';
  let comment = '';
  let address = '';
  let state = '';
  for (let i = 0; i < header.length; i += 1) {
    const ch = header[i];
    if (state === '"') {
      if (ch === '\\' && i + 1 < header.length) quoted += header[(i += 1)];
      else if (ch === '"') state = '';
      else quoted += ch;
    } else if (state === '(') {
      if (ch === ')') state = '';
      else comment += ch;
    } else if (state === '<') {
      if (ch === '>') break;
      address += ch;
    } else if (ch === '"' || ch === '(' || ch === '<') state = ch;
    else if (ch === ',' || ch === ';') break;
    else outside += ch;
  }
  if (!address && /^\s*\S+@\S+\s*$/.test(outside)) [address, outside] = [outside, ''];
  const name = cleanLine(decodeHeader(quoted.trim() || outside.trim() || comment), 120).replace(/[<>]/g, '').trim();
  return { name, address: cleanLine(address, 200).replace(/[<>\s]/g, '') };
}

/** A list of addresses. A comma in a name is not the end of one. @returns {Person[]} */
export function parsePeople(header = '') {
  const people = [];
  let from = 0;
  let inside = '';
  for (let i = 0; i <= header.length && people.length < MAX_PEOPLE; i += 1) {
    const ch = header[i];
    if (inside) {
      if (ch === '\\') i += 1;
      else if (ch === inside) inside = '';
      if (i < header.length) continue;
    }
    if (ch === '"') inside = '"';
    else if (ch === '<') inside = '>';
    else if (ch === ',' || ch === ';' || i >= header.length) {
      const person = parseAddress(header.slice(from, i).replace(/^[^"<:@]*:/, ''));
      if (person.address) people.push(person);
      from = i + 1;
    }
  }
  return people;
}

/** RFC 2047 words such as `=?utf-8?Q?Caf=C3=A9?=`. */
export function decodeHeader(value = '') {
  const text = String(value);
  if (!text.includes('=?')) return text;
  const re = /=\?([^?\s]{1,60})\?([bq])\?([^?]{0,4000})\?=/gi;
  let out = '';
  let end = 0;
  let open = null;
  const close = () => {
    if (open) out += decodeCharset(Buffer.concat(open.chunks), open.charset);
    open = null;
  };
  for (const match of text.matchAll(re)) {
    const between = text.slice(end, match.index);
    const charset = match[1].split('*')[0].toLowerCase();
    // Space between two encoded words is not part of the text. A character may be split over both.
    if (between.trim() || !open || open.charset !== charset) {
      const isAdjacent = open && !between.trim();
      close();
      if (!isAdjacent) out += between;
      open = { charset, chunks: [] };
    }
    open.chunks.push(match[2].toLowerCase() === 'b' ? Buffer.from(match[3], 'base64') : quotedPrintable(Buffer.from(match[3].replaceAll('_', ' '), 'latin1')));
    end = match.index + match[0].length;
  }
  close();
  return out + text.slice(end);
}

export function decodeTransfer(body, encoding) {
  if (encoding === 'base64') return Buffer.from(body.toString('latin1'), 'base64');
  if (encoding === 'quoted-printable') return quotedPrintable(body);
  return body;
}

function quotedPrintable(input) {
  const out = Buffer.allocUnsafe(input.length);
  let length = 0;
  for (let i = 0; i < input.length; i += 1) {
    if (input[i] !== 61) {
      out[length++] = input[i];
      continue;
    }
    const hex = input.toString('latin1', i + 1, i + 3);
    if (/^[0-9a-f]{2}$/i.test(hex)) {
      out[length++] = Number.parseInt(hex, 16);
      i += 2;
      continue;
    }
    // A soft line break, with or without stray spaces. Anything else is kept as it is.
    let end = i + 1;
    while (input[end] === 32 || input[end] === 9) end += 1;
    if (input[end] === 13 && input[end + 1] === 10) i = end + 1;
    else if (input[end] === 10) i = end;
    else if (end < input.length) out[length++] = 61;
  }
  return out.subarray(0, length);
}

function decodeCharset(bytes, charset) {
  const label = String(charset || '').trim().toLowerCase();
  if (label && !['us-ascii', 'ascii', 'unknown-8bit', '8bit', 'x-unknown'].includes(label)) {
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      // An unknown name. Guess below.
    }
  }
  return decodeUnlabelled(bytes);
}

function decodeUnlabelled(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Text whose lines end in a space continue on the next line (RFC 3676). */
function unflow(text, deleteSpace) {
  const lines = text.split(/\r?\n/);
  let out = '';
  for (const line of lines) {
    const content = line.startsWith(' ') ? line.slice(1) : line;
    if (content.endsWith(' ') && content !== '-- ') out += deleteSpace ? content.slice(0, -1) : content;
    else out += `${content}\n`;
  }
  return out;
}

/** Newsletters fill their preview text with invisible characters. */
const withoutPadding = (text) => cleanParagraphs(text.replace(/[\u00ad\u034f\u200b\u2060]/g, '').replace(/(?:[^\S\n]?[\u200c\u200d][^\S\n]?){2,}/g, ' '));

function withoutComments(text) {
  let out = '';
  let depth = 0;
  for (const ch of text) {
    if (ch === '(') depth += 1;
    else if (ch === ')' && depth) depth -= 1;
    else if (!depth) out += ch;
  }
  return out;
}

export function fileName(value) {
  const decoded = cleanLine(decodeHeader(value), 500);
  return clip(decoded.split(/[\\/]/).pop().trim(), 120);
}

function base64Bytes(body) {
  let count = 0;
  for (const byte of body) if (byte > 32 && byte !== 61) count += 1;
  return Math.floor((count * 3) / 4);
}
