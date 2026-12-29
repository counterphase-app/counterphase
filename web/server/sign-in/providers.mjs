/**
 * The two providers whose accounts are joined by signing in on their own page rather than with an app password. What each
 * one asks for is checked against its documentation in docs/web-sign-in.md.
 *
 * Tests replace the addresses with stand-ins on this computer. Nothing else may: the addresses are not configuration.
 */

/** Where the browser comes back to, on this server's own port. Microsoft and Google both accept any port on a loopback address. */
export const LANDING = '/signed-in/account';

const OUTLOOK_IMAP = 'https://outlook.office.com/IMAP.AccessAsUser.All';
const OUTLOOK_SMTP = 'https://outlook.office.com/SMTP.Send';
const GOOGLE_CALENDAR = 'https://www.googleapis.com/auth/calendar';
const GOOGLE_MAIL = 'https://mail.google.com/';
/** Outlook.com addresses send through Outlook.com's own server. Other Microsoft 365 addresses use the Office 365 one. */
const CONSUMER = /@(outlook|hotmail|live|msn)\.[a-z.]{2,6}$/i;

/**
 * @typedef {'mail' | 'calendar'} Part
 * @typedef {{
 *   id: 'microsoft' | 'google', name: string,
 *   authorize: string, token: string, revoke: string | null,
 *   loopback: string,   The host name in the address the browser comes back to
 *   parts: Part[],   What an account of this provider can bring
 *   scopes: (parts: Part[]) => string[],   What to ask for at the start
 *   refreshScope: string | null,   What to ask for when a new access token is wanted. Microsoft wants one resource at a time
 *   granted: (scope: string, asked: string[]) => Record<Part, boolean>,   What the person allowed
 *   extra: Record<string, string>,
 *   usesSecret: boolean,
 *   mail?: (address: string) => { host: string, port: number, smtp: { host: string, port: number } },
 *   calendar?: (address: string) => string,   The CalDAV address where the person's calendars are found
 * }} Provider
 */

/** @type {Record<'microsoft' | 'google', Provider>} */
export const PROVIDERS = Object.freeze({
  microsoft: {
    id: 'microsoft',
    name: 'Microsoft',
    // `common` takes Outlook.com and work or school accounts, as the Mac app does (docs/outlook-oauth.md).
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    // Microsoft has no address where a public client gives a refresh token back. Signing out deletes it here.
    revoke: null,
    // An http address on 127.0.0.1 can only be registered through the app manifest; `localhost` can be added on the page.
    loopback: 'localhost',
    parts: ['mail'],
    scopes: () => ['openid', 'email', 'profile', 'offline_access', OUTLOOK_IMAP, OUTLOOK_SMTP],
    refreshScope: `offline_access ${OUTLOOK_IMAP} ${OUTLOOK_SMTP}`,
    // The answer names the Outlook rights that were given. One without a list is taken as all that was asked.
    granted: (scope) => ({ mail: !scope || /IMAP\.AccessAsUser\.All/i.test(scope), calendar: false }),
    extra: { prompt: 'select_account', response_mode: 'query' },
    usesSecret: false,
    mail: (address) => ({
      host: 'outlook.office365.com', port: 993,
      smtp: CONSUMER.test(address) ? { host: 'smtp-mail.outlook.com', port: 587 } : { host: 'smtp.office365.com', port: 587 },
    }),
  },
  google: {
    id: 'google',
    name: 'Google',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    revoke: 'https://oauth2.googleapis.com/revoke',
    loopback: '127.0.0.1',
    parts: ['mail', 'calendar'],
    scopes: (parts) => ['openid', 'email', ...(parts.includes('calendar') ? [GOOGLE_CALENDAR] : []), ...(parts.includes('mail') ? [GOOGLE_MAIL] : [])],
    refreshScope: null,
    // Google lets the person untick each right on its page, and says in `scope` which ones are left.
    granted: (scope) => {
      const given = scope.split(' ');
      return { mail: given.includes(GOOGLE_MAIL), calendar: given.includes(GOOGLE_CALENDAR) };
    },
    extra: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false' },
    usesSecret: true,
    mail: () => ({ host: 'imap.gmail.com', port: 993, smtp: { host: 'smtp.gmail.com', port: 465 } }),
    // The primary calendar's id is the address itself.
    calendar: (address) => `https://apidata.googleusercontent.com/caldav/v2/${encodeURIComponent(address)}/user`,
  },
});

export const PROVIDER_IDS = Object.freeze(/** @type {('microsoft' | 'google')[]} */ (Object.keys(PROVIDERS)));
