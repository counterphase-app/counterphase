/**
 * Share: the sheet, a mail with the link, and a new post with the person's own account, against stand-ins for both networks
 * and a stand-in mailbox. Every name, password, token and address here is invented. Nothing leaves this computer.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createSocialActionsModule } from '../server/modules/social-actions/index.mjs';
import { SCOPES } from '../server/modules/social-actions/mastodon.mjs';
import { createServerAdapter } from '../src/adapter/serverAdapter.js';
import { renderShortcuts } from '../src/frame/shortcuts.js';
import { MENUS } from '../src/frame/menus.js';
import { startShareMail } from '../src/places/mail/composeActions.js';
import { shareActions } from '../src/places/share/actions.js';
import { renderShare } from '../src/places/share/views.js';
import { publicAddress, shareOf } from '../src/shared/share.js';
import { createStore } from '../src/state/store.js';
import { startMailPage } from './mail-page-helpers.mjs';
import { article, ok } from './server-choices-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const APP_PASSWORD = 'q7q7-w8w8-e9e9-r2r2';
const DID = 'did:plc:adaaaaaaaaaaaaaaaaaaaaaa';
const PDS = 'https://pds.ada.example';
const HANDLE = 'ada.example.com';
const FEED = { url: 'https://site.example/feed', title: 'Site' };
const LINK = 'https://site.example/tides_(spring)';
const POST = '/api/social-actions/post';

const jwt = (minutes) => `aaaaaaaa.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + minutes * 60 })).toString('base64url')}.signature`;
const body = (request) => JSON.parse(request.options.json);
const NO_STORAGE = { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null };

/** Both networks. `net.fail` answers one address with a status, or with no answer at all. */
function networks() {
  const net = { records: new Set(), fail: new Map() };
  const at = (address, answer) => ({ [address]: async (url, options) => {
    const failure = net.fail.get(address);
    if (failure === 'silent') throw new Error('socket hang up');
    return failure ? { status: failure, body: '' } : answer(url, options);
  } });
  net.pages = {
    ...at('https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle', () => ({ did: DID })),
    ...at(`https://plc.directory/${DID}`, () => ({ id: DID, alsoKnownAs: [`at://${HANDLE}`], service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }] })),
    ...at(`${PDS}/xrpc/com.atproto.server.createSession`, () => ({ did: DID, handle: HANDLE, accessJwt: jwt(60), refreshJwt: jwt(1440) })),
    ...at(`${PDS}/xrpc/com.atproto.server.refreshSession`, () => ({ did: DID, accessJwt: jwt(60), refreshJwt: jwt(1440) })),
    ...at(`${PDS}/xrpc/com.atproto.repo.createRecord`, (url, options) => {
      const { collection, rkey } = JSON.parse(options.json);
      net.records.add(`${collection}/${rkey}`);
      return { uri: `at://${DID}/${collection}/${rkey}`, cid: 'cid-of-the-record' };
    }),
    ...at(`${PDS}/xrpc/com.atproto.repo.getRecord`, (url) => {
      const query = new URL(url).searchParams;
      return net.records.has(`${query.get('collection')}/${query.get('rkey')}`) ? { uri: 'at://there' } : { status: 400, body: '' };
    }),
    ...at('https://home.example/api/v1/apps', () => ({ client_id: 'client-id-of-the-test', client_secret: 'client-secret-of-the-test' })),
    ...at('https://home.example/oauth/token', () => ({ access_token: 'mastodon-token-of-the-test', scope: SCOPES })),
    ...at('https://home.example/api/v2/instance', () => ({ configuration: { statuses: { max_characters: 60, characters_reserved_per_url: 23 } } })),
    ...at('https://home.example/api/v1/statuses', () => ({ id: '1000', url: net.answersWith ?? 'https://home.example/@ada/1000' })),
  };
  return net;
}

async function open(t) {
  const net = networks();
  const app = await openReaders(t, {
    modules: [createSocialActionsModule({ credentials: fakeCredentials() })], feeds: [FEED], pages: net.pages,
    seed: async (store) => {
      await store.recordFetch(FEED.url, [
        article(1, { title: 'Tides in spring', url: LINK }),
        article(2, { title: 'Confirm your address', url: 'https://site.example/confirm?token=abc123' }),
        article(3, { title: 'Kept to myself', url: 'https://site.example/own' }),
      ], ok);
    },
  });
  const ids = { tides: await app.idOf('Tides in spring'), signIn: await app.idOf('Confirm your address'), own: await app.idOf('Kept to myself') };
  const sentTo = (part) => app.internet.requests.filter(({ url }) => url.includes(part));
  return { ...app, net, ids, sentTo };
}

const signInBluesky = (app) => app.person('/api/social-actions/bluesky', { handle: HANDLE, password: APP_PASSWORD });

