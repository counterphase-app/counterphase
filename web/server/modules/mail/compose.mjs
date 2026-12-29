/**
 * A mail as it goes over the wire (RFC 5322): only ASCII, and no line that a person's words could break out of.
 * Everything that people typed or that came from another mail is cleaned or encoded here, and nowhere else.
 */
import crypto from 'node:crypto';
import { domainToASCII } from 'node:url';

import { CounterphaseError } from '../../errors.mjs';
import { mailBodyHtml, mailMarks, mailPlainText } from '../../../src/shared/mail-format.js';
import { cleanLine } from '../../text.mjs';
import { parseAddress } from './mime.mjs';

export const MAX_PEOPLE = 100;
const MAX_REFS = 20;
const LINE = 76;
export const MAX_TEXT = 200_000;
export const MAX_SUBJECT = 300;

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/** @typedef {import('./mime.mjs').Person} Person */

/**
 * What the person typed as addresses. Throws for the first one that cannot be used, and never leaves one out.
 * @param {string} typed @returns {Person[]}
 */
export function readPeople(typed) {
  const people = new Map();
  for (const one of splitList(typed)) {
    const { name } = parseAddress(one);
    const address = onlyAddress(one);
    const usable = usableAddress(address);
    if (!usable) throw invalid(`“${cleanLine(one, 80)}” is not a full email address.`);
    if (usable === 'letters') throw invalid(`“${cleanLine(address, 80)}” has letters before the @ that mail servers do not all accept. Ask for another address.`);
    if (!people.has(usable.toLowerCase())) people.set(usable.toLowerCase(), { name, address: usable });
  }
  if (people.size > MAX_PEOPLE) throw invalid(`A mail can go to ${MAX_PEOPLE} people at most.`);
  return [...people.values()];
}

/** The address in `Name <address>`, `address` or `address (Name)`, exactly as it is there. Anything that would go unused is an error. */
function onlyAddress(typed) {
  const bare = typed.replace(/"(?:\\.|[^"\\])*"/g, '""');
  const [, address, name = ''] = /^([^\s<>"(),;]+)(?:\s*\(([^()]*)\))?$/.exec(bare) || (([, before, inside] = []) => [null, inside, before])(/^([^<>]*)<\s*([^\s<>"]+)\s*>$/.exec(bare) || []);
  // Two addresses without a comma: one of them would get nothing.
  if (bare.split('@').length > 2 && (!address || name.includes('@')) && name.trim().toLowerCase() !== address?.toLowerCase()) throw invalid(`Put a comma between the addresses in “${cleanLine(typed, 80)}”.`);
  return address || '';
}

