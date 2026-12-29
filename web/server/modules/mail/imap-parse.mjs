/** Reading the answers of a mail server: fields, trees of parts, folder names and dates. */
import { strange } from './imap-wire.mjs';

const MAX_NESTING = 20;
const MAX_PARTS = 100;

/**
 * Names and values of one FETCH answer. A message or a part of one is in `body`, as bytes. A list is an array.
 * @param {(string | Buffer)[]} parts
 */
export function fetchFields(parts) {
  const tokens = parts.flatMap((part) => (typeof part === 'string' ? tokenize(part) : [{ literal: part }]));
  const [list = []] = nest(tokens.slice(Math.max(0, tokens.indexOf('('))));
  const fields = Object.create(null);
  for (let i = 0; Array.isArray(list) && i + 1 < list.length; i += 2) {
    const name = String(list[i].text ?? '').toUpperCase();
    const value = list[i + 1];
    if (/^BODY\[(?:[\d.]*|HEADER(?:\.FIELDS(?:\.NOT)?\s*\([^)]*\))?)\](<0>)?$/i.test(name)) fields.body ??= value.literal || (value.isQuoted ? Buffer.from(value.text, 'utf8') : undefined);
    else fields[name] ??= Array.isArray(value) ? value : textOf(value);
  }
  return fields;
}

const textOf = (token) => token?.text ?? token?.literal?.toString('utf8');

/** Brackets become arrays. What is after the first complete list does not count. */
function nest(tokens) {
  const all = [];
  const open = [all];
  for (const token of tokens) {
    if (token === '(') {
      if (open.length > MAX_NESTING) throw strange();
      const list = [];
      open.at(-1).push(list);
      open.push(list);
    } else if (token === ')') {
      if (open.length > 1) open.pop();
      if (open.length === 1) break;
    } else open.at(-1).push(token);
  }
  return all;
}

/**
 * The files in a message, from its BODYSTRUCTURE, so that the size of a message does not matter.
 * @typedef {{ path: string, mime: string, encoding: string, bytes: number, name: string, cid: string, isAttachment: boolean }} Part
 * @returns {Part[]}   `name` is still encoded
 */
export function listParts(structure) {
  const parts = [];
  const visit = (node, path) => {
    if (!Array.isArray(node) || parts.length >= MAX_PARTS) return;
    if (Array.isArray(node[0])) {
      const children = node.filter((child, index) => Array.isArray(child) && node.slice(0, index).every(Array.isArray));
      children.forEach((child, index) => visit(child, path ? `${path}.${index + 1}` : String(index + 1)));
      return;
    }
    const [type, subtype, params, id, , encoding, size] = node;
    const disposition = node.slice(7).find((one) => Array.isArray(one) && /^(attachment|inline)$/i.test(textOf(one[0]) || ''));
    const named = { ...pairs(params), ...pairs(disposition?.[1]) };
    parts.push({
      path: path || '1', mime: `${textOf(type)}/${textOf(subtype)}`.toLowerCase(), encoding: String(textOf(encoding) || '').toLowerCase(),
      bytes: Number(textOf(size)) || 0, name: named.filename || named.name || '', cid: isNil(id) ? '' : String(textOf(id)).replace(/^<|>$/g, ''),
      isAttachment: /^attachment$/i.test(textOf(disposition?.[0]) || ''),
    });
  };
  visit(structure, '');
  return parts;
}

const isNil = (token) => !token || (!token.isQuoted && !token.literal && /^nil$/i.test(token.text || ''));

/** `("NAME" "x" "FILENAME*0*" "utf-8''y")` with lower-case names. The pieces of a long value are together again. */
function pairs(list) {
  const all = {};
  const pieces = {};
  for (let i = 0; Array.isArray(list) && i + 1 < list.length; i += 2) {
    const name = String(textOf(list[i]) || '').toLowerCase();
    const value = String(textOf(list[i + 1]) ?? '');
    const [, base, index = '0', star] = /^([^*]+)(?:\*(\d{1,2}))?(\*)?$/.exec(name) || [];
    if (!base) continue;
    if (name === base) all[base] ??= value;
    else (pieces[base] ||= []).push({ index: Number(index), value: star ? fromPercent(value) : value });
  }
  for (const [base, list] of Object.entries(pieces)) all[base] = list.sort((a, b) => a.index - b.index).map(({ value }) => value).join('');
  return all;
}

