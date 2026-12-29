import { bindWishReasons } from '../places/feed/quickActions.js';
import { followReaderToolbar } from '../reader/toolbar.js';
import { followBrief } from '../places/brief/clock.js';
import { BOARD } from '../places/brief/board.js';
import { renderRouteHeader, renderRouteRail, renderRouteTabs, usesDesign } from '../design/production.js';
import { renderCustomizationModal } from '../places/settings/layoutViews.js';
import { feedLookOf, feedPresentationOf, isCards, isFlow } from '../places/feed/flow/state.js';
import { isFeedSection, isStoriesFeed } from '../places/feed/edition.js';
import { feedFilterKey } from '../places/feed/sourceFilter.js';
import { keepBonsai } from '../panel/bonsai/picture.js';
import { dragWidgets } from '../panel/actions.js';
import { copyNoteWithKeys } from '../panel/quickNotes.js';
import { syncAskCompletion } from '../places/ask/views.js';
import { arrangeCalendar } from '../places/calendar/arrange.js';
import { syncMailFrames } from '../places/mail/frame.js';
import { scrollToThreadMessage } from '../places/mail/threadPosition.js';
import { dragItems } from '../shared/itemDrag.js';
import { renderStart } from '../places/start/views.js';
import { renderShare } from '../places/share/views.js';
import { renderNoteView } from '../reader/noteView.js';
import { renderProjectChooser } from '../places/progress/views.js';
import { renderTaskAddDialog } from '../places/taskApps/views.js';
import { renderReminderDialog } from '../places/reminders/views.js';
import { renderPanel } from '../panel/views.js';
import { renderNowPlaying } from '../player/views.js';
import { followPlayerSide } from '../player/side.js';
import { renderFocus } from '../reader/focus/views.js';
import { renderFeedPreview, renderReader } from '../reader/views.js';
import { renderLinkPane } from '../reader/linkReader.js';
import { fillDrafts, forgetDrafts, keepDrafts, takeDraftsOfOthers } from '../shared/drafts.js';
import { createListWindow } from '../shared/listWindow.js';
import { morph, morphElement } from '../shared/morph.js';
import { splitLive } from '../shared/liveLine.js';
import { sameData } from '../shared/sameData.js';
import { renderToast } from '../shared/noticeView.js';
import { followDevice, shownTheme } from '../shared/themes.js';
import { followRoom, isNarrow, roomNow } from '../shared/widths.js';
import { bindActions } from './actions.js';
import { renderBanner } from './banners.js';
import { updateTools as syncMailFormatting } from '../places/mail/bodyEditor.js';
import { bindFields } from './fields.js';
import { isFeedSectionKey } from './view.js';
import { createFilePickers } from './filePickers.js';
import { renderFind } from './find/views.js';
import { mailPresentationOf } from '../places/mail/page.js';
import { isInboxView } from '../places/mail/grouping.js';
import { inboxLookOf } from '../places/mail/highlights.js';
import { isFavouriteSendersOnly } from '../places/mail/list.js';
import { followFocus } from './focus.js';
import { keepFrameStill } from '../shared/scroll.js';
import { renderRouteMain } from './list.js';
import { isEditorialHome } from './navigation.js';
import { bindPaneWidths, renderPaneHandle } from './panes.js';
import { holdArticle } from '../reader/position.js';
import { effectiveMediaKind } from '../places/feed/mediaKinds.js';
import { holdList, holdText, listScroller } from './places.js';
import { createListJump } from './listJump.js';
import { markReading as markReadingOf } from './reading.js';
import { renderShortcuts } from './shortcuts.js';
import { nextChange, observeSorting, observeWaiting } from './sortingWatch.js';
import { isCatchUp } from '../places/feed/catchUpOpen.js';

/** The page in parts. Each is drawn by its own folder, and only when its own HTML changed. */
const PARTS = [
  ['banner', renderBanner],
  ['menu', renderRouteHeader],
  ['list', renderRouteMain],
  ['reader', (state) => {
    if (state.section === 'today' && !state.mobileDetailOpen) return '';
    const reader = isEditorialHome(state) ? renderFeedPreview(state) : renderReader(state);
    // A link opened in the item takes its place here (reader/linkReader.js).
    return reader + renderLinkPane(state, reader);
  }],
  ['panel', (state) => usesDesign(state) && !state.panel.isOpen ? renderRouteRail(state) : renderPanel(state)],
  ['player', renderNowPlaying],
  ['tabs', renderRouteTabs],
  ['focus', renderFocus],
  ['start', renderStart],
  ['notice', (state) => (state.toast ? renderToast(state.toast, state) : '')],
  ['dialog', renderDialog],
];
// The few derived plain objects that are rebuilt for every store view.
const plainInputs = new Set(['counts', 'places', 'place', 'visibleSections']);
const mutableInputs = {
  feed: (value) => [value.sortHold?.reading, value.sortHold?.apply, value.sortHold?.shown, value.sortHold?.waiting, value.sortHold?.offered],
  mail: (value) => [
    value.inboxReview?.reading, value.inboxReview?.pendingPriority, value.inboxReview?.pendingSorted,
    value.inboxReview?.pendingArrivals, value.inboxReview?.pendingHighlights,
    value.inboxReview?.pendingFavourites, value.inboxReview?.pendingSortedFavourites,
  ],
  podcast: (value) => [value.playingId, value.publisherTranscript],
  calendar: (value) => [value.loaded],
  server: (value) => [value.ask],
  toast: (value) => [value.offer, value.icon, value.said, value.step],
};
const sameValues = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);

