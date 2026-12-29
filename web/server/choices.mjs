/**
 * What the person chose about modules, accounts and private items, in one table of the database. What these choices
 * mean for an item is in privacy.mjs.
 *
 * Kinds of records:
 * - `modules` / `list`: the menu, [{ id, on, ownTab? }]
 * - `migration` / `brief-home`: records the one-time update to the original module order
 * - `account` / source id: { ai: 'agent' | 'none' }
 * - `rule` / id: { type, value, label, at, by }, "always private"
 * - `mark` / id of an item or note: { at, by }, private
 * - `left` / id of an item that is gone: its cause when it was private, or {} when it was open. For what was made from it
 * - `thread` / hash: the cause, for a conversation with a private mail that is gone
 * - `eventLink` / calendar and event uid: { items }, the mail an event was added from, for its link back
 */
import { MODULES } from './contract.mjs';
import { CounterphaseError } from './errors.mjs';
import { inTransaction } from './database.mjs';

/** Not one of the numbered steps, so that an earlier version still opens the database and leaves this table alone. */
export const CHOICES_TABLE = 'CREATE TABLE IF NOT EXISTS choices (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID;';
export const KINDS = Object.freeze(['modules', 'account', 'rule', 'mark', 'left', 'thread', 'migration', 'eventLink']);
const DEFAULT_MODULE_ORDER = Object.keys(MODULES);
const OLD_MODULE_ORDER = ['mail', 'feeds', 'youtube', 'social', 'podcasts', 'calendar', 'reminders', 'notes', 'progress'];

/** @typedef {{ by: 'account' | 'rule' | 'item', from: string }} Cause   `from` is the account, rule or marked item behind it */
/** @typedef {{ id: string, on: boolean, ownTab?: boolean, ready?: false }} ModuleChoice */
/** @typedef {ReturnType<typeof openChoices>} Choices */

/** @param {import('node:sqlite').DatabaseSync} db */
export function openChoices(db) {
  const put = db.prepare('INSERT INTO choices (kind, id, data) VALUES (?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET data = excluded.data');
  const remove = db.prepare('DELETE FROM choices WHERE kind = ? AND id = ?');
  /** @type {Record<string, Map<string, any>>} */
  const known = Object.fromEntries(KINDS.map((kind) => [kind, new Map()]));
  /** @type {Set<string> | null} */
  let on = null;
  for (const { kind, id, data } of db.prepare('SELECT kind, id, data FROM choices').all()) known[kind]?.set(id, JSON.parse(data));

  const choices = {
    /** @returns {any} */
    get: (kind, id) => known[kind].get(id),
    /** @returns {ReadonlyMap<string, any>} */
    all: (kind) => known[kind],
    /** Several at once, all or nothing. `null` removes one. @param {[kind: string, id: string, value: object | null][]} changes */
    change(changes) {
      if (!changes.length) return;
      const write = () => {
        for (const [kind, id, value] of changes) {
          if (value === null) remove.run(kind, id);
          else put.run(kind, id, JSON.stringify(value));
        }
      };
      if (db.isTransaction) write();
      else inTransaction(db, write);
      for (const [kind, id, value] of changes) {
        if (value === null) known[kind].delete(id);
        else known[kind].set(id, value);
      }
      on = null;
    },
    modules: () => listModules(known.modules.get('list')),
    /** @param {string} id   Of a module */
    isOn(id) {
      on ||= new Set(listModules(known.modules.get('list')).filter((one) => one.on).map((one) => one.id));
      return on.has(id);
    },
  };
  if (!choices.get('migration', 'brief-home')) {
    const saved = choices.get('modules', 'list');
    /** @type {[string, string, object][]} */
    const changes = [['migration', 'brief-home', {}]];
    if (Array.isArray(saved) && saved.length === OLD_MODULE_ORDER.length && saved.every(({ id }, at) => id === OLD_MODULE_ORDER[at])) {
      const byId = new Map(saved.map((choice) => [choice.id, choice]));
      changes.push(['modules', 'list', DEFAULT_MODULE_ORDER.map((id) => byId.get(id)).filter(Boolean)]);
    }
    choices.change(changes);
  }
  return choices;
}

const isReady = (id) => MODULES[id].isReady !== false;
const isDefaultOn = (id) => MODULES[id].defaultOff !== true;
const canHaveTab = (id) => MODULES[id].canHaveTab === true;

/** The menu. What the person has not chosen yet is on, if there is something behind it and it is not off by default. @returns {ModuleChoice[]} */
function listModules(saved = []) {
  const chosen = saved.filter(({ id }) => Object.hasOwn(MODULES, id));
  const missing = Object.keys(MODULES).filter((id) => !chosen.some((one) => one.id === id)).map((id) => ({ id, on: isDefaultOn(id) }));
  return [...chosen, ...missing].map(({ id, on, ownTab = false }) => ({
    id, on: on && isReady(id), ...(canHaveTab(id) ? { ownTab } : {}), ...(isReady(id) ? {} : { ready: /** @type {const} */ (false) }),
  }));
}

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/** The full list, as a client sent it. Throws when it can't be used. @returns {ModuleChoice[]} */
export function readModuleList(input) {
  const ids = Object.keys(MODULES);
  const isList = Array.isArray(input) && input.length === ids.length && ids.every((id) => input.some((one) => one?.id === id));
  if (!isList) throw invalid('Send every module once, in the order of the menu.');
  return input.map(({ id, on, ownTab = false }) => {
    if (typeof on !== 'boolean' || typeof ownTab !== 'boolean') throw invalid('Say for each module whether it is on.');
    if (on && !isReady(id)) throw invalid('That part of Counterphase is not there yet.');
    if (ownTab && !canHaveTab(id)) throw invalid('Only YouTube, Social and Podcasts can have their own tab.');
    return { id, on, ...(canHaveTab(id) ? { ownTab } : {}) };
  });
}
