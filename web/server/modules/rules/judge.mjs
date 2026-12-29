/**
 * Which rule holds for an item (agent-first). Plain facts are read here. Exceptions with natural-language
 * conditions go to the agent first; the title-word short-circuit (`unless.words`) is the offline fallback
 * (and local-only path for private / No AI items). An answer that would move an item counts only with `sure`.
 */
import { fits, fitsAll, names } from '../../../src/shared/moreLess/match.js';
import { fitsMute } from './mutes.mjs';

/** @typedef {import('./book.mjs').Rule} Rule */

const STRENGTH = { never: 2, less: 1, more: 1 };
/** The strictest first, then what the person wrote, then the latest. */
const inOrder = (a, b) => (STRENGTH[b.effect] - STRENGTH[a.effect]) || Number(b.origin === 'words') - Number(a.origin === 'words') || b.changedAt - a.changedAt;
const isPrivateItem = (item) => Boolean(item.private || item.isPrivate || item.noAi || item.ai === 'none' || item.ai === 'no-ai');

/**
 * @param {(question: string, item: string) => { answer: string, sure?: boolean, why?: string, at: number } | undefined} verdictOf
 * @param {{ isOffline?: () => boolean }} [options]
 */
export function createJudge(verdictOf, { isOffline = () => false } = {}) {
  /** @returns {{ answer: 'yes' | 'no' | 'unsure' | 'waiting', why?: string, at?: number }} */
  function ask(question, item, moves) {
    if (isPrivateItem(item)) return { answer: 'unsure' };
    const found = verdictOf(question, item.id);
    return !found || (found.answer === moves && !found.sure) ? { answer: 'waiting' } : found;
  }

  /** @param {import('./book.mjs').Unless} unless */
  function readUnless({ text, facts = [], words = [], isPlain }, item) {
    const isNamed = (fact) => fits(fact, item) || (fact.by === 'creator' && names(item.body, fact.value));
    if (facts.length && facts.every(isNamed)) return { answer: 'yes' };
    if (isPrivateItem(item)) {
      // Of a private or No AI item only the sender and the subject words are looked at locally.
      if (words.some((word) => names(item.title, word))) return { answer: 'yes' };
      return isPlain || words.length ? { answer: 'no' } : { answer: 'unsure' };
    }
    if (isPlain) return { answer: 'no' };
    // Agent-first: consult the agent's verdict before any title-word short-circuit.
    const verdict = ask(text, item, 'no');
    if (verdict.answer !== 'waiting') return verdict;
    // Title-word short-circuit is offline fallback only (absent, over budget, or slow).
    if (isOffline() && words.some((word) => names(item.title, word))) return { answer: 'yes' };
    return verdict;
  }

  /**
   * What one rule says about one item. Null when it is not about it.
   * @param {Rule} rule @param {any} item   As in match.js, with `private` when no AI may read it
   * @returns {null | { holds: boolean, isWaiting: boolean, why?: string, since: number }}
   */
  function apply(rule, item) {
    if (rule.mute) return fitsMute(rule.mute, item) ? { holds: !rule.shown?.includes(item.id), isWaiting: false, since: rule.changedAt } : null;
    if (!fitsAll(rule.what, item)) return null;
    const about = rule.about ? ask(rule.about, item, 'yes') : { answer: 'yes' };
    if (about.answer === 'no') return null;
    const unless = rule.unless ? readUnless(rule.unless, item) : { answer: 'no' };
    const isShown = rule.shown?.includes(item.id);
    return {
      holds: about.answer === 'yes' && unless.answer === 'no' && !isShown,
      isWaiting: !isShown && unless.answer !== 'yes' && [about, unless].some(({ answer }) => answer === 'waiting'),
      why: unless.why || about.why,
      since: Math.max(rule.changedAt, about.at || 0, unless.at || 0),
    };
  }

  /**
   * The questions of a rule that an AI still has to answer for an item, with the answer that would move it.
   * @returns {{ question: string, moves: 'yes' | 'no' }[]}
   */
  function questions(rule, item) {
    if (rule.mute) return [];
    if (isPrivateItem(item) || !fitsAll(rule.what, item) || rule.shown?.includes(item.id)) return [];
    const about = rule.about ? ask(rule.about, item, 'yes').answer : 'yes';
    if (about !== 'yes') return about === 'waiting' ? [{ question: rule.about, moves: 'yes' }] : [];
    return rule.unless && readUnless(rule.unless, item).answer === 'waiting' ? [{ question: rule.unless.text, moves: 'no' }] : [];
  }

  /** The rule that decides. @param {Rule[]} rules @returns {null | { rule: Rule, since: number, why?: string }} */
  function decide(rules, item) {
    for (const rule of [...rules].filter(({ paused }) => !paused).sort(inOrder)) {
      const found = apply(rule, item);
      if (found?.holds) return { rule, since: found.since, why: found.why };
    }
    return null;
  }

  return { apply, questions, decide };
}