function fromPercent(value) {
  try {
    return decodeURIComponent(value.replace(/^[^']*'[^']*'/, ''));
  } catch {
    return value;
  }
}

const ROLES = { '\\sent': 'sent', '\\drafts': 'drafts', '\\archive': 'archive', '\\all': 'archive', '\\trash': 'bin', '\\junk': 'junk' };
/** For a server that does not say what its folders are for. */
const ROLE_NAMES = {
  sent: ['sent', 'sent messages', 'sent items', 'sent mail', 'gesendet', 'verzonden items', 'verzonden'],
  drafts: ['drafts', 'entwürfe', 'concepten'],
  archive: ['archive', 'archives', 'archived', 'archiv', 'archief'],
  bin: ['trash', 'deleted messages', 'deleted items', 'bin', 'papierkorb', 'gelöscht', 'prullenbak'],
  junk: ['junk', 'spam', 'junk e-mail', 'bulk mail', 'ongewenst'],
};

/**
 * @param {(string | Buffer)[][]} answers   To LIST
 * @returns {{ path: string, name: string, role: string }[]}   `path` is as the server writes it, `name` is for a person
 */
export function readFolders(answers) {
  const folders = [];
  for (const parts of answers) {
    if (!/^\* LIST /i.test(String(parts[0]))) continue;
    const tokens = parts.flatMap((part) => (typeof part === 'string' ? tokenize(part) : [{ literal: part }]));
    const [flags = []] = nest(tokens.slice(Math.max(0, tokens.indexOf('('))));
    const [separator, path] = tokens.slice(tokens.indexOf(')') + 1);
    const raw = textOf(path);
    if (!raw || /[\u0000-\u001f\u007f]/.test(raw) || raw.length > 500 || !Array.isArray(flags)) continue;
    const marks = flags.map((flag) => String(textOf(flag)).toLowerCase());
    if (marks.includes('\\noselect') || marks.includes('\\nonexistent')) continue;
    const isInbox = raw.toUpperCase() === 'INBOX';
    const name = decodeFolder(raw).split(isNil(separator) ? '\u0000' : textOf(separator)).join(' / ').slice(0, 200);
    folders.push({ path: isInbox ? 'INBOX' : raw, name: isInbox ? 'Inbox' : name, role: isInbox ? 'inbox' : marks.map((mark) => ROLES[mark]).find(Boolean) || '', isAll: marks.includes('\\all') });
  }
  // One folder for each role. An archive of its own is better than "All mail", which also has the inbox.
  for (const role of ['archive', ...Object.keys(ROLE_NAMES)]) {
    const marked = folders.filter((folder) => folder.role === role).sort((a, b) => Number(a.isAll) - Number(b.isAll));
    const own = marked[0] || folders.find(({ name, role: other }) => !other && ROLE_NAMES[role].includes(name.replace(/^(inbox|\[[^\]]*\]) \/ /i, '').toLowerCase()));
    for (const folder of marked) folder.role = '';
    if (own) own.role = role;
  }
  return folders.slice(0, 500).map(({ isAll, ...folder }) => ({ ...folder, ...(isAll && folder.role ? { isAll } : {}) }));
}

/** IMAP has an alphabet of its own for names outside ASCII (RFC 3501, 5.1.3). */
function decodeFolder(text) {
  return text.replace(/&([A-Za-z0-9+,]*)-/g, (_, code) => {
    if (!code) return '&';
    const bytes = Buffer.from(code.replaceAll(',', '/'), 'base64');
    return bytes.subarray(0, bytes.length - (bytes.length % 2)).swap16().toString('utf16le');
  });
}

function tokenize(text) {
  const tokens = [];
  for (let i = 0; i < text.length; ) {
    const ch = text[i];
    if (ch === ' ') i += 1;
    else if (ch === '(' || ch === ')') {
      tokens.push(ch);
      i += 1;
    } else if (ch === '"') {
      let value = '';
      for (i += 1; i < text.length && text[i] !== '"'; i += 1) {
        if (text[i] === '\\') i += 1;
        value += text[i] ?? '';
      }
      i += 1;
      tokens.push({ text: value, isQuoted: true });
    } else {
      let end = i;
      let bracketDepth = 0;
      while (end < text.length) {
        const cur = text[end];
        if (cur === '[') bracketDepth += 1;
        else if (cur === ']' && bracketDepth > 0) bracketDepth -= 1;
        else if (bracketDepth === 0 && ' ()"'.includes(cur)) break;
        end += 1;
      }
      tokens.push({ text: text.slice(i, end) });
      i = end;
    }
  }
  return tokens;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function imapDate(time) {
  const date = new Date(time);
  return `${date.getUTCDate()}-${MONTHS[date.getUTCMonth()]}-${date.getUTCFullYear()}`;
}

/** `13-Dec-2026 09:15:00 +0000` */
export const imapStamp = (time) => `${imapDate(time).padStart(11)} ${new Date(time).toISOString().slice(11, 19)} +0000`;

/** `13-Dec-2026 09:15:00 +0100` */
export function imapTime(text = '') {
  const match = /^\s?(\d{1,2})-([A-Z][a-z]{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(text);
  if (!match || !MONTHS.includes(match[2])) return null;
  const [, day, month, year, hour, minute, second, sign, zoneHour, zoneMinute] = match;
  const local = Date.UTC(Number(year), MONTHS.indexOf(month), Number(day), Number(hour), Number(minute), Number(second));
  return local - (sign === '-' ? -1 : 1) * (Number(zoneHour) * 60 + Number(zoneMinute)) * 60_000;
}
