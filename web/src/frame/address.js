import { isEditorialHome } from './navigation.js';
import { tabTitle } from './tabMarker.js';

/**
 * Every place has its own web address: `/mail`, `/feed/listen`, `/calendar`, `/settings#mail.density`. What the person
 * opened is in `?item=`, a new mail that is being written in `?write=`, and another list in `?show=`. Back, forward, a reload and a link all lead to the same view.
 */
const PATHS = {
  '/brief': 'today', '/mail': 'mail', '/calendar': 'event',
  '/library': 'saved', '/library/notes': 'saved', '/library/in-progress': 'saved', '/library/history': 'saved', '/library/journal': 'saved',
  '/saved': 'saved', '/saved/notes': 'note', '/projects': 'progress',
  '/feed': 'feed', '/feed/read': 'reading', '/feed/watch': 'video', '/feed/listen': 'podcast', '/feed/social': 'social', '/settings': 'settings', '/what-it-does': 'what-it-does',
};
const LIBRARY_TAB_PATHS = {
  '/library': 'saved',
  '/library/notes': 'notes',
  '/library/in-progress': 'in-progress',
  '/library/history': 'history',
  '/library/journal': 'journal',
  '/saved': 'saved',
};
const PATH_OF_LIBRARY_TAB = {
  saved: '/library',
  notes: '/library/notes',
  'in-progress': '/library/in-progress',
  history: '/library/history',
  journal: '/library/journal',
};
const PATH_OF = Object.fromEntries(Object.entries(PATHS).filter(([p]) => !p.startsWith('/library')).map(([path, section]) => [section, path]));

/** `#mail` is the old address of the accounts. The section Mail & Agenda is `#agenda`. */
const settingOfHash = (name) => (name === 'mail' ? 'accounts' : name || null);

/** @param {{ pathname: string, search: string, hash: string }} location */
export function readAddress({ pathname, search, hash }) {
  const path = pathname.replace(/\/+$/, '') || '/';
  const section = path === '/agents' ? 'progress' : PATHS[path] || 'today';
  const query = new URLSearchParams(search);
  const libraryTab = LIBRARY_TAB_PATHS[path];
  return { section, ...(libraryTab ? { libraryTab } : {}), status: query.get('show') || undefined, itemId: query.get('item'), setting: section === 'settings' ? settingOfHash(decodeURIComponent(hash.slice(1))) : null, ...(section === 'mail' && query.get('write') ? { writing: query.get('write') } : {}) };
}

/** Open Brief at the root, or an available place if Brief has been hidden. */
export function readInitialAddress(location, state) {
  const address = readAddress(location);
  if (state?.isServerMode || location.pathname !== '/' || location.search || location.hash || !state || state.visibleSectionIds.includes('today')) return address;
  const feed = state.places.find(({ id }) => id === 'feed');
  const available = state.places.find(({ sections }) => sections.some((section) => state.visibleSectionIds.includes(section)));
  return { ...address, section: (feed || available)?.sections[0] ?? state.section };
}

/** @param {{ isCover?: boolean }} [options]   An item that would cover the list is only named while it is open */
export function writeAddress(state, { isCover = false } = {}) {
  const query = new URLSearchParams();
  if (state.section === 'settings') return state.settings.isIndex ? PATH_OF.settings : `${PATH_OF.settings}#${state.settings.target || (state.settings.section === 'mail' ? 'agenda' : state.settings.section)}`;
  const usual = state.section === 'saved' ? 'all' : 'active';
  if (state.statusFilter !== usual) query.set('show', state.statusFilter);
  if (state.section === 'mail' && state.mail?.writing) query.set('write', state.mail.writing);
  if (state.mail?.writingOrigin && state.mail.writingOrigin === state.openedId
    || (!state.mail?.writing && state.openedId && state.openedId === state.selectedId && (!isCover || state.mobileDetailOpen))) query.set('item', state.openedId);
  if (state.isServerMode && state.section === 'saved') {
    const base = PATH_OF_LIBRARY_TAB[state.libraryTab || 'saved'] || '/library';
    if (!state.mail?.writing && state.openedId && state.openedId === state.selectedId && (!isCover || state.mobileDetailOpen)) query.set('item', state.openedId);
    return `${base}${query.size ? `?${query}` : ''}`;
  }
  return `${PATH_OF[state.section] || '/'}${query.size ? `?${query}` : ''}`;
}

