import { isSocialPost } from '../shared/socialSummary.js';
import { quickReplies } from '../places/mail/replyBar.js';
import { isEditorialHome } from './navigation.js';
import { FEED_SECTIONS } from './view.js';
import { isCards, isFlow } from '../places/feed/flow/state.js';
import { flowPages } from '../places/feed/flow/views.js';
import { groupVisibleItems } from '../shared/lists.js';
import { chaptersOf } from '../player/chapters.js';
import { playableOf } from '../player/playable.js';
import { calendarKeys } from '../places/calendar/actions.js';
import { readerItem as contextItem } from '../places/ask/screen.js';
import { canShowSummary } from '../reader/openedSummary.js';
import { requestSummary } from '../reader/summaryControl.js';
import { offersFocus } from '../reader/article.js';
import { canFocus } from '../reader/focus/state.js';
import { isSafeExternalHref } from '../shared/html.js';
import { DICTATE_KEY } from '../shared/dictation/mic.js';
import { canDictate } from '../shared/dictation/state.js';
import { canFeel } from '../shared/moreLess/state.js';
import { canForward, canReplyAll } from '../places/mail/compose.js';
import { canShare } from '../places/share/views.js';
import { openReplyBar, startAnswer, startForward, startMail } from '../places/mail/composeActions.js';
import { mailActions } from '../places/mail/actions.js';
import { openJustInPopover } from '../places/mail/justIn.js';
import { openAskBarHere, openAskHere } from '../places/ask/actions.js';
import { canRefreshBrief } from '../places/brief/refresh.js';
import { canBePrivate } from '../shared/privacy.js';
import { keyCap, runtimeKeysOf, shortcutLabelOf, shownKeysOf } from '../shared/shortcuts.js';
import { isCatchUp } from '../places/feed/catchUpOpen.js';
import { hasPlayable } from '../shared/itemType.js';

/**
 * Every key, once. The keyboard, and the overview behind `?`, both come from this table, so they cannot differ.
 *
 * `keys` are what the browser calls them. `shown` is how the overview writes them. `places` is where a key works; without
 * it, it works everywhere. `when` says whether it can do something now. The first row that fits wins, so a row for one
 * place stands before the one for all places. `exists` leaves a key out of the overview where it can never do anything.
 *
 * @typedef {{ store: any, state: any, hooks: any, event: any }} KeyContext
 * @typedef {{ keys: string[], shown: string[], label: string, group: 'move' | 'item' | 'play' | 'all', places?: string[], when?: (state: any) => boolean, exists?: (state: any) => boolean, run: (context: KeyContext) => void }} KeyRow
 */

const canChange = (state) => !state.isReadOnly;
/** Its lists of notes and history have rows of their own to remove. */
const isLibrary = (state) => state.isServerMode && state.section === 'saved';
const hasItem = (state) => canChange(state) && Boolean(state.selectedItem);
const isEpisode = (state) => canChange(state) && Boolean(playableOf(state.selectedItem, state)) && isOpen(state);
const isOpen = (state) => !isEditorialHome(state) && ((state.section !== 'today' && !isCards(state) && !isFlow(state)) || state.mobileDetailOpen);
/** Where an article is read. In the Brief it has to be opened first. */
const ARTICLE_PLACES = ['brief', 'feed', 'read', 'social', 'saved'];
const canReadInFocus = (state) => hasItem(state) && (state.place.id === 'mail' ? canFocus(state)
  : ARTICLE_PLACES.includes(state.place.id) && (state.section !== 'today' || state.mobileDetailOpen) && offersFocus(state, state.selectedItem));
const canFeelIt = (state) => hasItem(state) && canFeel(state.selectedItem) && !state.selectedItem.hiddenBy;
const playing = (state) => state.podcast.currentId || state.podcast.playingId;
const episode = (state) => state.selectedItem.id;
const hasChapters = (state) => isEpisode(state) && chaptersOf(state, state.selectedItem).length > 0;
const PLAYS = ['feed', 'listen', 'watch', 'saved', 'brief'];
const act = (method) => ({ store }) => store[method]();

const FEED_BARS = FEED_SECTIONS.map((key) => `details[data-remember="${key}"] > summary`).join(', ');
/** The bar of a Feed section that has the focus. */
export const feedBarOf = (target) => (target?.matches?.(FEED_BARS) ? target : null);

