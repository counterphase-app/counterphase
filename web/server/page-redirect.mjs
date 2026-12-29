/**
 * The address that a small redirect page sends a reader on to, without running any of its script.
 *
 * Newsletter click trackers mostly answer with an HTTP redirect, which `safeFetch` follows itself. Some answer with a page
 * instead: a `<meta http-equiv="refresh">` (often inside `<noscript>`), or a few words and one link ("Redirecting…
 * click here"). A browser without script follows the first and a person follows the second. Nothing else is read here:
 * no script, no form, no address taken from a query string.
 *
 * The answer is only a candidate. The caller checks it like any other hop (public address, scheme, size, time).
 */

import { asksThePerson } from './walls.mjs';

/** A redirect page is small. A whole article that also carries a refresh tag is not one. */
export const MAX_REDIRECT_PAGE_BYTES = 64 * 1024;
/** Simple pages ("click here") are smaller still. */
const MAX_LINK_PAGE_BYTES = 16 * 1024;
const MAX_LINK_PAGE_WORDS = 40;
/** News front pages reload themselves every few minutes. That is not a redirect. */
const MAX_REFRESH_SECONDS = 10;

const REFRESH_TAG = /<meta\b[^>]*?\bhttp-equiv\s*=\s*["']?refresh["']?[^>]*>/gi;
const CONTENT = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const REFRESH_VALUE = /^\s*(\d+(?:\.\d*)?)?\s*[;,]?\s*(?:url\s*=\s*)?(?:"([^"]*)"|'([^']*)'|(.*?))\s*$/i;
const ANCHOR = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi;
const SAYS_REDIRECT = /\b(?:redirect\w*|forward\w*|click here|continue|proceed|weiter\w*|umgeleitet|redirection|cliquez|cliquer|doorgestuurd|reindirizz\w*|redirig\w*)\b/i;

const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', sol: '/', colon: ':', quest: '?', equals: '=' };
const decode = (text) => text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));?/gi, (whole, dec, hex, name) => {
  if (dec || hex) {
    const code = Number.parseInt(dec || hex, dec ? 10 : 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  }
  return ENTITIES[name.toLowerCase()] ?? whole;
});

/** An absolute http(s) address that differs from where the page is, or ''. */
function resolve(raw, base) {
  const value = decode(String(raw || '')).trim();
  if (!value) return '';
  try {
    const next = new URL(value, base);
    if (next.protocol !== 'https:' && next.protocol !== 'http:') return '';
    next.hash = '';
    const here = new URL(base);
    here.hash = '';
    return next.href === here.href ? '' : next.href;
  } catch {
    return '';
  }
}

function refreshTarget(html, base) {
  for (const [tag] of html.matchAll(REFRESH_TAG)) {
    const content = CONTENT.exec(tag);
    const value = content ? decode(content[1] ?? content[2] ?? content[3] ?? '') : '';
    const parts = REFRESH_VALUE.exec(value);
    if (!parts) continue;
    const delay = parts[1] === undefined ? 0 : Number(parts[1]);
    const address = parts[2] ?? parts[3] ?? parts[4] ?? '';
    if (!address || !(delay <= MAX_REFRESH_SECONDS)) continue;
    const target = resolve(address, base);
    if (target) return target;
  }
  return '';
}

/** A page of a few words that says it sends the reader on, with one place to go. */
function linkPageTarget(html, base) {
  const body = html.replace(/<(script|style|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const words = decode(body.replace(/<[^>]*>/g, ' ')).split(/\s+/).filter(Boolean);
  if (!words.length || words.length > MAX_LINK_PAGE_WORDS || !SAYS_REDIRECT.test(words.join(' '))) return '';
  const targets = new Set();
  for (const match of body.matchAll(ANCHOR)) {
    const target = resolve(match[1] ?? match[2] ?? match[3], base);
    if (target) targets.add(target);
  }
  return targets.size === 1 ? [...targets][0] : '';
}

/**
 * @param {Buffer} body
 * @param {string} base   Address of the page
 * @param {unknown} contentType
 * @returns {string}   Where the page sends the reader, or '' when it is not a redirect page
 */
export function pageRedirect(body, base, contentType) {
  if (!/^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(String(contentType || 'text/html'))) return '';
  if (!body?.length || body.length > MAX_REDIRECT_PAGE_BYTES) return '';
  const html = body.toString('utf8').replace(/<!--[\s\S]*?-->/g, ' ');
  // "Continue" on a consent or sign-in page is the person's to press. It is never followed for them.
  return refreshTarget(html, base) || (body.length <= MAX_LINK_PAGE_BYTES && !asksThePerson(base) ? linkPageTarget(html, base) : '');
}
