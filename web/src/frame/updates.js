import { UPDATE_COMMAND, UPDATE_WORDS } from '../shared/updates.js';

export function updatesSlice(core) {
  const { state, own } = core;
  let copiedTimer = null;
  let reportCopiedTimer = null;

  Object.assign(state, {
    updates: {
      showCommand: false,
      copied: false,
      checking: false,
      reportOpen: false,
      reportLoading: false,
      reportText: '',
      reportFilename: 'counterphase-report.txt',
      reportError: '',
      reportCopied: false,
    },
  });

  const set = (patch) => {
    state.updates = { ...state.updates, ...patch };
    core.notify();
  };

  async function syncAfter(path, body) {
    const answer = await own.activeAdapter.callFeature(path, body);
    const snapshot = await own.activeAdapter.sync({ force: true });
    if (snapshot) {
      core.applyServerSnapshot(snapshot);
      core.notify();
    }
    return answer;
  }

  return {
    toggleUpdateCommand(force) {
      set({ showCommand: typeof force === 'boolean' ? force : !state.updates.showCommand });
    },

    async copyUpdateCommand() {
      const command = state.server?.updates?.command || UPDATE_COMMAND;
      try {
        if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
        await navigator.clipboard.writeText(command);
        clearTimeout(copiedTimer);
        set({ copied: true });
        core.setToast(UPDATE_WORDS.copiedCommand(command), false);
        copiedTimer = setTimeout(() => set({ copied: false }), 2000);
        return true;
      } catch {
        core.setToast(UPDATE_WORDS.copyFailedToast, false);
        return false;
      }
    },

    async checkForUpdates() {
      if (core.guardReadOnly?.() || !core.isServer || state.updates.checking) return null;
      set({ checking: true });
      try {
        return await syncAfter('/api/updates/check', {});
      } catch {
        return null;
      } finally {
        set({ checking: false });
      }
    },

    async dismissUpdateLater() {
      if (core.guardReadOnly?.() || !core.isServer) return null;
      set({ showCommand: false });
      try {
        return await syncAfter('/api/updates/later', {});
      } catch {
        return null;
      }
    },

    async setUpdateSettings(patch) {
      if (core.guardReadOnly?.() || !core.isServer) return null;
      try {
        return await syncAfter('/api/updates/settings', patch);
      } catch {
        return null;
      }
    },

    async openReportProblem() {
      if (core.guardReadOnly?.() || !core.isServer) return null;
      if (state.updates.reportOpen) {
        set({ reportOpen: false });
        return null;
      }
      set({ reportOpen: true, reportLoading: true, reportError: '', reportCopied: false });
      try {
        const res = await own.activeAdapter.callFeature('/api/diagnostics');
        set({
          reportLoading: false,
          reportText: typeof res?.text === 'string' ? res.text : '',
          reportFilename: typeof res?.filename === 'string' && res.filename ? res.filename : 'counterphase-report.txt',
          reportError: '',
        });
        return res;
      } catch {
        set({ reportLoading: false, reportError: 'Couldn’t gather diagnostic details right now.' });
        return null;
      }
    },

    closeReportProblem() {
      set({ reportOpen: false });
    },

    async copyReportProblem() {
      const text = state.updates.reportText;
      if (!text) return false;
      try {
        if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
        await navigator.clipboard.writeText(text);
        clearTimeout(reportCopiedTimer);
        set({ reportCopied: true });
        core.setToast('Copied diagnostic report', false);
        reportCopiedTimer = setTimeout(() => set({ reportCopied: false }), 2000);
        return true;
      } catch {
        core.setToast('Couldn’t copy the diagnostic report.', false);
        return false;
      }
    },

    saveReportProblem() {
      const text = state.updates.reportText;
      if (!text || typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL?.createObjectURL !== 'function') return false;
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = state.updates.reportFilename || 'counterphase-report.txt';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      core.setToast('Saved diagnostic report', false);
      return true;
    },
  };
}
