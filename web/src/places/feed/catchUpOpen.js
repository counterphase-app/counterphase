/** Whether "Catch up" is the list on screen. On its own, so that the Feed's looks can ask without loading the rules. */
export const isCatchUp = (state) => Boolean(state.catchUp?.isOpen) && state.section === 'feed'
  && state.statusFilter === 'active' && !(state.query || '').trim();
