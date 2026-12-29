/**
 * What the rules moved out of view, for “Recently changed”. A rule writes nothing down when it works: this looks at what
 * is hidden now, and adds what was not there yet, one row for each rule. Undo shows those items again, and the rule stays.
 */
import { describeRule } from '../../../src/shared/moreLess/match.js';
import { CHANGES_DAYS } from '../keep/journal.mjs';
import { canMove } from './items.mjs';

const KIND = 'hidden';
const KEY_END = ':rule';
const AGE_MS = CHANGES_DAYS * 86_400_000;
const MAX_IN_ROW = 100;

/**
 * @param {{ store: any, book: any, items: ReturnType<typeof import('./items.mjs').createItems>, now: () => number, quietMs: number,
 *   ruleOf: (item: any) => any, onWarning: (message: string) => void }} options
 */
export function createHidden({ store, book, items, ruleOf, now, quietMs, onWarning }) {
  let timer = null;
  let running = Promise.resolve();
  let isStopped = false;

  async function run() {
    const rows = store.findChanges(KIND);
    if (isStopped || (!rows.length && !book.rules().some(({ effect, paused }) => effect === 'never' && !paused))) return;
    const open = new Map((await items.all()).filter(canMove).map((item) => [item.id, item]));
    const hidden = new Map([...open.values()].map((item) => [item.id, ruleOf(item)]).filter(([, found]) => found?.effect === 'never'));
    const known = new Set();
    for (const { n, keys } of rows) {
      const ids = keys.map((key) => key.slice(0, -KEY_END.length));
      const here = ids.filter((id) => open.has(id));
      // The rule was deleted, paused or changed. An item that is gone says nothing about that.
      if (here.length && !here.some((id) => hidden.has(id))) store.endChange(n, { isUndone: true });
      else for (const id of ids) known.add(id);
    }
    const groups = new Map();
    for (const [id, { rule, madeAt, since = 0 }] of hidden) {
      const item = open.get(id);
      // Its row has gone by age.
      if (known.has(id) || Math.max(madeAt, since, item.publishedAt) <= now() - AGE_MS) continue;
      groups.set(rule, [...(groups.get(rule) || []), item]);
    }
    for (const [rule, list] of groups) {
      for (let start = 0; start < list.length; start += MAX_IN_ROW) {
        const some = list.slice(start, start + MAX_IN_ROW);
        const keyed = (value) => Object.fromEntries(some.map(({ id }) => [id + KEY_END, value]));
        store.recordChange({
          kind: KIND, by: 'rule', because: describeRule(rule), label: 'Hid', title: some[0].title, count: some.length,
          before: keyed(null), after: keyed(rule.id), undo: { path: '/api/rules/show', body: { ids: some.map(({ id }) => id) } },
        });
      }
    }
  }

  return {
    wake() {
      if (isStopped) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        running = running.then(run).catch(() => onWarning('What the rules hid could not be written down for now.'));
      }, quietMs);
      timer.unref();
    },
    async stop() {
      isStopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
