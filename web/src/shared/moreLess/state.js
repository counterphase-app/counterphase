import { findReasons } from './reasons.js';
import { applyFelt, feelInDemo, feltIds, withoutItem } from './demo.js';

/** "More like this" and "Less like this": what the person said, and one Undo for it in the same order as everything else. */
export function moreLessSlice(core) {
  const { state, own, isServer, prefs } = core;
  Object.assign(state, {
    /** @type {null | { list: any[], felt: Record<string, 'more' | 'less'>, proposals: any[], waiting: number, away?: string }} */
    rules: null,
  });
  own.felt = isServer ? [] : prefs.get('felt', []);
  let seen = {};

  /** Where an item stands, and why. A thumb on the Brief changes it for the next look, not under the person's hand. */
  const placeOf = ({ lowered, ruledBy, priority, sortOrder, feedPlace, forYouPick, lowPriority, why }) => ({ lowered, ruledBy, priority, sortOrder, feedPlace, forYouPick, lowPriority, why });
  let stood = {};
  function asItStood(items) {
    const felt = state.section === 'today' ? state.briefFelt : null;
    if (!felt) return items;
    if (stood.items !== items || stood.felt !== felt) {
      const shown = items.map((item) => {
        const was = felt.get(item.id);
        return !was || (Boolean(was.lowered) === Boolean(item.lowered) && was.ruledBy === item.ruledBy) ? item : { ...item, ...placeOf(was) };
      });
      stood = { items, felt, shown };
    }
    return stood.shown;
  }

  core.ruledItems = () => asItStood(ruled());
  /** The items as the demo shows them now. On a server they arrive in their order. */
  const ruled = () => {
    if (isServer || core.isReaderSession() || !own.felt.length) return state.items;
    if (seen.items !== state.items || seen.felt !== own.felt) seen = { items: state.items, felt: own.felt, ruled: applyFelt(state.items, own.felt) };
    return seen.ruled;
  };
  core.feltNow = () => (isServer ? state.rules?.felt || {} : core.isReaderSession() ? {} : feltIds(own.felt));
  core.keepFelt = (felt) => {
    own.felt = felt;
    prefs.set('felt', felt);
  };

  const call = async (name, body) => {
    const adapter = own.activeAdapter;
    const mark = adapter.snapshotMark?.();
    const answer = await adapter.callFeature(`/api/rules/${name}`, body);
    // A poll asked before this change still has the rules as they were, and would undo it on the page when it lands:
    // after Undo of “More of”, + then took the choice away instead (Test 8.1).
    if (answer?.rules && mark !== undefined) adapter.discardSnapshotsUpTo(mark);
    return answer;
  };
  const follow = (answer) => {
    if (answer.rules) state.rules = answer.rules;
    return answer;
  };

  /**
   * A change that the server can take back. It is in the list of Undo from the first moment, so that Z right after it
   * means this one.
   * @param {string} label @param {() => Promise<any>} work   Answers with the change
   */
  core.changeRules = async (label, work) => {
    const step = { change: null, done: null };
    core.pushUndo(label);
    Object.assign(state.undoStack.at(-1), { step });
    const isThis = (entry) => entry.step === step;
    step.done = (async () => {
      try {
        const answer = follow(await work(step));
        step.change = answer.said?.change ?? answer.change ?? null;
        return answer;
      } catch (err) {
        state.undoStack = state.undoStack.filter((entry) => !isThis(entry));
        core.showServerProblem(err);
        return null;
      }
    })();
    const answer = await step.done;
    if (answer && state.undoStack.some(isThis)) state.undoStack.find(isThis).label = answer.said?.label || label;
    return answer && { ...answer, step };
  };

  core.undoStep = async ({ step, label }) => {
    // What another feature changed, it also takes back.
    if (step.undo) return step.undo();
    if (step.felt) core.keepFelt(step.felt);
    else {
      await step.done;
      if (!step.change) return;
      try {
        follow(await call('undo', { change: step.change }));
      } catch (err) {
        return core.showServerProblem(err);
      }
    }
    core.setToast(`Undid: ${label}`, state.undoStack.length > 0);
    core.ensureSelection();
    core.notify();
    if (isServer) await core.actions.syncServer();
  };

  function show(said, step) {
    core.setToast(said.label, true);
    Object.assign(state.toast, { said, step });
  }

  function feelHere(id, wish, reason) {
    const shown = state.toast?.said;
    // Another reason belongs to the same click, so one Undo takes back both.
    const isSame = reason && shown?.id === id && shown.wish === wish && state.undoStack.at(-1)?.step === state.toast.step;
    const { felt, said } = feelInDemo(core.ruledItems(), own.felt, { id, wish, reason });
    if (!isSame) {
      core.pushUndo(said.label);
      state.undoStack.at(-1).step = { felt: own.felt };
    }
    const entry = state.undoStack.at(-1);
    entry.label = said.label;
    core.keepFelt(felt);
    show(said, entry.step);
    core.notify();
  }

  /** @param {string} [notice]   Said in place of the card with the other reasons */
  async function feelOnServer(id, wish, reason, notice) {
    const shown = state.toast?.said;
    const last = state.undoStack.at(-1);
    let answer;
    if (reason && shown?.id === id && shown.wish === wish && last?.step && last.step === state.toast.step) {
      try {
        answer = { ...follow(await call('feel', { id, wish, reason })), step: last.step };
      } catch (err) {
        return core.showServerProblem(err);
      }
      last.step.change = answer.said.change;
      last.label = answer.said.label;
    } else answer = await core.changeRules(wish === 'more' ? 'More like this' : 'Less like this', () => call('feel', { id, wish, ...(reason ? { reason, amend: false } : {}) }));
    if (!answer) return;
    const isCurrent = () => state.undoStack.some(({ step }) => step === answer.step);
    // Z can have been faster.
    if (isCurrent()) {
      if (notice) core.setToast(notice, true);
      else show(answer.said, answer.step);
    }
    core.notify();
    await core.actions.syncServer();
    if (answer.said.isRefining) await refine(answer, isCurrent);
  }

  /** The AI may have found a better reason. The card says what is true now, and stays where it is. */
  async function refine({ said, step }, isCurrent) {
    const better = await call('refined', { id: said.id }).then(follow, () => null);
    const isShown = state.toast?.step === step && isCurrent();
    if (better?.said && isCurrent()) {
      step.change = better.said.change;
      state.undoStack.find((entry) => entry.step === step).label = better.said.label;
    }
    if (isShown) state.toast = { ...state.toast, message: better?.said?.label || said.label, said: better?.said || { ...said, isRefining: false } };
    core.notify();
    if (better?.said && better.said.label !== said.label) await core.actions.syncServer();
  }

  /** Several items, or one with its reason, as one change: one Undo takes all of it back, the last first. */
  async function feelEach(targets, wish, notice) {
    const changes = [];
    const step = { undo: async () => {
      await step.done;
      try {
        for (const change of changes.toReversed()) follow(await call('undo', { change }));
      } catch (err) {
        core.showServerProblem(err);
      }
      core.setToast(`Undid: ${notice}`, state.undoStack.length > 0);
      core.notify();
      await core.actions.syncServer();
    }, done: /** @type {any} */ (null) };
    core.pushUndo(notice);
    Object.assign(state.undoStack.at(-1), { step });
    step.done = (async () => {
      // With its reason named, no AI is asked for a better one.
      for (const { id, reason } of targets) changes.push(follow(await call('feel', { id, wish, reason, amend: false })).said.change);
    })().catch((err) => {
      if (!changes.length) state.undoStack = state.undoStack.filter((entry) => entry.step !== step);
      core.showServerProblem(err);
    });
    await step.done;
    if (changes.length === targets.length && state.undoStack.some((entry) => entry.step === step)) core.setToast(notice, true);
    core.notify();
    await core.actions.syncServer();
  }

  return {
    /**
     * A thumb on the Brief: the same choice as `feel`, said in one quiet line. The page stays as it is until the person
     * leaves the Brief. The same again takes it back.
     * @param {{ id: string, reason?: string }[]} targets @param {'more' | 'less'} wish
     */
    async feelOnBrief(targets, wish, notice = `Noted: ${wish} like this`) {
      const now = new Map(core.ruledItems().map((item) => [item.id, item]));
      const known = targets.filter(({ id }) => canFeel(now.get(id)));
      if (!known.length || core.guardReadOnly()) return;
      const felt = core.feltNow();
      const left = known.filter(({ id }) => felt[id] !== wish);
      if (!left.length && known.length > 1) return;
      state.briefFelt = now;
      if (!left.length) return this.forgetFelt(known[0].id);
      if (isServer) {
        if (left.length === 1 && !left[0].reason) return feelOnServer(left[0].id, wish, undefined, notice);
        return feelEach(left.map(({ id, reason }) => ({ id, reason: reason || findReasons(now.get(id), wish)[0].id })), wish, notice);
      }
      core.pushUndo(notice);
      state.undoStack.at(-1).step = { felt: own.felt };
      for (const { id, reason } of left) core.keepFelt(feelInDemo(ruled(), own.felt, { id, wish, reason }).felt);
      core.setToast(notice, true);
      core.notify();
    },

    /** @param {string} id @param {'more' | 'less'} wish @param {string} [reason]   One of those that were offered */
    async feel(id = state.selectedId, wish, reason) {
      const item = state.items.find((one) => one.id === id);
      if (!canFeel(item) || core.guardReadOnly()) return;
      if (!reason && core.feltNow()[id] === wish) return this.forgetFelt(id);
      if (state.briefFelt?.has(id)) {
        state.briefFelt = new Map(state.briefFelt);
        state.briefFelt.delete(id);
      }
      core.holdPlace(id);
      return isServer ? feelOnServer(id, wish, reason) : feelHere(id, wish, reason);
    },

    /** Takes back what was said about an item, whenever that was. */
    async forgetFelt(id) {
      if (core.guardReadOnly()) return;
      const label = 'Choice removed';
      core.holdPlace(id);
      if (isServer) {
        if (!(await core.changeRules(label, () => call('forget', { id })))) return;
      } else {
        core.pushUndo(label);
        state.undoStack.at(-1).step = { felt: own.felt };
        core.keepFelt(withoutItem(own.felt, id));
      }
      core.setToast(label, true);
      core.notify();
      if (isServer) await core.actions.syncServer();
    },

    /** One item that a rule hides is shown again. The rule stays. */
    async showHidden(id) {
      if (!(await core.changeRules('Showed one item again', () => call('show', { id })))) return;
      core.setToast('Back in its place. The rule stays.', true);
      core.notify();
      await core.actions.syncServer();
    },
  };
}

/** Notes and the calendar are the person's own, so there is nothing to have less of. */
export const canFeel = (item) => Boolean(item) && !['note', 'event'].includes(item.kind);

const MATTERED_KINDS = ['reading', 'podcast', 'video', 'social'];
/** Public feed items in server mode when learning is available. Also works on missed items in Done, Later or Saved. */
export const canMatter = (state, item) =>
  Boolean(state?.isServerMode && state.server?.ai && !state.isReadOnly && item && !item.private && !item.hiddenBy && MATTERED_KINDS.includes(item.kind));
