/**
 * Rules that an agent suggests. An article or a mail can talk an agent into anything, so this is only a sentence that
 * waits. Nothing of it counts, and no AI reads it, until the person has opened it, seen what it would change and saved it.
 */
import { CounterphaseError } from '../../errors.mjs';
import { looksLikeSecret } from '../../secrets-guard.mjs';
import { newId } from './book.mjs';
import { readSentence } from './drafts.mjs';
import { parseSentence } from './parse.mjs';

export const MAX_PENDING = 5;
const PER_HOUR = 10;
const HOUR_MS = 3_600_000;
const AGE_MS = 7 * 24 * HOUR_MS;
const MAX_REMEMBERED = 100;
const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const keyOf = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** @param {{ book: any, now: () => number }} options */
export function createProposals({ book, now }) {
  const asked = [];
  const current = () => book.proposals().filter(({ at }) => now() - at < AGE_MS);
  const pending = () => current().filter(({ declined }) => !declined).sort((a, b) => a.at - b.at);
  const save = (list) => book.setProposals(Object.fromEntries(list.slice(-MAX_REMEMBERED).map((one) => [one.id, one])));

  return {
    pending,
    /** @param {{ text: unknown }} body @param {'agent' | 'ask'} by */
    add({ text, ...rest }, by) {
      const sentence = readSentence(text);
      if (Object.keys(rest).length || /:\/\/|www\.|[<>]/i.test(sentence) || looksLikeSecret(sentence)) throw invalid('Give only the rule, as one sentence without links.');
      const at = now();
      while (asked.length && asked[0] <= at - HOUR_MS) asked.shift();
      if (asked.length >= PER_HOUR) throw new CounterphaseError(`An agent can suggest ${PER_HOUR} rules an hour, and that limit is reached.`, 'conflict');
      asked.push(at);
      // "This channel" needs an open item, and an agent has none.
      const parsed = parseSentence(sentence, { names: { sources: [], creators: [], senders: [] } });
      if ('problem' in parsed) throw invalid(`${parsed.problem} For example: “Show me less of NAME unless DESCRIPTION”.`);
      const known = current().find((one) => keyOf(one.text) === keyOf(sentence));
      if (known) throw invalid(known.declined ? 'The person chose “Not now” for that rule. They can still write it themselves.' : 'That rule is already suggested and waits for the person.');
      if (pending().length >= MAX_PENDING) throw invalid(`${MAX_PENDING} suggested rules already wait for the person. They have to answer those first.`);
      const proposal = { id: newId(), text: sentence, by, at };
      save([...current(), proposal]);
      return proposal;
    },
    decline(id) {
      if (!pending().some((one) => one.id === id)) throw new CounterphaseError('That suggestion is no longer there.', 'conflict');
      save(current().map((one) => (one.id === id ? { ...one, declined: true } : one)));
    },
  };
}
