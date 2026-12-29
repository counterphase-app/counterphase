import { PHONE } from '../../../shared/widths.js';
import { isCatchUp } from '../catchUpOpen.js';

export const FEED_LOOKS = Object.freeze(['priority', 'list', 'stories', 'cards', 'flow']);
const validLook = (value) => (FEED_LOOKS.includes(value) ? value : 'list');

/** Feed looks: List, Cards, or Flow (one item at a time), remembered per device size. */
export function flowSlice(core) {
  const { state, prefs } = core;
  const narrow = globalThis.matchMedia?.(`(max-width: ${PHONE}px)`);
  const phoneLook = validLook(prefs.get('feedLook', core.isServer ? 'priority' : 'list'));
  const desktopLook = validLook(prefs.get('feedLookDesktop', core.isServer ? 'priority' : 'list'));
  state.flow = {
    phoneLook,
    desktopLook,
    isChosen: phoneLook === 'flow',
    isPhone: Boolean(narrow?.matches),
  };
  narrow?.addEventListener?.('change', ({ matches }) => {
    state.flow = { ...state.flow, isPhone: matches };
    core.notify();
  });

  core.showFlowView = ({ feedLook, feedLookDesktop }) => {
    const nextPhone = feedLook === undefined ? state.flow.phoneLook : validLook(feedLook);
    const nextDesktop = feedLookDesktop === undefined ? state.flow.desktopLook : validLook(feedLookDesktop);
    state.flow = { ...state.flow, phoneLook: nextPhone, desktopLook: nextDesktop, isChosen: nextPhone === 'flow' };
    if (feedLook !== undefined) prefs.set('feedLook', nextPhone);
    if (feedLookDesktop !== undefined) prefs.set('feedLookDesktop', nextDesktop);
  };

  return {
    setFeedLook(look, { device } = {}) {
      const next = validLook(look);
      if (state.feed?.sourceFilter?.newestFirst) state.feed = { ...state.feed, sourceFilter: { ...state.feed.sourceFilter, newestFirst: false } };
      if (next !== 'list') core.leaveTopic?.();
      const target = device || (state.flow.isPhone ? 'phone' : 'desktop');
      core.showFlowView(target === 'phone' ? { feedLook: next } : { feedLookDesktop: next });
      if ((next === 'list' || next === 'priority') && !state.flow.isPhone) state.mobileDetailOpen = false;
      core.notify();
    },

    /** The item in view is the selected one, so that a key does something with it. It is not opened, and not read. */
    lookAt(id) {
      if (id === state.selectedId || !state.items.some((item) => item.id === id)) return;
      state.selectedId = id;
      core.notify();
    },
  };
}

export const canFlow = (state) => Boolean(state.flow && state.place?.id === 'feed');
/** "2 newer" opens a source newest first, without changing the look the person chose. */
const chosenLook = (state) => (state.flow?.isPhone ? state.flow.phoneLook : state.flow?.desktopLook) || 'list';
/** So does one trending topic, whose few items are not sorted into sections again. */
export const feedLookOf = (state) => state.feed?.sourceFilter?.newestFirst || (state.feed?.topic && state.isServerMode !== false) ? 'list' : chosenLook(state);
export const isCards = (state) => canFlow(state) && !isCatchUp(state) && feedLookOf(state) === 'cards';
/** Searching, and what was done or put off, are for the list. */
export const isFlow = (state) => canFlow(state) && !isCatchUp(state) && feedLookOf(state) === 'flow' && state.statusFilter === 'active' && !(state.query || '').trim() && !state.view?.hasFilter;

/** Which of the four Feed lists a section shows. Listen and Watch are one list. */
export const feedListOf = (section) => ({ reading: 'read', podcast: 'listen', video: 'listen', social: 'social' })[section] || 'all';
/** First-time Cards or List for each Feed list: All and Read open in Cards; Listen & watch and Social in List. */
const LIST_DEFAULTS = Object.freeze({ all: 'cards', read: 'cards', listen: 'list', social: 'list' });
/** Cards or List for the list on screen. Each list remembers its own choice. */
export function feedPresentationOf(state) {
  const list = feedListOf(state.section);
  if (list === 'all') return state.feed?.presentation || (['cards', 'priority'].includes(state.feed?.topic ? chosenLook(state) : feedLookOf(state)) ? 'cards' : 'list');
  return state.feed?.presentations?.[list] || LIST_DEFAULTS[list];
}
