/**
 * One account: a calendar by its private address, a file, or a server with calendars. The address of a calendar is a
 * secret, like a password.
 */
import { CounterphaseError } from '../../errors.mjs';
import { AccountError } from '../../account-error.mjs';
import { openDav } from './dav-request.mjs';
import { findCalendars, readObjects } from './dav.mjs';
import { parseCalendar } from './ics.mjs';

const DAY_MS = 86_400_000;
export const CALENDAR_DAYS = 14;
const MAX_LISTED = 100;

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/** @param {any} body  What the person entered: the address of a calendar, a server with a user name and password, or a file */
export function readCalendarForm(body) {
  if (body.text !== undefined) return readFileForm(body);
  const isServer = body.kind === 'dav';
  const typed = typeof body.url === 'string' ? body.url.trim() : '';
  const address = isServer && typed && !/^[a-z][\w+.-]*:/i.test(typed) ? `https://${typed}` : typed.replace(/^webcals?:\/\//i, 'https://');
  let url;
  try {
    url = new URL(address);
  } catch {
    throw invalid(isServer ? 'Enter the address of the calendar server, such as caldav.example.org.' : 'Enter the address of the calendar. It usually starts with https:// or webcal://.');
  }
  // The address itself gives access, so it must not travel in the open.
  if (url.protocol !== 'https:') throw invalid(isServer ? 'Only calendar servers with encryption (https://) are supported.' : 'Only calendar addresses that start with https:// or webcal:// are supported.');
  if (url.username || url.password) throw invalid('Addresses that contain a user name or password are not supported.');
  if (url.href.length > 1000) throw invalid('That address is too long.');
  if (!isServer) return { signIn: { url: url.href }, label: 'Calendar' };
  const user = typeof body.user === 'string' ? body.user.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!user || !password || user.length > 300 || password.length > 1000 || /[\r\n\0:]/.test(user)) throw invalid('Enter the user name and the password.');
  return { signIn: { kind: 'dav', url: url.href, user, password }, label: user };
}

/**
 * A Google account's calendars, joined by signing in: its calendar server (CalDAV), with the access token in place of a password.
 * Such calendars can be changed, as far as Google allows for each one.
 * @param {import('../../sign-in/keeper.mjs').Claim} claim @param {Record<string, import('../../sign-in/providers.mjs').Provider>} providers
 */
export function readSignedInCalendar(claim, providers) {
  const url = providers?.[claim.provider]?.calendar?.(claim.address);
  if (!url) throw invalid('This account’s calendar cannot be connected by signing in.');
  const { address, provider, key } = claim;
  return { signIn: { kind: 'dav', url, user: address, oauth: { provider, key, address }, accessToken: claim.accessToken }, label: address };
}

function readFileForm({ text, name }) {
  if (typeof text !== 'string' || !parseCalendar(text)) throw invalid('That file is not a calendar. Calendar files usually end in .ics.');
  return { signIn: { kind: 'file' }, label: (typeof name === 'string' ? name : '').replace(/\.ics$/i, '') || 'Calendar file', memory: { text } };
}

/**
 * Reads one account and leaves what it found in `memory.found`, for the calendar book.
 * @param {{
 *   signIn: any, id: string, label: string, leftOut?: string[], now: number, signal: AbortSignal, memory: Record<string, any>,
 *   fetchFn: typeof import('../../safe-fetch.mjs').safeFetch, transport?: any, book: ReturnType<typeof import('./book.mjs').openCalendarBook>,
 * }} options   `memory` keeps the last version between two checks
 */
export async function readAccount(options) {
  const { signIn, memory, book } = options;
  const mark = book.mark();
  const read = { dav: readServer, file: readFile }[signIn.kind] || readWeb;
  memory.found = { ...(await read(options)), mark };
}

/** A calendar that is one file. Its address inside the account says nothing about where it came from. */
function oneCalendar({ id, label }, kind, text) {
  const calendar = `${id}/main`;
  return { calendars: [{ id: calendar, account: id, kind, name: label, canWrite: false }], objects: [{ calendar, account: id, href: 'main', etag: '', text }] };
}

/** The person gave the file itself, so there is nothing to look for again. */
async function readFile(options) {
  const text = options.memory.text ?? options.book.object(`${options.id}/main`, 'main')?.text;
  if (text === undefined) throw new AccountError('attention', 'The file is no longer here. Add it again.');
  return oneCalendar(options, 'file', text);
}

/** The names of the calendars on a server, and no events. @param {any} signIn @param {{ signal: AbortSignal, transport?: any }} options */
export async function listCalendars(signIn, options) {
  const found = await findCalendars(openDav(signIn, options), signIn.url);
  if (!found.length) throw new AccountError('attention', 'There are no calendars on that server.');
  return found.map(({ id, name, color }) => ({ id, name, ...(color ? { color } : {}) }));
}