async function signInMastodon(app) {
  const begun = await app.person('/api/social-actions/mastodon', { server: 'home.example', origin: app.origin });
  const state = new URL(begun.body.url).searchParams.get('state');
  await new Promise((resolve, reject) => {
    http.get(`${app.origin}/social-signed-in?code=code-of-the-test&state=${state}`, { headers: { 'Sec-Fetch-Mode': 'navigate' } }, (response) => response.on('end', resolve).resume()).on('error', reject);
  });
}

async function pageStore(app) {
  const send = (pathname, options = {}) => fetch(`${app.origin}${pathname}`, { ...options, headers: { ...options.headers, ...(options.method === 'POST' ? { Origin: app.origin } : {}) } });
  const store = createStore(createServerAdapter({ token: app.token, fetchFn: send }), NO_STORAGE);
  await store.syncServer();
  return store;
}

test('only a public web address is shared, never mail, anything private or a sign-in link', () => {
  assert.equal(publicAddress('https://site.example/a?page=2'), 'https://site.example/a?page=2');
  for (const address of ['', 'mailto:ada@site.example', 'javascript:alert(1)', 'file:///tmp/a', 'https://ada:secret@site.example/', 'http://localhost/a', 'http://192.168.1.4/a', 'http://[::1]/a', 'http://printer.local/a', 'http://intranet/a',
    'https://site.example/a?access_token=abc', 'https://site.example/login?next=a', 'https://site.example/magic-link/abc']) assert.equal(publicAddress(address), '', address);
  const item = { kind: 'reading', title: ' Two\n lines ', sourceUrl: 'https://site.example/a' };
  assert.deepEqual(shareOf(item), { url: 'https://site.example/a', title: 'Two lines' });
  for (const kind of ['podcast', 'video', 'social']) assert.ok(shareOf({ ...item, kind }), kind);
  for (const not of [{ kind: 'mail' }, { kind: 'note' }, { kind: 'event' }, { private: true }, { localLabel: { localOnly: true } }, { state: { localLabel: { localOnly: true } } }, { sourceUrl: '' }]) assert.equal(shareOf({ ...item, ...not }), null, JSON.stringify(not));
});

test('Bluesky: the link is a real link with a card, goes out once, and a failure keeps nothing back', async (t) => {
  const app = await open(t);
  const id = app.ids.tides;
  const post = (more = {}) => app.person(POST, { id, network: 'bluesky', text: `Worth a read\n\n${LINK}`, draft: 'draft-number-1', ...more });
  assert.equal((await post()).body.message, 'Sign in to Bluesky in Settings first.');
  await signInBluesky(app);
  for (const [more, words] of [[{ text: '  ' }, /Write your post first/], [{ text: 'é'.repeat(301) }, /too long for Bluesky/]]) assert.match((await post(more)).body.message, words);
  assert.equal(app.sentTo('createRecord').length, 0);

  const done = await post();
  assert.equal(done.status, 200, done.text);
  assert.equal((await post()).body.url, done.body.url);
  const sent = app.sentTo('createRecord');
  assert.equal(sent.length, 1, 'the second press made no second post');
  const { collection, rkey, record } = body(sent[0]);
  assert.equal(done.body.url, `https://bsky.app/profile/${DID}/post/${rkey}`);
  assert.equal(collection, 'app.bsky.feed.post');
  assert.equal(record.reply, undefined);
  assert.equal(record.facets[0].features[0].uri, LINK, 'the closing bracket belongs to the link');
  assert.deepEqual(record.embed, { $type: 'app.bsky.embed.external', external: { uri: LINK, title: 'Tides in spring', description: '' } });
  assert.equal(app.sentTo('uploadBlob').length, 0);

  app.net.fail.set(`${PDS}/xrpc/com.atproto.repo.createRecord`, 400);
  assert.equal((await post({ draft: 'draft-number-2' })).body.message, 'Bluesky did not post this. Try again in a moment.');
  app.net.fail.set(`${PDS}/xrpc/com.atproto.repo.createRecord`, 'silent');
  assert.match((await post({ draft: 'draft-number-3' })).body.message, /may have been made/);
});

test('Mastodon: the text goes to the own server, its limit counts a link as 23, and only its own address is shown', async (t) => {
  const app = await open(t);
  await signInMastodon(app);
  const id = app.ids.tides;
  const post = (text, draft = 'draft-mastodon-1') => app.person(POST, { id, network: 'mastodon', text, draft });
  assert.match((await post(`${'a'.repeat(40)} ${LINK}`)).body.message, /too long for Mastodon/);
  const text = `Read this\n\n${LINK}`;
  const done = await post(text);
  assert.equal(done.body.url, 'https://home.example/@ada/1000', done.text);
  const [sent] = app.sentTo('/api/v1/statuses');
  assert.deepEqual(body(sent), { status: text });
  assert.ok(sent.options.headers['Idempotency-Key']);
  app.net.answersWith = 'https://evil.example/@ada/1';
  assert.equal((await post(text, 'draft-mastodon-2')).body.url, '');
});

