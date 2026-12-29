/** What the person chooses: which parts of Counterphase are on, what their agent may read, and what is private. */
import { sourceOfAccount } from '../../account-book.mjs';
import { readModuleList } from '../../choices.mjs';
import { EVENTS } from '../../contract.mjs';
import { requirePerson } from '../../door.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { RULE_TYPES, ruleFor } from '../../privacy.mjs';
import { tellOldVersions } from './old-versions.mjs';

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const notFound = () => new CounterphaseError('This item is no longer here.', 'not_found');
/** What a model on another computer was sent is out of reach. */
const ALREADY_READ = 'Counterphase deleted what an AI made from it. What an AI service has already read can’t be taken back.';
const NOT_FOR_THIS = {
  sender: 'A note has no sender, so this works only for the note itself.',
  domain: 'That works only for mail with a readable address.',
  folder: 'That works only for mail in a folder.',
};

/** @type {import('../../contract.mjs').ServerModule} */
export default { id: 'choices', start: startChoices };

/** @param {import('../../contract.mjs').ModuleContext} ctx */
async function startChoices(ctx) {
  const { store, now } = ctx;
  const { choices, privacy } = store;
  const oldVersions = tellOldVersions(ctx);
  await oldVersions.update();
  // An account that is connected again starts without an answer.
  ctx.accounts.onUpdate(async () => {
    const connected = new Set(ctx.accounts.all().map(sourceOfAccount));
    await choose([...choices.all('account').keys()].filter((source) => !connected.has(source)).map((source) => ['account', source, null]));
  });

  // “Recently changed” can put a choice back.
  store.events.on(EVENTS.choicesChanged, () => void oldVersions.update().catch(() => {}));

  async function choose(changes, by, title) {
    await store.choose(changes, { by, title });
    await oldVersions.update();
  }

  // ---- Modules and accounts ---------------------------------------------------------------------

  const modules = () => ({ ok: true, modules: choices.modules() });

  async function chooseModules({ body }) {
    await choose([['modules', 'list', readModuleList(body.modules)]], 'person');
    return modules();
  }

  async function chooseAccount({ body: { account, ai } }) {
    if (!['agent', 'none'].includes(ai)) throw invalid('Choose “agent” or “none”.');
    const found = ctx.accounts.all().find((one) => one.id === account || sourceOfAccount(one) === account);
    if (!found) throw new CounterphaseError('That account is not connected.', 'not_found');
    const before = privacy.ids();
    await choose([['account', sourceOfAccount(found), { ai }]], 'person', found.label);
    return { ok: true, account: found.id, ai, ...sayAlreadyRead(before) };
  }

  // ---- Private ----------------------------------------------------------------------------------

  /**
   * `changed` has the ids of everything that became private, or stopped being so. An agent only hears of its own item,
   * because the rest would tell it what is private.
   */
  async function choosePrivate({ body, by, door }) {
    const isValid = typeof body.private === 'boolean' && (typeof body.id === 'string') !== (typeof body.rule === 'string')
      && (body.alwaysFor === undefined || (RULE_TYPES.includes(body.alwaysFor) && body.id !== undefined)) && (body.rule === undefined || !body.private);
    if (!isValid) throw invalid('Name one item, and say whether it is private.');
    if (!body.private) requirePerson(by);
    const before = privacy.ids();
    const item = body.id === undefined ? null : await find(body.id, door);
    await choose(item ? changesFor(item, body, by) : removeRule(body.rule), by);
    const after = privacy.ids();
    const changed = [...new Set([...before, ...after])].filter((id) => before.has(id) !== after.has(id));
    if (by !== 'person') return { ok: true, item: null, changed: changed.filter((id) => id === body.id) };
    return { ok: true, item: item && (await find(body.id, door)), changed, ...sayAlreadyRead(before) };
  }

  /** @param {Set<string>} before   What was private */
  const sayAlreadyRead = (before) => ([...privacy.ids()].some((id) => !before.has(id)) ? { message: ALREADY_READ } : {});

  const changesFor = (item, { private: isPrivate, alwaysFor }, by) => (isPrivate ? markPrivate(item, alwaysFor, by) : removeMark(item, alwaysFor));

  function markPrivate({ id }, alwaysFor, by) {
    if (!alwaysFor) return choices.get('mark', id) ? [] : [['mark', id, { at: now(), by }]];
    const rule = ruleOf(id, alwaysFor);
    const ruleId = `${rule.type}:${rule.value}`;
    return choices.get('rule', ruleId) ? [] : [['rule', ruleId, { ...rule, at: now(), by }]];
  }

  /** A mail takes the rest of its conversation along, in both directions. */
  function removeMark({ id }, alwaysFor) {
    if (!alwaysFor) return privacy.marksOf(id).map((one) => ['mark', one, null]);
    const { type, value } = ruleOf(id, alwaysFor);
    return [['rule', `${type}:${value}`, null]];
  }

  function ruleOf(id, type) {
    const item = ctx.doors.person.getItem(id);
    const rule = item && ruleFor(item, type);
    if (!rule) throw invalid(NOT_FOR_THIS[type]);
    return rule;
  }

  function removeRule(id) {
    if (!choices.get('rule', id)) throw new CounterphaseError('That rule is no longer there.', 'not_found');
    return [['rule', id, null]];
  }

  async function find(id, door) {
    const item = (await ctx.listView(door)).find((one) => one.id === id);
    if (!item) throw notFound();
    return item;
  }

  async function listPrivate({ door }) {
    const items = new Map((await ctx.listView(door)).map((item) => [item.id, item]));
    const newest = (a, b) => b.at - a.at;
    return {
      ok: true,
      rules: [...choices.all('rule')].map(([id, { type, value, label, at, by: madeBy }]) => ({ id, type, value, label, at, by: madeBy })).sort(newest),
      items: [...choices.all('mark')].filter(([id]) => items.has(id)).map(([id, { at, by: madeBy }]) => {
        const { title, kind, module } = items.get(id);
        return { id, title, kind, module, at, by: madeBy };
      }).sort(newest),
    };
  }

  const route = (method, name, door, work) => ({
    method, path: `/api/choices/${name}`, door,
    handle: async (request) => {
      if (method === 'POST' && !isRecord(request.body)) throw invalid('Expected a JSON object.');
      return { body: await work(request) };
    },
  });
  return {
    routes: [
      route('GET', 'modules', 'none', async () => modules()),
      route('POST', 'modules', 'person', chooseModules),
      route('POST', 'account', 'person', chooseAccount),
      route('GET', 'private', 'person', listPrivate),
      route('POST', 'private', 'caller', choosePrivate),
    ],
  };
}
