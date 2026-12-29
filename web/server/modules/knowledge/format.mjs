/** Safe filename and non-destructive Markdown formatting for knowledge base saves. */
import crypto from 'node:crypto';

const HEADINGS = { summary: '## Summary', highlights: '## Highlights', notes: '## Notes', article: '## Article text' };
const PLACEHOLDERS = { summary: '_Summary pending…_', highlights: '_No highlights yet._', notes: '_No notes yet._' };
/** Where the front matter keeps what a section was when Counterphase last wrote it. */
const PROPERTY = (key) => `counterphase_${key}`;
/** A section that the person changed: nothing matches it, so it is left as it is. */
const EDITED = 'edited';

/** Safe, stable Markdown filename for an item (never contains separators, traversal or leading dots). */
export function safeFileName(item) {
  const raw = String(item?.title || 'Untitled')
    .replace(/[\r\n\t\0]/g, ' ')
    .replace(/[\\/:*?"<>|#[\]^`]/g, '')
    .replace(/^\.+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  const base = raw || 'Untitled';
  const suffix = crypto.createHash('sha256').update(String(item?.id || base)).digest('hex').slice(0, 6);
  return `${base} (${suffix}).md`;
}

const yamlString = (value) => JSON.stringify(String(value || '').replace(/[\r\n]+/g, ' ').trim());

function safeHttpUrl(value) {
  try {
    const u = new URL(String(value || ''));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
  } catch {
    return '';
  }
}

function isoDate(item) {
  const ms = Number.isFinite(item?.publishedAt) ? item.publishedAt : Date.now();
  return new Date(ms).toISOString().slice(0, 10);
}

function tagsOf(item) {
  const raw = [item?.kind, item?.topic, ...(Array.isArray(item?.tags) ? item.tags : [])]
    .filter((t) => typeof t === 'string' && t.trim())
    .map((t) => t.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, ''))
    .filter(Boolean);
  return [...new Set(raw)];
}

/** A kept passage's words: `quote` as the reading store keeps them (`text` in files written before). */
const highlightText = (h) => String(h?.quote ?? h?.text ?? '').trim();

/** What each section holds. An empty one says so. */
function sectionTexts({ summary = '', highlights = [], note = '', article = '' }) {
  const list = Array.isArray(highlights) ? highlights.filter((h) => highlightText(h)) : [];
  return {
    summary: tidy(summary) || PLACEHOLDERS.summary,
    highlights: list.length
      ? tidy(list.map((h) => `> ${highlightText(h).replace(/\n/g, '\n> ')}${h.note ? `\n\n- Note: ${String(h.note).trim()}` : ''}`).join('\n\n'))
      : PLACEHOLDERS.highlights,
    notes: tidy(note) || PLACEHOLDERS.notes,
    // Only where the whole article is here: a note without it has no section for it.
    article: tidy(article),
  };
}

/** As a text is compared: an editor's line ends and trailing spaces are no change. */
const tidy = (text) => String(text || '').replace(/\r\n?/g, '\n').split('\n').map((line) => line.trimEnd()).join('\n').trim();
const hashText = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
const fingerprint = (text) => `${hashText(tidy(text))}:${tidy(text).split('\n').length}`;

/** Renders a fresh Markdown document for an item. */
export function renderKnowledgeMarkdown({ item, summary = '', highlights = [], note = '', article = '' }) {
  const title = String(item?.title || 'Untitled').replace(/[\r\n]+/g, ' ').trim();
  const source = String(item?.sourceLabel || item?.author || '').replace(/[\r\n]+/g, ' ').trim();
  const link = safeHttpUrl(item?.sourceUrl || item?.url);
  const date = isoDate(item);
  const tags = tagsOf(item);
  const texts = sectionTexts({ summary, highlights, note, article });
  const keys = Object.keys(HEADINGS).filter((key) => texts[key]);

  const fm = [
    '---',
    `title: ${yamlString(title)}`,
    ...(source ? [`source: ${yamlString(source)}`] : []),
    ...(link ? [`link: ${yamlString(link)}`] : []),
    `date: ${date}`,
    ...(tags.length ? [`tags: [${tags.map(yamlString).join(', ')}]`] : []),
    `counterphase_id: ${yamlString(item?.id || '')}`,
    ...keys.map((key) => `${PROPERTY(key)}: ${yamlString(fingerprint(texts[key]))}`),
    '---',
  ].join('\n');

  return [
    fm,
    '',
    `# ${title}`,
    '',
    ...(source || link ? [[source, link ? `[Original](${link})` : ''].filter(Boolean).join(' · '), ''] : []),
    ...keys.flatMap((key) => [HEADINGS[key], texts[key], '']),
  ].join('\n');
}

const frontMatter = (lines) => {
  const end = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
  return end > 0 ? end : 0;
};

/** A property of the front matter, quoted or not (editors rewrite the quotes). */
function propertyOf(lines, name) {
  const line = lines.slice(1, frontMatter(lines)).find((one) => one.startsWith(`${name}:`));
  return line ? line.slice(name.length + 1).trim().replace(/^(["'])(.*)\1$/, '$2') : '';
}

/** Whether this note was written for this item. */
export const isNoteOf = (text, id) => propertyOf(String(text).split(/\r?\n/), 'counterphase_id') === String(id);

function setProperty(lines, name, value) {
  const end = frontMatter(lines);
  if (!end) return;
  const at = lines.findIndex((one, index) => index > 0 && index < end && one.startsWith(`${name}:`));
  if (at > 0) lines[at] = `${name}: ${yamlString(value)}`;
  else lines.splice(end, 0, `${name}: ${yamlString(value)}`);
}

/** Every place under this heading where a text could start. */
function startsUnder(lines, heading) {
  return lines.flatMap((line, index) => {
    if (line.trimEnd() !== heading) return [];
    let start = index + 1;
    while (start < lines.length && !lines[start].trim()) start += 1;
    return [start];
  });
}

/**
 * A note from before, with markers around each section: the markers go. The section takes the new text only where nothing
 * of the person's can go with it. The older way also recorded a text that held the person's words and the app's, so a
 * matching record is not enough: it must be one paragraph, or every paragraph of it must still be in the new text.
 */
function replaceMarked(lines, key, next, lastHash) {
  const start = lines.findIndex((line) => line.trim() === `<!-- counterphase:${key}:start -->`);
  const end = lines.findIndex((line, index) => index > start && line.trim() === `<!-- counterphase:${key}:end -->`);
  if (start < 0 || end < 0) return null;
  const inner = lines.slice(start + 1, end).join('\n');
  const current = tidy(inner);
  const paragraphs = current.split(/\n{2,}/);
  const isSame = next !== null && current === next;
  const isOurs = current === PLACEHOLDERS[key] || (Boolean(lastHash) && hashText(inner) === lastHash
    && (paragraphs.length === 1 || (next !== null && paragraphs.every((one) => next.split(/\n{2,}/).includes(one)))));
  const isReplaced = next !== null && isOurs;
  lines.splice(start, end - start + 1, ...(isReplaced ? next.split('\n') : lines.slice(start + 1, end)));
  if (isReplaced || isSame) return { print: fingerprint(next), kept: false };
  if (isOurs) return { print: fingerprint(current), kept: false };
  return { print: EDITED, kept: true };
}

/**
 * Updates a note that was saved before, and never loses what the person wrote. A section takes new text only while it is
 * still what Counterphase last wrote there (its fingerprint in the front matter) or the empty placeholder. Text outside
 * those lines stays untouched. A section the person changed or removed is left alone, and `keptEdits` says so.
 */
export function mergeKnowledgeMarkdown(existing, content, lastHashes = {}) {
  const eol = String(existing).includes('\r\n') ? '\r\n' : '\n';
  const lines = String(existing || '').split(/\r?\n/);
  const texts = sectionTexts(content);
  let keptEdits = false;

  for (const key of Object.keys(HEADINGS)) {
    // Without new material a section stays as it is.
    const next = !texts[key] || texts[key] === PLACEHOLDERS[key] ? null : texts[key];
    const marked = replaceMarked(lines, key, next, lastHashes[key]);
    if (marked) {
      setProperty(lines, PROPERTY(key), marked.print);
      keptEdits ||= marked.kept;
      continue;
    }
    const written = propertyOf(lines, PROPERTY(key));
    const [hash, length] = written.split(':');
    const starts = startsUnder(lines, HEADINGS[key]);
    const count = Number(length) || 0;
    const ours = starts.find((start) => count && hashText(tidy(lines.slice(start, start + count).join('\n'))) === hash);
    const empty = starts.find((start) => lines[start]?.trim() === PLACEHOLDERS[key]);
    const at = ours ?? empty;
    if (at !== undefined) {
      if (next === null) continue;
      lines.splice(at, ours === undefined ? 1 : count, ...next.split('\n'));
      setProperty(lines, PROPERTY(key), fingerprint(next));
    } else if (next !== null && starts.some((start) => tidy(lines.slice(start, start + next.split('\n').length).join('\n')) === next)) {
      setProperty(lines, PROPERTY(key), fingerprint(next));
    } else if (written || starts.length) {
      keptEdits = true;
    } else if (next !== null && !lines.join('\n').includes(next)) {
      while (lines.length && !lines.at(-1).trim()) lines.pop();
      lines.push('', HEADINGS[key], ...next.split('\n'), '');
      setProperty(lines, PROPERTY(key), fingerprint(next));
    }
  }

  return { content: lines.join(eol), keptEdits };
}
