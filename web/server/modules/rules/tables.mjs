/**
 * The tables of the rules. They are read only by this feature, for the person; an agent hears of a rule through
 * `/api/rules/list` alone. `rule_verdicts` has what an AI said about items that agents may see.
 */

/** Not one of the numbered steps, so that an earlier version still opens the database and leaves these alone. */
export const RULE_TABLES = ['rules', 'rule_changes', 'rule_verdicts'].map((name) => `CREATE TABLE IF NOT EXISTS ${name} (id TEXT PRIMARY KEY, data TEXT NOT NULL);`).join('\n');

/**
 * Takes items that are gone or private out of what was made from them. The wish of the person stays, as the plain guess.
 * @param {{ rules: Record<string, any>, changes: Record<string, any>, verdicts: Record<string, any> }} records
 * @param {{ isGone: (id: string) => boolean, isDeleted?: (id: string) => boolean }} what   `isDeleted` for items that no longer exist
 */
export function forgetInRules({ rules, changes, verdicts }, { isGone, isDeleted = () => false }) {
  const next = {};
  for (const [id, rule] of Object.entries(rules)) {
    const found = Object.entries(rule.items || {}).filter(([item]) => isGone(item));
    const isOfAi = found.some(([, { guess }]) => guess);
    if (!found.length && !rule.shown?.some(isDeleted)) {
      next[id] = rule;
      continue;
    }
    const items = Object.fromEntries(Object.entries(rule.items || {}).filter(([item]) => !isDeleted(item)).map(([item, value]) => [item, isGone(item) ? {} : value]));
    const { guess } = isOfAi ? found.find(([, value]) => value.guess)[1] : {};
    const { about: _about, ...rest } = rule;
    // An AI chose this reason from the text of the item.
    next[id] = { ...(guess ? { ...rest, what: guess.what, ...(guess.about ? { about: guess.about } : {}) } : rule), ...(rule.items ? { items } : {}), ...(rule.shown ? { shown: rule.shown.filter((item) => !isDeleted(item)) } : {}) };
  }
  const mentions = (value) => Object.values(value).some((rule) => [...Object.keys(rule?.items || {}), ...(rule?.shown || [])].some(isGone));
  return {
    rules: next,
    changes: Object.fromEntries(Object.entries(changes).filter(([, { before, after }]) => !mentions(before) && !mentions(after))),
    verdicts: Object.fromEntries(Object.entries(verdicts).filter(([, { item }]) => !isGone(item))),
  };
}
