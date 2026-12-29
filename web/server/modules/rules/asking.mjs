/**
 * How an AI is asked about items. An item may only be moved when the AI is sure, so whatever would move it is asked a second
 * time in other words. A model that runs at home is often small: it gets one item at a time, which costs nothing there.
 */
import { JUDGE, SURE, SURE_SMALL } from './questions.mjs';

/** How many items fit in one question, for an AI that is not small. */
const FIRST_AT_ONCE = 8;
const SURE_AT_ONCE = 20;

const idsOf = (items) => [...new Set(items.map(({ id }) => id))];

/** @param {Function} askAi   As `askAi` of the ModuleContext */
export function createAsking(askAi) {
  /**
   * Asks about all of `list`, with as many calls as this AI needs.
   * @template T, R
   * @param {T[]} list
   * @param {(ai: { staysLocal: boolean }) => { size: number, request: (part: T[]) => any, read: (text: string, part: T[]) => R[] }} how
   * @param {R} unclear   For what it did not answer in a way that can be used. It may have been paid for, so it is not asked again
   */
  async function askAll(list, how, unclear, options) {
    const found = [];
    while (found.length < list.length) {
      let part = [];
      let read;
      let isSmall = false;
      // Another AI can take over when the first one is at its limit, so the question is made for the one that gets it.
      const prepare = (ai) => {
        const asked = how(ai);
        part = list.slice(found.length, found.length + asked.size);
        ({ read } = asked);
        isSmall = ai.staysLocal;
        return asked.request(part);
      };
      try {
        const { text, by } = await askAi('judge', prepare, options);
        found.push(...read(text, part).map((result) => ({ result: result ?? unclear, by, isSmall })));
      } catch (err) {
        if (err.kind !== 'unusable') throw err;
        found.push(...part.map(() => ({ result: unclear, by: 'AI', isSmall })));
      }
    }
    return found;
  }

  return {
    /** @returns {Promise<{ answer: 'yes' | 'no' | 'unsure', why?: string, by: string }[]>} */
    async first(question, items, options) {
      const how = ({ staysLocal }) => ({
        size: staysLocal ? 1 : FIRST_AT_ONCE,
        request: (part) => ({ ids: idsOf(part), systemPrompt: JUDGE.systemPrompt, prompt: JUDGE.prompt(question, part), schema: JUDGE.schema }),
        read: (text, part) => JUDGE.read(text, part.length),
      });
      return (await askAll(items, how, { answer: 'unsure', why: 'The AI gave no clear answer' }, options)).map(({ result, by }) => ({ ...result, by }));
    },

    /** Whether each of these answers is certain enough to move the item. @param {import('./questions.mjs').Pair[]} pairs @returns {Promise<boolean[]>} */
    async areSure(pairs, options) {
      const sure = pairs.map(() => false);
      let left = pairs.map((pair, index) => ({ ...pair, index }));
      for (const step of SURE_SMALL) {
        const how = ({ staysLocal }) => {
          const { systemPrompt, schema } = staysLocal ? step : SURE;
          return {
            size: staysLocal ? 1 : SURE_AT_ONCE,
            request: (part) => ({ ids: idsOf(part.map(({ item }) => item)), systemPrompt, schema, prompt: staysLocal ? step.prompt(part[0]) : SURE.prompt(part) }),
            read: (text, part) => (staysLocal ? [step.read(text, part[0])] : SURE.read(text, part)),
          };
        };
        const found = await askAll(left, how, false, options);
        left.forEach(({ index }, at) => { sure[index] = found[at].result; });
        left = left.filter((_, at) => found[at].result && found[at].isSmall);
      }
      return sure;
    },
  };
}
