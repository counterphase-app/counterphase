export function noticeSlice(core) {
  const { state, own } = core;
  Object.assign(state, {
    toast:
      /** @type {{ id: number, message: string, canUndo: boolean, undoAction: 'undo' | 'undo-interests' | 'undo-customization' | 'undo-shortcuts' | null } | null} */ (
        null
      ),
  });

  function setToast(message, canUndo = false, undoAction = null) {
    own.toastSeq += 1;
    const resolvedUndoAction = undoAction || (canUndo ? 'undo' : null);
    state.toast = { id: own.toastSeq, message, canUndo: Boolean(canUndo), undoAction: resolvedUndoAction };
  }

  Object.assign(core, { setToast });

  return {
    showNotice(message) {
      setToast(message);
      core.notify();
    },
    dismissToast() {
      if (state.toast) {
        state.toast = null;
        core.notify();
      }
    },
  };
}
