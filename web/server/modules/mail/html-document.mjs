/**
 * Layer 1 of HTML mail safety (ported from Mac CounterphaseMail MessageRender + HTMLSanitiser + RemoteImages).
 *
 * Rebuilds an email's HTML part from a strict whitelist of layout and typography tags and attributes. Never passes raw
 * markup through:
 * - Drops scripts, forms, iframes, objects, SVGs, event handlers, external stylesheets, base, meta refresh, and
 *   non-http(s) links (`javascript:`, `data:`, `vbscript:`, etc.).
 * - Scrubs all CSS (`<style>` and `style="..."`) against `url()`, `@import`, `image-set()`, CSS escapes, comments,
 *   legacy script hooks, and embedded schemes.
 * - Drops tracking pixels (<= 2px, hidden, known tracker hosts/beacons) and never leaves a remote network URL in
 *   `<img src>`: every loadable picture becomes a server-provided `data:` raster URI when Remote images are allowed,
 *   or a layout-preserving placeholder when Remote images are off.
 * - Wraps the output in a document with a strict Content-Security-Policy meta tag (`default-src 'none'; img-src data:;
 *   style-src 'unsafe-inline'; ...`).
 * - Fails closed: any sanitisation error returns an escaped plain-text document under an even stricter CSP.
 */
import { meaningfulAlt } from '../../../src/shared/pictureAlt.js';
import { repeatsTitle } from '../../../src/shared/sameTitle.js';
import { decodeEntities } from '../../text.mjs';
import { pictureKind } from './pictures.mjs';

const MAX_INPUT_CHARS = 512_000;
const MAX_OUTPUT_CHARS = 512_000;
const MAX_TOKENS = 40_000;
const MAX_REMOTE_IMAGES = 150;
const MAX_INLINE_IMAGE_CHARS = 4 * 1024 * 1024;
const MAX_IMAGE_WIDTH = 1400;

export const MAIL_HTML_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'; media-src 'none'; script-src 'none'; frame-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'";

export const MAIL_FALLBACK_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; font-src 'none'; media-src 'none'; script-src 'none'; frame-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'";

const ALLOWED_TAGS = new Set([
  'a', 'abbr', 'address', 'article', 'b', 'big', 'blockquote', 'br', 'caption', 'center', 'cite', 'code', 'col',
  'colgroup', 'dd', 'del', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'font', 'footer', 'h1', 'h2', 'h3',
  'h4', 'h5', 'h6', 'header', 'hr', 'i', 'img', 'ins', 'label', 'li', 'main', 'mark', 'nav', 'ol', 'p', 'pre',
  'q', 's', 'section', 'small', 'span', 'strike', 'strong', 'style', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot',
  'th', 'thead', 'tr', 'tt', 'u', 'ul',
]);

const VOID_TAGS = new Set([
  'br', 'hr', 'img', 'col', 'input', 'meta', 'link', 'area', 'base', 'embed', 'source', 'track', 'wbr', 'param',
]);

/** Elements dropped with everything inside them (nested depth tracked). */
const SKIP_TAGS = new Set([
  'script', 'title', 'svg', 'math', 'template', 'object', 'iframe', 'noscript', 'select', 'textarea', 'audio',
  'video', 'canvas', 'applet', 'frameset', 'frame', 'noembed', 'noframes', 'form', 'button', 'input', 'fieldset',
  'optgroup', 'option',
]);

/** Elements whose content is raw text (not parsed as nested tags) up to their matching close tag. */
const RAW_TEXT_TAGS = new Set([
  'script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'textarea', 'title', 'plaintext',
]);

const ALLOWED_ATTRS = new Set([
  'style', 'class', 'id', 'dir', 'lang', 'title', 'align', 'valign', 'width', 'height', 'bgcolor', 'color',
  'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan', 'face', 'size', 'nowrap', 'alt', 'role',
]);

const HIDDEN_STYLE_RE =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all|opacity\s*:\s*0(?:\.0+)?\s*(?:;|!|$)|max-height\s*:\s*0(?:px|pt|em|%)?\s*(?:;|!|$))/i;

const TRACKER_HOSTS = [
  'list-manage.com', 'sendgrid.net', 'mandrillapp.com', 'mailgun.org', 'sparkpostmail.com',
  'doubleclick.net', 'google-analytics.com', 'pixel.', 'beacon.', 'tracking.', 'email-open',
  'mailtrack', 'emltrk',
];
const SPACER_NAMES = new Set([
  'blank.gif', 'transparent.gif', 'transparent.png', 'clear.gif', 'pixel.gif', 'pixel.png',
  'shim.gif', 'dot.gif', 'open.gif', 'o.gif', 't.gif', 'p.gif',
]);
const SPACER_PARTS = ['spacer', '1x1', 'beacon'];
const BEACON_PATHS = ['/open', '/track', '/pixel', '/beacon', '/wf/open', '/e/o/'];

