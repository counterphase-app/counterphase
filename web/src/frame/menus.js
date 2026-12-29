import { canAskAbout } from '../places/ask/dock.js';
import { overflowEntries } from '../reader/toolbar.js';
import { openReaderLink } from '../reader/linkReader.js';
import { openOnNetwork } from '../reader/openOnNetwork.js';
import { articleOf, canBrowse } from '../reader/article.js';
import { activityJobs, designSurface, profileInitials, usesDesign } from '../design/production.js';
import { renderActivityPanel, renderProfileMenu } from '../design/panels.js';
import { finishedTimes } from './sortingWatch.js';
import { profileName, profileRecovery } from './profile.js';
import { TRACKING_WORDS } from '../places/tracking/words.js';
import { WITHOUT_AI_LABEL, WITHOUT_AI_NOTE } from '../shared/agentFirst.js';
import { AVAILABLE_THEMES, shownTheme } from '../shared/themes.js';
import { FOCUS_BREAK_OPTIONS, FOCUS_TIMER_OPTIONS, OVERALL_AMOUNTS } from '../state/viewSettings.js';
import { widgetsFor } from '../panel/widgets.js';
import { openItem } from '../places/ask/screen.js';
import { askAttention } from '../places/ask/views.js';
import { NOTE_LABEL, noteExportMenu } from '../reader/noteView.js';
import { answerExportMenu, conversationsMenu, openAskHere } from '../places/ask/actions.js';
import { muteEntry } from '../places/algorithm/muteActions.js';
import { isAddedToday, isInBrief } from '../places/brief/page.js';
import { cardMenuEntries, lengthLabel } from '../places/brief/longer.js';
import { focusReader } from './focus.js';
import { feedLookOf, isCards, isFlow } from '../places/feed/flow/state.js';
import { hasTrendingAi } from '../places/feed/trending.js';
import { wishMenuEntries } from '../places/feed/quickActions.js';
import { canSelectFeed } from '../places/feed/selection.js';
import { INBOX_GROUPINGS, inboxGroupingOf } from '../places/mail/groupBy.js';
import { inboxLookOf } from '../places/mail/highlights.js';
import { isFeedItem } from '../places/feed/edition.js';
import { copyFeedLinkEntry } from '../places/feed/copyLink.js';
import { feedSourceNameOf, lastFeedSourceState, openSourceFilterMenu, sourceFilterForItem } from '../places/feed/sourceFilter.js';
import { distinctAuthorOf, FEED_GROUPINGS, favouriteTargetOf, isFavouriteAuthor, isFavouriteSource, matchingFavouriteOf, sourceNameOf } from '../places/feed/tiers.js';
import { knowledgeMenuEntries } from '../places/knowledge/views.js';
import { accountMenu, laterMenu, mailMenuParts } from '../places/mail/actions.js';
import { playableOf, playerItem } from '../player/playable.js';
import { chaptersOf, currentChapterIndex } from '../player/chapters.js';
import { remindEntries } from '../places/calendar/actions.js';
import { countNotes, notesOf } from '../places/saved/itemNotes.js';
import { SLEEP_MINUTES } from '../player/sleep.js';
import { speedOf, SPEEDS } from '../player/state.js';
import { canFocus, sessionsToday } from '../reader/focus/state.js';
import { canSummarise, focusKeepActions, summaryOf } from '../reader/focus/keep.js';
import { openDrawer } from '../reader/focus/drawer.js';
import { openItemNote } from '../reader/highlights/noteWindow.js';
import { openTextLook } from '../reader/textLook.js';
import { displayUrlHost, formatTime, isSafeExternalHref } from '../shared/html.js';
import { addTaskLabel, hasConnectedTaskApp } from '../places/taskApps/views.js';
import { openMenu } from '../shared/menu.js';
import { canMatter, canFeel } from '../shared/moreLess/state.js';
import { privacyMenuItems, privateMenu } from '../shared/privacyMenu.js';
import { sectionEntries } from '../shared/sectionChoices.js';
import { computeListCandidates, groupVisibleItems } from '../shared/lists.js';
import { canShare } from '../places/share/views.js';
import { shortcutLabelOf } from '../shared/shortcuts.js';
import { isNarrow } from '../shared/widths.js';
import { countOf, isCurrent, secondaryPlaces, preparationStatus } from './menu.js';
import { feedStatusLabel, statusesIn } from './listHead.js';
import { DENSITIES, densityOf, overallAmountOf } from './view.js';

