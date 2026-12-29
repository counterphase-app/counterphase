import { keepScreenPlace } from './archivePlace.js';
import { isAgentAction } from './agentAction.js';
import { cloneData } from '../adapter/contract.js';
import { briefDayNow, isAddedToday, isInBrief, isOnPage, isOnShortPage } from '../places/brief/page.js';
import { standsForEvent } from '../places/feed/edition.js';
import { computeVisibleItems } from './lists.js';
import { sectionChoices } from './sectionChoices.js';
import { truncate } from './text.js';
import { isCatchUp } from '../places/feed/catchUpOpen.js';

export const MAX_UNDO = 40;

/** Whether a shallow copy still holds the same as the item it was made from. */
function sameFields(item, copy) {
  const keys = Object.keys(copy);
  return keys.length === Object.keys(item).length && keys.every((key) => Object.hasOwn(item, key) && item[key] === copy[key]);
}

/** A conversation is one row, so what is done with it is done with all its mail. */
const isSame = (item, target) => item.id === target.id || (Boolean(target.mail) && item.mail?.conversation === target.mail.conversation && item.status === target.status);

export function itemActionsSlice(core) {
  const { state, own, isServer } = core;
  Object.assign(state, {
    undoStack: /** @type {Array<{ label: string, items: any[], selectedId: string | null }>} */ ([]),
  });

  function persist() {
    if (core.isReadOnly()) return;
    // Adapter persistence is async; keep UI snappy and optimistic. The server's adapter reads the items at once and
    // keeps only the fields it sends, so it needs no copy of the whole library.
    const adapter = own.activeAdapter;
    const items = adapter.getInfo?.()?.mode === 'server' ? state.items : cloneData(state.items);
    void adapter.saveItems(items).catch(core.showServerProblem);
  }

  // Undo entries hold whole item lists. Keep what each entry would undo, on top of the new items. Entries that undo
  // by asking the server (Mail, rules, the Brief) never use their items, and are left as they are. Items an entry would
  // not change are shared with the snapshot rather than copied: Undo copies them when it puts them back.
  function rebaseUndo(freshItems) {
    const current = new Map(state.items.map((item) => [item.id, item]));
    let freshIds = null;
    state.undoStack = state.undoStack.map((entry) => {
      if (entry.run || entry.step) return entry;
      const before = new Map(entry.items.map((item) => [item.id, item]));
      const items = [];
      for (const fresh of freshItems) {
        const now = current.get(fresh.id);
        const then = before.get(fresh.id);
        if (fresh.kind === 'note') {
          // A note created after this entry stays absent from it.
          if (then) items.push(then);
          else if (!now) items.push(fresh);
          continue;
        }
        let restored = fresh;
        const restore = (field) => {
          if (restored === fresh) restored = { ...fresh };
          restored[field] = then[field];
        };
        if (now && then) {
          for (const field of ['status', 'saved', 'pinned', 'briefDay', 'userNote', 'savedBucket', 'sectionChoice']) {
            if (then[field] !== now[field]) restore(field);
          }
          if (entry.readIds?.has(fresh.id) && restored.read !== then.read) restore('read');
        }
        items.push(restored);
      }
      // A note deleted here must still come back with undo. One deleted elsewhere must not.
      freshIds ||= new Set(freshItems.map((item) => item.id));
      for (const then of entry.items) if (then.kind === 'note' && !freshIds.has(then.id) && !current.has(then.id)) items.push(then);
      return { ...entry, items };
    });
  }

  function markRead(id) {
    if (state.section === 'mail') state.mailReadVisit = { byAgent: isAgentAction() };
    if (isAgentAction()) return;
    if (!isServer || !id) return;
    const target = state.items.find((item) => item.id === id);
    // What is read in a mailbox is for the mailbox to say.
    if (!target || target.read || target.kind === 'note' || target.mail) return;
    const withRead = (items) => items.map((item) => (item.id === id ? { ...item, read: true } : item));
    state.items = withRead(state.items);
    // Undoing something else must not make this unread again.
    state.undoStack = state.undoStack.map((entry) => (entry.run || entry.step ? entry : { ...entry, items: withRead(entry.items) }));
    persist();
  }

  /**
   * The entry keeps the list as it is now, without copying the library: what an action changes is changed on copies
   * (mutateItems), and a snapshot brings new items. Undo copies the list when it puts it back.
   */
  function pushUndo(label, { readIds } = {}) {
    const entry = {
      label,
      items: state.items,
      selectedId: state.selectedId,
      openedId: state.openedId,
      ...(readIds ? { readIds } : {}),
    };
    state.undoStack = [...state.undoStack.slice(-(MAX_UNDO - 1)), entry];
  }

  function mutateItems(undoLabel, mutator, toastMessage, undoOptions) {
    pushUndo(undoLabel, undoOptions);
    keepScreenPlace(core, {
      change() {
        // The change is made on shallow copies. An item it leaves alone stays the very same item, so only what it touched
        // is new, and only that is compared and sent.
        const copies = state.items.map((item) => ({ ...item }));
        const result = mutator(copies);
        // What the person does shows at once, also after a change by an agent.
        const known = new Map(state.items.map((item) => [item.id, item]));
        for (const item of copies) {
          const before = item.pageView && known.get(item.id);
          if (before && (before.status !== item.status || before.pinned !== item.pinned || (before.briefDay || '') !== (item.briefDay || ''))) delete item.pageView;
        }
        const nextItems = copies.map((item) => {
          const before = known.get(item.id);
          return before && sameFields(before, item) ? before : item;
        });
        state.items = nextItems;
        return result;
      },
      onAfterChange: () => core.refreshFeedArrivals?.({ allowRelease: false }),
    });
    persist();
    core.setToast(toastMessage?.message || toastMessage || undoLabel, true);
    if (toastMessage?.offer) state.toast.offer = toastMessage.offer;
    core.settleCatchUp?.({ undoable: true });
    core.notify();
  }

  Object.assign(core, { persist, rebaseUndo, markRead, pushUndo, mutateItems });

  return {
    moveToSection(id, section) {
      if (core.guardReadOnly()) return;
      const target = state.items.find((item) => item.id === id);
      const choices = sectionChoices(core.withParts(state), target);
      if (!choices || !Object.hasOwn(choices, section) || target.sectionChoice === section) return;
      const label = `Moved to ${choices[section]}`;
      mutateItems(label, (items) => {
        for (const item of items) if (isSame(item, target)) item.sectionChoice = section;
      });
    },

    toggleDone(id = state.selectedId, { toast } = {}) {
      if (core.guardReadOnly() || core.doneWithMail(id)) return;
      const target = state.items.find((i) => i.id === id);
      if (!target) return;
      const restoring = target.status === 'done';
      const verb = restoring ? 'Restored to active' : 'Marked done';
      // On the front page and in the Feed an item stands for its event. Elsewhere it is only itself.
      // In Catch up every report has a row of its own, so Done is only for the one.
      const isEvent = !restoring && !isCatchUp(state) && ((isOnShortPage(state) && isOnPage(state, id)) || standsForEvent(state));
      const others = isEvent ? state.items.filter((item) => item.groupLead === id && item.status !== 'done').length : 0;
      mutateItems(
        `${verb}: ${target.title}`,
        (items) => {
          for (const item of items) {
            if (!isSame(item, target) && !(isEvent && item.groupLead === id)) continue;
            item.status = restoring ? 'active' : 'done';
            if (!restoring) {
              item.pinned = false;
              item.briefDay = '';
            }
          }
        },
        toast || `${verb} · "${truncate(target.title, 36)}"${others ? ` and ${others} other ${others === 1 ? 'report' : 'reports'}` : ''}`,
      );
    },

    toggleLater(id = state.selectedId) {
      if (core.guardReadOnly() || core.laterWithMail(id)) return;
      const target = state.items.find((i) => i.id === id);
      if (!target) return;
      const restoring = target.status === 'later';
      const verb = restoring ? 'Moved back to the Brief' : 'Deferred to Later';
      if (restoring && state.frontPage && ![...state.frontPage.top, ...state.frontPage.more].includes(id)) {
        state.frontPage = { ...state.frontPage, more: [...state.frontPage.more, id] };
      }
      mutateItems(
        `${verb}: ${target.title}`,
        (items) => {
          for (const item of items) if (isSame(item, target)) item.status = restoring ? 'active' : 'later';
        },
        `${verb} · "${truncate(target.title, 36)}"`,
      );
    },

    toggleSave(id = state.selectedId) {
      if (core.guardReadOnly()) return;
      const target = state.items.find((i) => i.id === id);
      if (!target) {
        if (id && state.mail?.isOn && (core.findMail?.(id) || state.server?.mail?.readLater?.some((m) => m.id === id))) {
          const isSaved = Boolean(state.server?.mail?.readLater?.some((m) => m.id === id));
          return core.actions.saveFolderMail?.(id, !isSaved);
        }
        return;
      }
      if (target.kind === 'mail') return core.actions.toggleReadLater(id);
      const nextSaved = !target.saved;
      const verb = nextSaved ? 'Saved' : 'Removed from Saved';
      mutateItems(
        `${verb}: ${target.title}`,
        (items) => {
          const item = items.find((i) => i.id === id);
          if (!item) return;
          item.saved = nextSaved;
          if (nextSaved) {
            item.savedAt = Date.now();
            if (!item.savedBucket) item.savedBucket = 'top-picks';
          }
        },
        verb,
      );
    },

    togglePin(id = state.selectedId) {
      if (core.guardReadOnly()) return;
      const target = state.items.find((i) => i.id === id);
      if (!target) return;
      const nextPinned = !target.pinned;
      const verb = nextPinned ? 'Pinned to Brief' : 'Unpinned';
      mutateItems(
        `${verb}: ${target.title}`,
        (items) => {
          const item = items.find((i) => i.id === id);
          if (!item) return;
          item.pinned = nextPinned;
          if (nextPinned) {
            if (item.briefDay) item.briefDay = '';
            if (item.status !== 'active') item.status = 'active';
          }
        },
        `${verb}: “${truncate(target.title, 36)}”`,
      );
    },

    /** Mail-only: save to Library, or remove it again. The person stays in charge. */
    toggleReadLater(id = state.selectedId) {
      if (core.guardReadOnly()) return;
      const target = state.items.find((i) => i.id === id);
      if (!target || target.kind !== 'mail') return;
      const nextOn = !target.saved || target.savedBucket !== 'read-later';
      const verb = nextOn ? 'Saved' : 'Removed from Saved';
      mutateItems(
        `${verb}: ${target.title}`,
        (items) => {
          const item = items.find((i) => i.id === id);
          if (!item) return;
          item.saved = nextOn;
          item.savedBucket = nextOn ? 'read-later' : '';
          if (nextOn) item.savedAt = Date.now();
        },
        verb,
      );
    },

    toggleBriefToday(id = state.selectedId) {
      if (core.guardReadOnly()) return;
      const target = state.items.find((i) => i.id === id);
      if (!target) return;
      if (target.pinned) {
        core.setToast(`Already pinned: “${truncate(target.title, 36)}”`, false);
        core.notify();
        return;
      }
      const wasAdded = isAddedToday(target);
      if (!wasAdded && isInBrief(state, target)) {
        core.setToast(`Already in today’s Brief: “${truncate(target.title, 36)}”`, false);
        core.notify();
        return;
      }
      const nextDay = wasAdded ? '' : briefDayNow();
      const verb = nextDay ? 'Added to today’s Brief' : 'Removed from today’s Brief';
      mutateItems(
        `${verb}: ${target.title}`,
        (items) => {
          const item = items.find((i) => i.id === id);
          if (!item) return;
          item.briefDay = nextDay;
          if (nextDay && item.status !== 'active') {
            item.status = 'active';
          }
        },
        `${verb}: “${truncate(target.title, 36)}”`,
      );
    },

    /** One thing by itself, also when other things were done after it. Only for what has an Undo of its own. @param {any} entry */
    undoOne(entry) {
      if (core.isReadOnly() || !state.undoStack.includes(entry) || !(entry.run || entry.step)) return;
      state.undoStack = state.undoStack.filter((one) => one !== entry);
      if (entry.run) void core.undoMail(entry);
      else void core.undoStep(entry);
    },

    undo() {
      if (core.isReadOnly()) return false;
      if (state.undoStack.length === 0) return false;
      const last = state.undoStack[state.undoStack.length - 1];
      state.undoStack = state.undoStack.slice(0, -1);
      // What was done last also finished Catch up: that moment is taken back with it.
      if (last.catchUp) core.reopenCatchUp?.(last.catchUp);
      if (last.run) {
        void core.undoMail(last);
        return true;
      }
      if (last.step) return void core.undoStep(last) || true;
      state.items = cloneData(last.items);
      core.undoHighlights?.(last.highlights);
      state.selectedId = last.selectedId;
      if ('openedId' in last) state.openedId = last.openedId;
      core.ensureSelection();
      persist();
      core.setToast(`Undid: ${truncate(last.label, 42)}`, state.undoStack.length > 0);
      core.notify();
      return true;
    },
  };
}
