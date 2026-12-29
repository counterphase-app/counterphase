import { isFeedSection, isStoriesFeed } from '../places/feed/edition.js';
import { isOnShortPage } from '../places/brief/page.js';
import { isAgentAction } from '../shared/agentAction.js';
import { computeVisibleItems, groupVisibleItems } from '../shared/lists.js';
import { afterNextPaint } from '../shared/afterPaint.js';
import { isInboxView, shownInboxRows } from '../places/mail/grouping.js';
import { inboxLookOf } from '../places/mail/highlights.js';
import { chosenSections, corePlaces, placesFrom } from './placeList.js';
import { SECTIONS_BY_ID } from './sections.js';
import { feedHoldScope, priorityPlaces, renderedPriorityPlaces, shownPriorityFeedRows } from '../places/feed/priority-tiers.js';
import { distinctXPosts, newestFirst } from '../places/feed/stories.js';
import { listenScreenRows } from '../places/feed/story-view.js';
import { feedListOf, feedLookOf } from '../places/feed/flow/state.js';
import { isSortingOff } from '../shared/sorted.js';
import { sortingJobsOf } from '../shared/sortingStatus.js';
import { densityOf } from './view.js';
import { isCatchUp } from '../places/feed/catchUpOpen.js';

/** `hidden` is what a rule of the person moved out of view. */
const STATUS_FILTERS = ['active', 'later', 'done', 'all', 'hidden'];

export const isEditorialHome = (state) =>
  ((state.section === 'feed' || isStoriesFeed(state)) && (!state.openedId || state.openedId !== state.selectedId)) ||
  (state.section === 'mail' && !state.selectedItem && !state.mail.writing);

