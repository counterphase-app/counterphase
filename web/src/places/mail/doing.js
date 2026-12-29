/** What the person does with mail. It shows at once, and the server brings it to the mailbox. */
import { keepScreenPlace } from '../../shared/archivePlace.js';
import { computeVisibleItems } from '../../shared/lists.js';
import { afterNextPaint } from '../../shared/afterPaint.js';
import { truncate } from '../../shared/text.js';
import { laterTimes, laterLabel } from './laterTimes.js';
import { isActiveInboxMail } from './selection.js';

const DONE = {
  archive: 'Archived', bin: 'Moved to the bin', inbox: 'Back in your inbox', read: 'Marked as read', unread: 'Marked as unread',
};
/** Drafts and sent mail can only be read here. */
const ONLY_READ = ['drafts', 'sent'];
const isInInbox = (item) => !item.mail?.box || item.mail.box === 'inbox';

export function mailDoingSlice(core) {
  const { state, own } = core;
  /** Put away here while the server does not say so yet, by id, with how often. */
  const away = new Map();
  const call = (path, body) => own.activeAdapter.callFeature(`/api/mail/${path}`, body);
  const find = (id) => state.items.find((item) => item.id === id) || core.findMail(id);
  const settings = () => state.server?.mail?.settings || {};

  const setItems = (change) => (state.items = state.items.map(change));
  function changeLists(change) {
    const lists = Object.fromEntries(Object.entries(state.mail.lists).map(([key, list]) => [key, { ...list, items: list.items.flatMap(change) }]));
    const directItem = state.mail.directItem ? change(state.mail.directItem)[0] || null : null;
    state.mail = { ...state.mail, lists, directItem };
  }
  function hideAway() {
    if (!away.size) return;
    state.items = state.items.filter(({ id }) => !away.has(id));
    changeLists((item) => (away.has(item.id) ? [] : [item]));
  }
  core.hideMailAway = hideAway;
  core.changeMailLists = changeLists;

  /** A conversation is one row, so what is done with it is done with the mail of it that is here. */
  function idsOf(id) {
    const target = find(id);
    if (!target) return [];
    if (!target.mail?.conversation) return [id];
    const same = state.items.filter((item) => item.kind === 'mail' && item.mail?.conversation === target.mail.conversation
      && item.mail.account === target.mail.account && item.status === target.status && item.mail.box === target.mail.box);
    return [...new Set([id, ...same.map((item) => item.id)])];
  }

  function inboxSelectionIds(current, to) {
    const heads = current.visibleItems.filter(({ id }) => current.mailSelection.ids.has(id));
    const inbox = new Map(current.items.filter(isActiveInboxMail).map((item) => [item.id, item]));
    const ids = [...new Set(heads.flatMap((head) => idsOf(head.id).filter((id) => {
      const item = inbox.get(id);
      return item && item.mail.folder === head.mail.folder && (id === head.id || item.publishedAt < head.publishedAt)
        && (to !== 'read' || !item.read) && (to !== 'unread' || item.read);
    })))];
    return { ids, count: heads.length };
  }

  /** The next mail follows the one that is gone, not the first of the list. */
  function keepPlace(change, archive = null) {
    const view = archive?.view ?? core.mailViewForAction();
    keepScreenPlace(core, {
      view,
      visibleBefore: view?.visibleItems,
      change,
      visibleAfter: archive?.visibleItems
        ? () => archive.visibleItems
        : () => computeVisibleItems(core.withParts(state)),
    });
  }

  const pushMailUndo = (label, run) => {
    const entry = { label, items: [], selectedId: state.selectedId, run };
    state.undoStack = [...state.undoStack.slice(-39), entry];
    return entry;
  };
  const dropUndo = (entry) => (state.undoStack = state.undoStack.filter(({ run }) => run !== entry.run));

  async function sync() {
    await core.actions.syncServer();
  }

  /** @param {string[]} ids @param {string} to @param {{ folder?: { path: string, name: string }, message?: string, isQuiet?: boolean, sectionIds?: string[], selectedInbox?: boolean }} [options] */
  async function act(ids, to, { folder, message, isQuiet = false, sectionIds, selectedInbox = false } = {}) {
    if (!ids.length || core.guardReadOnly()) return;
    const isMark = to === 'read' || to === 'unread';
    const all = new Set(ids);
    const afterPaint = to === 'archive' ? afterNextPaint() : null;
    const archive = afterPaint && core.prepareInboxArchive(all);
    const before = new Map([state.mail.directItem, ...state.items, ...Object.values(state.mail.lists).flatMap(({ items }) => items)].filter((item) => item && all.has(item.id)).map((item) => [item.id, item]));
    const wasSelected = state.selectedId;
    const showRead = (value) => {
      const mark = (item) => (all.has(item.id) ? { ...item, read: value ?? before.get(item.id)?.read } : item);
      setItems(mark);
      changeLists((item) => [mark(item)]);
    };
    const show = () => {
      if (isMark) return showRead(to === 'read');
      for (const id of all) away.set(id, (away.get(id) || 0) + 1);
      keepPlace(hideAway, archive);
    };
    let released = false;
    const letBack = () => {
      if (released) return;
      released = true;
      for (const id of all) if (away.get(id) > 1) away.set(id, away.get(id) - 1); else away.delete(id);
    };
    const giveBack = () => {
      if (isMark) return showRead();
      const restored = new Map([...before].filter(([id, item]) => isInInbox(item) && !away.has(id)));
      state.items = state.items.map((item) => {
        const prior = restored.get(item.id);
        if (!prior) return item;
        restored.delete(item.id);
        if (isInInbox(item)) return item;
        return { ...item, status: prior.status, pinned: prior.pinned, mail: { ...item.mail, box: prior.mail.box, folder: prior.mail.folder } };
      });
      state.items.push(...restored.values());
      core.mailChanged();
    };

    show();
    // Undo names the change by this key, so it goes out at once and is not lost when the page closes before the answer.
    const key = isQuiet ? undefined : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const payload = {
      ids: sectionIds || ids, to, ...(key ? { key } : {}), ...(sectionIds ? { inboxOnly: true } : {}), ...(selectedInbox ? { selectedInbox: true } : {}),
      ...(folder ? { folder: folder.path } : {}), ...(to === 'archive' ? { includeArchived: true } : {}),
    };
    const adapter = own.activeAdapter;
    const send = () => adapter.callFeature('/api/mail/act', payload);
    let answered = null;
    const asked = (afterPaint ? afterPaint.then(send) : send()).then((answer) => (answered = answer));
    const words = message || (folder ? `Moved to ${folder.name}` : DONE[to]);
    let isUndone = false;
    const entry = isQuiet ? null : pushMailUndo(words, async () => {
      let answer;
      if (answered) {
        const { batch, state: how, canUndo } = answered;
        if (!batch || (how === 'refused' && !canUndo)) return false;
        answer = await call('undo', { batch });
      } else {
        await afterPaint;
        answer = await call('undo', { key }).catch(async (err) => {
          const { batch, state: how, canUndo } = await asked.catch(() => ({}));
          if (!batch || (how === 'refused' && !canUndo)) return { state: 'none' };
          throw err;
        });
        if (answer.state === 'none') return false;
      }
      if (answer.state === 'refused') {
        core.setToast(answer.message);
        return false;
      }
    });
    if (entry) {
      if (to === 'archive') entry.archiveUndo = [...before.values()].every(isInInbox) ? 'Back in Inbox' : 'Archive undone';
      entry.giveBack = () => {
        isUndone = true;
        if (!isMark) letBack();
        giveBack();
        const restoredId = all.has(wasSelected) ? wasSelected : ids[0];
        if (to === 'archive' && state.section === 'mail' && state.items.some(item => item.id === restoredId)) {
          state.selectedId = state.openedId = state.revealId = restoredId;
          state.selectionIsAuto = false;
          state.mail = { ...state.mail, directItem: null, replyPreviewId: null };
        } else {
          state.selectedId = wasSelected;
        }
      };
      core.setToast(words, true);
    }
    if (archive) core.notifyInboxFrame(archive, afterPaint);
    else core.notify();
    try {
      const answer = await asked;
      if (answer.state !== 'refused') {
        if (isUndone) return;
        if (to !== 'archive' || !Array.isArray(answer.archived)) return await sync();
        // A poll started before the acknowledgement can still contain the mail in its old folder.
        own.activeAdapter.discardPendingSnapshots?.();
        letBack();
        applyArchiveReceipt(answer.archived);
        core.mailChanged({ fromAction: true });
        core.ensureSelection();
        return;
      }
      if (entry && !answer.canUndo) dropUndo(entry);
      if (!isQuiet) core.setToast(answer.message, Boolean(entry && answer.canUndo && !isUndone));
      if (!answer.canUndo) giveBackNow();
    } catch (err) {
      if (entry) dropUndo(entry);
      giveBackNow();
      core.setToast(err.message);
    } finally {
      if (!isMark) letBack();
      core.notify();
    }
    await sync();

    function applyArchiveReceipt(rows) {
      const moved = new Set(rows.map(({ id }) => id));
      const kept = rows.flatMap(({ id, kept, status, pinned, private: isPrivate, box, folder }) => {
        const item = find(id) || before.get(id);
        return kept && item && Boolean(item.private) === isPrivate ? [{ ...item, status, pinned, mail: { ...item.mail, box, folder } }] : [];
      });
      state.items = [...state.items.filter(({ id }) => !moved.has(id)), ...kept];
      changeLists((item) => moved.has(item.id) ? [] : [item]);
    }

    function giveBackNow() {
      if (!isMark) {
        // What comes back is drawn again at once, not at the next answer of the server.
        letBack();
      }
      giveBack();
      state.selectedId = wasSelected;
      core.ensureSelection();
    }
  }

  async function putLater(id, until, selectedIds) {
    const target = find(id);
    if (!target || core.guardReadOnly()) return;
    const ids = selectedIds || idsOf(id).filter((one) => state.items.some((item) => item.id === one));
    const was = { status: target.status, until: target.mail?.until };
    const all = new Set(ids);
    const show = (status, time) => setItems((item) => (all.has(item.id) ? { ...item, status, pageView: undefined, mail: { ...item.mail, until: time } } : item));
    keepPlace(() => show(until ? 'later' : 'active', until));
    const words = until ? `Back ${laterLabel(until)}` : 'Back in your inbox';
    const asked = call('later', { ids, until, ...(selectedIds ? { selectedInbox: true } : {}) });
    const entry = pushMailUndo(words, async () => {
      await asked.catch(() => {});
      await call('later', { ids, until: was.status === 'later' ? was.until || laterTimes()[1].at : null, ...(selectedIds ? { onlyThese: true } : {}) });
    });
    entry.giveBack = () => {
      show(was.status, was.until);
      state.selectedId = id;
    };
    core.setToast(words, true);
    core.notify();
    try {
      await asked;
    } catch (err) {
      dropUndo(entry);
      show(was.status, was.until);
      core.ensureSelection();
      core.setToast(err.message);
      core.notify();
    }
    await sync();
  }

  Object.assign(core, {
    /** Whether mail itself does what "Done" asks. Mail that was only put away in Counterphase comes back in Counterphase. */
    doneWithMail(id) {
      const item = state.mail.isOn && find(id);
      if (item?.kind !== 'mail' || !item.mail?.box) return false;
      if (ONLY_READ.includes(item.mail.box)) return true;
      if (item.mail.box !== 'inbox') {
        void act([id], 'inbox');
        return true;
      }
      if (item.status === 'done') return false;
      const hasBin = state.mail.folders.find(({ account }) => account === item.mail.account)?.folders.some(({ role }) => role === 'bin');
      void act(idsOf(id), settings().done === 'bin' && hasBin ? 'bin' : 'archive');
      return true;
    },
    /** From the Brief, with the same Undo and the same words as in Mail. @param {{ item?: string }} line @param {{ path: string, body: any }} action */
    doNeedOfMail({ item }, { path, body }) {
      if (path !== '/api/mail/act' || !state.mail.isOn || !find(item)) return false;
      void act(body.ids, body.to);
      return true;
    },
    laterWithMail(id) {
      const item = state.mail.isOn && find(id);
      if (item?.kind !== 'mail' || !item.mail?.box) return false;
      if (item.mail.box === 'inbox') void putLater(id, item.status === 'later' ? null : laterTimes()[1].at);
      return true;
    },
    /** @param {{ run: () => Promise<boolean | void>, giveBack: () => void, label: string, archiveUndo?: string }} entry */
    async undoMail(entry) {
      entry.giveBack();
      const wanted = state.selectedId;
      const previousToast = state.toast?.id;
      core.ensureSelection();
      core.notify();
      let confirmed = false;
      try {
        confirmed = (await entry.run()) !== false;
      } catch (err) {
        core.setToast(err.message);
        core.notify();
      }
      // A poll asked before the server took the Undo back still has the mail archived, and would move the reader off it
      // when it lands (Test 8 run 4: Greenway opened instead of Mira). It is dropped, as after an archive.
      if (confirmed) own.activeAdapter.discardPendingSnapshots?.();
      await sync();
      // The mail that came back stays open, unless the person chose another one meanwhile.
      const moved = wanted && state.selectedId !== wanted && state.selectionIsAuto !== false;
      if (moved && state.items.some(({ id }) => id === wanted)) {
        state.selectedId = wanted;
        if (state.section === 'mail') state.openedId = state.revealId = wanted;
      }
      if (confirmed && (!state.toast || state.toast.id === previousToast)) {
        if (entry.archiveUndo) core.setToast(entry.archiveUndo);
        else core.setToast(`Undid: ${truncate(entry.label, 42)}`, state.undoStack.length > 0);
      }
      core.notify();
    },
  });

  return {
    /** @param {string} id @param {'archive' | 'bin' | 'inbox'} to */
    putMail: (id, to) => act(idsOf(id), to),
    moveMail: (id, folder) => act(idsOf(id), 'move', { folder }),
    putMailLater: putLater,
    async saveFolderMail(id, saved) {
      if (core.guardReadOnly()) return;
      try {
        await call('read-later', { id, saved });
        const label = saved ? 'Saved' : 'Removed from Saved';
        const entry = pushMailUndo(label, () => call('read-later', { id, saved: !saved }));
        entry.giveBack = () => { state.selectedId = entry.selectedId; };
        core.setToast(label, true);
        await sync();
      } catch (error) {
        core.setToast(error.message);
      }
      core.notify();
    },
    /** @param {string} id @param {boolean} isRead */
    markMail: (id, isRead, options) => act(idsOf(id), isRead ? 'read' : 'unread', options),
    toggleMailRead(id = state.selectedId) {
      const item = find(id);
      if (item?.mail?.box && !ONLY_READ.includes(item.mail.box)) void act(idsOf(id), item.read ? 'unread' : 'read');
    },
    /** A whole part of the list. @param {object[]} items */
    archiveMails(items) {
      const heads = items.filter((item) => {
        const current = state.items.find(({ id }) => id === item.id);
        return current?.mail?.box === 'inbox' && current.status === 'active' && !current.hiddenBy;
      });
      const sectionIds = heads.map(({ id }) => id);
      const ids = [...new Set(heads.flatMap((head) => idsOf(head.id).filter((id) => (find(id)?.publishedAt ?? 0) <= head.publishedAt)))];
      return act(ids, 'archive', { sectionIds, message: `Archived ${heads.length} ${heads.length === 1 ? 'conversation' : 'conversations'}` });
    },
    markMails(items) {
      const ids = [...new Set(items.filter(({ read }) => !read).flatMap(({ id }) => idsOf(id)))];
      return act(ids, 'read');
    },
    /** Freeze the exact messages before any confirmation opens. */
    prepareInboxSelection(to) {
      const current = core.getState();
      if (!current.mailSelection?.ids.size || !['archive', 'bin', 'read', 'unread', 'later'].includes(to)) return;
      const { ids, count } = inboxSelectionIds(current, to);
      if (!ids.length) return;
      return (until) => {
        const latest = core.getState();
        if (latest.mailSelection !== current.mailSelection) return;
        const eligible = new Set(inboxSelectionIds(latest, to).ids);
        if (ids.some((id) => !eligible.has(id))) {
          core.setToast('The inbox changed. Select the messages again.');
          core.notify();
          return;
        }
        core.actions.clearMailSelection({ quiet: true });
        if (to === 'later') return void putLater(ids[0], until, ids);
        const message = to === 'archive' ? `Archived ${count} ${count === 1 ? 'conversation' : 'conversations'}` : undefined;
        void act(ids, to, { selectedInbox: true, message });
      };
    },
    /** One request to the address that the sender gives for it. There is no way back, so the page asked first. */
    async unsubscribeFrom(id) {
      core.setToast('Unsubscribing…');
      core.notify();
      try {
        await call('unsubscribe', { id });
        const { details } = state.mail;
        const detail = details[id];
        if (detail?.unsubscribe) state.mail = { ...state.mail, details: { ...details, [id]: { ...detail, unsubscribe: { ...detail.unsubscribe, leftAt: Date.now() } } } };
        core.setToast('Unsubscribed. The last mails can still take a few days.');
      } catch (err) {
        core.setToast(err.message);
      }
      core.notify();
    },
    async noteRefused() {
      await call('noted', {}).catch(() => {});
      await sync();
    },
    /** What the browser tab no longer has to mark. It shows at once, and a failure only means the mark comes back. */
    async markTabSeen(patch) {
      const { mail } = state.server;
      const was = mail.settings.tabSeen || {};
      const tabSeen = { ...was, ...patch, ...(patch.feed ? { feed: Date.now() } : {}), ...(patch.mail ? { mail: [...new Set([...(was.mail || []), ...patch.mail])] } : {}) };
      state.server = { ...state.server, mail: { ...mail, settings: { ...mail.settings, tabSeen } } };
      core.notify();
      try {
        await call('settings', { tabSeen: patch });
        own.activeAdapter.discardPendingSnapshots?.();
      } catch { /* The server keeps what it had. */ }
    },
    /** @param {Record<string, unknown>} patch */
    async setMailSetting(patch) {
      const { mail } = state.server;
      state.server = { ...state.server, mail: { ...mail, settings: { ...mail.settings, ...patch } } };
      core.notify();
      try {
        await call('settings', patch);
        own.activeAdapter.discardPendingSnapshots?.();
      } catch (err) {
        state.server = { ...state.server, mail };
        core.setToast(err.message);
        core.notify();
      }
      await sync();
    },
    async addAttachFolder(folder) {
      try {
        const { settings } = await call('attach-folders', { add: folder });
        state.server = { ...state.server, mail: { ...state.server.mail, settings } };
        state.mail = { ...state.mail, attachFolderError: '' };
        core.notify();
        return true;
      } catch (err) {
        state.mail = { ...state.mail, attachFolderError: err.message };
        core.notify();
        return false;
      }
    },
    async removeAttachFolder(folder) {
      try {
        const { settings } = await call('attach-folders', { remove: folder });
        state.server = { ...state.server, mail: { ...state.server.mail, settings } };
        state.mail = { ...state.mail, attachFolderError: '' };
      } catch (err) {
        core.setToast(err.message);
      }
      core.notify();
    },
  };
}
