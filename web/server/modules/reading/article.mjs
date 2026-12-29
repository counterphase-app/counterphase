/**
 * Finds the text of an article in a page from outside, and gives it as data: paragraphs, headings, lists, quotes, code
 * and pictures. Text stays text and links are checked addresses, so nothing from the page can run or load anywhere.
 */
import { sameImageUrl } from '../../../src/shared/imageIdentity.js';
import { NO_PICTURE } from '../../feed-pictures.mjs';
import { cleanLine, clip, safeHttpUrl } from '../../text.mjs';
import { elementsIn, measure, parseHtml, textIn } from './html-tree.mjs';
import { isCopy, isInNoscript, pictureIn } from './picture-address.mjs';

const MAX_BLOCKS = 1500;
const MAX_BLOCK_CHARS = 20_000;
/** Also the most of a transcript that is sent for a summary. */
export const MAX_CHARS = 600_000;
const MAX_PICTURES = 60;
const MIN_PICTURE = 120;
/** Less than this is a notice, not an article. */
export const MIN_WORDS = 60;

const DROPPED = new Set(['head', 'title', 'nav', 'aside', 'footer', 'form', 'button', 'header', 'dialog', 'menu', 'label', 'input']);
const NOISE_RE = /(?:^|[\s_-])(?:nav|navbar|menu|sidebar|breadcrumbs?|share|sharing|social|related|recommended|recirc|promo|newsletter|signup|subscribe|subscription|cookie|consent|banner|advert|advertisement|ads?|sponsor(?:ed)?|comments?|disqus|footer|byline|author-bio|tags|toolbar|popup|modal|hidden|sr-only|screen-reader|visually-hidden|print-only|paywall|toc)(?:$|[\s_-])/i;
const DEK_RE = /(?:^|[\s_-])(?:dek|standfirst|subhead|subtitle)(?:$|[\s_-])/i;
const TEXT_RE = /(?:^|[\s_-])(?:article|story|post|entry|content|body|main|text|prose)(?:$|[\s_-])/i;
const BLOCKS = new Set(['p', 'div', 'section', 'article', 'main', 'blockquote', 'pre', 'ul', 'ol', 'dl', 'table', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'li', 'tr', 'dt', 'dd', 'body', 'html', 'center', 'details', 'summary']);
const STYLES = { strong: 'b', b: 'b', em: 'i', i: 'i', cite: 'i', code: 'c', kbd: 'c', samp: 'c' };

/**
 * @typedef {{ text: string, link?: string, b?: true, i?: true, c?: true }} Run   `c` is code
 * @typedef {{ type: 'p' | 'h2' | 'h3', runs: Run[] } | { type: 'quote', parts: Run[][] } | { type: 'list', isOrdered?: true, items: Run[][] }
 *   | { type: 'code', text: string } | { type: 'picture', n: number, alt: string, caption?: string, ratio?: number }} Block
 * @typedef {{ blocks: Block[], pictures: string[], words: number, isPaid: boolean, needsBrowser: boolean, picture?: string, canonical?: string, pageTitle?: string, site?: string }} Article
 *   `pictures` stay on the server. `pageTitle` and `site` are what the page says it is, for an article that a post links to
 */

const nameOf = ({ attrs }) => `${attrs.class || ''} ${attrs.id || ''}`.slice(0, 400);
const isHidden = ({ attrs }) => 'hidden' in attrs || attrs['aria-hidden'] === 'true' || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attrs.style || '');
/** @param {string} html @param {string} url @returns {Article} */
export function readArticle(html, url, { title = '' } = {}) {
  const root = parseHtml(html);
  const all = elementsIn(root);
  const sizes = measure(root, BLOCKS);
  const base = safeHttpUrl(all.find(({ name, attrs }) => name === 'base' && attrs.href)?.attrs.href, url) || url;
  const metas = all.filter(({ name }) => name === 'meta');
  const meta = (...names) => metas.find(({ attrs }) => names.includes(attrs.property || attrs.name))?.attrs.content;
  const titleTag = all.find(({ name }) => name === 'title');
  const pageTitle = cleanLine(meta('og:title', 'twitter:title') || (titleTag ? textIn(titleTag) : ''), 300);
  const site = cleanLine(meta('og:site_name', 'application-name'), 100);
  const dek = cleanLine(meta('og:description', 'description'), 400);
  const writer = createWriter(base, title || pageTitle, sizes, dek);
  const main = findMain(root, all, sizes);
  if (main) writer.read(main);
  const picture = safeHttpUrl(meta('og:image', 'og:image:url', 'twitter:image'), base);
  const canonical = all.filter(({ name, attrs, parent }) => name === 'link' && parent?.name === 'head'
    && /(?:^|\s)canonical(?:\s|$)/i.test(attrs.rel || ''));
  const canonicalUrl = canonical.length === 1 && safeHttpUrl(canonical[0].attrs.href, url);
  const extracted = writer.result();
  const paid = isPaid(html, metas, all);
  const browserOnly = !paid && needsBrowser({ html, url: base, all, pageTitle, words: extracted.words });
  return { ...extracted, ...(canonicalUrl ? { canonical: canonicalUrl } : {}), isPaid: paid, needsBrowser: browserOnly, ...(picture ? { picture } : {}), ...(pageTitle ? { pageTitle } : {}), ...(site ? { site } : {}) };
}

