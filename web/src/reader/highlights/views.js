import { hasAi } from '../../places/ask/words.js';
import { renderNoteRoom } from './noteWindow.js';
import { escapeHtml, isSafeExternalHref } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { renderAvatar } from '../../shared/parts.js';
import { countNotes, notesOf, noteTimeLabel, renderNote } from '../../places/saved/itemNotes.js';
import { FROM_REMOVED } from '../../places/saved/own.js';
import { savedHighlightGroups } from './groups.js';
import { highlightsOf } from './state.js';

export const countHighlights = (count) => (count === 1 ? '1 highlight' : `${count} highlights`);

/** One passage. Its words go to the place in the text. */
function renderPassage(highlight, canOpen) {
  const id = escapeHtml(highlight.id);
  const words = `<q>${escapeHtml(highlight.quote)}</q>${highlight.note ? `<span class="passage-own">${escapeHtml(highlight.note)}</span>` : ''}`;
  return `
    <div class="passage is-highlight ${highlight.note ? 'is-noted' : ''}" data-key="${id}">
      ${canOpen ? `<button type="button" class="passage-words" data-action="open-highlight" data-id="${id}" title="Go to this passage">${words}</button>` : `<div class="passage-words">${words}</div>`}
      <span class="passage-tools">
        <button type="button" class="icon-btn" data-action="note-highlight" data-id="${id}" aria-label="${highlight.note ? 'Edit highlight note' : 'Add a note'}" title="${highlight.note ? 'Edit highlight note' : 'Add a note'}">${iconSvg('pencil', 15)}</button>
        <button type="button" class="icon-btn" data-action="remove-highlight" data-id="${id}" aria-label="Delete highlight" title="Delete highlight">${iconSvg('close', 15)}</button>
      </span>
    </div>`;
}

function renderDownload(scope, id = '') {
  const description = `highlight-download-${scope}`;
  const label = scope === 'saved' ? 'Export all Markdown' : 'Download Markdown';
  const text = scope === 'saved' ? 'Downloads all highlights and notes shown here as a local file.' : 'Downloads this item’s highlights and notes as a local file.';
  return `<div class="highlight-download">
    <button type="button" class="b compact" data-action="download-highlights"${id ? ` data-id="${escapeHtml(id)}"` : ''} aria-describedby="${description}">${iconSvg('download', 15)}<span>${label}</span></button>
    <p id="${description}">${text}</p>
  </div>`;
}

export function renderArticleHighlightDownload(state, item, scope = 'article') {
  if (!state.isServerMode || state.isReadOnly || item.kind === 'note' || !state.items.some(({ id }) => id === item.id)) return '';
  return notesOf(item).length || highlightsOf(state, item.id).length ? renderDownload(scope, item.id) : '';
}

/** Beside the text in Focus: the highlights, the notes, and what Focus adds after them (`more`). */
export function renderHighlightsDrawer(state, item, more = null) {
  if (!state.hasHighlightsDrawer || !state.isServerMode) return '';
  const own = highlightsOf(state, item.id);
  const notes = notesOf(item);
  return `
    <aside id="focus-highlights" class="focus-drawer" aria-label="Highlights and notes">
      <div class="focus-drawer-list">
        <h2>Highlights<span>${own.length || ''}</span></h2>
        ${own.map((one) => renderPassage(one, true)).join('') || '<p>Select a passage, then choose Highlight or press H.</p>'}
        <h2>Notes<span>${notes.length || ''}</span></h2>
        ${notes.map((note, at) => renderNote(item, note, at)).join('')}
        ${renderNoteRoom(item.id)}
        ${state.isReadOnly ? '' : `<button type="button" class="text-btn focus-add-note" data-action="add-item-note" data-id="${escapeHtml(item.id)}" title="Add a note (N)">${iconSvg('plus', 14)}<span>Add a note</span></button>`}
        ${more?.summary || ''}
      </div>
      ${more?.file || ''}
    </aside>`;
}

/** Under Saved: every passage and note, with what it is from. The newest first. */
export function renderHighlightsList(state) {
  const query = state.query.trim();
  const groups = savedHighlightGroups(state);
  if (!groups.length) {
    return `
      <div class="empty-state"><div class="empty-ic">${iconSvg('note', 22)}</div>
        <h3>${query ? 'No matching notes or highlights' : 'No notes or highlights yet'}</h3>
        <p>${query ? `No notes or highlights match "${escapeHtml(state.query)}".` : 'Select a passage to highlight it, or press N on any item to write a note. Everything appears here.'}</p>
      </div>`;
  }
  const download = state.isServerMode && !state.isReadOnly ? renderDownload('saved') : '';
  const ask = query && query.length <= 200 && hasAi(state) && !state.isReadOnly && groups.some(g => g.notes.length)
    ? `<button type="button" class="btn" data-action="ask-note-topic">${iconSvg('ask',16)} Summarise my notes on this topic</button>` : '';
  return `<div class="passages" data-library-list="notes">${ask}${download}${groups.map((group) => renderSource(state, group)).join('')}</div>`;
}

function renderSource(state, { id: itemId, item, own, title, source, url, notes, highlights }) {
  const count = [highlights.length && countHighlights(highlights.length), notes.length && countNotes(notes.length)].filter(Boolean).join(', ');
  const id = escapeHtml(itemId);
  const time = noteTimeLabel((item || own)?.noteUpdatedAt);
  const name = `<b>${escapeHtml(title)}</b><em>${escapeHtml([...new Set([source, own && FROM_REMOVED, count])].filter(Boolean).join(' · '))}</em>`;
  const exportBtn = state.isServerMode && !state.isReadOnly
    ? `<button type="button" class="b t compact passage-export" data-action="download-highlights" data-id="${id}" aria-label="Export ${escapeHtml(title)} as Markdown" title="Export Markdown">${iconSvg('download', 14)}<span>Export</span></button>` : '';
  const head = item
    ? `<div class="passages-head"><button type="button" class="passages-from" data-action="select-item" data-id="${id}">${renderAvatar(state, item, 'medium')}<span>${name}</span></button>${exportBtn}</div>`
    : `<div class="passages-head"><div class="passages-from"><span>${name}</span>${isSafeExternalHref(url) ? `<a class="btn" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${iconSvg('external', 15)}<span>Original</span></a>` : ''}</div>${exportBtn}</div>`;
  return `<section class="passages-of ${state.selectedItem?.id === itemId ? 'is-selected' : ''}" data-key="from-${id}" data-id="${id}" aria-label="${escapeHtml(title)}">${head}${highlights.map((one) => renderPassage(one, Boolean(item))).join('')}${notes.map(({ text, index }) => renderNote(item || own, text, index, true, { time, clickable: Boolean(item) })).join('')}</section>`;
}
