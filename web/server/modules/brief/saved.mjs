/** What the person chose for the Brief and the side panel. The same in every browser. */
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import { readBonsai } from './bonsai.mjs';
import { defaultTicks, OCCASIONS, regionOf } from '../../../src/shared/occasions.js';
import { readPlace } from './weather.mjs';

const FORMAT = 'counterphase-brief-1';
const GREETINGS = ['warm', 'plain', 'off'];
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const GS_STEPS = ['task', 'reminder', 'projects', 'shape', 'journal'];
const CHOICES = { name: '', greeting: 'warm', seasonal: true, days: null, ownDays: [], birthday: '', panel: null, parts: null, feedGrouping: 'groups', place: null, unit: 'c', weatherColour: true, clocks: [], countdowns: [], tree: null, gettingStartedHidden: false, gettingStartedDismissed: [] };
const START = { ...CHOICES, bonsai: null, recent: [], seenAt: 0, shown: null, runs: null, missed: null, editionFeedback: null };
/** How often the person said this about a paragraph of an edition. Counts alone: never which words, items or edition. */
const EDITION_FEEDBACK = ['useful', 'tooLong', 'wrong'];
const readCounts = (value) => Object.fromEntries(EDITION_FEEDBACK.map((name) => [name, Number.isSafeInteger(value?.[name]) && value[name] > 0 ? value[name] : 0]));

/** Every entry must be right. @param {(value: any) => any} read */
const listOf = (max, read) => (value) => {
  const list = Array.isArray(value) && value.length <= max ? value.map(read) : [null];
  return list.includes(null) ? null : list;
};
const nameOf = (value) => (typeof value === 'string' ? cleanLine(value, 40) : '') || null;

/** The page knows the sections. The order also keeps the name of one that this version does not have. */
const sectionName = (value) => (typeof value === 'string' && /^[a-z]{2,20}$/.test(value) ? value : null);
const sections = listOf(30, sectionName);
function readPanel(value) {
  if (value === null) return NOTHING;
  const [order, folded] = [sections(value?.order), sections(value?.folded)];
  return order && folded ? { order: [...new Set(order)], folded: [...new Set(folded)] } : null;
}

/** The parts of the page: their order, and those that the person does not want to see. */
function readParts(value) {
  if (value === null) return NOTHING;
  const [order, hidden] = [sections(value?.order), sections(value?.hidden)];
  return order && hidden ? { order: [...new Set(order)], hidden: [...new Set(hidden)] } : null;
}

function readClock(value) {
  const name = nameOf(value?.name);
  if (!name || typeof value.zone !== 'string') return null;
  try {
    return { name, zone: new Intl.DateTimeFormat('en', { timeZone: value.zone }).resolvedOptions().timeZone };
  } catch {
    return null;
  }
}

function readCountdown(value) {
  const name = nameOf(value?.name);
  const isDay = typeof value?.day === 'string' && /^\d{4}-\d\d-\d\d$/.test(value.day) && new Date(`${value.day}T00:00Z`).toJSON()?.startsWith(value.day);
  return name && isDay ? { name, day: value.day } : null;
}

/** A choice that was taken back. Null already says that a value cannot be used. */
const NOTHING = Symbol('nothing');

/** How each choice is read. Null means that it cannot be used. */
const READERS = {
  name: (value) => (typeof value === 'string' && value.length <= 60 ? cleanLine(value, 40).replace(/[{}<>]/g, '') : null),
  greeting: (value) => (GREETINGS.includes(value) ? value : null),
  seasonal: (value) => (typeof value === 'boolean' ? value : null),
  days: (value) => (Array.isArray(value) && value.every((id) => OCCASIONS.some(([known]) => known === id)) ? [...new Set(value)] : null),
  ownDays: (value) => (Array.isArray(value) && value.every((id) => OCCASIONS.some(([known]) => known === id)) ? [...new Set(value)] : null),
  birthday: (value) => (value === '' || (typeof value === 'string' && /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)) ? value : null),
  panel: readPanel,
  parts: readParts,
  feedGrouping: (value) => (['groups', 'list'].includes(value) ? value : null),
  place: (value) => (value === null ? NOTHING : readPlace(value)),
  tree: (value) => (value === null ? NOTHING : ['maple', 'juniper', 'cherry'].includes(value) ? value : null),
  unit: (value) => (['c', 'f'].includes(value) ? value : null),
  weatherColour: (value) => (typeof value === 'boolean' ? value : null),
  clocks: listOf(8, readClock),
  countdowns: listOf(8, readCountdown),
  gettingStartedHidden: (value) => (typeof value === 'boolean' ? value : null),
  gettingStartedDismissed: (value) => (Array.isArray(value) && value.every((id) => GS_STEPS.includes(id)) ? [...new Set(value)] : null),
};

