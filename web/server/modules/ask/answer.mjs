/**
 * An answer is text with a few marks (shared/richText.js draws them), and this is the only way out of it. A link can be pressed only when an item that the agent was
 * given has exactly that link. Every other address is left out, so that nothing the agent knows can travel in one.
 *
 * A picture is one that the item has itself and that the agent was told of by a name, never by an address.
 *
 * @typedef {{ text: string } | { item: string, title: string } | { link: string, item: string, isMail?: true, words?: string } | Picture} Part
 * @typedef {{ picture: string, part?: number | string, words?: string, address?: string, isMail?: true }} Picture   `picture` is the item, `part`
 *   the place of the picture in it (without it: the lead picture), `address` where a public one stands, for a file of the person's own
 * @typedef {Map<string, { item: string, isMail: boolean, isOwn?: boolean }>} Links   `isOwn` is the address of the item itself
 */
import { cleanLine, cleanParagraphs } from '../../text.mjs';

export const LEFT_OUT = '(a link was left out)';
const MAX_ANSWER = 20_000;
/** Out of the text of one item, in one answer. Somebody can put a row of addresses in a mail, so that the choice between them
 *  tells the sender something. With two there is next to nothing to say. */
const MAX_FROM_TEXT = 2;
export const MAX_PICTURES = 3;
/** Characters that this file uses itself, to keep the place of something in the text. */
const HOLDERS_RE = /[\uE000-\uE00F]/g;
const HOLD_RE = /\uE003(\d+)\uE004/;
const PICTURE_RE = /\[{1,2}picture:\s*(i\d{1,5}(?::\d{1,2})?)\]{1,2}/gi;
const NAMED_RE = /(?<!!)\[([^\]\n]{1,300})\]\(\s*<?([^)\s>]+)>?[^)\n]*\)/g;
const INVISIBLE_RE = /[\u00AD\u200B\u2060-\u2064\u{E0000}-\u{E007F}]/gu;
// Also an address without its beginning, as long as it has a path: that is where something could be added.
const ADDRESS_RE = /(?:\b[a-z][a-z0-9+.-]{1,20}:\/\/|\bwww\.)[^\s<>"'`()[\]{}]+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?[/?#][^\s<>"'`()[\]{}]*/giu;
const END_RE = /[.,;:!?…]+$/u;
const REF_RE = /\[{1,2}(i\d{1,5}(?:\s*,\s*i\d{1,5})*)\]{1,2}|\b(i\d{1,5})\b/g;

const visible = (text) => String(text ?? '').replace(INVISIBLE_RE, '');
export const line = (value, max) => cleanLine(visible(value), max);
export const paragraphs = (value) => cleanParagraphs(visible(value));

/** @param {string} text @returns {string[]} */
export const addressesIn = (text) => [...String(text || '').matchAll(ADDRESS_RE)].map(([address]) => address.replace(END_RE, ''));

/** Every link of these items, also those in their text. @param {any[]} items @returns {Links} */
export function linksOf(items) {
  const links = new Map();
  for (const { id, kind, sourceUrl, body, gist } of items) {
    for (const address of [sourceUrl, ...addressesIn(body), ...addressesIn(gist)]) if (/^https?:\/\//i.test(address || '') && !links.has(address)) links.set(address, { item: id, isMail: kind === 'mail', ...(address === sourceUrl ? { isOwn: true } : {}) });
  }
  return links;
}

/** Without the marks that Counterphase does not draw. A picture with an address becomes its words. */
const withoutOtherMarks = (text) => text
  .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/^```\w*$/gm, '').replace(/`([^`\n]+)`/g, '$1')
  .replace(/^(\s*)[*•]\s+/gm, '$1- ');

/** Marks are not seen on the page, so an address must not hide behind some that stand inside it. */
const withoutSplitAddresses = (text, links) => text.replace(/\S*[*_]\S*/g, (word) => {
  if (!/[*_]/.test(word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))) return word;
  if (addressesIn(word).some((address) => links.has(address))) return word;
  const bare = word.replace(/[*_]+/g, '');
  return addressesIn(bare).length ? bare : word;
});

/** @param {string} text   While it arrives, the end can be half a link or half a name of an item */
export function withoutHalf(text) {
  const tail = /(?:\[{1,2}[^\]\s]{0,24}|\bi\d{0,5}|!?\[[^\]\n]{0,200}(?:\]\([^)\n]{0,2000})?|\S*[/:.]\S*)$/u.exec(text);
  const whole = tail ? text.slice(0, tail.index) : text;
  // Bold that has begun and not ended yet is written plainly until it ends.
  const last = whole.slice(whole.lastIndexOf('\n') + 1);
  return (last.match(/\*\*/g) || []).length % 2 ? whole.slice(0, whole.length - last.length) + last.replace(/\*\*(?!.*\*\*)/, '') : whole;
}

/**
 * @param {string} answer
 * @param {{ find: (ref: string) => { id: string, title: string } | null, links: Links, shown?: Map<string, Set<string>>, pictures?: Map<string, Picture>, drawn?: Set<string> }} known   `pictures` has those that the
 *   agent was told of, by name, and `drawn` those that stand in this answer already. `shown` counts the
 *   links over several texts of one answer, so that more texts never show more of them
 * @returns {Part[]}
 */
export function readAnswer(answer, { find, links, shown: fromText = new Map(), pictures = new Map(), drawn = new Set() }) {
  /** @type {Part[]} */
  const parts = [];
  const say = (text) => {
    const last = parts.at(-1);
    if (last && 'text' in last) last.text += text;
    else if (text) parts.push({ text });
  };
  const withItems = (text) => {
    let from = 0;
    for (const found of text.matchAll(REF_RE)) {
      const refs = (found[1] || found[2]).split(/\s*,\s*/);
      const items = refs.map(find);
      // A word such as “i5” that is no item stays as it is.
      if (!found[1] && !items[0]) continue;
      say(text.slice(from, found.index));
      items.forEach((item, index) => {
        if (index) say(', ');
        if (item) parts.push({ item: item.id, title: item.title });
        else say('an item that is no longer here');
      });
      from = found.index + found[0].length;
    }
    say(text.slice(from));
  };
  /** The same link twice says nothing more. */
  const mayShow = (address, { item, isOwn }) => {
    if (isOwn) return true;
    const shown = fromText.get(item) || new Set();
    fromText.set(item, shown);
    if (shown.size < MAX_FROM_TEXT) shown.add(address);
    return shown.has(address);
  };
  const withLinks = (text) => {
    let from = 0;
    for (const found of text.matchAll(ADDRESS_RE)) {
      let address = found[0].replace(END_RE, '');
      // The end of bold or italic words is no part of an address, unless an item has it so.
      if (!links.has(address)) address = address.replace(/[*_]+$/, '').replace(END_RE, '');
      withItems(text.slice(from, found.index));
      const known = links.get(address);
      if (known && mayShow(address, known)) parts.push({ link: address, item: known.item, ...(known.isMail ? { isMail: /** @type {const} */ (true) } : {}) });
      else say(LEFT_OUT);
      from = found.index + address.length;
    }
    withItems(text.slice(from));
  };
  /** @type {Part[]} */
  const held = [];
  const hold = (part) => `\uE003${held.push(part) - 1}\uE004`;
  const text = withoutSplitAddresses(withoutOtherMarks(paragraphs(answer).slice(0, MAX_ANSWER).replace(HOLDERS_RE, ''))
    .replace(PICTURE_RE, (_all, name) => {
      const own = name.toLowerCase().replace(/:1$/, '');
      const picture = pictures.get(own);
      if (!picture || drawn.has(own) || drawn.size >= MAX_PICTURES) return '';
      drawn.add(own);
      return hold(picture);
    })
    .replace(NAMED_RE, (_all, words, address) => {
      const known = links.get(address);
      // Only the address of an item itself gets other words, and the page shows its site beside them. Every other one is written out, if it may be shown.
      if (known?.isOwn && !known.isMail && !addressesIn(words).length && !words.match(REF_RE)) return hold({ link: address, item: known.item, words: words.replace(/[*_]+/g, '').trim() || address });
      return words === address ? address : `${words} ${address}`;
    }), links);
  text.split(HOLD_RE).forEach((piece, n) => {
    if (n % 2) parts.push(held[Number(piece)]);
    else withLinks(piece);
  });
  return parts;
}

/** The items that an answer names. @param {string} answer @returns {string[]} */
export const refsIn = (answer) => [...new Set([...String(answer).matchAll(REF_RE)].flatMap((found) => (found[1] || found[2]).split(/\s*,\s*/)))];
