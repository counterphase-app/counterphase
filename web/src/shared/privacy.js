import { truncate } from './text.js';

/** The words of the mark. It says what Counterphase does, never what an agent can or cannot do. */
export const PRIVATE_LINE = 'Private. Counterphase won’t ask your agent to read it. An agent that has its own access can still do so.';
export const ALREADY_READ = 'What an AI read before can’t be taken back.';
export const PRIVATE_NOTE = 'Counterphase won’t include it in requests to AI, including summaries, ranking and Ask. This doesn’t change access you’ve given your agent elsewhere.';

const nameOf = (item) => item.author?.replace(/\s*<[^<>]*>\s*$/, '') || '';

/** Something that the page has from a list of the server has the mark too. */
export const canBePrivate = (state, item) => Boolean(item) && !state.isReadOnly && (Boolean(state.chosen) || !state.isServerMode) && (state.items.some(({ id }) => id === item.id) || Boolean(item.mail?.box));

/** Only a mark can be taken away from the item itself. A rule and an account are changed in Settings. */
export const isMarked = (item) => item.private?.by === 'item';

/** @param {any} item @returns {string} */
export function whyPrivate(state, item) {
  const account = state.mail?.isOn && state.server?.mail?.list?.find(({ source }) => source === item.mail?.account);
  return { account: account ? `${account.label} is kept private` : 'This whole account is private', rule: 'One of your rules', item: 'You marked this, or its conversation' }[item.private?.by] || '';
}

function addressOf(state, item) {
  const known = state.mail.details[item.id]?.from?.address || /<([^<>\s]+@[^<>\s]+)>\s*$/.exec(item.author || '')?.[1] || /^\S+@\S+$/.exec(item.author || '')?.[0];
  return known ? known.toLowerCase() : '';
}

/** What can be private from now on because of this mail. The inbox itself is not offered: that is the choice of the account. */
export function alwaysChoices(state, item) {
  if (!state.mail?.isOn || item.kind !== 'mail' || ['sent', 'drafts'].includes(item.mail?.box)) return [];
  const address = addressOf(state, item);
  const { folder: path, account, box } = item.mail || {};
  const folder = box === 'folder' && state.mail.folders.find((one) => one.account === account)?.folders.find((one) => one.path === path);
  return [
    address && { type: 'sender', label: 'This sender', note: address, name: truncate(nameOf(item) || address, 28), said: `Mail from ${truncate(nameOf(item) || address, 40)} is always private.` },
    address && { type: 'domain', label: 'Everyone at this domain', note: address.split('@').at(-1), said: `Mail from ${address.split('@').at(-1)} is always private.` },
    folder && { type: 'folder', label: 'This folder', note: folder.name, said: `Mail in ${folder.name} is always private.` },
  ].filter(Boolean);
}
