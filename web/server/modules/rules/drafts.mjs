/** From a sentence to a rule that the person has seen: what it means, and which recent items it would have changed. */
import { describeRule, describeWhat } from '../../../src/shared/moreLess/match.js';
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import { newId } from './book.mjs';
import { collectNames, isAboutMail, isTooWide, MAX_SENTENCE, parseRuleAgentFirst } from './parse.mjs';

const RECENT_MS = 14 * 86_400_000;
const MAX_DRAFTS = 20;
const MAX_SHOWN = 6;
const MAX_WORDS = 12;
const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/** @param {unknown} value */
export function readSentence(value) {
  const text = typeof value === 'string' && value.length <= MAX_SENTENCE * 2 ? cleanLine(value, MAX_SENTENCE + 1) : '';
  if (!text || text.length > MAX_SENTENCE) throw invalid(`Write one sentence of at most ${MAX_SENTENCE} characters.`);
  return text;
}

function readWords(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_WORDS || !value.every((word) => typeof word === 'string' && word.length <= 60)) throw invalid(`Give at most ${MAX_WORDS} short words.`);
  return [...new Set(value.map((word) => cleanLine(word, 60)).filter((word) => /[\p{L}\p{N}]/u.test(word)))];
}

/** @param {{ book: any, judge: any, items: any, verdicts: any, askAi: Function, now: () => number, getAgentFirst?: () => any }} options */
export function createDrafts({ book, judge, items, verdicts, askAi, now, getAgentFirst }) {
  /** @type {Map<string, { rule: import('./book.mjs').Rule, proposal?: string, fallback?: any }>} */
  const drafts = new Map();

  async function read(text, known) {
    const privateNames = await items.privateNames();
    return parseRuleAgentFirst(text, known, {
      askAi,
      agentFirst: getAgentFirst?.(),
      privateNames,
    });
  }

  function preview(rule, all) {
    const recent = all.filter((item) => now() - item.publishedAt < RECENT_MS).sort((a, b) => b.publishedAt - a.publishedAt);
    const found = recent.map((item) => ({ item, says: judge.apply(rule, item) })).filter(({ says }) => says);
    const show = (list) => ({ count: list.length, items: list.slice(0, MAX_SHOWN).map(({ item, says }) => ({ id: item.id, title: item.title, source: item.sourceLabel, kind: item.kind, when: item.timestampLabel, ...(says.why ? { why: says.why } : {}) })) });
    const stays = found.filter(({ says }) => !says.holds && !says.isWaiting);
    return { changed: show(found.filter(({ says }) => says.holds)), stays: show(stays), waiting: found.filter(({ says }) => says.isWaiting).length };
  }

  function view(id, { rule, proposal, fallback }, all) {
    const isMail = isAboutMail(rule);
    // Only the sender and the subject of a private mail are looked at.
    const hasPrivate = isMail && all.some((item) => item.kind === 'mail' && item.private);
    return {
      id, text: rule.text, effect: rule.effect, what: describeWhat(rule), label: describeRule(rule), ...(rule.unless ? { unless: rule.unless.text, words: rule.unless.words || [] } : {}),
      ...(book.rule(rule.id) ? { rule: rule.id } : {}), ...(proposal ? { proposal } : {}),
      ...(hasPrivate ? { isPrivateMail: true, ...(rule.about || (rule.unless && !rule.unless.isPlain) ? { needsWords: true } : {}) } : {}),
      ...(fallback ? { fallback } : {}),
      preview: preview(rule, all),
    };
  }

  const get = (id) => {
    const draft = drafts.get(id);
    if (!draft) throw new CounterphaseError('That draft is no longer here. Write the sentence again.', 'conflict');
    return draft;
  };

  return {
    /**
     * @param {{ text: string, item?: string, rule?: string, proposal?: string, words?: string[] }} input   `item` is the open one, for
     *   "this channel". `rule` is the one that is edited
     */
    async make({ text, item: open, rule: ruleId, proposal, words }) {
      const all = await items.all();
      const known = { names: collectNames(all), item: all.find(({ id }) => id === open) };
      const sentence = readSentence(proposal === undefined ? text : book.proposals().find(({ id }) => id === proposal)?.text);
      const before = ruleId === undefined ? null : book.rule(ruleId);
      if (ruleId !== undefined && !before) throw new CounterphaseError('That rule is no longer there.', 'conflict');
      const { parsed, text: understood, fallback } = await read(sentence, known);
      if ('problem' in parsed) throw invalid(parsed.problem);
      const at = now();
      const given = readWords(words);
      const { unless, ...main } = parsed;
      const rule = {
        id: before?.id ?? newId(), at: before?.at ?? at, changedAt: at, origin: /** @type {const} */ ('words'), ...main, text: understood,
        ...(unless ? { unless: { ...unless, ...(given.length ? { words: given } : {}) } } : {}),
        ...(proposal === undefined ? {} : { proposed: /** @type {const} */ (true) }),
      };
      if (isTooWide(rule, all)) throw invalid('That would be about everything you have. Say a source, a sender, a topic or a kind of item.');
      const id = newId();
      drafts.set(id, { rule, proposal, fallback });
      if (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value);
      return view(id, { rule, proposal, fallback }, all);
    },

    /** The same, after an AI has read the newest of those that it has to judge. */
    async look(id) {
      const draft = get(id);
      const all = await items.all();
      let problem;
      const recent = all.filter((item) => now() - item.publishedAt < RECENT_MS).sort((a, b) => b.publishedAt - a.publishedAt);
      await verdicts.askNow(draft.rule, recent).catch((err) => { problem = err.kind ? err.message : 'The AI could not look at these now.'; });
      return { ...view(id, draft, all), ...(problem ? { problem } : {}) };
    },

    save(id) {
      const { rule, proposal } = get(id);
      const isNew = !book.rule(rule.id);
      const rest = Object.fromEntries(book.proposals().filter((one) => one.id !== proposal).map((one) => [one.id, one]));
      const change = book.change(`${isNew ? 'New rule' : 'Changed a rule'}: ${describeRule(rule)}`, { [rule.id]: rule }, { proposals: rest, row: { label: isNew ? 'Made a rule' : 'Changed a rule' } });
      drafts.delete(id);
      return { change, rule: rule.id };
    },
    forgetAll: () => drafts.clear(),
  };
}