/**
 * Keeps the address and the page the same. A step that the person takes back with the browser is a new place, or an item
 * that covers the list. Choosing another row next to the list only changes the address.
 */
export function followAddress(store, { isCover, linkIsOpen = () => false, view = window }) {
  const { history, location } = view;
  const stepOf = (state) => [
    state.section, state.statusFilter,
    state.isServerMode && state.section === 'saved' ? (state.libraryTab || 'saved') : '',
    // Opening in Catch up is not a step: Back would leave Catch up, which no address names.
    state.section === 'feed' ? !state.catchUp?.isOpen && !isEditorialHome(state) : isCover(state) && state.mobileDetailOpen,
    state.section === 'settings' && (state.settings.isIndex ? '' : state.settings.section),
    // Last: what "More on this" opened from another item, so that Back returns to that item.
    state.more?.steps || 0,
  ];
  let step = null;
  let wasFromBrief = false;
  let isGoing = false;
  // Nothing is written before the first address was read.
  let isStarted = false;

  /** @param {ReturnType<typeof readAddress>} [target]   Where to go, when the address itself no longer says it */
  function go(target = readAddress(location)) {
    const { section, libraryTab, status, itemId, writing, setting } = target;
    const isInitial = !isStarted;
    isStarted = true;
    isGoing = true;
    if (section === 'settings') {
      if (store.getState().isServerMode && setting && setting.split('.')[0] === 'saved') {
        store.openLibrary('notes');
      } else {
        store.openSetting(setting || 'general', { isIndex: !setting });
      }
    } else store.goTo({ section, libraryTab, status, itemId, isOpen: Boolean(itemId) && isCover({ ...store.getState(), section }), isInitial });
    if (writing) store.openWriting(writing, itemId);
    isGoing = false;
    step = stepOf(store.getState());
    show(store.getState());
  }

  function show(state) {
    if (!state.ready || !isStarted || linkIsOpen()) return;
    view.document.title = tabTitle(state);
    const address = writeAddress(state, { isCover: isCover(state) });
    const next = stepOf(state);
    const directClose = step?.[0] === 'feed' && next[0] === 'feed' && step[1] === next[1] && step[2] && !next[2] && !history.state?.fromFeed;
    const isStep = step !== null && !directClose && next.some((value, index) => value !== step[index]) && !isGoing;
    const fromFeed = isStep && next[0] === 'feed' && step[0] === 'feed' && next[1] === step[1] && next[2] && !step[2];
    const fromItem = isStep && next[0] === 'feed' && !isEditorialHome(state) && next.at(-1) !== step.at(-1);
    // The Brief is only remembered while its item is open. The step back to that item has to know it too.
    if (fromItem && wasFromBrief) history.replaceState({ ...history.state, fromFeed: true }, '');
    wasFromBrief = Boolean(state.fromBrief);
    step = next;
    if (address === `${location.pathname}${location.search}${location.hash}`) return;
    history[isStep ? 'pushState' : 'replaceState']({
      at: (history.state?.at || 0) + (isStep ? 1 : 0),
      fromFeed: fromFeed || fromItem || (!isStep && next[0] === 'feed' && next[2] && history.state?.fromFeed === true),
    }, '', address);
  }

  const unsubscribe = store.subscribe(show);
  const goBack = () => go();
  view.addEventListener('popstate', goBack);
  return {
    go,
    /** Closing what covers the list is the same as Back, when that is where it was opened. */
    back(close) {
      const state = store.getState();
      if (state.section === 'feed' && !isEditorialHome(state)) {
        if (history.state?.fromFeed || state.fromBrief) history.back();
        else close();
      } else if (history.state?.at > 0) history.back();
      else close();
    },
    stop() {
      unsubscribe();
      view.removeEventListener('popstate', goBack);
    },
  };
}
