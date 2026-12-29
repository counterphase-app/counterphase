// SECURITY REVIEW REQUIRED
/**
 * Like, boost and reply on Bluesky and Mastodon with the person's own account, and post a new post that shares an item.
 *
 * - Only the person acts. Every route is on the person's door and `onlyPage`, so no agent, no AI job, not Ask and no other
 *   feature can call one. Nothing is sent without a press on the page.
 * - Passwords and tokens are only in the credential store, see names.mjs. `modules/social-actions.json` holds who is signed
 *   in and what was liked and boosted, and nothing secret. No answer to the page holds a secret.
 * - Everything that leaves goes through http.mjs, so through the safe fetcher.
 */
import { createHash, randomBytes } from 'node:crypto';

import { actionNetwork, BLUESKY_LIMIT, blueskyPostOf, replyLength } from '../../../src/shared/postActions.js';
import { isSocialPostAddress } from '../../../src/shared/itemType.js';
import { shareOf } from '../../../src/shared/share.js';
import { createCredentialStore } from '../../credentials.mjs';
import { CounterphaseError } from '../../errors.mjs';
import {
  appPasswordFrom, COLLECTIONS, createRecord, createSession, deleteRecord, deleteSession, expiryOf, getPost, getRecord, handleFrom, linkFacets, newRecordKey, ownKeyOf, refreshSession, resolveHandle,
} from './bluesky.mjs';
import { createHttp, NoAnswer } from './http.mjs';
import { findPost, finishSignIn, limitsOf, postReply, postStatus, press, revoke, serverFrom, startSignIn } from './mastodon.mjs';
import { SECRET_NAMES } from './names.mjs';

/** Where the Mastodon server sends the browser back to. */
export const LANDING = '/social-signed-in';
const NAMES = { bluesky: 'Bluesky', mastodon: 'Mastodon' };
const ORIGIN_RE = /^http:\/\/127\.0\.0\.1:\d{2,5}$/;
const DRAFT_RE = /^[\w-]{8,64}$/;
/** Bluesky also counts bytes. */
const BLUESKY_BYTES = 3000;
const VALID_MS = 10 * 60_000;
const MAX_WAITING = 5;
const MAX_REMEMBERED = 300;
const MAX_DRAFTS = 100;

const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const refused = (message) => new CounterphaseError(message, 'conflict');
const gone = () => new CounterphaseError('That post is not there any more.', 'not_found');
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const capped = (entries, max) => Object.fromEntries(entries.slice(-max));

/** @param {{ credentials?: ReturnType<typeof createCredentialStore> }} [options]   For tests */
export function createSocialActionsModule({ credentials } = {}) {
  return { id: 'social-actions', start: (ctx) => start(ctx, credentials || createCredentialStore({ dataDir: ctx.dataDir })) };
}

export default createSocialActionsModule();