async function readServer({ id, label, signIn, signal, now, book, transport, leftOut = [] }) {
  const request = openDav(signIn, { signal, transport });
  const all = await findCalendars(request, signIn.url);
  if (!all.length) throw new AccountError('attention', 'There are no calendars on that server.');
  const found = all.filter((one) => !leftOut.includes(one.id));
  if (!found.length) throw new AccountError('attention', 'Choose at least one calendar.');
  const calendars = [];
  const objects = [];
  for (const { id: own, href, name, color, canWrite } of found) {
    const calendar = `${id}/${own}`;
    const known = new Map(book.storedObjects(calendar).map((one) => [one.href, one]));
    calendars.push({ id: calendar, account: id, kind: 'dav', name: name || label, href, ...(color ? { color } : {}), canWrite });
    for (const [one, { etag, text }] of await readObjects(request, { href, known, now })) objects.push({ calendar, account: id, href: one, etag, text });
  }
  return { calendars, objects };
}

async function readWeb(options) {
  const { signIn, signal, fetchFn, memory } = options;
  const headers = {
    Accept: 'text/calendar, */*;q=0.1',
    ...(memory.etag ? { 'If-None-Match': memory.etag } : {}),
    ...(memory.modified ? { 'If-Modified-Since': memory.modified } : {}),
  };
  let answer;
  try {
    answer = await fetchFn(signIn.url, { headers, signal });
  } catch (err) {
    if (signal.aborted) throw new AccountError('stopped', 'Stopped.');
    const isAddress = ['invalid_url', 'private_address'].includes(err.code);
    throw new AccountError(isAddress ? 'attention' : 'temporary', err instanceof CounterphaseError ? err.message : 'The calendar could not be reached.');
  }
  if (!answer.url.startsWith('https://')) throw new AccountError('attention', 'The calendar moved to an address without encryption, so it is not read.');
  if (answer.status === 200) {
    const text = answer.body.toString('utf8');
    if (!parseCalendar(text)) throw new AccountError('attention', 'That address did not give a calendar. Use the address for subscribing, which often ends in .ics.');
    Object.assign(memory, { text, etag: answer.headers.etag, modified: answer.headers['last-modified'] });
  } else if (answer.status !== 304 || memory.text === undefined) {
    const isGone = [401, 403, 404, 410].includes(answer.status);
    throw new AccountError(isGone ? 'attention' : 'temporary', isGone ? 'Counterphase couldn’t open this calendar. Check the subscription link.' : 'The calendar could not be read for now.');
  }
  return oneCalendar(options, 'web', memory.text);
}

/**
 * The events of the next days as items, for the Brief, search and AI.
 * @param {import('./book.mjs').Calendar[]} calendars   Those that are shown @param {(calendar: string, range: { from: number, to: number, timeZone?: string }) => { events: any[], unread: number }} listOf
 * @param {{ now: number, timeZone?: string }} options
 */
export function toEntries(calendars, listOf, { now, timeZone }) {
  let unread = 0;
  const all = calendars.flatMap(({ id, kind, name }) => {
    const found = listOf(id, { from: now, to: now + CALENDAR_DAYS * DAY_MS, timeZone });
    unread += found.unread;
    return found.events.map((event) => ({ event, id: externalIdOf(kind, id, event), name, calendar: id }));
  });
  all.sort((a, b) => a.event.start - b.event.start);
  return { entries: all.slice(0, MAX_LISTED).map(({ event, id, name, calendar }) => {
    const entry = toEntry(event, name, timeZone);
    return { ...entry, externalId: id, extra: { ...entry.extra, event: `${calendar} ${event.id}` } };
  }), unread };
}

/** The same event can be in two calendars of one account. A subscription has only one. */
export const externalIdOf = (kind, calendar, event) => (kind === 'dav' ? `${calendar.split('/')[1]} ${event.id}` : event.id);

function toEntry({ title, start, end, allDay, place, description, organizer, url }, label, timeZone) {
  const when = describeTime({ start, end, allDay }, timeZone);
  return {
    kind: 'event',
    sourceLabel: label,
    title,
    author: organizer || label,
    excerpt: [when, place].filter(Boolean).join(' · '),
    body: [[when, place].filter(Boolean).join('\n'), description].filter(Boolean).join('\n\n'),
    ...(url ? { url } : {}),
    publishedAt: start,
    extra: { when, startsAt: start, endsAt: end, allDay, ...(place ? { place } : {}) },
  };
}

/** `Mon 14 Dec, 10:00 to 11:30`, in the time of this computer. */
export function describeTime({ start, end, allDay }, timeZone) {
  const day = (time) => new Date(time).toLocaleDateString('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
  const clock = (time) => new Date(time).toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
  if (allDay) {
    const last = day(end - 1);
    return day(start) === last ? `${last}, all day` : `${day(start)} to ${last}`;
  }
  if (end <= start) return `${day(start)}, ${clock(start)}`;
  return day(start) === day(end) ? `${day(start)}, ${clock(start)} to ${clock(end)}` : `${day(start)}, ${clock(start)} to ${day(end)}, ${clock(end)}`;
}
