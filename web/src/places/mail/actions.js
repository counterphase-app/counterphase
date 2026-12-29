import { isNoReply, mailKind } from './kinds.js';
import { isNarrow } from '../../shared/widths.js';
import { openMenu } from '../../shared/menu.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { mailLaterEntries } from './laterDate.js';
import { startAnswer, startForward } from './composeActions.js';
import { attachFolderActions } from './settings.js';
import { accountsOf, boxesIn, isWithAgent, mailTime } from './list.js';
import { alertRunOf, displayedInboxGroups, importanceGroups } from './inboxReview.js';
import { canForward, canReplyAll } from './compose.js';
import { senderName } from './views.js';
import { sectionChoices, sectionEntries } from '../../shared/sectionChoices.js';
import { actOnMailSelection, canSelectMail } from './selection.js';
import { isInboxView } from './grouping.js';
import { inboxLookOf } from './highlights.js';
import { askArchiveSection } from './archiveSection.js';
import { scrollToThreadMessage } from './threadPosition.js';

/** A file goes from the server to the folder for downloads without ever being a page of its own. */
function saveBytes(name, base64, type = 'application/octet-stream') {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  return { name, url: URL.createObjectURL(new Blob([bytes], { type })) };
}
const forget = (url) => setTimeout(() => URL.revokeObjectURL(url), 60_000);

async function look({ store, hooks, id, el }) {
  const n = Number(el.dataset.n);
  const { name, look: kind } = store.getState().mail.details[id].files.find((file) => file.n === n);
  store.setMailLook({ id, n, name, isLoading: true });
  try {
    const file = await hooks.mail.file(id, n);
    if (kind !== 'pdf' || !file.pdf) return store.setMailLook({ id, n, ...file });
    const { url } = saveBytes(file.name, file.pdf, 'application/pdf');
    forget(url);
    const isOpen = window.open(url, '_blank');
    store.setMailLook(isOpen ? null : { id, n, name, message: 'Your browser did not open this file. You can save it.' });
  } catch (err) {
    store.setMailLook({ id, n, name, message: err.message });
  }
}

async function save({ store, hooks, id, el }) {
  try {
    const file = await hooks.mail.file(id, Number(el.dataset.n), true);
    const { name, url } = saveBytes(file.name, file.data);
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    forget(url);
  } catch (err) {
    store.showMailMessage(err.message);
  }
}

import { mailFollowUpActions } from './followUps.js';
import { openJustInPopover } from './justIn.js';
import { copyCode } from './instant.js';

/** The value kept on the server, its name and what it does. */
const NEWSLETTER_VIEWS = [
  ['', 'Automatic', 'A list in a narrow column, cards in a wide one'],
  ['cards', 'Cards', ''],
  ['list', 'List', ''],
];

const isShownMail = (state, id) => Boolean(id) && (state.openedId === id || state.selectedId === id || state.selectedItem?.id === id);

