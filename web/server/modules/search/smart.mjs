/**
 * The help of an AI, for a question that describes something. It names other words for what is looked for, those are looked
 * up here, and it then says which of at most 24 matches is meant, and why. What it gets comes only through the agents' door.
 *
 * Notes, reminders, highlights and older mail never go to an AI. With the other words they can still be found here, and
 * then the reason is the word itself. Private things are not among them: those stay among the ordinary matches.
 */
import { filterOf, fitsFilters, readAsk } from '../../../src/shared/find/ask.js';
import { indexOf, rank } from '../../../src/shared/find/engine.js';
import { compare, wordsIn } from '../../../src/shared/find/words.js';
import { AiError } from '../ai/errors.mjs';
import { buildRankPrompt, buildWidenPrompt, RANK_PROMPT, RANK_SCHEMA, readPicks, readWidened, WIDEN_PROMPT, WIDEN_SCHEMA } from './prompts.mjs';

export const MAX_MATCHES = 24;
const MAX_OWN = 3;
const OWN_KINDS = ['note', 'reminder', 'highlight'];
const MAX_REMEMBERED = 30;
/** What a word of the AI says, beside one of the person. */
const OTHER_WORD = 0.55;
/** What the person remembers of the kind, the time or the source can be wrong, so it counts and does not decide. */
const MISFIT = 0.45;

/** @param {import('../../../src/shared/find/ask.js').Ask} ask @param {string[]} other   Words of the AI, some with a space in them */
function wordsFor(ask, other) {
  const own = new Set(ask.words.map(({ word }) => word));
  const more = [...new Set(other.flatMap((word) => wordsIn(word)))].filter((word) => word.length > 1 && !own.has(word) && !ask.plain.includes(word));
  return [...ask.words.map(({ word }) => ({ word })), ...more.map((word) => ({ word, share: OTHER_WORD }))];
}

/**
 * The matches for the AI to choose from: first by the words, and then what has none of them and still is of the kind, the
 * time or the use that the person remembers.
 * @param {{ ask: import('../../../src/shared/find/ask.js').Ask, other: string[], indexes: any[], read: (id: string) => any, ids: Iterable<string>, kind?: string }} options
 */
export function pickMatches({ ask, other, indexes, read, ids, kind = '' }) {
  const isKind = (entry) => !kind || Boolean(filterOf(ask, 'kind')) || entry.kind === kind;
  const list = [];
  for (const [id, { score }] of rank(indexes, wordsFor(ask, other))) {
    const entry = read(id);
    if (entry) list.push({ entry, value: score * (fitsFilters(ask, entry) ? 1 : MISFIT) * (isKind(entry) ? 1 : MISFIT) });
  }
  const best = list.sort((a, b) => b.value - a.value || b.entry.at - a.entry.at).slice(0, MAX_MATCHES).map(({ entry }) => entry);
  if (best.length === MAX_MATCHES || !(kind || ask.filters.length)) return best;
  const known = new Set(best.map(({ id }) => id));
  const timeOf = ({ usedAt = 0, at }) => Math.max(usedAt, at);
  const others = [...ids].filter((id) => !known.has(id)).map(read).filter((entry) => entry && fitsFilters(ask, entry) && isKind(entry)).sort((a, b) => timeOf(b) - timeOf(a));
  return [...best, ...others.slice(0, MAX_MATCHES - best.length)];
}