function sameInput(key, before, after) {
  if (before === after) return true;
  if (plainInputs.has(key)) return sameData(before, after);
  if (Array.isArray(before) && Array.isArray(after)) return sameValues(before, after);
  if (before instanceof Map && after instanceof Map) {
    if (before.size !== after.size) return false;
    for (const [name, value] of before) if (!after.has(name) || after.get(name) !== value) return false;
    return true;
  }
  return false;
}

function mutableInput(key, value) {
  return value != null && Object.hasOwn(mutableInputs, key) ? mutableInputs[key](value) : [];
}

function drawPart(part, state, minute, refreshTime) {
  if (!refreshTime && part.minute === minute && (!part.ownKeys || sameValues(part.ownKeys, Reflect.ownKeys(state))) &&
    part.inputs.every(([key, before, mutable, own]) =>
      own === Object.hasOwn(state, key) && sameInput(key, before, state[key])
        && sameValues(mutable, mutableInput(key, state[key])))) return part.html;
  const keys = new Set();
  const input = (key) => [key, state[key], mutableInput(key, state[key]), Object.hasOwn(state, key)];
  const remember = (key) => {
    if (keys.has(key)) return;
    keys.add(key);
    if (part.trackedKeys === keys) part.inputs.push(input(key));
  };
  let ownKeys;
  const tracked = new Proxy(state, {
    get(snapshot, key) {
      remember(key);
      return snapshot[key];
    },
    has(snapshot, key) {
      remember(key);
      return key in snapshot;
    },
    ownKeys(snapshot) {
      // Enumeration can affect the output even if a field isn't read.
      ownKeys = Reflect.ownKeys(snapshot);
      for (const key of ownKeys) remember(key);
      return ownKeys;
    },
  });
  part.html = part.render(tracked);
  part.inputs = [...keys].map(input);
  part.trackedKeys = keys;
  part.ownKeys = ownKeys;
  part.minute = minute;
  return part.html;
}

const IN_SHELL = ['menu', 'list', 'reader', 'panel'];
const AFTER_ARCHIVE = new Set(['menu', 'panel', 'tabs']);
const LIST = PARTS.findIndex(([name]) => name === 'list');
const NOTICE_MS = 8000;

const hasLayoutDialog = (state) => state.canCustomizeLayout && !state.isServerMode && state.customizationOpen;
const hasDialog = (state) => Boolean(state.showShortcuts || hasLayoutDialog(state) || state.find.isOpen || state.progress?.chooser?.isOpen || state.taskApps?.addDialog || state.reminderRows?.dialog || state.noteView || state.share?.open);

function renderDialog(state) {
  if (state.taskApps?.addDialog) return renderTaskAddDialog(state);
  if (state.reminderRows?.dialog) return renderReminderDialog(state);
  if (state.progress?.chooser?.isOpen) return renderProjectChooser(state);
  if (state.showShortcuts) return renderShortcuts(state);
  if (state.noteView) return renderNoteView(state);
  if (state.share?.open) return renderShare(state);
  if (hasLayoutDialog(state)) return renderCustomizationModal(state);
  return state.find.isOpen ? renderFind(state) : '';
}

/**
 * Render the complete HTML string for the Counterphase web shell.
 * Exported so tests can verify XSS safety, snapshot mode banners, and action isolation.
 *
 * @param {ReturnType<ReturnType<import('../state/store.js').createStore>['getState']>} state
 * @returns {string}
 */
export function renderAppHtml(state) {
  return renderFrame((render) => render(state), isEditorialHome(state));
}

function renderFrame(fill, editorialHome = false) {
  const part = ([name, render]) => {
    const handle = renderPaneHandle(name);
    const id = handle ? ` id="pane-${name}"` : '';
    const content = `<div class="part" data-part="${name}"${id}>${fill(render)}</div>`;
    return name === 'panel' ? handle + content : content + handle;
  };
  const inShell = PARTS.filter(([name]) => IN_SHELL.includes(name));
  return `${part(PARTS[0])}<div class="shell${editorialHome ? ' editorial-home' : ''}">${inShell.map(part).join('')}</div>${PARTS.slice(1 + inShell.length).map(part).join('')}`;
}

/**
 * Mounts and manages the Counterphase web UI inside `root`.
 *
 * @param {HTMLElement} root
 * @param {ReturnType<import('../state/store.js').createStore>} store
 */