export function moreMenu({ store, state }) {
  const ended = state.isLiveMode && state.live?.status === 'disconnected';
  const places = ended ? [] : secondaryPlaces(state);
  const localSaved = !state.isServerMode && !ended && state.places.find(({ id }) => id === 'saved');
  const recovery = ended ? null : profileRecovery(state);
  const accounts = (state.server?.mail?.list?.length || 0) + (state.server?.calendar?.list?.length || 0);
  const connected = accounts ? `${accounts} account${accounts === 1 ? '' : 's'} connected` : 'Connected';
  const mailFailed = !ended && state.sectionRefresh?.mail?.failed;
  return {
    label: 'Profile',
    text: [profileName(state), ...(state.isServerMode ? [recovery ? recovery.title : state.server.problem ? 'Server unavailable' : mailFailed ? 'Mail refresh failed' : connected, preparationStatus(state)] : [])].filter(Boolean),
    entries: [
      ...(recovery ? [{ label: 'Fix', act: () => store.openSetting(recovery.section) }, null] : []),
      ...(mailFailed ? [{ label: 'Retry mail refresh', icon: 'reset', act: () => store.refreshSection('mail') }, null] : []),
      ...places.map((place) => {
        const count = countOf(place, state);
        return {
          label: place.label, icon: place.icon, isOn: isCurrent(place, state), key: place.key,
          note: count ? `${count} need attention` : '',
          act: () => store.setSection(place.sections[0]),
        };
      }),
      ...(localSaved ? [{ label: localSaved.label, icon: localSaved.icon, act: () => store.setSection(localSaved.sections[0]) }] : []),
      ...(places.length || localSaved ? [null] : []),
      { label: 'Settings', icon: 'gear', isOn: state.section === 'settings', act: () => store.openSetting('general', { isIndex: true }) },
      ...(state.isServerMode && !ended ? [
        { label: 'Library', icon: 'saved', key: shortcutLabelOf(state.shortcuts, 'library'), act: () => store.openLibrary('saved') },
        { label: 'Archive', icon: 'archive', act: () => store.goTo({ section: 'feed', status: 'done' }) },
        { label: 'Projects', icon: 'brief', act: () => store.setSection('progress') },
      ] : []),
      { label: 'What Counterphase can do', icon: 'sparkle', act: () => store.setSection('what-it-does') },
      { label: 'Shortcuts', icon: 'keyboard', key: shortcutLabelOf(state.shortcuts, 'shortcuts'), act: () => store.toggleShortcuts() },
      ...(!state.isReadOnly ? [
        null,
        ...AVAILABLE_THEMES.map(({ id, label }) => ({
          label, swatch: id, isOn: shownTheme(state) === id,
          act: () => store.setTheme(id, { recordUndo: true }),
        })),
      ] : []),
      ...(state.isServerMode && (state.server?.ai?.roles?.withoutAi || ['none', 'unsupported'].includes(state.server?.ai?.state))
        ? [{ label: WITHOUT_AI_LABEL, note: WITHOUT_AI_NOTE, icon: 'gear', act: () => store.openSetting('ai') }] : []),
      ...(ended ? [] : [
        null,
        { label: 'Glance', icon: 'panel', act: () => store.openPanel('glance', { rememberChoice: true }) },
        { label: 'Context', icon: 'summary', act: () => store.openPanel('summary') },
        ...(state.server.tracking ? [{ label: TRACKING_WORDS.tabLabel, icon: 'parcel', act: () => store.openPanel('tracking') }] : []),
        ...(state.server.ask ? [{ label: 'Ask', icon: 'ask', note: askAttention(state), act: () => openAskHere(store) }] : []),
      ]),
    ],
  };
}

/** “Show: Minimal · Balanced · More”. None is marked when the places differ. */
const overallEntries = (store, state) => OVERALL_AMOUNTS.map(({ value, short, note }) => ({
  segment: 'Show', label: short, title: note, isOn: overallAmountOf(state) === value, act: () => store.setOverallAmount(value),
}));

/** What is in each menu. A menu only offers what does something now. */
/** Opens the Share sheet, and only for a press of the person. */
const shareEntry = (store, state, id) => ({ label: 'Share…', icon: 'share', key: shortcutLabelOf(state.shortcuts, 'share'), onPress: (event) => { if (event.isTrusted) store.openShare(id); } });

