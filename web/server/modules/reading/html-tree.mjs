/**
 * Untrusted HTML as a small tree, for finding the text in it. It is only ever read here: nothing of it reaches the page
 * as HTML. One pass over the source, with limits, and without running or loading anything.
 */
import { decodeEntities, parseAttributes, tagEnd } from '../../text.mjs';

const MAX_NODES = 60_000;
const MAX_DEPTH = 200;
const EMPTY = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** What is in these is no text of the page. */
const SKIPPED = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'svg', 'math', 'textarea', 'select', 'audio', 'video', 'canvas', 'title']);
/** A new one ends the last one, because many pages leave the end away. */
const ENDS = {
  p: ['p'], li: ['li', 'p'], dt: ['dt', 'dd', 'p'], dd: ['dt', 'dd', 'p'], tr: ['tr', 'td', 'th', 'p'], td: ['td', 'th', 'p'], th: ['td', 'th', 'p'],
  ...Object.fromEntries(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'div', 'section', 'article', 'blockquote', 'figure', 'pre', 'table'].map((name) => [name, ['p']])),
};
/** Ending something never goes further out than these. */
const WALLS = new Set(['ul', 'ol', 'table', 'article', 'section', 'div', 'blockquote', 'figure', 'body', 'main']);

/** Only the pictures of a `<noscript>`: many pages keep the real address of a lazy picture there. */
const MAX_NOSCRIPT = 20_000;
function noscriptPictures(source, parent) {
  /** @type {HtmlNode} */
  const made = { name: 'noscript', attrs: {}, children: [], parent };
  const lower = source.toLowerCase();
  for (let at = lower.indexOf('<img'); at !== -1 && made.children.length < 4; at = lower.indexOf('<img', at + 4)) {
    const end = tagEnd(source, at + 4);
    if (end === -1) break;
    made.children.push({ name: 'img', attrs: parseAttributes(source.slice(at + 4, source[end - 1] === '/' ? end - 1 : end)), children: [], parent: made });
  }
  return made.children.length ? made : null;
}

/** @typedef {{ name: string, attrs: Record<string, string>, children: (HtmlNode | string)[], parent: HtmlNode | null }} HtmlNode */

/** @param {string} source @returns {HtmlNode} */
export function parseHtml(source) {
  const lower = source.toLowerCase();
  /** @type {HtmlNode} */
  const root = { name: '', attrs: {}, children: [], parent: null };
  let node = root;
  let depth = 0;
  let nodes = 0;
  let at = 0;
  const add = (text) => {
    if (text) node.children.push(decodeEntities(text));
  };
  while (at < source.length) {
    const open = source.indexOf('<', at);
    if (open === -1) {
      add(source.slice(at));
      break;
    }
    add(source.slice(at, open));
    const next = source[open + 1];
    if (next === '!' || next === '?') {
      const isComment = source.startsWith('<!--', open);
      const end = source.indexOf(isComment ? '-->' : '>', open + 2);
      if (end === -1) break;
      at = end + (isComment ? 3 : 1);
      continue;
    }
    const name = /^<\/?([a-z][a-z0-9-]{0,30})/.exec(lower.slice(open, open + 34))?.[1];
    if (!name) {
      add('&lt;');
      at = open + 1;
      continue;
    }
    const end = tagEnd(source, open + 1);
    if (end === -1) break;
    at = end + 1;
    if (next === '/') {
      let found = node;
      while (found.parent && found.name !== name) found = WALLS.has(found.name) && !WALLS.has(name) ? root : found.parent;
      if (found.parent) {
        while (node !== found) {
          node = /** @type {HtmlNode} */ (node.parent);
          depth -= 1;
        }
        node = /** @type {HtmlNode} */ (node.parent);
        depth -= 1;
      }
      continue;
    }
    const isClosed = source[end - 1] === '/';
    if (SKIPPED.has(name) && !isClosed) {
      const close = lower.indexOf(`</${name}`, at);
      if (close === -1) break;
      const closeEnd = source.indexOf('>', close);
      if (closeEnd === -1) break;
      if (name === 'title' && nodes < MAX_NODES) {
        nodes += 1;
        node.children.push({ name, attrs: {}, children: [decodeEntities(source.slice(at, Math.min(close, at + 1500)))], parent: node });
      }
      if (name === 'noscript' && nodes < MAX_NODES) {
        const kept = noscriptPictures(source.slice(at, Math.min(close, at + MAX_NOSCRIPT)), node);
        if (kept) {
          nodes += 1 + kept.children.length;
          node.children.push(kept);
        }
      }
      at = closeEnd + 1;
      continue;
    }
    if (SKIPPED.has(name)) continue;
    while (ENDS[name]?.includes(node.name) && node.parent) {
      node = node.parent;
      depth -= 1;
    }
    nodes += 1;
    if (nodes > MAX_NODES) break;
    /** @type {HtmlNode} */
    const made = { name, attrs: parseAttributes(source.slice(open + 1 + name.length, isClosed ? end - 1 : end)), children: [], parent: node };
    node.children.push(made);
    if (!EMPTY.has(name) && !isClosed && depth < MAX_DEPTH) {
      node = made;
      depth += 1;
    }
  }
  return root;
}

/** Every element below this one, in order. @param {HtmlNode} node @param {HtmlNode[]} [found] @returns {HtmlNode[]} */
export function elementsIn(node, found = []) {
  for (const child of node.children) {
    if (typeof child === 'string') continue;
    found.push(child);
    elementsIn(child, found);
  }
  return found;
}

/** @param {HtmlNode | string} node @returns {string} */
export const textIn = (node) => (typeof node === 'string' ? node : node.name === 'br' ? ' ' : node.children.map(textIn).join(''));

/**
 * How much text is in every element, how much of that is links, and whether it has other blocks in it. All at once,
 * because a page with everything inside everything would otherwise take forever.
 * @param {HtmlNode} root @param {ReadonlySet<string>} blocks   Names of elements
 * @returns {Map<HtmlNode, { length: number, links: number, hasBlock: boolean, linkCount: number }>}
 */
export function measure(root, blocks) {
  const sizes = new Map();
  const visit = (node) => {
    const size = { length: 0, links: 0, hasBlock: false, linkCount: 0 };
    for (const child of node.children) {
      if (typeof child === 'string') {
        size.length += child.replace(/\s+/g, ' ').trim().length;
        continue;
      }
      const inner = visit(child);
      size.length += inner.length;
      size.links += child.name === 'a' ? inner.length : inner.links;
      size.linkCount += inner.linkCount + (child.name === 'a' ? 1 : 0);
      size.hasBlock ||= inner.hasBlock || blocks.has(child.name);
    }
    if (node.name === 'title') size.length = 0;
    sizes.set(node, size);
    return size;
  };
  visit(root);
  return sizes;
}