/** @param {import('../../contract.mjs').ModuleContext} ctx */
export async function openSaved({ settings, onWarning }) {
  const stored = await settings.read().catch(() => null);
  const saved = { ...START, ...(stored?.format === FORMAT ? stored : {}) };
  for (const [name, read] of Object.entries(READERS)) if (read(saved[name]) === null) saved[name] = START[name];
  // Before the seasonal touches, New Year was ticked for everyone without their choosing it.
  if (stored?.seasonal === undefined && String(saved.days) === 'new-year') saved.days = null;
  // Picks made before the two were kept apart are the person's own.
  if (stored?.ownDays === undefined) saved.ownDays = saved.days ?? [];
  if (!Array.isArray(saved.recent)) saved.recent = [];
  saved.editionFeedback = readCounts(saved.editionFeedback);
  saved.bonsai = readBonsai(saved.bonsai);
  if (!saved.bonsai) saved.tree = null;
  /** What is on: what the person chose, else what their region gives. */
  const daysNow = () => saved.days ?? defaultTicks(regionOf(saved.place, Intl.DateTimeFormat().resolvedOptions().locale));
  let writing = Promise.resolve();
  const save = () => {
    const value = { format: FORMAT, ...structuredClone(saved) };
    writing = writing.then(() => settings.write(value)).catch(() => onWarning('A choice for the Brief could not be saved. Check disk space and permissions.'));
    return writing;
  };
  return {
    saved,
    /** Until the person ticks, the days follow their region. The page knows the browser's language, so it works them out again. */
    choices: () => ({
      ...Object.fromEntries(Object.keys(CHOICES).map((name) => [name, saved[name]])),
      days: daysNow(),
      daysChosen: saved.days !== null,
    }),
    save,
    /** One more of `add`, one fewer of `remove`. @param {any} body */
    async countEditionFeedback(body) {
      const { add, remove } = isRecord(body) ? body : {};
      if ((!add && !remove) || [add, remove].some((name) => name !== undefined && !EDITION_FEEDBACK.includes(name))) throw new CounterphaseError('Say what was useful, too long or wrong.', 'invalid_request');
      if (add) saved.editionFeedback[add] += 1;
      if (remove) saved.editionFeedback[remove] = Math.max(0, saved.editionFeedback[remove] - 1);
      await save();
    },
    /** @param {unknown} body   Only what changed */
    async choose(body) {
      const entries = isRecord(body) ? Object.entries(body) : [];
      const next = entries.map(([name, value]) => [name, Object.hasOwn(READERS, name) ? READERS[name](value) : null]);
      if (!next.length || next.some(([, value]) => value === null)) throw new CounterphaseError('That choice cannot be used.', 'invalid_request');
      const before = daysNow();
      Object.assign(saved, Object.fromEntries(next.map(([name, value]) => [name, value === NOTHING ? null : value])));
      // The page says which days are the person's own. Without that (an agent's card that they accepted), what was added is.
      if (Object.hasOwn(body, 'days') && !Object.hasOwn(body, 'ownDays')) saved.ownDays = [...saved.ownDays, ...saved.days.filter((id) => !before.includes(id))];
      saved.ownDays = [...new Set(saved.ownDays)].filter((id) => daysNow().includes(id));
      await save();
    },
  };
}