const NOSCRIPT_RE = /<noscript\b[^>]*>([\s\S]{0,4000}?)<\/noscript>/gi;
const JS_NOSCRIPT_RE = /(?:enable|turn\s+on|activate|allow|require[sd]?|need[sd]?|must\s+have)\s+javascript|javascript\s+(?:is\s+)?(?:required|disabled|needed|turned\s+off|not\s+enabled)|activer\s+javascript|sans\s+javascript|javascript\s+aktivieren/i;
const JS_CHALLENGE_RE = /\b(?:client\s+challenge|just\s+a\s+moment|checking\s+your\s+browser|verify\s+you\s+are\s+human|attention\s+required|enable\s+javascript\s+and\s+cookies|please\s+wait\s+while\s+we\s+verify)\b/i;
const CONSENT_PATH_RE = /^\/(?:consent|cookie-consent|privacy-gate|gdpr|cmp)(?:\/|$)/i;
const CONSENT_TITLE_RE = /\b(?:before\s+you\s+continue|we\s+value\s+your\s+privacy|your\s+privacy\s+choices|cookie\s+consent|manage\s+your\s+privacy|consent\s+to\s+cookies|avant\s+d['’]acc[eé]der|vos\s+choix\s+de\s+confidentialit[eé]|accepter\s+les\s+cookies|datenschutzeinstellungen|zustimmung\s+zu\s+cookies)\b/i;
const CONSENT_ACTION_RE = /\b(?:accept|agree|consent|reject|allow|accepter|refuser|akzeptieren|ablehnen|zustimmen)\b/i;
const SIGNIN_PATH_RE = /(?:^|\/)(?:sign-?in|log-?in|ap\/signin|auth\/login|account\/login|accounts\/login|oauth\/authorize|sso\/login)(?:\/|$|\?)/i;
const SIGNIN_TEXT_RE = /\b(?:sign\s*in|log\s*in|se\s+connecter|connexion|anmelden|einloggen|accedi|iniciar\s+sesi[oó]n)\b/i;

/**
 * True only when the page is clearly a browser-only gate — a JavaScript challenge/requirement, a consent click wall,
 * or a sign-in gate — rather than an article. Conservative so ordinary articles and minimal script shells stay untouched.
 */
function needsBrowser({ html, url, all, pageTitle, words }) {
  let host = '';
  let pathname = '';
  try {
    const parsed = new URL(url);
    host = parsed.hostname.toLowerCase();
    pathname = parsed.pathname;
  } catch { /* ignore */ }
  const body = all.find(({ name }) => name === 'body');
  const bodyText = body ? cleanLine(textIn(body), 1600) : '';
  const hasRealArticle = all.some(({ name }) => name === 'article') && words >= MIN_WORDS;

  // 1. Consent wall (may contain 60–350 words of privacy copy, but no real <article>).
  if (!hasRealArticle && words < 400) {
    const consentUrl = host.startsWith('consent.') || CONSENT_PATH_RE.test(pathname);
    if (consentUrl && (CONSENT_ACTION_RE.test(bodyText) || /\bcookie|privacy|consent|donn[eé]es|datenschutz\b/i.test(`${pageTitle} ${bodyText}`))) return true;
    const hasConsentControl = all.some(({ name }) => name === 'form' || name === 'button')
      && CONSENT_ACTION_RE.test(all.filter(({ name }) => name === 'button' || name === 'input').map((n) => `${textIn(n)} ${n.attrs.value || ''}`).join(' '));
    if (hasConsentControl && CONSENT_TITLE_RE.test(`${pageTitle} ${bodyText}`)) return true;
  }

  if (words >= MIN_WORDS) return false;

  // 2. JavaScript-required gate or browser challenge (e.g. Fastly/Cloudflare client challenge).
  if (JS_CHALLENGE_RE.test(`${pageTitle} ${bodyText}`)) return true;
  for (const [, inner] of html.matchAll(NOSCRIPT_RE)) {
    if (JS_NOSCRIPT_RE.test(cleanLine(inner.replace(/<[^>]*>/g, ' '), 600))) return true;
  }

  // 3. Sign-in wall (e.g. a shop or account page that only shows "Sign in").
  if (SIGNIN_PATH_RE.test(pathname)) return true;
  const hasPasswordField = all.some(({ name, attrs }) => name === 'input' && String(attrs.type || '').toLowerCase() === 'password');
  if (hasPasswordField) return true;
  const headings = all.filter(({ name }) => name === 'h1' || name === 'h2').map((n) => cleanLine(textIn(n), 200)).join(' ');
  const bodyWords = bodyText.split(/\s+/).filter(Boolean).length;
  if (SIGNIN_TEXT_RE.test(`${pageTitle} ${headings}`) && bodyWords < 80) return true;
  if (bodyWords > 0 && bodyWords <= 20 && SIGNIN_TEXT_RE.test(bodyText)) return true;
  return false;
}

/** Publishers say this for search engines. Nothing else here guesses, and nothing goes around it. */
function isPaid(html, metas, nodes) {
  if (/"isAccessibleForFree"\s*:\s*(?:"?\s*false\b)/i.test(html)) return true;
  return metas.some(({ attrs }) => /^article:content_tier$/i.test(attrs.property || attrs.name || '') && /^(?:locked|metered|paid|premium)$/i.test(attrs.content || ''))
    || nodes.some((node) => !isHidden(node) && /(?:^|[\s_-])paywall(?:$|[\s_-])/i.test(nameOf(node))
      && /\bsubscrib(?:e|ers)\b.{0,80}\b(?:continue|read|access|only)\b|\b(?:continue|read|access|for)\b.{0,80}\bsubscrib(?:e|ers)\b|\b(?:r[eé]serv[eé]\s+aux\s+abonn[eé]s|abonn(?:ement|ieren|[eé]s)|nur\s+f[uü]r\s+abonnenten)\b/i.test(cleanLine(textIn(node), 600)));
}

/** The element with most of the running text. Links and the names of classes count against it. */
function findMain(root, all, sizes) {
  const scores = new Map();
  const add = (node, score) => node && node.name && scores.set(node, (scores.get(node) || 0) + score);
  for (const node of all) {
    if (!['p', 'pre', 'blockquote'].includes(node.name) && !(node.name === 'div' && !sizes.get(node).hasBlock)) continue;
    const size = sizes.get(node);
    const length = size.length - size.links;
    if (length < 25 || isInNoise(node)) continue;
    const score = 1 + Math.min(length / 100, 5);
    add(node.parent, score);
    add(node.parent?.parent, score / 2);
    add(node.parent?.parent?.parent, score / 4);
  }
  let best = null;
  let bestScore = 0;
  for (const [node, score] of scores) {
    const hint = node.name === 'article' || node.attrs.itemprop === 'articleBody' ? 1.5 : node.name === 'main' || node.attrs.role === 'main' || TEXT_RE.test(nameOf(node)) ? 1.2 : 1;
    const total = score * hint * (1 - sizes.get(node).links / Math.max(1, sizes.get(node).length));
    if (total > bestScore) [best, bestScore] = [node, total];
  }
  // Text that is spread over sections of one article belongs together.
  for (let up = best; up?.name; up = up.parent) if (up.name === 'article' || up.attrs.itemprop === 'articleBody') return up;
  const size = sizes.get(root);
  return best || (size.length && size.links < size.length * 0.7 ? root : null);
}

function isInNoise(node) {
  for (let up = node; up?.name; up = up.parent) {
    if (up.name === 'article' || up.name === 'body') return false;
    if (DROPPED.has(up.name) || isHidden(up) || NOISE_RE.test(nameOf(up))) return true;
  }
  return false;
}

/** What is left out of the article itself. A wide class name on the article must not lose it all. */
function isNoise(node, { length, links, linkCount }) {
  if (isHidden(node) || ['head', 'title', 'nav', 'aside', 'footer', 'form', 'button', 'dialog', 'menu', 'input', 'label'].includes(node.name)) return true;
  if (node.name === 'header') return length < 600;
  if (!['div', 'section', 'ul', 'ol', 'p', 'span', 'figure'].includes(node.name) || !length) return false;
  if (/(?:^|[\s_-])newsletter[\s_-](?:body|content|text)(?:$|[\s_-])/i.test(nameOf(node))) return false;
  if (NOISE_RE.test(nameOf(node))) return length < 1500 || links > length * 0.4;
  // A list of other articles.
  return ['div', 'section', 'ul'].includes(node.name) && links > length * 0.75 && length > 40 && linkCount > 2;
}

function createWriter(base, title, sizes, dek) {
  /** @type {Block[]} */
  const blocks = [];
  const pictures = [];
  let chars = 0;
  let openingDek = dek;
  let hasDek = false;
  /** @type {Run[]} */
  let runs = [];

  const push = (block, length) => {
    if (blocks.length >= MAX_BLOCKS || chars >= MAX_CHARS) return;
    chars += length;
    blocks.push(block);
  };
  const textOf = (list) => list.map(({ text }) => text).join('');
  // Feeds often end a title with the site's name ("… - Reuters") that the page itself leaves out, or the other way round.
  const bare = (value) => cleanLine(value, 400).toLowerCase().replace(/\s+[-–—|]\s+[^-–—|]{2,40}$/u, '');
  const same = (a, b) => {
    const [x, y] = [cleanLine(a, 400).toLowerCase(), cleanLine(b, 400).toLowerCase()];
    return Boolean(x && y) && (x === y || bare(a) === y || x === bare(b));
  };

  function flush(type = 'p', isDek = false) {
    const tidy = tidyRuns(runs);
    runs = [];
    const text = textOf(tidy);
    if (!text) return;
    // The reader already shows the title. What stands before it is a date or a menu.
    // A first paragraph that only repeats the title goes too.
    const repeatsTitle = same(text, title) && (type !== 'p' || !blocks.some((block) => block.type !== 'picture'));
    if (repeatsTitle && !blocks.some((block) => block.type !== 'picture' && wordsOf(block).length > 25)) {
      blocks.splice(0, blocks.length, ...blocks.filter((block) => block.type === 'picture'));
      return;
    }
    if (type === 'p' && blocks.length < 6 && (isDek || same(text, openingDek))) {
      if (hasDek && same(text, openingDek)) return;
      openingDek = text;
      hasDek = true;
    }
    push({ type, runs: tidy }, text.length);
  }

  /** The text of one element without blocks, with its links and stress. */
  function inline(node, style = {}) {
    if (typeof node === 'string') {
      runs.push({ text: node, ...style });
      return;
    }
    if (isHidden(node) || ['button', 'input', 'label'].includes(node.name) || /(?:^|[\s_-])byline(?:$|[\s_-])/i.test(nameOf(node))) return;
    if (node.name === 'br') return void runs.push({ text: '\n' });
    if (node.name === 'img' || node.name === 'picture') return picture(node);
    if (node.name === 'noscript') {
      if (!isCopy(node, base)) for (const image of node.children) picture(image);
      return;
    }
    const link = node.name === 'a' ? safeHttpUrl(node.attrs.href, base) : undefined;
    const isSelf = node.attrs.href?.startsWith('#');
    const next = { ...style, ...(STYLES[node.name] ? { [STYLES[node.name]]: true } : {}), ...(link && !isSelf ? { link } : {}) };
    for (const child of node.children) inline(child, next);
  }

  const inlineOf = (node) => {
    const before = runs;
    runs = [];
    inline(node);
    const result = tidyRuns(runs);
    runs = before;
    return result;
  };

  function picture(node, caption = '') {
    const { address, attrs = {}, ratio } = pictureIn(node, base) || {};
    const tooSmall = ['width', 'height'].some((side) => /^\d+(?:px)?$/.test(attrs[side] || '') && Number.parseInt(attrs[side], 10) < MIN_PICTURE);
    if (!address || tooSmall || /\.svg(?:$|\?)/i.test(address) || pictures.includes(address) || pictures.length >= MAX_PICTURES) return;
    // A copy for browsers without scripts that stands alone: no pixel, and not a picture that is here already.
    if (isInNoscript(node) && (isHidden(node) || NO_PICTURE.test(address) || pictures.some((one) => sameImageUrl(one, address)))) return;
    flush();
    pictures.push(address);
    push({ type: 'picture', n: pictures.length - 1, alt: cleanLine(attrs.alt, 300), ...(caption ? { caption } : {}), ...(ratio ? { ratio } : {}) }, 0);
  }

  function figure(node) {
    const inside = elementsIn(node);
    const caption = cleanLine(textIn(inside.find(({ name }) => name === 'figcaption') || ''), 500);
    const images = inside.filter(({ name }) => name === 'img' || name === 'picture')
      .sort((a, b) => Number(isInNoscript(a)) - Number(isInNoscript(b)));
    if (images.length) picture(images.find((image) => pictureIn(image, base)) || images[0], caption);
    else for (const child of node.children) if (typeof child !== 'string' && child.name !== 'figcaption') read(child);
  }

  /** @param {import('./html-tree.mjs').HtmlNode} node */
  function read(node) {
    for (const child of node.children) {
      if (typeof child === 'string') {
        runs.push({ text: child });
        continue;
      }
      const { name } = child;
      if (!BLOCKS.has(name) && !['figure', 'picture'].includes(name) && !sizes.get(child).hasBlock) {
        if (!['nav', 'aside', 'footer', 'form', 'button', 'header'].includes(name)) inline(child);
        continue;
      }
      flush();
      if (isNoise(child, sizes.get(child))) continue;
      if (/^h[1-6]$/.test(name)) {
        runs = inlineOf(child).map(({ b, ...run }) => run);
        flush(name === 'h1' || name === 'h2' ? 'h2' : 'h3');
      } else if (name === 'p') {
        runs = inlineOf(child);
        flush('p', DEK_RE.test(nameOf(child)));
      } else if (name === 'figure') figure(child);
      else if (name === 'picture') picture(child);
      else if (name === 'pre') {
        const text = textIn(child).replace(/\r/g, '').replace(/^\n+|\s+$/g, '').slice(0, MAX_BLOCK_CHARS);
        if (text) push({ type: 'code', text }, text.length);
      } else if (name === 'blockquote') {
        const parts = (child.children.some((one) => typeof one !== 'string' && one.name === 'p') ? child.children.filter((one) => typeof one !== 'string') : [child]).map(inlineOf).filter((part) => part.length);
        if (parts.length) push({ type: 'quote', parts }, parts.reduce((sum, part) => sum + textOf(part).length, 0));
      } else if (name === 'ul' || name === 'ol') {
        const items = child.children.filter((one) => typeof one !== 'string' && one.name === 'li').map(inlineOf).filter((item) => item.length);
        if (items.length) push({ type: 'list', ...(name === 'ol' ? { isOrdered: true } : {}), items }, items.reduce((sum, item) => sum + textOf(item).length, 0));
      } else {
        read(child);
        flush();
      }
    }
  }

  return {
    read(node) {
      read(node);
      flush();
    },
    result() {
      while (blocks.length && ['h2', 'h3'].includes(blocks[blocks.length - 1].type)) blocks.pop();
      const words = blocks.flatMap((block) => wordsOf(block)).length;
      return { blocks, pictures, words };
    },
  };
}

const wordsOf = (block) => {
  const runs = 'runs' in block ? [block.runs] : 'parts' in block ? block.parts : 'items' in block ? block.items : [];
  return runs.map((list) => list.map(({ text }) => text).join('')).join(' ').split(/\s+/).filter(Boolean);
};

/** Joins what looks the same, and takes out space that only made the HTML readable. @param {Run[]} list */
function tidyRuns(list) {
  /** @type {Run[]} */
  const result = [];
  let chars = 0;
  for (const run of list) {
    const isBreak = run.text === '\n';
    const text = isBreak ? '\n' : cleanText(run.text);
    if (!text || chars > MAX_BLOCK_CHARS) continue;
    const last = result.at(-1);
    const joined = last && /\s$/.test(last.text) ? text.replace(/^ +/, '') : text;
    if (!joined) continue;
    chars += joined.length;
    if (last && ['link', 'b', 'i', 'c'].every((name) => last[name] === run[name])) last.text += joined;
    else result.push({ ...run, text: joined });
  }
  while (result.length && !result[0].text.trimStart()) result.shift();
  while (result.length && !result.at(-1).text.trimEnd()) result.pop();
  if (!result.length) return [];
  result[0].text = result[0].text.trimStart();
  result.at(-1).text = clip(result.at(-1).text.trimEnd(), MAX_BLOCK_CHARS);
  return result;
}

const UNSAFE_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩﻿]/g;
const cleanText = (text) => text.replace(/\s+/g, ' ').replace(UNSAFE_RE, '');
