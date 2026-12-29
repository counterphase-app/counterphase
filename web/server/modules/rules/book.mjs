/**
 * The rules of the person, what they changed in the last 30 days, and what an AI answered about items. Kept in three
 * tables of the database. See RULE_TABLES in tables.mjs.
 *
 * @typedef {import('../../../src/shared/moreLess/match.js').Fact} Fact
 * @typedef {{ text: string, facts?: Fact[], words?: string[], isPlain?: boolean }} Unless   `words` in the subject or title also count.
 *   `isPlain` when the facts say everything, so that nothing is left to judge
 * @typedef {{
 *   id: string, at: number, changedAt: number, origin: 'click' | 'words' | 'mute', effect: 'more' | 'less' | 'never', what: Fact[], about?: string,
 *   mute?: { kind: string, value: string, label: string },
 *   unless?: Unless, text?: string, paused?: boolean, shown?: string[], proposed?: true,
 *   items?: Record<string, { feedbackAt?: number, guess?: import('../../../src/shared/moreLess/reasons.js').Reason }>,
 * }} Rule   `items` are those that were clicked, with the plain guess when an AI chose another reason. `shown` are exceptions by hand
 * @typedef {{ id: string, at: number, by: 'person' | 'rule', label: string, before: Record<string, Rule | null>, after: Record<string, Rule | null> }} Change
 */
import { matchesOutputLanguage } from '../ai/output-language.mjs';
import crypto from 'node:crypto';

import { describeRule } from '../../../src/shared/moreLess/match.js';
import { CounterphaseError } from '../../errors.mjs';
import { directionTo } from '../../../src/places/settings/table.js';

const CHANGE_AGE_MS = 30 * 86_400_000;
const MAX_CHANGES = 500;
export const MAX_RULES = 300;

/** What “Recently changed” calls it. @typedef {{ label: string, title?: string, item?: string }} Row   `item` when only that one is shown again */
const ROW = 'rule';

/** An exception by hand is not a change of the rule itself. */
const withoutShown = (rule) => (rule ? { ...rule, shown: undefined } : null);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
export const newId = () => crypto.randomBytes(8).toString('hex');
export const questionId = (text) => crypto.createHash('sha256').update(text.trim().toLowerCase()).digest('hex').slice(0, 16);

