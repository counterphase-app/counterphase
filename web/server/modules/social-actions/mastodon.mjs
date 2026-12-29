// SECURITY REVIEW REQUIRED
/**
 * Mastodon with the usual sign-in on the person's own server (OAuth authorization code, with PKCE). An app is registered there,
 * and the browser comes back to this server on 127.0.0.1.
 */
import { createHash, randomBytes } from 'node:crypto';

import { MASTODON_LIMIT, MASTODON_URL_LENGTH } from '../../../src/shared/postActions.js';
import { CounterphaseError } from '../../errors.mjs';
import { assertFetchableUrl } from '../../safe-fetch.mjs';

/** `read:search` finds a post on the person's own server, the other two like, boost, reply and post a share. Nothing else. */
export const SCOPES = 'read:search write:favourites write:statuses';
const HOST_RE = /^(?=.{4,200}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
const ID_RE = /^[\w-]{1,60}$/;

const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const isToken = (value) => typeof value === 'string' && /^[\w.~+/=-]{8,400}$/.test(value);

/** The server the person typed: `mastodon.social`, its https address, or their whole `@name@mastodon.social`. */
export function serverFrom(input) {
  let text = typeof input === 'string' ? input.trim().toLowerCase() : '';
  text = /^@?[\w.-]{1,60}@([^@/]+)$/.exec(text)?.[1] || text.replace(/^https:\/\//, '').replace(/\/+$/, '');
  const refuse = () => invalid('Type the address of your Mastodon server, like mastodon.social.');
  if (!HOST_RE.test(text)) throw refuse();
  try {
    // The rule for every address a person types: nothing on this computer or a private network.
    assertFetchableUrl(`https://${text}`);
  } catch {
    throw refuse();
  }
  return text;
}

/**
 * Registers Counterphase on the server and gives the page to sign in on.
 * @param {{ host: string, redirect: string, state: string }} to
 * @param {ReturnType<typeof import('./http.mjs').createHttp>} http
 */
export async function startSignIn({ host, redirect, state }, http) {
  const { value: app } = await http(`https://${host}/api/v1/apps`, { form: { client_name: 'Counterphase', redirect_uris: redirect, scopes: SCOPES } });
  if (!isToken(app?.client_id) || !isToken(app.client_secret)) throw invalid(`${host} did not answer like a Mastodon server. Check the address.`);
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return {
    clientId: app.client_id,
    clientSecret: app.client_secret,
    verifier,
    url: `https://${host}/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: app.client_id, redirect_uri: redirect, scope: SCOPES, state, code_challenge: challenge, code_challenge_method: 'S256' })}`,
  };
}

export async function finishSignIn({ host, redirect, clientId, clientSecret, verifier }, code, http) {
  const { value } = await http(`https://${host}/oauth/token`, {
    form: { grant_type: 'authorization_code', code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirect, code_verifier: verifier },
  });
  if (!isToken(value?.access_token)) throw invalid(`${host} did not complete the sign-in. Try again.`);
  const granted = String(value.scope || '').split(/\s+/);
  if (!SCOPES.split(' ').every((scope) => granted.includes(scope))) {
    await revoke({ server: host, clientId, clientSecret, token: value.access_token }, http).catch(() => {});
    throw invalid(`${host} did not allow everything that is needed, so you were not signed in.`);
  }
  return value.access_token;
}

export const revoke = ({ server, clientId, clientSecret, token }, http) => http(`https://${server}/oauth/revoke`, { form: { client_id: clientId, client_secret: clientSecret, token } });

/** How long a reply may be there. The usual limits when the server does not say. */
export async function limitsOf(host, http) {
  const statuses = (await http(`https://${host}/api/v2/instance`).catch(() => null))?.value?.configuration?.statuses;
  const number = (value, usual) => (Number.isSafeInteger(value) && value > 0 && value <= 100_000 ? value : usual);
  return { maxCharacters: number(statuses?.max_characters, MASTODON_LIMIT), urlCharacters: number(statuses?.characters_reserved_per_url, MASTODON_URL_LENGTH) };
}

const sameAddress = (one, other) => URL.canParse(one || '') && new URL(one).href === other;

/**
 * The same post on the person's own server, which gives it its own number there. Null when the server does not find it.
 * @param {{ server: string, token: string }} account @param {string} address   Where the post was written
 */
export async function findPost({ server, token }, address, http) {
  const wanted = new URL(address).href;
  const { status, value } = await http(`https://${server}/api/v2/search?${new URLSearchParams({ q: wanted, resolve: 'true', type: 'statuses', limit: '5' })}`, { token });
  // A search can also answer with posts that only mention the address, so it has to be the post itself.
  const post = (Array.isArray(value?.statuses) ? value.statuses : []).find((one) => ID_RE.test(String(one?.id)) && (sameAddress(one.url, wanted) || sameAddress(one.uri, wanted)));
  return { status, post: post || null };
}

const PRESSES = { like: ['unfavourite', 'favourite'], boost: ['unreblog', 'reblog'] };

/** @param {'like' | 'boost'} kind */
export const press = ({ server, token }, id, kind, on, http) => http(`https://${server}/api/v1/statuses/${id}/${PRESSES[kind][on ? 1 : 0]}`, { method: 'POST', token });

/**
 * One reply. The server keeps the key for an hour and makes no second post for it.
 * A reply to a post that is not public is no more public than that post, and keeps its content warning.
 */
export const postReply = ({ server, token }, to, text, key, http) => http(`https://${server}/api/v1/statuses`, {
  token,
  headers: { 'Idempotency-Key': key },
  json: {
    status: text,
    in_reply_to_id: to.id,
    ...(['unlisted', 'private', 'direct'].includes(to.visibility) ? { visibility: to.visibility } : {}),
    ...(typeof to.spoiler_text === 'string' && to.spoiler_text ? { spoiler_text: to.spoiler_text, sensitive: true } : {}),
  },
});

/** A new post, as visible as the account's own setting says. The server makes no second one for the same key. */
export const postStatus = ({ server, token }, text, key, http) => http(`https://${server}/api/v1/statuses`, { token, headers: { 'Idempotency-Key': key }, json: { status: text } });