const NAMED_ENTITIES = Object.freeze({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  colon: ':', sol: '/', bsol: '\\', lpar: '(', rpar: ')', semi: ';',
  period: '.', comma: ',', tab: '\t', newline: '\n', num: '#',
  commat: '@', equals: '=',
});

const INLINE_IMAGE_PREFIXES = [
  'data:image/png;base64,',
  'data:image/jpeg;base64,',
  'data:image/gif;base64,',
  'data:image/webp;base64,',
  'data:image/avif;base64,',
];

const BASE_CSS = [
  '*,*::before,*::after{box-sizing:border-box}',
  'html{background:#fff;color:#16181c;font:15px/1.55 -apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",Arial,sans-serif;-webkit-text-size-adjust:100%;overflow-x:hidden}',
  'body{margin:0;padding:4px 0 16px;overflow-wrap:anywhere;overflow-x:hidden}',
  '.cp-mail-wrap{max-width:680px;margin:0 auto}',
  'img{max-width:100% !important;height:auto !important}',
  'table{max-width:100% !important}',
  'pre{white-space:pre-wrap;overflow-wrap:anywhere}',
  'a{color:#2a5db0;text-decoration:underline;cursor:default}',
  'a[href]{cursor:pointer}',
  '.ap-blocked{display:inline-block;max-width:100%;background:#eceef1;border-radius:6px;vertical-align:middle}',
  '.ap-alt{color:#6b7078;font-size:12px}',
  '.cp-same-title{display:none !important}',
  '@media (max-width:660px){table[width]:not([width*="%"]),td[width]:not([width*="%"]){width:auto !important;max-width:100% !important}}',
].join('');

const SLOT_PREFIX = '<!--cp-img-slot:';
const SLOT_RE = /<!--cp-img-slot:(\d+)-->/g;

// ---- HTML escaping & entity decoding --------------------------------------------------------------

const isAsciiAlpha = (c) => {
  const lc = c | 0x20;
  return lc >= 97 && lc <= 122;
};
const isAsciiDigit = (c) => c >= 48 && c <= 57;
const isAsciiHex = (c) => isAsciiDigit(c) || ((c | 0x20) >= 97 && (c | 0x20) <= 102);
const isSpaceCode = (c) => c === 32 || c === 9 || c === 10 || c === 12 || c === 13;

function startsReference(s, i) {
  let j = i + 1;
  if (j >= s.length) return false;
  const c = s.charCodeAt(j);
  if (c === 35 /* # */) {
    j += 1;
    if (j < s.length && (s.charCodeAt(j) | 0x20) === 120 /* x */) {
      j += 1;
      return j < s.length && isAsciiHex(s.charCodeAt(j));
    }
    return j < s.length && isAsciiDigit(s.charCodeAt(j));
  }
  return isAsciiAlpha(c);
}

function escapeWith(s, quotes, keepReferences) {
  let out = '';
  let last = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    let rep = null;
    if (c === 60) rep = '&lt;';
    else if (c === 62) rep = '&gt;';
    else if (c === 34 && quotes) rep = '&quot;';
    else if (c === 39 && quotes) rep = '&#39;';
    else if (c === 38) rep = keepReferences && startsReference(s, i) ? null : '&amp;';
    else if (c === 0) rep = '\uFFFD';
    if (rep !== null) {
      if (i > last) out += s.slice(last, i);
      out += rep;
      last = i + 1;
    }
  }
  return last === 0 ? s : out + s.slice(last);
}

const escapeText = (s) => escapeWith(s, false, true);
const escapeAttr = (s) => escapeWith(s, true, true);
export const escapeAll = (s) => escapeWith(String(s ?? ''), true, false);

function decodeEntitiesWith(s, dropUnknown) {
  if (!s || !s.includes('&')) return s || '';
  let out = '';
  let i = 0;
  while (i < s.length) {
    const amp = s.indexOf('&', i);
    if (amp === -1) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, amp);
    let j = amp + 1;
    let rep = null;
    if (j < s.length && s.charCodeAt(j) === 35 /* # */) {
      j += 1;
      const hex = j < s.length && (s.charCodeAt(j) | 0x20) === 120;
      if (hex) j += 1;
      const start = j;
      while (j < s.length && (hex ? isAsciiHex(s.charCodeAt(j)) : isAsciiDigit(s.charCodeAt(j)))) j += 1;
      if (j > start) {
        const n = Number.parseInt(s.slice(start, Math.min(j, start + 8)), hex ? 16 : 10);
        if (!Number.isFinite(n) || n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) rep = '\uFFFD';
        else rep = String.fromCodePoint(n);
      }
    } else {
      while (j < s.length && (isAsciiAlpha(s.charCodeAt(j)) || isAsciiDigit(s.charCodeAt(j)))) j += 1;
      const name = s.slice(amp + 1, j);
      if (name) {
        if (Object.hasOwn(NAMED_ENTITIES, name)) rep = NAMED_ENTITIES[name];
        else if (Object.hasOwn(NAMED_ENTITIES, name.toLowerCase())) rep = NAMED_ENTITIES[name.toLowerCase()];
        else if (dropUnknown) rep = '';
      }
    }
    if (rep !== null) {
      out += rep;
      if (j < s.length && s.charCodeAt(j) === 59 /* ; */) j += 1;
      i = j;
    } else {
      out += '&';
      i = amp + 1;
    }
  }
  return out;
}

