// SECURITY REVIEW REQUIRED
/**
 * Bluesky with an app password. The session is made with the account's own server. Only the refresh token is kept, in the
 * credential store; the app password is used once and then forgotten.
 */
import { CounterphaseError } from '../../errors.mjs';

/** Where accounts hosted by Bluesky sign in. */
const DEFAULT_SERVER = 'https://bsky.social';
const RESOLVE = 'https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle';
const DIRECTORY = 'https://plc.directory';
const HOST_RE = /^(?=.{4,200}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
const DID_RE = /^did:(?:plc:[a-z2-7]{1,60}|web:[a-z0-9.-]{4,200}|[a-z]+:[\w.-]{1,100})$/;
/** The form of an app password. The password of the account is refused here, before anything is sent. */
const APP_PASSWORD_RE = /^[a-z0-9]{4}(?:-[a-z0-9]{4}){3}$/i;
export const COLLECTIONS = { like: 'app.bsky.feed.like', boost: 'app.bsky.feed.repost', reply: 'app.bsky.feed.post' };

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/** `@name.bsky.social`, or a domain of the person's own. */
export function handleFrom(input) {
  const handle = typeof input === 'string' ? input.trim().replace(/^@/, '').toLowerCase() : '';
  if (!HOST_RE.test(handle)) throw invalid('Type your whole handle, like name.bsky.social.');
  return handle;
}

export function appPasswordFrom(input) {
  const password = typeof input === 'string' ? input.trim() : '';
  if (!APP_PASSWORD_RE.test(password)) throw invalid('That is not an app password. An app password looks like abcd-efgh-ijkl-mnop.');
  return password;
}

/** The personal data server named in a DID document, as an https origin, or ''. */
function serverIn(document) {
  const service = (Array.isArray(document?.service) ? document.service : [])
    .find((one) => one?.type === 'AtprotoPersonalDataServer' && String(one.id).endsWith('#atproto_pds'));
  try {
    const url = new URL(service.serviceEndpoint);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && HOST_RE.test(url.hostname) ? url.origin : '';
  } catch {
    return '';
  }
}

/** The DID behind a handle, or '' when nobody has it. Throws when that could not be asked. @param {ReturnType<typeof import('./http.mjs').createHttp>} http */
export async function resolveHandle(handle, http) {
  const { status, value } = await http(`${RESOLVE}?${new URLSearchParams({ handle })}`);
  if (status === 429 || status >= 500) throw new CounterphaseError('Bluesky did not answer. Try again in a moment.', 'unavailable');
  return status === 200 && DID_RE.test(String(value?.did)) ? value.did : '';
}

/** Which server the password goes to. @returns {Promise<{ server: string, did: string }>} */
async function findServer(handle, http) {
  // Without an answer the password of an account elsewhere must not go to Bluesky. A bsky.social handle can only be there.
  const did = await resolveHandle(handle, http).catch((err) => {
    if (handle.endsWith('.bsky.social')) return '';
    throw err;
  });
  // A handle that nobody can look up goes to Bluesky, which says if it does not know it.
  if (!did) return { server: DEFAULT_SERVER, did: '' };
  const domain = did.startsWith('did:web:') ? did.slice('did:web:'.length) : '';
  if (domain && !HOST_RE.test(domain)) throw invalid('The server of this account could not be checked, so nothing was sent.');
  const { status, value } = await http(domain ? `https://${domain}/.well-known/did.json` : `${DIRECTORY}/${did}`);
  // The document has to name this handle too, or one account could point at another's server.
  const isTheirs = status === 200 && value?.id === did && Array.isArray(value.alsoKnownAs) && value.alsoKnownAs.includes(`at://${handle}`);
  const server = isTheirs ? serverIn(value) : '';
  if (!server) throw invalid('The server of this account could not be checked, so nothing was sent. Try again in a moment.');
  return { server: new URL(server).hostname.endsWith('.host.bsky.network') ? DEFAULT_SERVER : server, did };
}

/** @returns {Promise<{ did: string, handle: string, server: string, access: string, refresh: string }>} */
export async function createSession(handle, password, http) {
  const { server, did } = await findServer(handle, http);
  const { status, value } = await http(`${server}/xrpc/com.atproto.server.createSession`, { json: { identifier: handle, password } });
  if (status === 429) throw new CounterphaseError('Bluesky asked for a pause. Try again in a few minutes.', 'conflict');
  if (status === 400 || status === 401) throw invalid('Bluesky did not accept that handle and app password.');
  if (status !== 200 || !DID_RE.test(String(value?.did)) || (did && value.did !== did) || !isToken(value.accessJwt) || !isToken(value.refreshJwt)) {
    throw new CounterphaseError('Bluesky did not complete the sign-in. Try again in a moment.', 'conflict');
  }
  return {
    did: value.did,
    handle: HOST_RE.test(String(value.handle).toLowerCase()) ? value.handle.toLowerCase() : handle,
    server: serverIn(value.didDoc) || server,
    access: value.accessJwt,
    refresh: value.refreshJwt,
  };
}

const isToken = (value) => typeof value === 'string' && /^[\w.~+/=-]{8,1200}$/.test(value);

/** A new pair of tokens. The old refresh token stops working. */
export async function refreshSession(server, refresh, http) {
  const { status, value } = await http(`${server}/xrpc/com.atproto.server.refreshSession`, { method: 'POST', token: refresh });
  const isDone = status === 200 && isToken(value?.accessJwt) && isToken(value?.refreshJwt);
  return { status, ...(isDone ? { did: value.did, access: value.accessJwt, refresh: value.refreshJwt } : {}) };
}

export const deleteSession = (server, refresh, http) => http(`${server}/xrpc/com.atproto.server.deleteSession`, { method: 'POST', token: refresh });

/** When an access token runs out, from its own claims. 0 when it does not say. */
export function expiryOf(token) {
  try {
    return Number(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).exp) * 1000 || 0;
  } catch {
    return 0;
  }
}

