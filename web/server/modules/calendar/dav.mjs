/** Reads and writes the calendars of one account on a CalDAV server (RFC 4791). Everything it answers is untrusted. */
import crypto from 'node:crypto';

import { AccountError } from '../../account-error.mjs';
import { parseXml } from '../../feed-parser.mjs';
import { cleanLine } from '../../text.mjs';
import { stamp } from './zone-block.mjs';

const DAY_MS = 86_400_000;
const BATCH = 50;
const MAX_CALENDARS = 40;
const MAX_OBJECTS = 20_000;

/** One year back and two ahead, and a little more for other time zones. */
export const KEPT = { before: 367 * DAY_MS, after: 733 * DAY_MS };

const XML = '<?xml version="1.0" encoding="utf-8"?>';
const NS = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/"';
const find = (...props) => `${XML}<d:propfind ${NS}><d:prop>${props.map((prop) => `<${prop}/>`).join('')}</d:prop></d:propfind>`;
const escapeXml = (text) => text.replace(/[<>&"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

const bare = (name) => name.slice(name.indexOf(':') + 1).toLowerCase();
const children = (node, name) => (node?.children || []).filter((child) => typeof child === 'object' && bare(child.name) === name);
const text = (node) => (node ? node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('') : '');
const within = (node, ...names) => names.reduce((at, name) => children(at, name)[0], node);

/** @returns {{ href: string, props: any }[]} */
function readAnswers({ body, url }) {
  let root;
  try {
    root = parseXml(body);
  } catch {
    throw new AccountError('temporary', 'The calendar server gave an answer that cannot be read.');
  }
  return children(root, 'response').slice(0, MAX_OBJECTS).flatMap((response) => {
    const stats = children(response, 'propstat');
    const good = stats.find((stat) => /\s2\d\d(?:\s|$)/.test(text(within(stat, 'status'))));
    try {
      const href = new URL(text(within(response, 'href')).trim(), url).href;
      return [{ href, props: within(good, 'prop') }];
    } catch {
      return [];
    }
  });
}

function judge(answer, allowed = [207]) {
  if (allowed.includes(answer.status)) return answer;
  if ([401, 403].includes(answer.status)) throw new AccountError('signin', 'The calendar server did not accept the sign-in details. Some providers ask for a password made for one app.');
  if (answer.status === 404 || answer.status === 405) throw new AccountError('attention', 'There is no calendar server at that address.');
  throw new AccountError('temporary', 'The calendar server cannot answer for now.');
}

/** @param {ReturnType<typeof import('./dav-request.mjs').openDav>} request @param {string} start   The address that the person entered */
export async function findCalendars(request, start) {
  const principalOf = async (address) => {
    const answer = await request('PROPFIND', address, { headers: { Depth: '0' }, body: find('d:current-user-principal', 'c:calendar-home-set', 'd:resourcetype') });
    if (answer.status !== 207) return { answer };
    const [first] = readAnswers(answer);
    const link = (name) => {
      const href = text(within(first?.props, name, 'href')).trim();
      return href && new URL(href, answer.url).href;
    };
    return { answer, principal: link('current-user-principal'), home: link('calendar-home-set') };
  };
  let found = await principalOf(start);
  if (!found.principal && !found.home && found.answer.status !== 401) found = await principalOf(new URL('/.well-known/caldav', start).href);
  if (!found.principal && !found.home) judge(found.answer, []);
  const home = found.home || (await principalOf(found.principal)).home;
  if (!home) throw new AccountError('attention', 'The calendar server did not say where the calendars are.');
  const list = judge(await request('PROPFIND', home, {
    headers: { Depth: '1' }, body: find('d:displayname', 'd:resourcetype', 'd:current-user-privilege-set', 'c:supported-calendar-component-set', 'a:calendar-color'),
  }));
  return readAnswers(list).filter(({ props }) => within(props, 'resourcetype', 'calendar') && takesEvents(props)).slice(0, MAX_CALENDARS).map(({ href, props }) => ({
    href,
    id: crypto.createHash('sha256').update(new URL(href).pathname).digest('hex').slice(0, 10),
    name: cleanLine(text(within(props, 'displayname')), 60) || 'Calendar',
    color: /^\s*(#[0-9a-f]{6})/i.exec(text(within(props, 'calendar-color')))?.[1].toLowerCase(),
    canWrite: canWrite(props),
  }));
}

function takesEvents(props) {
  const kinds = children(within(props, 'supported-calendar-component-set'), 'comp').map((comp) => comp.attrs.name);
  return !kinds.length || kinds.includes('VEVENT');
}

/** A server that says nothing about rights refuses a change itself, if it has to. */
function canWrite(props) {
  const rights = within(props, 'current-user-privilege-set');
  if (!rights) return true;
  return children(rights, 'privilege').some((right) => right.children.some((one) => typeof one === 'object' && ['all', 'write', 'write-content', 'bind'].includes(bare(one.name))));
}

/**
 * What changed in a calendar since `known`, by the mark that the server gives each event.
 * @param {ReturnType<typeof import('./dav-request.mjs').openDav>} request
 * @param {{ href: string, known: Map<string, { etag: string, text: string }>, now: number }} calendar
 * @returns {Promise<Map<string, { etag: string, text: string }>>}   By address, everything that takes place in the time that is kept
 */
export async function readObjects(request, { href, known, now }) {
  const range = `<c:time-range start="${stamp(now - KEPT.before)}Z" end="${stamp(now + KEPT.after)}Z"/>`;
  const answer = judge(await request('REPORT', href, {
    headers: { Depth: '1' },
    body: `${XML}<c:calendar-query ${NS}><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">${range}</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`,
  }));
  const found = new Map();
  const wanted = [];
  const tags = new Map(readAnswers(answer).filter(({ props, href: one }) => props && one !== href).map(({ href: one, props }) => [one, text(within(props, 'getetag')).trim()]));
  for (const [one, etag] of tags) {
    if (etag && known.get(one)?.etag === etag) found.set(one, known.get(one));
    else wanted.push(one);
  }
  for (let from = 0; from < wanted.length; from += BATCH) {
    const hrefs = wanted.slice(from, from + BATCH).map((one) => `<d:href>${escapeXml(new URL(one).pathname)}</d:href>`).join('');
    const batch = judge(await request('REPORT', href, { headers: { Depth: '1' }, body: `${XML}<c:calendar-multiget ${NS}><d:prop><d:getetag/><c:calendar-data/></d:prop>${hrefs}</c:calendar-multiget>` }));
    for (const { href: one, props } of readAnswers(batch)) {
      const data = text(within(props, 'calendar-data'));
      if (data && tags.has(one)) found.set(one, { etag: text(within(props, 'getetag')).trim() || tags.get(one), text: data });
    }
  }
  return found;
}

/** @returns {Promise<{ etag: string, text: string } | null>}   Null when it is not there */
export async function readObject(request, href) {
  const answer = await request('GET', href, { headers: { Accept: 'text/calendar' } });
  if ([404, 410].includes(answer.status)) return null;
  judge(answer, [200]);
  return { etag: String(answer.headers.etag || ''), text: answer.body };
}

/**
 * Writes one event, or removes it with `text: null`, only when it is still as we know it.
 * @param {ReturnType<typeof import('./dav-request.mjs').openDav>} request
 * @param {{ href: string, text: string | null, etag: string | null }} change   `etag` null for one that must not be there yet
 * @returns {Promise<'done' | 'changed'>}   `changed` when somebody else was first
 */
export async function writeObject(request, { href, text: body, etag }) {
  const condition = etag ? { 'If-Match': etag } : { 'If-None-Match': '*' };
  const answer = body === null
    ? await request('DELETE', href, { headers: condition })
    : await request('PUT', href, { headers: { ...condition, 'Content-Type': 'text/calendar; charset=utf-8' }, body });
  if ([200, 201, 204].includes(answer.status)) return 'done';
  if (answer.status === 412 || answer.status === 409) return 'changed';
  if (body === null && [404, 410].includes(answer.status)) return 'done';
  if (answer.status === 404) return 'changed';
  if (answer.status === 403) throw new AccountError('refused', 'The calendar server does not allow this change.');
  if (answer.status >= 400 && answer.status < 500 && answer.status !== 401 && answer.status !== 408 && answer.status !== 429) throw new AccountError('refused', 'The calendar server did not accept this event.');
  judge(answer, []);
}