/** @param {{ store: any, now: () => number, onChange: () => void }} options */
export function openBook({ store, now, onChange }) {
  const all = store.readRecords('rules');
  /** @type {Record<string, Rule>} */
  let rules = Object.fromEntries(Object.entries(all).filter(([, record]) => record.what));
  /** Suggestions of an agent, also those that the person declined. @type {Record<string, any>} */
  let proposals = Object.fromEntries(Object.entries(all).filter(([, record]) => !record.what));
  /** @type {Record<string, Change>} */
  let changes = store.readRecords('rule_changes');
  /** @type {Record<string, { item: string, answer: 'yes' | 'no' | 'unsure', sure?: boolean, why?: string, by: string, at: number }>} */
  let verdicts = store.readRecords('rule_verdicts');

  /** Memory changes only when it is written. */
  function write(next, { undone } = {}) {
    const at = now();
    const kept = Object.values(next.changes ?? changes).filter((change) => at - change.at < CHANGE_AGE_MS).sort((a, b) => a.at - b.at).slice(-MAX_CHANGES);
    const value = { rules, proposals, verdicts, ...next, changes: Object.fromEntries(kept.map((change) => [change.id, change])) };
    store.saveRecords({ rules: { ...value.rules, ...value.proposals }, rule_changes: value.changes, rule_verdicts: value.verdicts });
    // A backup must not bring back what the person deleted.
    for (const id of Object.keys(rules)) if (!value.rules[id]) store.markDeleted('rule', id);
    for (const id of Object.keys(value.rules)) if (!rules[id]) store.markDeleted('rule', id, false);
    const left = Object.keys(changes).filter((id) => !value.changes[id]);
    ({ rules, proposals, changes, verdicts } = value);
    if (left.length) for (const { n, undo } of store.findChanges(ROW)) if (left.includes(undo.body.change)) store.endChange(n, { isUndone: undone === undo.body.change });
    onChange();
  }

  const withRules = (patch) => Object.fromEntries(Object.entries({ ...rules, ...patch }).filter(([, rule]) => rule));

  return {
    rules: () => Object.values(rules),
    rule: (id) => (Object.hasOwn(rules, id) ? rules[id] : null),
    changes: () => Object.values(changes),
    proposals: () => Object.values(proposals),

    /**
     * @param {string} label @param {Record<string, Rule | null>} patch   The new rules by id, null for one that goes
     * @param {{ row: Row | null, proposals?: Record<string, any>, amend?: string }} options   `amend` adds to a change that was just made, so one Undo takes back both
     */
    change(label, patch, { row, proposals: nextProposals = proposals, amend }) {
      const next = withRules(patch);
      if (Object.keys(next).length > MAX_RULES) throw new CounterphaseError(`${MAX_RULES} rules are the most. Delete some first.`, 'conflict');
      const earlier = amend && changes[amend];
      const before = { ...Object.fromEntries(Object.keys(patch).map((id) => [id, rules[id] ?? null])), ...earlier?.before };
      const id = earlier?.id ?? newId();
      const change = { id, at: now(), by: /** @type {const} */ ('person'), label, before, after: { ...earlier?.after, ...patch } };
      write({ rules: next, proposals: nextProposals, changes: { ...changes, [id]: change } });
      if (!row) return id;
      const keys = row.item ? [`${row.item}:rule`] : Object.keys(patch).map((ruleId) => `rule:${ruleId}`);
      store.recordChange({
        kind: ROW, by: 'person', label: row.label, title: row.title ?? describeRule(Object.values(patch).find(Boolean) ?? Object.values(before).find(Boolean)),
        before: Object.fromEntries(keys.map((key) => [key, null])), after: Object.fromEntries(keys.map((key) => [key, id])), undo: { path: '/api/rules/undo', body: { change: id } },
      });
      return id;
    },

    /** Only when nothing else happened to these rules since. @param {string} id */
    undo(id) {
      const change = Object.hasOwn(changes, id) ? changes[id] : null;
      if (!change) throw new CounterphaseError('There is nothing to undo.', 'conflict');
      const isAboutShown = (id) => same(withoutShown(change.before[id]), withoutShown(change.after[id]));
      const isSame = (ruleId, rule) => (isAboutShown(ruleId) ? same(rules[ruleId], rule) : same(withoutShown(rules[ruleId]), withoutShown(rule)));
      if (Object.entries(change.after).some(([ruleId, rule]) => !isSame(ruleId, rule))) throw new CounterphaseError(`This rule was changed again since. Change it in ${directionTo('you.rules')}.`, 'conflict');
      const { [id]: _undone, ...rest } = changes;
      const back = Object.fromEntries(Object.entries(change.before).map(([ruleId, rule]) => [ruleId, rule && !isAboutShown(ruleId) && rules[ruleId]?.shown ? { ...rule, shown: rules[ruleId].shown } : rule]));
      write({ rules: withRules(back), changes: rest }, { undone: id });
      return change;
    },

    setProposals: (next) => write({ proposals: next }),
    verdict(question, item) {
      const verdict = verdicts[`${questionId(question)}:${item}`];
      if (!verdict?.why || matchesOutputLanguage(verdict.why)) return verdict;
      const { why, ...decision } = verdict;
      return decision;
    },
    addVerdicts(question, list) {
      write({ verdicts: { ...verdicts, ...Object.fromEntries(list.map((one) => [`${questionId(question)}:${one.item}`, one])) } });
    },
    /** @param {(records: { rules: any, changes: any, verdicts: any }) => { rules: any, changes: any, verdicts: any }} tidy */
    tidy(tidy) {
      const next = tidy({ rules, changes, verdicts });
      if (!same(next, { rules, changes, verdicts })) write(next);
    },
  };
}