test('only the person posts, and nothing private or with a sign-in link is shared', async (t) => {
  const app = await open(t);
  await signInBluesky(app);
  const sent = app.internet.requests.length;
  const request = (id) => ({ id, network: 'bluesky', text: 'Probe', draft: 'draft-number-9' });
  for (const ask of [app.agent, app.nameless]) assert.ok((await ask(POST, request(app.ids.tides))).status >= 400);
  await assert.rejects(app.inside.request('POST', POST, request(app.ids.tides), 'person'), { code: 'not_allowed' });
  assert.equal((await app.person(POST, request(app.ids.signIn))).body.message, 'This can’t be shared.');
  const marked = await app.person('/api/choices/private', { id: app.ids.own, private: true });
  assert.equal(marked.status, 200, marked.text);
  assert.equal((await app.person(POST, request(app.ids.own))).body.message, 'This can’t be shared.');
  assert.equal(app.internet.requests.length, sent, 'nothing left');
});

test('the sheet, the post and the keys on the page', async (t) => {
  const app = await open(t);
  const store = await pageStore(app);
  const id = app.ids.tides;
  const page = () => renderShare(store.getState());

  store.openShare(app.ids.signIn);
  assert.equal(store.getState().share.open, null);
  store.openShare(id);
  assert.match(page(), /data-action="share-copy"[\s\S]*To post to Bluesky or Mastodon, sign in under Settings/);
  assert.doesNotMatch(page(), /share-compose|share-mail|share-system/, 'no account, no mailbox, no system share');

  await signInBluesky(app);
  await store.syncServer();
  assert.match(page(), /data-action="share-compose" data-network="bluesky"[\s\S]*@ada\.example\.com/);
  assert.doesNotMatch(page(), /share-hint|data-network="mastodon"/);

  const pressed = { isTrusted: false };
  shareActions['share-compose']({ store, el: { dataset: { network: 'bluesky' } }, event: pressed });
  assert.equal(store.getState().share.open.network, '', 'a program opens no composer');
  store.writeSharePost('bluesky');
  const length = LINK.length;
  for (const part of ['Share to Bluesky', `\n\n\n${LINK}</textarea>`, `${length} of 300`, 'Posts as @ada.example.com.', 'With a link card: <b>Tides in spring</b> · site.example', '>Post</button>', 'data-mic']) assert.ok(page().includes(part), part);

  store.typeSharePost(`Look\n\n${LINK}`);
  await shareActions['share-send']({ store, event: pressed });
  assert.equal(app.sentTo('createRecord').length, 0, 'a program posts nothing');
  app.net.fail.set(`${PDS}/xrpc/com.atproto.repo.createRecord`, 400);
  await store.sendSharePost();
  assert.match(page(), /Bluesky did not post this/);
  assert.ok(page().includes(`Look\n\n${LINK}</textarea>`), 'the text stays');
  app.net.fail.clear();
  await store.sendSharePost();
  assert.match(page(), /Posted to Bluesky[\s\S]*href="https:\/\/bsky\.app\/profile\/did:plc:[a-z]+\/post\/[a-z0-9]+"[\s\S]*>View post</);
  assert.deepEqual(store.getState().share.drafts, {});

  const sheet = renderShortcuts({ ...store.getState(), section: 'feed', place: { id: 'feed' } });
  assert.match(sheet, /⇧H[\s\S]{0,120}>Share<|>Share<[\s\S]{0,120}⇧H/);
  store.closeShare();
  const menu = MENUS.item({ store, state: store.getState(), el: { closest: () => null }, id });
  const entry = menu.entries.find((one) => one?.label === 'Share…');
  entry.onPress(pressed);
  assert.equal(store.getState().share.open, null);
  entry.onPress({ isTrusted: true });
  assert.equal(store.getState().share.open.id, id);
});

test('by mail: the title as the subject, an empty first line, then the title, the link and the signature', async (t) => {
  const app = await startMailPage({ withOffice: false, draftsOnly: true, modules: [] });
  t.after(() => app.close());
  await app.call('mail/settings', { signAs: 'Ada' });
  const send = (pathname, options = {}) => fetch(`${app.origin}${pathname}`, { ...options, headers: { ...options.headers, ...(options.method === 'POST' ? { Origin: app.origin } : {}) } });
  const store = createStore(createServerAdapter({ token: app.token, fetchFn: send }), NO_STORAGE);
  await store.syncServer();
  await startShareMail({ store, title: 'Tides in spring', url: LINK, root: { querySelector: () => null } });
  const { writing, drafts } = store.getState().mail;
  assert.equal(store.getState().section, 'mail');
  const { to, subject, text } = drafts[writing].fields;
  assert.deepEqual({ to, subject, text }, { to: '', subject: 'Tides in spring', text: `\n\nTides in spring\n${LINK}\n\nAda` });
  // Saved before the server is closed, or the page would go on trying.
  await app.until(() => store.getState().mail.drafts[writing].save === '');
});
