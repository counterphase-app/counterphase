/**
 * Asks an AI what only the content of an item can tell: whether an exception holds, or whether an item is what a rule
 * describes. Once per item, and only about items that agents may read. An answer that would move the item counts only when
 * a second question confirms it. Until then the item is shown.
 */
import { createAsking } from './asking.mjs';
import { canMove } from './items.mjs';
import { AiError } from '../ai/errors.mjs';

const DAY_MS = 86_400_000;
const MAX_AGE_MS = 14 * DAY_MS;
const AT_ONCE = 8;
/** A rule about everything must not use up what the person pays for. */
export const MAX_PER_DAY = 160;

/** @typedef {import('./questions.mjs').Pair} Pair */

/**
 * @param {{ book: ReturnType<typeof import('./book.mjs').openBook>, judge: ReturnType<typeof import('./judge.mjs').createJudge>,
 *   items: ReturnType<typeof import('./items.mjs').createItems>, askAi: Function, now: () => number, quietMs: number, retryMs: number,
 *   onWarning: (message: string) => void, onStatus: () => void }} options
 */
export function createVerdicts({ book, judge, items, askAi, now, quietMs, retryMs, onWarning, onStatus, getAgentFirst }) {
  const asking = createAsking(askAi);
  let timer = null;
  let running = null;
  let isAgain = false;
  let isStopped = false;
  let waiting = 0;
  /** What the person can do about it, as the AI part of Counterphase says it. */
  let away = null;
  let used = { day: 0, count: 0 };

  const usedToday = () => (used.day === Math.floor(now() / DAY_MS) ? used.count : 0);

  /** What waits for an answer, by question, newest first. @param {import('./book.mjs').Rule[]} rules @returns {Map<string, Pair[]>} */
  function collect(rules, list) {
    const found = new Map();
    for (const item of [...list].sort((a, b) => b.publishedAt - a.publishedAt)) {
      for (const { question, moves } of rules.flatMap((rule) => judge.questions(rule, item))) {
        const known = found.get(question) || [];
        if (!known.some((pair) => pair.item === item && pair.moves === moves)) found.set(question, [...known, { question, moves, item }]);
      }
    }
    return found;
  }
  /** The first answer is there, and would move the item. */
  const isHalf = ({ question, moves, item }) => book.verdict(question, item.id)?.answer === moves;
  /** Something can have become private while the AI was reading. */
  const write = (question, list) => book.addVerdicts(question, list.filter(({ item }) => items.isOpen(item)).map((one) => ({ ...one, at: now() })));

  /** Throws when the AI is away, and nothing is written down then. @param {Pair[]} pairs   All of one question */
  async function ask(question, pairs, options) {
    const list = [...new Set(pairs.map(({ item }) => item))];
    if (!list.length) return;
    if ((await items.privateNames()).areIn(question)) {
      write(question, list.map(({ id }) => ({ item: id, answer: 'unsure', why: 'The exception names somebody from your private mail', by: 'Counterphase' })));
      return;
    }
    const runner = getAgentFirst?.();
    if (!options?.isAsked && runner?.isOverBudget?.()) {
      const fb = runner.recordFallback('rules', runner.budget() === 0 ? 'off' : 'budget');
      throw new AiError('limit', fb.budgetLine);
    }
    used = { day: Math.floor(now() / DAY_MS), count: usedToday() + list.length };
    if (runner) runner.recordCall('judge');
    try {
      const answers = await asking.first(question, list, options);
      runner?.clearFallback('rules');
      write(question, list.map(({ id }, index) => ({ item: id, ...answers[index] })));
    } catch (err) {
      if (runner) {
        if (['attention', 'limit', 'temporary'].includes(err?.kind)) runner.refundCall('judge');
        const reason = err?.name === 'TimeoutError' || err?.name === 'AbortError'
          ? 'slow'
          : err?.kind === 'attention' ? 'absent' : err?.kind === 'limit' ? 'budget' : 'error';
        runner.recordFallback('rules', reason);
      }
      throw err;
    }
  }

  /** The second question, for all rules together. @param {Pair[]} pairs */
  async function confirm(pairs, options) {
    const secret = pairs.length ? await items.privateNames() : null;
    const half = pairs.filter((pair) => isHalf(pair) && items.isOpen(pair.item.id) && !secret?.areIn(pair.question));
    if (!half.length) return;
    const sure = await asking.areSure(half, options);
    half.forEach(({ question, item }, index) => {
      const { sure: _sure, ...first } = book.verdict(question, item.id) || {};
      if (first.answer) write(question, [sure[index] ? { ...first, sure: true } : { ...first, answer: 'unsure', why: 'The AI was not sure' }]);
    });
  }

  async function run() {
    const at = now();
    const isRecent = (item) => canMove(item) && at - item.publishedAt < MAX_AGE_MS;
    const rules = book.rules().filter(({ paused }) => !paused);
    const found = rules.some((rule) => rule.about || rule.unless) ? collect(rules, (await items.open()).filter(isRecent)) : new Map();
    const before = waiting;
    const all = [...found.values()].flat();
    waiting = new Set(all.map(({ item }) => item.id)).size;
    if (before !== waiting) onStatus();
    for (const [question, pairs] of found) {
      const room = Math.min(AT_ONCE, MAX_PER_DAY - usedToday());
      if (isStopped || room <= 0) break;
      const next = pairs.filter((pair) => !isHalf(pair)).slice(0, room);
      if (!next.length) continue;
      await ask(question, next);
      setAway(null);
      isAgain = true;
    }
    const half = all.filter(isHalf);
    if (isStopped || !half.length) return;
    await confirm(half);
    setAway(null);
    isAgain = true;
  }

  function setAway(message) {
    if (away === message) return;
    away = message;
    onStatus();
  }

  function wake(delay = quietMs) {
    if (isStopped) return;
    if (running) return void (isAgain = true);
    clearTimeout(timer);
    timer = setTimeout(() => {
      running = run()
        .then(() => quietMs, (err) => {
          if (err.kind) setAway(err.message);
          else onWarning('Rules could not be checked for now.');
          isAgain = true;
          return retryMs;
        })
        .then((next) => {
          running = null;
          if (isAgain) wake(next);
        });
      isAgain = false;
    }, delay);
    timer.unref();
  }

  return {
    wake,
    /** For the preview of a rule that is not there yet: the newest of those that wait. */
    async askNow(rule, list) {
      const found = [...collect([rule], list.filter(({ id }) => items.isOpen(id)))].map(([question, pairs]) => [question, pairs.slice(0, AT_ONCE)]);
      for (const [question, pairs] of found) await ask(question, pairs.filter((pair) => !isHalf(pair)), { isAsked: true });
      await confirm(found.flatMap(([, pairs]) => pairs), { isAsked: true });
    },
    status: () => ({ waiting, ...(away ? { away } : {}) }),
    async stop() {
      isStopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
