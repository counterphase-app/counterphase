/**
 * HTML of a mail as data: a small tree of paragraphs, lists, tables, links and pictures. The page draws that itself, so
 * nothing of the sender's markup, styles, forms or scripts ever gets there.
 *
 * Linear, with limits on depth and size, and it never throws. What the sender hides from the reader is left out, so that
 * the person and their AI read the same.
 *
 * @typedef {string | { t: 'a', href: string, isButton?: true, c: Inline[] } | { t: 'b' | 'i' | 's' | 'code', c: Inline[] }
 *   | { t: 'img', src?: string, cid?: string, width?: number, alt: string }} Inline   A new line is "\n"
 * @typedef {{ t: 'p' | 'h' | 'pre', c: Inline[] } | { t: 'quote', c: Block[] } | { t: 'ul' | 'ol', c: Block[][] }
 *   | { t: 'table', c: Inline[][][] } | { t: 'hr' }} Block
 */
import { cleanParagraphs, decodeEntities, parseAttributes, safeHttpUrl, tagEnd } from '../../text.mjs';

const MAX_DEPTH = 80;
const MAX_QUOTES = 8;
const MAX_NODES = 8000;
/** Of the words that can be read. The indentation of the sender's HTML does not count. */
const MAX_CHARS = 120_000;
const MAX_IMAGES = 60;

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'col', 'area', 'base', 'wbr', 'source', 'track', 'embed', 'param']);
const DROPPED = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'svg', 'math', 'title', 'textarea', 'select', 'audio', 'video', 'button', 'frameset', 'applet']);
const INLINE = new Set(['a', 'b', 'strong', 'i', 'em', 'cite', 'u', 's', 'del', 'strike', 'code', 'tt', 'kbd', 'span', 'font', 'small', 'big', 'sub', 'sup', 'mark', 'label', 'abbr', 'time', 'q', 'ins', 'bdi', 'bdo', 'img', 'br', 'wbr']);
const STYLES = { b: 'b', strong: 'b', i: 'i', em: 'i', cite: 'i', s: 's', del: 's', strike: 's', code: 'code', tt: 'code', kbd: 'code' };
/** Opening one of these ends an open one of the second, unless one of the third is in between. */
const ENDS = { li: ['li', ['ul', 'ol']], tr: ['tr', ['table']], td: ['td th', ['tr', 'table']], th: ['td th', ['tr', 'table']], dt: ['dt dd', ['dl']], dd: ['dt dd', ['dl']] };