export const MENUS = {
  'phone-places': moreMenu,

  density: ({ store, state, id }) => ({
    label: 'How much is shown',
    entries: [
      ...DENSITIES.map(({ id: density, label, note, icon }) => ({ label, note, icon, isOn: densityOf(state, id) === density, act: () => store.setDensity(id, density) })),
      ...(id === 'feed' && state.isServerMode ? [null, { label: state.feed.showsTrending ? 'Hide trending' : 'Show trending', icon: 'trend', act: () => store.setTrending(!state.feed.showsTrending) }] : []),
    ],
  }),

  trending: ({ store, state }) => ({
    label: 'Trending options',
    entries: [
      state.isServerMode && { label: 'Refresh trends', icon: 'reset', act: () => void store.refreshTrending() },
      state.isServerMode && hasTrendingAi(state) && { label: 'Find new topics', icon: 'sparkle', act: () => void store.findNewTrending() },
      state.isServerMode && null,
      { label: 'Hide trending', icon: 'eye', act: () => store.setTrending(false, { isTold: true }) },
    ].filter((entry) => entry !== false),
  }),

  feedOptions: ({ store, state }) => ({
    label: 'Feed options',
    entries: [
      ...(!state.isReadOnly ? [{ label: state.sectionRefresh?.feed?.busy ? 'Checking Feed sources…' : state.sectionRefresh?.feed?.failed ? 'Retry Feed refresh' : 'Refresh Feed', icon: 'reset', isDim: Boolean(state.sectionRefresh?.feed?.busy), act: () => void store.refreshSection('feed') }] : []),
      ...(canSelectFeed(state) && !state.feedSelection ? [{ label: 'Select', icon: 'many', act: () => store.toggleFeedSelection() }] : []),
      ...statusesIn(state).map((status) => ({
        label: feedStatusLabel(status), icon: status.icon, isOn: state.statusFilter === status.id,
        act: () => store.setStatusFilter(status.id),
      })),
      null,
      ...[['stories', 'Overview'], ['cards', 'Cards'], ['flow', 'Flow']].map(([look, label]) => ({
        label,
        isOn: look === 'cards' && state.feed?.presentation && !isFlow(state) ? state.feed.presentation === 'cards' : feedLookOf(state) === look,
        act: () => {
          if (look !== 'cards' || !state.isServerMode || state.isReadOnly) return store.setFeedLook(look);
          if (isFlow(state) || isCards(state)) store.setFeedLook('priority');
          store.setFeedPresentation('cards');
        },
      })),
      ...(!state.isReadOnly ? [{ label: 'Manage favourites', icon: 'star', act: () => store.openManageFavourites() }] : []),
      ...(state.feed?.importantIds?.length && state.statusFilter === 'active' && !state.query && !state.view?.hasFilter && !state.feed.topic
        ? [{ label: 'Next important item', act: () => {
          store.viewNextFeedArrival({ openMobile: isNarrow() || isCards(state) || isFlow(state) });
          focusReader();
        } }] : []),
      null,
      ...overallEntries(store, state),
    ],
  }),

  briefOptions: ({ store, state }) => ({
    label: 'Brief options',
    entries: overallEntries(store, state),
  }),

  feedSort: ({ store, state }) => ({
    label: 'Sort',
    entries: [['priority', 'Priority'], ['list', 'Newest']].map(([look, label]) => ({
      label, isOn: (feedLookOf(state) === 'list' ? 'list' : 'priority') === look,
      act: () => {
        if (state.statusFilter !== 'active') store.setStatusFilter('active');
        store.setFeedLook(look);
      },
    })),
  }),

  mailSort: ({ store, state }) => ({
    label: 'Sort',
    entries: [['inbox', 'Priority'], ['newest', 'Newest']].map(([look, label]) => ({
      label, isOn: (inboxLookOf(state) === 'newest' ? 'newest' : 'inbox') === look, act: () => store.setInboxLook(look),
    })),
  }),

  mailGroup: ({ store, state }) => ({
    label: 'Group by',
    entries: Object.entries(INBOX_GROUPINGS).map(([mode, label]) => ({ label, isOn: inboxGroupingOf(state) === mode, act: () => store.setInboxGrouping(mode) })),
  }),

  feedGrouping: ({ store, state }) => ({
    label: 'Group by',
    entries: FEED_GROUPINGS.map(({ id, title, help }) => ({
      label: title,
      note: help,
      isOn: (state.feed?.moreGrouping || 'latest') === id,
      act: () => store.setMoreGrouping(id),
    })),
  }),

  conversations: conversationsMenu,
  'ask-export': answerExportMenu,
  'note-export': noteExportMenu,

  /** The two deeper forms of a summary. With no summary yet, the first of them is "Summarise". */
  summarise: ({ store, state, id }) => {
    const item = state.items.find((entry) => entry.id === id) || state.selectedItem;
    const length = item ? lengthLabel(state, item) : 'Longer';
    return {
      label: `${length} or detailed note`,
      entries: [
        { label: length, note: 'One or two paragraphs and takeaways', icon: 'summary', act: () => store.expandSummary(id) },
        { label: NOTE_LABEL, note: 'Sections, key facts and quotations to keep', icon: 'note', act: () => store.openNote(id) },
      ],
    };
  },

  mailAccounts: accountMenu,
  mailLater: laterMenu,

  status: ({ store, state }) => ({
    label: 'Which items',
    entries: statusesIn(state).map(({ id, label, icon }) => ({ label: id === 'active' ? 'New' : label, icon: id === 'active' ? 'few' : icon, isOn: state.statusFilter === id, act: () => store.setStatusFilter(id) })),
  }),

  item({ store, state, el, id, folded = [] }) {
    const item = state.items.find((entry) => entry.id === id) || state.selectedItem;
    const isHere = state.items.includes(item);
    const narrow = typeof window !== 'undefined' && isNarrow();
    const noteCount = notesOf(item).length;
    const visible = visibleToolbarActions(el);
    const mail = state.mail?.isOn && item.kind === 'mail'
      ? mailMenuParts({ store, state, el, item, visible })
      : null;

    // Toolbar actions that overflowed on narrow widths stay reachable, except those placed canonically below.
    const skipFolded = new Set([
      'open-focus',
      'save',
      'mail-newsletter-save',
      ...(isFeedItem(item) ? ['done', 'later'] : []),
      'pin',
    ]);
    // The longer forms of a summary are ways to read the item, so a folded button goes under View….
    const foldedTop = folded
      .filter((entry) => !skipFolded.has(entry.action) && entry.menu !== 'private' && entry.menu !== 'summarise')
      .map((entry) => ({ ...entry, note: '' }));
    const foldedView = folded.filter((entry) => entry.menu === 'summarise');
    // A Brief card with no room for more buttons (the side column, a row on a phone) has Longer and Ask here.
    const card = el?.closest?.('.bd :is(.br, .mt2, .so)');
    const hasButtons = card?.querySelector('[data-card]')?.getClientRects().length;
    const cardEntries = card && !hasButtons ? cardMenuEntries(store, item) : [];

    const saveChoices = [
      isHere && !state.isReadOnly && item.kind !== 'note' && !(item.kind === 'mail' && state.isServerMode) && !visible.has('save') && {
        label: item.saved ? 'Remove from Saved' : mail?.readLater ? 'Save to Top picks' : 'Save',
        icon: 'saved',
        key: shortcutLabelOf(state.shortcuts, 'save'),
        act: () => store.toggleSave(id),
      },
      mail?.readLater,
      ...knowledgeMenuEntries(store, state, item),
    ].filter(Boolean);
    const saveEntry = saveChoices.length > 1
      ? { label: 'Save…', icon: 'saved', submenu: saveChoices, submenuLabel: 'Save' }
      : saveChoices.length === 1
        ? { ...saveChoices[0], note: '' }
        : null;

    const network = openOnNetwork(state, item);
    const direct = [
      ...foldedTop,
      (narrow || isFeedItem(item) || item.kind === 'mail') && isHere && item.kind !== 'note' && !visible.has('note') && {
        label: noteCount ? countNotes(noteCount) : 'Note',
        icon: 'note',
        key: shortcutLabelOf(state.shortcuts, 'note'),
        act: () => openItemNote({ id, rect: el.getBoundingClientRect(), save: (text) => store.addItemNote(id, text) }),
      },
      saveEntry,
      isHere && !state.isReadOnly && isFeedItem(item) && !visible.has('done') && {
        label: item.status === 'done' ? 'Restore' : 'Done',
        icon: 'check',
        key: shortcutLabelOf(state.shortcuts, 'done'),
        act: () => void store.toggleDone(id),
      },
      isHere && !state.isReadOnly && isFeedItem(item) && !visible.has('later') && {
        label: item.status === 'later' ? 'Not later' : 'Later',
        icon: 'later',
        key: shortcutLabelOf(state.shortcuts, 'later'),
        act: () => void store.toggleLater(id),
      },
      isHere && !state.isReadOnly && !visible.has('pin') && {
        label: item.pinned ? 'Unpin' : 'Pin to Brief',
        icon: 'pin',
        key: shortcutLabelOf(state.shortcuts, 'pin'),
        act: () => store.togglePin(id),
      },
      ...(mail?.directBeforeMark || []),
      mail?.markRead,
      mail?.followUp,
      isHere && Boolean(state.reminders) && {
        label: 'Remind me',
        icon: 'clock',
        submenu: () => remindEntries(store, item),
        submenuLabel: 'Remind me',
      },
      isHere && !state.isReadOnly && hasConnectedTaskApp(state) && item.kind !== 'note' && {
        label: addTaskLabel(state),
        icon: 'check',
        act: () => store.openTaskAddPreviewForItem(item),
      },
      network && {
        label: network.label,
        icon: 'external',
        act: () => openReaderLink(network.url, { newTab: true }),
      },
      canShare(state, item) && shareEntry(store, state, item.id),
      mail?.moveTo,
      mail?.remove,
    ].filter(Boolean);

    const addedToday = isAddedToday(item);
    const inBrief = isInBrief(state, item);
    const tuneItems = [
      ...(isHere && !state.isReadOnly && !item.hiddenBy && canFeel(item) ? wishMenuEntries({
        store, state, item, el, direct: !el.closest('[data-reader-toolbar]')?.querySelector('.qa-wish'),
      }) : []),
      canMatter(state, item) && {
        label: item.mattered ? 'Remove This mattered' : 'This mattered',
        icon: 'sparkle',
        act: () => void store.toggleMattered(id),
      },
      ...(isHere && isFeedItem(item) ? sectionEntries(store, state, item, feedSectionOf(state, item)) : []),
      ...(mail?.tune || []),
      isHere && !state.isReadOnly && !item.pinned && (addedToday || !inBrief) && !visible.has('add-to-brief') && {
        label: addedToday ? 'Remove from today’s Brief' : 'Add to today’s Brief',
        ...(addedToday ? {} : { note: 'Just for today' }),
        icon: 'addBrief',
        key: shortcutLabelOf(state.shortcuts, 'addToBrief'),
        act: () => store.toggleBriefToday(id),
      },
      Boolean(state.rules) && canFeel(item) && {
        label: 'Make a rule',
        note: 'Less, or never, unless…',
        icon: 'sliders',
        act: () => store.startRule(id),
      },
      isHere && !state.isReadOnly && isFeedItem(item) && favouriteTargetOf(item) && !visible.has('star-source') && (() => {
        const target = favouriteTargetOf(item);
        const matched = matchingFavouriteOf(item, state.feed?.favourites);
        const isFav = Boolean(matched || (item.kind === 'social' ? isFavouriteAuthor(item, state.feed?.favourites) : isFavouriteSource(item, state.feed?.favourites)));
        return {
          label: isFav ? `Remove ${target} from favourites` : `Add ${target} to favourites`,
          icon: isFav ? 'starFill' : 'star',
          act: () => void store.toggleFavourite(matched || target),
        };
      })(),
      isHere && !state.isReadOnly && item.canFavouritePerson && (item.kind === 'mail' || !isFavouriteAuthor(item, state.feed?.favourites)) && {
        label: item.personFavourite ? 'Remove from favourites' : 'Add to favourites',
        icon: item.personFavourite ? 'starFill' : 'star',
        act: () => void store.setPersonFavourite({ id }, !item.personFavourite),
      },
      isHere && !state.isReadOnly && isFeedItem(item) && item.kind !== 'social' && distinctAuthorOf(item) && (!item.canFavouritePerson || isFavouriteAuthor(item, state.feed?.favourites)) && {
        label: isFavouriteAuthor(item, state.feed?.favourites) ? `Remove ${distinctAuthorOf(item)} from favourites` : `Add ${distinctAuthorOf(item)} to favourites`,
        icon: isFavouriteAuthor(item, state.feed?.favourites) ? 'starFill' : 'star',
        act: () => void store.toggleFavourite(distinctAuthorOf(item)),
      },
      isHere && isFeedItem(item) && feedSourceNameOf(item) && {
        label: `Only ${feedSourceNameOf(item)}`,
        icon: 'filter',
        act: () => {
          const filter = sourceFilterForItem(item);
          if (filter) store.setFeedSource(filter);
        },
      },
      muteEntry({ store, state, item, anchor: el }),
    ].filter(Boolean);

    const viewItems = [
      { label: 'Text', note: 'Size, letters and lines', icon: 'text', act: () => openTextLook(el, store) },
      id === state.selectedId && canFocus(state) && {
        label: 'Focus',
        note: item.kind === 'video' ? 'Only the video' : 'Only the text',
        icon: 'focus',
        key: shortcutLabelOf(state.shortcuts, 'focus'),
        act: () => store.toggleFocus(true),
      },
      ...foldedView,
      ...(mail?.view || []),
      state.section === 'feed' && canBrowse(state, item) && !articleOf(state, item)?.frameBlocked && !['paid', 'browser'].includes(articleOf(state, item)?.state) && {
        label: 'Website', icon: 'external', act: () => openReaderLink(item.sourceUrl, { original: true }),
      },
      narrow && item.kind === 'reading' && isSafeExternalHref(item.sourceUrl) && {
        label: 'Original',
        note: displayUrlHost(item.sourceUrl),
        icon: 'external',
        key: shortcutLabelOf(state.shortcuts, 'openOriginal'),
        act: () => {
          const link = document.querySelector('.detail-col .source-link-pill');
          if (link) link.click();
          else openReaderLink(item.sourceUrl, { original: true });
        },
      },
      copyFeedLinkEntry(item, store),
      narrow && usesDesign(state) && openItem(state)?.id === id && {
        label: 'Context', icon: 'summary', act: () => store.openPanel('summary'),
      },
      ...queueEntries(store, state, item),
    ].filter((entry) => entry !== false && entry !== undefined && entry !== '');

    const privacyItems = privacyMenuItems({ store, state, el, item });

    const groups = [
      tuneItems.length > 0 && { label: 'Tune…', icon: 'sliders', submenu: tuneItems, submenuLabel: 'Tune' },
      viewItems.length > 0 && { label: 'View…', icon: 'eye', submenu: viewItems, submenuLabel: 'View' },
      privacyItems.length > 0 && { label: 'Privacy…', icon: 'lock', submenu: privacyItems, submenuLabel: 'Privacy' },
    ].filter(Boolean);

    return {
      label: 'More actions',
      entries: [...(cardEntries.length ? [...cardEntries, null] : []), ...(direct.length && groups.length ? [...direct, null, ...groups] : [...direct, ...groups])],
    };
  },

  'in-progress-item'({ store, state, id }) {
    const item = state.items.find((entry) => entry.id === id);
    if (!item) return { label: 'More actions', entries: [] };
    const isPlayable = item.kind === 'podcast' || item.kind === 'video';
    const hasOriginal = isSafeExternalHref(item.sourceUrl);
    return {
      label: 'More actions',
      entries: [
        isPlayable && { label: 'Open', icon: item.kind, act: () => store.selectItem(id, { openMobile: true }) },
        hasOriginal && {
          label: 'Open the original',
          note: displayUrlHost(item.sourceUrl),
          icon: 'external',
          act: () => openReaderLink(item.sourceUrl, { original: true }),
        },
        isPlayable && !hasOriginal && {
          label: 'Open the original',
          icon: 'external',
          act: () => store.selectItem(id, { openMobile: true }),
        },
        !state.isReadOnly && { label: 'Mark done', icon: 'check', act: () => store.toggleDone(id, { toast: 'Marked done.' }) },
        canShare(state, item) && shareEntry(store, state, id),
        ...briefMenuEntries(store, state, item),
      ].filter(Boolean),
    };
  },

  'focus-timer': ({ store, state: { focus } }) => {
    const running = focus.runningSince !== null;
    const done = sessionsToday(focus);
    return {
      label: 'Timer',
      text: [focus.minutes ? `${done ? `${done} done today` : 'None done today yet'}${focus.phase === 'break' ? ' · on a break' : ''}` : 'Counting up'],
      entries: [
        { label: running ? 'Pause' : focus.elapsed ? 'Carry on' : 'Start', icon: running ? 'pause' : 'play', key: 'T', act: () => store.toggleFocusTimer() },
        { label: 'Reset to a fresh focus', icon: 'undo', key: 'R', act: () => store.resetFocusTimer() },
        null,
        ...FOCUS_TIMER_OPTIONS.map(([minutes, label]) => ({ label, isOn: focus.minutes === minutes, act: () => store.setFocusMinutes(minutes) })),
        ...(focus.minutes ? [null, ...FOCUS_BREAK_OPTIONS.map(([minutes, label]) => ({ label, isOn: focus.breakMinutes === minutes, act: () => store.setFocusBreak(minutes) })),
          null, { label: 'Chime at the end', isOn: focus.chime, isToggle: true, act: () => store.toggleFocusChime() }] : []),
      ],
    };
  },

  /** What the bar of Focus has no room for. */
  'focus-more': ({ store, state, el }) => {
    const item = state.selectedItem;
    if (!item) return { label: 'More', entries: [] };
    const isHere = state.items.includes(item);
    const list = state.visibleItems;
    const at = list.findIndex(({ id }) => id === item.id);
    const canKeep = state.isServerMode && !state.isReadOnly;
    const keep = (name) => () => void focusKeepActions[name]({ store, id: item.id, root: document.querySelector('.app-root') });
    return {
      label: 'More',
      entries: [
        canAskAbout(state, item) && { label: 'Ask', icon: 'ask', act: () => store.toggleFocusAsk() },
        canKeep && isHere && canSummarise(state, item) && { label: summaryOf(item) ? 'Summary' : 'Summarise', icon: 'summary', act: () => {
          void openDrawer(store);
          if (!summaryOf(item)) store.summariseInFocus();
        } },
        canKeep && isHere && canSummarise(state, item) && { label: NOTE_LABEL, icon: 'note', act: () => store.openNote(item.id) },
        canKeep && isHere && { label: 'Add a note', icon: 'note', key: 'N', act: () => void openDrawer(store).then(() => {
          openItemNote({ id: item.id, rect: el.getBoundingClientRect(), save: (text) => { if (text.trim()) store.addItemNote(item.id, text); } });
        }) },
        canKeep && { label: `Save to ${state.server?.knowledge?.isObsidian ? 'Obsidian' : 'notes'}`, icon: 'folder', act: keep('focus-save-notes') },
        canKeep && { label: 'Export Markdown', icon: 'download', act: keep('focus-export-markdown') },
        canKeep && null,
        list[at + 1] && at >= 0 && { label: 'Next item', note: list[at + 1].title, isOneLineNote: true, icon: 'nextChapter', key: 'J', act: () => store.stepFocus(1) },
        at > 0 && { label: 'Previous item', icon: 'prevChapter', key: 'K', act: () => store.stepFocus(-1) },
        { label: item.status === 'done' ? 'Restore' : 'Done', icon: 'check', key: 'E', act: () => store.doneInFocus() },
        null,
        { label: 'Keyboard shortcuts', icon: 'keyboard', key: '?', act: () => store.toggleShortcuts() },
      ].filter((entry) => entry !== false && entry !== undefined),
    };
  },

  chapters({ store, state, id }) {
    const targetId = id || state.podcast?.currentId;
    const item = playerItem(state, targetId);
    const chapters = item ? chaptersOf(state, item) : [];
    const active = currentChapterIndex(chapters, item?.positionSec || 0);
    return {
      label: 'Chapters',
      entries: chapters.map((chapter, index) => ({
        label: chapter.title,
        note: formatTime(chapter.startSec),
        isOn: index === active,
        act: () => {
          store.seekPodcast(item.id, chapter.startSec);
          if (state.isServerMode && state.podcast.playingId !== item.id) store.togglePodcastPlay(item.id);
        },
      })),
    };
  },

  // The bottom player's "…": whatever its bar has no room for at this width, with the menus of those buttons beside them.
  'player-more'({ store, state, el }) {
    const hidden = [...(el.closest('.pb')?.querySelectorAll(':scope > button') || [])].filter((button) => button !== el && !button.getClientRects().length);
    return {
      label: 'More player controls',
      entries: hidden.map((button) => {
        const label = button.dataset.menu === 'speed' ? 'Playback speed' : button.dataset.menu === 'sleep' ? 'Sleep timer'
          : button.dataset.action === 'open-queue' ? 'Queue' : button.getAttribute('aria-label') || button.textContent.trim();
        const { menu } = button.dataset;
        return menu
          ? { label, submenu: () => MENUS[menu]({ store, state: store.getState(), el: button, id: button.dataset.id }).entries, submenuLabel: label }
          : { label, act: () => button.click() };
      }),
    };
  },

  speed({ store, state, id }) {
    const item = state.items.find((entry) => entry.id === id);
    const speed = speedOf(state, item);
    return {
      label: 'Playback speed',
      entries: [...SPEEDS].reverse().map((value) => ({ label: `${value}×`, note: value === speed && item.playSpeed ? `For ${item.sourceLabel}` : '', isOn: value === speed, act: () => store.setPlaySpeed(id, value) })),
    };
  },

  sleep: ({ store, state: { podcast: { sleep } } }) => ({
    label: 'Sleep timer',
    entries: [
      ...SLEEP_MINUTES.map((minutes) => ({ label: `${minutes} minutes`, act: () => store.setSleep(minutes) })),
      { label: 'End of this episode', isOn: Boolean(sleep?.isAtEnd), act: () => store.setSleep('end') },
      ...(sleep ? [null, { label: 'Switch off', note: sleep.isAtEnd ? '' : `${sleep.left} min left`, icon: 'close', act: () => store.setSleep(null) }] : []),
    ],
  }),

  private: ({ store, state, el, id }) => privateMenu({ store, state, el, item: [state.selectedItem, ...state.items].find((entry) => entry?.id === id) }),

  widget({ store, state, id }) {
    const at = state.panel.order.indexOf(id);
    const widget = widgetsFor(state).find((widget) => widget.id === id);
    const { setting } = widget;
    const options = state.panel.widgetOptions[id] || {};
    const addInline = !state.isReadOnly && id === 'clocks'
      ? { label: 'Add a city', icon: 'plus', act: () => { store.openWidgetInline('clocks'); requestAnimationFrame(() => document.getElementById('glance-clock-input')?.focus()); } }
      : !state.isReadOnly && id === 'countdowns'
        ? { label: 'Add a day', icon: 'plus', act: () => { store.openWidgetInline('countdowns'); requestAnimationFrame(() => document.querySelector('[data-widget="countdowns"] input[name="name"]')?.focus()); } }
        : null;
    return {
      label: 'Change this section',
      entries: [
        addInline,
        ...['Small', 'Wide'].map(label => ({
          label, isOn: (options.size || widget.size || 'Wide') === label,
          act: () => store.setWidgetOption(id, 'size', label),
        })),
        ...['Always', 'When useful', 'Off'].map(label => ({
          label, isOn: (options.visibility || 'When useful') === label,
          act: () => store.setWidgetOption(id, 'visibility', label),
        })),
        at > 0 && { label: 'Move up', act: () => store.moveWidget(id, -1) },
        at < state.panel.order.length - 1 && { label: 'Move down', act: () => store.moveWidget(id, 1) },
        setting && { label: 'Open in Settings', act: () => store.openSetting(setting) },
        { label: 'Remove', note: 'You can add it again below', act: () => store.removeWidget(id) },
      ].filter(Boolean),
    };
  },

  'add-widget': ({ store, state }) => ({
    label: 'Add widgets',
    entries: widgetsFor(state).filter(({ id }) => !state.panel.order.includes(id)).map(({ id, title, name, icon }) => ({ label: name || title, icon, act: () => store.addWidget(id) })),
  }),
};

