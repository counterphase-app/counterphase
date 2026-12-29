import { noteTimeLabel } from '../places/saved/itemNotes.js';
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { truncate } from '../shared/text.js';

const SHOWN = 5;
/** What a note without a title is called. It is no part of the note. */
const NO_TITLE = new Set(['', 'Quick note', 'Untitled note']);

/** The whole note as plain text: what the row shows and what Copy takes. A title made from the first line is not said twice. */
export function quickNoteText(note) {
  const body = String(note.body || '').trim();
  const title = String(note.title || '').trim();
  if (!body) return title || String(note.gist || '').trim();
  const first = body.split('\n').map((line) => line.replace(/^[-*#>\s]+/, '').trim()).find(Boolean) || '';
  return NO_TITLE.has(title) || first.startsWith(title.replace(/…$/, '')) ? body : `${title}\n${body}`;
}

/** A note that was only just written has no time from the server yet, so it comes first. */
const newestFirst = (a, b) => (b.writtenAt ?? Infinity) - (a.writtenAt ?? Infinity) || 0;

function renderRow(state, note) {
  const id = escapeHtml(note.id);
  const text = quickNoteText(note);
  const isOpen = state.panel.openNotes.includes(note.id);
  const isCopied = state.panel.copiedNote === note.id;
  const tool = (action, icon, label, words = '') => `<button type="button" class="quick-note-tool" data-action="${action}" data-id="${id}" aria-label="${label}" title="${label}">${iconSvg(icon, 15)}${words}</button>`;
  // The button lies over the whole row. An opened text lies over the button, so that it can be selected.
  return `<div class="quick-note-row${isOpen ? ' is-open' : ''}${isCopied ? ' is-copied' : ''}" data-key="quick-note-${id}">
<button type="button" class="quick-note-press" data-action="toggle-quick-note" data-id="${id}" aria-expanded="${isOpen}" aria-label="${escapeHtml(truncate(text.replace(/\s+/g, ' '), 120))}"></button>
<div class="quick-note-text" dir="auto">${escapeHtml(text)}</div>
<div class="quick-note-line"><span class="quick-note-time">${escapeHtml(noteTimeLabel(note.writtenAt) || note.timestampLabel || '')}</span><span class="quick-note-tools">${
  tool('copy-quick-note', isCopied ? 'check' : 'copy', isCopied ? 'Copied' : 'Copy note', isCopied ? '<span>Copied</span>' : '')}${
  tool(state.isServerMode ? 'show-saved-note' : 'open-note', 'pencil', 'Open in Notes')}${
  tool('delete-note', 'trash', 'Delete note')}</span></div></div>`;
}

/** The newest quick notes, under the field of the card. */
export function renderQuickNotes(state) {
  const notes = state.items.filter((item) => item.kind === 'note' && item.status === 'active').sort(newestFirst);
  if (!notes.length) return '';
  const all = state.isServerMode ? 'data-action="open-library" data-tab="notes"' : 'data-action="nav" data-section="note"';
  return `<div class="quick-note-list" data-key="quick-note-list">${notes.slice(0, SHOWN).map((note) => renderRow(state, note)).join('')}
<button type="button" class="quick-note-all" data-key="quick-note-all" ${all}>All notes${iconSvg('forward', 12)}</button>
<span class="sr-only" role="status" data-key="quick-note-status">${state.panel.copiedNote ? 'Copied' : ''}</span></div>`;
}

/** The older way to copy, for a browser that refuses the clipboard. The focus and what was selected stay. */
function copyFromField(text) {
  const focused = document.activeElement;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.style.cssText = 'position: fixed; top: 0; left: 0; opacity: 0;';
  document.body.append(field);
  field.select();
  let isCopied = false;
  try {
    isCopied = document.execCommand('copy');
  } catch {
    // Refused as well. The person is told.
  }
  field.remove();
  focused?.focus?.({ preventScroll: true });
  return isCopied;
}

async function copyQuickNote(store, id) {
  const note = store.getState().items.find((item) => item.id === id && item.kind === 'note');
  if (!note) return;
  const text = quickNoteText(note);
  let isCopied = true;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    isCopied = copyFromField(text);
  }
  if (isCopied) store.markQuickNoteCopied(id);
  else store.showNotice('Couldn’t copy the note. Open it to select the text and copy it yourself.');
}

export const quickNoteActions = {
  'toggle-quick-note': ({ store, id }) => store.toggleQuickNote(id),
  'copy-quick-note': ({ store, id }) => void copyQuickNote(store, id),
};

/** Cmd or Ctrl + C copies the note whose row has the focus, unless some text is selected. */
export function copyNoteWithKeys(root, store) {
  root.addEventListener('keydown', (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'c') return;
    const id = event.target.closest?.('.quick-note-row')?.querySelector('.quick-note-press').dataset.id;
    if (!id || String(window.getSelection())) return;
    event.preventDefault();
    if (!event.repeat) void copyQuickNote(store, id);
  });
}
