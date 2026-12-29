import { openReaderLink } from '../../reader/linkReader.js';
/** What the server keeps and the lists leave out. Find finds it. */
export function keepSlice(core) {
  const { state, own } = core;
  state.keep = {};
  const ask = (path, payload) => own.activeAdapter.callFeature(path, payload);

  let isChecking = false;
  /** An account or source was removed, maybe on another device: what this browser remembers of it goes too. */
  core.forgetRemoved = async () => {
    const at = state.server?.keep?.removedAt || 0;
    if (!at || isChecking || core.prefs.get('removedAt', 0) === at) return;
    isChecking = true;
    try {
      const ids = (state.libraryHistory || []).map((entry) => entry?.id).filter(Boolean);
      const known = ids.length ? (await ask('/api/keep/known', { ids })).ids : [];
      core.keepLibraryHistory(new Set(known), new Set(ids));
      core.prefs.set('removedAt', at);
    } catch {
      // Asked again with the next look at the server.
    } finally {
      isChecking = false;
    }
  };

  return {
    /** What they saved or wrote on something of a removed account. @param {string} id @param {{ note?: string, saved?: false }} change */
    async changeOwn(id, change) {
      if (core.guardReadOnly()) return false;
      let isDone = false;
      try {
        const { own: list } = await ask('/api/keep/own', { id, ...change });
        state.server = { ...state.server, keep: { ...state.server.keep, own: list } };
        isDone = true;
      } catch (err) {
        core.setToast(err.message, false);
      }
      core.notify();
      return isDone;
    },

    /**
     * An older item in its place when its text is still here, or else its page on the web.
     * @param {{ id: string, isHere: boolean, url?: string }} one @returns {Promise<boolean>} whether it can be opened here
     */
    async bringBack({ id, isHere, url }) {
      if (!isHere) {
        if (/^https?:\/\//i.test(url || '')) openReaderLink(url);
        else core.setToast('The text of this is gone, and it has no link.');
        core.notify();
        return false;
      }
      try {
        await ask('/api/keep/show', { id });
        await core.actions.syncServer();
        return state.items.some((item) => item.id === id);
      } catch (err) {
        core.setToast(err.message);
        core.notify();
        return false;
      }
    },
  };
}
