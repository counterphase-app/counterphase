import { computeVisibleItems, isSavedList } from '../../shared/lists.js';
import { mediaHistoryItems } from './inProgress.js';
import { MAX_UNDO } from '../../shared/itemActions.js';
import { isAgentAction } from '../../shared/agentAction.js';
import { joinNotes, notesOf, oneNote } from './itemNotes.js';
import { ownOf } from './own.js';
import { summariseFirstLine, truncate } from '../../shared/text.js';

export const DEFAULT_SAVED_FILTERS = Object.freeze({ type: 'all', length: 'all', source: 'all', readState: 'all', topic: 'all', sort: 'newest' });
const MAX_LIBRARY_HISTORY = 200;

function compactHistorySnapshot(item) {
  return {
    id: item.id,
    kind: item.kind,
    title: item.title || '',
    author: item.author || '',
    sourceLabel: item.sourceLabel || '',
    sourceUrl: item.sourceUrl || '',
    publishedAt: item.publishedAt || 0,
    avatarInitials: item.avatarInitials || '',
    avatarTone: item.avatarTone || '',
    gist: item.gist || '',
    positionSec: item.positionSec || 0,
    durationSec: item.durationSec || 0,
    finished: Boolean(item.finished),
    readPlace: item.readPlace || null,
    readMinutes: item.readMinutes || 0,
    ...(item.mail ? { mail: { from: item.mail.from } } : {}),
  };
}

