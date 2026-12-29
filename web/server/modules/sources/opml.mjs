/** The list of feeds that a feed reader exports (OPML). The file is text of somebody else: only addresses and names are taken from it. */
import { CounterphaseError } from '../../errors.mjs';
import { parseXml } from '../../feed-parser.mjs';
import { moduleForFeed } from '../../item-modules.mjs';
import { assertFetchableUrl } from '../../safe-fetch.mjs';
import { urlCarriesSecret } from '../../secrets-guard.mjs';
import { cleanLine } from '../../text.mjs';
import { escapeHtml } from '../../../src/shared/html.js';
import { feedKey } from '../../../src/shared/linkKey.js';

const MAX_CHARS = 3_000_000;
const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/**
 * Nothing is contacted here.
 * @param {unknown} text
 * @returns {{ feeds: import('../../config.mjs').FeedConfig[], refused: number }}   Whether one is a podcast shows when it is read, so most have no module yet. `refused` are addresses with a key in them, or that do not work
 */
export function readOpml(text) {
  if (typeof text !== 'string' || text.length > MAX_CHARS) throw invalid('That file can’t be read. Choose the OPML file that your feed reader exports.');
  let root;
  try {
    root = parseXml(text);
  } catch {
    root = null;
  }
  if (!isOpml(root)) throw invalid('That doesn’t look like an OPML file. Choose the file that your feed reader exports.');
  const feeds = new Map();
  let refused = 0;
  for (const attrs of outlines(root)) {
    const address = attr(attrs, 'xmlurl').trim().replace(/^feed:(\/\/)?(?=https?:)/i, '').replace(/^feed:/i, 'http:');
    if (!address) continue;
    const url = checked(address);
    if (!url) refused += 1;
    else if (!feeds.has(feedKey(url))) feeds.set(feedKey(url), { url, title: cleanLine(attr(attrs, 'title') || attr(attrs, 'text'), 200) || new URL(url).hostname, ...(moduleForFeed(url) === 'youtube' ? { module: 'youtube' } : {}) });
  }
  if (!feeds.size) throw invalid('That file doesn’t contain any feeds.');
  return { feeds: [...feeds.values()], refused };
}

/** The parser may keep the document itself around its first element. */
const isOpml = (root) => Boolean(root) && [root, ...root.children.filter((child) => typeof child === 'object').slice(0, 1)].some(({ name }) => name?.toLowerCase() === 'opml');

/** Programs write `xmlUrl` in more than one way. */
const attr = (attrs, name) => Object.entries(attrs).find(([key]) => key.toLowerCase() === name)?.[1] || '';

/** In the order of the file, folders included. */
function outlines(root) {
  const all = [];
  const waiting = [root];
  while (waiting.length) {
    const node = waiting.pop();
    if (node.name.toLowerCase() === 'outline') all.push(node.attrs);
    // One by one: a file can have more than fit in the arguments of one call.
    for (const child of node.children.toReversed()) if (typeof child === 'object') waiting.push(child);
  }
  return all;
}

function checked(address) {
  if (address.length > 2000 || urlCarriesSecret(address)) return null;
  try {
    return assertFetchableUrl(address).href;
  } catch {
    return null;
  }
}

/** Make a portable list of the person's public feed subscriptions without looking them up. */
export function writeOpml(sources) {
  const outlines = [];
  for (const { title, address, off } of sources) {
    if (off) continue;
    const url = checked(address);
    if (!url) continue;
    const name = escapeHtml(cleanLine(title, 200) || new URL(url).hostname);
    outlines.push(`    <outline type="rss" text="${name}" title="${name}" xmlUrl="${escapeHtml(url)}"/>`);
  }
  if (!outlines.length) return '';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head><title>Counterphase feeds</title></head>',
    '  <body>',
    ...outlines,
    '  </body>',
    '</opml>',
    '',
  ].join('\n');
}
