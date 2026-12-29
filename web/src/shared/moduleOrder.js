/** The parts of Counterphase and their sections of the page. The order of the parts is the order of the menu, and the sections follow it. */
export const SECTION_OF_MODULE = Object.freeze({ mail: 'mail', feeds: 'reading', youtube: 'video', social: 'social', podcasts: 'podcast', calendar: 'event', notes: 'note', progress: 'progress' });
export const MODULE_OF_SECTION = Object.freeze(Object.fromEntries(Object.entries(SECTION_OF_MODULE).map(([module, section]) => [section, module])));

/** Puts `next` in the places of those in `list` that `isMoving` names. The others stay where they are. */
function fill(list, isMoving, next) {
  const left = [...next];
  return list.map((entry) => (isMoving(entry) ? left.shift() : entry));
}

/** @param {string[]} sections @param {{ id: string }[]} modules */
export function sectionsInOrderOf(sections, modules) {
  const rank = new Map(modules.map(({ id }, index) => [SECTION_OF_MODULE[id], index]));
  const isMoving = (section) => rank.has(section);
  return fill(sections, isMoving, sections.filter(isMoving).sort((a, b) => rank.get(a) - rank.get(b)));
}

/** @template {{ id: string }} T @param {T[]} modules @param {string[]} sections @returns {T[]} */
export function modulesInOrderOf(modules, sections) {
  const byId = new Map(modules.map((module) => [module.id, module]));
  const next = sections.map((section) => byId.get(MODULE_OF_SECTION[section])).filter(Boolean);
  return fill(modules, (module) => next.includes(module), next);
}
