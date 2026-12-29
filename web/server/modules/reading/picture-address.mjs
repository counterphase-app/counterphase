/**
 * Which address a picture in an article really has. Many pages first put a stand-in in `src` and keep the address in a
 * `data-` attribute, in `srcset`, in the `<source>` of a `<picture>` or in a `<noscript>` copy until someone scrolls.
 */
import { sameImageUrl } from '../../../src/shared/imageIdentity.js';
import { NO_PICTURE } from '../../feed-pictures.mjs';
import { safeHttpUrl } from '../../text.mjs';
import { srcsetCandidates } from '../mail/html-document.mjs';
import { elementsIn } from './html-tree.mjs';

/** Wide enough for any reading pane. Wider files are mostly over the size limit of one picture. */
const MAX_WIDTH = 1600;
/** A set whose widest usable file is narrower than this has only small copies. */
const MIN_WIDTH = 480;
const LAZY = ['data-src', 'data-lazy-src', 'data-original', 'data-lazy'];
const LAZY_SETS = ['data-srcset', 'data-lazy-srcset'];
const STAND_IN = /(?:^|[/_-])(?:placeholder|spacer|blank|transparent|1x1)(?:[._-]?\d+x\d+)?\.(?:gif|png|svg|webp|avif|jpe?g)$/i;
const NOT_DRAWN_TYPE = /svg|jxl|hei[cf]|tiff/i;

const read = (value, base) => {
  const address = /^\s*data:/i.test(value || '') ? undefined : safeHttpUrl(value, base);
  return address && !STAND_IN.test(new URL(address).pathname) ? address : undefined;
};

/** The widest file up to `MAX_WIDTH`. @returns {{ address: string, isSmall: boolean } | undefined} */
function fromSet(value, base) {
  const files = srcsetCandidates(String(value || '').slice(0, 20_000))
    .map(({ url, width, density }) => ({ address: read(url, base), size: width ?? (density || 1), limit: width ? MAX_WIDTH : 2, isWidth: Boolean(width) }))
    .filter(({ address }) => address).sort((a, b) => a.size - b.size);
  if (!files.length) return undefined;
  const fits = files.filter(({ size, limit }) => size <= limit).at(-1);
  const next = files.find(({ size, limit }) => size > limit);
  const isSmall = Boolean(fits?.isWidth && fits.size < MIN_WIDTH);
  return { address: (isSmall && next ? next : fits || next).address, isSmall: isSmall || !fits };
}

/** Of one `<img>`, by its own attributes. What was kept for later comes before what is there now. */
function ownAddress(attrs, base) {
  const later = LAZY.map((name) => read(attrs[name], base)).find(Boolean);
  const laterSet = LAZY_SETS.map((name) => fromSet(attrs[name], base)).find(Boolean);
  // With a lazy address, `srcset` is often only a small blurred copy.
  const set = laterSet || (later ? undefined : fromSet(attrs.srcset, base));
  const plain = later || read(attrs.src, base);
  return set && !(set.isSmall && plain) ? set.address : plain;
}

const isLazy = ({ attrs }) => [...LAZY, ...LAZY_SETS].some((name) => attrs[name]);

function fromSources(picture, base) {
  const sources = elementsIn(picture).filter(({ name, attrs }) => name === 'source' && !NOT_DRAWN_TYPE.test(attrs.type || ''));
  // A source for narrow screens is often another crop.
  const sorted = [...sources.filter(({ attrs }) => !/max-width/i.test(attrs.media || '')), ...sources.filter(({ attrs }) => /max-width/i.test(attrs.media || ''))];
  return sorted.map(({ attrs }) => [...LAZY_SETS, 'srcset'].map((name) => fromSet(attrs[name], base)).find(Boolean)?.address).find(Boolean);
}

/** What a `<picture>` has besides its `<img>`. Read once. */
const inPictures = new WeakMap();
function partsOf(picture, base) {
  if (!picture) return { copies: [] };
  let parts = inPictures.get(picture);
  if (!parts) {
    parts = { source: fromSources(picture, base), copies: elementsIn(picture).filter(({ name }) => name === 'noscript').slice(0, 2) };
    inPictures.set(picture, parts);
  }
  return parts;
}

/** The elements right before and after, without the space between them. */
const rows = new WeakMap();
function beside(node) {
  if (!node.parent) return [];
  // Once for all children: a page can have very many side by side.
  let row = rows.get(node.parent);
  if (!row) {
    const all = node.parent.children.filter((one) => typeof one !== 'string' || one.trim());
    rows.set(node.parent, row = { all, at: new Map(all.map((one, n) => [one, n])) });
  }
  const { all } = row;
  const at = row.at.get(node);
  return [all[at + 1], all[at - 1]].filter((one) => one && typeof one !== 'string');
}

export const isInNoscript = (node) => node.parent?.name === 'noscript';

const pixels = (value) => (/^\d{1,5}(?:px)?$/.test(value || '') ? Number.parseInt(value, 10) : 0);

/**
 * @param {import('./html-tree.mjs').HtmlNode} node   An `<img>` or a `<picture>`
 * @param {string} base
 * @returns {{ address: string, attrs: Record<string, string>, ratio?: number } | null}   `ratio` is width by height, as the page says it
 */
export function pictureIn(node, base) {
  const picture = node.name === 'picture' ? node : node.parent?.name === 'picture' ? node.parent : null;
  const img = node.name === 'img' ? node : elementsIn(node).find((one) => one.name === 'img' && !isInNoscript(one));
  const attrs = img?.attrs || {};
  const own = img && ownAddress(attrs, base);
  // A copy for browsers without scripts names the real file. Beside an ordinary picture it can be something else, such as a pixel.
  const parts = partsOf(picture, base);
  const copies = isInNoscript(node) ? [] : [...parts.copies, ...[img, picture].flatMap((one) => (one ? beside(one) : []))]
    .filter(({ name }) => name === 'noscript').flatMap(({ children }) => children)
    .map((copy) => ({ copy, address: ownAddress(copy.attrs, base) })).filter(({ address }) => address && !NO_PICTURE.test(address));
  const same = own && !isLazy(img) && !attrs.srcset ? copies.find(({ address }) => sameImageUrl(own, address)) : undefined;
  const address = same?.address || own || parts.source || copies[0]?.address;
  if (!address) return null;
  const from = !own && !parts.source && address === copies[0]?.address ? { ...attrs, ...copies[0].copy.attrs } : attrs;
  const [width, height] = [pixels(from.width), pixels(from.height)];
  return { address, attrs: from, ...(width && height ? { ratio: Math.round(Math.min(4, Math.max(0.4, width / height)) * 1000) / 1000 } : {}) };
}

/** Whether the picture before or after a `<noscript>` already stands for what is in it. */
export const isCopy = (noscript, base) => noscript.parent?.name === 'picture'
  || beside(noscript).some((one) => (one.name === 'img' || one.name === 'picture') && pictureIn(one, base));
