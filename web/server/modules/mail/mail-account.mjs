/** One mail account: checks the sign-in details a person entered and reads what is new. */
import { CounterphaseError } from '../../errors.mjs';
import { PROVIDERS } from '../../sign-in/providers.mjs';
import { openMailbox } from './imap.mjs';
import { itemsOf, syncMailbox } from './sync.mjs';

const GMAIL_HOST = 'imap.gmail.com';
/** Servers of well-known providers, so that an address is enough. */
const KNOWN_HOSTS = {
  'gmail.com': GMAIL_HOST, 'googlemail.com': GMAIL_HOST,
  'icloud.com': 'imap.mail.me.com', 'me.com': 'imap.mail.me.com', 'mac.com': 'imap.mail.me.com',
  'fastmail.com': 'imap.fastmail.com', 'fastmail.fm': 'imap.fastmail.com',
  'yahoo.com': 'imap.mail.yahoo.com', 'aol.com': 'imap.aol.com',
  'gmx.net': 'imap.gmx.net', 'gmx.de': 'imap.gmx.net', 'gmx.com': 'imap.gmx.com', 'web.de': 'imap.web.de',
};
const MICROSOFT = /^(outlook|hotmail|live|msn)\.[a-z.]{2,6}$/;

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/**
 * @param {any} body   What the person entered
 * @returns {{ signIn: import('./imap.mjs').SignIn, label: string }}
 */
export function readMailForm(body, { canSignIn = false } = {}) {
  const address = text(body.address).toLowerCase();
  const domain = /^[^\s@]+@([a-z0-9.-]+\.[a-z0-9-]+)$/.exec(address)?.[1];
  if (!domain) throw invalid('Enter your full email address.');
  const smtp = readOutlet(body);
  let host = text(body.host).toLowerCase();
  if (!host) {
    // Microsoft takes no password over IMAP. The page offers its sign-in instead, where this computer has it set up.
    if (MICROSOFT.test(domain)) throw invalid(canSignIn ? 'Outlook and Hotmail addresses connect with “Sign in with Microsoft”, not with a password.' : 'Signing in with Microsoft is not available yet.');
    host = Object.hasOwn(KNOWN_HOSTS, domain) ? KNOWN_HOSTS[domain] : '';
    if (!host) throw invalid('Enter the IMAP server under “Server details”. Your mail provider’s help pages name it.');
  }
  if (!isHost(host)) throw invalid('Enter only the name of the IMAP server, for example imap.example.org.');
  const port = readPort(body.port, 993);
  if (!port) throw invalid('The port must be a number. It is usually 993.');
  const user = text(body.user) || address;
  const password = readPassword(body.password, host);
  if (!password) throw invalid('Enter the app password.');
  // Control characters could end the line and start a command of their own.
  if (/[\u0000-\u001f\u007f]/.test(user + password) || user.length > 300 || password.length > 300) throw invalid('The user name or password contains characters that cannot be used.');
  return {
    signIn: { host, port, user, password, address, ...(smtp ? { smtp } : {}) },
    label: domain,
    memory: { sentHeaders: body.sentHeaders === true, scanIntakeSent: body.sentHeaders === true && body.ai === 'agent', isConnect: true, selfAddress: address },
  };
}

/**
 * The sign-in details of a mail account joined by signing in with Google or Microsoft. The servers are the provider's own.
 * @param {import('../../sign-in/keeper.mjs').Claim} claim @param {any} body @param {Record<string, import('../../sign-in/providers.mjs').Provider>} [providers]
 */
export function readSignedInMail(claim, body, providers = PROVIDERS) {
  const where = providers[claim.provider]?.mail?.(claim.address);
  if (!where) throw invalid('This account’s mail cannot be connected by signing in.');
  const { address, provider, key } = claim;
  return {
    signIn: { host: where.host, port: where.port, user: address, address, smtp: where.smtp, oauth: { provider, key, address }, accessToken: claim.accessToken },
    label: address.split('@')[1],
    memory: { sentHeaders: body?.sentHeaders === true, scanIntakeSent: body?.sentHeaders === true && body.ai === 'agent', isConnect: true, selfAddress: address },
  };
}

/** Where mail goes out, when the person entered it. Otherwise it follows from the server for reading, see outlet.mjs. */
function readOutlet({ smtpHost, smtpPort }) {
  const host = text(smtpHost).toLowerCase();
  if (!host) return null;
  if (!isHost(host)) throw invalid('Enter only the name of the server for outgoing mail, for example smtp.example.org.');
  const port = readPort(smtpPort, 465);
  if (!port) throw invalid('The port for outgoing mail must be a number. It is usually 465 or 587.');
  return { host, port };
}
const isHost = (host) => host.length <= 253 && /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host);
function readPort(value, usual) {
  const port = value === undefined || value === '' ? usual : Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : 0;
}

/** Google shows its 16 letters in groups, and the spaces between them are not part of the password. */
function readPassword(value, host) {
  const password = text(value);
  const letters = password.replace(/\s/g, '');
  return host === GMAIL_HOST && /^[a-z]{16}$/i.test(letters) ? letters : password;
}

const text = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * The same mailbox without the folders that the person left out, so that nothing here reads, searches or fills them. One with a task,
 * such as Sent, always stays: mail could not be sent or archived without it.
 * @template {{ folders: () => Promise<{ path: string, role: string }[]> }} Box @param {Box} box @param {string[]} leftOut @returns {Box}
 */
export const withoutFolders = (box, leftOut) => (leftOut.length ? { ...box, folders: async () => (await box.folders()).filter(({ path, role }) => role || !leftOut.includes(path)) } : box);

/**
 * Read what is new, and answer with the recent mail of the inbox.
 * @param {ReturnType<typeof import('./table.mjs').openMailTable>} table
 * @param {{ days: () => number, fullInbox?: () => boolean, isIdle?: () => boolean | Promise<boolean>, onChange: () => void }} options
 */
export const createReader = (table, { days, fullInbox = () => false, isIdle, onChange, alone = (_source, work) => work() }) =>
  /**
   * @param {{ signIn: import('./imap.mjs').SignIn, source: string, label: string, known: import('../../contract.mjs').SourceEntry[], now: number,
   *   signal: AbortSignal, isFirst?: boolean, memory: { hasMore?: boolean }, imapOptions?: object, leftOut?: string[] }} options
   * @returns {Promise<import('../../contract.mjs').SourceEntry[]>}
   */
  async function readMail({ signIn, source, label, known, now, signal, isFirst, memory, imapOptions, leftOut = [] }) {
    await alone(source, async () => {
      const before = table.contentVersion();
      const box = withoutFolders(await openMailbox(signIn, { ...imapOptions, signal }), leftOut);
      try {
        const range = { days: days(), fullInbox: fullInbox() };
        const { hasMore } = await syncMailbox({ box, table, source, now, ...range, isFirst, memory, isIdle, oldIds: new Set(known.map(({ externalId }) => externalId)) });
        memory.hasMore = hasMore;
      } finally {
        if (table.contentVersion() !== before) onChange();
        await box.close();
      }
    });
    return itemsOf(table, source, label, now);
  };
