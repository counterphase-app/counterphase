/** What a person needs at a provider before Counterphase can read their mail and calendars. For the page and the terminal. */

const GOOGLE = {
  name: 'Gmail',
  intro: 'Use a Google app password here, as your normal Google password won’t work. Paste one you already have, or create a new one below.',
  short: 'Use a Google app password here, as your normal Google password won’t work.',
  steps: [
    { text: 'Create an app password at Google', href: 'https://myaccount.google.com/apppasswords' },
    { text: 'Not available? Turn on 2-Step Verification first', href: 'https://myaccount.google.com/signinoptions/twosv' },
  ],
};
const APPLE = {
  name: 'iCloud',
  intro: 'Use an Apple app-specific password here, as your normal Apple password won’t work. Paste one you already have, or create a new one below.',
  short: 'Use an Apple app-specific password here, as your normal Apple password won’t work.',
  steps: [{ text: 'Create an app-specific password at Apple', href: 'https://account.apple.com/account/manage' }],
};
const HELP = { 'gmail.com': GOOGLE, 'googlemail.com': GOOGLE, 'icloud.com': APPLE, 'me.com': APPLE, 'mac.com': APPLE };
/** Calendar servers that take the same address and app password as the mail. */
const CALENDARS = {
  'icloud.com': 'caldav.icloud.com', 'me.com': 'caldav.icloud.com', 'mac.com': 'caldav.icloud.com',
  'fastmail.com': 'caldav.fastmail.com', 'fastmail.fm': 'caldav.fastmail.com', 'yahoo.com': 'caldav.calendar.yahoo.com',
  'gmx.net': 'caldav.gmx.net', 'gmx.de': 'caldav.gmx.net', 'web.de': 'caldav.web.de',
};

const domainOf = (address) => String(address).trim().toLowerCase().split('@')[1] || '';
const of = (table, address) => (Object.hasOwn(table, domainOf(address)) ? table[domainOf(address)] : null);

/** @param {string} address   Also half typed @returns {typeof GOOGLE | null} */
export const mailHelpFor = (address) => of(HELP, address);

/**
 * How the calendars of this address are reached. Google takes no app password for them, only the private address of each.
 * @param {string} address @returns {{ way: 'server', server: string } | { way: 'address' } | { way: 'ask' }}
 */
export function calendarWayFor(address) {
  if (mailHelpFor(address) === GOOGLE) return { way: 'address' };
  const server = of(CALENDARS, address);
  return server ? { way: 'server', server } : { way: 'ask' };
}
