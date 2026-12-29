/** Client state for saving items to a local notes folder / Obsidian vault. */
import { focusSetting } from '../../frame/focus.js';
import { truncate } from '../../shared/text.js';

/** A save that waits for a folder is dropped after this long. */
export const WAIT_MS = 5 * 60 * 1000;
const NOT_HERE = 'This folder isn’t on this computer.';

const savedLine = (res) => `${res.updated ? 'Updated in notes folder.' : 'Saved to notes folder.'}${res.keptEdits ? ' Your edits were kept.' : ''}`;

export function knowledgeSlice(core) {
  const { state, own } = core;
  Object.assign(state, {
    knowledge: { busyId: '', error: '', waiting: null, back: null },
  });
  /** What the person asked to save while there was no folder: kept here until there is one. */
  let held = null;
  let isResuming = false;

  const set = (patch) => {
    state.knowledge = { ...state.knowledge, ...patch };
    core.notify();
  };

  async function callKnowledge(path, body) {
    if (core.guardReadOnly?.()) return null;
    try {
      const res = await own.activeAdapter.callFeature(`/api/knowledge/${path}`, body);
      const snapshot = await own.activeAdapter.sync({ force: true });
      if (snapshot) core.applyServerSnapshot(snapshot);
      // The answer has the folder's status as it is now (what was saved, and where): the page shows it at once.
      if (res && typeof res.folder === 'string' && res.saved && state.server) {
        const { folder, isElsewhere, isAvailable, isObsidian, vaultName, warnedPrivate, saved, pendingCount, proposals } = res;
        state.server = { ...state.server, knowledge: { ...state.server.knowledge, folder, isElsewhere, isAvailable, isObsidian, vaultName, warnedPrivate, saved, pendingCount, proposals } };
      }
      core.notify();
      return res;
    } catch (err) {
      const message = err?.message || 'Could not save to notes folder.';
      set({ error: message });
      core.setToast?.(message, false);
      return null;
    }
  }

  /** Saves what was waiting, now that there is a folder, and offers the way back to it. */
  async function resume() {
    const one = held;
    held = null;
    set({ waiting: null });
    if (!one || Date.now() - one.at > WAIT_MS) return;
    isResuming = true;
    let said;
    try {
      said = await one.run();
    } catch (err) {
      core.setToast?.(err?.message || 'Could not save to notes folder.', false);
      core.notify();
    } finally {
      isResuming = false;
    }
    if (!said) return;
    core.setToast?.(typeof said === 'string' ? said : 'Saved to notes folder.', false);
    if (state.toast) state.toast.offer = { action: 'notes-back', id: one.id, label: `Back to ${truncate(one.title, 36)}` };
    set({ back: { id: one.id, title: one.title } });
  }

  return {
    /**
     * Takes the person to the notes folder setting, with the cursor in its box. `run` is the save they asked for: it
     * resolves to what to say when it is done, or to nothing.
     * @param {{ id?: string, title?: string, run?: () => Promise<string | boolean> }} [asked]
     */
    chooseNotesFolder({ id = '', title = '', run } = {}) {
      held = run ? { id, title: title || 'your item', run, at: Date.now() } : null;
      set({ waiting: held && { id: held.id, title: held.title, at: held.at }, back: null });
      core.actions.openSetting('data.notesFolder');
      if (typeof document !== 'undefined') focusSetting('data.notesFolder');
    },

    cancelNotesSave() {
      held = null;
      set({ waiting: null, back: null });
    },

    /** @param {string} [path] */
    listFolders: (path) => own.activeAdapter.callFeature('/api/knowledge/browse', path ? { path } : {}),

    async setNotesFolder(folder) {
      set({ error: '' });
      const res = await callKnowledge('folder', { folder: String(folder || '').trim() });
      if (res?.ok) {
        core.setToast?.(!res.folder ? 'Notes folder cleared.' : !res.isAvailable ? NOT_HERE : res.isObsidian ? 'Notes folder saved (Obsidian vault detected).' : 'Notes folder saved.', false);
        if (res.folder && res.isAvailable && held) await resume();
      }
      return Boolean(res?.ok);
    },

    async retryNotesFolder() {
      const res = await callKnowledge('retry', {});
      if (res?.ok) {
        core.setToast?.(res.flushed ? `Saved ${res.flushed} waiting item${res.flushed === 1 ? '' : 's'} to notes folder.` : res.isAvailable ? 'Notes folder is ready.' : 'Notes folder is still away.', false);
      }
      return res;
    },

    /** The file a save would write, word for word, and where. Writes nothing. */
    async previewNotesFile(id) {
      if (!id || core.guardReadOnly?.()) return null;
      try {
        return await own.activeAdapter.callFeature('/api/knowledge/preview', { id });
      } catch (err) {
        core.setToast?.(err?.message || 'Could not prepare the file.', false);
        return null;
      }
    },

    async saveToNotesFolder(id, { confirmPrivate = false } = {}) {
      if (!id) return null;
      const kb = state.server?.knowledge;
      const item = state.items?.find((one) => one.id === id);
      const again = () => core.actions.chooseNotesFolder({ id, title: item?.title, run: async () => {
        const res = await core.actions.saveToNotesFolder(id);
        return res?.ok && !res.queued && !res.needsPrivateWarning ? savedLine(res) : false;
      } });
      if (!kb?.folder) {
        core.setToast?.(kb?.isElsewhere ? NOT_HERE : 'Choose a notes folder and it will be saved there.', false);
        again();
        return null;
      }
      set({ busyId: id, error: '' });
      const res = await callKnowledge('save', { id, ...(confirmPrivate ? { confirmPrivate: true } : {}) });
      set({ busyId: '' });
      if (!res?.ok) return null;
      if (res.needsPrivateWarning) {
        const ok = typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(res.message) : false;
        if (ok) return core.actions.saveToNotesFolder(id, { confirmPrivate: true });
        return res;
      }
      if (res.queued) {
        core.setToast?.(res.message, false);
        if (!isResuming) again();
      } else {
        core.setToast?.(savedLine(res), false);
      }
      return res;
    },
  };
}
