import { accountsOf, isWithAgent } from './list.js';
import { isInboxGrouping, isInboxView } from './grouping.js';
import { isInboxLook, inboxLookOf } from './highlights.js';
import { inboxReviewRows, newInboxReview } from './inboxReview.js';
import { isViewValue } from '../../state/viewSettings.js';
import { sameData } from '../../shared/sameData.js';

/** Sort progress and mailbox health are displayed independently of what's in Mail's lists. */
const mailItemsOf = (items) => items.filter((item) => item.kind === 'mail' || item.mail).map(({ sortOrder: _position, ...item }) => item);

function mailOf(snapshot, previous = [], currentItems = []) {
  const mail = mailContentOf(snapshot.mail);
  if (snapshot.items) return { mail, items: mailItemsOf(snapshot.items) };
  if (snapshot.itemsDelta) {
    const { upserted, removed } = snapshot.itemsDelta;
    const hadMail = previous.length ? new Set(previous.map((item) => item.id)) : null;
    const touchedMail = upserted.some((item) => item.kind === 'mail' || item.mail)
      || (hadMail && removed.some((id) => hadMail.has(id)));
    if (touchedMail) return { mail, items: mailItemsOf(currentItems) };
  }
  return { mail, items: previous };
}

function mailContentOf(mail) {
  if (!mail) return null;
  const { sorting, ...content } = mail;
  if (mail.contentRevision === undefined) return content;
  const { list, writing, needAttention, ...rest } = content;
  return {
    ...rest,
    list: list?.map(({ state, message, checkedAt, credentialStoreUnavailable, ...account }) => account),
    writing: writing?.map(({ leftMs, ...draft }) => draft),
  };
}

