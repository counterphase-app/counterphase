/**
 * One piece of text as a file of its own: what "Save to notes", "Export…" and "Copy" all write, so that they are the same
 * words. The text is Markdown. Nothing here writes or fetches anything.
 */
import { withoutMarks } from './richText.js';

const MAX_NAME = 80;
const oneLine = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const quoted = (value) => JSON.stringify(oneLine(value));

/** Only an address of the web, and never one with a name or password in it. */
export function publicAddress(value) {
  try {
    const url = new URL(String(value || ''));
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

/** The day where the person is, as YYYY-MM-DD. */
export function dayOf(at) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
}

/** “Title 2026-12-22.md”: safe on every system, and never a hidden file or a path. */
export function documentFileName(title, at, extension = 'md') {
  const base = oneLine(title).replace(/[\u0000-\u001F\u007F\\/:*?"<>|#[\]^`]/g, '').replace(/^[.\s]+/, '').slice(0, MAX_NAME).replace(/[\uD800-\uDBFF]$/, '').replace(/[.\s]+$/, '');
  return `${[base || 'Untitled', dayOf(at)].filter(Boolean).join(' ')}.${extension}`;
}

/** Other programs draw HTML and pictures that stand in Markdown, and would fetch them. Here both stay words. */
export const inertMarkdown = (text) => String(text ?? '').replace(/(?<!\\)<(?=[a-z/!?])/gi, '\\<').replace(/!(?=\[)/g, '\\!');

const linkWords = (text) => oneLine(text).replace(/([\\[\]])/g, '\\$1');

/** Of a mail or a private item no address goes into a file. */
const addressOf = (item, address) => (item && item.kind !== 'mail' && !item.private ? publicAddress(address) : '');

/**
 * What Ask wrote, as Markdown. An item becomes its title, with its public address when it has one. A picture becomes a link to
 * where the publisher has it, so that opening the file loads nothing. One of a mail is left out.
 * @param {any[]} parts @param {(id: string) => any} [itemOf]
 */
export function markdownOf(parts, itemOf = () => null) {
  return (parts || []).map((part) => {
    if ('text' in part) return inertMarkdown(part.text);
    if ('picture' in part) {
      const address = part.isMail ? '' : addressOf(itemOf(part.picture), part.address);
      return address ? `[${linkWords(part.words ? `Picture: ${part.words}` : 'Picture')}](<${address}>)` : '';
    }
    if ('link' in part) return part.words ? `[${linkWords(part.words)}](<${part.link}>)` : `<${part.link}>`;
    const item = itemOf(part.item);
    const address = addressOf(item, item?.sourceUrl);
    return address ? `[${linkWords(part.title)}](<${address}>)` : inertMarkdown(oneLine(part.title));
  }).join('').replace(/\n{3,}/g, '\n\n').trim();
}

/** The same as letters only. */
export const plainOf = (parts) => withoutMarks((parts || []).map((part) => ('text' in part ? part.text
  : 'picture' in part ? '' : 'link' in part ? (part.words ? `${part.words} (${part.link})` : part.link) : oneLine(part.title))).join('')).replace(/\n{3,}/g, '\n\n').trim();

/** The whole file as plain text. The first lines say what the front matter says. */
export function documentText({ title, source = '', author = '', link = '', published, at, body }) {
  const names = [...new Set([oneLine(source), oneLine(author)].filter(Boolean))].join(', ');
  return [
    oneLine(title || 'Untitled'),
    ...(names || Number.isFinite(published) ? [[names, Number.isFinite(published) ? dayOf(published) : ''].filter(Boolean).join(', ')] : []),
    ...(publicAddress(link) ? [publicAddress(link)] : []),
    `Made with Counterphase, ${dayOf(at)}`,
    '', body.trim(), '',
  ].join('\n');
}

/** The whole file. @param {{ title: string, source?: string, author?: string, link?: string, published?: number, at: number, body: string }} about */
export function documentMarkdown({ title, source = '', author = '', link = '', published, at, body }) {
  const address = publicAddress(link);
  return [
    '---',
    `title: ${quoted(title || 'Untitled')}`,
    ...(oneLine(source) ? [`source: ${quoted(source)}`] : []),
    ...(oneLine(author) && oneLine(author) !== oneLine(source) ? [`author: ${quoted(author)}`] : []),
    ...(address ? [`link: ${quoted(address)}`] : []),
    ...(Number.isFinite(published) ? [`published: ${dayOf(published)}`] : []),
    `date: ${dayOf(at)}`,
    'made_with: "Counterphase"',
    '---',
    '',
    ...(/^#\s/.test(body.trimStart()) ? [] : [`# ${inertMarkdown(oneLine(title || 'Untitled'))}`, '']),
    body.trim(),
    '',
  ].join('\n');
}

/** What is known about the item that a text is about, for the top of its file. Of a mail its address stays out. */
export const aboutItem = (item) => (item ? {
  source: item.sourceLabel || '', author: item.author || '', link: item.kind === 'mail' ? '' : item.sourceUrl || '',
  ...(Number.isFinite(item.publishedAt) ? { published: item.publishedAt } : {}),
} : {});
