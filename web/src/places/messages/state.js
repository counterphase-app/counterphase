/** State and server calls for agent messages (questions, alerts, results). */
export function messagesSlice(core) {
  const { state, own } = core;
  Object.assign(state, {
    messages: {
      resultsOpen: false,
      busyId: '',
      error: '',
      /** Agents whose "and N more" list in Needs you has been expanded. */
      expandedAgents: /** @type {string[]} */ ([]),
      /** Last undo change id per message id, while the answer has not been collected yet. */
      undoById: /** @type {Record<string, string>} */ ({}),
    },
  });

  const set = (patch) => {
    state.messages = { ...state.messages, ...patch };
    core.notify();
  };

  async function call(path, body) {
    const answer = await own.activeAdapter.callFeature(`/api/messages/${path}`, body);
    const snapshot = await own.activeAdapter.sync({ force: true });
    if (snapshot) core.applyServerSnapshot(snapshot);
    core.notify();
    return answer;
  }

  return {
    async answerMessage(id, answer, revision) {
      if (state.messages.busyId) return false;
      set({ busyId: id, error: '' });
      try {
        const payload = { id, answer, ...(Number.isSafeInteger(revision) && revision >= 1 ? { revision } : {}) };
        const res = await call('answer', payload);
        const undoId = res?.undo || '';
        const nextUndo = undoId ? { ...state.messages.undoById, [id]: undoId } : state.messages.undoById;
        set({ busyId: '', undoById: nextUndo });
        core.setToast('Answered.', false, undoId ? { label: 'Undo', action: () => void core.actions.undoMessage(undoId, id) } : undefined);
        return true;
      } catch (err) {
        // Refresh the current question so a stale revision shows the present wording while keeping typed draft text.
        const snapshot = await own.activeAdapter.sync({ force: true }).catch(() => null);
        if (snapshot) core.applyServerSnapshot(snapshot);
        set({ busyId: '', error: err.message });
        core.showServerProblem(err);
        return false;
      }
    },

    async undoMessage(undoId, messageId = '') {
      if (!undoId) return false;
      set({ busyId: messageId || undoId, error: '' });
      try {
        await call('undo', { id: undoId });
        const nextUndo = { ...state.messages.undoById };
        if (messageId) delete nextUndo[messageId];
        else for (const [k, v] of Object.entries(nextUndo)) if (v === undoId) delete nextUndo[k];
        set({ busyId: '', undoById: nextUndo });
        core.setToast('Answer undone.', false);
        return true;
      } catch (err) {
        set({ busyId: '', error: err.message });
        core.showServerProblem(err);
        return false;
      }
    },

    async dismissMessage(id) {
      try {
        await call('seen', { id });
        return true;
      } catch (err) {
        core.showServerProblem(err);
        return false;
      }
    },

    async removeMessage(id) {
      try {
        const res = await call('remove', { id });
        const undoId = res?.undo || '';
        core.setToast('Message removed.', false, undoId ? { label: 'Undo', action: () => void core.actions.undoMessage(undoId) } : undefined);
        return true;
      } catch (err) {
        core.showServerProblem(err);
        return false;
      }
    },

    async removeMessagesFromAgent(agentId) {
      try {
        await call('drop', { agent: agentId });
        return true;
      } catch (err) {
        core.showServerProblem(err);
        return false;
      }
    },

    async setAgentUrgent(id, allowUrgent) {
      try {
        await call('settings', { agentUrgent: { id, allowUrgent } });
        core.setToast(allowUrgent ? 'Urgent alerts switched on for this agent.' : 'Urgent alerts switched off for this agent.', false);
        return true;
      } catch (err) {
        core.showServerProblem(err);
        return false;
      }
    },

    async updateMessageNotices(notices) {
      try {
        await call('settings', { notices });
        return true;
      } catch (err) {
        core.showServerProblem(err);
        return false;
      }
    },

    toggleMessageResults() {
      set({ resultsOpen: !state.messages.resultsOpen });
    },

    expandAgentMessages(agentKey) {
      if (!agentKey || state.messages.expandedAgents.includes(agentKey)) return;
      set({ expandedAgents: [...state.messages.expandedAgents, agentKey] });
    },
  };
}
