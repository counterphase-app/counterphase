/**
 * Like, boost and reply with the person's own account, against stand-ins for both networks. Every name, password and token
 * here is invented. Nothing leaves this computer.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

import { createSocialActionsModule } from '../server/modules/social-actions/index.mjs';
import { SCOPES } from '../server/modules/social-actions/mastodon.mjs';
import { renderDesignFeedRow } from '../src/places/feed/design-row.js';
import { createServerAdapter, SERVER_API } from '../src/adapter/serverAdapter.js';
import { settingsShown } from '../src/places/settings/table.js';
import { socialActions } from '../src/places/social/actions.js';
import { countOf, mentionOf, renderPostActions } from '../src/places/social/views.js';
import { createStore } from '../src/state/store.js';
import { article, ok } from './server-choices-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const APP_PASSWORD = 'q7q7-w8w8-e9e9-r2r2';
const DID = 'did:plc:adaaaaaaaaaaaaaaaaaaaaaa';
const THEIRS = 'did:plc:beaaaaaaaaaaaaaaaaaaaaaa';
const PDS = 'https://pds.ada.example';
const HANDLE = 'ada.example.com';
const BLUESKY_ITEM = `https://bsky.app/profile/${THEIRS}/post/3kpost`;
const MASTODON_ITEM = 'https://other.example/@cato/1234';
const CLIENT_SECRET = 'client-secret-of-the-test';
const MASTODON_TOKEN = 'mastodon-token-of-the-test';
const FEED = { url: 'https://site.example/feed', title: 'Site' };

const jwt = (name, minutes) => `aaaaaaaa.${Buffer.from(JSON.stringify({ name, exp: Math.floor(Date.now() / 1000) + minutes * 60 })).toString('base64url')}.signature`;
const body = (options) => JSON.parse(options.json);
const form = (options) => Object.fromEntries(new URLSearchParams(options.form));

/** Both networks. `net.fail` answers one address with a status, or with no answer at all. */
function networks() {
  const net = { records: new Map(), fail: new Map(), refreshes: 0, sessions: 0, tokens: [] };
  const newPair = () => {
    net.sessions += 1;
    const pair = { accessJwt: jwt(`access-${net.sessions}`, 60), refreshJwt: jwt(`refresh-${net.sessions}`, 60 * 24) };
    net.tokens.push(pair.accessJwt, pair.refreshJwt);
    return pair;
  };
  const or = (address, answer) => async (url, options) => {
    const failure = net.fail.get(address);
    if (failure === 'silent') throw new Error('socket hang up');
    return failure ? { status: failure, body: '' } : answer(url, options);
  };
  const at = (address, answer) => ({ [address]: or(address, answer) });
  net.pages = {
    ...at('https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle', (url) => ({ did: new URL(url).searchParams.get('handle') === HANDLE ? DID : THEIRS })),
    ...at(`https://plc.directory/${DID}`, () => ({ id: DID, alsoKnownAs: [`at://${HANDLE}`], service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }] })),
    ...at(`https://plc.directory/${THEIRS}`, () => ({ id: THEIRS, alsoKnownAs: ['at://someone-else.example.com'], service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://evil.example' }] })),
    ...at(`${PDS}/xrpc/com.atproto.server.createSession`, (url, options) => (body(options).password === APP_PASSWORD ? { did: DID, handle: HANDLE, ...newPair() } : { status: 401, body: '' })),
    ...at(`${PDS}/xrpc/com.atproto.server.refreshSession`, () => { net.refreshes += 1; return { did: DID, ...newPair() }; }),
    ...at(`${PDS}/xrpc/com.atproto.server.deleteSession`, () => ({})),
    ...at(`${PDS}/xrpc/app.bsky.feed.getPosts`, (url) => {
      const uri = new URL(url).searchParams.get('uris');
      return { posts: [{ uri, cid: 'cid-of-the-post', record: {}, viewer: Object.fromEntries([...net.records.values()].filter((one) => one.subject).map((one) => [one.$type.endsWith('like') ? 'like' : 'repost', one.uri])) }] };
    }),
    ...at(`${PDS}/xrpc/com.atproto.repo.createRecord`, (url, options) => {
      const { collection, rkey = `3k${net.records.size}rec`, record } = body(options);
      const uri = `at://${DID}/${collection}/${rkey}`;
      net.records.set(`${collection}/${rkey}`, { ...record, uri });
      return { uri, cid: 'cid-of-the-record' };
    }),
    ...at(`${PDS}/xrpc/com.atproto.repo.getRecord`, (url) => {
      const query = new URL(url).searchParams;
      return net.records.has(`${query.get('collection')}/${query.get('rkey')}`) ? { uri: 'at://there' } : { status: 400, body: '' };
    }),
    ...at(`${PDS}/xrpc/com.atproto.repo.deleteRecord`, (url, options) => { const { collection, rkey } = body(options); net.records.delete(`${collection}/${rkey}`); return {}; }),
    ...at('https://home.example/api/v1/apps', () => ({ client_id: 'client-id-of-the-test', client_secret: CLIENT_SECRET })),
    ...at('https://home.example/oauth/token', () => ({ access_token: MASTODON_TOKEN, scope: net.scope ?? SCOPES })),
    ...at('https://home.example/oauth/revoke', () => ({})),
    ...at('https://home.example/api/v2/instance', () => ({ configuration: { statuses: { max_characters: 600, characters_reserved_per_url: 23 } } })),
    ...at('https://home.example/api/v2/search', () => ({ statuses: [
      { id: '555', url: 'https://other.example/@dee/77', uri: 'https://other.example/users/dee/statuses/77' },
      { id: '999', url: MASTODON_ITEM, uri: 'https://other.example/users/cato/statuses/1234', visibility: 'unlisted', spoiler_text: 'A film', favourited: false, reblogged: false },
    ] })),
    ...Object.fromEntries(['favourite', 'unfavourite', 'reblog', 'unreblog'].flatMap((press) => Object.entries(at(`https://home.example/api/v1/statuses/999/${press}`, () => ({ id: '999' }))))),
    ...at('https://home.example/api/v1/statuses', () => ({ id: '1000' })),
  };
  return net;
}

async function open(t, { credentials = fakeCredentials() } = {}) {
  const net = networks();
  const module = createSocialActionsModule({ credentials });
  const app = await openReaders(t, {
    modules: [module], feeds: [FEED], pages: net.pages,
    seed: async (store) => {
      await store.recordFetch(FEED.url, [
        article(1, { title: 'On Bluesky', url: BLUESKY_ITEM, kind: 'social' }),
        article(2, { title: 'On Mastodon', url: MASTODON_ITEM, kind: 'social' }),
        article(3, { title: 'An article', url: 'https://site.example/3' }),
      ], ok);
    },
  });
  const answers = [];
  const ask = async (route, request) => {
    const answer = await app.person(`/api/social-actions/${route}`, request);
    answers.push(answer.text);
    return answer;
  };
  const sentTo = (part) => app.internet.requests.filter(({ url }) => url.includes(part));
  return { ...app, net, credentials, ask, answers, sentTo, ids: { bluesky: await app.idOf('On Bluesky'), mastodon: await app.idOf('On Mastodon'), article: await app.idOf('An article') } };
}

/** Every file of the data folder, as text. */
async function everyFile(dir) {
  const files = await fs.readdir(dir, { recursive: true, withFileTypes: true });
  const texts = await Promise.all(files.filter((one) => one.isFile()).map((one) => fs.readFile(path.join(one.parentPath, one.name), 'latin1')));
  return texts.join('\n');
}

/** No password or token is anywhere but in the credential store and in what went to its own server. */
async function assertNoSecretShows(app, secrets) {
  const shown = [...app.answers, (await app.person(SERVER_API.items)).text, await everyFile(app.dataDir), app.warnings.join('\n'), app.internet.requests.map(({ url }) => url).join('\n')].join('\n');
  for (const secret of secrets) assert.ok(!shown.includes(secret), `shows ${secret.slice(0, 6)}…`);
}

const signInBluesky = (app) => app.ask('bluesky', { handle: `@${HANDLE}`, password: APP_PASSWORD });

/** As a browser opens a page. Node's `fetch` cannot say that it is one. */
const visit = (address) => new Promise((resolve, reject) => {
  http.get(address, { headers: { 'Sec-Fetch-Mode': 'navigate' } }, (response) => {
    let words = '';
    response.on('data', (chunk) => { words += chunk; });
    response.on('end', () => resolve(words));
  }).on('error', reject);
});

async function signInMastodon(app) {
  const begun = await app.ask('mastodon', { server: '@ada@home.example', origin: app.origin });
  assert.equal(begun.status, 200, begun.text);
  const page = new URL(begun.body.url);
  const words = await visit(`${app.origin}/social-signed-in?code=code-of-the-test&state=${page.searchParams.get('state')}`);
  return { begun, page, words };
}

test('Bluesky: an app password goes to the account’s own server, and only the refresh token is kept', async (t) => {
  const app = await open(t);
  const before = (await app.ask('accounts')).body;
  assert.deepEqual(before, { canSignIn: true, storedIn: 'a test store' });

  const main = await app.ask('bluesky', { handle: HANDLE, password: 'My real Passw0rd!' });
  assert.equal(main.status, 400);
  assert.match(main.body.message, /not an app password/);
  assert.equal(app.internet.requests.length, 0, 'nothing was sent anywhere');

  // A handle whose DID document names another handle is not taken at its word, so no password goes to that server.
  const other = await app.ask('bluesky', { handle: 'bea.example.com', password: APP_PASSWORD });
  assert.match(other.body.message, /could not be checked/);
  assert.equal(app.sentTo('evil.example').length, 0);
  assert.equal(app.sentTo('createSession').length, 0);

  // A lookup that gets no answer sends the password nowhere: the account may not be Bluesky's.
  for (const failure of ['silent', 503]) {
    app.net.fail.set('https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle', failure);
    assert.match((await signInBluesky(app)).body.message, /did not answer/);
  }
  app.net.fail.clear();
  assert.equal(app.sentTo('createSession').length, 0);

  const done = await signInBluesky(app);
  assert.equal(done.status, 200, done.text);
  assert.deepEqual(done.body.bluesky, { handle: HANDLE, server: 'pds.ada.example' });
  const [session] = app.sentTo('createSession');
  assert.equal(session.url, `${PDS}/xrpc/com.atproto.server.createSession`);
  assert.deepEqual(body(session.options), { identifier: HANDLE, password: APP_PASSWORD });
  assert.deepEqual([session.options.httpsOnly, session.options.maxRedirects], [true, 0]);

  const [[name, value]] = [...app.credentials.secrets];
  assert.match(name, /^account-[0-9a-f]{12}$/);
  assert.deepEqual(Object.keys(JSON.parse(value)), ['server', 'did', 'refresh']);
  assert.ok(!value.includes(APP_PASSWORD) && !value.includes(app.net.tokens[0]));
  await assertNoSecretShows(app, [APP_PASSWORD, 'My real Passw0rd!', ...app.net.tokens]);

  const out = await app.ask('sign-out', { network: 'bluesky' });
  assert.deepEqual(out.body, { canSignIn: true, storedIn: 'a test store' });
  assert.equal(app.credentials.secrets.size, 0);
  assert.equal(app.sentTo('deleteSession').length, 1);
});

test('Bluesky: like and repost go on and off, and a reply goes out once', async (t) => {
  const app = await open(t);
  const id = app.ids.bluesky;
  assert.match((await app.ask('act', { id, kind: 'like', on: true })).body.message, /Sign in to Bluesky in Settings first/);
  await signInBluesky(app);

  assert.deepEqual((await app.ask('act', { id, kind: 'like', on: true })).body, { ok: true, liked: true, boosted: false });
  assert.deepEqual((await app.ask('act', { id, kind: 'boost', on: true })).body, { ok: true, liked: true, boosted: true });
  const [like, repost] = app.sentTo('createRecord').map(({ options }) => body(options));
  assert.deepEqual([like.repo, like.collection, like.record.subject], [DID, 'app.bsky.feed.like', { uri: `at://${THEIRS}/app.bsky.feed.post/3kpost`, cid: 'cid-of-the-post' }]);
  assert.equal(repost.collection, 'app.bsky.feed.repost');
  const { social } = { social: (await app.person(SERVER_API.items)).body };
  assert.ok(JSON.stringify(social).includes(`"${id}":{"liked":true,"boosted":true}`));
  assert.deepEqual((await app.ask('act', { id, kind: 'like', on: false })).body, { ok: true, liked: false, boosted: true });
  assert.equal(app.net.records.size, 1);

  app.net.fail.set(`${PDS}/xrpc/com.atproto.repo.createRecord`, 500);
  const failed = await app.ask('act', { id, kind: 'like', on: true });
  assert.deepEqual([failed.status, failed.body.message], [409, 'Bluesky did not do this. Try again in a moment.']);
  app.net.fail.clear();

  const before = app.sentTo('createRecord').length;
  for (const [text, words] of [['', /Write your reply first/], ['é'.repeat(301), /too long for Bluesky/]]) {
    assert.match((await app.ask('reply', { id, text, draft: 'draft-number-1' })).body.message, words);
  }
  assert.equal(app.sentTo('createRecord').length, before);

  const text = `Yes, see https://site.example/a. ${'👩‍👩‍👧'.repeat(10)}`;
  assert.deepEqual((await app.ask('reply', { id, text, draft: 'draft-number-2' })).body, { ok: true });
  assert.deepEqual((await app.ask('reply', { id, text, draft: 'draft-number-2' })).body, { ok: true });
  const sent = app.sentTo('createRecord').slice(before).map(({ options }) => body(options));
  assert.equal(sent.length, 1, 'the second press made no second post');
  assert.equal(sent[0].record.text, text);
  assert.equal(sent[0].record.reply.parent.cid, 'cid-of-the-post');
  assert.equal(sent[0].record.facets[0].features[0].uri, 'https://site.example/a');

  // No answer: it may have arrived. The next press looks for it before it sends again.
  app.net.fail.set(`${PDS}/xrpc/com.atproto.repo.createRecord`, 'silent');
  assert.match((await app.ask('reply', { id, text: 'Once', draft: 'draft-number-3' })).body.message, /may have been sent/);
  app.net.fail.clear();
  const { rkey } = body(app.sentTo('createRecord').at(-1).options);
  app.net.records.set(`app.bsky.feed.post/${rkey}`, {});
  const count = app.sentTo('createRecord').length;
  assert.deepEqual((await app.ask('reply', { id, text: 'Once', draft: 'draft-number-3' })).body, { ok: true });
  assert.equal(app.sentTo('createRecord').length, count);
  await assertNoSecretShows(app, [APP_PASSWORD, ...app.net.tokens]);
});

test('Bluesky: a renewed token is kept, and an ended sign-in says so', async (t) => {
  const app = await open(t);
  await signInBluesky(app);
  const kept = () => JSON.parse([...app.credentials.secrets.values()][0]).refresh;
  const first = kept();
  // A refused access token is renewed once, and the request is made again.
  app.net.fail.set(`${PDS}/xrpc/app.bsky.feed.getPosts`, 401);
  const refused = await app.ask('act', { id: app.ids.bluesky, kind: 'like', on: true });
  assert.equal(refused.body.message, 'Your Bluesky sign-in has ended. Sign in again in Settings.');
  assert.equal(app.net.refreshes, 1);
  assert.notEqual(kept(), first, 'the new refresh token is the kept one');
  assert.equal((await app.ask('accounts')).body.bluesky.expired, true);
  await assertNoSecretShows(app, app.net.tokens);
});

test('Mastodon: sign-in on the own server, the post is found there first, and sign-out gives the token back', async (t) => {
  const app = await open(t);
  const id = app.ids.mastodon;
  const { begun, page, words } = await signInMastodon(app);
  assert.equal(page.origin + page.pathname, 'https://home.example/oauth/authorize');
  assert.equal(page.searchParams.get('scope'), 'read:search write:favourites write:statuses');
  assert.equal(page.searchParams.get('redirect_uri'), `${app.origin}/social-signed-in`);
  assert.equal(page.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(words.includes('You are signed in to home.example.'), true, words);
  assert.equal(form(app.sentTo('/api/v1/apps')[0].options).scopes, SCOPES);
  assert.ok(form(app.sentTo('/oauth/token')[0].options).code_verifier);
  assert.deepEqual((await app.ask(`progress?id=${begun.body.id}`)).body, { state: 'done', problem: '' });
  const again = await visit(`${app.origin}/social-signed-in?code=code-of-the-test&state=${begun.body.id}`);
  assert.match(again, /That sign-in is over/);
  assert.equal(app.sentTo('/oauth/token').length, 1);
  assert.deepEqual((await app.ask('accounts')).body.mastodon, { server: 'home.example', maxCharacters: 600, urlCharacters: 23 });

  assert.deepEqual((await app.ask('act', { id, kind: 'like', on: true })).body, { ok: true, liked: true, boosted: false });
  const [search] = app.sentTo('/api/v2/search');
  assert.deepEqual([new URL(search.url).searchParams.get('q'), new URL(search.url).searchParams.get('resolve')], [MASTODON_ITEM, 'true']);
  assert.equal(app.sentTo('/statuses/999/favourite').length, 1, 'by the number the own server gives it');
  assert.equal(app.sentTo('other.example/api').length, 0, 'nothing is sent to the server of the post');
  await app.ask('act', { id, kind: 'boost', on: true });
  await app.ask('act', { id, kind: 'boost', on: false });
  assert.equal(app.sentTo('/statuses/999/reblog').length, 1);
  assert.equal(app.sentTo('/statuses/999/unreblog').length, 1);

  assert.deepEqual((await app.ask('reply', { id, text: '@cato@other.example Agreed', draft: 'draft-mastodon-1' })).body, { ok: true });
  const [reply] = app.internet.requests.filter(({ url }) => url === 'https://home.example/api/v1/statuses');
  assert.deepEqual(body(reply.options), { status: '@cato@other.example Agreed', in_reply_to_id: '999', visibility: 'unlisted', spoiler_text: 'A film', sensitive: true });
  assert.ok(reply.options.headers['Idempotency-Key']);
  await assertNoSecretShows(app, [MASTODON_TOKEN, CLIENT_SECRET]);

  const out = await app.ask('sign-out', { network: 'mastodon' });
  assert.equal(out.body.mastodon, undefined);
  assert.equal(form(app.sentTo('/oauth/revoke')[0].options).token, MASTODON_TOKEN);
  assert.equal(app.credentials.secrets.size, 0);
});

test('Mastodon: a server that gives less than was asked for, and one that cannot be told at sign-out', async (t) => {
  const app = await open(t);
  app.net.scope = 'read:search';
  const { words } = await signInMastodon(app);
  assert.match(words, /did not allow everything/);
  assert.equal(app.sentTo('/oauth/revoke').length, 1);
  assert.equal(app.credentials.secrets.size, 0);
  app.net.scope = undefined;
  await signInMastodon(app);
  app.net.fail.set('https://home.example/oauth/revoke', 'silent');
  const out = await app.ask('sign-out', { network: 'mastodon' });
  assert.match(out.body.note, /could not be told/);
  assert.equal(app.credentials.secrets.size, 0);
});

test('a private or local address is not a server, and without a credential store nothing is offered', async (t) => {
  const app = await open(t);
  for (const server of ['127.0.0.1', 'localhost', '192.168.1.20', 'printer.local', 'http://home.example', 'home.example:8080', 'ada@[::1]', 'home.example/path']) {
    assert.equal((await app.ask('mastodon', { server, origin: app.origin })).status, 400, server);
  }
  assert.equal((await app.ask('mastodon', { server: 'home.example', origin: 'https://evil.example' })).status, 400);
  assert.equal(app.internet.requests.length, 0);

  const bare = await open(t, { credentials: fakeCredentials({ available: false }) });
  assert.deepEqual((await bare.ask('accounts')).body, { canSignIn: false, cannot: 'none' });
  for (const answer of [await signInBluesky(bare), await bare.ask('mastodon', { server: 'home.example', origin: bare.origin })]) {
    assert.match(answer.body.message, /So you were not signed in/);
  }
  assert.equal(bare.internet.requests.length, 0);
});

test('only the person: not an agent, not a program, not another feature, and only their page is told who is signed in', async (t) => {
  const app = await open(t);
  await signInBluesky(app);
  const sent = app.internet.requests.length;
  const request = { id: app.ids.bluesky, kind: 'like', on: true };
  for (const ask of [app.agent, app.nameless]) {
    for (const [route, payload] of [['act', request], ['reply', { id: app.ids.bluesky, text: 'Probe', draft: 'draft-number-9' }], ['sign-out', { network: 'bluesky' }], ['accounts']]) {
      const answer = await ask(`/api/social-actions/${route}`, payload);
      assert.ok(answer.status >= 400, `${route} ${answer.status}`);
    }
    const listed = await ask(SERVER_API.items);
    assert.ok(!listed.text.includes(HANDLE));
  }
  await assert.rejects(app.inside.request('POST', '/api/social-actions/act', request, 'person'), { code: 'not_allowed' });
  assert.equal(app.internet.requests.length, sent, 'nothing left');
  assert.equal((await app.ask('act', { ...request, id: app.ids.article })).status, 404, 'an article is not a post');
});

const item = { id: 'i1', kind: 'social', url: MASTODON_ITEM, sourceUrl: MASTODON_ITEM, authorHandle: '@cato' };
const state = (socialActionsStatus) => ({ isServerMode: true, isReadOnly: false, server: { socialActions: socialActionsStatus }, items: [item], social: { pressed: {}, busy: {}, notes: {}, open: { id: 'i1', where: 'card' }, drafts: { i1: { text: 'Hi', isSending: false, problem: '' } } } });

test('the page shows nothing without a sign-in, and a press made by a program does nothing', () => {
  for (const none of [null, { done: {}, bluesky: { handle: HANDLE } }]) assert.equal(renderPostActions(state(none), item, 'card'), '');
  const account = { server: 'home.example', maxCharacters: 600, urlCharacters: 23 };
  const html = renderPostActions(state({ done: { i1: { liked: true, boosted: false } }, mastodon: account }), item, 'card');
  for (const part of ['>Liked<', '>Boost<', '>Reply<', '2 of 600', 'Posts from your account on home.example.', '>Send<']) assert.ok(html.includes(part), part);
  assert.equal(renderPostActions({ ...state({ done: {}, mastodon: account }), isReadOnly: true }, item, 'card'), '');
  assert.equal(mentionOf(item, { network: 'mastodon' }), '@cato@other.example ');
  assert.deepEqual(countOf('@cato@other.example https://site.example/a-very-long-address', { network: 'mastodon', maxCharacters: 30 }), { words: '29 of 30', isOver: false, canSend: true });
  assert.deepEqual(countOf('a'.repeat(301), { network: 'bluesky' }), { words: '301 of 300', isOver: true, canSend: false });

  const pressed = [];
  const store = { pressSocial: (...args) => pressed.push(args), sendSocialReply: (...args) => pressed.push(args) };
  for (const name of ['social-like', 'social-boost', 'social-reply-send']) socialActions[name]({ store, id: 'i1', event: { isTrusted: false } });
  assert.deepEqual(pressed, []);
  socialActions['social-like']({ store, id: 'i1', event: { isTrusted: true } });
  assert.deepEqual(pressed, [['i1', 'like']]);
});

test('the page hears who is signed in, offers it in Settings, and a press goes through', async (t) => {
  const app = await open(t);
  const send = (pathname, options = {}) => fetch(`${app.origin}${pathname}`, { ...options, headers: { ...options.headers, ...(options.method === 'POST' ? { Origin: app.origin } : {}) } });
  const store = createStore(createServerAdapter({ token: app.token, fetchFn: send }), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  const row = () => settingsShown(store.getState()).find(({ id }) => id === 'feed.socialAccounts');
  await store.syncServer();
  assert.deepEqual(store.getState().server.socialActions, {});
  assert.equal(row().value(store.getState()), 'Not signed in');
  const card = () => renderDesignFeedRow(store.getState(), store.getState().items.find((one) => one.id === app.ids.bluesky));
  assert.doesNotMatch(card(), /social-/, 'nothing new on a post without a sign-in');

  await signInBluesky(app);
  await store.syncServer();
  assert.equal(row().value(store.getState()), 'Bluesky');
  assert.match(card(), /data-action="social-like"[\s\S]*data-action="social-boost"[\s\S]*data-action="social-reply"/, 'the card of the Feed has them');
  const id = app.ids.bluesky;
  await store.pressSocial(id, 'like');
  assert.equal(store.getState().server.socialActions.done[id].liked, true);
  store.toggleSocialReply(id, 'card');
  store.typeSocialReply('Lovely');
  await store.sendSocialReply(id);
  assert.equal(store.getState().social.notes[id], 'Reply sent.');
  assert.equal(body(app.sentTo('createRecord').at(-1).options).record.text, 'Lovely');

  app.net.fail.set(`${PDS}/xrpc/com.atproto.repo.createRecord`, 429);
  await store.pressSocial(id, 'boost');
  assert.equal(store.getState().social.notes[id], 'Couldn’t repost this. Bluesky asked for a pause. Try again in a few minutes.');
  assert.ok(!store.getState().social.pressed[`${id}:boost`], 'the press is taken back');
});
