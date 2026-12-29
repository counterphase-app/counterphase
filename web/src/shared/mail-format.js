import { escapeHtml, isSafeExternalHref } from './html.js';
import { diffLines } from './textDiff.js';

export const MAIL_FONTS = ['Arial', 'Georgia', 'Verdana', 'Courier New'];
export const MAIL_SIZES = [10, 13, 16, 18, 24, 32, 48];
export const MAIL_BLOCKS = ['ul', 'ol', 'blockquote'];
export const INLINE_IMAGE = '\uFFFC';
const IMAGE_ID = /^[a-f0-9]{24,64}@inline\.counterphase$/;
const MAX_MARKS = 512;
const MAX_LINK = 2048;
const MAX_LINK_TOTAL = 24_000;

export function mailLink(value) {
  return typeof value === 'string' && value.length <= MAX_LINK && /^https?:\/\//i.test(value)
    && !/[\s\x00-\x1f\x7f\\]/u.test(value) && isSafeExternalHref(value) ? value : '';
}

/** Non-overlapping UTF-16 ranges over the plain body. Unrecognised properties never reach the renderer. */
export function mailMarks(text, input) {
  if (!Array.isArray(input)) return [];
  const marks = [];
  let previous = null;
  let remaining = MAX_LINK_TOTAL;
  const splitsCharacter = (at) => /[\uDC00-\uDFFF]/.test(text[at] || '') && /[\uD800-\uDBFF]/.test(text[at - 1] || '');
  for (const mark of input.slice(0, MAX_MARKS)) {
    const { start, end, bold, italic, underline, strike, font, size, colour, link, block, image } = mark || {};
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < (previous?.end || 0)
      || end <= start || end > text.length || splitsCharacter(start) || splitsCharacter(end)) continue;
    const url = mailLink(link);
    const next = {
      ...(MAIL_BLOCKS.includes(block) ? { block } : {}),
      ...(typeof image === 'string' && IMAGE_ID.test(image) && text.slice(start, end) === INLINE_IMAGE ? { image } : {}),
      ...(bold === true ? { bold: true } : {}),
      ...(italic === true ? { italic: true } : {}),
      ...(underline === true ? { underline: true } : {}),
      ...(strike === true ? { strike: true } : {}),
      ...(MAIL_SIZES.includes(size) ? { size } : {}),
      ...(typeof colour === 'string' && /^#[a-f0-9]{6}$/.test(colour) ? { colour } : {}),
      ...(MAIL_FONTS.includes(font) ? { font } : {}),
      ...(url && url.length <= remaining ? { link: url } : {}),
    };
    if (!Object.keys(next).length) continue;
    if (previous?.end === start && sameStyle(previous, next)) {
      previous.end = end;
      continue;
    }
    remaining -= next.link?.length || 0;
    previous = { start, end, ...next };
    marks.push(previous);
  }
  return marks;
}

export const sameStyle = (one, other) => ['bold', 'italic', 'underline', 'strike', 'font', 'size', 'colour', 'link', 'block', 'image'].every((key) => one[key] === other[key]);
export const sameMarks = (one, other) => one === other || JSON.stringify(one || []) === JSON.stringify(other || []);

/** An external text replacement keeps marks on the unchanged prefix and suffix. */
export function moveMailMarks(before, after, marks) {
  if (!marks?.length || before === after) return marks || [];
  let start = 0;
  while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++;
  let end = before.length;
  let newEnd = after.length;
  while (end > start && newEnd > start && before[end - 1] === after[newEnd - 1]) {
    end--;
    newEnd--;
  }
  const shift = newEnd - end;
  return mailMarks(after, marks.flatMap((mark) => [
    ...(mark.start < start ? [{ ...mark, end: Math.min(mark.end, start) }] : []),
    ...(mark.end > end ? [{ ...mark, start: Math.max(mark.start, end) + shift, end: mark.end + shift }] : []),
  ]));
}

/** A text written again in several places keeps the marks, and the pictures, of every word that is still there. */
export function keepMailMarks(before, after, marks) {
  if (!marks?.length || before === after) return marks || [];
  // One word on each line, so that the line diff compares words. A line break is written as a letter of its own.
  const words = (text) => (text.match(/\uFFFC|\n|[^\S\n]+|[^\s\uFFFC]+/g) || []).map((word) => (word === '\n' ? '\0' : word)).join('\n');
  const runs = [];
  let from = 0;
  let to = 0;
  for (const { type, text } of diffLines(words(before), words(after))) {
    if (type === 'same') {
      const last = runs.at(-1);
      if (last && last.from + last.length === from && last.to + last.length === to) last.length += text.length;
      else runs.push({ from, to, length: text.length });
    }
    if (type !== 'add') from += text.length;
    if (type !== 'del') to += text.length;
  }
  return mailMarks(after, runs.flatMap((run) => marks.flatMap((mark) => {
    const start = Math.max(mark.start, run.from);
    const end = Math.min(mark.end, run.from + run.length);
    return start < end ? [{ ...mark, start: start - run.from + run.to, end: end - run.from + run.to }] : [];
  })));
}