/** At commas, semicolons and line ends, but not inside a name in quotes or an address in brackets. */
function splitList(typed) {
  const parts = [''];
  let inside = '';
  for (const char of String(typed)) {
    if (inside ? char === inside : char === '"' || char === '<') inside = inside ? '' : char === '"' ? '"' : '>';
    if (/[\r\n]/.test(char) || (!inside && /[,;]/.test(char))) {
      inside = '';
      parts.push('');
    } else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** The address for the mail server, '' when it is none, and 'letters' when it needs a newer kind of mail server. */
export function usableAddress(address) {
  const at = address.lastIndexOf('@');
  const local = address.slice(0, at);
  const typed = address.slice(at + 1);
  // `domainToASCII` reads this as a part of a web address: it stops at / ? # and \\, and turns %2E and wide letters into others.
  if (!/^[\p{L}\p{M}\p{N}.-]+$/u.test(typed) || typed.normalize('NFKC') !== typed.normalize('NFC')) return '';
  const domain = domainToASCII(typed);
  if (at < 1 || !/^(?=.{3,253}$)(?!.*[^.]{64})([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]*[a-z][a-z0-9-]*$/.test(domain)) return '';
  if (/^[\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-]{1,64}$/u.test(local) && /[^\x21-\x7e]/.test(local)) return 'letters';
  if (!/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i.test(local) || local.length > 64) return '';
  return `${local}@${domain}`;
}

/** @param {string} address   Of the sender. Only its domain is in the id */
export const newMessageId = (address) => `<${crypto.randomBytes(16).toString('hex')}@${address.slice(address.lastIndexOf('@') + 1)}>`;

/** Keep one prefix of the requested kind, including for imported subjects. */
export function composeSubject(title, kind = 'reply') {
  const prefix = kind === 'reply' ? /^(re|aw|antw|sv|vs)(?:\[\d+\])?:\s*/i : /^(fwd?|wg):\s*/i;
  const lead = kind === 'reply' ? 'Re:' : 'Fwd:';
  let rest = cleanLine(title, MAX_SUBJECT);
  if (rest === '(no subject)') rest = '';
  while (prefix.test(rest)) rest = rest.replace(prefix, '');
  return (rest ? `${lead} ${rest}` : lead).slice(0, MAX_SUBJECT);
}

/** Ids from another mail. One that is not plain would be a way into the headers. @param {string[]} ids */
export function plainRefs(ids) {
  const plain = [...new Set(ids.filter((id) => /^<[\x21-\x3b\x3d\x3f-\x7e]{1,250}>$/.test(id)))];
  return plain.length > MAX_REFS ? [plain[0], ...plain.slice(1 - MAX_REFS)] : plain;
}

/**
 * @param {{ from: Person, to: Person[], cc: Person[], subject: string, text: string, marks?: object[], quote?: { intro: string, text: string } | null, at: number,
 *   messageId: string, answers?: string, refs?: string[], attachments?: { name: string, type: string, bytes: Buffer }[] }} mail
 */
export function composeMail({ from, to, cc, subject, text, marks, quote, at, messageId, answers, refs = [], attachments = [] }) {
  const [answered] = plainRefs(answers ? [answers] : []);
  const references = plainRefs([...refs, ...(answered ? [answered] : [])]);
  const clean = mailPlainText(text, marks, attachments);
  const plain = bodyPart('plain', quote ? `${clean.trimEnd()}\n\n${quote.intro}\n${quoted(quote.text)}` : clean);
  const formatting = mailMarks(text, marks);
  const embedded = attachments.filter(({ cid }) => cid && formatting.some(({ image }) => cid === image));
  const files = attachments.filter((file) => !embedded.includes(file)).map(({ cid, ...file }) => file);
  const html = mailBodyHtml(text, formatting, { images: embedded }) + (quote
    ? `<br><br>${mailBodyHtml(quote.intro)}<blockquote>${mailBodyHtml(quote.text.trimEnd())}</blockquote>` : '');
  const rich = bodyPart('html', html);
  const content = multipart('alternative', [plain, embedded.length ? multipart('related', [rich], embedded) : rich]);
  const headers = [
    `Date: ${new Date(at).toUTCString().replace('GMT', '+0000')}`,
    `From: ${person(from)}`,
    ...(to.length ? [`To: ${to.map(person).join(',\r\n ')}`] : []),
    ...(cc.length ? [`Cc: ${cc.map(person).join(',\r\n ')}`] : []),
    `Subject: ${headerText(cleanLine(subject, MAX_SUBJECT))}`,
    `Message-ID: ${messageId}`,
    ...(answered ? [`In-Reply-To: ${answered}`] : []),
    ...(references.length ? [`References: ${references.join('\r\n ')}`] : []),
    'MIME-Version: 1.0',
  ];
  const message = files.length ? multipart('mixed', [content], files) : content;
  return [...headers, message].join('\r\n');
}

function bodyPart(type, text) {
  const { encoding, body } = encodeBody(text);
  return [`Content-Type: text/${type}; charset=utf-8`, `Content-Transfer-Encoding: ${encoding}`, '', body].join('\r\n');
}

function multipart(type, bodies, attachments = []) {
  const boundary = `----Counterphase_${crypto.randomBytes(12).toString('hex')}`;
  return [
    `Content-Type: multipart/${type};${type === 'related' ? '\r\n type="text/html";' : ''}\r\n boundary="${boundary}"`, '',
    ...bodies.map((body) => `--${boundary}\r\n${body}`),
    ...attachments.map((file) => encodeAttachmentPart(boundary, file)),
    `--${boundary}--\r\n`,
  ].join('\r\n');
}

function encodeRfc2231(text) {
  return [...Buffer.from(text, 'utf8')].map((byte) => (
    (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a) || (byte >= 0x30 && byte <= 0x39) || [0x2d, 0x2e, 0x5f].includes(byte)
      ? String.fromCharCode(byte)
      : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  )).join('');
}

function asciiFileName(name) {
  return cleanLine(name, 140).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
}

function wrapBase64(bytes) {
  const b64 = bytes.toString('base64');
  const lines = [];
  for (let at = 0; at < b64.length; at += LINE) lines.push(b64.slice(at, at + LINE));
  return `${lines.join('\r\n')}\r\n`;
}

function encodeAttachmentPart(boundary, { name, type, bytes, cid }) {
  const safe = cleanLine(name, 140) || 'file';
  const safeType = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(type || '') ? type : 'application/octet-stream';
  const ascii = asciiFileName(safe);
  const encoded = encodeRfc2231(safe);
  const param = (key) => {
    const fallback = `${key}="${ascii}"`;
    if (isPlain(safe) && safe === ascii) return fallback;
    if (encoded.length <= 60) return `${fallback};\r\n ${key}*=UTF-8''${encoded}`;
    const pieces = [''];
    for (const token of encoded.match(/%[0-9A-F]{2}|./g) || []) {
      if (pieces.at(-1).length + token.length > 60) pieces.push(token);
      else pieces[pieces.length - 1] += token;
    }
    return [fallback, ...pieces.map((piece, index) => `${key}*${index}*=${index ? '' : "UTF-8''"}${piece}`)].join(';\r\n ');
  };
  return [
    `--${boundary}`,
    `Content-Type: ${safeType};\r\n ${param('name')}`,
    `Content-Disposition: ${cid && /^[a-f0-9]{24,64}@inline\.counterphase$/.test(cid) ? 'inline' : 'attachment'};\r\n ${param('filename')}`,
    ...(cid && /^[a-f0-9]{24,64}@inline\.counterphase$/.test(cid) ? [`Content-ID: <${cid}>`] : []),
    'Content-Transfer-Encoding: base64',
    '', wrapBase64(bytes),
  ].join('\r\n');
}

const quoted = (text) => text.trimEnd().split('\n').map((line) => (line.startsWith('>') ? `>${line}` : `> ${line}`.trimEnd())).join('\n');

function person({ name, address }) {
  const plain = cleanLine(name, 120);
  if (!plain || plain.toLowerCase() === address.toLowerCase()) return address;
  return `${isPlain(plain) ? `"${plain.replace(/["\\]/g, '\\$&')}"` : encodeWords(plain)}\r\n <${address}>`;
}