/** Actions that already have a visible button in the toolbar right above this menu trigger. */
function visibleToolbarActions(el) {
  const bar = el?.closest?.('[data-reader-toolbar], [data-mail-toolbar], .commands, .flow-dock');
  if (!bar) return new Set();
  const visible = new Set();
  for (const button of bar.querySelectorAll('button[data-action]')) {
    if (button.hasAttribute('data-overflowed') || button.disabled) continue;
    if (typeof button.getClientRects === 'function' && !button.getClientRects().length) continue;
    visible.add(button.dataset.action);
  }
  return visible;
}

function feedSectionOf(state, item) {
  const groups = groupVisibleItems(state.section, state.statusFilter, state.visibleItems || [], state.interestMatchesById, state.feed);
  const group = groups.find(({ items }) => items.some(({ id }) => id === item.id));
  return group?.feedTier === 'forYou' ? 'for-you' : group?.id === 'more' || group?.id === 'active' ? 'more' : item.sectionChoice;
}

function briefMenuEntries(store, state, item) {
  if (!item || state.isReadOnly || !(state.items || []).includes(item)) return [];
  const id = item.id;
  const addedToday = isAddedToday(item);
  const inBrief = isInBrief(state, item);
  return [
    {
      label: item.pinned ? 'Unpin' : 'Pin to Brief',
      note: item.pinned ? 'Removes it from Pinned' : 'Stays until you unpin it',
      icon: 'pin',
      key: shortcutLabelOf(state.shortcuts, 'pin'),
      act: () => store.togglePin(id),
    },
    !item.pinned && (addedToday || !inBrief) && {
      label: addedToday ? 'Remove from today’s Brief' : 'Add to today’s Brief',
      ...(addedToday ? {} : { note: 'Just for today' }),
      icon: 'addBrief',
      key: shortcutLabelOf(state.shortcuts, 'addToBrief'),
      act: () => store.toggleBriefToday(id),
    },
  ].filter(Boolean);
}

