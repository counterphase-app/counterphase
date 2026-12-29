/**
 * Stand-ins for signing in with Google and Microsoft: their authorization and token servers, an IMAP and an SMTP server that check
 * the XOAUTH2 string, and Google's calendar server (CalDAV with a bearer token). All on this computer, with invented accounts.
 * No request ever goes to Google or Microsoft.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { startModules } from '../server/module-host.mjs';
import choices from '../server/modules/choices/index.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import signInModule from '../server/modules/sign-in/index.mjs';
import { createSignInKeeper } from '../server/sign-in/keeper.mjs';
import { LANDING, PROVIDERS } from '../server/sign-in/providers.mjs';
import { DAV_PASSWORD, DAV_USER, startCalendarServer } from './server-calendar-helpers.mjs';
import { fakeCredentials, message, startImap, T0, tempDir } from './server-mail-helpers.mjs';
import { startSmtp } from './smtp-server.mjs';

export const ORIGIN = 'http://127.0.0.1:5000';
/** In every token, so that a test can look for any of them anywhere. */
export const MARK = 'zq7tokn';
export const OUTLOOK = 'wren.example@outlook.com';
export const GMAIL = 'ada.example@gmail.com';
export const CLIENTS = Object.freeze({
  microsoft: { clientId: '11111111-2222-3333-4444-555555555555' },
  google: { clientId: 'invented-123.apps.googleusercontent.com', clientSecret: 'GOCSPX-invented-desktop' },
});

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const challengeOf = (verifier) => crypto.createHash('sha256').update(verifier).digest('base64url');

