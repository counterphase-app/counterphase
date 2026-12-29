/**
 * The list of connected accounts, mail and calendars alike: an id, a type and a name for each. How to sign in is only in
 * the system's credential store. The file keeps the name it had when mail was the only one, so going back works.
 */
const FORMAT = 'counterphase-mail-1';
export const ACCOUNTS_FILE = 'mail.json';
export const ACCOUNT_TYPES = Object.freeze(['mail', 'calendar']);
const ID_RE = /^[0-9a-f]{12}$/;

/** @typedef {{ id: string, type: string, label: string, leftOut?: string[], signature?: { text: string, asked: boolean } }} Account   `leftOut`: folders or calendars in it that the person does not want here. `signature`: what the person ends their mail with, see modules/mail/signature.mjs */

/** An account is also a source of items, with this id. */
export const sourceOfAccount = ({ id, type }) => `${type}:${id}`;

const isAccount = (value) => ID_RE.test(value?.id) && ACCOUNT_TYPES.includes(value.type) && typeof value.label === 'string';

/** @param {{ read: () => Promise<any>, write: (value: unknown) => Promise<void> }} file */
export async function openAccountBook(file) {
  const saved = await file.read();
  /** @type {Account[]} */
  let accounts = (saved?.format === FORMAT && Array.isArray(saved.accounts) ? saved.accounts : []).filter(isAccount);
  let queue = Promise.resolve();
  const listeners = [];
  return {
    all: () => accounts,
    /** @param {string} type */
    list: (type) => accounts.filter((account) => account.type === type),
    /** Called after every change of the list, before `update` resolves. @param {() => Promise<void>} listener */
    onUpdate: (listener) => void listeners.push(listener),
    /** One change at a time. Memory changes only after the file is written. @param {(accounts: Account[]) => Account[]} change */
    update(change) {
      const run = queue.then(async () => {
        const next = change(accounts);
        await file.write({ format: FORMAT, accounts: next });
        accounts = next;
        for (const listener of listeners) await listener();
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}