export function mountApp(root, store, hooks = {}) {
  const files = createFilePickers(store);
  const context = { store, hooks, files, isNarrow };
  const restoreFocus = followFocus(root);
  keepFrameStill(root, isNarrow);
  const fitReaderToolbar = followReaderToolbar(root);
  const stopBrief = followBrief(root, store);
  const scrolls = new Map();
  const scrollTimers = new Map();
  function revealScrollbar({ target }) {
    if (!target.matches?.('.feed-col, .route-design .sc, .detail-col, .panel-body, .groups, .settings-main, .start')) return;
    const timer = scrollTimers.get(target);
    if (timer) clearTimeout(timer);
    else target.classList.add('is-scrolling');
    scrollTimers.set(target, setTimeout(() => {
      target.classList.remove('is-scrolling');
      scrollTimers.delete(target);
    }, 800));
  }
  root.addEventListener('scroll', revealScrollbar, { capture: true, passive: true });
  // Every button shown as an icon alone has a name. Where it has no tooltip of its own, its name is the tooltip.
  const giveTooltip = ({ target }) => {
    const control = target instanceof Element && target.closest('button, a[href], [role="button"]');
    // A button laid over a whole row on the Brief is no icon: its words are the row's, and would cover the row below.
    if (!control || control.title || control.matches('.bo-open, .so-open') || control.closest('[data-closed]')) return;
    const name = control.getAttribute('aria-label');
    if (name && !control.textContent.trim()) control.title = name;
  };
  root.addEventListener('pointerover', giveTooltip, true);
  root.addEventListener('focusin', giveTooltip, true);
  // Show and Hide on a section stay as the person left them, across places and reloads (frame/view.js).
  root.addEventListener('toggle', ({ target }) => {
    if (!(target instanceof HTMLDetailsElement) || !target.dataset.remember) return;
    if (isFeedSectionKey(target.dataset.remember)) target.querySelector(':scope > summary')?.setAttribute('aria-expanded', String(target.open));
    else store.rememberDisclosure?.(target.dataset.remember, target.open);
  }, true);
  // A Feed section also opens for an item shown from elsewhere, so only the person's own press on its bar is kept.
  root.addEventListener('click', ({ target }) => {
    const section = target instanceof Element && target.closest('summary')?.parentElement;
    if (section && isFeedSectionKey(section.dataset.remember)) store.rememberDisclosure?.(section.dataset.remember, !section.open);
  });
  const drawn = new Map();
  let previous = null;
  let readerOpener = null;
  let panelOpener = null;
  let calendarPane = null;
  const calendarRoom = new ResizeObserver(([{ contentRect }]) => {
    if (!calendarPane || !contentRect.width) return;
    const state = store.getState();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const compact = contentRect.width <= 54 * rem;
    if (state.calendar.isPhone !== compact) store.setCalendarWidth(compact);
    else arrangeCalendar(root, state);
  });
  let keyedAt = -Infinity;
  document.addEventListener('keydown', () => void (keyedAt = performance.now()), true);

  root.innerHTML = renderFrame(() => '');
  const shell = root.querySelector('.shell');
  const parts = PARTS.map(([name, render]) => ({ name, render, el: root.querySelector(`[data-part="${name}"]`) }));
  const windows = createListWindow(root, () => listScroller(root));
  parts[LIST].render = (state) => {
    const route = listOf(state);
    const feed = isFeedSection(state.section);
    const mail = state.section === 'mail';
    const mode = feed ? feedPresentationOf(state) : mail ? mailPresentationOf(state) : '';
    return windows.draw(state, `${route}|${mode}`, renderRouteMain,
      !previous || listOf(previous) !== route ? scrolls.get(route)?.top || 0 : undefined,
      { enabled: feed || mail, watchEdges: mail, warmCards: state.section === 'reading' && mode === 'cards' });
  };
  const askStatus = document.createElement('p');
  askStatus.className = 'ask-status sr-only';
  askStatus.setAttribute('role', 'status');
  root.append(askStatus);
  // Stage changes of sorting, said once (words of C7). Failures interrupt; the rest waits for a pause.
  const sortingNews = document.createElement('div');
  sortingNews.className = 'sorting-news sr-only';
  sortingNews.innerHTML = '<p role="status" aria-live="polite" data-news="polite"></p><p role="alert" data-news="assertive"></p>';
  root.append(sortingNews);
  const announce = (said) => {
    for (const assertive of [false, true]) {
      const text = said.filter((one) => Boolean(one.assertive) === assertive).map(({ text: words }) => words).join(' ');
      if (text) sortingNews.querySelector(`[data-news="${assertive ? 'assertive' : 'polite'}"]`).textContent = text;
    }
  };
  let sortingTimer = null;
  // Reading a list: scrolling it, or touching or keying anything in it. Newly sorted results then wait (reading.js).
  const markReading = () => markReadingOf(store);
  const inList = (target) => Boolean(target?.closest?.('[data-part="list"], [data-part="reader"]')) && !target.closest('[data-action="sorting-update-list"]');
  root.addEventListener('wheel', ({ target }) => inList(target) && markReading(), { capture: true, passive: true });
  root.addEventListener('touchmove', ({ target }) => inList(target) && markReading(), { capture: true, passive: true });
  root.addEventListener('pointerdown', ({ target }) => inList(target) && markReading(), true);
  const onKeyMarkReading = ({ target }) => {
    if (target?.closest?.('input, textarea, select, [contenteditable="true"], .pop, dialog')) return;
    if (inList(target) || target === document.body || target === document.documentElement) markReading();
  };
  document.addEventListener('keydown', onKeyMarkReading, true);
  const feedBelowTop = new WeakSet();
  const applyFeedAtTop = ({ target }) => {
    const state = store.peek();
    if (state.section !== 'feed' || target !== listScroller(root)) return;
    if (target.scrollTop > 2) feedBelowTop.add(target);
    else if (feedBelowTop.delete(target) && state.feed?.sortHold?.waiting) store.updateSortedList('feed');
  };
  root.addEventListener('scrollend', applyFeedAtTop, true);
  const panes = bindPaneWidths(root);
  const jumps = createListJump(root, () => listScroller(root));
  bindActions(root, context);
  bindWishReasons(root, store);
  bindFields(root, context);
  dragWidgets(root, store);
  copyNoteWithKeys(root, store);
  dragItems(root, store);

  const layoutJobs = new Map();
  let layoutFrame = null;
  function afterLayout(name, job) {
    layoutJobs.set(name, job);
    if (layoutFrame !== null) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = null;
      const jobs = [...layoutJobs.values()];
      layoutJobs.clear();
      for (const run of jobs) run();
    });
  }

  function update(state, refreshTime = false) {
    if (previous && previous.section !== state.section) {
      // A list that is opened again is put in order at once.
      for (const hold of [state.feed?.sortHold, state.mail?.inboxReview]) {
        if (!hold) continue;
        if (hold.reading) hold.reading = false;
        if (state.section === 'mail' && hold === state.mail?.inboxReview && hold.ready) hold.reveal = 'all';
        store.invalidateState();
      }
    }
    const news = observeSorting(state);
    const minute = Math.floor(Date.now() / 60_000);
    const html = parts.map(part => state.trackingBeforeArchive && AFTER_ARCHIVE.has(part.name) && drawn.has(part.name)
      ? drawn.get(part.name)
      : drawPart(part, state, minute, refreshTime || (part.name === 'menu' && news.length > 0)));
    const changed = new Set(parts.filter(({ name }, index) => drawn.get(name) !== html[index]).map(({ name }) => name));
    // A list in which only a count moved, such as how far sorting has got, keeps its rows: that line alone changes.
    const liveOnly = changed.has('list') && liveLinesOnly(drawn.get('list'), html[LIST]);
    if (liveOnly) changed.delete('list');
    const active = document.activeElement;
    const hadFocus = root.contains(active);
    const hadReaderFocus = Boolean(active.closest('[data-part="reader"]'));
    const hadPanelFocus = Boolean(active.closest('[data-part="panel"]'));
    const hadYearDay = active.matches('[data-year-day]');
    const hadCalendarFocus = Boolean(active.closest('.cal'));
    const editorialHome = isEditorialHome(state);
    const wasEditorialHome = previous && isEditorialHome(previous);
    const openedFeed = state.section === 'feed' && !editorialHome && (wasEditorialHome || previous?.section !== 'feed');
    if (openedFeed || (state.mobileDetailOpen && !previous?.mobileDetailOpen)) readerOpener = active;
    const summaryOpened = state.panel.isOpen && state.panel.tab === 'summary'
      && (!previous?.panel.isOpen || previous.panel.tab !== 'summary')
      && state.summaryRequest && state.summaryRequest !== previous?.summaryRequest;
    if ((state.panel.isOpen && !previous?.panel.isOpen) || summaryOpened) panelOpener = active;
    const isSamePlace = previous && listOf(previous) === listOf(state);
    const isSameItem = previous && previous.selectedId === state.selectedId;
    const switchesStoryView = previous && previous.section === state.section && previous.statusFilter === state.statusFilter
      && isStoriesFeed(previous) && isStoriesFeed(state) && !isSamePlace;

    if (previous && !isSamePlace) {
      const list = listScroller(root);
      const top = list?.scrollTop || 0;
      const anchor = top && list.hasAttribute('data-windowed-list') ? holdList(root, windows.reveal) : null;
      scrolls.set(listOf(previous), { top, anchor });
    }
    const hadThread = Boolean(root.querySelector('.conversation'));
    const present = keepTyped(state);
    // A topic that opens or closes in place grows downward from what was pressed, so the rows under it do move.
    const hasNewTopicOpen = previous?.feed?.openTopic?.key !== state.feed?.openTopic?.key
      || previous?.feed?.trendingExpanded !== state.feed?.trendingExpanded;
    const releaseList = changed.has('list') && !state.revealId && !hasNewTopicOpen && (isSamePlace || (switchesStoryView && !scrolls.has(listOf(state))))
      ? holdList(root, windows.reveal) : null;
    const releaseText = isSameItem && (changed.has('reader') || changed.has('focus'))
      ? holdArticle(root) || holdText(root) : null;

    render(state, html, changed, liveOnly, present, editorialHome);
    const destination = listOf(state);
    if (!isSamePlace) afterLayout('list', () => {
      if (listOf(previous) !== destination) return;
      const list = listScroller(root);
      if (list) {
        const place = scrolls.get(destination);
        settleScroll(list, place?.top || 0, Boolean(state.revealId), place?.anchor, () => listOf(previous) === destination);
      }
      releaseList?.();
    });
    else if (releaseList && !layoutJobs.has('list')) afterLayout('list', () => {
      if (listOf(previous) === destination) releaseList();
    });
    windows.mounted();
    afterLayout('jumps', jumps.refresh);
    if (!isSameItem) afterLayout('reader', () => {
      const detail = root.querySelector('.detail-col');
      if (detail) detail.scrollTop = 0;
    });
    else if (releaseText && !layoutJobs.has('reader')) afterLayout('reader', () => {
      if (previous.selectedId === state.selectedId) releaseText();
    });
    if (changed.has('list')) {
      // A calendar card needs its position before the next pointer event.
      if (state.section === 'event' || previous?.section === 'event') arrangeCalendar(root, state);
      const pane = root.querySelector('.cal');
      if (pane !== calendarPane) {
        calendarRoom.disconnect();
        calendarPane = pane;
        if (pane) calendarRoom.observe(pane);
      }
    }
    if (changed.has('reader')) syncMailFormatting(root.querySelector('mail-body-editor'));
    if (changed.has('reader') || changed.has('focus') || previous?.theme !== state.theme || previous?.deviceDark !== state.deviceDark
      || previous?.panel.isOpen !== state.panel.isOpen || previous?.mail?.details !== state.mail?.details) {
      afterLayout('mail-frames', () => syncMailFrames(root, previous));
    }
    if (previous && !isSamePlace && state.backAt) afterLayout('return', () => {
      if (previous.backAt === state.backAt) showWhereFrom(state.backAt);
    });
    const returningToScroll = !isSamePlace && scrolls.get(destination)?.top > 0;
    const followsSelection = isSamePlace || (!isFeedSection(state.section) && !returningToScroll);
    if (previous && (state.revealId || (followsSelection && previous.selectedId !== state.selectedId))) {
      const isInBrief = state.section === 'today' && previous.section === 'today';
      afterLayout('selection', () => {
        if (listOf(previous) === destination && previous.selectedId === state.selectedId) followSelection(previous, isInBrief, state.revealId);
      });
    }
    // After whatever above moves the list.
    if (changed.has('list')) afterLayout('sorting-line', showSortingLine);
    if (state.panel.isOpen && state.panel.tab === 'tracking' && state.tracking?.revealKey) {
      const revealKey = state.tracking.revealKey;
      afterLayout('tracking-reveal', () => {
        const card = root.querySelector(`[data-tracking-card="${CSS.escape(revealKey)}"]`);
        card?.scrollIntoView({ block: 'center' });
        store.trackingClearReveal?.();
      });
    }
    if (
      !previous ||
      previous.section !== state.section ||
      previous.showsInProgress !== state.showsInProgress ||
      previous.showsHighlights !== state.showsHighlights ||
      previous.showsJournal !== state.showsJournal ||
      previous.settings.section !== state.settings.section ||
      previous.feed?.socialNetwork !== state.feed?.socialNetwork ||
      previous.feed?.mediaKind !== state.feed?.mediaKind
    ) afterLayout('chosen', showChosen);
    if (changed.has('list') || previous?.panel.isOpen !== state.panel.isOpen) afterLayout('saved-tabs', syncSavedTabsFade);
    // A row opened in place on the Brief: what it really adds to a row (with its 2 px above and 8 px below) sets the
    // budget, so the rows under it keep the room it does not use. Measured when drawn, never on resize.
    if (state.briefOpenId && changed.has('list')) afterLayout('brief-open', () => {
      const open = root.querySelector('.bd .bo[data-open]');
      if (open?.dataset.id === state.briefOpenId) store.noteBriefOpenSize(state.briefOpenId, Math.ceil(open.getBoundingClientRect().height) + 10 - BOARD.row);
    });
    if (previous && state.settings.target && previous.settings.seq !== state.settings.seq) {
      afterLayout('setting', () => document.getElementById(`setting-${state.settings.target}`)?.scrollIntoView({ block: 'center' }));
    }
    const inFront = state.start.isOpen ? ['start', 'notice'] : hasDialog(state) ? ['dialog', 'notice'] : html[PARTS.findIndex(([name]) => name === 'focus')] ? ['focus', 'notice'] : null;
    const phone = isNarrow();
    const wideAsk = root.dataset.ask === 'wide';
    const sheet = phone && state.panel.isOpen && Boolean(root.querySelector('.panel'));
    const phoneReader = phone && state.mobileDetailOpen && Boolean(root.querySelector('.detail-col:not(.is-empty)'));
    for (const child of root.children) {
      if (child === askStatus || child === sortingNews) continue;
      const inert = (wideAsk && child.dataset.part === 'tabs') || (inFront
        ? !inFront.includes(child.dataset.part) && !child.matches('.video-stage')
        : sheet && !child.matches('.shell'));
      if (child.inert !== inert) child.inert = inert;
      // Under Setup the app is not shown at all, so no part of it can look clickable and do nothing.
      const under = inert && state.start.isOpen;
      if (child.classList.contains('is-under-start') !== under) child.classList.toggle('is-under-start', under);
    }
    for (const child of shell.children) {
      const part = child.dataset.part;
      const inert = (sheet && part !== 'panel')
        || (phoneReader && part === 'list')
        || (part === 'reader' && (wideAsk || (phone && !phoneReader)));
      if (child.inert !== inert) child.inert = inert;
    }
    if (changed.has('list') || changed.has('reader') || changed.has('panel') || !isSamePlace) panes.sync();
    if (changed.has('reader')) fitReaderToolbar();
    focusWhatOpened(state);
    if (!inFront && !sheet && openedFeed && !wideAsk) focusFirst(root.querySelector('.back-pill'));
    if (changed.has('reader') && (!hadThread || !isSameItem || (phoneReader && !previous?.mobileDetailOpen))) {
      afterLayout('mail-thread', () => {
        if (previous.selectedId === state.selectedId) scrollToThreadMessage(root.querySelector('.mail-thread-current'));
      });
    }
    if (!inFront) {
      if (state.section === 'event' && hadCalendarFocus && !sheet) {
        const { view } = state.calendar;
        if (view === 'day' && hadYearDay) root.querySelector('.cal-head h1')?.focus();
        else if (view === 'year' && (previous?.calendar.view === 'day' || (hadYearDay && !active.isConnected))) {
          root.querySelector('[data-year-day][tabindex="0"]')?.focus();
        }
      }
      if ((sheet || summaryOpened || (state.panel.isOpen && !previous?.panel.isOpen && hadPanelFocus))
          && !document.activeElement.closest('.panel, .pop, dialog[open]')) {
        focusFirst(root.querySelector('.panel [aria-selected="true"]'));
      } else if (previous?.panel.isOpen && !state.panel.isOpen && (phone || hadPanelFocus || previous.ask.isWide)) {
        const openedFromSummary = previous.panel.tab === 'summary' && previous.summaryRequest?.id === previous.selectedId;
        const summary = openedFromSummary && root.querySelector('[data-reader-toolbar] [data-action="summarise-item"]:not([data-overflowed])');
        const moreActions = openedFromSummary && root.querySelector('[data-reader-toolbar] [data-menu="item"]');
        focusFirst(summary, panelOpener, moreActions, root.querySelector(`:is(.panel-rail, .rail) [data-tab="${CSS.escape(previous.panel.tab)}"]`), root.querySelector('.sb .panel-toggle'), root.querySelector('.hd .panel-toggle'), root.querySelector('.back-pill'), root.querySelector('[data-menu="phone-places"]'));
      } else if ((editorialHome && previous?.section === 'feed' && !wasEditorialHome && hadReaderFocus)
          || (phone && previous?.mobileDetailOpen && !state.mobileDetailOpen)) {
        focusFirst(readerOpener, root.querySelector('.item-card.is-selected :is(.item, .open), [data-feed-type].on .open, .story-perspective [aria-current="true"]'), root.querySelector(':is(.menu, .hd) [aria-current="page"]'), root.querySelector('.tab[aria-current="page"]'));
      }
    }
    if (state.toast?.id !== previous?.toast?.id) dismissLater(state.toast);
    syncAskCompletion(askStatus, state.ask, previous?.ask);
    announce([...news, ...observeWaiting({ feed: state.feed?.sortHold?.offered || 0, mail: state.mail?.inboxReview?.pendingSorted || 0 })]);
    // A finished line or "Your Brief is ready" ends by time.
    clearTimeout(sortingTimer);
    const wake = nextChange();
    if (wake !== null) sortingTimer = setTimeout(() => update(store.getState(), true), wake);
    previous = state;
    // An archive already has a layout pass to restore the reading place. Check focus after those measurements.
    if (state.trackingBeforeArchive) afterLayout('archive-focus', () => restoreFocus(hadFocus));
    else restoreFocus(hadFocus);
  }

  function render(state, html, changed, liveOnly, present, editorialHome) {
    const data = (el, key, value) => {
      if (el.dataset[key] !== value) el.dataset[key] = value;
    };
    shell.classList.toggle('editorial-home', editorialHome);
    root.toggleAttribute('data-design-route', usesDesign(state));
    data(document.documentElement, 'theme', shownTheme(state));
    for (const [key, value] of Object.entries({
      navigation: state.navigationLayout,
      sidebar: state.sidebarCollapsed ? 'collapsed' : 'expanded',
      place: state.place.id,
      feedLook: isFlow(state) ? 'flow' : isCards(state) ? 'cards' : 'list',
      mobileDetail: state.mobileDetailOpen ? 'open' : 'closed',
      rail: state.panel.railHidden || usesDesign(state) ? 'hidden' : 'shown',
      ask: state.ask.isWide && state.panel.isOpen && state.panel.tab === 'ask' ? 'wide' : 'normal',
    })) data(root, key, value);
    parts.forEach(({ name, el }, index) => {
      if (!changed.has(name)) return;
      morph(el, html[index]);
      drawn.set(name, html[index]);
    });
    if (liveOnly) {
      liveOnly.forEach((line, index) => line !== null && morphElement(liveOnly.elements[index], line));
      drawn.set('list', html[LIST]);
    }
    data(root, 'panel', root.querySelector('[data-part=panel] .panel') ? 'open' : 'closed');
    fillDrafts(root, present);
  }

  /**
   * When two drawings of the list differ only in what their live lines say (shared/liveLine.js), the lines that changed
   * (null for the same), with the elements they are drawn in. Otherwise null.
   */
  function liveLinesOnly(before, after) {
    if (before === undefined) return null;
    const was = splitLive(before);
    const now = splitLive(after);
    if (!now.lines.length || was.frame !== now.frame || was.lines.length !== now.lines.length) return null;
    const elements = [...parts[LIST].el.querySelectorAll('[data-sorting-line], [data-live-line]')];
    if (elements.length !== now.lines.length || now.lines.some((line) => !line)) return null;
    return Object.assign(now.lines.map((line, index) => (line === was.lines[index] ? null : line)), { elements });
  }

  /** A strip of choices that is wider than the page starts at the one that is chosen. */
  function showChosen() {
    for (const chosen of root.querySelectorAll(".settings-sections [aria-current='page'], .pills [aria-pressed='true'], .social-networks [aria-pressed='true'], .saved-tabs [aria-pressed='true']")) {
      chosen.parentElement.scrollLeft = chosen.offsetLeft - (chosen.parentElement.clientWidth - chosen.offsetWidth) / 2;
    }
  }

  /** Shows the right-edge fade on the Saved chip strip only while more chips sit off-screen. */
  function syncSavedTabsFade() {
    const strip = root.querySelector('.saved-tabs');
    const wrap = strip?.closest('.saved-tabs-wrap');
    if (!strip || !wrap) return;
    if (!strip.dataset.fadeBound) {
      strip.dataset.fadeBound = '1';
      strip.addEventListener('scroll', syncSavedTabsFade, { passive: true });
    }
    wrap.classList.toggle('has-prev', strip.scrollLeft > 2);
    wrap.classList.toggle('has-more', strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 2);
  }
  window.addEventListener('resize', syncSavedTabsFade, { passive: true });

  /** Moving with the keyboard must not leave the open row out of sight, nor the focus on another row. */
  /**
   * The sorting line at the head of a list is never cut in half: a list that only the page itself has moved a little, to a
   * row or to keep rows still, goes back to its top. A list the person scrolled stays where they put it.
   */
  let movedByHand = false;
  for (const name of ['wheel', 'touchmove', 'pointerdown', 'keydown']) {
    root.addEventListener(name, (event) => {
      // Only what is done while the line stands there counts, not the keys and clicks of the Setup before it.
      if ((name === 'keydown' || event.target.closest?.('[data-part=list]')) && root.querySelector('[data-part=list] [data-sorting-line]')) movedByHand = true;
    }, { capture: true, passive: true });
  }
  function showSortingLine() {
    const list = listScroller(root);
    const line = list?.querySelector('[data-sorting-line]');
    if (!line) movedByHand = false;
    if (!line || movedByHand) return;
    const { top } = list.getBoundingClientRect();
    const box = line.getBoundingClientRect();
    if (box.height && box.top < top - 1 && box.bottom > top) list.scrollTop = 0;
  }
  // Also a scroll that happens after the page was drawn, such as to a row that was given the focus.
  root.addEventListener('scroll', showSortingLine, { capture: true, passive: true });

  function followSelection(state, isInBrief, revealId) {
    const recentKey = performance.now() - keyedAt < 100;
    const focusedRow = document.activeElement?.closest?.('.item-card, [data-feed-type], .story-perspective, .cu-row');
    windows.reveal(revealId || state.selectedId);
    const list = root.querySelector('[data-part=list]');
    const row = (revealId && list?.querySelector(`:is(.item-card, [data-feed-type], .it, li)[data-id="${CSS.escape(revealId)}"], :is(.item-card, [data-feed-type], .it, li):has(> .open[data-id="${CSS.escape(revealId)}"])`))
      || root.querySelector('.item-card.is-selected, [data-feed-type].on, .cu-row.on, .cu-next.on')
      || (recentKey ? root.querySelector('.story-perspective:has([aria-current="true"])') : null);
    const more = row?.closest('details');
    // A section the person closed stays closed, unless they move into it with the keyboard (frame/view.js) or open
    // something in it from elsewhere: the Brief, a link, Find or the panel (Test 7, B2).
    const inClosedFeedSection = isFeedSectionKey(more?.dataset.remember) && !more.open;
    if (inClosedFeedSection && !revealId) return;
    const keptClosed = !revealId && more?.dataset.remember && state.view?.disclosed?.[more.dataset.remember] === false && !recentKey;
    if (revealId) {
      const marks = [...root.querySelectorAll('[data-reveal-fold]')];
      const opened = [];
      for (let up = row?.closest('details'); up; up = up.parentElement?.closest('details')) {
        if (state.revealIsInitial && isFeedSectionKey(up.dataset.remember)) continue;
        up.open = true;
        if (up.dataset.remember) opened.push(up.dataset.remember);
      }
      store.keepRevealed({
        unfold: marks.filter((mark) => mark.dataset.revealQuiet !== 'true').map((mark) => mark.dataset.revealFold),
        open: marks.filter((mark) => mark.dataset.revealQuiet === 'true').map((mark) => mark.dataset.revealFold),
        keys: opened,
      });
      if (row && list?.contains(row)) {
        const box = row.getBoundingClientRect();
        const scroller = listScroller(root)?.getBoundingClientRect();
        if (!scroller || box.top < scroller.top || box.bottom > scroller.bottom) row.scrollIntoView({ block: recentKey ? 'nearest' : 'center' });
      }
    } else {
      if (keptClosed) return;
      if (more) more.open = true;
      row?.scrollIntoView({ block: 'nearest' });
    }
    // The Brief shows only with the focus where the keys are.
    const isByKey = isInBrief && document.activeElement === document.body && recentKey;
    if (isByKey || focusedRow) row?.querySelector('.item, .open, [data-action="select-item"]')?.focus({ preventScroll: true });
  }

  /** Back in the Brief, the eye and the keyboard go on from what was opened. */
  function showWhereFrom(id) {
    const row = root.querySelector(`.brief [data-id="${CSS.escape(id)}"]`)?.closest('.item-card, .need, .brief .it, .brief li');
    if (!row) return;
    row.classList.add('is-back');
    row.querySelector('.open, [data-action="select-item"]')?.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest' });
  }

  let noticeTimer = null;
  /** A notice goes away by itself. Undo stays on the Z key. */
  function dismissLater(toast) {
    clearTimeout(noticeTimer);
    if (!toast) return;
    noticeTimer = setTimeout(() => {
      // While Just in is open, the notice stands in it.
      if ([root, document.querySelector('.ji-popover')].some((place) => place?.querySelector('.toast')?.matches(':hover, :focus-within'))) return dismissLater(toast);
      if (store.getState().toast?.id === toast.id) store.dismissToast();
    }, NOTICE_MS);
  }

  function keepTyped(state) {
    const present = keepDrafts(root);
    if (!previous) return present;
    // Drafts never move between the demo, a snapshot and a live session.
    if (previous.info.mode !== state.info.mode || previous.demoResetSeq !== state.demoResetSeq) forgetDrafts(root);
    if (previous.composerOpen && !state.composerOpen && ['note', 'saved'].includes(state.section)) forgetDrafts(root, 'new-note:');
    // Opening something else saves what was typed in a note. Undo takes it back.
    if (state.isServerMode) {
      for (const [id, draft] of takeDraftsOfOthers(root, state.selectedItem?.id)) queueMicrotask(() => saveDraft(id, draft));
    }
    return present;
  }

  function saveDraft(id, note) {
    const item = store.getState().items.find((entry) => entry.id === id);
    if (item) store.updateNoteContent(id, { title: item.title, body: item.body, ...note });
  }

  let before = null;
  function focusWhatOpened(state) {
    const opened = (name) => state[name] && !previous?.[name];
    const focus = (el) => el?.focus({ preventScroll: true });
    const stepOf = ({ start }) => (start.isOpen ? `${start.isReady} ${start.way} ${start.step} ${start.subpage || ''}` : '');
    if (state.start.isOpen && (!previous || stepOf(previous) !== stepOf(state))) {
      root.querySelector('.start').scrollTop = 0;
      // What the person is typing in a window in front of it stays where it is.
      if (!document.querySelector('dialog[open]')) focus(root.querySelector('#start-title'));
    }
    if (hasDialog(state) && !(previous && hasDialog(previous))) before = document.activeElement;
    if (state.progress?.chooser?.isOpen && !previous?.progress?.chooser?.isOpen) focus(document.getElementById('project-chooser-title'));
    else if (opened('noteView')) focus(document.getElementById('note-view-title'));
    else if (state.share?.open && !previous?.share?.open) focus(root.querySelector('.share-choice'));
    else if (opened('showShortcuts')) focus(root.querySelector('.overlay-card .icon-btn'));
    else if (state.find.isOpen && !previous?.find.isOpen) focus(document.getElementById('find-input'));
    else if (state.canCustomizeLayout && opened('customizationOpen')) {
      focus(
        state.customizationReview?.fromProposal
          ? document.getElementById('customization-modal-title')
          : document.getElementById('customization-json-input'),
      );
    } else if (opened('composerOpen')) focus(document.getElementById('note-composer-title'));
    else if (state.shortcutRecording?.id && state.shortcutRecording.id !== previous?.shortcutRecording?.id) {
      focus(document.getElementById(`shortcut-capture-${state.shortcutRecording.id}`));
    } else if (previous?.shortcutRecording?.id && !state.shortcutRecording) {
      focus(document.getElementById(`shortcut-change-${previous.shortcutRecording.id}`));
    } else if (previous && hasDialog(previous) && !hasDialog(state) && before?.isConnected) focus(before);
    else if (opened('mobileDetailOpen') && !document.activeElement.closest('.detail-col')) focus(root.querySelector('.back-pill'));
    if (opened('customizationAdvancedOpen') || opened('customizationError')) {
      document.getElementById('customization-advanced')?.scrollIntoView({ block: 'nearest' });
    }
  }

  function focusFirst(...targets) {
    for (const target of targets) {
      if (!target || !root.contains(target) || target.closest('[inert]')) continue;
      target.focus({ preventScroll: true });
      if (document.activeElement === target) break;
    }
  }

  const stopDevice = followDevice(store.setDeviceDark);
  const stopSide = followPlayerSide(store);
  const unsubscribe = store.subscribe(update);
  keepBonsai(root, store);
  update(store.getState());
  store.fitPanel(roomNow());
  const stopRoom = followRoom((room) => {
    const { openedId, selectedId, mobileDetailOpen } = store.getState();
    // A reader the person opened stays in view when the split layout folds.
    if (room === 'phone' && openedId && openedId === selectedId && !mobileDetailOpen
        && root.querySelector('.detail-col:not(.is-empty)')) {
      store.openMobileDetail();
    }
    store.fitPanel(room);
    // Some words are shorter on a phone, and a part that is drawn already does not know of the new width.
    update(store.getState(), true);
  });
  return () => {
    document.removeEventListener('keydown', onKeyMarkReading, true);
    root.removeEventListener('scroll', revealScrollbar, true);
    root.removeEventListener('scrollend', applyFeedAtTop, true);
    scrollTimers.forEach(timer => clearTimeout(timer));
    panes.stop();
    windows.stop();
    if (layoutFrame !== null) cancelAnimationFrame(layoutFrame);
    layoutJobs.clear();
    clearTimeout(sortingTimer);
    calendarRoom.disconnect();
    stopRoom();
    stopDevice();
    stopSide();
    stopBrief();
    unsubscribe();
    clearTimeout(noticeTimer);
    files.remove();
  };
}

