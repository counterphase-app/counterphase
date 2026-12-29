import { MODULE_OF_SECTION } from '../shared/moduleOrder.js';
import { hasContent } from './sections.js';

export { MODULE_OF_SECTION };

/** The kinds of item that come together in Feed, with their name as a choice there and as a place of their own. */
export const FEED_PARTS = Object.freeze([
  { section: 'reading', module: 'feeds', label: 'Read', path: 'read' },
  { section: 'video', module: 'youtube', label: 'Watch', path: 'watch' },
  { section: 'podcast', module: 'podcasts', label: 'Listen', path: 'listen' },
  { section: 'social', module: 'social', label: 'Social', path: 'social' },
]);

const PLACES = Object.freeze({
  brief: { id: 'brief', label: 'Brief', icon: 'brief', tone: 'ink', sections: ['today'] },
  mail: { id: 'mail', label: 'Mail', icon: 'mail', tone: 'mail', sections: ['mail'] },
  feed: { id: 'feed', label: 'Feed', icon: 'feed', tone: 'world', sections: ['feed'] },
  calendar: { id: 'calendar', label: 'Calendar', icon: 'calendar', tone: 'today', sections: ['event'] },
  saved: { id: 'saved', label: 'Saved', icon: 'saved', tone: 'saved', sections: ['saved', 'note'] },
  progress: { id: 'progress', label: 'Projects', icon: 'projects', tone: 'agents', sections: ['progress'] },
  settings: { id: 'settings', label: 'Settings', icon: 'gear', tone: 'ink', sections: ['settings'] },
  whatItDoes: { id: 'what-it-does', label: 'What Counterphase can do', icon: 'sparkle', tone: 'ink', sections: ['what-it-does'] },
});

const PLACE_OF_SECTION = { today: 'brief', mail: 'mail', event: 'calendar', saved: 'saved', note: 'saved', progress: 'progress' };

/** The sections this person sees, in their order. A part that is on has its place, also while nothing is connected to it. */
export function chosenSections({ visibleSectionIds, chosen, items, ready }, isServer) {
  // A reminder needs no account, so the calendar is never empty.
  const hasCalendar = isServer && chosen?.modules?.some(({ id, on }) => on !== false && ['calendar', 'reminders'].includes(id));
  if (!chosen?.modules) return isServer && ready ? visibleSectionIds.filter((id) => hasContent(items, id)) : visibleSectionIds.filter((id) => id !== 'progress');
  const order = chosen.modules.map(({ id }) => id);
  // Projects is off until the person chooses it.
  const isModuleOn = (id) => (chosen.modules.find((module) => module.id === id)?.on ?? id !== 'progress');
  // A website can also have videos or episodes. They stay when its own module is on.
  const isOn = (id) => (id === 'event' && hasCalendar) || isModuleOn(MODULE_OF_SECTION[id]) || items.some(({ kind, module }) => kind === id && module && isModuleOn(module));
  const rank = (id) => {
    if (id === 'today') return -1;
    // Saved holds something of everything, so it closes the menu.
    if (PLACE_OF_SECTION[id] === 'saved') return order.length + 1;
    const place = order.indexOf(MODULE_OF_SECTION[id]);
    return place < 0 ? order.length : place;
  };
  return visibleSectionIds.filter(isOn).sort((a, b) => rank(a) - rank(b));
}

/**
 * The places in the menu. Feed stands where its first part stands. A part that asked for its own place leaves Feed.
 * @param {string[]} sections   From `chosenSections`
 */
export function placesFrom(sections, chosen) {
  const places = [];
  const add = (place) => places.some(({ id }) => id === place.id) || places.push(place);
  const hasOwnTab = (section) => Boolean(chosen?.modules?.find(({ id }) => id === MODULE_OF_SECTION[section])?.ownTab);
  for (const section of sections) {
    const part = FEED_PARTS.find((entry) => entry.section === section);
    if (part && hasOwnTab(section)) add({ id: part.path, label: part.label, icon: section, tone: 'world', sections: [section] });
    else if (part) add({ ...PLACES.feed, sections: ['feed'], parts: FEED_PARTS.filter((entry) => sections.includes(entry.section) && !hasOwnTab(entry.section)) });
    else if (PLACE_OF_SECTION[section]) add(PLACES[PLACE_OF_SECTION[section]]);
  }
  return places.map((place, index) => ({ ...place, sections: place.parts ? ['feed', ...place.parts.map((part) => part.section)] : place.sections.filter((id) => sections.includes(id)), key: String(index + 1) }));
}

/** The web app has five places. Module choices still determine which sources fill Feed. */
export function corePlaces(sections) {
  const parts = FEED_PARTS.filter(({ section }) => sections.includes(section));
  return [PLACES.brief, { ...PLACES.feed, sections: ['feed', ...parts.map(({ section }) => section)], parts },
    PLACES.mail, { ...PLACES.calendar, label: 'Agenda' }, { ...PLACES.saved, label: 'Library', sections: ['saved'] }].map((place, index) => ({ ...place, key: String(index + 1) }));
}

export const placeOf = (places, section) =>
  section === 'settings' ? PLACES.settings : section === 'what-it-does' ? PLACES.whatItDoes : places.find(({ sections }) => sections.includes(section)) || PLACES[PLACE_OF_SECTION[section]] || places[0] || PLACES.brief;
