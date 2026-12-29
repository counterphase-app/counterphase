/** Client state slice for L6 local goals (with preview) and versioned JSONC overrides. */
export function goalsSlice(core) {
  const { state, own, isServer } = core;

  Object.assign(state, {
    goals: {
      data: null,
      preview: null,
      previewProposalId: null,
      input: '',
      isBusy: false,
      problem: '',
    },
    overrides: {
      data: null,
      activeFile: 'algorithm.jsonc',
      drafts: {},
      isBusy: false,
      problem: '',
      saveError: '',
    },
  });

  const setGoals = (patch) => {
    state.goals = { ...state.goals, ...patch };
    core.notify();
  };
  const setOverrides = (patch) => {
    state.overrides = { ...state.overrides, ...patch };
    core.notify();
  };
  const call = (path, body) => own.activeAdapter.callFeature(path, body);

  return {
    async loadGoals() {
      if (!isServer || !state.server?.ai) return;
      try {
        const answer = await call('/api/ai/goals');
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        setGoals({ data: answer.goals, problem: '' });
      } catch (err) {
        setGoals({ problem: err.message });
      }
    },

    async loadOverrides() {
      if (!isServer || !state.server?.ai) return;
      try {
        const answer = await call('/api/ai/overrides');
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        const drafts = { ...state.overrides.drafts };
        for (const [file, info] of Object.entries(answer.overrides?.files || {})) {
          if (drafts[file] === undefined) drafts[file] = info.text;
        }
        setOverrides({ data: answer.overrides, drafts, problem: '' });
      } catch (err) {
        setOverrides({ problem: err.message });
      }
    },

    loadGoalsIfShown() {
      if (state.section === 'settings' && state.settings.section === 'you') {
        void this.loadGoals();
        void this.loadOverrides();
      }
    },

    setGoalInput(text) {
      state.goals = { ...state.goals, input: text };
    },

    /** `feeds`: sources chosen during the start that are not followed yet, so a priority can name one. */
    async previewGoal({ text, proposalId, goal, feeds } = {}) {
      if (!isServer || !state.server?.ai) return false;
      setGoals({ isBusy: true, problem: '' });
      try {
        const payload = proposalId ? { proposalId } : goal ? { goal } : { text: (text ?? state.goals.input ?? '').trim(), ...(feeds?.length ? { feeds } : {}) };
        const answer = await call('/api/ai/goals/preview', payload);
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        setGoals({
          data: answer.goals,
          preview: answer.preview,
          previewProposalId: answer.proposalId || null,
          isBusy: false,
          problem: '',
        });
        return true;
      } catch (err) {
        setGoals({ isBusy: false, problem: err.message });
        return false;
      }
    },

    discardGoalPreview() {
      setGoals({ preview: null, previewProposalId: null, problem: '' });
    },

    async confirmGoal({ text, feeds, silent = false } = {}) {
      if (!isServer || !state.server?.ai || core.guardReadOnly()) return false;
      const { preview, previewProposalId } = state.goals;
      const plain = typeof text === 'string' ? text.trim() : '';
      if (!plain && !preview?.goal && !previewProposalId) return false;
      setGoals({ isBusy: true, problem: '' });
      try {
        const payload = plain ? { text: plain, ...(feeds?.length ? { feeds } : {}) }
          : previewProposalId ? { proposalId: previewProposalId } : { goal: preview.goal };
        const answer = await call('/api/ai/goals/confirm', payload);
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        setGoals({ data: answer.goals, preview: null, previewProposalId: null, input: '', isBusy: false, problem: '' });
        if (!silent) core.setToast('Goal saved.');
        void this.loadOverrides();
        void core.actions.syncServer();
        return true;
      } catch (err) {
        setGoals({ isBusy: false, problem: err.message });
        core.showServerProblem(err);
        return false;
      }
    },

    async declineGoalProposal(proposalId) {
      if (!isServer || !state.server?.ai || core.guardReadOnly()) return false;
      setGoals({ isBusy: true, problem: '' });
      try {
        const answer = await call('/api/ai/goals/decline', { proposalId });
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        const clearPreview = state.goals.previewProposalId === proposalId;
        setGoals({
          data: answer.goals,
          ...(clearPreview ? { preview: null, previewProposalId: null } : {}),
          isBusy: false,
        });
        core.setToast('Goal proposal declined.');
        void core.actions.syncServer();
        return true;
      } catch (err) {
        setGoals({ isBusy: false, problem: err.message });
        core.showServerProblem(err);
        return false;
      }
    },

    async toggleGoal(id, enabled) {
      if (!isServer || !state.server?.ai || core.guardReadOnly()) return false;
      setGoals({ isBusy: true, problem: '' });
      try {
        const answer = await call('/api/ai/goals/toggle', { id, enabled });
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        setGoals({ data: answer.goals, isBusy: false });
        core.setToast(enabled ? 'Goal resumed.' : 'Goal paused.');
        void this.loadOverrides();
        void core.actions.syncServer();
        return true;
      } catch (err) {
        setGoals({ isBusy: false, problem: err.message });
        core.showServerProblem(err);
        return false;
      }
    },

    async removeGoal(id) {
      if (!isServer || !state.server?.ai || core.guardReadOnly()) return false;
      setGoals({ isBusy: true, problem: '' });
      try {
        const answer = await call('/api/ai/goals/remove', { id });
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        setGoals({ data: answer.goals, isBusy: false });
        core.setToast('Goal removed.');
        void this.loadOverrides();
        void core.actions.syncServer();
        return true;
      } catch (err) {
        setGoals({ isBusy: false, problem: err.message });
        core.showServerProblem(err);
        return false;
      }
    },

    selectOverrideFile(file) {
      if (!['algorithm.jsonc', 'rules.jsonc', 'people.jsonc'].includes(file)) return;
      const serverText = state.overrides.data?.files?.[file]?.text ?? '';
      const drafts = { ...state.overrides.drafts, [file]: state.overrides.drafts[file] ?? serverText };
      setOverrides({ activeFile: file, drafts, saveError: '' });
    },

    setOverrideDraft(text) {
      const file = state.overrides.activeFile;
      state.overrides = { ...state.overrides, drafts: { ...state.overrides.drafts, [file]: text } };
    },

    async saveOverride(file = state.overrides.activeFile, text) {
      if (!isServer || !state.server?.ai || core.guardReadOnly()) return false;
      const content = text ?? state.overrides.drafts[file] ?? '';
      setOverrides({ isBusy: true, saveError: '', problem: '' });
      try {
        const answer = await call('/api/ai/overrides/save', { file, text: content });
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        const drafts = { ...state.overrides.drafts, [file]: answer.overrides?.files?.[file]?.text ?? content };
        setOverrides({ data: answer.overrides, drafts, isBusy: false, saveError: '' });
        core.setToast(`Saved ${file}.`);
        void this.loadGoals();
        void core.actions.syncServer();
        return true;
      } catch (err) {
        setOverrides({ isBusy: false, saveError: err.message });
        return false;
      }
    },

    async reloadOverrides() {
      if (!isServer || !state.server?.ai) return false;
      setOverrides({ isBusy: true, saveError: '', problem: '' });
      try {
        const answer = await call('/api/ai/overrides/reload', {});
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        const drafts = {};
        for (const [file, info] of Object.entries(answer.overrides?.files || {})) drafts[file] = info.text;
        setOverrides({ data: answer.overrides, drafts, isBusy: false });
        core.setToast('Reloaded settings files.');
        void this.loadGoals();
        void core.actions.syncServer();
        return true;
      } catch (err) {
        setOverrides({ isBusy: false, problem: err.message });
        return false;
      }
    },

    async undoOverride() {
      if (!isServer || !state.server?.ai || core.guardReadOnly()) return false;
      setOverrides({ isBusy: true, saveError: '', problem: '' });
      try {
        const answer = await call('/api/ai/overrides/undo', {});
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        const drafts = {};
        for (const [file, info] of Object.entries(answer.overrides?.files || {})) drafts[file] = info.text;
        setOverrides({ data: answer.overrides, drafts, isBusy: false, saveError: '' });
        core.setToast(`Undid: ${answer.undone?.label || 'last revision'}`);
        void this.loadGoals();
        void core.actions.syncServer();
        return true;
      } catch (err) {
        setOverrides({ isBusy: false, problem: err.message });
        core.showServerProblem(err);
        return false;
      }
    },

    async confirmOverrideProposal(proposalId) {
      if (!isServer || !state.server?.ai || core.guardReadOnly()) return false;
      setOverrides({ isBusy: true, saveError: '', problem: '' });
      try {
        const answer = await call('/api/ai/overrides/confirm', { proposalId });
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        const drafts = {};
        for (const [file, info] of Object.entries(answer.overrides?.files || {})) drafts[file] = info.text;
        setOverrides({ data: answer.overrides, drafts, isBusy: false });
        core.setToast('Applied proposed edit.');
        void this.loadGoals();
        void core.actions.syncServer();
        return true;
      } catch (err) {
        setOverrides({ isBusy: false, saveError: err.message });
        core.showServerProblem(err);
        return false;
      }
    },

    async declineOverrideProposal(proposalId) {
      if (!isServer || !state.server?.ai || core.guardReadOnly()) return false;
      setOverrides({ isBusy: true, problem: '' });
      try {
        const answer = await call('/api/ai/overrides/decline', { proposalId });
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        setOverrides({ data: answer.overrides, isBusy: false });
        core.setToast('Proposed edit declined.');
        void core.actions.syncServer();
        return true;
      } catch (err) {
        setOverrides({ isBusy: false, problem: err.message });
        core.showServerProblem(err);
        return false;
      }
    },
  };
}
