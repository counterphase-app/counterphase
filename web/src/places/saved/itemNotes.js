/**
 * What the person wrote on an item. There can be several notes, with an empty line between them in the one text that the
 * server, the phone and the agent know as the note of that item.
 */
import { playableOf } from '../../player/playable.js';
import { renderNoteRoom } from '../../reader/highlights/noteWindow.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';

/** @returns {string[]} */
export const notesOf = (item) => String(item?.userNote || '').split(/\n[^\S\n]*\n\s*/).map((note) => note.trim()).filter(Boolean);
/** One note has no empty lines, or it would be two. */
export const oneNote = (text) => notesOf({ userNote: text }).join('\n');
export const joinNotes = (notes) => notes.map(oneNote).filter(Boolean).join('\n\n');
export const countNotes = (count) => (count === 1 ? '1 note' : `${count} notes`);

/** Short readable time for when a note was written or last updated. */
export function noteTimeLabel(at, now = Date.now()) {
  if (!Number.isFinite(at) || at <= 0) return '';
  const diff = Math.max(0, now - at);
  if (diff < 60_000) return 'Just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  const date = new Date(at);
  const current = new Date(now);
  if (date.toDateString() === current.toDateString()) {
    return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }
  const sameYear = date.getFullYear() === current.getFullYear();
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** Small inline indicator with count for list rows and cards. */
export function renderNoteMark(item) {
  const count = notesOf(item).length;
  if (!count) return '';
  const label = countNotes(count);
  return `<span class="item-note-mark" title="${label}" aria-label="${label}">${iconSvg('note', 12)}<span>${count}</span></span>`;
}

export function renderNote(item, note, at, canChange = true, { time = '', clickable = false } = {}) {
  const id = escapeHtml(item.id);
  const stamp = /^\[((?:\d{1,3}:)?\d{1,2}:[0-5]\d)\]\s+/.exec(note);
  const sec = stamp?.[1].split(':').reduce((total, n) => total * 60 + Number(n), 0);
  const jump = stamp && canChange && playableOf(item, { isServerMode: true }) && (!item.durationSec || sec <= item.durationSec);
  const act = (action, icon, label) => `<button type="button" class="icon-btn" data-action="${action}" data-id="${id}" data-at="${at}" aria-label="${label}" title="${label}">${iconSvg(icon, 15)}</button>`;
  const words = jump
    ? `<div class="passage-words"><button type="button" class="text-btn" data-action="pod-seek" data-id="${id}" data-sec="${sec}" aria-label="Play from ${stamp[1]}">${iconSvg('play', 12)} ${stamp[1]}</button> ${escapeHtml(note.slice(stamp[0].length))}</div>`
    : clickable
      ? `<button type="button" class="passage-words" data-action="select-item" data-id="${id}">${escapeHtml(note)}</button>`
      : `<div class="passage-words">${escapeHtml(note)}</div>`;
  return `
    <div class="passage is-noted" data-key="note-${at}-${id}">
      <div class="passage-main">
        ${words}
        ${time ? `<time class="note-time">${escapeHtml(time)}</time>` : ''}
      </div>
      ${canChange ? `<span class="passage-tools">${act('change-item-note', 'pencil', 'Edit note')}${act('remove-item-note', 'close', 'Delete note')}</span>` : ''}
    </div>`;
}

/** Directly under the reader title/summary area: the notes of an item, and the place to write one more. */
export function renderItemNotes(item, shortcuts = null) {
  const notes = notesOf(item);
  if (!notes.length) return renderNoteRoom(item.id);
  const id = escapeHtml(item.id);
  const noteKey = escapeHtml(shortcutLabelOf(shortcuts, 'note'));
  const time = noteTimeLabel(item.noteUpdatedAt);
  return `
    <section class="item-notes" data-key="notes-on-${id}" aria-label="Notes on this item">
      <div class="item-notes-head">
        <h2>${iconSvg('note', 15)}<span>Notes</span>${notes.length > 1 ? `<span class="item-notes-count">${notes.length}</span>` : ''}</h2>
        <button type="button" class="text-btn item-notes-add" data-action="add-item-note" data-id="${id}" title="Add another note (${noteKey})">${iconSvg('plus', 13)}<span>Add note</span></button>
      </div>
      ${notes.map((note, at) => renderNote(item, note, at, true, { time })).join('')}
    </section>${renderNoteRoom(item.id)}`;
}

export function renderNoteButton(state, item) {
  if (item.kind === 'note' || !state.items.some(({ id }) => id === item.id)) return '';
  const count = notesOf(item).length;
  const noteKey = escapeHtml(shortcutLabelOf(state.shortcuts, 'note'));
  return `<button type="button" class="btn ${count ? 'is-noted' : ''}" data-action="add-item-note" data-id="${escapeHtml(item.id)}" title="Add a note (${noteKey})"${count ? ` aria-label="Add a note. There ${count === 1 ? 'is' : 'are'} ${countNotes(count)}."` : ''}>${iconSvg('note', 16)}<span>${count ? countNotes(count) : 'Note'}</span></button>`;
}