function moveList(delta, { store, state, event }) {
  if (isFlow(state) && !state.mobileDetailOpen) {
    const groups = groupVisibleItems(state.section, state.statusFilter, state.visibleItems, state.interestMatchesById, state.feed);
    const pages = flowPages(groups);
    const flow = globalThis.document?.querySelector?.('.flow');
    const finish = flow?.querySelector?.('.flow-finish');
    const behavior = globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
    if (delta < 0 && flow && finish && flow.scrollTop >= finish.offsetTop - flow.clientHeight / 2) {
      const last = flow.querySelectorAll('.flow-page')[pages.length - 1];
      if (last) flow.scrollTo({ top: last.offsetTop, behavior });
      return;
    }
    const at = pages.findIndex(({ id }) => id === state.selectedId);
    const next = at < 0 ? 0 : at + delta;
    if (next >= 0 && next < pages.length) return store.moveSelection(delta, { isReading: false });
    if (delta > 0 && finish) flow.scrollTo({ top: finish.offsetTop, behavior });
    return;
  }
  const page = event?.target?.ownerDocument || globalThis.document;
  const bar = feedBarOf(event?.target);
  // A reader over the list, on a phone, goes from item to item: the bars are out of sight.
  const headers = state.section === 'feed' && !state.mobileDetailOpen && Boolean(page?.querySelector?.(FEED_BARS));
  const header = store.moveSelection(delta, { isReading: isOpen(state), headers, fromHeader: bar?.parentElement.dataset.remember ?? null });
  if (header) return void page.querySelector(`details[data-remember="${header}"] > summary`)?.focus();
  // Off the bar: the focus goes along to the row.
  if (!bar) return;
  const id = store.getState().selectedId;
  bar.blur();
  page.querySelector(`[data-part="list"] [data-feed-type][data-id="${CSS.escape(id)}"] [data-action="select-item"]`)?.focus({ preventScroll: true });
}
function openItem({ store, state, hooks }) {
  if (state.section === 'today' && state.selectedItem) store.openInPlace(state.selectedItem.id, { isNarrow: hooks.isNarrow?.() });
  else if (state.section === 'feed' && !hooks.isNarrow?.() && !isCards(state) && !isFlow(state) && state.selectedId) store.selectItem(state.selectedId);
  else store.openMobileDetail();
  hooks.focusReader?.();
}

