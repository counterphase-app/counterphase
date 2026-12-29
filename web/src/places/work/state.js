import { DONE_LOOKS_LIKE_LABEL, NOT_THE_GOAL_TITLE } from '../../shared/doneLooksLike.js';
import { browserTimeZone } from '../brief/page.js';

const RETRY_MS = 5000;

/** What the person does with their tasks and projects. The server has them, and every change has an Undo. */
export function workSlice(core) {
  const { state, own } = core;
  Object.assign(state, {
    work: {
      /** Changes that the server has not answered yet, by task. `isStuck` is one that did not get through. @type {Record<string, { body: any, label: string, shows: any, isStuck?: boolean, isSending?: boolean }>} */
      unsent: {},
      open: /** @type {string[]} */ ([]), isAdding: false, error: '',
      goalEditor: /** @type {{ id: string, mode: 'edit' | 'flag', busy?: boolean, error?: string } | null} */ (null),
    },
  });
  let sentZone = '';
  let retry;
  const call = (path, body) => own.activeAdapter.callFeature(`/api/work/${path}`, body);
  const set = (patch) => {
    state.work = { ...state.work, ...patch };
    core.notify();
  };
  const without = (id) => Object.fromEntries(Object.entries(state.work.unsent).filter(([one]) => one !== id));

  function offerUndo(label, id) {
    if (id) {
      core.pushUndo(label);
      Object.assign(state.undoStack.at(-1), { step: { undo: () => undo(id) } });
    }
    core.setToast(label, Boolean(id));
    core.notify();
  }
  async function undo(id) {
    if (await send('undo', { id })) core.setToast('Undone', false);
    core.notify();
  }
  /** @returns {Promise<any>} Null when it did not work */
  async function send(path, body, label = '') {
    if (core.guardReadOnly?.()) return null;
    try {
      const answer = await call(path, body);
      if (label) offerUndo(label, answer.undo);
      await core.actions.syncServer();
      return answer;
    } catch (err) {
      core.showServerProblem(err);
      return null;
    }
  }

  /** It shows at once. When the server can’t be reached it stays, says so, and goes as soon as the server answers. */
  async function change(id, body, label, shows) {
    if (core.guardReadOnly?.()) return;
    const mine = { body: { ...state.work.unsent[id]?.body, ...body }, label, shows: { ...state.work.unsent[id]?.shows, ...shows } };
    set({ unsent: { ...state.work.unsent, [id]: mine } });
    await post(id, mine);
  }
  async function post(id, mine) {
    try {
      const answer = await call('change', { id, ...mine.body });
      offerUndo(mine.label, answer.undo);
      await core.actions.syncServer();
      // Something newer about the same task is on its own way.
      if (state.work.unsent[id] === mine) set({ unsent: without(id) });
    } catch (err) {
      if (state.work.unsent[id] !== mine) return;
      if (err.code === 'rejected') set({ unsent: without(id) });
      else {
        set({ unsent: { ...state.work.unsent, [id]: { ...mine, isStuck: true, isSending: false } } });
        clearTimeout(retry);
        retry = setTimeout(sendStuck, RETRY_MS);
      }
      core.showServerProblem(err);
    }
  }

  function sendStuck() {
    for (const [id, stuck] of Object.entries(state.work.unsent)) {
      if (!stuck.isStuck || stuck.isSending) continue;
      const mine = { ...stuck, isSending: true };
      state.work = { ...state.work, unsent: { ...state.work.unsent, [id]: mine } };
      void post(id, mine);
    }
  }

  /** From the snapshot of the server, so it answers again. */
  core.applyWork = (work) => {
    if (!work) return;
    const zone = browserTimeZone();
    if (zone !== work.zone && zone !== sentZone) {
      sentZone = zone;
      void call('settings', { zone }).then(() => core.actions.syncServer(), () => { sentZone = ''; });
    }
    sendStuck();
  };

  const WHEN = { today: 'For today', week: 'Moved to this week', later: 'Moved to later' };
  return {
    tickTask: (id, isDone) => change(id, { state: isDone ? 'done' : 'todo' }, isDone ? 'Ticked off' : 'Open again', { state: isDone ? 'done' : 'todo', doneBy: 'person', ...(isDone ? { group: 'today' } : {}) }),
    setTaskState: (id, at, label) => change(id, { state: at }, label, { state: at }),
    /** With the day that the page shows, because it can arrive after midnight. @param {'today' | 'week' | 'later'} when */
    planTask: (id, when) => change(id, { when, day: when === 'later' ? '' : state.server.work.today }, WHEN[when], { group: when, place: undefined }),
    keepProposal: (id, isProject) => send('change', { id, state: isProject ? 'running' : 'todo' }, 'Kept'),
    dropProposal: (id) => send('remove', { id }, 'Dropped'),
    /** A tick in the list that could not be given to one line. It is read. */
    forgetLost: (id) => send('remove', { id }),
    removeWork: (id) => send('remove', { id }, 'Removed'),
    finishProject: (id) => send('change', { id, state: 'finished' }, 'Finished'),
    moveTask: (id, direction) => send('move', { id, direction }, `Moved ${direction}`),
    /** @param {boolean} isOn @param {string} [agent]   It is approved too @returns {Promise<any>} */
    switchWork: (isOn, agent) => send('settings', { isOn, ...(agent ? { agent } : {}) }),
    /** @param {'new_chats' | 'when_asked' | 'off'} scope @param {string} [agent] @returns {Promise<any>} */
    setWorkScope: (scope, agent) => send('settings', { scope, isOn: scope !== 'off', ...(agent ? { agent } : {}) }),
    /** @param {string} path   Empty to stop reading it */
    useWorkFile: (path) => send('file', { path }),
    /** @param {{ listAgent?: string, close?: string, open?: string }} choice */
    chooseForList: (choice) => send('settings', choice),
    shareWork: (isShared) => send('settings', { isShared }),
    removeFromAgent: (agent) => send('drop', { agent }, 'Removed what it had sent'),
    foldWork: (name) => set({ open: state.work.open.includes(name) ? state.work.open.filter((one) => one !== name) : [...state.work.open, name] }),
    openWorkGoalEditor: (id, mode) => {
      if (!id || !['edit', 'flag'].includes(mode)) return;
      set({ goalEditor: { id, mode, busy: false, error: '' } });
    },
    closeWorkGoalEditor: () => {
      if (!state.work.goalEditor) return;
      set({ goalEditor: null });
    },
    async saveWorkDoneLooksLike(id, text) {
      if (core.guardReadOnly?.()) return false;
      set({ goalEditor: { id, mode: 'edit', busy: true, error: '' } });
      try {
        const answer = await call('change', { id, doneLooksLike: text });
        offerUndo(`Saved “${DONE_LOOKS_LIKE_LABEL}”`, answer.undo);
        await core.actions.syncServer();
        set({ goalEditor: null });
        return true;
      } catch (err) {
        set({ goalEditor: { id, mode: 'edit', busy: false, error: err?.message || `Couldn’t save “${DONE_LOOKS_LIKE_LABEL}”.` } });
        return false;
      }
    },
    async flagWorkNotTheGoal(id, note = '') {
      if (core.guardReadOnly?.()) return false;
      set({ goalEditor: { id, mode: 'flag', busy: true, error: '' } });
      try {
        const answer = await call('not-the-goal', { id, ...(note ? { note } : {}) });
        offerUndo(NOT_THE_GOAL_TITLE.replace(/^Tell your agent/, 'Told your agent'), answer.undo);
        await core.actions.syncServer();
        set({ goalEditor: null });
        return true;
      } catch (err) {
        set({ goalEditor: { id, mode: 'flag', busy: false, error: err?.message || 'Couldn’t tell your agent.' } });
        return false;
      }
    },
    /** @returns {Promise<boolean>} */
    async addTask(title) {
      if (core.guardReadOnly?.() || state.work.isAdding) return false;
      set({ isAdding: true, error: '' });
      try {
        const { undo: id } = await call('add', { title });
        offerUndo('Added for today', id);
        await core.actions.syncServer();
        set({ isAdding: false });
        return true;
      } catch (err) {
        // The words stay in the field.
        set({ isAdding: false, error: err.code === 'rejected' ? err.message : 'Not saved. Counterphase does not answer. Try again in a moment.' });
        return false;
      }
    },
    async copyWorkPrompt(copiedToast = 'Copied sentence for your agent.') {
      const sentence = 'My tasks and projects are kept in Counterphase: begin with list_work, and keep them up to date with update_work.';
      try {
        await navigator.clipboard.writeText(sentence);
        core.setToast?.(copiedToast, false);
      } catch {
        core.setToast?.('Copy: My tasks and projects are kept in Counterphase.', false);
      }
      core.notify();
    },
  };
}
