const WAIT_MS = 700;
/** A large backup takes a while to put in place. */
const MAX_WAIT_MS = 5 * 60_000;

/** The part of `keep` that Settings shows: how long things stay, what was changed, space and backups. */
export function keptSlice(core) {
  const { state, own, isServer } = core;
  Object.assign(state.keep, {
    /** @type {{ mailDays: number, feedDays: number } | null} */
    limits: null,
    changes: null,
    showsAllChanges: false,
    space: null,
    backups: null,
    isExporting: false,
    problem: '',
  });
  const set = (patch) => {
    state.keep = { ...state.keep, ...patch };
    core.notify();
  };
  const ask = (name, payload) => own.activeAdapter.callFeature(`/api/keep/${name}`, payload);
  const say = (text) => {
    core.setToast(text);
    core.notify();
  };
  /** For what was one click: the page says what went wrong, and shows what is true now. */
  async function attempt(work) {
    try {
      return await work();
    } catch (err) {
      say(err.message);
      return null;
    }
  }

  core.applyKept = (kept) => {
    state.keep = { ...state.keep, limits: kept?.limits ?? null };
    // The list is open, and something changed.
    if (state.section === 'settings' && state.settings.section === 'data' && state.keep.changes) void core.actions.loadKept();
  };

  const load = async () => {
    const [{ changes }, space, backups] = await Promise.all([ask('changes'), ask('space'), ask('backups')]);
    set({ changes, space, backups, problem: '' });
  };

  /** The server opens other data. The page waits for it and then shows that. */
  async function replace(name, payload) {
    const before = state.keep.backups?.replaced?.at ?? 0;
    await ask(name, payload);
    for (const end = Date.now() + MAX_WAIT_MS; Date.now() < end;) {
      await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
      // It answers nothing for a moment.
      const { replaced } = await ask('backups').catch(() => ({}));
      if (!replaced || replaced.at === before) continue;
      if (!replaced.ok) throw new Error(replaced.message);
      set({ changes: null, space: null, backups: null, found: null });
      await core.actions.syncServer();
      await core.actions.loadKept();
      return;
    }
    throw new Error('This takes longer than expected. Reload the page in a minute.');
  }

  return {
    say,
    async loadKept() {
      if (!isServer || !state.keep.limits) return;
      try {
        await load();
      } catch (err) {
        set({ problem: err.message });
      }
    },
    setKeepLimit: (name, days) => attempt(async () => {
      const { limits } = await ask('limits', { [name]: days });
      set({ limits });
      await core.actions.syncServer();
    }),
    showAllChanges: () => set({ showsAllChanges: true }),
    undoChange: (n) => attempt(async () => {
      const { changes } = await ask('changes/undo', { n });
      set({ changes });
      await core.actions.syncServer();
    }),
    clearCache: (id) => attempt(async () => set({ space: await ask('caches/clear', { id }) })),
    clearReadingCaches: () => attempt(async () => set({ space: await ask('caches/clear', { ids: ['reading.articles', 'reading.pictures'] }) })),
    setBackups: (on) => attempt(async () => set({ backups: await ask('backups/settings', { on }) })),
    lookAtBackup: (id) => attempt(() => ask(`backups/look?id=${encodeURIComponent(id)}`)),

    // These are asked for in a dialog, which says what went wrong.
    async forgetChange(n) {
      const { changes } = await ask('changes/forget', { n });
      set({ changes });
    },
    async clearSaved() {
      await ask('saved/clear', {});
      await core.actions.syncServer();
      await load();
      say('Saved is empty. You can undo this under Recently changed.');
    },
    async clearHistory() {
      await ask('history/clear', {});
      set({ found: null });
      await load();
      say('Your history is gone.');
    },
    async restoreBackup(id) {
      await replace('backups/restore', { id });
      say('This is your backup. What you had before is in the list too.');
    },
    async deleteAllData(confirm) {
      await replace('delete-all', { confirm });
      say('Everything is deleted.');
    },
    async exportEverything() {
      set({ isExporting: true });
      try {
        return await ask('export');
      } finally {
        set({ isExporting: false });
      }
    },
  };
}