/** @param {import('../../contract.mjs').ModuleContext & { ordinary: ReturnType<typeof import('./ordinary.mjs').createOrdinary> }} ctx */
export function createSmart({ doors, listView, askAi, now, ordinary }) {
  const door = doors.agents;
  /** What the AI answered to the same question before. Only words, or ids that go through the door again. */
  const widened = new Map();
  const ranked = new Map();
  function remember(all, key, value) {
    all.set(key, value);
    if (all.size > MAX_REMEMBERED) all.delete(all.keys().next().value);
    return value;
  }

  async function widen(ask, signal) {
    const key = `${new Date(now()).toDateString()} ${ask.text.toLowerCase()}`;
    if (widened.has(key)) return widened.get(key);
    const { text } = await askAi('search', { ids: [], systemPrompt: WIDEN_PROMPT, schema: WIDEN_SCHEMA, prompt: buildWidenPrompt([ask.text], now()), signal }, { isAsked: true });
    return remember(widened, key, readWidened(text)[0]);
  }

  /** Feed items, mail and events that an AI may know of, with what the list says about them. */
  async function openShared() {
    const lines = new Map((await listView(door)).map(({ id, gist = '', chips = [] }) => [id, `${chips.map(({ label }) => label).join(' ')} ${gist}`.trim()]));
    const all = door.listAll();
    const isShared = ({ kind }) => kind !== 'note';
    const gone = [...all.values()].filter(({ isHere }) => !isHere);
    const sources = new Map([...all.values()].map(({ id, source }) => [id, source]));
    const byName = indexOf([...new Set(sources.values())].filter(Boolean).map((name) => ({ id: name, author: name })));
    return {
      ids: all.keys(),
      read(id) {
        const entry = all.get(id);
        return entry && isShared(entry) ? { ...entry, text: lines.get(id) || entry.summary || '' } : null;
      },
      indexes: [
        door.words, indexOf([...lines].map(([id, text]) => ({ id, text }))), indexOf(gone.map(({ id, title, author, source, summary }) => ({ id, title, author: `${author} ${source}`, text: summary }))),
        { size: 0, lookup(word, isLast) {
          const names = byName.lookup(word, isLast);
          return new Map(names.size ? [...sources].filter(([, name]) => names.has(name)).map(([id, name]) => [id, names.get(name)]) : []);
        } },
      ],
    };
  }

  /** What stays on this computer, found with the words of the AI: two of them anywhere, or one in the title. */
  function findOwn(ask, other, zone) {
    const place = ordinary.open(zone);
    const shared = door.listAll();
    const isOwn = (entry) => entry && (entry.kind === 'note' || !shared.has(entry.id)) && !(entry.account && !door.seesSource(entry.account)) && fitsFilters(ask, entry) && !place.isPrivate(entry);
    const typed = new Set(ask.words.map(({ word }) => word));
    const hits = new Map();
    for (const { word, share = 1 } of wordsFor(ask, other)) {
      const ids = rank(place.indexes, [{ word }]);
      for (const [id, { score }] of ids) {
        const { words = [], value = 0 } = hits.get(id) || {};
        // “Map” and “maps” are one word.
        hits.set(id, { words: words.some((one) => ['form', 'start'].includes(compare(one, word)) || compare(word, one) === 'start') ? words : [...words, word], value: value + score * share });
      }
    }
    // With the person's own words alone it is already among the ordinary matches.
    const isTelling = ({ entry, words }) => words.some((word) => !typed.has(word)) && (words.length > 1 || wordsIn(entry.title).some((one) => words[0].length > 3 && ['exact', 'form'].includes(compare(words[0], one))));
    const list = [...hits].map(([id, hit]) => ({ ...hit, entry: place.read(id) })).filter(({ entry, ...hit }) => isOwn(entry) && isTelling({ entry, ...hit })).sort((a, b) => b.value - a.value);
    const best = new Set(ordinary.once(list.map(({ entry }) => entry)).slice(0, MAX_OWN));
    return list.filter(({ entry }) => best.has(entry)).map(({ entry, words }) => ({ entry, words: words.slice(0, 2) }));
  }

  /**
   * @param {{ query: string, off?: any[], zone?: string, signal: AbortSignal }} question
   * @returns {Promise<{ picks: { entry: any, why?: string, words?: string[] }[], by: string }>}
   */
  async function help({ query, off = [], zone, signal }) {
    const ask = readAsk(query, { now: now(), off, isName: ordinary.open(zone).isName });
    if (!ask.words.length) return { picks: [], by: '' };
    const { words, kind } = await widen(ask, signal);
    if (signal.aborted) throw new AiError('stopped', 'You stopped it.');
    const own = findOwn(ask, words, zone);
    // An AI never gets one of these, so there is nothing for it to choose from.
    if (OWN_KINDS.includes(filterOf(ask, 'kind'))) return { picks: own, by: '' };
    const shared = await openShared();
    const matches = pickMatches({ ask, other: words, ...shared, kind: off.includes('kind') ? '' : kind });
    if (!matches.length) return { picks: own, by: '' };
    const questions = [{ question: ask.text, matches }];
    const key = JSON.stringify([ask.text.toLowerCase(), matches.map(({ id }) => id)]);
    const answer = ranked.get(key) || await askAi('search', { ids: matches.map(({ id }) => id), systemPrompt: RANK_PROMPT, schema: RANK_SCHEMA, prompt: buildRankPrompt(questions, now()), signal }, { isAsked: true });
    const picks = readPicks(answer.text, questions, now())[0];
    if (signal.aborted) throw new AiError('stopped', 'You stopped it.');
    remember(ranked, key, answer);
    // Something can have become private while the AI was thinking.
    const chosen = picks.filter(({ match }) => door.listAll().has(match.id)).map(({ match, why }) => ({ entry: match, why }));
    // Beside something that the AI chose, one word says little, so that is there once and last.
    const single = own.filter(({ words: hits }) => hits.length === 1).slice(0, chosen.length ? 1 : MAX_OWN);
    return { picks: [...chosen, ...own.filter(({ words: hits }) => hits.length > 1), ...single], by: answer.by };
  }

  return {
    help,
    /** What an AI said about things can be about one that is now private or gone. */
    forget() {
      widened.clear();
      ranked.clear();
    },
  };
}