export function savedSlice(core) {
  const { state, prefs } = core;
  const savedHistory = prefs.get('libraryHistory', []);
  Object.assign(state, {
    composerOpen: false,
    showsInProgress: false,
    libraryTab: 'saved',
    libraryKind: 'all',
    libraryHistory: Array.isArray(savedHistory) ? savedHistory.slice(0, MAX_LIBRARY_HISTORY) : [],
    savedFilters: { ...DEFAULT_SAVED_FILTERS },
  });

  function writeHistory(entries) {
    state.libraryHistory = entries.slice(0, MAX_LIBRARY_HISTORY);
    prefs.set('libraryHistory', state.libraryHistory);
  }

  /** Without what is gone from the server. What was opened meanwhile stays. @param {Set<string>} known @param {Set<string>} asked */
  core.keepLibraryHistory = (known, asked) => {
    const left = state.libraryHistory.filter(({ id }) => known.has(id) || !asked.has(id));
    if (left.length === state.libraryHistory.length) return;
    writeHistory(left);
    core.notify();
  };

  /** What the person opened, played or watched, on this device only. What an agent opens is not theirs. */
  core.recordLibraryHistory = (item, at = Date.now()) => {
    if (!item?.id || isAgentAction() || core.isReadOnly() || item.kind === 'note' || item.hiddenBy) return;
    const next = [
      { id: item.id, at, snapshot: compactHistorySnapshot(item) },
      ...state.libraryHistory.filter((entry) => entry?.id !== item.id),
    ];
    writeHistory(next);
  };

  function updateFilters(filters) {
    state.savedFilters = filters;
    if (isSavedList(state)) {
      const before = state.selectedId;
      const visible = computeVisibleItems(core.withParts(state));
      if (!visible.some(({ id }) => id === before)) {
        state.selectedId = visible[0]?.id ?? null;
        state.openedId = null;
        state.mobileDetailOpen = false;
      }
    }
    core.notify();
  }

  return {
    openLibrary(tab = 'saved', { itemId = null } = {}) {
      const nextTab = ['saved', 'notes', 'in-progress', 'history', 'journal'].includes(tab) ? tab : 'saved';
      if (!core.isServer) {
        core.actions.setSection('saved');
        return;
      }
      core.actions.goTo({ section: 'saved', libraryTab: nextTab, itemId });
    },
    setLibraryTab(tab) {
      const nextTab = ['saved', 'notes', 'in-progress', 'history', 'journal'].includes(tab) ? tab : 'saved';
      if (state.section !== 'saved') return core.actions.openLibrary(nextTab);
      state.libraryTab = nextTab;
      state.showsHighlights = nextTab === 'notes';
      state.showsInProgress = nextTab === 'in-progress';
      state.showsJournal = false;
      core.ensureSelection?.();
      core.notify();
    },
    setLibraryKind(kind) {
      const valid = ['all', 'reading', 'mail', 'podcast', 'video', 'social'].includes(kind) ? kind : 'all';
      if (state.libraryKind === valid) return;
      state.libraryKind = valid;
      if (state.section === 'saved' && state.libraryTab === 'saved') core.ensureSelection?.();
      core.notify();
    },
    /** Only ever takes it out. It says so, and Undo puts it back. */
    async removeFromSaved(id) {
      if (core.guardReadOnly()) return;
      const label = 'Removed from Saved';
      const item = state.items.find((one) => one.id === id);
      if (item?.saved) {
        core.mutateItems(`${label}: ${item.title}`, (items) => {
          const one = items.find((entry) => entry.id === id);
          one.saved = false;
          if (one.kind === 'mail') one.savedBucket = '';
        }, label);
      }
      if (state.server?.mail?.readLater?.some((mail) => mail.id === id)) return core.actions.saveFolderMail(id, false);
      if (item || !ownOf(state, id)?.saved || !(await core.actions.changeOwn(id, { saved: false }))) return;
      const undo = async () => {
        if (!(await core.actions.changeOwn(id, { saved: true }))) return;
        core.setToast(`Undid: ${label}`, state.undoStack.length > 0);
        core.notify();
      };
      state.undoStack = [...state.undoStack.slice(-(MAX_UNDO - 1)), { label, items: [], selectedId: state.selectedId, step: { undo } }];
      core.setToast(label, true);
      core.notify();
    },
    async removeLibraryHistory(id) {
      if (!id || core.isReadOnly()) return;
      writeHistory(state.libraryHistory.filter((entry) => entry?.id !== id));
      const played = core.forgetPlayed(mediaHistoryItems(state.items).filter((item) => item.id === id));
      core.ensureSelection?.();
      core.setToast('Removed from history.', false);
      core.notify();
      await played;
    },
    async clearLibraryHistory() {
      if (core.isReadOnly()) return;
      writeHistory([]);
      const played = core.forgetPlayed(mediaHistoryItems(state.items));
      core.ensureSelection?.();
      core.setToast('History cleared.', false);
      core.notify();
      await played;
    },
    showInProgress(value) {
      const isOn = Boolean(value);
      state.showsInProgress = isOn;
      if (isOn) {
        state.showsHighlights = false;
        state.showsJournal = false;
        state.libraryTab = 'in-progress';
      }
      core.notify();
    },
    setSavedFilter(facet, value) {
      if (!Object.hasOwn(DEFAULT_SAVED_FILTERS, facet)) return;
      updateFilters({ ...state.savedFilters, [facet]: String(value || 'all') });
    },

    toggleSavedSort() {
      const next = state.savedFilters?.sort === 'oldest' ? 'newest' : 'oldest';
      updateFilters({ ...state.savedFilters, sort: next });
    },

    clearSavedFilters() {
      updateFilters({ ...DEFAULT_SAVED_FILTERS });
    },
    saveUserNote(id, text) {
      if (core.guardReadOnly()) return;
      const target = state.items.find((i) => i.id === id);
      const trimmed = String(text || '').trim();
      if (!target && ownOf(state, id)) return void core.actions.changeOwn(id, { note: trimmed });
      if (!target) return;
      if ((target.userNote || '') === trimmed) return;
      core.mutateItems(
        `Updated note on ${target.title}`,
        (items) => {
          const item = items.find((i) => i.id === id);
          if (!item) return;
          item.userNote = trimmed;
          item.noteUpdatedAt = trimmed ? Date.now() : undefined;
        },
        trimmed ? { message: 'Note saved', offer: { action: 'show-saved-note', id, label: 'Show in Library' } } : 'Note deleted',
      );
    },

    /** One more. What is there stays. */
    addItemNote(id, text) {
      const item = state.items.find((one) => one.id === id);
      if (item && oneNote(text)) this.saveUserNote(id, joinNotes([...notesOf(item), text]));
    },

    /** The note is named by its words, because the agent can have added one meanwhile. Without words it goes. */
    changeItemNote(id, note, text) {
      const notes = notesOf(state.items.find((one) => one.id === id) || ownOf(state, id));
      const at = notes.indexOf(note);
      if (at >= 0) this.saveUserNote(id, joinNotes(notes.with(at, text)));
      else this.addItemNote(id, text);
    },

    updateNoteContent(id, { title, body }) {
      if (core.guardReadOnly()) return;
      const target = state.items.find((i) => i.id === id && i.kind === 'note');
      if (!target) return;
      const nextTitle = String(title || '').trim() || 'Untitled note';
      const nextBody = String(body || '').trim();
      if (target.title === nextTitle && target.body === nextBody) return;
      core.mutateItems(
        `Edited note "${target.title}"`,
        (items) => {
          const item = items.find((i) => i.id === id);
          if (!item) return;
          item.title = nextTitle;
          item.body = nextBody;
          item.gist = summariseFirstLine(nextBody) || 'Local note.';
          item.timestampLabel = 'Updated just now';
        },
        'Note updated locally',
      );
    },

    deleteNote(id = state.selectedId) {
      if (core.guardReadOnly()) return;
      const target = state.items.find((i) => i.id === id && i.kind === 'note');
      if (!target) return;
      state.mobileDetailOpen = false;
      core.mutateItems(
        `Deleted note "${target.title}"`,
        (items) => {
          items.splice(items.findIndex((i) => i.id === id), 1);
        },
        `Deleted "${truncate(target.title, 32)}"`,
      );
    },

    /** @param {{ title?: string, body?: string, pin?: boolean, isQuick?: boolean }} note   A quick note leaves the open item open */
    createNote({ title, body, pin = false, isQuick = false }) {
      if (core.guardReadOnly()) return null;
      const cleanBody = String(body || '').trim();
      const cleanTitle = String(title || '').trim() || (core.isServer && truncate(summariseFirstLine(cleanBody), 80)) || 'Quick note';
      const id = `note-local-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      const minOrder = state.items.reduce((min, i) => Math.min(min, i.sortOrder), 0);
      state.composerOpen = false;
      core.mutateItems(
        `Created note "${cleanTitle}"`,
        (items) => {
          items.unshift({
            id,
            kind: 'note',
            sourceLabel: 'Notes · Quick note',
            author: 'Local Note',
            avatarInitials: 'QN',
            avatarTone: 'teal',
            title: cleanTitle,
            gist: summariseFirstLine(cleanBody) || 'Local scratchpad note.',
            why: pin ? 'Pinned in the Brief' : undefined,
            body: cleanBody || (core.isServer ? '' : 'Empty local note.'),
            timestampLabel: 'Just now',
            sortOrder: minOrder - 1,
            priority: 'normal',
            status: 'active',
            saved: false,
            pinned: Boolean(pin),
            chips: [{ label: 'Local note', tone: 'teal' }],
            userNote: '',
          });
          return isQuick ? null : { selectId: id };
        },
        `Added note "${truncate(cleanTitle, 32)}"`,
      );
      return id;
    },

    toggleComposer(force) {
      if (core.isReadOnly()) {
        state.composerOpen = false;
        core.notify();
        return;
      }
      state.composerOpen = typeof force === 'boolean' ? force : !state.composerOpen;
      core.notify();
    },
  };
}
