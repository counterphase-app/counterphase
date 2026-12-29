/** State and server calls for local agent sessions (Claude Code transcripts & Codex rollouts). */
export function sessionsSlice(core) {
  const { state, own } = core;
  Object.assign(state, {
    sessions: {
      busy: false,
      busyId: '',
    },
  });

  const set = (patch) => {
    state.sessions = { ...state.sessions, ...patch };
    core.notify();
  };

  async function call(path, body) {
    const answer = await own.activeAdapter.callFeature(`/api/sessions/${path}`, body);
    const snapshot = await own.activeAdapter.sync({ force: true });
    if (snapshot) core.applyServerSnapshot(snapshot);
    core.notify();
    return answer;
  }

  return {
    async updateSessionSettings(patch) {
      if (state.sessions.busy || state.sectionRefresh?.agents?.busy) return false;
      set({ busy: true });
      try {
        await call('settings', patch);
        set({ busy: false });
        return true;
      } catch (err) {
        set({ busy: false });
        core.showServerProblem(err);
        return false;
      }
    },

    async dismissSessionQuestion(id, questionKey = '') {
      if (!id || state.sessions.busyId) return false;
      set({ busyId: id });
      try {
        await call('dismiss', { id, ...(questionKey ? { questionKey } : {}) });
        set({ busyId: '' });
        core.setToast('Question dismissed.', false);
        return true;
      } catch (err) {
        set({ busyId: '' });
        core.showServerProblem(err);
        return false;
      }
    },

    async openSessionFolder(id) {
      if (!id) return false;
      try {
        const res = await own.activeAdapter.callFeature('/api/sessions/open-folder', { id });
        core.setToast(res?.folderName ? `Opened ${res.folderName}.` : 'Opened folder.', false);
        return true;
      } catch (err) {
        core.showServerProblem(err);
        return false;
      }
    },

    refreshSessions: () => core.actions.refreshSection('agents'),
  };
}
