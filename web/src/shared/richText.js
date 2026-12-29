/**
 * The few marks that a text by the AI may have, drawn by Counterphase itself: two levels of headings, bold, italic, lists,
 * quotations and paragraphs. The text is escaped first, so HTML, tables and code in it stay the characters they are. A link,
 * an item and a picture are never read from the text: they come as parts of their own, and stand in for a private character
 * until everything around them is drawn, so that no mark can reach inside them.
 */
import { escapeHtml } from './html.js';

const HOLD = /\uE000(\d+)\uE001/g;
const ONLY_HOLD = /^\s*(?:\uE000\d+\uE001\s*)+$/;
const HOLDERS = /[\uE000-\uE00F]/g;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/;
const QUOTE = /^\s{0,3}(?:>|&gt;)\s?(.*)$/;
const LIST = /^\s*(?:[-•*+]|(\d{1,3})[.)])\s+/;

/** Pairs only, and never across a tag: what has no other half stays as it was written. */
const MARKS = [
  [/\*\*\*(?=\S)([^\n]+?)(?<=\S)\*\*\*/g, 'strong', 'em'],
  [/\*\*(?=\S)([^\n]+?)(?<=\S)\*\*(?!\*)/g, 'strong'],
  [/(?<!\w)__(?=\S)([^\n]+?)(?<=\S)__(?!\w)/g, 'strong'],
  [/(?<![\w*])\*(?=[^\s*])([^\n*]+?)(?<=\S)\*(?![\w*])/g, 'em'],
  [/(?<![\w_])_(?=[^\s_])([^\n_]+?)(?<=\S)_(?![\w_])/g, 'em'],
];

function inline(text, from = 0) {
  for (let n = from; n < MARKS.length; n += 1) {
    const [form, ...tags] = MARKS[n];
    const found = [...text.matchAll(form)];
    if (!found.length) continue;
    let html = '';
    let at = 0;
    for (const match of found) {
      html += inline(text.slice(at, match.index), n + 1) + tags.map((tag) => `<${tag}>`).join('') + inline(match[1], n + 1) + [...tags].reverse().map((tag) => `</${tag}>`).join('');
      at = match.index + match[0].length;
    }
    return html + inline(text.slice(at), n + 1);
  }
  return text;
}

/**
 * @param {any[]} parts   `{ text }`, or anything that `draw` knows. `draw` answers HTML that is safe as it is
 * @param {{ draw?: (part: any) => string, level?: number }} [options]   `level` is that of the larger heading
 */
export function renderRich(parts, { draw = () => '', level = 4 } = {}) {
  const held = [];
  const text = (parts || []).map((part) => ('text' in part ? escapeHtml(String(part.text).replace(HOLDERS, '')) : `\uE000${held.push(draw(part)) - 1}\uE001`)).join('');
  const blocks = [];
  for (const row of text.split('\n')) {
    const last = blocks.at(-1);
    if (!row.trim()) {
      if (last && last.tag !== 'ul' && last.tag !== 'ol') last.isClosed = true;
      continue;
    }
    const heading = HEADING.exec(row);
    if (heading) {
      const isLarge = heading[1].length < 3;
      blocks.push({ tag: `h${isLarge ? level : level + 1}`, rows: [inline(heading[2])], isClosed: true });
      continue;
    }
    const quote = QUOTE.exec(row);
    if (quote) {
      if (last?.tag === 'blockquote' && !last.isClosed) last.rows.push(inline(quote[1]));
      else blocks.push({ tag: 'blockquote', rows: [inline(quote[1])] });
      continue;
    }
    const mark = LIST.exec(row);
    if (mark) {
      const tag = mark[1] ? 'ol' : 'ul';
      const item = `<li>${inline(row.slice(mark[0].length))}</li>`;
      if (last?.tag === tag) last.rows.push(item);
      else blocks.push({ tag, rows: [item], start: Number(mark[1]) });
      continue;
    }
    // A picture stands by itself, not in a paragraph.
    if (ONLY_HOLD.test(row) && row.match(HOLD).every((one) => held[Number(one.slice(1, -1))].startsWith('<figure'))) blocks.push({ tag: '', rows: [row.trim()], isClosed: true });
    else if (last?.tag === 'p' && !last.isClosed) last.rows.push(inline(row));
    else blocks.push({ tag: 'p', rows: [inline(row)] });
  }
  return blocks.map(({ tag, rows, start }) => (!tag ? rows.join('')
    : tag === 'ul' || tag === 'ol' ? `<${tag}${start > 1 ? ` start="${start}"` : ''}>${rows.join('')}</${tag}>`
      : `<${tag}>${rows.join('<br>')}</${tag}>`)).join('').replace(HOLD, (_whole, n) => held[Number(n)] ?? '');
}

const TAGS = /<\/?(?:strong|em)>/g;
/** The same text without its marks, for a place that shows letters only. Lists keep their dash or number. */
export const withoutMarks = (text) => String(text ?? '').split('\n').map((row) => {
  const words = row.replace(HEADING, '$2').replace(/^\s{0,3}>\s?/, '');
  const mark = LIST.exec(words)?.[0] || '';
  return mark.replace(/[•*+]/, '-') + inline(words.slice(mark.length).replace(/</g, '\uE002')).replace(TAGS, '').replace(/\uE002/g, '<');
}).join('\n');