const HIDDEN_RE = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all|opacity\s*:\s*0(?:\.0+)?\s*(?:;|!|$)|max-height\s*:\s*0(?:px|pt|em|%)?\s*(?:;|!|$))/i;
/** A link that the sender drew as a button. */
const BUTTON_RE = /(?:^|;)\s*background(?:-color)?\s*:\s*(?!\s*(?:transparent|none|inherit|#fff(?:fff)?\b|white))/i;
const MAX_WIDTH = 2000;
/** Signs of networks and the like stand in a row. */
const SIGN_WIDTH = 64;
const FONT_SIZE_RE = /(?:^|;)\s*font-size\s*:\s*([\d.]+)/i;

/** @param {string} html @returns {Block[]} */
export function readHtml(html) {
  return blocksOf(parse(String(html ?? '')).c);
}

function parse(html) {
  // Lower-casing this letter changes the length of a text.
  const source = html.replaceAll('\u0130', '&#304;');
  const lower = source.toLowerCase();
  const root = { name: '', c: [], isTiny: false };
  const open = [root];
  const left = { nodes: MAX_NODES, chars: MAX_CHARS, images: MAX_IMAGES };
  const addText = (raw) => {
    const top = open.at(-1);
    if (!raw || top.isTiny || left.chars <= 0) return;
    let text = decodeEntities(raw);
    const size = /\S/.test(text) ? text.replace(/\s+/g, ' ').length : 0;
    if (size > left.chars) text = text.slice(0, left.chars);
    left.chars -= size;
    top.c.push(text);
  };
  for (let pos = 0; pos < source.length && left.nodes > 0;) {
    const at = source.indexOf('<', pos);
    addText(source.slice(pos, at === -1 ? source.length : at));
    if (at === -1) break;
    const next = source[at + 1];
    if (next === '!' || next === '?') {
      const isComment = source.startsWith('<!--', at);
      const end = source.indexOf(isComment ? '-->' : '>', at + 2);
      if (end === -1) break;
      pos = end + (isComment ? 3 : 1);
      continue;
    }
    const name = /^<\/?([a-z][a-z0-9]{0,15})/.exec(lower.slice(at, at + 18))?.[1];
    if (!name) {
      addText('<');
      pos = at + 1;
      continue;
    }
    const end = tagEnd(source, at + 1);
    if (end === -1) break;
    pos = end + 1;
    if (next === '/') {
      close(open, (one) => one.name === name);
      continue;
    }
    const attributes = parseAttributes(source.slice(at + 1 + name.length, end));
    const isHidden = 'hidden' in attributes || HIDDEN_RE.test(attributes.style || '');
    if (DROPPED.has(name)) {
      const closing = lower.indexOf(`</${name}`, pos);
      const closed = closing === -1 ? -1 : source.indexOf('>', closing);
      if (closed === -1) break;
      pos = closed + 1;
      continue;
    }
    if (ENDS[name]) close(open, (one) => ENDS[name][0].split(' ').includes(one.name), ENDS[name][1]);
    else if (open.at(-1).name === 'p' && !INLINE.has(name)) open.pop();
    left.nodes -= 1;
    const isDeep = name === 'blockquote' && open.filter((one) => one.name === name).length >= MAX_QUOTES;
    const node = { name: isDeep ? 'div' : name, attributes, c: [], isTiny: isTiny(attributes.style, open.at(-1)) };
    const isOpen = !VOID.has(name) && open.length < MAX_DEPTH;
    if (name !== 'head' && !isHidden && (name !== 'img' || isPicture(attributes, left))) open.at(-1).c.push(node);
    if (isOpen) open.push(node);
  }
  return root;
}

function close(open, matches, until = []) {
  for (let i = open.length - 1; i > 0; i -= 1) {
    if (matches(open[i])) {
      open.length = i;
      return;
    }
    if (until.includes(open[i].name)) return;
  }
}

function isTiny(style = '', parent) {
  const size = FONT_SIZE_RE.exec(style)?.[1];
  return size === undefined ? parent.isTiny : Number(size) <= 1;
}

/** Not the ones of a single dot, which only tell the sender that a mail was opened. */
function isPicture({ src = '', width, height, style = '' }, left) {
  const isDot = [width, height, ...[...style.matchAll(/(?:^|;)\s*(?:width|height)\s*:\s*([\d.]+)px/gi)].map((match) => match[1])].some((size) => size !== undefined && size !== '' && Number.parseFloat(size) <= 3 && !String(size).includes('%'));
  return !isDot && /^(https?:|cid:)/i.test(src.trim()) && (left.images -= 1) >= 0;
}

// ---- From tags to paragraphs ----------------------------------------------------------------------

/** @returns {Block[]} */
function blocksOf(children) {
  const blocks = [];
  let line = [];
  const endLine = () => {
    const inline = tidy(line);
    if (inline.length) blocks.push({ t: 'p', c: inline });
    line = [];
  };
  for (const child of children) {
    if (typeof child === 'string' || (INLINE.has(child.name) && !hasBlock(child))) {
      line.push(...inlineOf([child]));
      continue;
    }
    endLine();
    blocks.push(...blockOf(child));
  }
  endLine();
  return blocks;
}

function blockOf({ name, c }) {
  if (/^h[1-6]$/.test(name)) return asBlock('h', c);
  if (name === 'hr') return [{ t: 'hr' }];
  if (name === 'pre') return asBlock('pre', c, (inline) => inline);
  if (name === 'ul' || name === 'ol') {
    const items = c.filter((child) => child.name).map((child) => blocksOf(child.name === 'li' ? child.c : [child])).filter((item) => item.length);
    return items.length ? [{ t: name, c: items }] : [];
  }
  if (name === 'blockquote') {
    const inner = blocksOf(c);
    return inner.length ? [{ t: 'quote', c: inner }] : [];
  }
  if (name === 'table') return tableOf(c);
  return blocksOf(c);
}

function asBlock(t, children, clean = tidy) {
  const inline = clean(inlineOf(children, t === 'pre'));
  return inline.length ? [{ t, c: inline }] : [];
}

/** Most tables in mail are there for the layout. Only one with short texts in rows and columns stays a table. */
function tableOf(children) {
  const rows = rowsOf(children);
  const cells = rows.map((row) => row.c.filter(({ name }) => name === 'td' || name === 'th'));
  const filled = cells.map((row) => row.map(({ c }) => tidy(inlineOf(c))));
  const isData = filled.filter((row) => row.filter((cell) => cell.length).length > 1).length > 1
    && cells.flat().every((cell) => !hasBlock(cell, ['table', 'ul', 'ol'])) && filled.flat().every((cell) => textOfInline(cell).length <= 160 && !cell.some((one) => one.t === 'img'));
  if (isData) return [{ t: 'table', c: filled.filter((row) => row.some((cell) => cell.length)) }];
  return rows.flatMap((row, n) => isSigns(filled[n]) ? [{ t: 'p', c: filled[n].filter((cell) => cell.length).flatMap((cell, at) => (at ? [' ', ...cell] : cell)) }] : blocksOf(row.c.flatMap((cell) => (cell.name ? [{ name: 'div', c: cell.c.length || cell.name !== 'img' ? cell.c : [cell] }] : [cell]))));
}

const signOf = (one) => (one.t === 'img' ? one.width <= SIGN_WIDTH : one.t === 'a' && one.c.length > 0 && one.c.every((inner) => (typeof inner === 'string' ? !inner.trim() : signOf(inner))));
function isSigns(cells) {
  const all = cells.filter((cell) => cell.length);
  return all.length > 1 && all.every((cell) => cell.every((one) => (typeof one === 'string' ? !one.trim() : signOf(one))));
}

const rowsOf = (children) => children.filter(({ name }) => name).flatMap((child) => (child.name === 'tr' ? [child] : ['tbody', 'thead', 'tfoot'].includes(child.name) ? rowsOf(child.c) : [{ c: [child] }]));

/** @param {string[]} [names] */
function hasBlock({ name, c = [] }, names) {
  return c.some((child) => child.name && ((names ? names.includes(child.name) : !INLINE.has(child.name)) || hasBlock(child, names)));
}

/** @returns {Inline[]} */
function inlineOf(children, keepsSpaces = false) {
  const out = [];
  for (const child of children) {
    if (typeof child === 'string') {
      out.push(keepsSpaces ? child : child.replace(/\s+/g, ' '));
      continue;
    }
    const { name, attributes = {}, c } = child;
    if (name === 'br') out.push('\n');
    else if (name === 'img') out.push(pictureOf(attributes));
    else {
      const inner = inlineOf(c, keepsSpaces);
      const href = name === 'a' ? linkOf(attributes.href) : undefined;
      if (!INLINE.has(name)) out.push(' ', ...inner, ' ');
      else if (href && inner.some((one) => typeof one !== 'string' || one.trim())) out.push({ t: 'a', href, ...(BUTTON_RE.test(attributes.style || '') && /padding/i.test(attributes.style) ? { isButton: true } : {}), c: inner });
      else if (STYLES[name] && inner.length) out.push({ t: STYLES[name], c: inner });
      else out.push(...inner);
    }
  }
  return out;
}

/** As wide as the sender meant it, so that a sign does not fill the page. */
function widthOf({ width = '', style = '' }) {
  const size = Number.parseFloat(/(?:^|;)\s*width\s*:\s*([\d.]+)px/i.exec(style)?.[1] || (/^\s*[\d.]+(?:px)?\s*$/i.test(width) ? width : ''));
  return size > 3 && size <= MAX_WIDTH ? Math.round(size) : undefined;
}

function pictureOf({ src = '', alt = '', width, style }) {
  const cid = /^cid:(.{1,300})$/i.exec(src.trim())?.[1];
  const url = cid ? undefined : safeHttpUrl(src);
  const wide = widthOf({ width, style });
  return { t: 'img', ...(cid ? { cid } : {}), ...(url ? { src: url } : {}), ...(wide ? { width: wide } : {}), alt: cleanParagraphs(alt).slice(0, 200) };
}

/** Only to the web, or to an address. Anything else in a mail address would fill in a text the person did not write. */
function linkOf(href = '') {
  const address = /^\s*mailto:([^?\s]{3,200})/i.exec(href)?.[1];
  if (!address) return safeHttpUrl(href);
  try {
    const plain = decodeURIComponent(address);
    return /^[^\s@<>"]+@[^\s@<>"]+$/.test(plain) ? `mailto:${plain}` : undefined;
  } catch {
    return undefined;
  }
}

// Newsletters fill their preview text with invisible characters. The others can hide or turn around text.
const INVISIBLE_RE = /[­͏​‎‏⁠‪-‮⁦-⁩﻿\u0000-\u0009\u000b-\u001f\u007f-\u009f]|(?:[^\S\n]?[‌‍][^\S\n]?){2,}/g;

/** Spaces and empty lines as a reader sees them. @param {Inline[]} inline */
function tidy(inline) {
  const merged = [];
  for (const one of inline) {
    if (typeof one === 'string' && typeof merged.at(-1) === 'string') merged[merged.length - 1] += one;
    else merged.push(one);
  }
  const out = merged.map((one) => (typeof one === 'string' ? one.replace(INVISIBLE_RE, (found) => (found.length > 1 ? ' ' : '')).replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n') : one));
  if (typeof out[0] === 'string') out[0] = out[0].trimStart();
  if (typeof out.at(-1) === 'string') out[out.length - 1] = out.at(-1).trimEnd();
  const kept = out.filter((one) => one !== '');
  return kept.some((one) => (typeof one === 'string' ? one.trim() : one.t === 'img' || textOfInline(one.c).trim() || one.c.some((inner) => inner.t))) ? kept : [];
}

// ---- As text --------------------------------------------------------------------------------------

const textOfInline = (inline) => inline.map((one) => (typeof one === 'string' ? one : one.t === 'img' ? one.alt : textOfInline(one.c))).join('');

/** For the list, for search and for an AI. @param {Block[]} blocks @returns {string} */
export const blocksToText = (blocks) => cleanParagraphs(textOfBlocks(blocks));

function textOfBlocks(blocks) {
  const text = blocks.map((block) => {
    if (block.t === 'hr') return '';
    if (block.t === 'quote') return textOfBlocks(block.c).split('\n').map((line) => `> ${line}`).join('\n');
    if (block.t === 'ul' || block.t === 'ol') return block.c.map((item) => `• ${textOfBlocks(item)}`).join('\n');
    if (block.t === 'table') return block.c.map((row) => row.map(textOfInline).filter(Boolean).join(' | ')).join('\n');
    return textOfInline(block.c);
  });
  return text.filter(Boolean).join('\n\n');
}

/** Every address of a picture on the web in these blocks, so that the server only fetches what the mail has. @param {Block[]} blocks @returns {string[]} */
export const picturesOf = (blocks) => [...new Set(imagesOf(blocks).map(({ src, cid }) => src || `cid:${cid}`))];

/** The pictures themselves, in the order of the text. @param {Block[]} blocks @returns {any[]} */
export function imagesOf(blocks) {
  const found = [];
  const visit = (value) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value?.t === 'img') found.push(value);
    else if (value?.c) visit(value.c);
  };
  visit(blocks);
  return found;
}