export function mailBodyHtml(text, input, { editor = false, images = [] } = {}) {
  const marks = mailMarks(text, input);
  const options = { editor, images: new Map(images.filter(({ cid }) => cid).map((file) => [file.cid, file])) };
  if (!marks.some(({ block }) => block)) return inlineHtml(text, marks, options);
  let html = '';
  let open = '';
  let previous = '';
  for (const { text: line, marks: styles, block } of bodyLines(text, marks)) {
    if (open && block !== open) { html += `</${open}>`; open = ''; }
    if (!open && block) { html += `<${block}>`; open = block; }
    const body = inlineHtml(line, styles, { ...options, inBlock: true }) || (editor ? '<br>' : '');
    if (block === 'ul' || block === 'ol') html += `<li>${body}</li>`;
    else if (block === 'blockquote') html += `<div>${body}</div>`;
    else {
      if (previous === 'plain' && !editor) html += '<br>';
      html += editor ? `<div>${body}</div>` : body;
    }
    previous = block || 'plain';
  }
  return html + (open ? `</${open}>` : '');
}

function* bodyLines(text, marks) {
  let start = 0;
  let index = 0;
  for (const line of text.split('\n')) {
    const end = start + line.length;
    while (index < marks.length && marks[index].end <= start) index++;
    const styles = [];
    for (let at = index; at < marks.length && marks[at].start < end; at++) {
      const mark = marks[at];
      styles.push({ ...mark, start: Math.max(0, mark.start - start), end: Math.min(end, mark.end) - start });
    }
    const block = marks[index]?.start <= start ? marks[index].block : styles[0]?.block;
    yield { text: line, marks: styles, block };
    start = end + 1;
  }
}

export function mailPlainText(text, input, files = []) {
  const marks = mailMarks(text, input);
  const names = new Map(files.filter(({ cid }) => cid).map(({ cid, name }) => [cid, name]));
  let number = 0;
  return Array.from(bodyLines(text, marks), ({ text: line, marks: styles, block }) => {
    let at = 0;
    let result = '';
    for (const { start, end, image } of styles) {
      if (!image) continue;
      result += line.slice(at, start) + (names.has(image) ? `[${names.get(image)}]` : '');
      at = end;
    }
    result = (result + line.slice(at)).replaceAll(INLINE_IMAGE, '');
    number = block === 'ol' ? number + 1 : 0;
    return (number ? `${number}. ` : block === 'ul' ? '- ' : block === 'blockquote' ? '> ' : '') + result;
  }).join('\n');
}

function inlineHtml(text, marks, { editor, images, inBlock }) {
  const lines = (value) => editor ? escapeHtml(value.replaceAll(INLINE_IMAGE, '')) : escapeHtml(value.replaceAll(INLINE_IMAGE, '')).replace(/\r\n?|\n/g, '<br>');
  let html = '';
  let at = 0;
  let openLink;
  for (const { start, end, bold, italic, underline, strike, font, size, colour, link, image } of marks) {
    if (start !== at || openLink !== link) {
      if (openLink) html += '</a>';
      html += lines(text.slice(at, start));
      if (link) html += `<a href="${escapeHtml(link)}"${editor ? ' tabindex="-1"' : ''}>`;
      openLink = link;
    }
    let span = lines(text.slice(start, end));
    if (bold) span = `<strong>${span}</strong>`;
    if (italic) span = `<em>${span}</em>`;
    if (underline) span = `<u>${span}</u>`;
    if (strike) span = `<s>${span}</s>`;
    const style = [font && `font-family: ${font}`, size && `font-size: ${size}px`, colour && `color: ${colour}`].filter(Boolean).join('; ');
    if (style) span = `<span style="${style}">${span}</span>`;
    if (image) {
      const file = images.get(image);
      const name = escapeHtml(file?.name || '');
      if (editor) span = file
        ? `<img data-compose-image="${image}" alt="${name}" contenteditable="false">`
        : `<span hidden data-compose-image="${image}" contenteditable="false"></span>`;
      else span = file ? `<img src="cid:${image}" alt="${name}">` : '';
    }
    html += span;
    at = end;
  }
  if (openLink) html += '</a>';
  return html + lines(text.slice(at)) + (editor && !inBlock && text.endsWith('\n') ? '<br>' : '');
}
