/**
 * "More like this" and "Less like this". A plain guess acts at once. An AI may then name a better reason, never another
 * wish, and never one that covers much more. What the person chooses themselves always stays.
 */
import { describeRule, fitsAll } from '../../../src/shared/moreLess/match.js';
import { findReasons, labelReasons } from '../../../src/shared/moreLess/reasons.js';
import { CounterphaseError } from '../../errors.mjs';
import { newId } from './book.mjs';
import { canMove } from './items.mjs';
import { REASON } from './questions.mjs';

const MAX_SAID = 100;
/** Of all items. A reason that covers more than this and more than the guess is too wide to be chosen for someone. */
const WIDEST = 0.2;
const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** @param {{ book: any, judge: any, items: any, askAi: Function, now: () => number }} options */
export function createClicks({ book, judge, items, askAi, now }) {
  /** What was said about an item, until the server stops: for the other reasons and for Undo. @type {Map<string, any>} */
  const said = new Map();

  const ruleOf = (id) => book.rules().find((rule) => rule.items && Object.hasOwn(rule.items, id));

  /** The rules without this item, then with it under this reason. @returns {Record<string, any>} */
  function patchFor(item, wish, reason, guess, feedbackAt) {
    const at = now();
    const patch = {};
    const before = ruleOf(item);
    if (before) {
      const { [item]: _left, ...rest } = before.items;
      patch[before.id] = Object.keys(rest).length ? { ...before, items: rest } : null;
    }
    if (!wish) return patch;
    const isSame = (rule) => rule.origin === 'click' && same(rule.what, reason.what) && rule.about === reason.about;
    const known = book.rules().filter((rule) => isSame(rule) && patch[rule.id] !== null);
    const entry = { [item]: { feedbackAt, ...(guess ? { guess: { id: guess.id, label: guess.label, what: guess.what } } : {}) } };
    // The latest wish wins, so the opposite one goes.
    for (const rule of known) if (rule.effect !== wish) patch[rule.id] = null;
    const joined = known.find((rule) => rule.effect === wish);
    const id = joined?.id ?? newId();
    patch[id] = joined
      ? { ...(patch[joined.id] || joined), paused: undefined, changedAt: at, items: { ...(patch[joined.id] || joined).items, ...entry } }
      : { id, at, changedAt: at, origin: 'click', effect: wish, what: reason.what, ...(reason.about ? { about: reason.about } : {}), items: entry };
    return patch;
  }

  function act(entry, reason, { amend, guess } = {}) {
    const label = describeRule({ effect: entry.wish, ...reason });
    const change = book.change(label, patchFor(entry.id, entry.wish, reason, guess, entry.at), { amend, row: { label: 'Asked for', title: label } });
    Object.assign(entry, { chosen: reason.id, label, change });
  }

  async function find(id) {
    const item = (await items.all()).find((one) => one.id === id);
    if (!item) throw new CounterphaseError('This item is no longer here.', 'not_found');
    return item;
  }

  const answer = async (entry) => {
    const rule = ruleOf(entry.id);
    const moved = rule ? (await items.all()).filter((item) => canMove(item) && item.id !== entry.id && judge.apply(rule, item)?.holds).length : 0;
    const { id, wish, label, chosen, reasons, change, isRefining } = entry;
    return { id, wish, label, chosen, reasons: reasons.map((one) => ({ id: one.id, label: one.label })), change, isRefining, count: moved };
  };

  async function refine(entry, item) {
    const [guess] = entry.reasons;
    const { text } = await askAi('reason', { ids: [item.id], systemPrompt: REASON.systemPrompt, prompt: REASON.prompt(entry.wish, entry.reasons, item), schema: REASON.schema }, { isAsked: true });
    const reason = REASON.read(text, entry.reasons, item);
    // The person was faster, or took it back.
    if (!reason || (entry.wish === 'less' && reason.what.some(({ by }) => by === 'source')) || reason.id === guess.id || entry.isByHand || said.get(item.id) !== entry || !ruleOf(item.id) || !items.isOpen(item.id)) return;
    const all = await items.all();
    const covers = ({ what }) => all.filter((one) => fitsAll(what, one)).length;
    const isWide = !reason.about && covers(reason) > Math.max(covers(guess), all.length * WIDEST);
    // It can also be judged per item, and then its facts alone say nothing about how much it covers.
    if (isWide || !fitsAll(reason.what, item)) return;
    if (!entry.reasons.some(({ id }) => id === reason.id)) entry.reasons = [reason, ...entry.reasons].slice(0, 6);
    if (entry.isByHand || said.get(item.id) !== entry) return;
    act(entry, reason, { amend: entry.change, guess });
  }

  return {
    /** @param {{ id: string, wish: 'more' | 'less', reason?: string, amend?: boolean }} click */
    async feel({ id, wish, reason, amend = true }) {
      if (typeof id !== 'string' || !['more', 'less'].includes(wish)) throw invalid('Say more or less, and of which item.');
      const item = await find(id);
      const known = said.get(id);
      const fresh = findReasons(item, wish);
      const reasons = reason !== undefined && known?.wish === wish && known.reasons.some((one) => one.id === reason) ? known.reasons : fresh;
      const chosen = reason === undefined ? reasons[0] : reasons.find((one) => one.id === reason);
      if (!chosen) throw invalid('That reason is not one of those that were offered.');
      const entry = { id, wish, reasons, at: now(), isByHand: reason !== undefined, isRefining: false };
      said.delete(id);
      said.set(id, entry);
      if (said.size > MAX_SAID) said.delete(said.keys().next().value);
      // Choosing another reason is part of the same click, so one Undo takes back both.
      act(entry, chosen, reason !== undefined && amend && known?.wish === wish && known.change ? { amend: known.change } : {});
      if (!entry.isByHand && item.kind !== 'mail' && !labelReasons(item).length && items.isOpen(id) && reasons.length > 1) {
        entry.isRefining = true;
        // Without an AI the guess stays.
        entry.refining = refine(entry, item).catch(() => {}).finally(() => { entry.isRefining = false; });
      }
      return answer(entry);
    },
    /** Waits for the AI, and says what is true then. */
    async refined(id) {
      const entry = said.get(id);
      if (!entry) return null;
      await entry.refining;
      return said.get(id) === entry ? answer(entry) : null;
    },
    /** Takes back what was said about an item, whenever that was. */
    async forget(id) {
      if (!ruleOf(id)) throw new CounterphaseError('There is nothing to undo.', 'conflict');
      said.delete(id);
      return book.change('Choice removed', patchFor(id, null, null), { row: { label: 'Removed', title: describeRule(ruleOf(id)) } });
    },
    undone(change) {
      for (const [id, entry] of said) if (entry.change === change) said.delete(id);
    },
    forgetItems(isGone) {
      for (const id of said.keys()) if (isGone(id)) said.delete(id);
    },
    /** item -> what was said about it */
    felt: () => Object.fromEntries(book.rules().flatMap((rule) => Object.keys(rule.items || {}).map((id) => [id, rule.effect]))),
    async finished() {
      await Promise.allSettled([...said.values()].map(({ refining }) => refining));
    },
  };
}
