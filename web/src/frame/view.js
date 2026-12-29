import { AMOUNT_PLACES, overallOf } from '../state/viewSettings.js';

export const AMOUNT_HELP = 'Sets how many items appear per section, or tell your agent — for example, “Show me more today.”';

export const DENSITIES = Object.freeze([
  { id: 'calm', label: 'Minimal', note: 'Only what matters most', icon: 'few' },
  { id: 'balanced', label: 'Balanced', note: 'The best of each part', icon: 'some' },
  { id: 'more', label: 'Show more', note: 'A longer list', icon: 'many' },
]);

/** How many rows each part of a list shows before "N more": calm, balanced, show more. */
const CAPS = {
  mail: { matters: [2, 3, 6], recent: [3, 5, 10], rest: [3, 5, 10], reading: [3, 5, 8], earlier: [3, 5, 10], held: [5, 8, 12], older: [5, 8, 12], new: [5, 5, 5] },
  feed: { favourites: [3, 5, 10], matters: [3, 5, 10], rest: [3, 6, 12] },
  brief: { needs: [2, 3, 6], today: [2, 4, Infinity], picks: [3, 5, Infinity], matters: [2, 3, 6], rest: [3, 4, 8] },
};

export function capOf(state, placeId, part) {
  const caps = CAPS[placeId]?.[part];
  if (!caps || state.query.trim() || state.statusFilter !== 'active') return Infinity;
  return caps[DENSITIES.findIndex(({ id }) => id === densityOf(state, placeId))];
}

export const densityOf = (state, placeId) => state.view.density[placeId] || 'balanced';
export const overallAmountOf = (state) => overallOf(AMOUNT_PLACES.map((placeId) => densityOf(state, placeId)));

/**
 * Whether a section that opens with Show and closes with Hide is open, as the person left it, also after a reload.
 * Its `<details>` carries `data-remember="<key>"`; `fallback` is how it starts before the person chose. What the person
 * chose wins, also over an open item inside a section they closed.
 */
/** `fallback` is whether the open item is inside. An item opened from elsewhere opens the part it is in (Test 7, B2). */
export const disclosureOpen = (state, key, fallback = false) => (Boolean(fallback) && Boolean(state.revealId) && state.revealId === state.selectedId)
  || (state.view?.disclosed?.[key] ?? fallback);

/** The Feed sections under the best picks: closed until the person opens them. Only their own click or key is remembered. */
export const FEED_SECTIONS = Object.freeze(['feed-show-more', 'feed-lower-priority']);
export const isFeedSectionKey = (key) => FEED_SECTIONS.includes(key);

/**
 * Whether a Feed section is open. An item that is merely selected inside never opens it, so sorting and new items cannot.
 * Something opened from elsewhere does (Find, the Brief), but not the address the page itself starts with.
 */
export const feedSectionOpen = (state, key, list) => (Boolean(state.revealId) && state.revealId === state.selectedId && !state.revealIsInitial
  && list.some(({ id }) => id === state.selectedId)) || state.view?.disclosed?.[key] === true;

/** What is open and folded in the frame itself. How much each list shows is the same in every browser of a server. */
export function viewSlice(core) {
  const { state, prefs } = core;
  /** Older builds also stored a Feed section as open when a selected item had opened it: those are not the person's choice. */
  const storedDisclosed = () => {
    const stored = prefs.get('disclosed', {});
    return prefs.get('feedSectionsChosen', false) ? stored
      : Object.fromEntries(Object.entries(stored).filter(([key, open]) => !(open && isFeedSectionKey(key))));
  };
  Object.assign(state, {
    view: {
      density: prefs.get('density', {}),
      /** Parts of a list that the person folded, such as `mail:rest`. */
      folded: prefs.get('folded', []),
      /** Sections with Show and Hide, by key: true when the person left them open. */
      disclosed: storedDisclosed(),
      /** Expanded parts. Feed and Mail remember these when the person returns to the list. */
      whole: [],
      /** Extra batches revealed per capped part until the person leaves or changes density. */
      batches: {},
      hasFilter: false,
    },
  });

  const set = (patch) => {
    state.view = { ...state.view, ...patch };
    core.notify();
  };
  const toggled = (list, entry) => (list.includes(entry) ? list.filter((other) => other !== entry) : [...list, entry]);

  core.showDensity = (wanted) => {
    const changed = Object.keys(wanted).filter((placeId) => densityOf(state, placeId) !== wanted[placeId]);
    if (!changed.length) return;
    const density = { ...state.view.density, ...wanted };
    prefs.set('density', density);
    const keepPart = (part) => !changed.some((placeId) => part.startsWith(`${placeId}:`));
    const batches = Object.fromEntries(Object.entries(state.view.batches || {}).filter(([part]) => keepPart(part)));
    state.view = { ...state.view, density, whole: state.view.whole.filter(keepPart), batches };
  };

  return {
    setOverallAmount(amount) {
      core.showDensity(Object.fromEntries(AMOUNT_PLACES.map((placeId) => [placeId, amount])));
      core.notify();
    },
    setDensity(placeId, density) {
      core.showDensity({ [placeId]: density });
      core.notify();
    },
    toggleFold(part) {
      const folded = toggled(state.view.folded, part);
      prefs.set('folded', folded);
      set({ folded });
    },
    /** A folded part was drawn open to show an item opened from elsewhere: it stays open. Kept without drawing again. */
    keepRevealed({ unfold = [], open = [], keys = [] } = {}) {
      const folded = [...new Set([...state.view.folded.filter((part) => !unfold.includes(part)), ...open])];
      if (folded.length !== state.view.folded.length || open.some((part) => !state.view.folded.includes(part))) {
        prefs.set('folded', folded);
        state.view = { ...state.view, folded };
      }
      for (const key of keys) {
        // Open for this visit only: the person opened an item, not the section.
        if (isFeedSectionKey(key)) state.view = { ...state.view, disclosed: { ...state.view.disclosed, [key]: true } };
        else core.actions.rememberDisclosure(key, true);
      }
      state.revealId = null;
    },
    /** Kept without drawing again: the page already shows what the person did. */
    rememberDisclosure(key, open) {
      if (!key || typeof key !== 'string' || (!isFeedSectionKey(key) && state.view.disclosed[key] === Boolean(open))) return;
      prefs.set('disclosed', { ...storedDisclosed(), [key]: Boolean(open) });
      prefs.set('feedSectionsChosen', true);
      state.view = { ...state.view, disclosed: { ...state.view.disclosed, [key]: Boolean(open) } };
    },
    showWhole(part) {
      const batches = { ...(state.view.batches || {}), [part]: ((state.view.batches || {})[part] || 0) + 1 };
      set({ whole: toggled(state.view.whole, part), batches });
    },
    /** The search field of a list, on top of it. */
    showFilter(hasFilter) {
      if (!hasFilter) core.actions.setQuery('');
      set({ hasFilter });
    },
  };
}