function queueEntries(store, state, item) {
  const { currentId, queue } = state.podcast;
  if (!playableOf(item, state) || currentId === item.id) return [];
  return [
    null,
    queue[0] !== item.id && { label: 'Play next', icon: 'play', act: () => store.queuePodcast(item.id, { isNext: true }) },
    queue.includes(item.id)
      ? { label: 'Remove from the queue', icon: 'close', act: () => store.unqueuePodcast(item.id) }
      : { label: 'Add to the queue', icon: 'many', act: () => store.queuePodcast(item.id) },
  ];
}

function activityMenu(store, state, hooks) {
  const jobs = activityJobs(state, { finished: finishedTimes() });
  const { ai, brief } = state.server;
  const model = role => [role?.label, role?.model].filter(Boolean).join(' · ');
  const ranked = ai?.roles?.rankedToday;
  const edition = brief?.edition;
  const midnight = new Date().setHours(0, 0, 0, 0);
  const written = new Set([edition, ...(edition?.history || [])]
    .filter(version => version?.at >= midnight && version.paragraphs?.length).map(version => (version.timed ? version.at : version.slot || version.at))).size;
  const details = [
    ['Sorting', model(ai?.roles?.sorting)],
    ['Writing', model(ai?.roles?.writer)],
    ['Today', [
      Number.isInteger(ranked) ? `${ranked} Feed items ranked` : '',
      edition ? `${written} ${written === 1 ? 'edition' : 'editions'} written` : '',
    ].filter(Boolean).join(' · ')],
  ].filter(([, value]) => value);
  const content = renderActivityPanel({ heading: 'Activity', jobs, details, usage: Boolean(ai?.usage), interactive: true });
  const entries = jobs.map(({ target, title }) => ({ act: () => {
    if (target === 'mail-refresh') return store.refreshSection('mail');
    if (['sort-retry', 'sort-today'].includes(target)) {
      const kind = { 'Feed sorting': 'feed', 'Mail sorting': 'mail', Intelligence: 'intelligence', 'What items are about': 'labels', Brief: 'brief' }[title];
      return store.retrySorting(kind, target === 'sort-today');
    }
    if (target === 'ai.pause') {
      store.openSetting('ai.use');
      hooks?.openAi?.('pause');
      return;
    }
    if (target) store.openSetting(target);
  } }));
  return {
    content: `<div data-part="activity">${designSurface(state, content, 'route-design-activity')}</div>`,
    entries: [...entries, { act: () => {} }, { act: () => store.openSetting('usage') }],
  };
}

