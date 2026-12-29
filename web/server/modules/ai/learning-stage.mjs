/**
 * How well Counterphase knows a new person, for the small row in Glance. It counts what they really did, never days.
 * Only numbers leave this file: no sender, subject or source. Nothing of it is sent to a model.
 */
const DAY_MS = 86_400_000;

/** From this many useful signals: getting better, knows your main interests, knows you well. */
export const STAGE_FROM = Object.freeze([15, 60, 150]);
/** So that clearing the backlog of one sender does not fill the meter. */
export const MOST_PER_SENDER = 5;
/** The row is for new people: it goes this long after the last stage was reached. */
export const STAYS_MS = 14 * DAY_MS;

const LAST_STAGE = STAGE_FROM.length + 1;
/** What says something about taste. A glance, an opened item, one left at once or an unpinned one does not count,
 * and neither does one passed over: asking for the next page would add a whole page at once. */
const USEFUL = new Set(['mattered', 'pinned', 'addedToBrief', 'saved', 'finished', 'read', 'later', 'dismissed']);
/** Mail is counted by sender, from its own records. Events and notes teach no taste. */
const NOT_FEED = /^(?:mail|calendar|note):/i;

/** @param {number} count @returns {1 | 2 | 3 | 4} */
export const stageOf = (count) => /** @type {1 | 2 | 3 | 4} */ (1 + STAGE_FROM.filter((from) => count >= from).length);

/** One item counts once. @param {Record<string, import('./learning.mjs').Signal>} [signals] */
export const countFeedSignals = (signals = {}) =>
  Object.values(signals).filter(({ did, feedback, sourceKey }) => (USEFUL.has(did) || Boolean(feedback)) && !NOT_FEED.test(String(sourceKey || ''))).length;

/** @param {Record<string, { sender: string }>[]} groups   Records of the Mail feature, by mail */
export function countMailSignals(groups) {
  const bySender = new Map();
  for (const group of groups) for (const { sender } of Object.values(group)) bySender.set(sender, (bySender.get(sender) || 0) + 1);
  return [...bySender.values()].reduce((sum, count) => sum + Math.min(count, MOST_PER_SENDER), 0);
}

/**
 * For the person's status. `data.learningRow` is what is remembered: { reachedAt?, closed?, asked? }.
 * @param {import('./index.mjs').Desk} desk @param {boolean} hasAi
 * @returns {{ stage: 1 | 2 | 3 | 4, count: number, hidden: boolean, asked?: true }}
 */
export function learningStage(desk, hasAi) {
  const { data, now, learning } = desk;
  const count = countFeedSignals(data.signals) + (Number(desk.mailLearningCount?.()) || 0);
  const stage = stageOf(count);
  // While nothing is recorded, the row would promise something that is not true.
  const isActive = hasAi && !learning.isLearningOff() && !learning.isLearningPaused();
  if (isActive && stage === LAST_STAGE && !data.learningRow?.reachedAt) {
    data.learningRow = { ...data.learningRow, reachedAt: now() };
    desk.saved?.saveSoon();
  }
  const { reachedAt, closed, asked } = data.learningRow || {};
  const isOver = Boolean(closed) || (Boolean(reachedAt) && now() - reachedAt >= STAYS_MS);
  return { stage, count, hidden: !isActive || isOver, ...(asked ? { asked: true } : {}) };
}