export const mailActions = {
  ...attachFolderActions,
  ...mailFollowUpActions,
  'mail-just-in'({ store, el }) {
    openJustInPopover({ store, state: store.getState(), anchor: el });
  },
  'mail-inbox-look': ({ store, el }) => store.setInboxLook(el.dataset.look),
  'mail-copy-code'({ store, root, id }) {
    if (!copyCode(store, id)) return;
    root.querySelector(`[data-action="mail-copy-code"][data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  },
  'mail-inbox-arrivals'({ store, root }) {
    const writing = document.activeElement?.closest('#draft-text, .compose');
    store.showInboxArrivals();
    if (writing?.isConnected) return;
    root.querySelector('[data-action="mail-inbox-look"][aria-pressed="true"]')?.focus({ preventScroll: true });
  },
  'mail-highlight-reply'({ store, root, id }) {
    const state = store.getState();
    if (state.isReadOnly || !isInboxView(state) || inboxLookOf(state) !== 'highlights'
      || !state.visibleItems.some((item) => item.id === id)) return;
    const openReader = state.openedId !== id || state.selectedId !== id || state.mail.writing;
    const openMobile = !state.mobileDetailOpen && isNarrow();
    if (openReader || openMobile) {
      store.selectItem(id, { openMobile, replyPreview: true });
    }
    void startAnswer({ store, root, id });
  },
  'mail-show-tracking'({ store, id }) {
    if (!store.trackingRevealMail?.(id, { isNarrow: isNarrow() })) store.showNotice?.('This mail is no longer in Tracking.');
  },
  'mail-presentation': ({ store, el }) => store.setMailPresentation(el.dataset.view),
  'mail-newsletter-view'({ store, el }) {
    const wanted = el.dataset.view;
    // Chosen again: back to what the width of the list says.
    store.setNewsletterView(store.getState().mail.newsletterView === wanted ? '' : wanted);
  },
  'mail-newsletter-views'({ store, el }) {
    const now = store.getState().mail.newsletterView;
    openMenu(el, NEWSLETTER_VIEWS.map(([view, label, note]) => ({ label, note, isOn: now === view, act: () => store.setNewsletterView(view) })), 'Show newsletters as');
  },
  'mail-select-mode': ({ store }) => store.toggleMailSelection(),
  'mail-select-row': ({ store, id, event }) => store.selectInboxMail(id, event.shiftKey),
  'mail-clear-selection'({ store, root }) {
    store.clearMailSelection();
    root.querySelector('[data-menu="mailAccounts"]')?.focus({ preventScroll: true });
  },
  'mail-act-selected': ({ store, el, id }) => actOnMailSelection(store, el, id),
  'mail-more': ({ hooks, id }) => void hooks.mail?.more(id),
  'mail-folder-refresh': ({ hooks }) => void hooks.mail?.refreshFolder?.(),
  'mail-box'({ store, el, root }) {
    if (el.hasAttribute('data-show-priority')) {
      store.showPriorityMail();
      const heading = root.querySelector('[data-group="matters"] .group-fold');
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: 'nearest' });
      return;
    }
    store.showFilter(false);
    store.setStatusFilter(el.dataset.status);
  },
  'mail-find': ({ hooks }) => void hooks.mail?.find(),
  'mail-reload': ({ store }) => void store.syncServer(),
  'mail-search-retry'({ hooks }) {
    void hooks.mail?.retrySearch?.();
  },
  'mail-detail-retry'({ hooks, id, el }) {
    const anchor = el.closest('.past-mail')?.querySelector('[data-action="mail-unfold"]') || el.closest('.reader-in');
    anchor?.focus({ preventScroll: true });
    void hooks.mail?.retryDetail(id);
  },
  'mail-rest': ({ hooks, id }) => void hooks.mail?.rest(id),
  'mail-pictures': ({ hooks, id }) => void hooks.mail?.pictures(id),
  'mail-pictures-always'({ store, hooks, id }) {
    void store.setMailSetting({ asksPictures: false });
    void hooks.mail?.pictures(id);
  },
  'mail-thread-latest'({ store, root, id }) {
    if (!store.getState().mail.unfolded.includes(id)) store.toggleMailMessage(id);
    const latest = root.querySelector(`.conversation [data-action="mail-unfold"][data-id="${CSS.escape(id)}"]`);
    latest?.focus({ preventScroll: true });
    scrollToThreadMessage(latest, { align: true });
  },
  'mail-unfold': ({ store, id }) => store.toggleMailMessage(id),
  'mail-look': (context) => void look(context),
  'mail-summarise': ({ hooks, id }) => void hooks.mail?.summarise(id),
  'mail-reply': ({ store, root, id, el }) => void startAnswer({ store, root, id, suggested: Number(el.dataset.n) }),
  'mail-look-close': ({ store }) => store.setMailLook(null),
  'mail-save': (context) => void save(context),
  'mail-noted': ({ store }) => void store.noteRefused(),
  'open-outbox-draft': ({ store, id }) => store.openWriting(id),
  /** Mail that still waits for an answer is not put away by accident. */
  'mail-archive-alerts'({ store, id }) {
    const state = store.getState();
    if (state.isReadOnly || !isShownMail(state, id)) return;
    const run = alertRunOf(state, id);
    if (run.length > 1) void store.archiveMails(run);
  },
  'mail-archive-message'({ store, id }) {
    const state = store.getState();
    if (!state.isReadOnly && isShownMail(state, id)) void store.putMail(id, 'archive');
  },
  'mail-newsletter-save'({ store, id }) {
    const state = store.getState();
    if (state.isReadOnly || !isShownMail(state, id)) return;
    const item = state.items.find((item) => item.id === id);
    if (item) return store.toggleReadLater(id);
    return store.saveFolderMail(id, !state.server?.mail?.readLater?.some((item) => item.id === id));
  },
  'mail-archive-all'({ store, el, id }) {
    const visibleGroup = () => {
      const state = store.getState();
      if (state.isReadOnly || !state.mail.isOn || state.section !== 'mail' || state.statusFilter !== 'active' || state.query.trim()) return;
      return displayedInboxGroups(state, state.visibleItems).find((group) => group.id === id && group.id !== 'all');
    };
    const group = visibleGroup();
    if (!group) return;
    const { items, title } = group;
    const state = store.getState();
    const archive = () => {
      const current = visibleGroup();
      if (!current || store.getState().mail.account !== state.mail.account) return;
      const ids = new Set(current.items.map((item) => item.id));
      if (items.some((item) => !ids.has(item.id))) return store.showNotice('The section changed. Open Archive all again.');
      void store.archiveMails(items);
    };
    askArchiveSection({ state, el, items, title, archive });
  },
};

const ROLES = { bin: 'trash', junk: 'shield' };

/** The accounts, each with what the agent may do, and the folders of the one in view. */
export function accountMenu({ store, state, el }) {
  const accounts = accountsOf(state);
  const together = accounts.filter(isWithAgent);
  const isAll = !accounts.some(({ source }) => source === state.mail.account);
  const inFolder = state.statusFilter === 'folder';
  const note = (account) => (isWithAgent(account) ? 'Shared with your agent' : 'Private');
  const shown = state.mail.folders.filter(({ account }) => (isAll ? together.some(({ source }) => source === account) : account === state.mail.account));
  return {
    label: 'Accounts and folders',
    entries: [
      // Check mail now lives here since the header keeps only the sort menu and Write (design of 21 December).
      !state.isReadOnly && !inFolder && { label: state.sectionRefresh?.mail?.busy ? 'Checking mail…' : 'Check mail now', icon: 'reset', isDim: Boolean(state.sectionRefresh?.mail?.busy), act: () => void store.refreshSection('mail') },
      !state.isReadOnly && !inFolder && null,
      ...boxesIn(state).map(({ id, label }) => ({
        label,
        isOn: state.statusFilter === id && (id !== 'active' || isAll || together.length < 2),
        act: () => (id === 'active' && together.length && state.mail.account ? store.setMailAccount('') : store.setStatusFilter(id)),
      })),
      null,
      together.length > 1 && { label: 'Mail', note: `${together.length} accounts shared with AI`, icon: 'mail', isOn: isAll && !inFolder, act: () => store.setMailAccount('') },
      ...accounts.map((account) => ({
        label: account.label, note: note(account), icon: isWithAgent(account) ? 'mail' : 'lock',
        isOn: !inFolder && (state.mail.account === account.source || (isAll && together.length < 2 && (together[0] || accounts[0]) === account)),
        act: () => store.setMailAccount(together.length === 1 && isWithAgent(account) ? '' : account.source),
      })),
      shown.some(({ folders }) => folders.length) && null,
      ...shown.flatMap(({ account, label, folders }) => folders.map((folder) => {
        const name = folder.role === 'bin' ? 'Bin' : folder.name;
        const stateNote = folder.checkedAt == null
          ? 'Not downloaded yet'
          : folder.count === 0
            ? `Empty · Last checked ${mailTime(folder.checkedAt)}`
            : `Last checked ${mailTime(folder.checkedAt)}`;
        return {
          label: name,
          note: [shown.length > 1 ? label : '', name !== folder.name ? folder.name : '', stateNote].filter(Boolean).join(' · '),
          icon: ROLES[folder.role] || 'folder',
          isOn: inFolder && state.mail.folder?.account === account && state.mail.folder.path === folder.path,
          act: () => store.openMailFolder({ account, path: folder.path, name }),
        };
      })),
      null,
      isInboxView(state) && inboxLookOf(state) === 'inbox' && {
        label: 'Newsletters as…', note: NEWSLETTER_VIEWS.find(([view]) => view === state.mail.newsletterView)?.[1],
        act: () => mailActions['mail-newsletter-views']({ store, el }),
      },
      canSelectMail(state) && { label: state.mailSelection ? 'Exit selection' : 'Select', key: 'X', act: () => store.toggleMailSelection() },
      { label: 'Mail accounts…', icon: 'gear', act: () => document.querySelector('[data-section="settings"]') && store.openSetting('mail.accounts') },
    ].filter((entry) => entry !== false),
  };
}

export const laterMenu = ({ store, state, el, id }) => ({
  label: 'When it comes back',
  entries: mailLaterEntries(state, el, (at) => void store.putMailLater(id, at)),
});

/** The folders that mail can move to: never drafts or sent mail, and not the one it is in. */
function foldersFor(state, item) {
  const { folders = [] } = state.mail.folders.find(({ account }) => account === item.mail.account) || {};
  return folders.filter(({ role, path }) => role !== 'bin' && path !== item.mail.folder);
}

/** Structured mail actions grouped for the simplified item menu. Nothing here can delete mail for good. */
export function mailMenuParts({ store, state, el, item, visible = new Set() }) {
  const { box, account } = item.mail || {};
  const { id } = item;
  const current = state.items.find((one) => one.id === id);
  const folderSaved = state.server?.mail?.readLater?.some((one) => one.id === id);
  const saved = folderSaved || (current?.saved && current.savedBucket === 'read-later');
  const inMailbox = Object.values(state.mail.lists ?? {}).some((list) => list.items?.some((one) => one.id === id));
  const readLater = !state.isReadOnly && !visible.has('mail-newsletter-save') && (current || folderSaved || inMailbox) && {
    label: saved ? 'Remove from Saved' : 'Save',
    icon: 'saved',
    act: () => (current && !folderSaved ? store.toggleReadLater(id) : store.saveFolderMail(id, !saved)),
  };
  if (box === 'sent') {
    return {
      readLater: readLater || null,
      directBeforeMark: [],
      markRead: null,
      followUp: readLater && state.section === 'mail' && !state.isReadOnly && !item.mail.writing
        ? { label: 'Follow up', icon: 'later', act: () => mailFollowUpActions['mail-follow-up']({ store, el, id }) }
        : null,
      moveTo: null,
      remove: null,
      tune: [],
      view: [],
    };
  }
  if (!box || box === 'drafts') {
    return {
      readLater: null,
      directBeforeMark: [],
      markRead: null,
      followUp: null,
      moveTo: null,
      remove: null,
      tune: [],
      view: [],
    };
  }
  const canChooseSection = sectionChoices(state, current);
  const section = canChooseSection ? importanceGroups(state).find((group) => group.items.some((one) => one.id === id))?.id : undefined;
  const folders = foldersFor(state, item);
  const bin = state.mail.folders.find((one) => one.account === account)?.folders.find(({ role }) => role === 'bin');
  const isInBin = box === 'bin' || (Boolean(bin) && item.mail.folder === bin.path);
  const moveTo = (folder) => ({ label: folder.name, icon: ROLES[folder.role] || 'folder', act: () => void store.moveMail(id, folder) });
  const newsletter = mailKind(item) === 'newsletter';
  // A newsletter's masthead shows the edition and the day, so where it comes from is said here.
  const address = state.mail.details[id]?.from?.address || /<([^<>]+)>$/.exec(item.author || '')?.[1] || '';
  return {
    readLater: readLater || null,
    directBeforeMark: [
      !state.isReadOnly && box !== 'inbox' && !visible.has('done') && { label: 'Back to inbox', icon: 'mail', act: () => void store.putMail(id, 'inbox') },
      !state.isReadOnly && box !== 'inbox' && box !== 'archive' && !visible.has('mail-archive-message') && { label: 'Archive', icon: 'archive', act: () => void store.putMail(id, 'archive') },
    ].filter(Boolean),
    markRead: { label: item.read ? 'Mark as unread' : 'Mark as read', icon: 'mail', key: shortcutLabelOf(state.shortcuts, 'markRead'), act: () => void store.markMail(id, !item.read) },
    followUp: null,
    moveTo: folders.length > 0 ? { label: 'Move to…', icon: 'folder', submenu: folders.map(moveTo), submenuLabel: 'Move to' } : null,
    remove: bin && !isInBin ? { label: 'Delete', note: `Moves this message to ${bin.name} in your mailbox`, icon: 'trash', act: () => void store.putMail(id, 'bin') } : null,
    tune: [
      ...(canChooseSection ? sectionEntries(store, state, current, section) : []),
      ...leaveEntries({ store, state, el, item }),
    ],
    view: [
      newsletter && address && { label: address, note: 'Copies the sender’s address', icon: 'mail', act: () => void navigator.clipboard?.writeText(address).catch(() => {}) },
    ].filter(Boolean),
  };
}

/** What else can be done with a mail. Nothing here can delete it for good. */
export function mailEntries({ store, state, el, item }) {
  const { box, account } = item.mail || {};
  const { id } = item;
  const current = state.items.find((one) => one.id === id);
  const folderSaved = state.server?.mail?.readLater?.some((one) => one.id === id);
  const saved = folderSaved || (current?.saved && current.savedBucket === 'read-later');
  const inMailbox = Object.values(state.mail.lists ?? {}).some((list) => list.items?.some((one) => one.id === id));
  const readLater = !state.isReadOnly && (current || folderSaved || inMailbox) && {
    label: saved ? 'Remove from Saved' : 'Save', icon: 'saved',
    act: () => current && !folderSaved ? store.toggleReadLater(id) : store.saveFolderMail(id, !saved),
  };
  const canChooseSection = sectionChoices(state, current);
  const section = canChooseSection ? importanceGroups(state).find((group) => group.items.some((one) => one.id === id))?.id : undefined;
  const newsletter = mailKind(item) === 'newsletter';
  if (box === 'sent' && readLater) return [
    readLater,
    state.section === 'mail' && !state.isReadOnly && !item.mail.writing && {
      label: 'Follow up', icon: 'later', act: () => mailFollowUpActions['mail-follow-up']({ store, el, id }),
    },
    null,
  ].filter(Boolean);
  if (!box || box === 'drafts' || box === 'sent') return [];
  const folders = foldersFor(state, item);
  const bin = state.mail.folders.find((one) => one.account === account)?.folders.find(({ role }) => role === 'bin');
  const isInBin = box === 'bin' || (Boolean(bin) && item.mail.folder === bin.path);
  const moveTo = (folder) => ({ label: folder.name, icon: ROLES[folder.role] || 'folder', act: () => void store.moveMail(id, folder) });
  // A newsletter's masthead shows the edition and the day, so where it comes from is said here.
  const address = state.mail.details[id]?.from?.address || /<([^<>]+)>$/.exec(item.author || '')?.[1] || '';
  const toolbar = el.closest('[data-mail-toolbar]');
  return [
    newsletter && address && { label: address, note: 'Copies the sender’s address', icon: 'mail', act: () => void navigator.clipboard?.writeText(address).catch(() => {}) },
    !toolbar && newsletter && !isNoReply(item, state.mail.details[id]) && canForward(state, item) && { label: 'Reply', icon: 'reply', act: () => void startAnswer({ store, id }) },
    !toolbar && canReplyAll(state, item) && { label: 'Reply all', icon: 'reply', act: () => void startAnswer({ store, id, all: true }) },
    !toolbar && canForward(state, item) && { label: 'Forward', icon: 'forward', act: () => void startForward({ store, id }) },
    !state.isReadOnly && box !== 'inbox' && { label: 'Back to inbox', icon: 'mail', act: () => void store.putMail(id, 'inbox') },
    { label: item.read ? 'Mark as unread' : 'Mark as read', icon: 'mail', key: shortcutLabelOf(state.shortcuts, 'markRead'), act: () => void store.markMail(id, !item.read) },
    folders.length > 0 && { label: 'Move to…', icon: 'folder', act: () => openMenu(el, folders.map(moveTo), 'Move to') },
    readLater,
    ...(canChooseSection ? sectionEntries(store, state, current, section) : []),
    box !== 'inbox' && box !== 'archive' && { label: 'Archive', icon: 'archive', act: () => void store.putMail(id, 'archive') },
    bin && !isInBin && { label: 'Delete', note: `Moves this message to ${bin.name} in your mailbox`, icon: 'trash', act: () => void store.putMail(id, 'bin') },
    ...leaveEntries({ store, state, el, item }),
    null,
  ];
}
/** Only for a newsletter that says itself how to leave it. The address it names is shown before anything is sent. */
function leaveEntries({ store, state, el, item }) {
  const { at, leftAt } = (!['item', 'rule'].includes(item.private?.by) && state.mail.details[item.id]?.unsubscribe) || {};
  if (!at) return [];
  const ask = () => openMenu(el, [
    { label: 'Unsubscribe', note: `Sends one request to ${at}. No page opens.`, icon: 'close', act: () => void store.unsubscribeFrom(item.id) },
    { label: 'Stay subscribed', icon: 'mail', act: () => {} },
  ], `Unsubscribe from ${senderName(item)}`);
  return [{ label: leftAt ? 'Unsubscribe again' : 'Unsubscribe', note: leftAt ? `You unsubscribed on ${new Date(leftAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : 'Asks first', icon: 'close', act: ask }];
}
