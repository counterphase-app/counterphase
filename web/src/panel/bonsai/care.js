/**
 * How the tree is doing. A drink or a visit keeps it well for two days, growth counts days of care, and nothing is ever taken back:
 * after a month away the tree looks the same as after four days.
 */
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Who comes every day, early on one and late on the next, always finds it well. */
const FRESH_HOURS = 48;
const DROOPY_HOURS = 60;
const SETTLED_HOURS = 84;
/** Days of care at which a new branch comes. The last one is full grown. */
const STAGES = [0, 3, 8, 15, 24, 36, 52];

/** How long a drink takes to see. */
export const POUR_MS = 1800;

export const TREES = Object.freeze([
  { id: 'maple', name: 'Maple', about: 'Colours with the seasons' },
  { id: 'juniper', name: 'Juniper', about: 'Evergreen and windswept' },
  { id: 'cherry', name: 'Cherry', about: 'In flower, most in spring' },
]);
export const nameOf = (tree) => TREES.find(({ id }) => id === tree)?.name || TREES[0].name;

/** The hours since the last drink, or since the last visit to a tree that was well. */
const dryHours = ({ wateredAt, visitedAt = 0 }, now) => Math.max(0, now - Math.max(wateredAt, visitedAt)) / HOUR_MS;

/** 0 while fresh, up to 1 for a bit droopy. It never goes further. */
export function droopAfter(hours) {
  if (hours <= FRESH_HOURS) return 0;
  if (hours <= DROOPY_HOURS) return (0.5 * (hours - FRESH_HOURS)) / (DROOPY_HOURS - FRESH_HOURS);
  return Math.min(1, 0.5 + (0.5 * (hours - DROOPY_HOURS)) / (SETTLED_HOURS - DROOPY_HOURS));
}

export const stageOf = (tended) => STAGES.findLastIndex((days) => tended >= days);

/** The number of branches, with the way to the next one as a fraction. */
export function growthOf(tended) {
  const stage = stageOf(tended);
  return stage === STAGES.length - 1 ? stage : stage + (tended - STAGES[stage]) / (STAGES[stage + 1] - STAGES[stage]);
}

/** @param {{ wateredAt: number, visitedAt?: number, tended: number }} tree */
export const careOf = ({ wateredAt, visitedAt, tended }, now) => ({
  droop: droopAfter(dryHours({ wateredAt, visitedAt }, now)),
  growth: growthOf(tended),
  wet: Math.max(0, 1 - Math.max(0, now - wateredAt) / HOUR_MS / 4),
});

export function ago(at, now) {
  const minutes = Math.max(0, now - at) / 60_000;
  const days = Math.round((new Date(now).setHours(12, 0, 0, 0) - new Date(at).setHours(12, 0, 0, 0)) / DAY_MS);
  if (days <= 0 || minutes < 360) {
    if (minutes < 10) return 'just now';
    if (minutes < 50) return `${Math.floor(minutes / 10) * 10} minutes ago`;
    return minutes < 90 ? 'an hour ago' : `${Math.round(minutes / 60)} hours ago`;
  }
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  return days < 60 ? `${Math.floor(days / 7)} weeks ago` : 'a while ago';
}

/** What stands under the tree. It says how the tree is, never what someone did not do. */
export function lineOf({ tree, wateredAt, visitedAt }, now) {
  const hours = dryHours({ wateredAt, visitedAt }, now);
  const how = hours <= FRESH_HOURS ? nameOf(tree) : hours <= DROOPY_HOURS ? 'A little thirsty' : 'A bit droopy';
  return `${how}, last watered ${ago(wateredAt, now)}`;
}
