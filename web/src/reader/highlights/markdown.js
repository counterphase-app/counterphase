import { notesOf } from '../../places/saved/itemNotes.js';
import { isSafeExternalHref } from '../../shared/html.js';
import { savedHighlightGroups } from './groups.js';
import { highlightsOf } from './state.js';

// Saved text is literal, including text that looks like Markdown, Obsidian embeds or HTML.
function literal(text) {
  return text.replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char])
    .replace(/[\\`*_{}\[\]()#+!|~^=%$:@-]/g, '\\$&')
    .replace(/^(\s*\d+)\.(?=\s)/, '$1\\.')
    .replace(/\bwww\./gi, 'www\\.')
    .replace(/^[ \t]+/g, (indent) => indent.replace(/ /g, '&#32;').replace(/\t/g, '&#9;'));
}

const line = (text) => literal(String(text || '').replace(/\s+/g, ' ').trim());
const quote = (text) => String(text).replace(/\r\n?/g, '\n').split('\n')
  .map((row) => row ? `> ${literal(row)}` : '>').join('\n');

function originalLink(url) {
  if (!isSafeExternalHref(url)) return '';
  const href = new URL(url).href.replace(/[()]/g, (char) => char === '(' ? '%28' : '%29').replaceAll('\\', '%5C').replaceAll('&', '&amp;');
  return `[Original](<${href}>)`;
}

export function highlightsMarkdown(groups, { single = false } = {}) {
  const blocks = single ? [] : ['# Highlights and notes'];
  for (const { title, source, url, notes, highlights } of groups) {
    blocks.push(`${single ? '#' : '##'} ${line(title) || 'Untitled'}`);
    blocks.push([line(source), originalLink(url)].filter(Boolean).join(' · '));
    if (notes.length) blocks.push('**Notes**', ...notes.map(({ text }) => quote(text)));
    if (highlights.length) blocks.push('**Highlights**');
    for (const highlight of highlights) {
      blocks.push(quote(highlight.quote));
      if (highlight.note) blocks.push(`**Note on this highlight**\n\n${quote(highlight.note)}`);
    }
  }
  return `${blocks.filter(Boolean).join('\n\n')}\n`;
}

export function downloadHighlights(state, id) {
  if (!state.isServerMode || state.isReadOnly) return;
  const single = Boolean(id);
  let groups;
  if (single) {
    const item = state.items.find((one) => one.id === id) || (state.selectedItem?.id === id ? state.selectedItem : null);
    const highlights = highlightsOf(state, id);
    const notes = item ? notesOf(item).map((text) => ({ text })) : [];
    if (!notes.length && !highlights.length) return;
    const firstHl = highlights[0];
    groups = [{
      title: item?.title || firstHl?.title || 'Untitled',
      source: item?.sourceLabel || firstHl?.source || '',
      url: item?.sourceUrl || highlights.find((one) => one.url)?.url,
      notes,
      highlights,
    }];
  } else {
    const inNotes = (state.section === 'saved' && (state.libraryTab === 'notes' || state.showsHighlights))
      || (state.section === 'feed' && state.statusFilter === 'saved' && state.showsHighlights);
    if (!inNotes || state.focus.isOpen) return;
    groups = savedHighlightGroups(state);
    if (!groups.length) return;
  }

  const href = URL.createObjectURL(new Blob([highlightsMarkdown(groups, { single })], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = href;
  link.download = single ? 'counterphase-article-highlights.md' : 'counterphase-highlights.md';
  try {
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
}
