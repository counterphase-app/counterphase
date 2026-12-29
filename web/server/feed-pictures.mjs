/** Finds the picture of an entry in a feed or a page. Only its address: see modules/reading/pictures.mjs for fetching it. */
import { parseAttributes, safeHttpUrl, tagEnd } from './text.mjs';

/** Wide enough for the reader. A list gets a smaller copy of the same file. */
const WANTED_WIDTH = 1000;
const MIN_SIDE = 80;
const MAX_TAGS = 12;
export const NO_PICTURE = /\.svg(?:$|\?)|feedburner|\/(?:pixel|spacer|blank|1x1)\b|gravatar|doubleclick|\/emoji\//i;

/** @typedef {{ url?: string, width?: number, isPicture?: boolean }} Candidate */

const named = (node, ...names) => node.children.filter((child) => typeof child === 'object' && names.includes(child.name));
const number = (value) => (/^\d{1,5}(?:px)?$/.test(String(value ?? '')) ? Number.parseInt(value, 10) : 0);
const isTiny = ({ width, height }) => Boolean((width && width < MIN_SIDE) || (height && height < MIN_SIDE));

/** The smallest one that is wide enough, or the widest. Publishers often send several sizes. @param {Candidate[]} list */
function best(list, widest = false) {
  const sorted = [...list].sort((a, b) => (a.width || 0) - (b.width || 0));
  return (widest ? undefined : sorted.find(({ width }) => width >= WANTED_WIDTH)) || sorted.at(-1);
}

/**
 * @param {import('./feed-parser.mjs').XmlNode | null} node   An entry, or a whole channel
 * @param {string[]} html   Its texts, for the first picture inside
 * @param {string} base
 * @param {{ widest?: boolean, cover?: boolean }} [options]
 * @returns {string | undefined}
 */
export function pictureOf(node, html, base, { widest = false, cover = false } = {}) {
  const usable = (list) => list.filter((one) => one.url && !NO_PICTURE.test(one.url) && !isTiny(one));
  const fromTags = node ? usable(mediaPictures(node)) : [];
  const coverArt = node && itunesPicture(node);
  const found = (cover && coverArt) || best(fromTags, widest)?.url || coverArt;
  if (found) return safeHttpUrl(found, base);
  for (const text of html) {
    const picture = usable(picturesIn(text))[0];
    if (picture) return safeHttpUrl(picture.url, base);
  }
  return undefined;
}

function mediaPictures(node) {
  const places = [node, ...named(node, 'media:group'), ...named(node, 'media:content')];
  const tags = places.flatMap((place) => [
    ...named(place, 'media:content').filter(({ attrs }) => attrs.medium === 'image' || /^image\//i.test(attrs.type || '')),
    ...named(place, 'media:thumbnail'),
    ...named(place, 'enclosure').filter(({ attrs }) => /^image\//i.test(attrs.type || '')),
    ...named(place, 'link').filter(({ attrs }) => attrs.rel === 'enclosure' && /^image\//i.test(attrs.type || '')),
  ]);
  return tags.map(({ attrs }) => ({ url: attrs.url || attrs.href, width: number(attrs.width), height: number(attrs.height) }));
}

const itunesPicture = (node) => named(node, 'itunes:image').map(({ attrs }) => attrs.href).find(Boolean);

/** The `<img>` tags of untrusted HTML, in order. A linear scan. @param {string} html */
export function picturesIn(html) {
  const found = [];
  const lower = html.toLowerCase();
  for (let at = lower.indexOf('<img'); at !== -1 && found.length < MAX_TAGS; at = lower.indexOf('<img', at + 4)) {
    const end = tagEnd(html, at + 4);
    if (end === -1) break;
    const attrs = parseAttributes(html.slice(at + 4, end));
    found.push({ url: addressOf(attrs), width: number(attrs.width), height: number(attrs.height), alt: attrs.alt || '' });
  }
  return found;
}

/** Many sites put the real address elsewhere until someone scrolls. @param {Record<string, string>} attrs   Of an `<img>` or `<source>` */
export function addressOf(attrs) {
  const sizes = (attrs.srcset || attrs['data-srcset'] || '').slice(0, 20_000).split(/,\s+|,(?=https?:)/)
    .map((part) => part.trim().split(/\s+/))
    .filter(([url, size]) => url && !url.startsWith('data:') && /^\d+w$/.test(size || ''))
    .map(([url, size]) => ({ url, width: Number.parseInt(size, 10) }));
  const plain = [attrs['data-src'], attrs['data-original'], attrs['data-lazy-src'], attrs.src].find((url) => url && !url.startsWith('data:'));
  return best(sizes)?.url || plain;
}