/** The authorization and token servers of both providers. `/ms/…` and `/g/…`. */
export async function startProvider(t) {
  let count = 0;
  let base = '';
  const state = {
    codes: new Map(), refresh: new Map(), access: new Map(), requests: [], revoked: [],
    /** Microsoft gives a new refresh token every time. */
    rotates: true, isDown: false, lifetime: 3600, person: GMAIL,
    /** What the person does on the provider's page: approves, as `email`, with `granted` (the scopes left ticked). @param {URL} url */
    approve(url, { email, granted } = {}) {
      const asked = url.searchParams;
      const code = `code-${(count += 1)}`;
      state.codes.set(code, {
        provider: url.pathname.startsWith('/ms/') ? 'microsoft' : 'google', email, scope: granted ?? asked.get('scope'),
        challenge: asked.get('code_challenge'), redirect: asked.get('redirect_uri'), clientId: asked.get('client_id'),
      });
      return code;
    },
  };
  const issue = (provider, email, scope) => {
    count += 1;
    const accessToken = `at-${MARK}-${provider}-${count}`;
    const refreshToken = `rt-${MARK}-${provider}-${count}`;
    state.access.set(accessToken, email);
    state.refresh.set(refreshToken, { provider, email, scope });
    return { accessToken, refreshToken };
  };
  const answer = (pathname, form) => {
    const provider = pathname.startsWith('/ms/') ? 'microsoft' : 'google';
    const client = CLIENTS[provider];
    if (pathname.endsWith('/revoke')) {
      state.revoked.push(form.get('token'));
      state.refresh.delete(form.get('token'));
      return [200, {}];
    }
    if (form.get('client_id') !== client.clientId) return [401, { error: 'invalid_client' }];
    if (provider === 'google' ? form.get('client_secret') !== client.clientSecret : form.has('client_secret')) return [401, { error: 'invalid_client' }];
    if (form.get('grant_type') === 'authorization_code') {
      const code = state.codes.get(form.get('code'));
      state.codes.delete(form.get('code'));
      if (!code || code.provider !== provider || code.redirect !== form.get('redirect_uri') || code.challenge !== challengeOf(form.get('code_verifier') || '')) return [400, { error: 'invalid_grant' }];
      const { accessToken, refreshToken } = issue(provider, code.email, code.scope);
      const scope = provider === 'microsoft' ? code.scope.split(' ').filter((one) => one.startsWith('https://')).join(' ') : code.scope;
      return [200, { token_type: 'Bearer', access_token: accessToken, refresh_token: refreshToken, expires_in: state.lifetime, scope, id_token: `${b64({ alg: 'none' })}.${b64(provider === 'microsoft' ? { preferred_username: code.email } : { email: code.email })}.x` }];
    }
    if (form.get('grant_type') === 'refresh_token') {
      const known = state.refresh.get(form.get('refresh_token'));
      if (!known || known.provider !== provider) return [400, { error: 'invalid_grant', error_description: 'AADSTS70000 the grant was revoked' }];
      const { accessToken, refreshToken } = issue(provider, known.email, known.scope);
      if (!state.rotates || provider === 'google') state.refresh.delete(refreshToken);
      return [200, { token_type: 'Bearer', access_token: accessToken, expires_in: state.lifetime, scope: known.scope, ...(state.rotates && provider === 'microsoft' ? { refresh_token: refreshToken } : {}) }];
    }
    return [400, { error: 'unsupported_grant_type' }];
  };
  const server = http.createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const { pathname } = new URL(request.url, 'http://127.0.0.1');
      // The provider's own page, for a test in a real browser: the person approves at once, as `state.person`, and goes back.
      // With no `state.person`, the person says no.
      if (request.method === 'GET' && pathname.endsWith('/authorize')) {
        const page = new URL(request.url, base);
        const back = new URL(page.searchParams.get('redirect_uri'));
        const said = state.person ? { code: state.approve(page, { email: state.person }) } : { error: 'access_denied' };
        back.search = new URLSearchParams({ ...said, state: page.searchParams.get('state') }).toString();
        response.writeHead(302, { Location: back.href });
        return response.end();
      }
      const form = new URLSearchParams(body);
      state.requests.push({ path: pathname, form: Object.fromEntries(form) });
      if (state.isDown) return request.socket.destroy();
      const [status, value] = answer(pathname, form);
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => new Promise((resolve) => { server.close(() => resolve(undefined)); server.closeAllConnections(); }));
  base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  /** As the server's own fetch: a form by POST, and the answer as bytes. */
  const fetchFn = async (url, { form, headers = {} } = {}) => {
    if (!String(url).startsWith(base)) throw new Error(`A test asked another server: ${url}`);
    const answered = await fetch(url, { method: 'POST', body: form, headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' } });
    return { status: answered.status, headers: {}, body: Buffer.from(await answered.arrayBuffer()), url };
  };
  return Object.assign(state, { base, fetchFn });
}

/** The IMAP server answers XOAUTH2 only with a live access token of that account. */
export async function startOauthImap(t, provider, { messages } = {}) {
  const seen = [];
  const imap = await startImap(t, {
    capabilities: 'IMAP4rev1 SASL-IR AUTH=XOAUTH2 MOVE UIDPLUS',
    messages: messages || [{ uid: 1, raw: message({ From: 'Noor <noor@example.net>', To: OUTLOOK, Subject: 'Lunch on Friday', Date: 'Sun, 13 Dec 2026 09:00:00 +0000', 'Message-ID': '<lunch@example.net>' }, 'Shall we?') }],
    answer(command, socket, tag) {
      const asked = /^AUTHENTICATE XOAUTH2 (\S+)$/.exec(command);
      if (!asked) return undefined;
      const text = Buffer.from(asked[1], 'base64').toString('utf8');
      const [, user, token] = /^user=([^\x01]+)\x01auth=Bearer ([^\x01]+)\x01\x01$/.exec(text) || [];
      seen.push({ user, token, isWellFormed: Boolean(user) });
      if (user && provider.access.get(token) === user) socket.write(`${tag} OK welcome\r\n`);
      else socket.write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
      return true;
    },
  });
  return Object.assign(imap, { seen });
}

/** The SMTP server takes AUTH XOAUTH2 with a live access token, and answers a refusal with a challenge first, as Google does. */
export async function startOauthSmtp(t, provider) {
  const smtp = await startSmtp(t, { offers: ['SIZE 1000000', 'AUTH XOAUTH2'] });
  smtp.seen = [];
  let isChallenged = false;
  smtp.answer = (line) => {
    if (isChallenged) {
      isChallenged = false;
      return '535 5.7.8 Username and Password not accepted';
    }
    const asked = /^AUTH XOAUTH2 (\S+)$/.exec(line);
    if (!asked) return undefined;
    const [, user, token] = /^user=([^\x01]+)\x01auth=Bearer ([^\x01]+)\x01\x01$/.exec(Buffer.from(asked[1], 'base64').toString('utf8')) || [];
    smtp.seen.push({ user, token });
    if (user && provider.access.get(token) === user) return '235 2.7.0 Accepted';
    isChallenged = true;
    return `334 ${Buffer.from('{"status":"400"}').toString('base64')}`;
  };
  return smtp;
}

/** Google's calendar server: the CalDAV stand-in behind a bearer token, at Google's address. */
export async function startGoogleCalendar(t, provider) {
  const dav = await startCalendarServer(t, { calendars: [{ path: 'home', name: 'Ada', events: {} }, { path: 'shared', name: 'Holidays', readOnly: true }] });
  const asked = [];
  const behind = dav.transport;
  const transport = async (url, request) => {
    if (url.hostname !== 'apidata.googleusercontent.com') throw new Error(`A test asked another server: ${url.hostname}`);
    const token = /^Bearer (\S+)$/.exec(request.headers.Authorization || '')?.[1];
    asked.push({ method: request.method, path: url.pathname, token });
    if (!token || provider.access.get(token) !== GMAIL) return { status: 401, headers: {}, body: '' };
    const own = url.pathname === `/caldav/v2/${encodeURIComponent(GMAIL)}/user` ? '/' : url.pathname;
    const basic = `Basic ${Buffer.from(`${DAV_USER}:${DAV_PASSWORD}`).toString('base64')}`;
    return behind(new URL(own, 'https://caldav.example.org'), { ...request, headers: { ...request.headers, Authorization: basic } });
  };
  return Object.assign(dav, { transport, asked });
}

/** The providers, with the stand-ins' addresses in place of the real ones. */
export function standInProviders(provider, imap, smtp) {
  const mail = () => ({ host: '127.0.0.1', port: imap.port, smtp: { host: '127.0.0.1', port: smtp.port } });
  return {
    microsoft: { ...PROVIDERS.microsoft, authorize: `${provider.base}/ms/authorize`, token: `${provider.base}/ms/token`, mail },
    google: { ...PROVIDERS.google, authorize: `${provider.base}/g/authorize`, token: `${provider.base}/g/token`, revoke: `${provider.base}/g/revoke`, mail },
  };
}

/** Mail, calendar and sign-in, as the page uses them, with every stand-in. */
export async function openSignIn(t, { clients = CLIENTS, dataDir, credentials = fakeCredentials(), clock = { at: T0 }, ...more } = {}) {
  dataDir ||= await tempDir(t);
  const provider = more.provider || await startProvider(t);
  const imap = more.imap || await startOauthImap(t, provider);
  const smtp = more.smtp || await startOauthSmtp(t, provider);
  const calendar = more.calendar || await startGoogleCalendar(t, provider);
  const now = () => clock.at;
  const keeper = createSignInKeeper({ credentials, fetchFn: provider.fetchFn, now, clients: () => clients, providers: standInProviders(provider, imap, smtp) });
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  const store = await openFeedStore({ dataDir, now });
  const doors = openDoors(store);
  const warnings = [];
  const started = await startModules([
    choices, createMailModule({ credentials, tickMs: 5, imapOptions: { plainLoopback: true } }), createCalendarModule({ credentials, tickMs: 100_000, transport: calendar.transport }), signInModule,
  ], { dataDir, store, doors, now, fetchFn: more.fetchFn || provider.fetchFn, signIns: keeper, readConfig: async () => ({}), getFeeds: async () => [], onWarning: (text) => warnings.push(text) });
  let isStopped = false;
  const stop = async () => {
    if (isStopped) return;
    isStopped = true;
    await started.stop();
    await store.close();
  };
  t.after(stop);
  const call = async (route, body, by = 'person') => {
    const [name, query = ''] = route.split('?');
    const methods = started.getRoutes(`/api/${name}`);
    return (await methods[body === undefined ? 'GET' : 'POST'].handle({ body, query: new URLSearchParams(query), by })).body;
  };
  /** Start, let the stand-in act as the person on the provider's page, and come back. */
  async function signIn(which, { parts, address, email = which === 'google' ? GMAIL : OUTLOOK, granted, error, state } = {}) {
    const { id, url } = await call('sign-in/start', { provider: which, origin: ORIGIN, ...(parts ? { parts } : {}), ...(address ? { address } : {}) });
    const page = new URL(url);
    const back = error ? { state: state ?? page.searchParams.get('state'), error } : { state: state ?? page.searchParams.get('state'), code: provider.approve(page, { email, granted }) };
    const words = await started.land(LANDING, new URLSearchParams(back));
    return { id, page, words, progress: await call(`sign-in/progress?id=${encodeURIComponent(id)}`) };
  }
  return { dataDir, credentials, clock, store, doors, started, keeper, provider, imap, smtp, calendar, warnings, call, signIn, stop };
}

export async function until(check, what = 'condition') {
  for (let i = 0; i < 500; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out: ${what}`);
}
