/**
 * Why something was not on an edition of the front page. Kept when the edition is chosen, so that the answer is about
 * that moment and not about today. Only ids and numbers. They live in the record of the daily check, so they go with it.
 */
import { checkId } from './daily-check.mjs';

const MAX_EDITIONS_PER_DAY = 8;
const MAX_ENTRIES = 300;

/** The numbers are stored. Add new ones at the end. */
export const REASONS = Object.freeze({ chosen: 0, old: 1, source: 2, topic: 3, limit: 4, lowered: 5, sameEvent: 6, notRead: 7, newThing: 8, creator: 9, subject: 10 });

/**
 * @typedef {[place: number, reason: number, score: number, learnt: number, hours: number, extra: number, lead?: string]} LeftOut
 *   `place` counts from 1 by points. `score` is what the AI gave, or the neutral score. `learnt` is what learning added,
 *   `hours` the age, and `extra` the rest, such as points for a topic that was asked for
 * @typedef {{ id: string, at: number, limits: [items: number, perSource: number, perTopic: number], entries: Record<string, LeftOut> }} Edition
 */

/**
 * @param {Record<string, import('./daily-check.mjs').Check>} checks   Changed in place
 * @param {Edition} edition
 */
export function keepEdition(checks, edition) {
  const check = (checks[checkId(edition.at)] ||= { at: edition.at });
  const entries = Object.fromEntries(Object.entries(edition.entries).slice(0, MAX_ENTRIES));
  check.editions = [...(check.editions || []), { ...edition, entries }].slice(-MAX_EDITIONS_PER_DAY);
}

/** Newest first. @param {Record<string, import('./daily-check.mjs').Check>} checks @returns {Edition[]} */
export const listEditions = (checks) => Object.values(checks).flatMap(({ editions = [] }) => editions).sort((a, b) => b.at - a.at);

/**
 * One plain sentence about an item of an edition.
 * @param {Edition} edition
 * @param {string} id
 * @param {(id: string) => { title: string, source: string, topic?: string } | null} describe   Names as they are now
 */
export function explain({ limits: [items, perSource, perTopic], entries }, id, describe) {
  const [place, reason, , , hours, , lead] = entries[id];
  const { source = 'this source', topic } = describe(id) || {};
  const age = hours < 48 ? `${Math.max(1, Math.round(hours))} ${Math.round(hours) <= 1 ? 'hour' : 'hours'}` : `${Math.round(hours / 24)} days`;
  const count = (number, name) => `${number} ${number === 1 ? 'item' : 'items'} ${name}`;
  switch (reason) {
    case REASONS.chosen: return 'It was on your page.';
    case REASONS.old: return `It was ${age} old, and newer items took the ${items} places.`;
    case REASONS.source: return `The page already had ${count(perSource, `from ${source}`)}, the most that one source could have.`;
    case REASONS.topic: return `The page already had ${count(perTopic, topic ? `about ${topic}` : 'about the same topic')}, the most that one topic could have.`;
    case REASONS.newThing: return 'It made room for something new. Two places are kept for what Counterphase knows nothing about yet.';
    case REASONS.creator: return 'The page already had several items by the same person.';
    case REASONS.subject: return 'The page already had several items about the same subject.';
    case REASONS.lowered: return 'You had asked for less of this.';
    case REASONS.sameEvent: {
      const title = describe(lead)?.title;
      const other = title ? `“${title}”` : 'another item';
      const isShown = !entries[lead] || entries[lead][1] === REASONS.chosen;
      return isShown ? `The page had another report of the same event: ${other}.` : `It was taken together with another report of the same event, ${other}. ${explain({ limits: [items, perSource, perTopic], entries }, lead, describe)}`;
    }
    case REASONS.notRead: return `No AI had read it yet, so nothing said that it was important. It stood at place ${place}, and the page has ${items}.`;
    default: return `Other items had more points. It stood at place ${place}, and the page has ${items}.`;
  }
}