const isPlain = (text) => /^[\x20-\x7e]*$/.test(text) && !text.includes('=?');

function headerText(text) {
  const words = text.split(' ');
  if (!isPlain(text) || words.some((word) => word.length > LINE - 10)) return encodeWords(text);
  const lines = [''];
  for (const word of words) {
    if (lines.at(-1) && lines.at(-1).length + word.length > LINE - 10) lines.push(word);
    else lines[lines.length - 1] += `${lines.at(-1) ? ' ' : ''}${word}`;
  }
  return lines.join('\r\n ');
}

/** RFC 2047. No character is split over two words, and no line gets too long. */
function encodeWords(text) {
  const chunks = [''];
  for (const char of text) {
    if (Buffer.byteLength(chunks.at(-1) + char) > 39) chunks.push(char);
    else chunks[chunks.length - 1] += char;
  }
  return chunks.map((chunk) => `=?UTF-8?B?${Buffer.from(chunk, 'utf8').toString('base64')}?=`).join('\r\n ');
}

function encodeBody(typed) {
  const lines = typed.toWellFormed().replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trimEnd().split('\n');
  const isSimple = lines.every((line) => /^[\x20-\x7e\t]*$/.test(line) && line.length <= LINE && !/[ \t]$|^From /.test(line));
  return isSimple ? { encoding: '7bit', body: `${lines.join('\r\n')}\r\n` } : { encoding: 'quoted-printable', body: `${lines.map(printable).join('\r\n')}\r\n` };
}

function printable(line) {
  const pieces = [];
  const bytes = Buffer.from(line, 'utf8');
  bytes.forEach((byte, index) => {
    const isText = (byte >= 33 && byte <= 126 && byte !== 61) || ((byte === 32 || byte === 9) && index < bytes.length - 1);
    pieces.push(isText && !(index === 0 && line.startsWith('From ')) ? String.fromCharCode(byte) : `=${byte.toString(16).toUpperCase().padStart(2, '0')}`);
  });
  const out = [''];
  for (const piece of pieces) {
    if (out.at(-1).length + piece.length > LINE - 1) out.push(piece);
    else out[out.length - 1] += piece;
  }
  return out.join('=\r\n');
}
