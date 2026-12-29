/**
 * Finds a highlighted passage in the text on the page, and the other way round. Spaces and the ends of lines do not
 * count, so that it is found in the reader and in Focus, and after a site changed the layout of an article.
 */
const BEFORE = 40;
const BLOCKS = 'p, li, h1, h2, h3, blockquote, pre, figcaption, dt, dd';

/** @returns {{ letters: string, at: { node: Text, offset: number }[] }}   Every letter with its place in the page */
function readLetters(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const at = [];
  let letters = '';
  while (walker.nextNode()) {
    const node = /** @type {Text} */ (walker.currentNode);
    for (let offset = 0; offset < node.data.length; offset += 1) {
      if (/\s/.test(node.data[offset])) continue;
      letters += node.data[offset];
      at.push({ node, offset });
    }
  }
  return { letters, at };
}

const bare = (text) => text.replace(/\s+/g, '');

/** @param {Element} root @param {{ quote: string, before: string }[]} passages @returns {(Range | null)[]} */
export function findPassages(root, passages) {
  if (!passages.length) return [];
  const { letters, at } = readLetters(root);
  return passages.map(({ quote, before }) => {
    const wanted = bare(quote);
    const ahead = bare(before);
    if (!wanted) return null;
    let start = ahead ? letters.indexOf(ahead + wanted) : -1;
    start = start >= 0 ? start + ahead.length : letters.indexOf(wanted);
    if (start < 0) return null;
    const range = document.createRange();
    range.setStart(at[start].node, at[start].offset);
    const last = at[start + wanted.length - 1];
    range.setEnd(last.node, last.offset + 1);
    return range;
  });
}

/** The words of a range as they read, with a new line for every paragraph. @param {Element} root @param {Range} range */
export function describePassage(root, range) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let quote = '';
  let lead = '';
  let block = null;
  while (walker.nextNode()) {
    const node = /** @type {Text} */ (walker.currentNode);
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : node.data.length;
    if (range.comparePoint(node, node.data.length) < 0) {
      lead = `${lead}${node.data}`.slice(-400);
      continue;
    }
    if (range.comparePoint(node, 0) > 0) break;
    if (from) lead += node.data.slice(0, from);
    const own = node.parentElement.closest(BLOCKS);
    if (quote && own !== block) quote += '\n';
    block = own;
    quote += node.data.slice(from, to).replace(/\s+/g, ' ');
  }
  return { quote: quote.replace(/ *\n */g, '\n').trim(), before: lead.replace(/\s+/g, ' ').slice(-BEFORE) };
}

/** Both together. @param {Range} a @param {Range} b */
export function joinRanges(a, b) {
  const all = a.cloneRange();
  if (b.compareBoundaryPoints(Range.START_TO_START, a) < 0) all.setStart(b.startContainer, b.startOffset);
  if (b.compareBoundaryPoints(Range.END_TO_END, a) > 0) all.setEnd(b.endContainer, b.endOffset);
  return all;
}

/** Touching at a point is not overlapping. */
export const overlap = (a, b) => a.compareBoundaryPoints(Range.END_TO_START, b) < 0 && a.compareBoundaryPoints(Range.START_TO_END, b) > 0;