/** What the page knows of the mailboxes beyond the items of the inbox. */
export function mailSlice(core) {
  const { state, prefs, isServer } = core;
  state.mail = {
    isOn: isServer,
    /** Empty means all accounts that are with the agent. */
    account: prefs.get('mailAccount', ''),
    inboxLook: prefs.get('mailInboxLook', 'inbox') === 'newest' ? 'newest' : 'inbox',
    /** The server keeps it with the other views. */
    inboxGrouping: isInboxGrouping(prefs.get('mailInboxGrouping', 'priority')) ? prefs.get('mailInboxGrouping', 'priority') : 'priority',
    /** Newsletters as cards or a list; empty follows the width of the list. The server keeps it with the other views. */
    newsletterView: isViewValue('mailNewsletters', prefs.get('mailNewsletters', '')) ? prefs.get('mailNewsletters', '') : '',
    presentation: prefs.get('mailPresentation', ''),
    /** The star beside Group: only favourite senders. Kept in this browser. */
    favouritesOnly: prefs.get('mailFavouritesOnly', false) === true,
    inboxReview: newInboxReview(),
    /** @type {null | { account: string, path: string, name: string }} */
    folder: null,
    folders: [],
    /** Lists from the server, by what was asked. */
    lists: {},
    /** Whole messages, by their id. */
    details: {},
    directItem: null,
    returnListId: null,
    pictures: {},
    /** The file that is shown in the page. */
    look: null,
    /** The summary that the person asked for. @type {null | { id: string, message?: string }} */
    summing: null,
    /** Earlier messages of a conversation that are unfolded. */
    unfolded: [],
    /** HTML messages showing the alternative to their default layout. */
    /** Goes up when the server has something new. */
    stamp: 0,
    /** When the person last left an inbox they were looking at: Just in starts there (justIn.js). */
    lookedAt: Number(prefs.get('mailLookedAt', 0)) || 0,
    /** Conversations opened since, which leave Just in. */
    justInSeen: new Set(),
    /** Codes the person copied, by mail id, with when. */
    copiedCodes: (() => { const kept = prefs.get('mailCopiedCodes', {}); return kept && typeof kept === 'object' ? kept : {}; })(),
  };
  const set = (patch) => {
    state.mail = { ...state.mail, ...patch };
  };
  /** The mail of the last snapshot that moved the stamp. */
  let seenMail = null;

  const showGrouping = (inboxGrouping) => {
    prefs.set('mailInboxGrouping', inboxGrouping);
    // Importance starts afresh after another grouping: its review did not follow what arrived meanwhile.
    set({ inboxGrouping, inboxReview: newInboxReview() });
    core.resetMailSelectionRange?.();
  };

  core.showMailView = ({ mailNewsletters, mailPresentation, mailGrouping }) => {
    if (isInboxGrouping(mailGrouping) && mailGrouping !== state.mail.inboxGrouping) showGrouping(mailGrouping);
    if (isViewValue('mailNewsletters', mailNewsletters)) {
      prefs.set('mailNewsletters', mailNewsletters);
      set({ newsletterView: mailNewsletters });
    }
    if (isViewValue('mailPresentation', mailPresentation)) {
      prefs.set('mailPresentation', mailPresentation);
      set({ presentation: mailPresentation });
    }
  };

  Object.assign(core, {
    /**
     * A snapshot from the server arrived. Only when its mail differs from the last one does Mail fetch its lists,
     * folders, follow-ups and the open message again: a Feed summary or a sorting tick leaves Mail alone, and so keeps
     * the pages the person loaded. What was put away here stays away either way.
     */
    applyServerMail(snapshot) {
      const now = mailOf(snapshot, seenMail?.items, state.items);
      if (seenMail && sameData(seenMail, now)) return void core.hideMailAway();
      seenMail = now;
      core.mailChanged();
    },
    mailChanged({ fromAction = false } = {}) {
      if (!isInboxView(state)) set({ inboxReview: newInboxReview() });
      else if (!fromAction && state.sectionRefresh?.mail?.busy) state.mail.inboxReview.reveal = 'all';
      set({ stamp: state.mail.stamp + 1 });
      core.hideMailAway();
      core.rereadDrafts();
    },
    /** Switch the visible account transiently when navigating directly to a mail outside the current view (e.g. a No-AI account). */
    focusMailAccount(account, exact = false) {
      if (!account) return;
      const accounts = accountsOf(state);
      const chosen = accounts.find(({ source }) => source === state.mail.account);
      const shown = chosen
        ? new Set([chosen.source])
        : accounts.length
          ? new Set(accounts.filter(isWithAgent).map(({ source }) => source))
          : null;
      if (exact || (shown && !shown.has(account))) set({ account, folder: null });
    },
    openTrackedMessage(item, detail, isNarrow, { keepAccount = false } = {}) {
      const { account, box, folder } = item.mail;
      const status = { inbox: 'active', archive: 'done', drafts: 'drafts', sent: 'sent' }[box] || (folder ? 'folder' : 'active');
      if (!core.openSection('mail', status)) return false;
      if (!keepAccount) core.focusMailAccount?.(account);
      set({ folder: status === 'folder' ? { account, path: folder, name: detail.folder } : null, directItem: item });
      Object.assign(state, { selectedId: item.id, openedId: item.id, mobileDetailOpen: isNarrow });
      core.actions.setMailDetail(item.id, { ...detail, isLoaded: true, message: '', openedAtStamp: state.mail.stamp });
      return true;
    },
    /** An item of the page, or a mail from another list. */
    findMail: (id) => Object.values(state.mail.lists).flatMap(({ items }) => items).find((item) => item.id === id)
      || (state.mail.directItem?.id === id ? state.mail.directItem : null),
  });

  return {
    setMailPresentation(view) {
      core.showMailView({ mailPresentation: view, mailNewsletters: view });
      core.notify();
    },
    setNewsletterView(view) {
      core.showMailView({ mailNewsletters: view });
      core.notify();
    },
    setInboxLook(look) {
      if (!isInboxView(state) || !isInboxLook(look) || inboxLookOf(state) === look) return;
      prefs.set('mailInboxLook', look);
      set({ inboxLook: look });
      core.actions.clearMailSelection({ quiet: true });
      core.notify();
    },
    setMailFavouritesOnly(on) {
      if (state.mail.favouritesOnly === Boolean(on)) return;
      prefs.set('mailFavouritesOnly', Boolean(on));
      set({ favouritesOnly: Boolean(on) });
      core.actions.clearMailSelection({ quiet: true });
      core.notify();
    },
    markInboxLooked(at = Date.now()) {
      prefs.set('mailLookedAt', at);
      set({ lookedAt: at, justInSeen: new Set() });
      core.notify();
    },
    /** Another tab looked at the inbox. It has already written that down. */
    noteMailLookedElsewhere(at) {
      if (!(at > state.mail.lookedAt)) return;
      set({ lookedAt: at, justInSeen: new Set() });
      core.notify();
    },
    markJustInSeen(id) {
      if (!id || state.mail.justInSeen.has(id)) return;
      set({ justInSeen: new Set([...state.mail.justInSeen, id]) });
      core.notify();
    },
    markCodeCopied(id, at = Date.now()) {
      const kept = Object.entries({ ...state.mail.copiedCodes, [id]: at }).sort((a, b) => b[1] - a[1]).slice(0, 50);
      const copiedCodes = Object.fromEntries(kept);
      prefs.set('mailCopiedCodes', copiedCodes);
      set({ copiedCodes });
      core.notify();
    },
    showInboxArrivals() {
      if (!isInboxView(state) || !state.mail.inboxReview.pendingArrivals) return;
      state.mail.inboxReview.reveal = 'all';
      core.notify();
    },
    showPriorityMail() {
      if (!isInboxView(state) || !state.mail.inboxReview.pendingPriority) return;
      const review = state.mail.inboxReview;
      review.reveal = 'priority';
      inboxReviewRows(core.withParts(state), Date.now());
      const part = 'mail:matters';
      state.view = {
        ...state.view,
        folded: state.view.folded.filter((fold) => fold !== part),
        batches: { ...state.view.batches, [part]: Math.max(state.view.batches?.[part] || 0, Math.ceil(review.revealedThrough / 10)) },
      };
      core.notify();
    },
    closeMail() {
      core.closeWriting();
      core.notify();
    },

    setInboxGrouping(mode) {
      if (!isInboxGrouping(mode) || state.mail.inboxGrouping === mode) return;
      showGrouping(mode);
      core.notify();
    },

    setMailAccount(account) {
      prefs.set('mailAccount', account);
      set({ account, folder: null });
      core.actions.setSection('mail');
    },

    openMailFolder(folder) {
      const isOther = accountsOf(state).some(({ source, ai }) => source === folder.account && ai !== 'agent');
      set({ folder, ...(isOther ? { account: folder.account } : {}) });
      core.openSection('mail');
      core.actions.setStatusFilter('folder');
    },

    setMailFolders(folders) {
      set({ folders });
      core.notify();
    },

    /** @param {string} key @param {{ items?: object[], hasMore?: boolean, nextCursor?: string | null, pagesLoaded?: number, isLoading?: boolean, message?: string }} patch */
    setMailList(key, patch) {
      const before = state.mail.lists[key] || { items: [], hasMore: false, nextCursor: null };
      // Every word that is typed is a list of its own, and only the last one is needed.
      const others = Object.entries(state.mail.lists).filter(([name]) => !(key.startsWith('words=') && name.startsWith('words=')));
      set({ lists: { ...Object.fromEntries(others), [key]: { ...before, ...patch } } });
      core.hideMailAway();
      core.ensureSelection();
      core.notify();
    },

    /** Only the messages the person was in lately are kept in the page. */
    setMailDetail(id, detail) {
      const rest = Object.entries(state.mail.details).filter(([other]) => other !== id).slice(-40);
      set({ details: Object.fromEntries([...rest, [id, { ...state.mail.details[id], ...detail }]]) });
      core.notify();
    },

    setMailPictures(id, pictures) {
      set({ pictures: { [id]: pictures } });
      core.notify();
    },

    setMailSumming(summing) {
      set({ summing });
      core.notify();
    },

    showMailMessage(message) {
      core.setToast(message);
      core.notify();
    },

    setMailLook(look) {
      set({ look });
      core.notify();
    },

    toggleMailMessage(id) {
      const { unfolded } = state.mail;
      set({ unfolded: unfolded.includes(id) ? unfolded.filter((other) => other !== id) : [...unfolded, id] });
      core.notify();
    },

  };
}
