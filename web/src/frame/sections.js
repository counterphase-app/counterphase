import { DEFAULT_SECTION_IDS, normalizeSavedSectionIds } from '../state/customization.js';

export const SECTIONS = Object.freeze([
  { id: 'today', label: 'Brief', shortcut: '1', tone: 'today' },
  { id: 'mail', label: 'Mail', shortcut: '2', tone: 'mail' },
  { id: 'reading', label: 'Reading', shortcut: '3', tone: 'world' },
  { id: 'podcast', label: 'Podcasts', shortcut: '4', tone: 'rose' },
  { id: 'note', label: 'Notes', shortcut: '5', tone: 'agents' },
  { id: 'saved', label: 'Saved', shortcut: '6', tone: 'voice' },
]);

/** `counterphase serve` has more sources than the demo. These appear once there is something in them. */
export const ALL_SECTIONS = Object.freeze([
  ...SECTIONS,
  { id: 'video', label: 'Videos', shortcut: '7', tone: 'mail' },
  { id: 'social', label: 'Social', shortcut: '8', tone: 'today' },
  { id: 'event', label: 'Calendar', shortcut: '9', tone: 'voice' },
  { id: 'progress', label: 'Projects', shortcut: '0', tone: 'voice' },
]);

export const SECTIONS_BY_ID = Object.freeze(
  Object.fromEntries(ALL_SECTIONS.map((sec) => [sec.id, sec])),
);

export const OPTIONAL_SECTION_IDS = ['mail', 'event', 'podcast', 'video', 'social', 'progress'];

export function hasContent(items, sectionId) {
  return !OPTIONAL_SECTION_IDS.includes(sectionId) || items.some((item) => item.kind === sectionId);
}

export function sectionTone(section) {
  const found = ALL_SECTIONS.find((s) => s.id === section);
  return found ? found.tone : 'today';
}

export function resolveVisibleSections(sectionIds, allowedSectionIds = DEFAULT_SECTION_IDS) {
  const safeIds = normalizeSavedSectionIds(sectionIds, allowedSectionIds);
  return safeIds.map((id, idx) => ({
    ...SECTIONS_BY_ID[id],
    shortcut: String(idx + 1),
  }));
}
