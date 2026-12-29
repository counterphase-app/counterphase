/** More and less in the demo: only the plain guess, in this browser. The server has rules, an AI and Undo of its own. */
import { describeRule, describeWhat, fitsAll } from './match.js';
import { findReasons } from './reasons.js';

/** @typedef {{ wish: 'more' | 'less', what: import('./match.js').Fact[], label: string, items: string[] }} Felt */

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const canMove = ({ status, pinned, saved, kind }) => status === 'active' && !pinned && !saved && !['note', 'event'].includes(kind);
/** More than all items of the demo together. */
const FAR = 100_000;

/** @param {Felt[]} felt   The newest first */
export function applyFelt(items, felt) {
  if (!felt.length) return items;
  return items.map((item) => {
    const rule = canMove(item) && (felt.find(({ items: ids }) => ids.includes(item.id)) || felt.find(({ what }) => fitsAll(what, item)));
    if (!rule) return item;
    const what = describeWhat(rule);
    return rule.wish === 'less'
      ? { ...item, priority: 'normal', lowered: true, sortOrder: item.sortOrder + FAR, why: `Shown lower, because you asked for less of ${what}.` }
      : { ...item, sortOrder: item.sortOrder - FAR, why: item.why || `You asked for more of ${what}.` };
  });
}

export const feltIds = (felt) => Object.fromEntries(felt.flatMap(({ wish, items }) => items.map((id) => [id, wish])));

/** Without what was said about this item before. */
export const withoutItem = (felt, id) => felt.map((rule) => ({ ...rule, items: rule.items.filter((one) => one !== id) })).filter(({ items }) => items.length);

/** @returns {{ felt: Felt[], said: any }} */
export function feelInDemo(items, felt, { id, wish, reason }) {
  const item = items.find((one) => one.id === id);
  const reasons = findReasons(item, wish);
  const { id: chosen, label: _label, ...rest } = reasons.find((one) => one.id === reason) || reasons[0];
  const others = withoutItem(felt, id);
  const known = others.find((one) => one.wish === wish && same(one.what, rest.what));
  const rule = { wish, ...rest, label: describeRule({ effect: wish, ...rest }), items: [...(known?.items || []), id] };
  // The latest wish wins, so the opposite one goes.
  const next = [rule, ...others.filter((one) => !same(one.what, rest.what))];
  const count = items.filter((one) => one.id !== id && canMove(one) && fitsAll(rule.what, one)).length;
  return { felt: next, said: { id, wish, label: rule.label, chosen, reasons: reasons.map((one) => ({ id: one.id, label: one.label })), count, isRefining: false } };
}