export function navigationSlice(core) {
  const { state } = core;
  Object.assign(state, {
    visibleSectionIds: [...core.firstSections],
    section: core.isServer || core.firstSections.includes('today') ? 'today' : core.firstSections[0],
    statusFilter: !core.isServer && core.firstSections[0] === 'saved' && !core.firstSections.includes('today') ? 'all' : 'active',
    query: '',
    selectedId: /** @type {string | null} */ (null),
    /** The item the person opened themselves. */
    openedId: /** @type {string | null} */ (null),
    mobileDetailOpen: false,
    /** The item that was opened from the Brief, while the person is where it belongs. The Brief is one step back. */
    fromBrief: /** @type {string | null} */ (null),
    /** The same item, once they are back. */
    backAt: /** @type {string | null} */ (null),
    showShortcuts: false,
  });

  /** Stored module choices still control which kinds appear in Feed. */
  function sectionsShown() {
    return chosenSections(state, core.isServer);
  }

  const currentPlaces = () => core.isServer ? corePlaces(sectionsShown()) : placesFrom(sectionsShown(), state.chosen);

  /** The kinds in Feed, for the list of everything in it. */
  const withParts = (now) => withFeed({ ...now, isServerMode: core.isServer, items: core.ruledItems() });
  const withFeed = (current) =>
    current.section === 'feed' ? { ...current, feedParts: currentPlaces().find(({ id }) => id === 'feed')?.parts.map(({ section }) => section) || [] } : current;

  const canOpen = (sectionId) =>
    sectionId === 'settings' || sectionId === 'what-it-does' || (core.isServer && (sectionId === 'note' || sectionId === 'saved')) || (core.isServer
      ? currentPlaces().some(({ sections }) => sections.includes(sectionId))
      : state.visibleSectionIds.includes(sectionId) || (sectionId === 'feed' && currentPlaces().some(({ id }) => id === 'feed')));

  /** Feed and Settings are not part of a layout, so it cannot hide them. */
  const sectionForLayout = () => (SECTIONS_BY_ID[state.section] ? state.section : state.visibleSectionIds[0]);

  /** Mail also has the lists of the mailbox itself. */
  const canShow = (sectionId, status) =>
    STATUS_FILTERS.includes(status) || (core.isServer && sectionId === 'feed' && status === 'saved') || (sectionId === 'mail' && core.isServer && (['drafts', 'sent'].includes(status) || (status === 'folder' && Boolean(state.mail.folder))));

  function open(sectionId, statusFilter, { isInitial = false } = {}) {
    const prevSection = state.section;
    const prevStatus = state.statusFilter;
    const nextStatus = statusFilter || (sectionId === 'saved' ? 'all' : 'active');
    const changedView = sectionId !== prevSection || nextStatus !== prevStatus;
    if (changedView && state.feed?.sortHold) {
      Object.assign(state.feed.sortHold, { visibleOrder: false, reading: false, apply: true });
    }
    core.closeWriting?.();
    if (state.mail?.directItem) state.mail = { ...state.mail, directItem: null };
    if (!state.fromBrief && state.section !== 'today') state.pinsOpen = false;
    state.backAt = sectionId === 'today' ? state.fromBrief : null;
    state.fromBrief = null;
    state.section = sectionId;
    if (state.firstBriefBarJustDismissed) state.firstBriefBarJustDismissed = false;
    const edition = state.server?.brief?.edition;
    const thinWhilePaused = Boolean(edition?.thin && (edition.writingPaused || edition.state === 'paused'));
    if (sectionId === 'today' && !thinWhilePaused && (edition?.state === 'ready' || edition?.paragraphs?.length)) {
      core.actions.markFirstBriefOpened?.();
    }
    if (sectionId === 'mail') state.mailReadVisit = { byAgent: isAgentAction() };
    state.statusFilter = nextStatus;
    state.query = '';
    state.mobileDetailOpen = false;
    state.openedId = null;
    state.transcriptQuery = '';
    core.leaveTopic();
    core.leaveCatchUp?.();
    if (!isFeedSection(sectionId)) core.clearFeedSourceLocal?.();
    core.closeFocus();
    state.composerOpen = false;
    state.interestsEditorOpen = false;
    state.interestNotice = null;
    const whole = state.view.whole.filter(part => part.startsWith('feed:') || part.startsWith('mail:'));
    state.view = { ...state.view, whole, hasFilter: false };
    if (isFeedSection(sectionId) && nextStatus === 'active') {
      if (changedView && !isInitial) core.releaseFeedHold?.();
      else core.refreshFeedArrivals?.();
    } else if (changedView && !isInitial && sectionId === 'mail' && nextStatus === 'active' && state.mail?.inboxReview?.ready) {
      state.mail.inboxReview.reveal = 'all';
    }
    if (sectionId === 'today' || sectionId === 'event') void core.actions.refreshTaskApps?.({ force: false });
  }

  function ensureValidSection() {
    if (!canOpen(state.section)) {
      const next = state.visibleSectionIds.includes('today')
        ? 'today'
        : state.visibleSectionIds[0] || 'today';
      open(next);
    }
  }

  /** Where things stand in the Priority Feed, which arranges the list in groups of its own. */
  function priorityOf(visible) {
    if (isCatchUp(state)) return null;
    if (!(core.isServer && state.section === 'feed' && state.statusFilter === 'active' && !state.query?.trim()
      && feedLookOf(state) === 'priority')) return null;
    const sorting = {
      sortingOff: isSortingOff(sortingJobsOf(state.server).feed),
      amount: state.view?.density ? densityOf(state, 'feed') : 'balanced',
      favourites: state.feed?.favourites,
      favouritesRankHigher: state.feed?.favouritesRankHigher !== false,
      keepDays: state.keep?.limits?.feedDays,
    };
    const hold = state.feed?.sortHold;
    if (hold?.rendered && (hold.visibleOrder || hold.reading) && !hold.apply && hold.scope === feedHoldScope({ ...state, isServerMode: core.isServer }, sorting)) {
      const current = new Map(visible.map(item => [item.id, item]));
      const pick = (list) => (list || []).flatMap((item) => current.has(item.id) ? [current.get(item.id)] : []);
      if (hold.rendered.tiers) {
        const t = hold.rendered.tiers;
        const tiers = {
          first: (t.first || []).flatMap((entry) => current.has(entry.item.id) ? [{ ...entry, item: current.get(entry.item.id) }] : []),
          knowing: pick(t.knowing),
          more: pick(t.more),
          lower: pick(t.lower),
          unsorted: pick(t.unsorted),
        };
        const places = renderedPriorityPlaces(tiers);
        if (places.order.length) return places;
      }
      const order = hold.rendered.order.flatMap(({ id }) => current.has(id) ? [current.get(id)] : []);
      if (order.length) return { order, folded: hold.rendered.folded, top: order[0] };
    }
    return priorityPlaces(distinctXPosts(visible), sorting);
  }

  function ensureSelection(visible) {
    // In Focus the item being read stays until the person moves on, also when a sync takes it out of the list (read).
    if (state.focus?.isOpen && state.selectedId && state.items.some((item) => item.id === state.selectedId)) return;
    if (state.section === 'mail' && state.mail?.directItem?.id === state.selectedId) return;
    if (state.section === 'mail' && state.openedId && state.openedId === state.selectedId
      && state.items.some((item) => item.id === state.openedId && item.kind === 'mail' && !item.hiddenBy)) return;
    if (!state.query && state.openedId && state.openedId === state.selectedId
      && state.items.some((item) => item.id === state.openedId && item.storyLead
        && !item.hiddenBy && (state.statusFilter === 'all' || item.status === state.statusFilter))) return;
    if (state.section === 'feed' && state.statusFilter === 'active' && !state.query && state.openedId
      && state.openedId === state.feed?.arrivalReader?.id && state.openedId === state.selectedId
      && state.items.some((item) => item.id === state.openedId && item.status === 'active' && !item.hiddenBy)) return;
    visible ??= computeVisibleItems(core.withParts(state), core.currentMatches());
    if (state.section === 'feed' && state.openedId && !visible.some(({ id }) => id === state.openedId)) {
      state.openedId = null;
      state.mobileDetailOpen = false;
    }
    if (visible.length === 0 && !isOnShortPage(state)) {
      state.selectedId = null;
      state.selectionIsAuto = true;
      return;
    }
    // The Priority Feed: a selection the person did not make starts at the top, not in a folded group.
    const priority = (!state.openedId || state.openedId !== state.selectedId) && state.selectionIsAuto !== false
      ? priorityOf(visible) : null;
    if (priority && (!visible.some((item) => item.id === state.selectedId) || priority.folded.has(state.selectedId))) {
      state.selectedId = priority.top?.id ?? visible[0].id;
      state.selectionIsAuto = true;
      return;
    }
    if (visible.some((item) => item.id === state.selectedId)) return;
    // Something from outside the short page stays open next to it.
    if (isOnShortPage(state) && state.items.some((item) => item.id === state.selectedId && item.status === 'active')) return;
    // A new answer in the conversation that is open takes the place of the message before it.
    const conversation = (state.items.find((item) => item.id === state.selectedId) || core.findMail?.(state.selectedId))?.mail?.conversation;
    state.selectedId = ((conversation && visible.find((item) => item.mail?.conversation === conversation)) || visible[0])?.id ?? null;
    state.selectionIsAuto = true;
  }

  /**
   * The rows in the order the page shows them, top to bottom: what J and K follow, and where the selection goes after
   * an archive. In Mail Priority and Feed Priority, with `folds`, a folded group leaves a `FOLD` in its place, and with
   * `slideUp` the rows kept under "N more" / "Show all N" follow their group.
   */
  function rowsOnScreen(view, items, { folds = false, slideUp = false, headers = false } = {}) {
    if (view.section === 'mail' && view.mail?.isOn && isInboxView(view) && inboxLookOf(view) === 'inbox') {
      return shownInboxRows(view, items, { folds, slideUp });
    }
    // Catch up has its own order, and its rows are already in it.
    if (isCatchUp(view)) return items;
    const priority = priorityOf(items);
    if (priority) {
      return priority.tiers ? shownPriorityFeedRows(view, priority.tiers, { folds, slideUp, headers }) : priority.order;
    }
    if (isStoriesFeed(view) && feedLookOf(view) !== 'stories') {
      const distinct = distinctXPosts(items);
      if (feedListOf(view.section) === 'listen' && (view.statusFilter || 'active') === 'active' && !view.query?.trim()) {
        return listenScreenRows(view, distinct);
      }
      return [...distinct].sort(newestFirst);
    }
    if (view.section === 'feed' && view.statusFilter === 'saved') {
      return groupVisibleItems('feed', 'saved', items).flatMap(({ items: rows }) => rows);
    }
    return items;
  }

  /** Where the open item is in the list. Another report of an event is where its lead is. */
  function placeOfSelected(visible) {
    const place = visible.findIndex((item) => item.id === state.selectedId);
    if (place >= 0) return place;
    const item = state.items.find((entry) => entry.id === state.selectedId);
    const lead = item?.storyLead || item?.groupLead;
    return lead ? visible.findIndex((item) => item.id === lead) : -1;
  }

  const noteOpened = (id) => core.recordLibraryHistory?.(state.items.find((item) => item.id === id) || core.findMail?.(id)
    || state.server?.mail?.readLater?.find((item) => item.id === id));

  /** Opens a place without drawing it yet. */
  const openSection = (sectionId, status) => {
    if (!canOpen(sectionId)) return false;
    open(sectionId, status);
    return true;
  };

  Object.assign(core, { openSection, sectionsShown, currentPlaces, withParts, sectionForLayout, ensureValidSection, ensureSelection, placeOfSelected, rowsOnScreen });

  return {
    setSection(sectionId) {
      if (core.isServer && sectionId === 'saved') return core.actions.goTo({ section: 'saved', libraryTab: 'saved' });
      if (core.isServer && sectionId === 'note') return core.actions.goTo({ section: 'saved', libraryTab: 'notes' });
      if (sectionId === 'agents') sectionId = 'progress';
      if (!canOpen(sectionId)) return;
      if (sectionId === 'settings') core.keepPlaceBefore();
      open(sectionId);
      ensureSelection();
      core.notify();
    },

    /** An address, or back and forward in the browser. */
    goTo({ section, libraryTab = null, status, itemId = null, isOpen = false, fromBrief = null, keepAccount = false, isInitial = false }) {
      const item = itemId && (state.items.find((entry) => entry.id === itemId)
        || state.server?.mail?.readLater?.find((entry) => entry.id === itemId));
      const legacyNotes = core.isServer && section === 'note';
      const legacyFeedSaved = core.isServer && section === 'feed' && status === 'saved';
      const target = (legacyNotes || legacyFeedSaved) ? 'saved' : canOpen(section) ? section : 'today';
      const filter = target === 'saved' ? 'all' : status;
      const arrival = state.feed?.arrivalReader;
      const returningToFeed = target === 'feed' && !item && arrival?.id === state.openedId;
      const prevMailListId = state.section === 'mail' && state.selectedId && state.selectedId !== itemId
        && state.mail?.directItem?.id !== state.selectedId
        ? state.selectedId
        : state.mail?.returnListId || null;
      open(target, canShow(target, filter) ? filter : undefined, { isInitial });
      if (core.isServer && target === 'saved') {
        const nextTab = ['saved', 'notes', 'in-progress', 'history', 'journal'].includes(libraryTab)
          ? libraryTab
          : legacyNotes ? 'notes' : 'saved';
        state.libraryTab = nextTab;
        state.showsHighlights = nextTab === 'notes';
        state.showsInProgress = nextTab === 'in-progress';
        state.showsJournal = false;
      }
      if (returningToFeed) Object.assign(state, { selectedId: arrival.returnTo, selectionIsAuto: false });
      state.fromBrief = fromBrief;
      const event = core.isServer && state.items.find((entry) => entry.id === itemId && entry.kind === 'event')?.extra?.event;
      if (event && target === 'event') {
        core.notify();
        return void core.actions.showEvent(event);
      }
      if (item && (target === section || legacyNotes || legacyFeedSaved)) {
        if (target === 'mail' && item.kind === 'mail' && item.mail?.account) {
          if (keepAccount || fromBrief) state.mail = { ...state.mail, directItem: item, returnListId: prevMailListId };
          else core.focusMailAccount?.(item.mail.account);
        }
        // Opened from elsewhere (the Brief, a link, Find, the panel): its row is shown in the list, folded or not (Test 7, B2).
        Object.assign(state, { selectedId: item.id, openedId: item.id, mobileDetailOpen: isOpen, selectionIsAuto: false, revealId: item.id, revealIsInitial: isInitial });
        core.markRead(item.id);
        if (!isInitial) noteOpened(item.id);
      } else ensureSelection();
      core.notify();
    },

    /** An item opens in the place where it belongs, so that the person sees where they are. One without a place covers the page. */
    openInPlace(id, { isNarrow = false, keepAccount = false } = {}) {
      const item = state.items.find((entry) => entry.id === id);
      if (!item) return;
      const place = currentPlaces().find(({ sections }) => sections.includes(item.kind));
      const section = item.kind === 'note' ? 'note' : place?.parts ? 'feed' : item.kind;
      const staysSaved = section === 'feed' && state.section === 'feed' && state.statusFilter === 'saved' && item.saved;
      core.actions.goTo({
        section: place ? section : 'today',
        status: staysSaved ? 'saved' : item.hiddenBy ? 'hidden' : item.status,
        itemId: id,
        isOpen: isNarrow || !place, keepAccount,
        fromBrief: place && state.section === 'today' ? id : null,
      });
    },

    setStatusFilter(filter) {
      if (!canShow(state.section, filter)) return;
      const changed = filter !== state.statusFilter;
      if (state.mail?.directItem) state.mail = { ...state.mail, directItem: null };
      if (state.section === 'feed' && changed && [filter, state.statusFilter].includes('saved')) {
        open('feed', filter);
      } else {
        state.statusFilter = filter;
        if (changed && isFeedSection(state.section) && filter === 'active') core.releaseFeedHold?.();
        else if (changed && state.section === 'mail' && filter === 'active' && state.mail?.inboxReview?.ready) {
          state.mail.inboxReview.reveal = 'all';
        }
      }
      ensureSelection();
      core.notify();
    },

    setQuery(query) {
      if (state.mail?.directItem) state.mail = { ...state.mail, directItem: null };
      state.query = String(query || '');
      ensureSelection();
      core.notify();
    },

    selectItem(id, { openMobile = false, replyPreview = false, reveal = false } = {}) {
      if (!state.items.some((item) => item.id === id) && !core.findMail?.(id) && !state.server?.mail?.readLater?.some((item) => item.id === id)) return;
      const inbox = !reveal && state.section === 'mail' && !isAgentAction() && core.prepareInboxOpen(id);
      const afterPaint = inbox && afterNextPaint();
      core.closeWriting?.({ keep: id });
      if (state.mail?.directItem && state.mail.directItem.id !== id) state.mail = { ...state.mail, directItem: null };
      if (state.section === 'mail') state.mail = { ...state.mail, replyPreviewId: replyPreview ? id : null };
      state.selectedId = id;
      state.openedId = id;
      state.selectionIsAuto = false;
      state.revealId = id;
      state.revealIsInitial = false;
      core.markRead(id);
      noteOpened(id);
      state.transcriptQuery = '';
      if (openMobile) {
        state.mobileDetailOpen = true;
      }
      if (afterPaint) core.notifyInboxFrame(inbox, afterPaint);
      else core.notify();
    },

    openMobileDetail() {
      if (state.selectedId) {
        state.openedId = state.selectedId;
        core.markRead(state.selectedId);
        noteOpened(state.selectedId);
        state.mobileDetailOpen = true;
        core.notify();
      }
    },

    closeMobileDetail() {
      if (state.fromBrief && !state.query) return core.actions.setSection('today');
      if (state.mobileDetailOpen || (state.section === 'feed' && state.openedId)) {
        core.closeWriting?.();
        state.mobileDetailOpen = false;
        if (state.section === 'feed') {
          const arrival = state.feed?.arrivalReader;
          if (arrival?.id === state.openedId) state.selectedId = arrival.returnTo;
          state.openedId = null;
        }
        core.notify();
      }
    },

    /** @param {{ isReading?: boolean }} [options]   False when the item itself is not in view, as in the Brief */
    /**
     * With `headers`, the bar of a closed Feed section is a stop of its own: its key is returned for the page to focus, and
     * the selection stays. `fromHeader` is the bar that has the focus.
     */
    moveSelection(delta, { isReading = true, headers = false, fromHeader = null } = {}) {
      const matches = core.currentMatches();
      const items = computeVisibleItems(core.withParts(state), matches);
      // J and K follow the rows as they stand on the page, in the Priority Feed too.
      const stops = rowsOnScreen(state, items, { headers });
      if (stops.length === 0) return;
      if (headers) {
        const at = fromHeader ? stops.findIndex(({ header }) => header === fromHeader) : placeOfSelected(stops);
        // The selected item is under a closed bar: that bar is where the person is.
        const around = at < 0 && stops.find((stop) => stop.header && !stop.isOpen && stop.items.some(({ id }) => id === state.selectedId));
        if (around) return around.header;
        const step = Math.sign(delta);
        let to = at < 0 ? 0 : at + step;
        while (stops[to]?.isOpen) to += step;
        if (stops[to]?.header) return stops[to].header;
        if (fromHeader && !stops[to]) return fromHeader;
        if (fromHeader) {
          // On to the row next to the bar, from the row on its other side.
          state.selectedId = stops[to].id;
          delta = 0;
        }
      }
      const visible = stops.filter((stop) => !stop.header);
      core.closeWriting?.();
      const idx = placeOfSelected(visible);
      const nextIdx =
        idx === -1
          ? 0
          : Math.max(0, Math.min(visible.length - 1, idx + delta));
      state.selectedId = visible[nextIdx].id;
      // A key pressed before an item just opened was scrolled to: the row to show, and to focus, is the new one.
      if (state.revealId !== state.selectedId) state.revealId = null;
      state.selectionIsAuto = false;
      if (state.section === 'mail' && state.mail.replyPreviewId) state.mail = { ...state.mail, replyPreviewId: null };
      if (isReading) {
        state.openedId = state.selectedId;
        core.markRead(state.selectedId);
        // In History itself the rows would change places under J and K.
        if (!(state.section === 'saved' && state.libraryTab === 'history')) noteOpened(state.selectedId);
      }
      state.transcriptQuery = '';
      core.notify();
    },

    toggleShortcuts(force) {
      state.showShortcuts = typeof force === 'boolean' ? force : !state.showShortcuts;
      if (state.showShortcuts) core.actions.markFirstBriefShortcutsSeen?.();
      core.notify();
    },
  };
}
