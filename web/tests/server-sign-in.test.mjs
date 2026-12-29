/** Signing in to Bluesky and Mastodon: who may end it, what is asked, where a token goes, and that nothing of it stays. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createSignIn } from '../server/modules/sources/sign-in.mjs';
import { launch, pretendInternet } from './server-sources-helpers.mjs';

const ORIGIN = 'http://127.0.0.1:5000';
const FOLLOWS = 'https://public.api.bsky.app/xrpc/app.bsky.graph.getFollows';
const HOST = 'https://example.social';
const person = (key) => ({ did: `did:plc:${key}`, handle: `${key}.example`, displayName: key });
const BLUESKY = {
  'https://bsky.social/oauth/par': (_, { headers }) => (JSON.parse(Buffer.from(headers.DPoP.split('.')[1], 'base64url').toString()).nonce === 'n1'
    ? { status: 201, headers: { 'dpop-nonce': 'n1' }, body: { request_uri: 'urn:one' } } : { status: 400, headers: { 'dpop-nonce': 'n1' }, body: { error: 'use_dpop_nonce' } }),
  'https://bsky.social/oauth/token': { sub: 'did:plc:ada', scope: 'atproto', access_token: 'secret-a', refresh_token: 'secret-r' },
  'https://bsky.social/oauth/revoke': {},
  [FOLLOWS]: (url) => (url.includes('cursor=2') ? { follows: [person('wren')] } : { follows: [person('rowan')], cursor: '2' }),
};
const MASTODON = {
  [`${HOST}/api/v1/accounts/lookup`]: { id: '7', username: 'ada', display_name: 'Ada' },
  [`${HOST}/api/v1/apps`]: { client_id: 'app', client_secret: 'app-secret' },
  [`${HOST}/oauth/token`]: { access_token: 'secret-m' },
  [`${HOST}/oauth/revoke`]: {},
  [`${HOST}/api/v1/accounts/verify_credentials`]: { id: '7' },
  [`${HOST}/api/v1/accounts/7/following`]: (url) => (url.includes('max_id=5') ? [{ id: '2', acct: 'wren@other.example', display_name: 'Wren' }]
    : { status: 200, headers: { link: '<https://evil.example/steal?max_id=5>; rel="next"' }, body: JSON.stringify([{ id: '1', acct: 'rowan', display_name: 'Rowan' }]) }),
};

function open(pages) {
  const internet = pretendInternet(pages);
  const clock = { at: Date.now() };
  const signIn = createSignIn({ fetchFn: /** @type {any} */ (internet.fetchFn), now: () => clock.at });
  const finished = async (id) => {
    for (let i = 0; i < 200 && signIn.read(id).state === 'reading'; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    return signIn.read(id);
  };
  return { ...internet, clock, signIn, finished, land: (more) => signIn.land(new URLSearchParams(more)) };
}

test('Bluesky: only who they are is asked for, the token is given back, and the list is the public one', async () => {
  const { signIn, requests, finished, land } = open(BLUESKY);
  const { id, url } = await signIn.begin({ network: 'bluesky', origin: ORIGIN });
  assert.equal(new URL(url).origin + new URL(url).pathname, 'https://bsky.social/oauth/authorize');
  const asked = new URLSearchParams(requests[1].options.form);
  assert.deepEqual([asked.get('scope'), asked.get('redirect_uri'), asked.get('code_challenge_method'), asked.get('state')], ['atproto', `${ORIGIN}/signed-in`, 'S256', id]);
  assert.equal(signIn.read(id).state, 'waiting');
  land({ state: 'somebody-else', code: 'c', iss: 'https://bsky.social' });
  assert.equal(signIn.read(id).state, 'waiting', 'without its number nobody can end it');
  land({ state: id, code: 'c', iss: 'https://bsky.social' });
  const { state, people } = await finished(id);
  assert.deepEqual([state, people.map((one) => one.title)], ['ready', ['rowan', 'wren']]);
  assert.equal(new URLSearchParams(requests.find((one) => one.url.endsWith('/revoke')).options.form).get('token'), 'secret-r');
  assert.ok(requests.filter((one) => one.url.startsWith(FOLLOWS)).every((one) => !JSON.stringify(one).includes('secret')));
  assert.doesNotMatch(JSON.stringify(signIn.read(id)), /secret/);
  const count = requests.length;
  land({ state: id, code: 'c2', iss: 'https://bsky.social' });
  assert.equal(requests.length, count, 'each sign-in ends once');
});

test('Bluesky: an answer from somewhere else, a refusal and a late one bring in nobody', async () => {
  const { signIn, finished, land, clock } = open(BLUESKY);
  const begin = async () => (await signIn.begin({ network: 'bluesky', origin: ORIGIN })).id;
  const [other, refused, late] = [await begin(), await begin(), await begin()];
  land({ state: other, code: 'c', iss: 'https://evil.example' });
  assert.match((await finished(other)).problem, /did not come from Bluesky/);
  land({ state: refused, error: 'access_denied' });
  assert.match(signIn.read(refused).problem, /did not sign in to Bluesky/);
  clock.at += 11 * 60_000;
  land({ state: late, code: 'c', iss: 'https://bsky.social' });
  assert.match(signIn.read(late).problem, /took too long/);
  for (const origin of ['https://evil.example', 'http://127.0.0.1:5000.evil.example', undefined]) await assert.rejects(signIn.begin({ network: 'bluesky', origin }), { code: 'invalid_request' });
});

test('Mastodon: the token goes to the person’s own server only, also when the list points elsewhere', async () => {
  const { signIn, requests, finished, land } = open(MASTODON);
  const { id, url } = await signIn.begin({ network: 'mastodon', address: '@ada@example.social', origin: ORIGIN });
  assert.equal(new URL(url).searchParams.get('scope'), 'read:accounts read:follows');
  land({ state: id, code: 'c' });
  const { people } = await finished(id);
  assert.deepEqual(people.map((one) => [one.id, one.host]), [['social:mastodon:example.social:rowan', 'example.social'], ['social:mastodon:other.example:wren', 'example.social']]);
  assert.ok(requests.every((one) => new URL(one.url).host === 'example.social'));
  assert.ok(requests.filter((one) => one.options.headers?.Authorization).every((one) => one.options.maxRedirects === 0));
  assert.equal(new URLSearchParams(requests.at(-1).options.form).get('token'), 'secret-m');
  await assert.rejects(signIn.begin({ network: 'mastodon', address: 'not a name', origin: ORIGIN }), { code: 'invalid_request' });
});

test('who was chosen is followed at once, and an invented account is refused', async (t) => {
  const { ask } = await launch(t, { pages: { 'https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed': { feed: [] } } });
  const account = (key) => ({ id: `social:bluesky:did:plc:${key}`, type: 'bluesky', host: 'public.api.bsky.app', accountId: `did:plc:${key}`, handle: `@${key}.example`, title: key });
  await ask('/api/sources/follow', { accounts: [account('rowan'), account('wren')] });
  const { sources } = await ask('/api/sources/list');
  assert.deepEqual(sources.filter((one) => one.id.startsWith('social:')).map((one) => one.title).sort(), ['rowan', 'wren']);
  for (const wrong of [{ ...account('x'), host: '127.0.0.1' }, { ...account('x'), accountId: 'did:plc:y' }, null]) await assert.rejects(ask('/api/sources/follow', { accounts: [wrong] }));
});
