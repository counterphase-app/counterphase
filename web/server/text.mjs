/** Turn untrusted feed markup into plain text. Linear scans only, no regular expressions over whole documents. */

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«',
  raquo: '»', sbquo: '‚', bdquo: '„', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™',
  deg: '°', euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶', times: '×', divide: '÷',
  frac12: '½', frac14: '¼', frac34: '¾', agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä',
  aring: 'å', aelig: 'æ', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë', igrave: 'ì',
  iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ', ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ',
  ouml: 'ö', oslash: 'ø', ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý', szlig: 'ß',
  oelig: 'œ', Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Auml: 'Ä', Aring: 'Å', AElig: 'Æ', Ccedil: 'Ç',
  Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Iacute: 'Í', Icirc: 'Î', Ntilde: 'Ñ', Oacute: 'Ó', Ocirc: 'Ô',
  Ouml: 'Ö', Oslash: 'Ø', Uacute: 'Ú', Ucirc: 'Û', Uuml: 'Ü', OElig: 'Œ', rarr: '→', larr: '←',
  shy: '', zwnj: '', zwj: '‍', lrm: '', rlm: '',
};
const ENTITY_RE = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,11}));/g;

/** Replace each reference once. The result is never scanned again, so nothing can expand recursively. */
export function decodeEntities(text) {
  if (!text.includes('&')) return text;
  return text.replace(ENTITY_RE, (whole, dec, hex, name) => {
    if (name) return Object.hasOwn(NAMED, name) ? NAMED[name] : whole;
    const code = dec ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
    if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�';
    return String.fromCodePoint(code);
  });
}

// Control characters and bidirectional overrides can hide or reorder text.
const UNSAFE_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩﻿]/g;

export function cleanLine(value, maxLength = 300) {
  const line = String(value ?? '').replace(UNSAFE_CHARS_RE, '').replace(/\s+/g, ' ').trim();
  return clip(line, maxLength);
}

export function clip(text, maxLength) {
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > maxLength * 0.6 ? cut.slice(0, space) : cut).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`;
}

export function cleanParagraphs(text) {
  return text
    .replace(UNSAFE_CHARS_RE, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'header', 'footer', 'aside', 'blockquote', 'pre', 'ul', 'ol', 'dl',
  'table', 'figure', 'figcaption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
]);
const LINE_TAGS = new Set(['br', 'tr', 'dt', 'dd']);
const DROPPED_TAGS = new Set([
  'script', 'style', 'template', 'noscript', 'iframe', 'object', 'svg', 'math', 'head', 'title',
  'textarea', 'select', 'button', 'audio', 'video',
]);

/** @param {string} html */
export function htmlToText(html) {
  const source = String(html ?? '');
  const lower = source.toLowerCase();
  let out = '';
  let pos = 0;
  while (pos < source.length) {
    const open = source.indexOf('<', pos);
    if (open === -1) {
      out += inline(source.slice(pos));
      break;
    }
    out += inline(source.slice(pos, open));
    const next = source[open + 1];
    if (next === '!' || next === '?') {
      const isComment = source.startsWith('<!--', open);
      const end = source.indexOf(isComment ? '-->' : '>', open + 2);
      if (end === -1) break;
      pos = end + (isComment ? 3 : 1);
      continue;
    }
    const name = /^<\/?([a-z][a-z0-9]{0,15})/.exec(lower.slice(open, open + 18))?.[1];
    if (!name) {
      // A bare "<" in prose, such as "a < b".
      out += '<';
      pos = open + 1;
      continue;
    }
    const end = tagEnd(source, open + 1);
    if (end === -1) break;
    pos = end + 1;
    if (next !== '/' && DROPPED_TAGS.has(name) && source[end - 1] !== '/') {
      const close = lower.indexOf(`</${name}`, pos);
      if (close === -1) break;
      const closeEnd = source.indexOf('>', close);
      if (closeEnd === -1) break;
      pos = closeEnd + 1;
    } else if (BLOCK_TAGS.has(name)) {
      out += '\n\n';
    } else if (LINE_TAGS.has(name)) {
      out += '\n';
    } else if (name === 'li' && next !== '/') {
      out += '\n• ';
    } else if (name === 'td' || name === 'th') {
      out += ' ';
    }
  }
  return cleanParagraphs(out);
}

function inline(text) {
  return decodeEntities(text.replace(/\s+/g, ' '));
}

/** Index of the ">" that ends a tag, skipping quoted attribute values. */
export function tagEnd(source, from) {
  let quote = '';
  for (let i = from; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      // Quotes only delimit values after "=". An apostrophe elsewhere is just text in a broken tag.
      if (/=\s*$/.test(source.slice(Math.max(0, i - 20), i))) quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

/** Attributes of a raw tag body, entity-decoded, with lower-case names. */
export function parseAttributes(raw) {
  const attrs = Object.create(null);
  const re = /([^\s=/"'<>]{1,100})(?:\s{0,20}=\s{0,20}(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let count = 0;
  for (const match of raw.matchAll(re)) {
    if ((count += 1) > 100) break;
    const name = match[1].toLowerCase();
    if (!(name in attrs)) attrs[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attrs;
}

/** An http/https address without credentials, resolved against `base`, or undefined. */
export function safeHttpUrl(value, base) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > 2000) return undefined;
  try {
    const url = new URL(raw, base);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}