/** @type {readonly KeyRow[]} */
export const KEYS = Object.freeze([
  { id: 'next', keys: ['j', 'arrowdown'], shown: ['J', '↓'], label: 'Next', group: 'move', places: ['calendar'], run: ({ store }) => store.moveEntry(1) },
  { id: 'previous', keys: ['k', 'arrowup'], shown: ['K', '↑'], label: 'Previous', group: 'move', places: ['calendar'], run: ({ store }) => store.moveEntry(-1) },
  { keys: ['arrowleft', 'arrowright'], shown: ['←', '→'], label: 'A day back or forward', group: 'move', places: ['calendar'], run: ({ store, event }) => store.moveDays((event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 7 : 1)) },
  { keys: [], shown: ['⇧←', '⇧→'], label: 'A week back or forward', group: 'move', places: ['calendar'], run: () => {} },
  { id: 'calendarToday', keys: ['t'], shown: ['T'], label: 'Today', group: 'move', places: ['calendar'], run: ({ store }) => store.goToToday() },
  { id: 'calendarView', keys: ['v'], shown: ['V'], label: 'Next view', group: 'move', places: ['calendar'], run: ({ store }) => store.nextCalendarView() },
  { id: 'open', keys: ['enter', 'o', ' '], shown: ['Enter', 'O'], label: 'Open', group: 'move', places: ['calendar'], run: calendarKeys.open },
  { id: 'calendarTick', keys: ['x'], shown: ['X'], label: 'Tick off a reminder', group: 'item', places: ['calendar'], run: calendarKeys.tick },
  { id: 'calendarEdit', keys: ['e', 'd'], shown: ['E'], label: 'Edit, or move to another day', group: 'item', places: ['calendar'], run: calendarKeys.edit },
  { id: 'later', keys: ['l'], shown: ['L'], label: 'Later', group: 'item', places: ['calendar'], run: calendarKeys.later },
  { id: 'pin', keys: ['p'], shown: ['P'], label: 'Pin to Brief', group: 'item', places: ['calendar'], run: calendarKeys.pin },
  { id: 'addToBrief', keys: ['B'], shown: ['⇧B'], label: 'Add to today’s Brief', group: 'item', places: ['calendar'], run: calendarKeys.addToBrief },
  { id: 'calendarRemove', keys: ['backspace', 'delete'], shown: ['⌫'], label: 'Remove from the calendar', group: 'item', places: ['calendar'], run: calendarKeys.remove },
  { id: 'calendarAdd', keys: ['n'], shown: ['N'], label: 'Add an event or a reminder', group: 'item', places: ['calendar'], run: calendarKeys.add },
  { id: 'next', keys: ['j', 'arrowdown'], shown: ['J', '↓'], label: 'Next', group: 'move', run: (ctx) => moveList(1, ctx) },
  { id: 'previous', keys: ['k', 'arrowup'], shown: ['K', '↑'], label: 'Previous', group: 'move', run: (ctx) => moveList(-1, ctx) },

  { id: 'playPause', keys: [' '], shown: ['Space'], label: 'Play or pause', group: 'play', places: PLAYS, when: isEpisode, run: ({ store, state }) => store.togglePodcastPlay(episode(state)) },
  { id: 'prevChapter', keys: ['ArrowLeft+shift'], shown: ['⇧←'], label: 'Previous chapter', group: 'play', places: PLAYS, when: hasChapters, run: ({ store, state }) => store.stepChapter(episode(state), -1) },
  { id: 'nextChapter', keys: ['ArrowRight+shift'], shown: ['⇧→'], label: 'Next chapter', group: 'play', places: PLAYS, when: hasChapters, run: ({ store, state }) => store.stepChapter(episode(state), 1) },
  { id: 'skipBack', keys: ['arrowleft'], shown: ['←'], label: 'Back 15 seconds', group: 'play', places: PLAYS, when: isEpisode, run: ({ store, state }) => store.skipPodcast(episode(state), -15) },
  { id: 'skipForward', keys: ['arrowright'], shown: ['→'], label: 'Forward 30 seconds', group: 'play', places: PLAYS, when: isEpisode, run: ({ store, state }) => store.skipPodcast(episode(state), 30) },
  { id: 'slower', keys: ['['], shown: ['['], label: 'Slower', group: 'play', places: PLAYS, when: isEpisode, run: ({ store }) => store.stepPodcastSpeed(-1) },
  { id: 'faster', keys: [']'], shown: [']'], label: 'Faster', group: 'play', places: PLAYS, when: isEpisode, run: ({ store }) => store.stepPodcastSpeed(1) },
  { keys: [], shown: ['⌥+'], label: 'Make the mini player larger', group: 'play', run: () => {} },
  { keys: [], shown: ['⌥−'], label: 'Make the mini player smaller', group: 'play', run: () => {} },

  { id: 'open', keys: ['enter', 'o', ' '], shown: ['Enter', 'O'], label: 'Open', group: 'move', run: openItem },

  { keys: ['x'], shown: ['X', 'E'], label: 'Done, or restore', group: 'item', places: ['saved'], isSavedDoneAlias: true, when: hasItem, run: act('toggleDone') },
  { id: 'done', keys: ['e'], shown: ['E'], label: 'Done, or restore', group: 'item', when: hasItem, run: act('toggleDone') },
  { id: 'private', keys: ['L'], shown: ['⇧L'], label: 'Toggle private status', group: 'item', when: (state) => hasItem(state) && canBePrivate(state, state.selectedItem), run: act('togglePrivate') },
  { id: 'later', keys: ['l'], shown: ['L'], label: 'Later, or back', group: 'item', when: hasItem, run: act('toggleLater') },
  { id: 'reply', keys: ['r'], shown: ['R'], label: 'Reply', group: 'item', places: ['mail'], exists: (state) => Boolean(state.mail?.isOn), when: (state) => hasItem(state) && canReplyAll(state, state.selectedItem), run: ({ store, state, hooks }) => {
    if (hooks.isNarrow?.()) store.openMobileDetail();
    void startAnswer({ store, id: state.selectedItem.id });
  } },
  { keys: ['1', '2'], shown: ['1', '2'], label: 'Choose a suggested reply', group: 'item', places: ['mail'],
    when: (state) => hasItem(state) && state.openedId === state.selectedItem.id
      && !state.mail.details[state.selectedItem.id]?.answer && quickReplies(state, state.selectedItem).length === 2,
    run: ({ store, state, event }) => {
      if (event.isTrusted) void openReplyBar({ store, id: state.selectedItem.id, choice: Number(event.key) - 1 });
    },
  },
  { keys: ['d'], shown: ['D'], label: 'Dictate a reply', group: 'item', places: ['mail'],
    when: (state) => hasItem(state) && state.openedId === state.selectedItem.id
      && state.selectedItem.mail?.box === 'inbox' && canDictate(state),
    run: ({ store, state, event }) => {
      if (event.isTrusted) void openReplyBar({ store, id: state.selectedItem.id }, true);
    },
  },
  { keys: [], shown: ['⌘↵'], label: 'Send this draft', group: 'item', places: ['mail'], run: () => {} },
  { id: 'replyAll', keys: ['R'], shown: ['⇧R'], label: 'Reply all', group: 'item', places: ['mail'], exists: (state) => Boolean(state.mail?.isOn), when: (state) => canReplyAll(state, state.selectedItem), run: ({ store, state, hooks, event }) => {
    if (!event?.isTrusted) return;
    if (hooks.isNarrow?.()) store.openMobileDetail();
    void startAnswer({ store, id: state.selectedItem.id, all: true });
  } },
  { id: 'forward', keys: ['F'], shown: ['⇧F'], label: 'Forward', group: 'item', places: ['mail'], exists: (state) => Boolean(state.mail?.isOn), when: (state) => !state.mailSelection?.ids.size && canForward(state, state.selectedItem), run: ({ store, state, hooks, event }) => {
    if (!event?.isTrusted) return;
    if (hooks.isNarrow?.()) store.openMobileDetail();
    void startForward({ store, id: state.selectedItem.id });
  } },
  { id: 'newMessage', keys: ['c'], shown: ['C'], label: 'New message', group: 'item', places: ['mail'], exists: (state) => Boolean(state.mail?.isOn), when: (state) => canChange(state) && Boolean(state.server.mail?.list?.length), run: ({ store }) => void startMail({ store }) },
  { id: 'mailJustIn', keys: ['J'], shown: ['⇧J'], label: 'Just in', group: 'move', places: ['mail'], exists: (state) => Boolean(state.mail?.isOn), when: (state) => Boolean(state.mail?.isOn && state.statusFilter === 'active' && !state.query?.trim()), run: ({ store, state }) => {
    const anchor = globalThis.document?.querySelector?.('[data-action="mail-just-in"]') || null;
    openJustInPopover({ store, state, anchor });
  } },
  { id: 'markRead', keys: ['m'], shown: ['M'], label: 'Mark as read, or unread', group: 'item', places: ['mail'], exists: (state) => Boolean(state.mail?.isOn), when: (state) => hasItem(state) && state.mail.isOn, run: act('toggleMailRead') },
  { id: 'readingView', keys: ['t'], shown: ['T'], label: 'Read in Focus', group: 'item', exists: (state) => (state.place.id === 'mail' ? Boolean(state.mail?.isOn) : ARTICLE_PLACES.includes(state.place.id)), when: canReadInFocus, run: ({ store }) => store.toggleFocus(true) },
  { id: 'removeSaved', keys: ['backspace', 'delete'], shown: ['⌫'], label: 'Remove from Saved', group: 'item', places: ['saved', 'feed'], when: (state) => hasItem(state) && (isLibrary(state) ? ['saved', 'in-progress'].includes(state.libraryTab) : state.section === 'saved' || state.statusFilter === 'saved'), run: ({ store, state }) => {
    const item = state.selectedItem;
    if (isLibrary(state)) return void (state.libraryTab === 'in-progress' ? store.removeFromInProgress(item.id) : store.removeFromSaved(item.id));
    if (item.kind === 'mail' && state.isServerMode) return void store.saveFolderMail(item.id, false);
    store.toggleSave(item.id);
  } },
  { id: 'save', keys: ['q', 'b'], shown: ['Q', 'B'], label: 'Save, or remove', group: 'item', when: hasItem, run: act('toggleSave') },
  { id: 'saveToNotes', keys: ['S'], shown: ['⇧S'], label: 'Save to notes folder', group: 'item', when: (state) => hasItem(state) && state.isServerMode && ['reading', 'mail', 'video', 'podcast', 'social', 'note'].includes(state.selectedItem.kind), run: ({ store, state }) => void store.saveToNotesFolder(state.selectedItem.id) },
  { id: 'playPauseAny', keys: ['P'], shown: ['⇧P'], label: 'Play or pause what is on', group: 'play', when: (state) => canChange(state) && Boolean(playing(state) || playableOf(state.selectedItem, state)), run: ({ store, state }) => store.togglePodcastPlay(playing(state) || episode(state)) },
  { id: 'pin', keys: ['p'], shown: ['P'], label: 'Pin to Brief', group: 'item', when: hasItem, run: act('togglePin') },
  { id: 'addToBrief', keys: ['B'], shown: ['⇧B'], label: 'Add to today’s Brief', group: 'item', when: hasItem, run: act('toggleBriefToday') },
  { id: 'more', keys: ['+', '='], shown: ['+'], label: 'More like this', group: 'item', when: canFeelIt, run: ({ store }) => void store.feel(undefined, 'more') },
  { id: 'less', keys: ['-', '−'], shown: ['−'], label: 'Less like this', group: 'item', when: canFeelIt, run: ({ store }) => void store.feel(undefined, 'less') },
  { id: 'openOriginal', keys: ['w'], shown: ['W'], label: 'Open the original', group: 'item', places: ['brief', 'feed', 'read', 'watch', 'listen', 'social', 'saved'], when: (state) => isSafeExternalHref(state.selectedItem?.sourceUrl), run: ({ hooks }) => hooks.openOriginal?.() },
  { id: 'share', keys: ['H'], shown: ['⇧H'], label: 'Share', group: 'item', places: ['brief', 'feed', 'read', 'watch', 'listen', 'social', 'saved'], exists: (state) => Boolean(state.isServerMode && !state.isReadOnly), when: (state) => Boolean(canShare(state, state.selectedItem)), run: ({ store, state, event }) => {
    if (event.isTrusted && !event.repeat) store.openShare(state.selectedItem.id);
  } },
  { id: 'highlight', keys: ['h'], shown: ['H'], label: 'Highlight the selected text', group: 'item', when: (state) => state.isServerMode && hasItem(state) && isOpen(state), run: ({ hooks }) => hooks.highlightSelected?.() },
  { id: 'focus', keys: ['f'], shown: ['F'], label: 'Focus: only this', group: 'item', when: (state) => canFocus(state) && isOpen(state), run: ({ store }) => store.toggleFocus(true) },
  { id: 'note', keys: ['n'], shown: ['N'], label: 'New note, or a note on this item', group: 'item', when: canChange, run: ({ store, state, hooks }) => (state.section === 'note' ? store.toggleComposer(true) : hooks.focusNote?.()) },

  { id: 'find', keys: ['g'], shown: ['G', '⌘K'], label: 'Find anything', group: 'all', run: ({ store }) => store.openFind() },
  { id: 'library', keys: ['Y'], shown: ['⇧Y'], label: 'Open Library', group: 'all', run: ({ store }) => store.openLibrary('saved') },
  { id: 'search', keys: ['/'], shown: ['/'], label: 'Search here', group: 'all', run: ({ hooks }) => hooks.focusSearch?.() },
  { keys: [], shown: [DICTATE_KEY], label: 'Dictate, while you are in a text field', group: 'all', exists: canDictate, run: () => {} },
  { id: 'toggleRest', keys: ['a'], shown: ['A'], label: 'Show or hide everything else', group: 'all', places: ['brief'], when: (state) => Boolean(state.page), run: act('toggleRest') },
  { id: 'refreshBrief', keys: ['R'], shown: ['⇧R'], label: 'Write a new edition', group: 'all', places: ['brief'], exists: canRefreshBrief, when: canRefreshBrief, run: ({ store, event }) => { if (!event.repeat) void store.refreshBriefEdition(); } },
  { id: 'ask', keys: ['a'], shown: ['A'], label: 'Ask about this', group: 'all', exists: (state) => Boolean(state.server.ask), when: (state) => Boolean(state.server.ask), run: ({ store }) => { if (!openAskBarHere(store)) openAskHere(store); } },
  { id: 'summary', keys: ['s'], shown: ['S'], label: 'Summary of this item', group: 'all', when: (state) => Boolean(state.selectedItem), run: ({ store, state, event }) => {
    if (event.repeat) return;
    const item = contextItem(state);
    const canSummarise = state.isServerMode && !state.isReadOnly && canShowSummary(item);
    // With a card on the item the key writes there, whether Context is open or not.
    const onCard = canSummarise && Boolean(state.server?.ai) && !isSocialPost(item);
    if (!onCard && state.panel.isOpen && state.panel.tab === 'summary') store.togglePanel(false);
    else if (canSummarise) requestSummary(store);
    else store.openPanel('summary');
  } },
  { id: 'panel', keys: [']'], shown: [']'], label: 'Side panel', group: 'all', run: ({ store }) => {
    // With the strip put away, the key brings it back and opens the panel.
    if (store.getState().panel.railHidden && !store.getState().panel.isOpen) store.hideSidePanel(false);
    store.togglePanel();
  } },
  { id: 'undo', keys: ['z'], shown: ['Z', '⌘Z'], label: 'Undo', group: 'all', when: canChange, run: act('undo') },
  { id: 'settings', keys: [','], shown: [',', '⌘,'], label: 'Settings', group: 'all', run: ({ store }) => store.setSection('settings') },
  { id: 'switchLook', keys: ['D'], shown: ['⇧D'], label: 'Light or dark', group: 'all', when: canChange, run: act('switchLook') },
  { id: 'shortcuts', keys: ['?'], shown: ['?'], label: 'These shortcuts', group: 'all', run: ({ store }) => store.toggleShortcuts() },
  // Last and not one to remap: a key the person gave to something else stays with that.
  { keys: ['u'], shown: ['U'], label: 'Up next, in Catch up', group: 'item', exists: (state) => Boolean(state.isServerMode), when: (state) => hasItem(state) && isCatchUp(state) && hasPlayable(state.selectedItem), run: ({ store, state }) => store.catchUpUpNext(state.selectedItem.id) },
]);

