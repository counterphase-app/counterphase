import { withMic } from '../../shared/dictation/mic.js';
import { escapeHtml } from '../../shared/html.js';
import { isNarrow } from '../../shared/widths.js';

const EDGE = 10;
let close = () => {};
let timedField = null;
/** What Escape closed over, per thing written about, until it is saved or cancelled. In memory only: it goes with the page. */
const drafts = new Map();

/** The empty place under the Notes block of the open reader. Whoever writes there keeps it through a re-render. */
export const renderNoteRoom = (id) => `<div class="item-note-room" data-key="note-room-${escapeHtml(id)}" data-note-room="${escapeHtml(id)}" data-kept></div>`;

/** In Focus the notes are in the side section, when it is open. Focus lies in front of the reader. */
function noteRoomOf(id) {
  const place = document.querySelector('.focus') ? '.focus-drawer' : '.detail-col';
  return [...document.querySelectorAll(`${place} [data-note-room]`)].find((room) => room.dataset.noteRoom === id
    && room.parentElement.checkVisibility({ visibilityProperty: true })) || null;
}

/** One more note on an item: in the reader when that item is open there, else in the small window. */
export const openItemNote = ({ id, rect, save }) => openPassageNote({ rect, save, room: noteRoomOf(id), key: `item:${id}` });

/**
 * A small window for a note: on a passage, with its words, or on the whole item.
 * @param {{ rect: DOMRect, caption?: string, timed?: boolean, quote?: string, note?: string, save: (note: string) => void, remove?: () => void, fit?: false | 'above' | 'below', room?: Element | null, key?: string }} options   `key`: Escape keeps the text under it
 */
export function openPassageNote({ rect, caption = '', timed = false, quote = '', note = '', save, remove, fit = false, room = null, key = '' }) {
  if (timedField?.value.trim()) {
    timedField.focus({ preventScroll: true });
    return;
  }
  close();
  const before = document.activeElement;
  const page = document.createElement('form');
  page.className = room ? 'passage-note is-inline' : `pop passage-note${timed ? ' is-timed' : ''}`;
  page.setAttribute('role', 'dialog');
  page.setAttribute('aria-label', quote ? 'Note on a highlight' : 'Note on this item');
  page.innerHTML = `
    ${caption ? `<p class="passage-quote">${escapeHtml(caption)}${timed ? ' <small>Playback continues</small>' : ''}</p>` : ''}
    ${quote ? `<p class="passage-quote">${escapeHtml(quote)}</p>` : ''}
    ${withMic(`<textarea rows="3" maxlength="5000" aria-label="Your note" placeholder="Your note">${escapeHtml(note)}</textarea>`)}
    <div>${remove ? `<button type="button" class="btn" data-do="remove">${quote ? 'Remove highlight' : 'Delete note'}</button>` : ''}<button type="submit" class="btn is-first">Save note</button>${timed || room ? '<button type="button" class="btn" data-do="cancel">Cancel</button>' : ''}</div>`;
  (room || document.body).append(page);
  // Beside the designed player the note takes the player's width: right above the bar, or right under the card.
  if (fit && timed) page.style.width = `${Math.min(rect.width, window.innerWidth - 2 * EDGE)}px`;
  if (!room && (timed || !isNarrow())) {
    const { width, height } = page.getBoundingClientRect();
    const fits = rect.bottom + EDGE + height <= window.innerHeight - EDGE;
    const below = (!timed || fit === 'below') && fits;
    const across = fit && timed ? rect.left + (rect.width - width) / 2 : timed ? (window.innerWidth - width) / 2 : rect.left;
    page.style.left = `${Math.max(EDGE, Math.min(across, window.innerWidth - width - EDGE))}px`;
    page.style.top = `${below ? rect.bottom + EDGE : Math.max(EDGE, rect.top - EDGE - height)}px`;
  }
  const field = page.querySelector('textarea');
  if (drafts.has(key)) field.value = drafts.get(key);
  if (timed) timedField = field;
  const stop = new AbortController();
  close = () => {
    close = () => {};
    timedField = null;
    stop.abort();
    page.remove();
    if (before?.isConnected) before.focus({ preventScroll: true });
  };
  page.querySelector('[data-do="cancel"]')?.addEventListener('click', () => {
    drafts.delete(key);
    close();
  });
  const keep = () => {
    const text = field.value;
    drafts.delete(key);
    close();
    save(text);
  };
  page.addEventListener('submit', (event) => {
    event.preventDefault();
    keep();
  });
  page.querySelector('[data-do="remove"]')?.addEventListener('click', () => {
    close();
    remove();
  });
  page.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      if (key && field.value.trim() !== note.trim()) drafts.set(key, field.value);
      else drafts.delete(key);
      close();
    }
    else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      keep();
    } else if (event.key === 'Tab' && !room) {
      const all = [...page.querySelectorAll('textarea, button')];
      event.preventDefault();
      all.at((all.indexOf(document.activeElement) + (event.shiftKey ? -1 : 1)) % all.length).focus();
    }
  });
  // What was typed is not lost by a click beside it.
  document.addEventListener('pointerdown', (event) => {
    if (timed || page.contains(event.target) || event.target.closest?.('.dictation')) return;
    if (field.value.trim() !== note.trim()) keep();
    else close();
  }, { capture: true, signal: stop.signal });
  field.focus({ preventScroll: true });
  if (room) page.scrollIntoView({ block: 'nearest' });
  field.setSelectionRange(field.value.length, field.value.length);
}
