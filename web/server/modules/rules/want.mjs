/** "Less of this" on a line of “Your algorithm”: a rule from plain facts, as if the person had clicked it on an item. */
import { describeRule } from '../../../src/shared/moreLess/match.js';
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import { newId } from './book.mjs';

const MAX_CHARS = 2000;
const FACTS = ['source', 'creator', 'topic'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** @param {unknown} value @returns {import('../../../src/shared/moreLess/match.js').Fact[]} */
function readFacts(value) {
  const isText = (text) => typeof text === 'string' && text.trim() !== '' && text.length <= MAX_CHARS;
  const isFact = (fact) => fact && typeof fact === 'object' && FACTS.includes(fact.by) && isText(fact.value) && (fact.by !== 'source' || isText(fact.label));
  if (!Array.isArray(value) || !value.length || value.length > FACTS.length || !value.every(isFact) || new Set(value.map(({ by }) => by)).size !== value.length) {
    throw new CounterphaseError('That request is not valid.', 'invalid_request');
  }
  return value.map(({ by, value: text, label }) => (by === 'source' ? { by, value: text, label: cleanLine(label, 100) } : { by, value: cleanLine(text, 100) }));
}

/** @param {{ book: any, now: () => number }} known @param {{ what?: unknown }} body */
export function want({ book, now }, { what }) {
  const facts = readFacts(what);
  const at = now();
  const known = book.rules().filter((rule) => !rule.about && !rule.unless && same(rule.what, facts));
  const joined = known.find(({ effect }) => effect === 'less');
  const rule = joined ? { ...joined, paused: undefined, changedAt: at } : { id: newId(), at, changedAt: at, origin: /** @type {const} */ ('click'), effect: /** @type {const} */ ('less'), what: facts };
  // The latest wish wins, so the opposite one goes.
  const opposite = known.filter(({ effect }) => effect === 'more').map(({ id }) => [id, null]);
  const label = describeRule(rule);
  return { label, change: book.change(label, { ...Object.fromEntries(opposite), [rule.id]: rule }, { row: { label: 'Asked for', title: label } }) };
}