const works = (row, state) => (!row.places || row.places.includes(state.place.id)) && (!row.when || row.when(state));

/** Whether another command in Saved took `x`, so the extra Saved-Done alias should yield. */
const isXClaimed = (shortcuts) => Object.values(shortcuts || {}).some((k) => k === 'x');

const keysForRow = (row, state) => {
  if (row.isSavedDoneAlias) return isXClaimed(state?.shortcuts) ? [] : row.keys;
  return row.id ? runtimeKeysOf(state?.shortcuts, row.id) : row.keys;
};

const shownForRow = (row, state) => {
  if (row.isSavedDoneAlias) {
    const doneCap = shortcutLabelOf(state?.shortcuts, 'done');
    return isXClaimed(state?.shortcuts) ? [doneCap] : ['X', doneCap];
  }
  return row.id ? shownKeysOf(state?.shortcuts, row.id) : row.shown.map(keyCap);
};

/** Display label of the person's current key for `id` (for menus, footers and tooltips). */
export const keyLabel = (state, id) => shortcutLabelOf(state?.shortcuts, id);

/** Capital letters have their own row, such as ⇧P. Without one they do the same as the small letter. */
export const rowFor = (key, state, { mailGroup = false } = {}) => {
  const applies = (row) => works(row, state) || (mailGroup && row.id === 'done' && canChange(state));
  return KEYS.find((row) => keysForRow(row, state).includes(key) && applies(row))
    || KEYS.find((row) => keysForRow(row, state).includes(key.toLowerCase()) && applies(row));
};

/** The rows of the overview: what works in this place, also when nothing is open yet. */
export function keysIn(state) {
  const isHere = (row) => !row.places || row.places.includes(state.place.id);
  const isPossible = (row) => (row.id !== 'removeSaved' || state.section === 'saved' || state.statusFilter === 'saved')
    && (canChange(state) || !row.when || row.when(state));
  const seen = new Set();
  return KEYS
    .filter((row) => isHere(row) && (!row.exists || row.exists(state)) && isPossible(row) && (state.place.id !== 'settings' || row.group === 'all' || row.id === 'playPauseAny') && !seen.has(row.label) && seen.add(row.label))
    .map((row) => ({ ...row, keys: keysForRow(row, state), shown: shownForRow(row, state) }));
}
