import {
  checkReservedKey,
  findShortcutClash,
  formatShortcutKey,
  keyFromEvent,
  SHORTCUT_BY_ID,
  shortcutKeyOf,
  validateShortcutMap,
} from '../../shared/shortcuts.js';
import { writeSavedShortcuts } from '../../shared/storage.js';

/** Check whether swapping `id` (to `newKey`) with `otherId` (to `id`'s current key) produces a clash-free map. */
function planSwap(shortcuts, id, newKey, otherId) {
  const currentKey = shortcutKeyOf(shortcuts, id);
  if (!currentKey || currentKey === newKey) return null;
  const candidate = { ...(shortcuts || {}) };
  if (newKey === SHORTCUT_BY_ID[id].defaultKey) delete candidate[id];
  else candidate[id] = newKey;
  if (currentKey === SHORTCUT_BY_ID[otherId].defaultKey) delete candidate[otherId];
  else candidate[otherId] = currentKey;
  const checked = validateShortcutMap(candidate);
  if (!checked.ok) return null;
  return { withId: otherId, keyA: formatShortcutKey(currentKey), keyB: formatShortcutKey(newKey), shortcuts: checked.shortcuts };
}

/** Keyboard shortcut customisations and inline key-recording state. */
export function shortcutsSlice(core) {
  const { state, own, customizationStorage } = core;
  Object.assign(state, {
    shortcuts: { ...own.demoShortcuts },
    shortcutRecording: /** @type {{ id: string, error: string, kind: '' | 'fixed' | 'clash', swap?: { withId: string, keyA: string, keyB: string, shortcuts: Record<string, string> } | null } | null} */ (null),
  });

  const persist = () => {
    own.demoShortcuts = { ...state.shortcuts };
    if (!core.isReaderSession()) writeSavedShortcuts(customizationStorage, state.shortcuts);
  };

  core.clearShortcutRecording = () => {
    if (state.shortcutRecording) state.shortcutRecording = null;
  };

  function setShortcutKey(id, rawKey) {
    if (core.isReadOnly() || !Object.hasOwn(SHORTCUT_BY_ID, id)) return { ok: false, error: 'Cannot change shortcuts here.' };
    const checked = checkReservedKey(rawKey);
    if (!checked.ok) {
      state.shortcutRecording = { id, error: checked.message, kind: 'fixed', swap: null };
      core.notify();
      return { ok: false, error: checked.message };
    }
    const clash = findShortcutClash(state.shortcuts, id, checked.key);
    if (clash) {
      const error = `${formatShortcutKey(clash.key)} is already used for “${clash.command.label}”.`;
      const swap = planSwap(state.shortcuts, id, checked.key, clash.command.id);
      state.shortcutRecording = { id, error, kind: 'clash', swap };
      core.notify();
      return { ok: false, error };
    }
    const next = { ...state.shortcuts };
    if (checked.key === SHORTCUT_BY_ID[id].defaultKey) delete next[id];
    else next[id] = checked.key;
    state.shortcuts = next;
    state.shortcutRecording = null;
    persist();
    core.notify();
    return { ok: true };
  }

  return {
    startShortcutRecording(id) {
      if (core.isReadOnly() || !Object.hasOwn(SHORTCUT_BY_ID, id)) return;
      state.shortcutRecording = { id, error: '', kind: '', swap: null };
      core.notify();
    },

    cancelShortcutRecording() {
      if (!state.shortcutRecording) return;
      state.shortcutRecording = null;
      core.notify();
    },

    setShortcutKey,

    swapShortcuts() {
      const active = state.shortcutRecording;
      if (core.isReadOnly() || !active?.swap) return false;
      const cmdA = SHORTCUT_BY_ID[active.id];
      const cmdB = SHORTCUT_BY_ID[active.swap.withId];
      if (!cmdA || !cmdB) return false;
      own.shortcutsUndo = { ...state.shortcuts };
      own.shortcutsUndoLabel = 'Swap keys';
      state.shortcuts = { ...active.swap.shortcuts };
      state.shortcutRecording = null;
      persist();
      core.setToast(`Swapped ${active.swap.keyA} and ${active.swap.keyB}.`, false, 'undo-shortcuts');
      core.notify();
      return true;
    },

    recordShortcutEvent(event) {
      const active = state.shortcutRecording;
      if (!active) return { ignored: true };
      const parsed = keyFromEvent(event);
      if (parsed.ignore) return { ignored: true };
      if (parsed.cancel) {
        state.shortcutRecording = null;
        core.notify();
        return { cancelled: true };
      }
      if (!parsed.ok) {
        state.shortcutRecording = { id: active.id, error: parsed.message, kind: 'fixed', swap: null };
        core.notify();
        return { ok: false, error: parsed.message };
      }
      return setShortcutKey(active.id, parsed.key);
    },

    resetShortcut(id) {
      if (core.isReadOnly() || !Object.hasOwn(SHORTCUT_BY_ID, id)) return { ok: false };
      if (!state.shortcuts[id]) {
        if (state.shortcutRecording?.id === id) {
          state.shortcutRecording = null;
          core.notify();
        }
        return { ok: true };
      }
      const cmd = SHORTCUT_BY_ID[id];
      const clash = findShortcutClash(state.shortcuts, id, cmd.defaultKey);
      if (clash) {
        const error = `${formatShortcutKey(clash.key)} is already used for “${clash.command.label}”.`;
        const swap = planSwap(state.shortcuts, id, cmd.defaultKey, clash.command.id);
        state.shortcutRecording = { id, error, kind: 'clash', swap };
        core.notify();
        return { ok: false, error };
      }
      const next = { ...state.shortcuts };
      delete next[id];
      state.shortcuts = next;
      state.shortcutRecording = null;
      persist();
      core.notify();
      return { ok: true };
    },

    resetAllShortcuts() {
      if (core.isReadOnly()) return;
      if (!Object.keys(state.shortcuts).length) return;
      own.shortcutsUndo = { ...state.shortcuts };
      own.shortcutsUndoLabel = 'Reset all shortcuts';
      state.shortcuts = {};
      state.shortcutRecording = null;
      persist();
      core.setToast('Shortcuts reset.', false, 'undo-shortcuts');
      core.notify();
    },

    undoShortcutsReset() {
      if (core.isReadOnly() || !own.shortcutsUndo) return false;
      const label = own.shortcutsUndoLabel || 'Reset all shortcuts';
      state.shortcuts = { ...own.shortcutsUndo };
      own.shortcutsUndo = null;
      own.shortcutsUndoLabel = '';
      state.shortcutRecording = null;
      persist();
      core.setToast(`Undid: ${label}`);
      core.notify();
      return true;
    },
  };
}
