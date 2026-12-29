// SECURITY REVIEW REQUIRED
/**
 * Signing in with Microsoft and Google for mail and calendar: the flow in the browser, what is asked, where each token goes and
 * where it never goes, staying signed in, signing out, and the older ways that must keep working. Stand-ins only, see
 * sign-in-stand-ins.mjs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createCredentialStore } from '../server/credentials.mjs';
import { createLiveServer } from '../server/live-server.mjs';
import { LANDED } from '../server/modules/sign-in/index.mjs';
import { outletOf } from '../server/modules/mail/outlet.mjs';
import { transmit } from '../server/modules/mail/smtp.mjs';
import { readClients, readSections } from '../server/sign-in/clients.mjs';
import { createSignInKeeper, keyOf } from '../server/sign-in/keeper.mjs';
import { LANDING } from '../server/sign-in/providers.mjs';
import { vcalendar, vevent } from './server-calendar-helpers.mjs';
import { fakeCredentials, message, PASSWORD, startImap, tempDir, USER } from './server-mail-helpers.mjs';
import { CLIENTS, GMAIL, MARK, openSignIn, ORIGIN, OUTLOOK, startProvider, until } from './sign-in-stand-ins.mjs';

const LONDON = 'Europe/London';
const DECEMBER = { from: Date.parse('2026-12-01T00:00Z'), to: Date.parse('2027-01-01T00:00Z'), zone: LONDON };
const signInEntries = (credentials) => [...credentials.secrets.keys()].filter((name) => name.startsWith('signin-')).sort();
const send = (signIn, to = 'noor@example.net') => transmit(outletOf(signIn), {
  from: signIn.address, recipients: [to], raw: `From: ${signIn.address}\r\nTo: ${to}\r\nSubject: Hi\r\n\r\nHello.\r\n`,
}, { beforeText() {}, plainLoopback: true, answerMs: 2000, acceptMs: 2000 });

test('Microsoft: Outlook mail by signing in, read over IMAP and sent over SMTP with XOAUTH2', async (t) => {
  const app = await openSignIn(t);
  const { id, page, words, progress } = await app.signIn('microsoft');
  const asked = page.searchParams;
  assert.equal(page.origin + page.pathname, `${app.provider.base}/ms/authorize`);
  assert.deepEqual(
    ['client_id', 'response_type', 'redirect_uri', 'code_challenge_method', 'prompt'].map((name) => asked.get(name)),
    [CLIENTS.microsoft.clientId, 'code', 'http://localhost:5000/signed-in/account', 'S256', 'select_account'],
  );
  assert.deepEqual(asked.get('scope').split(' '), ['openid', 'email', 'profile', 'offline_access', 'https://outlook.office.com/IMAP.AccessAsUser.All', 'https://outlook.office.com/SMTP.Send']);
  assert.match(asked.get('code_challenge'), /^[\w-]{43}$/);
  assert.equal(asked.has('client_secret'), false);
  assert.equal(words, LANDED['signed-in']);
  assert.deepEqual(progress, { state: 'ready', provider: 'microsoft', parts: ['mail'], address: OUTLOOK, granted: { mail: true } });

  const exchange = app.provider.requests.find(({ form }) => form.grant_type === 'authorization_code');
  assert.equal(exchange.form.redirect_uri, 'http://localhost:5000/signed-in/account');
  assert.equal('client_secret' in exchange.form, false, 'a public client has no secret');

  const overview = await app.call('mail/accounts', { type: 'mail', signIn: id, ai: 'none' });
  const [account] = overview.accounts;
  assert.deepEqual([account.label, account.state, account.signsInWith, account.address, account.ai], ['outlook.com', 'ok', 'microsoft', OUTLOOK, 'none']);
  assert.equal(account.items, 1);
  assert.deepEqual(app.imap.seen.map(({ user, isWellFormed }) => [user, isWellFormed]), [[OUTLOOK, true]]);
  assert.equal(app.imap.seen[0].token, [...app.provider.access.keys()][0], 'the access token from the sign-in');

  // What is stored: in the account's entry the servers and which sign-in it uses; the refresh token only in its own entry.
  const kept = JSON.parse(app.credentials.secrets.get(`account-${account.id}`));
  assert.deepEqual(kept, { host: '127.0.0.1', port: app.imap.port, user: OUTLOOK, address: OUTLOOK, smtp: { host: '127.0.0.1', port: app.smtp.port }, oauth: { provider: 'microsoft', key: keyOf('microsoft', OUTLOOK), address: OUTLOOK } });
  assert.deepEqual(signInEntries(app.credentials), [`signin-${keyOf('microsoft', OUTLOOK)}`]);
  assert.match(app.credentials.secrets.get(`signin-${keyOf('microsoft', OUTLOOK)}`), new RegExp(`^1\\|rt-${MARK}-microsoft-`));

  // Sending uses the same sign-in, through the existing path.
  await send(await signInOf(app, account.id));
  assert.equal(app.smtp.accepted.length, 1);
  assert.deepEqual(app.smtp.seen.map(({ user }) => user), [OUTLOOK]);
});

test('Google: one sign-in brings Gmail and a calendar that takes new, changed and deleted events', async (t) => {
  const app = await openSignIn(t);
  const { id, page, progress } = await app.signIn('google', { parts: ['mail', 'calendar'] });
  const asked = page.searchParams;
  assert.deepEqual(
    ['redirect_uri', 'access_type', 'prompt', 'code_challenge_method'].map((name) => asked.get(name)),
    ['http://127.0.0.1:5000/signed-in/account', 'offline', 'consent', 'S256'],
  );
  assert.deepEqual(asked.get('scope').split(' '), ['openid', 'email', 'https://www.googleapis.com/auth/calendar', 'https://mail.google.com/']);
  assert.deepEqual(progress.granted, { mail: true, calendar: true });
  const exchange = app.provider.requests.find(({ form }) => form.grant_type === 'authorization_code');
  assert.equal(exchange.form.client_secret, CLIENTS.google.clientSecret, 'Google’s desktop client sends its second value');

  await app.call('mail/accounts', { type: 'mail', signIn: id, ai: 'none' });
  const { accounts } = await app.call('mail/accounts', { type: 'calendar', signIn: id, ai: 'none' });
  assert.deepEqual(accounts.map(({ type, state, signsInWith }) => [type, state, signsInWith]), [['mail', 'ok', 'google'], ['calendar', 'ok', 'google']]);
  assert.deepEqual(signInEntries(app.credentials), [`signin-${keyOf('google', GMAIL)}`], 'mail and calendar share one sign-in');
  assert.equal(app.provider.requests.filter(({ form }) => form.grant_type).length, 1, 'no second token request');

  const range = await app.call('calendar/range', DECEMBER);
  assert.deepEqual(range.calendars.map(({ name, kind, canWrite }) => [name, kind, canWrite]), [['Ada', 'dav', true], ['Holidays', 'dav', false]]);
  assert.ok(app.calendar.asked.every(({ token }) => token === [...app.provider.access.keys()][0]), 'every calendar request has the bearer token');

  const added = await app.call('calendar/change', { action: 'add', zone: LONDON, wanted: { title: 'Dentist', start: '2026-12-18T09:30' } });
  assert.equal(added.state, 'done');
  assert.deepEqual(app.calendar.texts().filter((text) => text.includes('SUMMARY:Dentist')).length, 1);
  const event = (await app.call('calendar/range', DECEMBER)).events.find(({ title }) => title === 'Dentist');
  const where = { calendar: event.calendar, href: event.href, key: event.key, zone: LONDON };
  assert.equal((await app.call('calendar/change', { action: 'change', ...where, wanted: { title: 'Dentist, moved' } })).state, 'done');
  assert.ok(app.calendar.texts().some((text) => text.includes('SUMMARY:Dentist\\, moved')));
  const moved = (await app.call('calendar/range', DECEMBER)).events.find(({ title }) => title === 'Dentist, moved');
  assert.equal((await app.call('calendar/change', { action: 'remove', calendar: moved.calendar, href: moved.href, key: moved.key, zone: LONDON })).state, 'done');
  assert.equal(app.calendar.texts().some((text) => text.includes('Dentist')), false);
  assert.deepEqual(app.calendar.asked.filter(({ method }) => ['PUT', 'DELETE'].includes(method)).map(({ method }) => method), ['PUT', 'PUT', 'DELETE']);
});

test('an answer without the right state, or a second one, does nothing', async (t) => {
  const app = await openSignIn(t);
  const { id, words, progress } = await app.signIn('microsoft', { state: 'somebody-else' });
  assert.equal(words, LANDED.unknown);
  assert.equal(progress.state, 'waiting', 'without its state nobody can end it');
  assert.equal(app.provider.requests.length, 0, 'nothing was asked of the provider');
  await assert.rejects(app.call('mail/accounts', { type: 'mail', signIn: id, ai: 'none' }), /sign-in is over/);

  const done = await app.signIn('microsoft');
  assert.equal(done.progress.state, 'ready');
  const again = await app.started.land(LANDING, new URLSearchParams({ state: done.page.searchParams.get('state'), code: 'code-again' }));
  assert.equal(again, LANDED.unknown, 'each sign-in ends once');
  assert.equal(app.provider.requests.length, 1);
  assert.equal(await app.started.land(LANDING, new URLSearchParams()), LANDED.unknown);
});

test('cancelled, refused, permission left out, wrong account and too late each say what to do', async (t) => {
  const app = await openSignIn(t);
  const cancelled = await app.signIn('google', { error: 'access_denied' });
  assert.equal(cancelled.words, LANDED.failed);
  assert.deepEqual([cancelled.progress.state, cancelled.progress.kind, cancelled.progress.problem], ['failed', 'cancelled', 'Signing in was cancelled. Nothing was connected.']);
  await assert.rejects(app.call('mail/accounts', { type: 'mail', signIn: cancelled.id, ai: 'none' }), /sign-in is over/);

  const declined = await app.signIn('microsoft', { error: 'access_denied' });
  assert.equal(declined.progress.kind, 'cancelled');
  const refused = await app.signIn('microsoft', { error: 'consent_required' });
  assert.deepEqual([refused.progress.kind, refused.progress.problem], ['refused', 'Permission was not given, so nothing was connected. Try again and allow access.']);

  const nothing = await app.signIn('google', { parts: ['mail', 'calendar'], granted: 'openid email' });
  assert.deepEqual([nothing.progress.kind, nothing.progress.problem], ['permission', 'Counterphase needs permission to read your mail or calendar to connect this account. Sign in again and leave that box ticked.']);

  const onlyCalendar = await app.signIn('google', { parts: ['mail', 'calendar'], granted: 'openid email https://www.googleapis.com/auth/calendar' });
  assert.deepEqual(onlyCalendar.progress.granted, { mail: false, calendar: true });
  await assert.rejects(app.call('mail/accounts', { type: 'mail', signIn: onlyCalendar.id, ai: 'none' }), /mail was not allowed/);
  assert.equal((await app.call('mail/accounts', { type: 'calendar', signIn: onlyCalendar.id, ai: 'none' })).accounts.length, 1);

  const wrong = await app.signIn('microsoft', { address: 'rowan.example@outlook.com' });
  assert.equal(wrong.page.searchParams.get('login_hint'), 'rowan.example@outlook.com');
  assert.deepEqual([wrong.progress.kind, wrong.progress.problem], ['wrongAccount', `You signed in as ${OUTLOOK}. To reconnect this account, sign in as rowan.example@outlook.com.`]);

  const late = await app.call('sign-in/start', { provider: 'microsoft', origin: ORIGIN });
  const page = new URL(late.url);
  app.clock.at += 11 * 60_000;
  assert.equal(await app.started.land(LANDING, new URLSearchParams({ state: page.searchParams.get('state'), code: app.provider.approve(page, { email: OUTLOOK }) })), LANDED.failed);
  assert.deepEqual((({ kind, problem }) => [kind, problem])(await app.call(`sign-in/progress?id=${encodeURIComponent(late.id)}`)), ['slow', 'Signing in took too long. Start again.']);

  app.provider.isDown = true;
  const offline = await app.signIn('microsoft');
  assert.deepEqual([offline.progress.kind, offline.progress.problem], ['network', 'Microsoft could not be reached. Check your connection and try again.']);
  assert.deepEqual(signInEntries(app.credentials), [`signin-${keyOf('google', GMAIL)}`], 'only the calendar that was connected keeps a sign-in');
});

test('an access token that runs out is renewed before use, and Microsoft’s new refresh token is kept', async (t) => {
  const app = await openSignIn(t);
  const { id } = await app.signIn('microsoft');
  const [account] = (await app.call('mail/accounts', { type: 'mail', signIn: id, ai: 'none' })).accounts;
  const firstRefresh = app.credentials.secrets.get(`signin-${keyOf('microsoft', OUTLOOK)}`);
  app.clock.at += 2 * 3600_000;
  await until(() => app.imap.seen.length >= 2, 'the next check');
  await until(async () => (await app.call('mail/accounts')).accounts[0].state === 'ok', 'the account is fine');
  const renewal = app.provider.requests.find(({ form }) => form.grant_type === 'refresh_token');
  assert.equal(renewal.form.refresh_token, firstRefresh.slice(2));
  assert.equal(renewal.form.scope, 'offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send');
  assert.notEqual(app.imap.seen[1].token, app.imap.seen[0].token, 'a new access token');
  assert.notEqual(app.credentials.secrets.get(`signin-${keyOf('microsoft', OUTLOOK)}`), firstRefresh, 'the new refresh token replaced the old one');
  assert.equal((await app.call('mail/accounts')).accounts[0].id, account.id);
});

test('a token the server refuses early is replaced once, and a revoked sign-in asks for signing in again', async (t) => {
  const app = await openSignIn(t);
  const { id } = await app.signIn('microsoft');
  await app.call('mail/accounts', { type: 'mail', signIn: id, ai: 'none' });
  // The mail server stops taking the token before its time is up.
  app.provider.access.clear();
  app.clock.at += 6 * 60_000;
  await until(async () => app.imap.seen.length >= 3, 'a refused try and a new one');
  await until(async () => (await app.call('mail/accounts')).accounts[0].state === 'ok', 'the account is fine again');
  assert.equal(app.provider.requests.filter(({ form }) => form.grant_type === 'refresh_token').length, 1);

  // The person withdrew the permission at Microsoft.
  app.provider.refresh.clear();
  app.provider.access.clear();
  app.clock.at += 6 * 60_000;
  await until(async () => (await app.call('mail/accounts')).accounts[0].state === 'attention', 'it needs the person');
  const [stuck] = (await app.call('mail/accounts')).accounts;
  assert.equal(stuck.message, 'Sign in to Microsoft again to keep this account connected.');
  const asked = app.provider.requests.length;
  app.clock.at += 60 * 60_000;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(app.provider.requests.length, asked, 'a refused sign-in is not tried again by itself');

  const again = await app.signIn('microsoft', { address: OUTLOOK });
  await app.call('mail/accounts', { type: 'mail', id: stuck.id, signIn: again.id });
  const [fixed] = (await app.call('mail/accounts')).accounts;
  assert.deepEqual([fixed.id, fixed.state], [stuck.id, 'ok']);

  const other = await app.signIn('microsoft', { email: 'rowan.example@outlook.com' });
  await assert.rejects(app.call('mail/accounts', { type: 'mail', id: stuck.id, signIn: other.id }), /To reconnect this account, sign in as wren\.example@outlook\.com/);
});

test('no token in an answer, the snapshot, the agents’ door, a warning, the log or a file', async (t) => {
  const printed = [];
  for (const name of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, name, (...args) => void printed.push(args.join(' ')));
  const app = await openSignIn(t);
  const { id, progress } = await app.signIn('google', { parts: ['mail', 'calendar'] });
  const answers = [progress, await app.call('sign-in/options')];
  answers.push(await app.call('mail/accounts', { type: 'mail', signIn: id, ai: 'agent' }));
  answers.push(await app.call('mail/accounts', { type: 'calendar', signIn: id, ai: 'agent' }));
  answers.push(await app.call('calendar/range', DECEMBER), await app.call('calendar/accounts'), await app.call('mail/accounts', undefined, 'agent'));
  const snapshot = [app.started.status(app.doors.person), app.started.status(app.doors.agents), app.started.decorate(app.store.listItems([])), app.doors.agents.listItems([])];
  assert.deepEqual(app.started.status(app.doors.agents)['sign-in'], {});
  assert.deepEqual(answers[1], { microsoft: true, google: true });
  const files = [];
  const walk = async (dir) => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(file);
      else files.push(await fs.readFile(file, 'latin1'));
    }
  };
  await walk(app.dataDir);
  for (const [what, value] of [['answers', answers], ['snapshot', snapshot], ['warnings', app.warnings], ['log', printed], ['files', files]]) {
    assert.doesNotMatch(JSON.stringify(value), new RegExp(MARK), what);
    assert.doesNotMatch(JSON.stringify(value), /GOCSPX/, `${what}: no client secret`);
  }
});

test('an agent can neither start nor finish a sign-in, nor connect with one', async (t) => {
  const app = await openSignIn(t);
  for (const by of ['agent', 'ask']) {
    await assert.rejects(app.call('sign-in/start', { provider: 'google', origin: ORIGIN }, by), { code: 'not_allowed' });
    await assert.rejects(app.call('sign-in/options', undefined, by), { code: 'not_allowed' });
    await assert.rejects(app.call('sign-in/progress?id=x', undefined, by), { code: 'not_allowed' });
    await assert.rejects(app.call('sign-in/cancel', { id: 'x' }, by), { code: 'not_allowed' });
  }
  const { id } = await app.signIn('google');
  await assert.rejects(app.call('mail/accounts', { type: 'mail', signIn: id, ai: 'none' }, 'agent'), { code: 'not_allowed' });
  assert.ok(app.started.getRoutes('/api/sign-in/start').POST.onlyPage, 'never through another feature');
  await assert.rejects(app.call('sign-in/start', { provider: 'google', origin: 'http://evil.example:5000' }), /not valid/);
});

test('signing out: the last account of a sign-in asks Google to forget it and deletes it here', async (t) => {
  const app = await openSignIn(t);
  const { id } = await app.signIn('google', { parts: ['mail', 'calendar'] });
  await app.call('mail/accounts', { type: 'mail', signIn: id, ai: 'none' });
  const { accounts } = await app.call('mail/accounts', { type: 'calendar', signIn: id, ai: 'none' });
  const [mail, calendar] = accounts;
  const refresh = app.credentials.secrets.get(`signin-${keyOf('google', GMAIL)}`).slice(2);
  await app.call('mail/remove', { id: calendar.id });
  assert.deepEqual(app.provider.revoked, [], 'the mail still uses it');
  assert.equal(signInEntries(app.credentials).length, 1);
  await app.call('mail/remove', { id: mail.id });
  assert.deepEqual(app.provider.revoked, [refresh]);
  assert.deepEqual([...app.credentials.secrets.keys()], []);
  assert.deepEqual((await app.call('mail/accounts')).accounts, []);

  // Microsoft has nowhere to give it back, so it is only deleted.
  const outlook = await app.signIn('microsoft');
  const [one] = (await app.call('mail/accounts', { type: 'mail', signIn: outlook.id, ai: 'none' })).accounts;
  await app.call('mail/remove', { id: one.id });
  assert.deepEqual([...app.credentials.secrets.keys()], []);
  assert.equal(app.provider.requests.filter(({ path: where }) => where.startsWith('/ms/revoke')).length, 0);
});

test('a long refresh token is kept in parts, and read back whole', async (t) => {
  const credentials = fakeCredentials();
  const provider = await startProvider(t);
  const keeper = createSignInKeeper({ credentials, fetchFn: provider.fetchFn, clients: () => CLIENTS });
  const key = keyOf('microsoft', OUTLOOK);
  const long = `rt-${'x'.repeat(3200)}`;
  await keeper.keep({ provider: 'microsoft', key, address: OUTLOOK, accessToken: 'a', refreshToken: long, expiresAt: Date.now() + 3600_000, granted: { mail: true, calendar: false } });
  assert.deepEqual(signInEntries(credentials), [`signin-${key}`, `signin-${key}-2`, `signin-${key}-3`]);
  assert.ok([...credentials.secrets.values()].every((value) => value.length <= 1500));
  await keeper.keep({ provider: 'microsoft', key, address: OUTLOOK, accessToken: 'a', refreshToken: 'rt-short', expiresAt: Date.now() + 3600_000, granted: { mail: true, calendar: false } });
  assert.deepEqual(signInEntries(credentials), [`signin-${key}`]);
  await assert.rejects(keeper.keep({ provider: 'microsoft', key, address: OUTLOOK, accessToken: 'a', refreshToken: 'x'.repeat(6000), expiresAt: 0, granted: {} }), /could not be saved/);

  // The real store takes these names, and no other new ones.
  const runs = [];
  const store = createCredentialStore({ platform: 'darwin', run: async (file, args) => (runs.push(args), { code: 44, hadOutput: false }) });
  assert.equal(await store.get(`signin-${key}-2`), null);
  await assert.rejects(store.get('signin-nothex'), /Unknown/);
  await assert.rejects(store.get(`signin-${key}-5`), /Unknown/);
});

test('without a registration nothing is offered, and the settings come from counterphase.toml before the environment', async (t) => {
  const app = await openSignIn(t, { clients: { microsoft: null, google: null } });
  assert.deepEqual(await app.call('sign-in/options'), { microsoft: false, google: false });
  await assert.rejects(app.call('sign-in/start', { provider: 'microsoft', origin: ORIGIN }), /not available on this computer/);
  assert.deepEqual(app.started.status(app.doors.person)['sign-in'], { available: { microsoft: false, google: false } });

  const dir = await tempDir(t);
  const file = path.join(dir, 'counterphase.toml');
  await fs.writeFile(file, ['[brief]', 'client_id = "not this one"', '', '[accounts.outlook]', 'client_id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" # own', '[accounts.google]', 'client_id = "own-1.apps.googleusercontent.com"', 'client_secret = "GOCSPX-own"'].join('\n'));
  const env = { COUNTERPHASE_MS_CLIENT_ID: '99999999-8888-7777-6666-555555555555', COUNTERPHASE_GOOGLE_CLIENT_ID: 'built-1.apps.googleusercontent.com', COUNTERPHASE_GOOGLE_CLIENT_SECRET: 'GOCSPX-built' };
  assert.deepEqual(readClients({ env, file }), { microsoft: { clientId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }, google: { clientId: 'own-1.apps.googleusercontent.com', clientSecret: 'GOCSPX-own' } });
  assert.deepEqual(readClients({ env, file: path.join(dir, 'none.toml') }), { microsoft: { clientId: env.COUNTERPHASE_MS_CLIENT_ID }, google: { clientId: env.COUNTERPHASE_GOOGLE_CLIENT_ID, clientSecret: 'GOCSPX-built' } });
  assert.deepEqual(readClients({ env: { COUNTERPHASE_MS_CLIENT_ID: '00000000-0000-0000-0000-000000000000', COUNTERPHASE_GOOGLE_CLIENT_ID: '$(COUNTERPHASE_GOOGLE_CLIENT_ID)' }, file: path.join(dir, 'none.toml') }), { microsoft: null, google: null });
  assert.deepEqual(readSections('[accounts.google]\nclient_id = "a"\n[other]\nclient_id = "b"'), { 'accounts.google': { client_id: 'a' } });
});

test('the tab that comes back gets only a sentence, also through localhost, and other sites cannot land', async (t) => {
  const app = await openSignIn(t);
  const live = createLiveServer({ store: /** @type {any} */ ({}), doors: /** @type {any} */ ({}), refresher: /** @type {any} */ ({ isRefreshing: () => false }), getFeeds: async () => [], modules: app.started });
  const port = await live.listen(0);
  t.after(() => live.close());
  const { url } = await app.call('sign-in/start', { provider: 'microsoft', origin: `http://127.0.0.1:${port}` });
  const page = new URL(url);
  const redirect = new URL(page.searchParams.get('redirect_uri'));
  assert.equal(redirect.href, `http://localhost:${port}/signed-in/account`);
  const get = (host, where, headers = {}) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: where, headers: { Host: host, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'cross-site', ...headers } }, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
    }).on('error', reject);
  });
  const back = `${LANDING}?${new URLSearchParams({ state: page.searchParams.get('state'), code: app.provider.approve(page, { email: OUTLOOK }) })}`;
  const viaLocalhost = await get(`localhost:${port}`, back);
  assert.deepEqual([viaLocalhost.status, viaLocalhost.headers.location], [307, `http://127.0.0.1:${port}${back}`]);
  const landed = await get(`127.0.0.1:${port}`, back);
  assert.deepEqual([landed.status, landed.body, landed.headers['content-type']], [200, LANDED['signed-in'], 'text/plain; charset=utf-8']);
  assert.match(landed.headers['content-security-policy'], /default-src 'self'/);
  assert.equal((await get(`127.0.0.1:${port}`, back)).body, LANDED.unknown);
  assert.equal((await get(`127.0.0.1:${port}`, back, { Origin: 'https://evil.example' })).status, 403);
});