const decodeAttr = (s) => decodeEntitiesWith(s, false);
const decodeForCss = (s) => decodeEntitiesWith(s, true);

// ---- CSS Scrubber (ported from HTMLSanitiser.swift CSSScrubber) -----------------------------------

const CSS_HEX_ESCAPE_RE = /\\([0-9a-f]{1,6})[ \t\r\n\f]?/gi;
const CSS_COMMENTS_RE = /\/\*[\s\S]*?(?:\*\/|$)/g;
const CSS_IMPORTS_RE = /@(?:import|charset|namespace)\b[^;]*(?:;|$)/gi;
const CSS_URLS_RE = /url\s*\([^)]*\)?/gi;
const CSS_FETCHERS_RE = /(?:-webkit-)?image-set\s*\(|(?<![\w-])src\s*\(|(?<![\w-])image\s*\(/gi;
const CSS_HOOKS_RE = /expression\s*\(|behavior\s*:|-moz-binding/gi;
const CSS_SCHEMES_RE = /(?<![\w.#-])(?:https?|ftp|wss?|file|javascript|vbscript|data|blob|cid)\s*:(?=\s*['"]?\s*[\w/])/gi;

/** Scrub untrusted CSS so it cannot fetch remote resources, escape out of `<style>`, or run script hooks. */
export function scrubCss(css) {
  // Decode CSS hex escapes first so obfuscated `url(...)` / `@import` are caught and removed whole, then strip any remaining `\`.
  let s = String(css ?? '')
    .replaceAll('\0', '')
    .replace(CSS_HEX_ESCAPE_RE, (_, hex) => {
      const n = Number.parseInt(hex, 16);
      return n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : '';
    })
    .replaceAll('\\', '');
  s = s.replace(CSS_COMMENTS_RE, ' ');
  s = s.replace(CSS_IMPORTS_RE, '');
  s = s.replace(CSS_URLS_RE, 'none');
  s = s.replace(CSS_FETCHERS_RE, 'none(');
  s = s.replace(CSS_HOOKS_RE, '');
  s = s.replace(CSS_SCHEMES_RE, '').replaceAll('//', ' ');
  return s.replaceAll('<', '');
}

// ---- Forgiving, linear HTML Tokenizer (ported from HTMLTokenizer.swift) ---------------------------

function tokenizeHtml(source, emit) {
  let i = 0;
  let textStart = 0;
  let tokens = 0;
  const len = source.length;
  const flushText = (end) => {
    if (end > textStart) {
      tokens += 1;
      emit({ type: 'text', value: source.slice(textStart, end) });
    }
  };
  while (i < len && tokens < MAX_TOKENS) {
    const open = source.indexOf('<', i);
    if (open === -1) break;
    i = open;
    if (i + 1 >= len) break;
    const next = source.charCodeAt(i + 1);
    if (isAsciiAlpha(next)) {
      const parsed = readStartTag(source, i + 1);
      if (!parsed) break;
      flushText(i);
      tokens += 1;
      emit(parsed.token);
      i = parsed.end;
      if (RAW_TEXT_TAGS.has(parsed.token.name) && !parsed.token.selfClosing) {
        const close = parsed.token.name === 'plaintext' ? len : findRawClose(source, i, parsed.token.name);
        if (close > i) {
          tokens += 1;
          emit({ type: 'raw', value: source.slice(i, close) });
        }
        i = close;
      }
      textStart = i;
    } else if (next === 47 /* / */) {
      flushText(i);
      if (i + 2 < len && isAsciiAlpha(source.charCodeAt(i + 2))) {
        let j = i + 2;
        while (j < len && !isSpaceCode(source.charCodeAt(j)) && source.charCodeAt(j) !== 47 && source.charCodeAt(j) !== 62) j += 1;
        const name = source.slice(i + 2, j).toLowerCase();
        const close = skipToChar(source, j, 62);
        tokens += 1;
        emit({ type: 'end', name });
        i = close;
      } else {
        i = skipToChar(source, i + 2, 62);
      }
      textStart = i;
    } else if (next === 33 /* ! */) {
      flushText(i);
      i = source.startsWith('<!--', i) ? skipComment(source, i + 4) : skipToChar(source, i + 2, 62);
      textStart = i;
    } else if (next === 63 /* ? */) {
      flushText(i);
      i = skipToChar(source, i + 2, 62);
      textStart = i;
    } else {
      i += 1;
    }
  }
  flushText(len);
}

function readStartTag(s, start) {
  const len = s.length;
  let j = start;
  while (j < len && !isSpaceCode(s.charCodeAt(j)) && s.charCodeAt(j) !== 47 && s.charCodeAt(j) !== 62) j += 1;
  const name = s.slice(start, j).toLowerCase();
  const attrs = [];
  let slash = false;
  while (j < len) {
    const c = s.charCodeAt(j);
    if (c === 62 /* > */) return { token: { type: 'start', name, attrs, selfClosing: slash }, end: j + 1 };
    if (isSpaceCode(c)) { j += 1; continue; }
    if (c === 47 /* / */) { slash = true; j += 1; continue; }
    slash = false;
    const nameStart = j;
    j += 1;
    while (j < len && !isSpaceCode(s.charCodeAt(j)) && s.charCodeAt(j) !== 47 && s.charCodeAt(j) !== 62 && s.charCodeAt(j) !== 61) j += 1;
    const key = s.slice(nameStart, j).toLowerCase();
    let k = j;
    while (k < len && isSpaceCode(s.charCodeAt(k))) k += 1;
    let value = '';
    if (k < len && s.charCodeAt(k) === 61 /* = */) {
      k += 1;
      while (k < len && isSpaceCode(s.charCodeAt(k))) k += 1;
      if (k < len && (s.charCodeAt(k) === 34 || s.charCodeAt(k) === 39)) {
        const quote = s[k];
        const close = s.indexOf(quote, k + 1);
        if (close === -1) return null;
        value = s.slice(k + 1, close);
        j = close + 1;
      } else {
        let e = k;
        while (e < len && !isSpaceCode(s.charCodeAt(e)) && s.charCodeAt(e) !== 62) e += 1;
        value = s.slice(k, e);
        j = e;
      }
    }
    if (attrs.length < 100) attrs.push([key, value]);
  }
  return null;
}

function findRawClose(s, from, name) {
  const len = s.length;
  const nLen = name.length;
  let i = from;
  while (i + 2 + nLen <= len) {
    const at = s.indexOf('</', i);
    if (at === -1 || at + 2 + nLen > len) return len;
    if (s.slice(at + 2, at + 2 + nLen).toLowerCase() === name) {
      const after = at + 2 + nLen;
      if (after === len || isSpaceCode(s.charCodeAt(after)) || s.charCodeAt(after) === 47 || s.charCodeAt(after) === 62) return at;
    }
    i = at + 2;
  }
  return len;
}

function skipComment(s, start) {
  if (s.startsWith('>', start)) return start + 1;
  if (s.startsWith('->', start)) return start + 2;
  const a = s.indexOf('-->', start);
  const b = s.indexOf('--!>', start);
  if (a !== -1 && (b === -1 || a < b)) return a + 3;
  if (b !== -1) return b + 4;
  return s.length;
}

function skipToChar(s, from, code) {
  const idx = s.indexOf(String.fromCharCode(code), from);
  return idx === -1 ? s.length : idx + 1;
}

// ---- URL, dimension, inline-image, srcset and tracker helpers -------------------------------------

/** Strictly http(s) without credentials and with a valid host. */
function clickableUrl(raw) {
  const cleaned = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!cleaned || cleaned.length > 2000) return null;
  if (!/^https?:\/\//i.test(cleaned)) return null;
  try {
    const url = new URL(cleaned);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || !url.hostname) return null;
    return url;
  } catch {
    return null;
  }
}

/** Remote image URL: http(s) or protocol-relative `//host.tld/...` (upgraded to https:), no credentials. */
function remoteImageUrl(raw) {
  let t = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!t || t.length > 2000) return null;
  if (t.startsWith('//')) t = `https:${t}`;
  if (!/^https?:\/\//i.test(t)) return null;
  try {
    const url = new URL(t);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || !url.hostname) return null;
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

function parsePixels(value) {
  if (value === undefined || value === null) return null;
  let s = String(value).trim().toLowerCase();
  if (!s) return null;
  if (s.endsWith('px')) s = s.slice(0, -2).trim();
  const dot = s.indexOf('.');
  if (dot !== -1) s = s.slice(0, dot);
  if (!/^\d{1,5}$/.test(s)) return null;
  return Number.parseInt(s, 10);
}

function parseCssPixels(prop, style) {
  const compact = String(style ?? '').toLowerCase().replace(/\s+/g, '');
  const match = new RegExp(`(?:^|;)${prop}:([^;]+)`).exec(compact);
  return match ? parsePixels(match[1]) : null;
}

function parseDimension(value) {
  const n = parsePixels(value);
  return n !== null && n >= 0 && n <= 9999 ? n : 0;
}

function isTrackerUrl(url, hasDeclaredSize) {
  const host = url.hostname.toLowerCase();
  const pathname = url.pathname.toLowerCase();
  const lastSegment = pathname.split('/').filter(Boolean).pop() || '';
  if (SPACER_NAMES.has(lastSegment) || SPACER_PARTS.some((part) => lastSegment.includes(part))) return true;
  if (TRACKER_HOSTS.some((needle) => host.includes(needle))) return true;
  if (!hasDeclaredSize && BEACON_PATHS.some((needle) => pathname.includes(needle))) return true;
  return false;
}

/** Parse srcset like browsers do, keeping commas inside Substack-style image CDN URLs. */
export function srcsetCandidates(srcset) {
  const out = [];
  let i = 0;
  const len = srcset.length;
  while (i < len && out.length < 20) {
    while (i < len && (isSpaceCode(srcset.charCodeAt(i)) || srcset[i] === ',')) i += 1;
    if (i >= len) break;
    let urlStart = i;
    while (i < len && !isSpaceCode(srcset.charCodeAt(i))) i += 1;
    let url = srcset.slice(urlStart, i);
    let descriptor = '';
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      let depth = 0;
      const descStart = i;
      while (i < len) {
        const ch = srcset[i];
        if (ch === '(') depth += 1;
        else if (ch === ')') depth = Math.max(0, depth - 1);
        if (ch === ',' && depth === 0) { i += 1; break; }
        i += 1;
      }
      descriptor = srcset.slice(descStart, i - (srcset[i - 1] === ',' ? 1 : 0));
    }
    if (!url || /^data:/i.test(url)) continue;
    const token = descriptor.trim().toLowerCase().split(/\s+/)[0] || '';
    if (!token) out.push({ url, density: 1 });
    else if (token.endsWith('w')) {
      const w = Number.parseInt(token.slice(0, -1), 10);
      if (w > 0) out.push({ url, width: w });
    } else if (token.endsWith('x')) {
      const x = Number.parseFloat(token.slice(0, -1));
      if (x > 0) out.push({ url, density: x });
    }
  }
  return out;
}

function bestImageCandidate(srcset, src) {
  const candidates = srcset ? srcsetCandidates(srcset) : [];
  const widths = candidates.filter((c) => c.width !== undefined);
  if (widths.length) {
    const fitting = widths.filter((c) => c.width <= MAX_IMAGE_WIDTH);
    const pool = fitting.length ? fitting : widths;
    return (fitting.length ? pool.reduce((a, b) => (b.width > a.width ? b : a)) : pool.reduce((a, b) => (b.width < a.width ? b : a))).url;
  }
  const densities = candidates.filter((c) => c.density !== undefined);
  if (src && !densities.some((c) => c.density === 1)) densities.push({ url: src, density: 1 });
  if (!densities.length) return src || null;
  const fitting = densities.filter((c) => c.density <= 2);
  const pool = fitting.length ? fitting : densities;
  return (fitting.length ? pool.reduce((a, b) => (b.density > a.density ? b : a)) : pool.reduce((a, b) => (b.density < a.density ? b : a))).url;
}

/** Only real PNG/JPEG/GIF/WebP/AVIF base64 raster data: URIs (verified by magic bytes; never SVG or HTML). */
export function isSafeInlineImage(src) {
  if (typeof src !== 'string' || src.length === 0 || src.length > MAX_INLINE_IMAGE_CHARS) return false;
  const lower = src.toLowerCase();
  const prefix = INLINE_IMAGE_PREFIXES.find((p) => lower.startsWith(p));
  if (!prefix) return false;
  const payload = src.slice(prefix.length).replace(/[\s]+/g, '');
  if (!payload || !/^[A-Za-z0-9+/=]+$/.test(payload)) return false;
  try {
    const head = Buffer.from(payload.slice(0, 64), 'base64');
    return Boolean(pictureKind(head));
  } catch {
    return false;
  }
}

/** Before the pictures are asked for, their room is kept. One that did not come leaves its words at most. */
function placeholderFor(w, h, alt, hasAsked = false) {
  if (hasAsked) {
    const words = meaningfulAlt(alt);
    return words ? `<span class="ap-alt">${escapeAll(words.slice(0, 80))}</span>` : '';
  }
  if (w * h > 400) {
    const cw = Math.min(w, 1200);
    const ch = Math.min(h, 600);
    return `<span class="ap-blocked" style="width:100%;max-width:${cw}px;aspect-ratio:${cw}/${ch};height:auto;max-height:${ch}px"></span>`;
  }
  if (alt && w === 0 && h === 0) {
    return `<span class="ap-alt">${escapeAll(alt.slice(0, 80))}</span>`;
  }
  return '';
}

function renderAttrs(attrs) {
  let out = '';
  for (const attr of attrs) {
    out += ` ${attr.name}="${attr.decoded ? escapeAll(attr.value) : escapeAttr(attr.value)}"`;
  }
  return out;
}

// ---- Core Whitelist Sanitiser ---------------------------------------------------------------------

function runSanitiser(source, { pictures = null, templateMode = false } = {}) {
  const input = String(source ?? '').slice(0, MAX_INPUT_CHARS);
  let out = '';
  let skipping = null;
  let skipDepth = 0;
  let inStyle = false;
  let blocked = 0;
  let hidden = 0;
  let remoteCount = 0;
  const images = [];
  const seenImages = new Set();
  const slots = [];
  const openAllowed = [];

  const append = (chunk) => {
    if (out.length < MAX_OUTPUT_CHARS) out += chunk;
  };

  const addImageKey = (key) => {
    if (!seenImages.has(key)) {
      seenImages.add(key);
      images.push(key);
    }
  };

  const handleStart = (tag0, attrs) => {
    if (skipping !== null) {
      if (tag0 === skipping && !VOID_TAGS.has(tag0)) skipDepth += 1;
      return;
    }
    if (SKIP_TAGS.has(tag0)) {
      if (!VOID_TAGS.has(tag0)) {
        skipping = tag0;
        skipDepth = 1;
      }
      return;
    }
    const isBody = tag0 === 'body';
    const tag = isBody ? 'div' : tag0;
    if (!ALLOWED_TAGS.has(tag)) return;
    if (tag === 'style') {
      inStyle = true;
      append('<style>');
      return;
    }

    const kept = [];
    const raw = Object.create(null);
    for (const [k, v] of attrs) {
      if (k in raw) continue;
      raw[k] = v;
      if (!ALLOWED_ATTRS.has(k) || k.startsWith('on')) continue;
      if (k === 'id' && /^(?:cp-|counterphase-)/i.test(v.trim())) continue;
      if (k === 'style') {
        const scrubbed = scrubCss(decodeForCss(v));
        if (scrubbed.trim()) kept.push({ name: 'style', value: scrubbed, decoded: true });
      } else {
        kept.push({ name: k, value: v, decoded: false });
      }
    }

    if (isBody) {
      const existingClass = kept.find((a) => a.name === 'class');
      if (existingClass) existingClass.value = `${existingClass.value} cp-mail-body`;
      else kept.push({ name: 'class', value: 'cp-mail-body', decoded: true });
    }

    if (tag === 'img') {
      handleImage(raw, kept);
      return;
    }

    if (tag === 'a') {
      const hrefRaw = raw.href !== undefined ? decodeAttr(raw.href) : '';
      const target = clickableUrl(hrefRaw);
      if (target) {
        const filtered = kept.filter((a) => a.name !== 'title');
        if (target.hostname) filtered.push({ name: 'title', value: target.hostname, decoded: true });
        filtered.push({ name: 'href', value: target.href, decoded: true });
        filtered.push({ name: 'target', value: '_blank', decoded: true });
        filtered.push({ name: 'rel', value: 'noopener noreferrer', decoded: true });
        append(`<a${renderAttrs(filtered)}>`);
        openAllowed.push(tag);
        return;
      }
      append(`<a${renderAttrs(kept)}>`);
      openAllowed.push(tag);
      return;
    }

    append(`<${tag}${renderAttrs(kept)}>`);
    if (!VOID_TAGS.has(tag)) openAllowed.push(tag);
  };

  const handleImage = (raw, kept) => {
    const rawStyle = decodeForCss(raw.style || '');
    if ('hidden' in raw || HIDDEN_STYLE_RE.test(rawStyle)) return;

    const wPx = parsePixels(raw.width) ?? parseCssPixels('width', rawStyle);
    const hPx = parsePixels(raw.height) ?? parseCssPixels('height', rawStyle);
    if ((wPx !== null && wPx <= 2) || (hPx !== null && hPx <= 2)) return;

    const w = parseDimension(raw.width) || (wPx ?? 0);
    const h = parseDimension(raw.height) || (hPx ?? 0);
    const alt = decodeAttr(raw.alt || '').trim();
    const src = decodeAttr(raw.src || '').trim();
    const srcset = decodeAttr(raw.srcset || '').trim();

    // 1. Inline safe data: raster image (no network fetch needed).
    if (/^data:/i.test(src) && !srcset) {
      if (isSafeInlineImage(src)) append(`<img${renderAttrs(kept)} src="${escapeAll(src)}">`);
      return;
    }

    // 2. Attached cid: image.
    if (/^cid:/i.test(src)) {
      const rawCid = src.slice(4).trim();
      if (!rawCid || rawCid.length > 300) return;
      let decodedCid = rawCid;
      try { decodedCid = decodeURIComponent(rawCid); } catch { /* keep raw */ }
      const key = `cid:${decodedCid}`;
      addImageKey(key);
      if (templateMode) {
        const index = slots.length;
        slots.push({ key, attrs: renderAttrs(kept), w, h, alt });
        append(`${SLOT_PREFIX}${index}-->`);
        return;
      }
      const dataUrl = pictures?.[key] || pictures?.[`cid:${rawCid}`];
      if (dataUrl && isSafeInlineImage(dataUrl)) {
        append(`<img${renderAttrs(kept)} src="${escapeAll(dataUrl)}">`);
        return;
      }
      blocked += 1;
      hidden += 1;
      append(placeholderFor(w, h, alt));
      return;
    }

    // 3. Remote http(s) image.
    const chosen = bestImageCandidate(srcset, src);
    const url = chosen ? remoteImageUrl(chosen) : null;
    if (!url) {
      blocked += 1;
      return;
    }
    if (isTrackerUrl(url, wPx !== null || hPx !== null)) return;
    if (remoteCount >= MAX_REMOTE_IMAGES) {
      blocked += 1;
      return;
    }
    remoteCount += 1;
    const key = url.href;
    addImageKey(key);

    if (templateMode) {
      const index = slots.length;
      slots.push({ key, attrs: renderAttrs(kept), w, h, alt });
      append(`${SLOT_PREFIX}${index}-->`);
      return;
    }

    const dataUrl = pictures?.[key];
    if (dataUrl && isSafeInlineImage(dataUrl)) {
      append(`<img${renderAttrs(kept)} src="${escapeAll(dataUrl)}">`);
      return;
    }
    blocked += 1;
    hidden += 1;
    append(placeholderFor(w, h, alt));
  };

  const handleEnd = (tag0) => {
    if (skipping !== null) {
      if (tag0 === skipping) {
        skipDepth -= 1;
        if (skipDepth <= 0) skipping = null;
      }
      return;
    }
    const tag = tag0 === 'body' ? 'div' : tag0;
    if (tag === 'style') {
      if (inStyle) {
        inStyle = false;
        append('</style>');
      }
      return;
    }
    if (ALLOWED_TAGS.has(tag) && !VOID_TAGS.has(tag)) {
      append(`</${tag}>`);
    }
  };

  tokenizeHtml(input, (token) => {
    if (token.type === 'start') {
      handleStart(token.name, token.attrs);
      if (token.selfClosing && !VOID_TAGS.has(token.name)) handleEnd(token.name);
    } else if (token.type === 'end') {
      handleEnd(token.name);
    } else if (token.type === 'text') {
      if (skipping === null) append(escapeText(token.value));
    } else if (token.type === 'raw') {
      if (skipping !== null) return;
      append(inStyle ? scrubCss(token.value) : escapeAll(token.value));
    }
  });

  if (inStyle) append('</style>');
  return { html: out, blocked, hidden, images, slots };
}

/** Sanitise an HTML fragment directly (used by tests and direct callers). */
export function sanitiseMailHtml(source, { pictures = {} } = {}) {
  const { html, blocked, hidden, images } = runSanitiser(source, { pictures, templateMode: false });
  return { html, blocked, hidden, images };
}

/**
 * Sanitise an HTML part at ingest time into a safe template + image slot list.
 * Zero raw scripts, handlers, forms, trackers, or external URLs are stored.
 * @returns {{ body: string, slots: Array<{ key: string, attrs: string, w: number, h: number, alt: string }>, images: string[] } | null}
 */
export function prepareMailHtml(source) {
  try {
    const raw = String(source ?? '');
    if (!raw.trim()) return null;
    const { html, slots, images } = runSanitiser(raw, { templateMode: true });
    if (!html.trim()) return null;
    return { body: html, slots, images };
  } catch {
    return null;
  }
}

/** Build a fail-closed plain-text document under the strictest CSP (no images, no scripts). */
export function buildPlainFallbackDocument(plainText) {
  const escaped = escapeAll(String(plainText ?? '').trim());
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${MAIL_FALLBACK_CSP}">` +
    '<meta name="referrer" content="no-referrer">' +
    '<meta name="color-scheme" content="light dark">' +
    '<style>html{background:#fff;color:#1d1d1f;font:14px/1.6 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif}' +
    'body{margin:0;padding:16px 20px}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;margin:0;max-width:680px;margin-inline:auto}' +
    '@media (prefers-color-scheme:dark){html{background:#101114;color:#dcdee3}}</style>' +
    `</head><body><pre>${escaped}</pre></body></html>`
  );
}

const HEADING_RE = /<(h[1-6])((?: [^>]*)?)>/g;
const MAX_HEADINGS_READ = 20;

/**
 * The reader shows the subject above the mail. When the first heading of the mail says it again, that heading gets a
 * class that hides it. Only in what is shown: the stored mail stays as it came. `body` is sanitised, so an attribute
 * never holds a bare `>`.
 */
function hideRepeatedTitle(body, title) {
  if (!title) return body;
  let read = 0;
  for (const match of body.matchAll(HEADING_RE)) {
    const [tag, name, attrs] = match;
    const from = match.index + tag.length;
    const end = body.indexOf(`</${name}>`, from);
    if (end < 0 || (read += 1) > MAX_HEADINGS_READ) return body;
    const words = decodeEntities(body.slice(from, end).replace(/<[^>]*>/g, ' ')).trim();
    // A heading with only a logo in it, or one the sender hides, is not the first the person sees.
    if (!words || HIDDEN_STYLE_RE.test(/ style="([^"]*)"/.exec(attrs)?.[1] || '')) continue;
    if (!repeatsTitle(words, title)) return body;
    const marked = / class="/.test(attrs) ? attrs.replace(' class="', ' class="cp-same-title ') : `${attrs} class="cp-same-title"`;
    return `${body.slice(0, match.index)}<${name}${marked}>${body.slice(from)}`;
  }
  return body;
}

/**
 * Render a prepared mail HTML object into a complete, self-contained HTML5 document ready for `<iframe srcdoc>`.
 * Fails closed to escaped plain text if anything throws. `hasAsked`: the pictures were asked for, so one that is not in
 * `pictures` takes no room.
 */
export function renderMailHtmlDocument(prepared, { pictures = {}, hasAsked = false, plainText = '', title = '' } = {}) {
  try {
    if (!prepared || typeof prepared.body !== 'string' || !Array.isArray(prepared.slots)) {
      return { html: buildPlainFallbackDocument(plainText), hidden: 0, fallback: true };
    }
    const slots = prepared.slots;
    let hidden = 0;
    const body = hideRepeatedTitle(prepared.body, title).replace(SLOT_RE, (_, indexStr) => {
      const slot = slots[Number.parseInt(indexStr, 10)];
      if (!slot) return '';
      const dataUrl = pictures?.[slot.key];
      if (dataUrl && isSafeInlineImage(dataUrl)) {
        return `<img${slot.attrs} src="${escapeAll(dataUrl)}">`;
      }
      hidden += 1;
      return placeholderFor(slot.w, slot.h, slot.alt, hasAsked);
    });
    const doc =
      '<!doctype html><html><head><meta charset="utf-8">' +
      `<meta http-equiv="Content-Security-Policy" content="${MAIL_HTML_CSP}">` +
      '<meta name="referrer" content="no-referrer">' +
      '<meta name="color-scheme" content="light">' +
      `<style>${BASE_CSS}</style>` +
      `</head><body><div class="cp-mail-wrap">${body}</div></body></html>`;
    return { html: doc, hidden, fallback: false };
  } catch {
    return { html: buildPlainFallbackDocument(plainText), hidden: 0, fallback: true };
  }
}

/** Return the list of loadable remote/cid image keys from a prepared mail HTML object. */
export function htmlPicturesOf(prepared) {
  return Array.isArray(prepared?.images) ? prepared.images : [];
}

const TAG_OR_SLOT_RE = /<(\/?)([a-z][a-z0-9]*)((?: [^>]*)?)>|<!--cp-img-slot:(\d+)-->/g;

/**
 * The same without those that only stand inside something the sender hides, such as the second copy of a picture for
 * phones. `body` is sanitised, so an attribute never holds a bare `>`.
 */
export function visiblePicturesOf(prepared) {
  if (typeof prepared?.body !== 'string' || !Array.isArray(prepared.slots)) return [];
  const seen = new Set();
  const open = [];
  const openByName = new Map();
  let hiding = 0;
  const count = (name, by) => openByName.set(name, (openByName.get(name) || 0) + by);
  for (const [, isEnd, name, attrs, slot] of prepared.body.matchAll(TAG_OR_SLOT_RE)) {
    if (slot !== undefined) {
      const key = prepared.slots[Number(slot)]?.key;
      if (key && !hiding) seen.add(key);
    } else if (!isEnd) {
      if (VOID_TAGS.has(name)) continue;
      const hides = HIDDEN_STYLE_RE.test(/ style="([^"]*)"/.exec(attrs)?.[1] || '');
      open.push({ name, hides });
      count(name, 1);
      if (hides) hiding += 1;
    } else if (openByName.get(name)) {
      let last;
      do {
        last = open.pop();
        count(last.name, -1);
        if (last.hides) hiding -= 1;
      } while (last.name !== name);
    }
  }
  return [...seen];
}
