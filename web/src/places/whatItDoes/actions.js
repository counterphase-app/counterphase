/** Actions for the "What Counterphase can do" page. */

function openFeed(store) {
  const state = store.getState();
  if (state.places.some((place) => place.id === 'feed')) return store.setSection('feed');
  const fallback = ['reading', 'video', 'podcast', 'social'].find((id) => state.visibleSectionIds.includes(id));
  return store.setSection(fallback || 'today');
}

function openCalendar(store) {
  const state = store.getState();
  if (state.places.some(({ sections }) => sections.includes('event'))) return store.setSection('event');
  return store.openSetting('brief');
}

function openAgent(store) {
  const state = store.getState();
  if (state.server?.ask) {
    store.setSection('today');
    return store.openPanel('ask');
  }
  if (state.visibleSectionIds.includes('progress')) return store.setSection('progress');
  store.setSection('today');
  return store.togglePanel(true);
}

const TRY_HANDLERS = {
  brief: (store) => store.setSection('today'),
  feed: openFeed,
  mail: (store) => store.setSection('mail'),
  calendar: openCalendar,
  saved: (store) => store.setSection('saved'),
  agent: openAgent,
  privacy: (store) => store.openSetting('privacy'),
  iphone: (store) => store.openSetting('general.phone'),
};

export const whatItDoesActions = {
  'open-what-it-does': ({ store }) => store.setSection('what-it-does'),
  'try-place': ({ store, id }) => TRY_HANDLERS[id]?.(store),
};
