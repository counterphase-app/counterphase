/** What the person decides about the agents that connected. The server has the list, and never sends a key. */
export function agentsSlice(core) {
  const { state, own } = core;
  Object.assign(state, { agentWork: { busyId: '', renamingId: '', error: '' } });
  const set = (patch) => {
    state.agentWork = { ...state.agentWork, ...patch };
    core.notify();
  };

  /** @returns {Promise<string>} What went wrong, in words that can be shown, or nothing */
  async function call(name, body) {
    if (state.agentWork.busyId) return '';
    set({ busyId: body.id, error: '' });
    let problem = '';
    try {
      const { list, lostAt } = await own.activeAdapter.callFeature(`/api/agents/${name}`, body);
      state.server = { ...state.server, agents: { list, lostAt } };
    } catch (err) {
      problem = err.message;
      if (err.code !== 'rejected') core.showServerProblem(err);
    }
    set({ busyId: '' });
    if (!problem) void core.actions.syncServer();
    return problem;
  }
  const nameOf = (id) => state.server.agents?.list.find((agent) => agent.id === id)?.name || '';

  async function decide(name, body, done) {
    const problem = await call(name, body);
    core.setToast(problem || done(nameOf(body.id)), false);
    core.notify();
  }

  return {
    approveAgent: (id) => decide('approve', { id }, (name) => `${name} is approved.`),
    async removeAgent(id, { withWork = false, withMessages = false } = {}) {
      await decide('remove', { id }, (name) => `${name} can no longer read or change anything.`);
      const isRemoved = state.server.agents.list.some((one) => one.id === id && one.state === 'removed');
      if (isRemoved && withWork) await core.actions.removeFromAgent(id);
      if (isRemoved && withMessages) await core.actions.removeMessagesFromAgent(id);
    },
    muteAgent: (id, isMuted) => decide('mute', { id, isMuted }, (name) => (isMuted ? `${name} is muted.` : `${name} can suggest things again.`)),
    letAgentUsePage: (id, usesPage) => decide('page', { id, usesPage }, (name) => (usesPage ? `${name} can use the page.` : `${name} can’t use the page any more.`)),
    /** Without an id the form closes. */
    startAgentName: (id = '') => set({ renamingId: id, error: '' }),
    async renameAgent(id, name) {
      const error = await call('rename', { id, name });
      set(error ? { error } : { renamingId: '' });
      return !error;
    },
  };
}
