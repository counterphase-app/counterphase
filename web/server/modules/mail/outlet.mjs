/** Where the mail of an account goes out, and from which address. The sign-in is the one for reading. */
import { AccountError } from '../../account-error.mjs';
import { usableAddress } from './compose.mjs';
import { directionTo } from '../../../src/places/settings/table.js';

/** Servers whose name does not follow from the one for reading. */
const OUTLETS = {
  'imap.mail.me.com': { host: 'smtp.mail.me.com', port: 587 }, 'imap.mail.yahoo.com': { host: 'smtp.mail.yahoo.com', port: 465 },
  'imap.gmx.net': { host: 'mail.gmx.net', port: 465 }, 'imap.gmx.com': { host: 'mail.gmx.com', port: 465 }, 'imap.web.de': { host: 'smtp.web.de', port: 587 },
  'outlook.office365.com': { host: 'smtp.office365.com', port: 587 },
};
const NO_ADDRESS = `Counterphase does not know the address of this account. Enter its sign-in again in ${directionTo('mail.accounts')}.`;

/** @param {import('./imap.mjs').SignIn} signIn @returns {import('./smtp.mjs').Outlet} */
export function outletOf({ host, user, password, accessToken, smtp }) {
  const { host: to, port } = Object.hasOwn(OUTLETS, host) ? OUTLETS[host] : { host: host.replace(/^imap\./, 'smtp.'), port: 465 };
  return { host: smtp?.host || to, port: smtp?.port || (smtp?.host ? 465 : port), user, ...(accessToken ? { accessToken } : { password }) };
}

/** @param {import('./imap.mjs').SignIn} signIn */
export function addressOf({ address, user }) {
  const own = usableAddress(address || user);
  if (!own || own === 'letters') throw new AccountError('attention', NO_ADDRESS);
  return own;
}

/** These put every mail in the folder for sent mail themselves, sometimes only after a while: the servers for sending, and for reading what they kept. */
const KEEPERS = [[/^smtp\.(gmail|googlemail)\.com$/, /^imap\.(gmail|googlemail)\.com$/], [/^smtp(-mail)?\.(office365|outlook)\.com$/, /(^|\.)(office365|outlook)\.com$/]];
/** Only when the mailbox is at the same place as the server that sends. @param {import('./imap.mjs').SignIn} signIn */
export const keepsCopies = (signIn) => KEEPERS.some(([sends, reads]) => sends.test(outletOf(signIn).host) && reads.test(signIn.host));
