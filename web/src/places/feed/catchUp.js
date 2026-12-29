/** Catch up in the Feed: opening it, the choices made there, and keeping where the person finished. */
import { isAgentAction } from '../../shared/agentAction.js';
import { keepScreenPlace } from '../../shared/archivePlace.js';
import { hasPlayable } from '../../shared/itemType.js';
import { isCatchUp } from './catchUpOpen.js';
import { catchUpLayout, catchUpRound, catchUpRows, finishOf, foldedOf } from './catchUpRound.js';

const ROUTE = '/api/sources/catch-up';

export function catchUpSlice(core) {
  const { state, own, isServer } = core;
  /**
   * Never open by itself, and not remembered. `expanded` are the sources opened with "N more", `week` what is said
   * under each favourite, by its key.
   */
  state.catchUp = { isOpen: false, expanded: [], week: {} };
  const set = (patch) => { state.catchUp = { ...state.catchUp, ...patch }; };
  const markNow = () => state.server?.sources?.catchUp || null;
  const setMark = (catchUp) => {
    if (state.server) state.server = { ...state.server, sources: { ...(state.server.sources || {}), catchUp } };
  };
  const send = (body) => own.activeAdapter.callFeature(ROUTE, body);
  const setFolded = (catchUpFolded) => {
    if (state.server) state.server = { ...state.server, sources: { ...(state.server.sources || {}), catchUpFolded } };
  };
  const notSaved = () => {
    core.setToast('Catch up could not be saved. Try again.', false);
    core.notify();
  };

  /**
   * The person has a choice for every item, or said all are done: keeps that moment on the server. The returned marker
   * goes on the Undo entry of the action that did it, so that Undo opens the round again.
   */
  function finish() {
    const view = core.withParts(state);
    const body = finishOf(view);
    const marker = { previous: markNow(), at: null, isUndone: false, sent: Promise.resolve() };
    setMark({ at: Date.now(), known: body.known, tally: body.tally });
    marker.sent = send(body).then((answer) => {
      marker.at = answer?.changed ? answer.catchUp?.at : null;
      if (marker.isUndone) return;
      setMark(answer?.catchUp || null);
      core.notify();
    }, () => {
      if (marker.isUndone) return;
      setMark(marker.previous);
      notSaved();
    });
    return marker;
  }

  let foldTurn = 0;
  /**
   * Folds or opens the sections of these favourites, and keeps it. A selected row that is folded away is no longer
   * selected: the next one still on screen is, so that no key acts on what cannot be seen.
   */
  function foldCatchUp(keys, isFolded) {
    if (!isCatchUp(state) || core.guardReadOnly() || isAgentAction()) return;
    const before = foldedOf(state);
    const changed = keys.filter((key) => key && before.includes(key) !== isFolded);
    if (!changed.length) return;
    const rowsBefore = catchUpRows(catchUpLayout(core.withParts(state)));
    setFolded(isFolded ? [...changed, ...before] : before.filter((key) => !changed.includes(key)));
    const rows = catchUpRows(catchUpLayout(core.withParts(state)));
    const shown = new Set(rows.map(({ id }) => id));
    if (!shown.has(state.selectedId)) {
      const at = rowsBefore.findIndex(({ id }) => id === state.selectedId);
      state.selectedId = (at < 0 ? rows[0] : rowsBefore.slice(at).find(({ id }) => shown.has(id)))?.id ?? null;
      state.openedId = null;
      state.selectionIsAuto = true;
    }
    core.notify();
    // Only the answer to the last press is taken: an earlier one does not know of it yet.
    const turn = ++foldTurn;
    void send(isFolded ? { fold: changed } : { open: changed }).then((answer) => {
      if (turn === foldTurn && Array.isArray(answer?.folded)) setFolded(answer.folded);
    }, () => {
      setFolded(before);
      notSaved();
      core.notify();
    });
  }

  core.leaveCatchUp = () => {
    if (!state.catchUp.isOpen) return;
    set({ isOpen: false, expanded: [], week: {} });
    state.selectionIsAuto = true;
  };

  /** Finishes when nothing is left to choose. With `undoable`, the Undo of what was just done also takes that back. */
  core.settleCatchUp = ({ undoable = false } = {}) => {
    // Where the person finished is theirs: an agent's press does not move it.
    if (!isCatchUp(state) || core.isReadOnly() || isAgentAction()) return;
    const round = catchUpRound(core.withParts(state));
    if (!round.total || round.remaining) return;
    const marker = finish();
    const last = undoable && state.undoStack.at(-1);
    if (last) last.catchUp = marker;
  };

  /** "Up next" from the reading pane is a choice too. The row's own action finishes by itself, with its Undo. */
  let isQueuing = false;
  core.afterQueued = () => {
    if (!isQueuing) core.settleCatchUp();
  };

  core.reopenCatchUp = (marker) => {
    marker.isUndone = true;
    setMark(marker.previous);
    void marker.sent.then(async () => {
      if (!marker.at) return;
      const answer = await send({ reopen: marker.at });
      setMark(answer?.catchUp || null);
      core.notify();
    }).catch(notSaved);
  };

  return {
    openCatchUp() {
      if (!isServer) return;
      core.actions.setSection('feed');
      if (state.section !== 'feed') return;
      core.leaveTopic();
      core.clearFeedSourceLocal?.();
      set({ isOpen: true, expanded: [], week: {} });
      const view = core.withParts(state);
      state.selectedId = catchUpRows(catchUpLayout(view))[0]?.id ?? null;
      state.openedId = null;
      state.mobileDetailOpen = false;
      state.selectionIsAuto = true;
      core.settleCatchUp();
      core.notify();
    },

    setCatchUpWeek(week) {
      if (!isCatchUp(state) || JSON.stringify(week) === JSON.stringify(state.catchUp.week)) return;
      set({ week });
      core.notify();
    },

    foldCatchUp,

    /** "Fold all" or "Open all". */
    foldAllCatchUp(isFolded) {
      if (isCatchUp(state)) foldCatchUp(catchUpRound(core.withParts(state)).groups.map(({ key }) => key), isFolded);
    },

    expandCatchUp(key) {
      if (!isCatchUp(state) || state.catchUp.expanded.includes(key)) return;
      set({ expanded: [...state.catchUp.expanded, key] });
      core.notify();
    },

    /** "All N done": one source, or with no key everything, also what is folded away. */
    catchUpDone(key) {
      if (!isCatchUp(state) || core.guardReadOnly()) return;
      const groups = catchUpRound(core.withParts(state)).groups.filter((group) => !key || group.key === key);
      const ids = new Set(groups.flatMap(({ items }) => items.map(({ id }) => id)));
      if (!ids.size) return;
      const from = key ? ` from ${groups[0].name}` : '';
      core.mutateItems(`All ${ids.size} done${from}`, (items) => {
        for (const item of items) {
          if (!ids.has(item.id)) continue;
          item.status = 'done';
          item.pinned = false;
          item.briefDay = '';
        }
      }, `Marked ${ids.size} done${from}`);
    },

    /** Up next, with an Undo of its own: the queue has none. */
    catchUpUpNext(id = state.selectedId) {
      if (!isCatchUp(state) || core.guardReadOnly()) return;
      const item = state.items.find((entry) => entry.id === id);
      if (!item || !hasPlayable(item) || state.podcast.queue.includes(id)) return;
      const wasOpened = state.openedId === id;
      isQueuing = true;
      try {
        keepScreenPlace(core, {
          change() {
            core.actions.queuePodcast(id);
          },
        });
      } finally {
        isQueuing = false;
      }
      if (!state.podcast.queue.includes(id)) return;
      const undo = () => {
        core.actions.unqueuePodcast(id);
        state.selectedId = id;
        state.openedId = wasOpened ? id : null;
        core.setToast('Taken out of Up next', false);
        core.notify();
      };
      state.undoStack = [...state.undoStack, { label: 'Added to Up next', step: { undo } }];
      core.setToast('Added to Up next', true);
      core.settleCatchUp({ undoable: true });
      core.notify();
    },
  };
}