test('the older ways still work: an app password for mail, and a calendar by its secret address that stays read-only', async (t) => {
  const imap = await startImap(t, { messages: [{ uid: 1, raw: message({ From: 'noor@example.net', To: USER, Subject: 'By password', Date: 'Sun, 13 Dec 2026 09:00:00 +0000' }) }] });
  const ics = vcalendar(vevent('UID:a', 'SUMMARY:Choir', 'DTSTART:20261216T190000Z', 'DTEND:20261216T200000Z'));
  const provider = await startProvider(t);
  const fetchFn = async (url, options = {}) => (String(url).startsWith('https://calendar.example.org/')
    ? { status: 200, headers: {}, body: Buffer.from(ics), url: String(url) } : provider.fetchFn(url, options));
  const app = await openSignIn(t, { provider, fetchFn });
  const mail = await app.call('mail/accounts', { type: 'mail', address: USER, password: PASSWORD, host: '127.0.0.1', port: imap.port, ai: 'none' });
  assert.deepEqual(mail.accounts.map(({ state, signsInWith }) => [state, signsInWith]), [['ok', undefined]]);
  await assert.rejects(app.call('mail/accounts', { type: 'mail', address: 'wren@hotmail.com', password: 'x', ai: 'none' }), /Sign in with Microsoft/);
  await app.call('mail/accounts', { type: 'calendar', url: 'https://calendar.example.org/secret/basic.ics', ai: 'none' });
  const { calendars } = await app.call('calendar/range', DECEMBER);
  assert.deepEqual(calendars.map(({ kind, canWrite }) => [kind, canWrite]), [['web', false]]);
  await assert.rejects(app.call('calendar/change', { action: 'add', zone: LONDON, wanted: { title: 'Dentist', start: '2026-12-18T09:30' } }), /can be changed here/);
  assert.deepEqual(signInEntries(app.credentials), []);
});

/** The sign-in details of an account as the mail code gets them, with a fresh access token. */
async function signInOf(app, id) {
  const { keeper, credentials } = app;
  const kept = JSON.parse(credentials.secrets.get(`account-${id}`));
  return { ...kept, accessToken: await keeper.accessFor(kept.oauth) };
}
