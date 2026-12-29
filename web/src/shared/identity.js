/**
 * Identity colours (design direction of 21 December 2026, section a): a source or sender without a picture of its
 * own gets its initials on one of six soft tiles, chosen from its name and the same every time. Mail accounts take
 * the same six colours in the order they were connected, as a dot beside their short name.
 * The colours are the --id1…6, --t1b…6b and --t1f…6f tokens in design/reference.css; the styles are in design/faces.css.
 */
import { escapeHtml } from './html.js';

export const IDENTITY_COUNT = 6;

/** 1 to 6 for a name. Case, accents and spaces around it do not change the answer. */
export function identityOf(name) {
  const key = String(name || '').normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase();
  let hash = 2166136261;
  for (const character of key) hash = Math.imul(hash ^ character.codePointAt(0), 16777619);
  return ((hash >>> 0) % IDENTITY_COUNT) + 1;
}

/** The class names of the tile for a name. */
export const tileClass = (name) => `idt idt-${identityOf(name)}`;

/** The name an item's tile is chosen from: the sender's address for mail, the person for a post (their handle on X), else the source. */
export function identityName(item) {
  if (!item) return '';
  if (item.kind === 'mail') return String(item.author || '').match(/<([^>]+)>/)?.[1] || item.author || '';
  if (item.kind === 'social' && item.extra?.xHandle) return `@${item.extra.xHandle}`;
  if (item.kind === 'social') return item.author || item.sourceLabel || '';
  return item.sourceLabel || item.author || '';
}

/** The mail accounts in the order they were connected. */
const accountsOf = (state) => state?.server?.mail?.list || [];

/** The class of an account's identity colour, for its dot. Nothing with one account, or when the account is not known. */
export function accountColour(state, item) {
  const accounts = accountsOf(state);
  const index = accounts.length < 2 ? -1 : accounts.findIndex(({ source }) => source === item?.mail?.account);
  return index < 0 ? '' : `idc-${(index % IDENTITY_COUNT) + 1}`;
}

/**
 * An account's dot and short name, for mail rows, cards and the reader's header. Nothing when one account is
 * connected, or when the item's account is not known.
 */
export function renderAccountMark(state, item) {
  const colour = accountColour(state, item);
  if (!colour) return '';
  const label = accountsOf(state).find(({ source }) => source === item.mail.account).label || '';
  return `<span class="acct" title="Account: ${escapeHtml(label)}"><i class="${colour}" aria-hidden="true"></i><span class="sr-only">Account </span>${escapeHtml(label)}</span>`;
}
