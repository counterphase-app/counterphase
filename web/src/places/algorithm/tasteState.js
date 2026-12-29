import { canMatter } from '../../shared/moreLess/state.js';
import { truncate } from '../../shared/text.js';

/** What was learnt from the person. It is fetched when they look at it, and after each change that they make there. */
export function tasteSlice(core) {
  const { state, own, isServer } = core;
  Object.assign(state, {
    /** `open` is the line that shows its items, `whole` the groups that show all of their lines. */
    taste: { data: null, open: /** @type {string | null} */ (null), whole: /** @type {string[]} */ ([]), isBusy: false, problem: '' },
    localLabels: { data: null, isBusy: false, problem: '', formError: '' },
  });
  const set = (patch) => {
    state.taste = { ...state.taste, ...patch };
    core.notify();
  };
  const setLabels = (patch) => {
    state.localLabels = { ...state.localLabels, ...patch };
    core.notify();
  };
  const call = (path, body) => own.activeAdapter.callFeature(path, body);

  /** One at a time. A second click while the first is on its way would be about a line that is gone. */
  let running = /** @type {Promise<any>} */ (Promise.resolve());
  function attempt(work) {
    if (state.taste.isBusy) return Promise.resolve(false);
    return (running = run(work));
  }
  async function run(work) {
    set({ isBusy: true });
    try {
      await work();
      return true;
    } catch (err) {
      core.showServerProblem(err);
      return false;
    } finally {
      set({ isBusy: false });
    }
  }

  /** The rest of the page follows on its own. The list itself is free again at once. */
  const andFollow = async (work) => {
    const isDone = await work;
    if (isDone) void core.actions.syncServer();
    return isDone;
  };

  const change = (label, path, body) => andFollow(attempt(async () => {
    const { taste, undo } = await call(path, body);
    set({ data: taste, open: null });
    if (undo) {
      core.pushUndo(label);
      Object.assign(state.undoStack.at(-1), { step: { undo: () => takeBack(undo, label) } });
    }
    core.setToast(label, Boolean(undo));
    core.notify();
  }));

  /** It has left the list of Undo by now, so it waits for its turn instead of being dropped. */
  async function takeBack(undo, label) {
    while (state.taste.isBusy) await running;
    return andFollow(attempt(() => undoOne(undo, label)));
  }
  async function undoOne(undo, label) {
    const { taste } = await call('/api/ai/learning/undo', { undo });
    set({ data: taste });
    core.setToast(`Undid: ${label}`, state.undoStack.length > 0);
    core.notify();
  }

  const lineOf = (id) => [...(state.taste.data?.lines || []), ...(state.taste.data?.about || [])].find((line) => line.id === id);
  const short = (name) => `“${truncate(name, 40)}”`;
  const withoutMattered = ({ mattered: _mattered, ...rest }) => rest;
  const setItemMattered = (id, isMattered) => {
    state.items = state.items.map((item) => (item.id === id ? (isMattered ? { ...item, mattered: true } : withoutMattered(item)) : item));
  };

  return {
    async loadTaste() {
      if (!isServer || !state.server?.ai) return;
      try {
        set({ data: (await call('/api/ai/taste')).taste, problem: '' });
      } catch (err) {
        set({ problem: err.message });
      }
    },
    /** It can have been changed elsewhere, such as in the AI settings above it. */
    loadTasteIfShown() {
      if (state.section === 'settings' && state.settings.section === 'you') {
        void this.loadTaste();
        void this.loadLocalLabels();
        void this.loadGoalsIfShown?.();
      }
    },
    async loadLocalLabels() {
      if (!isServer || !state.server?.ai) return;
      try {
        const answer = await call('/api/ai/labels');
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        setLabels({ data: answer.labels, problem: '' });
      } catch (err) {
        setLabels({ problem: err.message });
      }
    },
    async setLocalLabelsOff(off) {
      if (!isServer || !state.server?.ai || core.guardReadOnly()) return false;
      setLabels({ isBusy: true, problem: '' });
      try {
        const answer = await call('/api/ai/labels/off', { off: Boolean(off) });
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        setLabels({ data: answer.labels, isBusy: false });
        core.setToast(off ? 'Local labels are off. Your label rules stay.' : 'Local labels are back on.');
        void core.actions.syncServer();
        return true;
      } catch (err) {
        setLabels({ isBusy: false, problem: err.message });
        core.showServerProblem(err);
        return false;
      }
    },
    async clearLocalLabels() {
      if (!isServer || !state.server?.ai || core.guardReadOnly()) return false;
      setLabels({ isBusy: true, problem: '' });
      try {
        const answer = await call('/api/ai/labels/clear', {});
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        setLabels({ data: answer.labels, isBusy: false });
        core.setToast('Local labels cleared. Your label rules stay.');
        void core.actions.syncServer();
        return true;
      } catch (err) {
        setLabels({ isBusy: false, problem: err.message });
        core.showServerProblem(err);
        return false;
      }
    },
    async addLabelRule({ matchType, value, label }) {
      if (!isServer || !state.server?.ai || core.guardReadOnly()) return false;
      setLabels({ isBusy: true, formError: '' });
      try {
        const answer = await call('/api/ai/labels/rules', { matchType, value, label });
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        setLabels({ data: answer.labels, isBusy: false, formError: '' });
        core.setToast('Label rule saved.');
        void core.actions.syncServer();
        return true;
      } catch (err) {
        setLabels({ isBusy: false, formError: err.message });
        return false;
      }
    },
    async removeLabelRule(id) {
      if (!isServer || !state.server?.ai || core.guardReadOnly()) return false;
      setLabels({ isBusy: true, problem: '' });
      try {
        const answer = await call('/api/ai/labels/rules/remove', { id });
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        setLabels({ data: answer.labels, isBusy: false });
        core.setToast('Label rule removed.');
        void core.actions.syncServer();
        return true;
      } catch (err) {
        setLabels({ isBusy: false, problem: err.message });
        core.showServerProblem(err);
        return false;
      }
    },
    openTaste: (id) => set({ open: state.taste.open === id ? null : id }),
    showAllTaste: (group) => set({ whole: [...state.taste.whole, group] }),

    /** With `actions` also what the person did with the items, so that it counts nowhere any more. */
    forgetTaste(id, { actions = false } = {}) {
      const line = lineOf(id);
      return line && change(`Forgot ${short(line.name)}${actions ? ' and what you did' : ''}`, '/api/ai/learning/forget', { id, ...(actions ? { actions } : {}) });
    },
    setTasteWrong(id, wrong) {
      const line = wrong ? lineOf(id) : state.taste.data?.corrected.find((one) => one.id === id);
      return line && change(wrong ? `Not true: ${short(line.name)}` : `Took back your correction of ${short(line.name)}`, '/api/ai/taste/wrong', { id, wrong });
    },
    joinSubjects: (name, as) => change(as ? `${short(name)} is the same as ${short(as)}` : `${short(name)} stands on its own again`, '/api/ai/taste/same', { name, as }),

    /** It can have left the lists since. Then it comes back to where it was. */
    async openEvidence(id, { isNarrow }) {
      try {
        if (!state.items.some((item) => item.id === id)) {
          await call('/api/keep/show', { id });
          await core.actions.syncServer();
        }
        core.actions.openInPlace(id, { isNarrow });
      } catch (err) {
        core.showServerProblem(err);
      }
    },

    /** A wish of the person, so it wins over everything that was learnt. */
    lessOfTaste(id) {
      const line = lineOf(id);
      return line?.less && attempt(async () => {
        const answer = await core.changeRules(`Less of ${line.name}`, () => call('/api/rules/want', { what: line.less }));
        if (!answer) return;
        set({ open: null });
        core.setToast(answer.label, true);
        core.notify();
        await core.actions.syncServer();
      });
    },

    /** One click tells learning that an item mattered, including items in Done, Later or Saved. Undoable. */
    async toggleMattered(id = state.selectedId) {
      const nowState = core.getState();
      const target = state.items.find((item) => item.id === id) || (nowState.selectedItem?.id === id ? nowState.selectedItem : null);
      if (!target || !canMatter(nowState, target) || core.guardReadOnly()) return false;
      const undo = Boolean(target.mattered);
      const next = !undo;
      const label = undo ? 'Removed “This mattered”' : 'Marked “This mattered”';
      const step = { undo: null };
      core.pushUndo(label);
      const entry = state.undoStack.at(-1);
      Object.assign(entry, { step });
      setItemMattered(id, next);
      core.notify();
      const pending = call('/api/ai/mattered', { id, ...(undo ? { undo: true } : {}) });
      step.undo = async () => {
        try {
          await pending.catch(() => null);
          const back = await call('/api/ai/mattered', { id, ...(next ? { undo: true } : {}) });
          setItemMattered(id, Boolean(back.mattered));
          core.setToast(`Undid: ${label}`, state.undoStack.length > 0);
          core.notify();
          void core.actions.syncServer();
        } catch (err) {
          core.showServerProblem(err);
        }
      };
      try {
        const answer = await pending;
        const actual = Boolean(answer.mattered);
        setItemMattered(id, actual);
        if (!answer.found || actual !== next) {
          state.undoStack = state.undoStack.filter((one) => one !== entry);
          core.setToast(answer.text || label, false);
          core.notify();
          return false;
        }
        core.setToast(undo ? 'Removed “This mattered”.' : 'Marked “This mattered”.', true);
        core.notify();
        void core.actions.syncServer();
        return true;
      } catch (err) {
        state.undoStack = state.undoStack.filter((one) => one !== entry);
        setItemMattered(id, undo);
        core.showServerProblem(err);
        core.notify();
        return false;
      }
    },

    /** Person-only: turns learning off or back on, removing learned ranking effects when off. */
    async setLearningOff(off) {
      if (!isServer || !state.server?.ai || core.guardReadOnly()) return false;
      try {
        const answer = await call('/api/ai/learning/off', { off: Boolean(off) });
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        core.setToast(off ? 'Learning is off. Your topics and rules still apply.' : 'Learning is back on.');
        core.notify();
        void this.loadTasteIfShown();
        void this.loadPeopleIfShown?.();
        void core.actions.syncServer();
        return true;
      } catch (err) {
        core.showServerProblem(err);
        return false;
      }
    },

    /** Person-only: clears all learned evidence and derived results, keeping explicit wishes. */
    async resetLearning() {
      if (!isServer || !state.server?.ai || core.guardReadOnly()) return false;
      try {
        const answer = await call('/api/ai/learning/reset', {});
        if (answer?.status) state.server = { ...state.server, ai: answer.status };
        core.setToast('Learning reset. Your topics and rules stay.');
        core.notify();
        void this.loadTasteIfShown();
        void this.loadPeopleIfShown?.();
        void core.actions.syncServer();
        return true;
      } catch (err) {
        core.showServerProblem(err);
        return false;
      }
    },
  };
}