/**
 * Back in a place, its list returns to where it was. A list drawn shorter at first (pictures, a Brief still filling)
 * would clamp the position, so it is set again while the list grows, for up to a second, until the person scrolls
 * (Test 7, B7: back to the Brief at the same place).
 */
function settleScroll(list, wanted, once, anchor, stillHere) {
  list.scrollTop = wanted;
  if (once || !wanted || (!anchor && list.scrollTop >= wanted - 1)) return;
  const until = performance.now() + (anchor ? 240 : 1000);
  const input = new AbortController();
  const stop = () => input.abort();
  for (const name of ['wheel', 'touchstart', 'keydown', 'pointerdown']) {
    list.addEventListener(name, stop, { passive: true, signal: input.signal });
  }
  const again = () => {
    if (input.signal.aborted || !list.isConnected || !stillHere() || performance.now() > until) return stop();
    // A restored window can still replace estimates with measured heights over the next few frames.
    if (!anchor?.()) list.scrollTop = wanted;
    if (anchor || list.scrollTop < wanted - 1) requestAnimationFrame(again);
    else stop();
  };
  again();
}

const listOf = (state) => JSON.stringify([state.info.mode, state.section, state.statusFilter, state.query, isStoriesFeed(state) ? feedLookOf(state) : isFlow(state) ? 'flow' : isCards(state) ? 'cards' : 'list', isFeedSection(state.section) && feedFilterKey(state), state.feed?.topic?.key, state.section === 'social' && state.feed?.socialNetwork, effectiveMediaKind(state), state.section === 'mail' && [state.mail.account, state.mail.folder?.path, isInboxView(state) && inboxLookOf(state), isInboxView(state) && state.mail.inboxGrouping, isFavouriteSendersOnly(state)], state.section === 'settings' && state.settings.section, isCatchUp(state)]);
