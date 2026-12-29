/** A small calendar server (CalDAV) on this computer, with invented calendars, and Counterphase's calendar part beside it. */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { listEvents, parseCalendar } from '../server/modules/calendar/ics.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { startModules } from '../server/module-host.mjs';
import { fakeCredentials, T0, tempDir } from './server-mail-helpers.mjs';

export const DAV_USER = 'ada@example.org';
export const DAV_PASSWORD = 'invented-7421';
export const HOST = 'https://caldav.example.org';

export const vevent = (...lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
export const vcalendar = (...blocks) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...blocks, 'END:VCALENDAR', ''].join('\r\n');

const esc = (text) => text.replace(/[<>&]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[ch]);

/**
 * @param {any} t
 * @param {{ calendars?: { path: string, name: string, color?: string, readOnly?: boolean, events?: Record<string, string> }[], port?: number }} [options]
 */
export async function startCalendarServer(t, { calendars = [{ path: 'home', name: 'Home', events: {} }], port = 0 } = {}) {
  const state = {
    /** path -> { text, etag } */
    files: new Map(), log: [], calendars,
    /** `lose` takes the next answer away after the work is done, `drop` before it. */
    lose: 0, drop: 0, isDown: false, password: DAV_PASSWORD,
  };
  const put = (file, text) => state.files.set(file, { text, etag: `"${crypto.randomBytes(6).toString('hex')}"` });
  for (const { path: own, events = {} } of calendars) for (const [name, text] of Object.entries(events)) put(`/cal/${own}/${name}.ics`, text);

  const prop = (href, inner) => `<D:response><D:href>${href}</D:href><D:propstat><D:prop>${inner}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
  const multi = (inner) => ({ status: 207, body: `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:A="http://apple.com/ns/ical/">${inner}</D:multistatus>` });
  const stampAt = (text) => Date.UTC(...text.match(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/).slice(1).map((part, index) => Number(part) - (index === 1 ? 1 : 0)));

  function answer({ method, url, headers, body }) {
    if (headers.authorization !== `Basic ${Buffer.from(`${DAV_USER}:${state.password}`).toString('base64')}`) return { status: 401 };
    const own = calendars.find((one) => url.startsWith(`/cal/${one.path}/`));
    if (method === 'PROPFIND') {
      if (url === '/') return multi(prop('/', '<D:current-user-principal><D:href>/me/</D:href></D:current-user-principal>'));
      if (url === '/me/') return multi(prop('/me/', '<C:calendar-home-set><D:href>/cal/</D:href></C:calendar-home-set>'));
      if (url === '/cal/') {
        return multi(prop('/cal/', '<D:resourcetype><D:collection/></D:resourcetype>') + calendars.map((one) => prop(`/cal/${one.path}/`, `
          <D:displayname>${esc(one.name)}</D:displayname><D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
          <D:current-user-privilege-set><D:privilege><D:read/></D:privilege>${one.readOnly ? '' : '<D:privilege><D:write/></D:privilege>'}</D:current-user-privilege-set>
          <C:supported-calendar-component-set><C:comp name="${one.kind || 'VEVENT'}"/></C:supported-calendar-component-set>${one.color ? `<A:calendar-color>${one.color}</A:calendar-color>` : ''}`)).join(''));
      }
      return { status: 404 };
    }
    if (method === 'REPORT' && own) {
      const files = [...state.files].filter(([file]) => file.startsWith(url));
      if (body.includes('calendar-multiget')) {
        const wanted = [...body.matchAll(/<d:href>(.*?)<\/d:href>/g)].map(([, href]) => href);
        return multi(files.filter(([file]) => wanted.includes(file)).map(([file, { text, etag }]) => prop(file, `<D:getetag>${esc(etag)}</D:getetag><C:calendar-data>${esc(text)}</C:calendar-data>`)).join(''));
      }
      const [, start, end] = /start="(.*?)" end="(.*?)"/.exec(body);
      const isIn = ({ text }) => listEvents(parseCalendar(text), { from: stampAt(start), to: stampAt(end), timeZone: 'UTC' }).events.length > 0;
      return multi(files.filter(([, file]) => isIn(file)).map(([file, { etag }]) => prop(file, `<D:getetag>${esc(etag)}</D:getetag>`)).join(''));
    }
    const file = state.files.get(url);
    if (method === 'GET') return file ? { status: 200, body: file.text, headers: { ETag: file.etag } } : { status: 404 };
    if (own?.readOnly) return { status: 403 };
    if (headers['if-none-match'] === '*' && file) return { status: 412 };
    if (headers['if-match'] && headers['if-match'] !== file?.etag) return { status: 412 };
    if (method === 'PUT' && own) {
      put(url, body);
      return { status: file ? 204 : 201, headers: { ETag: state.files.get(url).etag } };
    }
    if (method === 'DELETE') return { status: state.files.delete(url) ? 204 : 404 };
    return { status: 405 };
  }

  const server = http.createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const { method, url, headers } = request;
      state.log.push(`${method} ${url}`);
      if (state.isDown || (state.drop > 0 && state.drop--)) return request.socket.destroy();
      const { status, body: text = '', headers: more = {} } = answer({ method, url, headers, body });
      if (['PUT', 'DELETE'].includes(method) && state.lose > 0 && state.lose--) return request.socket.destroy();
      response.writeHead(status, more);
      response.end(text);
    });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  t?.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));

  /** Counterphase asks `https://caldav.example.org`, and this brings it here. */
  const transport = (url, { method, headers, body, signal }) => new Promise((resolve, reject) => {
    if (url.hostname !== new URL(HOST).hostname) return reject(new Error('Another server was asked.'));
    const request = http.request({ host: '127.0.0.1', port: server.address().port, path: url.pathname, method, headers: { ...headers, ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }) }, signal }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: text }));
    });
    request.on('error', reject);
    request.end(body);
  });
  return { state, transport, put: (own, name, text) => put(`/cal/${own}/${name}.ics`, text), texts: () => [...state.files.values()].map(({ text }) => text) };
}

/** The calendar part alone, with a store, as the person uses it. */
export async function startCalendars(t, { server, dataDir, credentials = fakeCredentials(), clock = { at: T0 }, fetchFn = async () => { throw new Error('offline'); }, modules = [], tickMs = 100_000 } = {}) {
  dataDir ||= await tempDir(t);
  const now = () => clock.at;
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  const store = await openFeedStore({ dataDir, now });
  const doors = openDoors(store);
  const started = await startModules([createCalendarModule({ credentials, tickMs, transport: server?.transport }), ...modules], {
    dataDir, store, doors, now, fetchFn, readConfig: async () => ({}), getFeeds: async () => [], onWarning: (message) => { throw new Error(message); },
  });
  let isStopped = false;
  const stop = async () => {
    if (isStopped) return;
    isStopped = true;
    await started.stop();
    await store.close();
  };
  t.after(stop);
  const call = async (route, body, by = 'person') => (await started.getRoutes(`/api/${route}`)[body === undefined ? 'GET' : 'POST'].handle({ body, by, query: new URLSearchParams() })).body;
  return {
    dataDir, credentials, clock, store, doors, stop, started, call,
    connect: () => call('calendar/accounts', { kind: 'dav', ai: 'none', url: 'caldav.example.org', user: DAV_USER, password: DAV_PASSWORD, label: 'Ada' }),
    range: (from, to, zone = 'Europe/London') => call('calendar/range', { from: Date.parse(from), to: Date.parse(to), zone }),
    items: () => started.decorate(store.listItems([])),
  };
}
