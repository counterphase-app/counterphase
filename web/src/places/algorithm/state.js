import { writeSavedInterests } from '../../shared/storage.js';
import { truncate } from '../../shared/text.js';
import { MAX_INTERESTS, computeInterestMatches, normalizeInterestKey, normalizeInterestsList, parseInterestInput } from '../../state/interests.js';

export const MAX_INTEREST_UNDO = 20;

export function algorithmSlice(core) {
  const { state, own, interestStorage } = core;
  Object.assign(state, {
    interests: [...own.demoInterests],
    /** Topics and sources to show less of. Only in `counterphase serve`, which keeps and applies them. */
    less: /** @type {string[]} */ ([]),
    suggestionBusy: /** @type {number | null} */ (null),
    interestsEditorOpen: false,
    interestNotice: /** @type {string | null} */ (null),
  });

  function getActiveInterestUndo() {
    return core.isReaderSession() ? own.snapshotInterestUndo : own.demoInterestUndo;
  }

  function setActiveInterestUndo(nextStack) {
    if (core.isReaderSession()) {
      own.snapshotInterestUndo = nextStack;
    } else {
      own.demoInterestUndo = nextStack;
    }
  }

  function setActiveInterests(nextList) {
    const clean = normalizeInterestsList(nextList);
    if (core.isReaderSession()) {
      own.snapshotInterests = clean;
      state.interests = [...clean];
      // Snapshot & live reader interests stay strictly in memory — never touch browser storage.
    } else {
      own.demoInterests = clean;
      state.interests = [...clean];
      writeSavedInterests(interestStorage, clean);
      void core.renewFrontPage('topics');
    }
  }

  function pushInterestUndo(label) {
    const prev = [...state.interests];
    const next = [...getActiveInterestUndo().slice(-(MAX_INTEREST_UNDO - 1)), { label, interests: prev }];
    setActiveInterestUndo(next);
  }

  function currentMatches() {
    const items = core.ruledItems();
    if (own.cachedItems !== items || own.cachedTopics !== state.interests) {
      // Asking for less of something wins over a topic that the same item also matches.
      own.matchesById = computeInterestMatches(items.filter((item) => !item.lowered), state.interests);
      own.cachedItems = items;
      own.cachedTopics = state.interests;
    }
    return own.matchesById;
  }

  Object.assign(core, { getActiveInterestUndo, setActiveInterestUndo, setActiveInterests, pushInterestUndo, currentMatches });

  return {
    addInterest(rawInput) {
      if (core.isLiveDisconnected()) {
        return { ok: false, added: [], reason: 'disconnected' };
      }
      const candidates = parseInterestInput(rawInput);
      if (candidates.length === 0) {
        state.interestNotice = 'Enter a topic word or phrase (letters or numbers).';
        core.notify();
        return { ok: false, added: [], reason: 'empty' };
      }

      const existingKeys = new Set(state.interests.map((item) => normalizeInterestKey(item)));
      const added = [];
      let hitDuplicate = false;
      let hitLimit = false;

      for (const candidate of candidates) {
        const key = normalizeInterestKey(candidate);
        if (!key) continue;
        if (existingKeys.has(key)) {
          hitDuplicate = true;
          continue;
        }
        if (state.interests.length + added.length >= MAX_INTERESTS) {
          hitLimit = true;
          break;
        }
        existingKeys.add(key);
        added.push(candidate);
      }

      if (added.length === 0) {
        if (hitLimit) {
          state.interestNotice = `Up to ${MAX_INTERESTS} topic interests can be active at once.`;
          core.notify();
          return { ok: false, added: [], reason: 'limit' };
        }
        state.interestNotice = hitDuplicate ? 'That topic is already in your interests.' : null;
        core.notify();
        return { ok: false, added: [], reason: 'duplicate' };
      }

      const label = added.length === 1 ? `Added interest "${added[0]}"` : `Added ${added.length} topic interests`;
      pushInterestUndo(label);
      setActiveInterests([...state.interests, ...added]);
      core.syncCustomizationReviewDiff();
      state.interestNotice = hitLimit
        ? `Added ${added.length}; limit is ${MAX_INTERESTS} topics.`
        : null;
      core.ensureSelection();
      const scope = core.isReaderSession() ? 'Session only' : 'Saved locally';
      const toastLabel =
        added.length === 1
          ? `Added interest "${truncate(added[0], 26)}" · ${scope}`
          : `Added ${added.length} topic interests · ${scope}`;
      core.setToast(toastLabel, false, 'undo-interests');
      core.notify();
      return { ok: true, added };
    },

    removeInterest(targetLabel) {
      if (core.isLiveDisconnected()) return false;
      const key = normalizeInterestKey(targetLabel);
      if (!key) return false;
      const idx = state.interests.findIndex((item) => normalizeInterestKey(item) === key);
      if (idx === -1) return false;

      const removed = state.interests[idx];
      pushInterestUndo(`Removed interest "${removed}"`);
      const next = state.interests.filter((_, i) => i !== idx);
      setActiveInterests(next);
      core.syncCustomizationReviewDiff();
      state.interestNotice = null;
      core.ensureSelection();
      core.setToast(`Removed interest "${truncate(removed, 28)}"`, false, 'undo-interests');
      core.notify();
      return true;
    },

    resetInterests() {
      if (core.isLiveDisconnected()) return false;
      if (state.interests.length === 0) return false;
      const count = state.interests.length;
      pushInterestUndo(`Reset ${count} ${count === 1 ? 'interest' : 'interests'}`);
      setActiveInterests([]);
      core.syncCustomizationReviewDiff();
      state.interestNotice = null;
      core.ensureSelection();
      core.setToast(
        `Reset ${count} topic ${count === 1 ? 'interest' : 'interests'}`,
        false,
        'undo-interests',
      );
      core.notify();
      return true;
    },

    undoInterests() {
      if (core.isLiveDisconnected()) return false;
      if (own.layoutBase) return this.undoCustomization();
      const stack = getActiveInterestUndo();
      if (stack.length === 0) return false;
      const last = stack[stack.length - 1];
      const nextStack = stack.slice(0, -1);
      setActiveInterestUndo(nextStack);
      setActiveInterests(last.interests);
      core.syncCustomizationReviewDiff();
      state.interestNotice = null;
      core.ensureSelection();
      core.setToast(
        `Restored interests (undid ${truncate(last.label, 34)})`,
        false,
        nextStack.length > 0 ? 'undo-interests' : null,
      );
      core.notify();
      return true;
    },

    toggleInterestsEditor(force) {
      if (core.isLiveDisconnected()) return;
      state.interestsEditorOpen =
        typeof force === 'boolean' ? force : !state.interestsEditorOpen;
      state.interestNotice = null;
      core.notify();
    },

    /** Stop showing less of a topic. */
    removeLess(topic) {
      if (!own.layoutBase || !state.less.includes(topic)) return false;
      state.less = state.less.filter((entry) => entry !== topic);
      core.setToast(`No longer less about “${truncate(topic, 40)}”`, false, 'undo-customization');
      core.notify();
      // The server makes the order, so fetch it again.
      void this.syncServer();
      return true;
    },

    /** The person's answer to a source that their agent suggested. Only Add contacts the address. */
    async answerSuggestion(id, isAdding) {
      if (!own.layoutBase || state.suggestionBusy) return false;
      const { pauseUntil, modules, setting, address } = state.server.layout?.suggestions.find((entry) => entry.id === id) || {};
      const isPause = Boolean(pauseUntil);
      state.suggestionBusy = id;
      core.notify();
      try {
        await own.layoutSaving;
        const { layout } = await own.activeAdapter.callFeature(`/api/layout/suggestions/${isAdding ? 'add' : 'decline'}`, { id });
        core.applyServerLayout(layout, { announce: false });
        if (isAdding && isPause) core.setToast('Learning is paused. You can go on under AI and learning.', false);
        else if (isAdding && (modules || setting)) core.setToast('Changed. You can change it back in Settings.');
        else if (isAdding) core.setToast(layout.versions[0].label, false, 'undo-customization');
        return true;
      } catch (err) {
        core.showServerProblem(err);
        return false;
      } finally {
        state.suggestionBusy = null;
        core.notify();
        void this.syncServer({ requestRefresh: isAdding && Boolean(address || modules || setting === 'removeSource') });
      }
    },
  };
}
