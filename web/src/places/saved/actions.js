import { ownOf } from './own.js';
import { playableOf } from '../../player/playable.js';
import { openItemNote, openPassageNote } from '../../reader/highlights/noteWindow.js';
import { notesOf } from './itemNotes.js';

const valueOf = (id) => document.getElementById(id)?.value;

const notedItem = (store, id) => store.getState().items.find((item) => item.id === id) || ownOf(store.getState(), id);

export const savedActions = {
  'open-library': ({ store, el }) => store.openLibrary(el.dataset.tab || 'saved'),
  'library-tab': ({ store, el }) => store.setLibraryTab(el.dataset.tab || 'saved'),
  'library-kind': ({ store, el }) => store.setLibraryKind(el.dataset.kind || 'all'),
  'library-remove-history': ({ store, id }) => void store.removeLibraryHistory(id),
  'library-remove-saved': ({ store, id }) => void store.removeFromSaved(id),
  'library-remove-progress': ({ store, id }) => store.removeFromInProgress(id),
  'library-clear-history': ({ store }) => void store.clearLibraryHistory(),
  'toggle-composer': ({ store }) => store.toggleComposer(),
  'saved-sort': ({ store }) => store.toggleSavedSort(),
  'saved-clear-filters': ({ store }) => store.clearSavedFilters(),
  'resume-item'({ store, id }) {
    const state = store.getState();
    const item = state.items.find((entry) => entry.id === id);
    if (!item) return;
    if (playableOf(item, state)) {
      if (item.kind === 'video' || state.section === 'saved') store.selectItem(id, { openMobile: item.kind === 'video' });
      if (state.podcast.playingId !== id) store.togglePodcastPlay(id);
      return;
    }
    store.selectItem(id, { openMobile: true });
  },
  'delete-note': ({ store, id }) => store.deleteNote(id),
  'save-note-edit': ({ store, id }) => store.updateNoteContent(id, { title: valueOf('note-edit-title')?.replace(/\s*\n\s*/g, ' '), body: valueOf('note-edit-body') }),
  'show-saved-note'({ store, id }) {
    if (store.getState().isServerMode) return store.openLibrary('notes', { itemId: id || null });
    store.setSection('saved');
    store.showInProgress(false);
    store.showJournal(false);
    store.showHighlights(true);
  },
  'add-item-note'({ store, id, el }) {
    const state = store.getState();
    const item = state.items.find(entry => entry.id === id);
    if (!item || state.isReadOnly) return;
    // Capture the displayed playhead now, even if playback advances to another episode before Save.
    const player = el.closest('[data-pod-live]');
    const clock = player?.querySelector('[data-pod-position]')?.textContent;
    const time = el.hasAttribute('data-timed') && clock && /^(?:\d+:)?\d{1,2}:\d{2}$/.test(clock) ? clock : '';
    if (!time) {
      openItemNote({
        id, rect: el.getBoundingClientRect(),
        save: text => { if (text.trim() && !store.getState().isReadOnly) store.addItemNote(id, text); },
      });
      return;
    }
    openPassageNote({
      rect: (player || el).getBoundingClientRect(),
      caption: `Note at ${time}`,
      timed: true,
      // Beside the designed player, at its width: over the bar, or right under Glance's card.
      fit: player?.matches('.pb') ? 'above' : player?.matches('.now-card') ? 'below' : false,
      save: text => {
        if (text.trim() && !store.getState().isReadOnly) store.addItemNote(id, `[${time}] ${text.trim()}`);
      },
    });
  },
  'change-item-note'({ store, id, el }) {
    const note = notesOf(notedItem(store, id))[Number(el.dataset.at)];
    if (note) openPassageNote({ rect: el.getBoundingClientRect(), note, save: (text) => store.changeItemNote(id, note, text), remove: () => store.changeItemNote(id, note, '') });
  },
  'remove-item-note'({ store, id, el }) {
    const note = notesOf(notedItem(store, id))[Number(el.dataset.at)];
    if (note) store.changeItemNote(id, note, '');
  },
};

export const savedChanges = {
  'saved-filter': ({ store, el }) => store.setSavedFilter(el.dataset.facet, el.value),
};

export const savedForms = {
  'new-note-form'({ store, form }) {
    const field = (name) => form.querySelector(`[name="${name}"]`);
    store.createNote({ title: field('title')?.value || '', body: field('body')?.value || '', pin: Boolean(field('pin')?.checked) });
  },
};

/** Cmd or Ctrl + Enter saves the note that is being typed. */
export function saveTypedNote(root, { id }) {
  if (id.startsWith('note-composer')) root.querySelector('#new-note-form').requestSubmit();
  else if (id.startsWith('note-edit')) root.querySelector('#note-edit-save').click();
  else return false;
  return true;
}