/** @typedef {{ server: string, did: string, access: string }} Session */

/** @param {Session} session */
export const getPost = (session, uri, http) => http(`${session.server}/xrpc/app.bsky.feed.getPosts?${new URLSearchParams({ uris: uri })}`, { token: session.access });

export const getRecord = (session, collection, rkey, http) => http(`${session.server}/xrpc/com.atproto.repo.getRecord?${new URLSearchParams({ repo: session.did, collection, rkey })}`, { token: session.access });

/** Only ever in the person's own repository. */
export const createRecord = (session, collection, record, http, rkey) => http(`${session.server}/xrpc/com.atproto.repo.createRecord`, {
  token: session.access, json: { repo: session.did, collection, ...(rkey ? { rkey } : {}), record: { $type: collection, ...record } },
});

export const deleteRecord = (session, collection, rkey, http) => http(`${session.server}/xrpc/com.atproto.repo.deleteRecord`, {
  token: session.access, json: { repo: session.did, collection, rkey },
});

/** The record key of one of the person's own records of this kind, or ''. */
export function ownKeyOf(uri, did, collection) {
  const start = `at://${did}/${collection}/`;
  const key = typeof uri === 'string' && uri.startsWith(start) ? uri.slice(start.length) : '';
  return /^[\w.~-]{1,60}$/.test(key) ? key : '';
}

const TID_LETTERS = '234567abcdefghijklmnopqrstuvwxyz';
/** A record key in Bluesky's own form, from the time. Chosen here, so that one reply cannot be made twice. */
export function newRecordKey(now) {
  let value = (BigInt(now) * 1000n << 10n) | BigInt(Math.floor(Math.random() * 1024));
  let key = '';
  for (let i = 0; i < 13; i += 1, value >>= 5n) key = TID_LETTERS[Number(value & 31n)] + key;
  return key;
}

const linkAt = (text, at, uri) => {
  const byteStart = Buffer.byteLength(text.slice(0, at));
  return { index: { byteStart, byteEnd: byteStart + Buffer.byteLength(uri) }, features: [{ $type: 'app.bsky.richtext.facet#link', uri }] };
};

/**
 * Addresses in a post are links only when the post says where they are, counted in bytes. `known` is an address that is
 * linked whole, also when it ends in a bracket or another mark that would otherwise be taken for punctuation.
 */
export function linkFacets(text, known = '') {
  const from = known ? text.indexOf(known) : -1;
  // Only when it stands there by itself: not as the start of a longer address.
  const own = from >= 0 && /^(?:$|[\s.,;:!?)\]'"])/.test(text.slice(from + known.length)) ? linkAt(text, from, known) : null;
  const facets = [...text.matchAll(/https?:\/\/[^\s]+/g)].map((match) => linkAt(text, match.index, match[0].replace(/[.,;:!?)\]'"]+$/, '')))
    .filter(({ index }) => !own || index.byteEnd <= own.index.byteStart || index.byteStart >= own.index.byteEnd);
  if (own) facets.unshift(own);
  return facets.length ? { facets } : {};
}