/** @param {import('../../contract.mjs').ModuleContext} ctx @param {ReturnType<typeof createCredentialStore>} credentials */
async function start(ctx, credentials) {
  const http = createHttp(ctx.fetchFn);
  const saved = await ctx.settings.read();
  /** Nothing secret. @type {{ bluesky?: { handle: string, server: string }, mastodon?: { server: string, maxCharacters: number, urlCharacters: number }, done: Record<string, Record<string, { liked: any, boosted: any }>> }} */
  let kept = {
    ...(isRecord(saved?.bluesky) ? { bluesky: saved.bluesky } : {}),
    ...(isRecord(saved?.mastodon) ? { mastodon: saved.mastodon } : {}),
    done: isRecord(saved?.done) ? saved.done : {},
  };
  let saving = Promise.resolve();
  /** One change at a time. Memory changes only after the file is written. */
  function save(change) {
    const run = saving.then(async () => {
      const next = change(kept);
      await ctx.settings.write(next);
      kept = next;
      ctx.store.touch();
    });
    saving = run.catch(() => {});
    return run;
  }
  /** One thing at a time for each network: a token is renewed once, and a sign-out waits for what is on its way. */
  const turns = { bluesky: Promise.resolve(), mastodon: Promise.resolve() };
  function inTurn(network, task) {
    const run = turns[network].then(task);
    turns[network] = run.then(() => {}, () => {});
    return run;
  }

  async function secretOf(network) {
    const text = kept[network] ? await credentials.get(SECRET_NAMES[network]) : null;
    try {
      const value = JSON.parse(text);
      if (isRecord(value)) return value;
    } catch {
      // Nothing there, or not ours.
    }
    throw await ended(network);
  }

  /** The network no longer takes the sign-in. It says so in Settings until the person signs in again or out. */
  async function ended(network) {
    if (network === 'bluesky') session = null;
    if (kept[network]) await save((now) => ({ ...now, [network]: { ...now[network], expired: true } }));
    return refused(`Your ${NAMES[network]} sign-in has ended. Sign in again in Settings.`);
  }

  async function assertCanKeep() {
    const { available, reason } = await credentials.availability();
    if (!available) throw new CounterphaseError(`${reason} So you were not signed in.`, 'unavailable');
  }

  /** The secret first, then the name of who is signed in. Without the name the secret does not stay. */
  async function keep(network, secret, shown) {
    await credentials.set(SECRET_NAMES[network], JSON.stringify(secret));
    try {
      await save((now) => ({ ...now, [network]: shown, done: { ...now.done, [network]: {} } }));
    } catch (err) {
      await credentials.remove(SECRET_NAMES[network]).catch(() => {});
      throw err;
    }
  }

  // ---- Signing in and out ------------------------------------------------------------------------

  /** The access token, only in memory. @type {{ server: string, did: string, access: string, until: number } | null} */
  let session = null;

  async function signInBluesky({ handle, password }) {
    const name = handleFrom(handle);
    const appPassword = appPasswordFrom(password);
    await assertCanKeep();
    return inTurn('bluesky', async () => {
      const made = await createSession(name, appPassword, http);
      await keep('bluesky', { server: made.server, did: made.did, refresh: made.refresh }, { handle: made.handle, server: new URL(made.server).hostname });
      session = { server: made.server, did: made.did, access: made.access, until: expiryOf(made.access) };
      return overview();
    });
  }

  /** By the random `state` that the server gives back, so nobody else can end a sign-in. */
  const waiting = new Map();

  async function beginMastodon({ server, origin }) {
    if (typeof origin !== 'string' || !ORIGIN_RE.test(origin)) throw invalid('That request is not valid.');
    const host = serverFrom(server);
    await assertCanKeep();
    const state = randomBytes(32).toString('base64url');
    const redirect = `${origin}${LANDING}`;
    const { url, ...app } = await startSignIn({ host, redirect, state }, http);
    for (const [id, one] of waiting) if (ctx.now() - one.at > VALID_MS) waiting.delete(id);
    while (waiting.size >= MAX_WAITING) waiting.delete(waiting.keys().next().value);
    waiting.set(state, { ...app, host, redirect, at: ctx.now(), step: 'waiting', problem: '' });
    return { id: state, url };
  }

  /** The browser comes back. Each sign-in ends once. Answers with the words for that tab. @param {URLSearchParams} query */
  async function land(query) {
    const one = waiting.get(query.get('state') || '');
    if (!one || one.step !== 'waiting') return 'That sign-in is over. Go back to Counterphase and sign in once more.';
    one.step = 'working';
    try {
      const code = query.get('code');
      if (!code) throw invalid('You did not sign in to Mastodon.');
      if (ctx.now() - one.at > VALID_MS) throw invalid('That took too long. Sign in once more.');
      await inTurn('mastodon', async () => {
        const token = await finishSignIn(one, code, http);
        const made = { server: one.host, clientId: one.clientId, clientSecret: one.clientSecret, token };
        const limits = await limitsOf(one.host, http);
        const before = kept.mastodon ? await credentials.get(SECRET_NAMES.mastodon).catch(() => null) : null;
        try {
          await keep('mastodon', made, { server: one.host, ...limits });
        } catch (err) {
          await revoke(made, http).catch(() => {});
          throw err;
        }
        // A sign-in that this one replaces is given back.
        if (before) await revoke(JSON.parse(before), http).catch(() => {});
      });
      one.step = 'done';
      return `You are signed in to ${one.host}. Close this tab and go back to Counterphase.`;
    } catch (err) {
      one.step = 'failed';
      one.problem = err instanceof CounterphaseError ? err.message : 'The sign-in could not be finished. Try again.';
      return `${one.problem} Go back to Counterphase.`;
    } finally {
      one.clientSecret = '';
      one.verifier = '';
    }
  }

  function progressOf(id) {
    const one = waiting.get(id);
    if (!one) throw new CounterphaseError('That sign-in is over. Sign in once more.', 'not_found');
    return { state: one.step === 'working' ? 'waiting' : one.step, problem: one.problem };
  }

  /** The stored secrets go, also when the server cannot be told. */
  async function signOut({ network }) {
    if (!Object.hasOwn(NAMES, network)) throw invalid('Choose Bluesky or Mastodon.');
    return inTurn(network, async () => {
      if (!kept[network]) return overview();
      let secret = null;
      try {
        secret = JSON.parse(await credentials.get(SECRET_NAMES[network]));
      } catch (err) {
        // A locked store says so and nothing changes. A value that is not ours is simply removed.
        if (err instanceof CounterphaseError) throw err;
      }
      let note = '';
      if (network === 'mastodon' && secret) {
        const status = await revoke(secret, http).then((answer) => answer.status, () => 0);
        if (status !== 200) note = `You are signed out here. ${secret.server} could not be told, so also remove Counterphase there, in the list of apps that can use your account.`;
      }
      if (network === 'bluesky' && secret) await deleteSession(secret.server, secret.refresh, http).catch(() => {});
      await credentials.remove(SECRET_NAMES[network]);
      if (network === 'bluesky') session = null;
      await save(({ [network]: _gone, done: { [network]: _theirs, ...done }, ...rest }) => ({ ...rest, done }));
      return { ...(await overview()), ...(note ? { note } : {}) };
    });
  }

  /** For Settings. No secret. */
  async function overview() {
    const { available, where, reason } = await credentials.availability();
    const signedIn = {};
    for (const network of Object.keys(NAMES)) {
      if (!kept[network]) continue;
      // Put back from a copy, or removed by hand: the name is here and the sign-in is not.
      const isThere = await credentials.has(SECRET_NAMES[network]).catch(() => true);
      signedIn[network] = { ...kept[network], ...(isThere ? {} : { expired: true }) };
    }
    return { canSignIn: available, ...(available ? { storedIn: where } : { cannot: reason }), ...signedIn };
  }

  // ---- Bluesky ----------------------------------------------------------------------------------

  async function renew() {
    const secret = await secretOf('bluesky');
    const next = await refreshSession(secret.server, secret.refresh, http);
    if (next.status === 400 || next.status === 401) throw await ended('bluesky');
    if (!next.refresh || (next.did && next.did !== secret.did)) throw refused('Bluesky did not answer as expected. Try again in a moment.');
    session = { server: secret.server, did: secret.did, access: next.access, until: expiryOf(next.access) };
    // The old token has stopped working, so the new one is kept before anything else is done.
    await credentials.set(SECRET_NAMES.bluesky, JSON.stringify({ server: secret.server, did: secret.did, refresh: next.refresh }));
    return session;
  }

  /** One signed request. A token that ran out is renewed once. */
  async function asMe(request) {
    const isKept = Boolean(session) && session.until > ctx.now() + 60_000;
    let answer = await request(isKept ? session : await renew());
    // A refused request did nothing, so it can be asked again with a new token.
    if (isKept && (answer.status === 400 || answer.status === 401)) answer = await request(await renew());
    if (answer.status === 401) throw await ended('bluesky');
    return answer;
  }

  function refusal(name, status) {
    if (status === 429) return refused(`${name} asked for a pause. Try again in a few minutes.`);
    if (status === 404) return gone();
    if (status === 403) return refused(`${name} does not allow this.`);
    return refused(`${name} did not do this. Try again in a moment.`);
  }

  async function blueskyPost(item) {
    const { actor, key } = blueskyPostOf(item.url);
    const did = actor.startsWith('did:') ? actor : await resolveHandle(actor.toLowerCase(), http);
    if (!did) throw gone();
    const uri = `at://${did}/app.bsky.feed.post/${key}`;
    const { status, value } = await asMe((me) => getPost(me, uri, http));
    if (status !== 200) throw refusal('Bluesky', status);
    const post = value?.posts?.[0];
    if (post?.uri !== uri || typeof post.cid !== 'string') throw gone();
    return post;
  }

  async function actBluesky(item, kind, on) {
    const post = await blueskyPost(item);
    const before = kept.done.bluesky?.[item.id] || {};
    const result = { liked: post.viewer?.like || before.liked || '', boosted: post.viewer?.repost || before.boosted || '' };
    const field = kind === 'like' ? 'liked' : 'boosted';
    const collection = COLLECTIONS[kind];
    if (on) {
      if (!result[field]) {
        const subject = { uri: post.uri, cid: post.cid };
        const { status, value } = await asMe((me) => createRecord(me, collection, { subject, createdAt: new Date(ctx.now()).toISOString() }, http));
        if (status !== 200 || typeof value?.uri !== 'string') throw refusal('Bluesky', status);
        result[field] = value.uri;
      }
      return result;
    }
    const keys = [post.viewer?.[kind === 'like' ? 'like' : 'repost'], before[field]].map((uri) => ownKeyOf(uri, session.did, collection)).filter(Boolean);
    for (const key of new Set(keys)) {
      const { status } = await asMe((me) => deleteRecord(me, collection, key, http));
      if (status !== 200) throw refusal('Bluesky', status);
    }
    result[field] = '';
    return result;
  }

  // ---- Mastodon ----------------------------------------------------------------------------------

  async function mastodonPost(item) {
    const account = await secretOf('mastodon');
    const { status, post } = await findPost(account, item.url, http);
    if (status === 401) throw await ended('mastodon');
    if (status !== 200) throw refusal(account.server, status);
    if (!post) throw new CounterphaseError(`${account.server} could not find this post. It may be gone, or your server may not exchange posts with the server it is on.`, 'not_found');
    return { account, post };
  }

  async function actMastodon(item, kind, on) {
    const { account, post } = await mastodonPost(item);
    const { status } = await press(account, post.id, kind, on, http);
    if (status === 401) throw await ended('mastodon');
    if (status !== 200) throw refusal(account.server, status);
    return { liked: kind === 'like' ? on : Boolean(post.favourited), boosted: kind === 'boost' ? on : Boolean(post.reblogged) };
  }

  // ---- What the person presses -------------------------------------------------------------------

  /** The post as the person's page has it, and the network it is on. */
  function postOf(id, door) {
    const item = typeof id === 'string' ? door.getItem(id) : null;
    const network = item && (item.kind === 'social' || isSocialPostAddress(item.url)) ? actionNetwork(item) : null;
    if (!network) throw gone();
    if (!kept[network]) throw refused(`Sign in to ${NAMES[network]} in Settings first.`);
    return { item, network };
  }

  async function act({ id, kind, on }, door) {
    if (!['like', 'boost'].includes(kind) || typeof on !== 'boolean') throw invalid('That request is not valid.');
    const { item, network } = postOf(id, door);
    return inTurn(network, async () => {
      const result = await (network === 'bluesky' ? actBluesky : actMastodon)(item, kind, on);
      await save((now) => {
        const { [item.id]: _before, ...others } = now.done[network] || {};
        const entries = Object.entries(result.liked || result.boosted ? { ...others, [item.id]: result } : others);
        return { ...now, done: { ...now.done, [network]: capped(entries, MAX_REMEMBERED) } };
      });
      return { ok: true, liked: Boolean(result.liked), boosted: Boolean(result.boosted) };
    });
  }

  /** Replies that went out, so that a second press makes no second post. */
  const sent = new Set();
  /** Shares that went out, each with the address of its post. */
  const shared = new Map();
  /** The record key chosen for a reply or a post that Bluesky did not answer. */
  const tries = new Map();

  const UNSURE = { reply: 'Your reply may have been sent. Check on NAME before you send it again.', post: 'Your post may have been made. Check on NAME before you post it again.' };
  async function sending(name, send, what = 'reply') {
    const unsure = () => refused(`${name} did not answer. ${UNSURE[what].replace('NAME', name)}`);
    let answer;
    try {
      answer = await send();
    } catch (err) {
      if (err instanceof NoAnswer) throw unsure();
      throw err;
    }
    if (answer.status >= 500) throw unsure();
    return answer;
  }

  /** The record key for one thing to be written: the same one when it is tried again. */
  function recordKeyFor(key) {
    const tried = tries.get(key);
    if (tried) return { rkey: tried, isAgain: true };
    const rkey = newRecordKey(ctx.now());
    tries.set(key, rkey);
    if (tries.size > MAX_DRAFTS) tries.delete(tries.keys().next().value);
    return { rkey, isAgain: false };
  }

  const isThere = async (rkey) => (await asMe((me) => getRecord(me, COLLECTIONS.reply, rkey, http))).status === 200;

  async function replyBluesky(item, text, key) {
    const post = await blueskyPost(item);
    if (post.viewer?.replyDisabled) throw refused('This person limits who can reply, so your reply would not show.');
    const parent = { uri: post.uri, cid: post.cid };
    const top = post.record?.reply?.root;
    const root = typeof top?.uri === 'string' && typeof top.cid === 'string' ? { uri: top.uri, cid: top.cid } : parent;
    const { rkey, isAgain } = recordKeyFor(key);
    if (isAgain && await isThere(rkey)) return;
    const record = { text, createdAt: new Date(ctx.now()).toISOString(), reply: { root, parent }, ...linkFacets(text) };
    const { status } = await sending('Bluesky', () => asMe((me) => createRecord(me, COLLECTIONS.reply, record, http, rkey)));
    if (status !== 200) throw refusal('Bluesky', status);
  }

  async function replyMastodon(item, text, key) {
    const { account, post } = await mastodonPost(item);
    const { status } = await sending(account.server, () => postReply(account, post, text, key, http));
    if (status === 401) throw await ended('mastodon');
    if (status === 422) throw refused(`${account.server} refused this reply. It may be too long.`);
    if (status !== 200) throw refusal(account.server, status);
  }

  const wordsOf = (text) => (typeof text === 'string' ? text.replace(/\r\n?/g, '\n').trim() : '');

  function isTooLong(words, network) {
    const limit = network === 'bluesky' ? BLUESKY_LIMIT : kept.mastodon.maxCharacters;
    return words.length > 100_000 || replyLength(words, network, kept.mastodon?.urlCharacters) > limit || (network === 'bluesky' && Buffer.byteLength(words) > BLUESKY_BYTES);
  }

  async function reply({ id, text, draft }, door) {
    if (typeof draft !== 'string' || !DRAFT_RE.test(draft)) throw invalid('That request is not valid.');
    const words = wordsOf(text);
    if (!words) throw invalid('Write your reply first.');
    const { item, network } = postOf(id, door);
    if (isTooLong(words, network)) throw invalid(`Your reply is too long for ${NAMES[network]}.`);
    return inTurn(network, async () => {
      if (sent.has(draft)) return { ok: true };
      // The same draft with other words is another reply.
      const key = createHash('sha256').update(`${draft}\n${item.id}\n${words}`).digest('hex');
      await (network === 'bluesky' ? replyBluesky : replyMastodon)(item, words, key);
      sent.add(draft);
      if (sent.size > MAX_DRAFTS) sent.delete(sent.values().next().value);
      return { ok: true };
    });
  }

  // ---- Sharing an item ---------------------------------------------------------------------------

  /** A card with the address and the title that the item already has. Nothing is fetched for it, so it has no picture. */
  async function postBluesky(share, text, key) {
    const { rkey, isAgain } = recordKeyFor(key);
    if (!isAgain || !await isThere(rkey)) {
      const card = share.title ? { embed: { $type: 'app.bsky.embed.external', external: { uri: share.url, title: share.title, description: '' } } } : {};
      const record = { text, createdAt: new Date(ctx.now()).toISOString(), ...linkFacets(text, share.url), ...card };
      const { status } = await sending('Bluesky', () => asMe((me) => createRecord(me, COLLECTIONS.reply, record, http, rkey)), 'post');
      if (status === 429 || status === 403) throw refusal('Bluesky', status);
      if (status !== 200) throw refused('Bluesky did not post this. Try again in a moment.');
    }
    return `https://bsky.app/profile/${session.did}/post/${rkey}`;
  }

  /** The address of the new post, only when it is a page of the person's own server. */
  async function postMastodon(share, text, key) {
    const account = await secretOf('mastodon');
    const { status, value } = await sending(account.server, () => postStatus(account, text, key, http), 'post');
    if (status === 401) throw await ended('mastodon');
    if (status === 422) throw refused(`${account.server} refused this post. It may be too long.`);
    if (status !== 200) throw refused(`${account.server} did not post this. Try again in a moment.`);
    const page = URL.canParse(value?.url || '') ? new URL(value.url) : null;
    return page?.protocol === 'https:' && page.host === account.server ? page.href : '';
  }

  /** A new post about an item. What may be shared is decided here again, from the item as it is stored. */
  async function post({ id, network, text, draft }, door) {
    if (typeof draft !== 'string' || !DRAFT_RE.test(draft) || !Object.hasOwn(NAMES, network)) throw invalid('That request is not valid.');
    const words = wordsOf(text);
    if (!words) throw invalid('Write your post first.');
    const item = typeof id === 'string' ? door.getItem(id) : null;
    const share = item && !ctx.store.privacy.isPrivate(id) ? shareOf(item) : null;
    if (!share) throw new CounterphaseError('This can’t be shared.', 'not_found');
    if (!kept[network]) throw refused(`Sign in to ${NAMES[network]} in Settings first.`);
    if (isTooLong(words, network)) throw invalid(`Your post is too long for ${NAMES[network]}.`);
    return inTurn(network, async () => {
      // The same draft with other words, or to the other network, is another post.
      const key = createHash('sha256').update(`${draft}\n${network}\n${id}\n${words}`).digest('hex');
      if (!shared.has(draft + network)) {
        shared.set(draft + network, await (network === 'bluesky' ? postBluesky : postMastodon)(share, words, key));
        if (shared.size > MAX_DRAFTS) shared.delete(shared.keys().next().value);
      }
      return { ok: true, url: shared.get(draft + network) };
    });
  }

  const route = (method, name, handle) => ({
    method, path: `/api/social-actions/${name}`, door: /** @type {const} */ ('person'), onlyPage: true,
    handle: async (request) => ({ body: await handle({ ...request, body: request.body || {} }) }),
  });

  return {
    routes: [
      route('GET', 'accounts', () => overview()),
      route('POST', 'bluesky', ({ body }) => signInBluesky(body)),
      route('POST', 'mastodon', ({ body }) => beginMastodon(body)),
      route('GET', 'progress', ({ query }) => progressOf(query.get('id') || '')),
      route('POST', 'sign-out', ({ body }) => signOut(body)),
      route('POST', 'act', ({ body, door }) => act(body, door)),
      route('POST', 'reply', ({ body, door }) => reply(body, door)),
      route('POST', 'post', ({ body, door }) => post(body, door)),
    ],
    landing: { path: LANDING, land },
    /** Who is signed in and what they liked and boosted, for the person's page alone. */
    status: (door) => {
      if (door.name !== 'person' || (!kept.bluesky && !kept.mastodon)) return {};
      const done = Object.values(kept.done).flatMap((one) => Object.entries(one))
        .map(([id, { liked, boosted }]) => [id, { liked: Boolean(liked), boosted: Boolean(boosted) }]);
      return { ...(kept.bluesky ? { bluesky: kept.bluesky } : {}), ...(kept.mastodon ? { mastodon: kept.mastodon } : {}), done: Object.fromEntries(done) };
    },
    stop: () => Promise.all([turns.bluesky, turns.mastodon, saving]),
  };
}
