/** What "show less of this" covers. Used for the order of the list and for the choice of the front page. */
import { matchItemAgainstInterests } from '../../../src/state/interests.js';

/** Public content only. Wanting less of a topic must never push down a personal message. */
const LOWERED_KINDS = ['reading', 'podcast', 'video', 'social'];

/**
 * The topic that pushes this item down, or undefined.
 * @param {any} item      As the browser shows it
 * @param {string[]} less
 */
export function loweredBy(item, less) {
  if (!less.length || !LOWERED_KINDS.includes(item.kind) || item.pinned || item.briefDay) return undefined;
  return less.find((topic) => mentions(item, topic));
}

/** A passing mention in a long text does not make an item about that topic. */
function mentions({ title, gist, chips, sourceLabel, author }, topic) {
  return matchItemAgainstInterests({ title, gist, chips, sourceLabel, author }, [topic]) !== null;
}