export function openMenuFor({ store, hooks, el, id, anchor = el, runOverflow }) {
  if (el.dataset.menu === 'feedSources') {
    openSourceFilterMenu({ store, state: lastFeedSourceState(), anchor: el });
    return;
  }
  const state = store.getState();
  if (el.dataset.menu === 'design-activity') {
    const { content, entries } = activityMenu(store, state, hooks);
    openMenu(el, entries, 'Activity', [], {
      content, role: 'dialog',
      watch: (update) => store.subscribe((next) => update(activityMenu(store, next, hooks))),
    });
    return;
  }
  if (el.dataset.menu === 'phone-places' && usesDesign(state)) {
    const themeIds = ['light', 'paper', 'black', 'graphite'];
    const accounts = (state.server.mail?.list?.length || 0) + (state.server.calendar?.list?.length || 0);
    const content = renderProfileMenu({
      interactive: true,
      initials: profileInitials(state),
      label: profileName(state),
      detail: `${accounts} account${accounts === 1 ? '' : 's'} connected`,
      heading: 'Theme',
      selected: shownTheme(state) === themeIds[0],
      selected2: shownTheme(state) === themeIds[1],
      selected3: shownTheme(state) === themeIds[2],
      selected4: shownTheme(state) === themeIds[3],
      buttonLabel2: 'Paper', buttonLabel3: 'Mist', buttonLabel4: 'Ink', buttonLabel5: 'Harbour',
    });
    const entries = [
      { act: () => store.openSetting('general', { isIndex: true }) },
      { act: () => store.openLibrary('saved') },
      { act: () => store.goTo({ section: 'feed', status: 'done' }) },
      ...themeIds.map(theme => ({ act: () => store.setTheme(theme, { recordUndo: true }) })),
    ];
    openMenu(el, entries, 'Settings and more', [], {
      align: state.navigationLayout === 'sidebar' && !isNarrow() ? 'left' : 'right',
      content: `<div data-part="profile-menu">${designSurface(state, content, 'route-design-profile')}</div>`,
    });
    return;
  }
  const open = (name) => {
    const folded = name === 'item' ? overflowEntries(el, open, runOverflow) : [];
    const { label, entries, text } = MENUS[name]({ store, state, el, id, folded });
    openMenu(anchor, entries, label, text);
  };
  open(el.dataset.menu);
}
