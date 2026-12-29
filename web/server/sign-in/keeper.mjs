// SECURITY REVIEW REQUIRED
/**
 * Signing in to a Google or Microsoft account on the provider's own page (OAuth 2.0, authorization code with PKCE, for an app on
 * the person's own computer), and staying signed in.
 *
 * - The browser goes to the provider and comes back to this server on 127.0.0.1 (or `localhost`, which the server sends on to
 *   127.0.0.1). Only an answer with a `state` that this server gave out does anything.
 * - The refresh token is kept only in the system credential store, where mail passwords are, under one name per account
 *   (`signin-<12 hex>`). Mail and calendar of the same account share it.
 * - Access tokens stay in memory and are renewed a minute before they run out, or when a server refused one.
 * - No token ever goes into an answer to the page, into a log, into an error message or into a file of Counterphase.
 * - Who may start or finish a sign-in is decided by the routes (modules/sign-in): only the person, on the page.
 */
import crypto from 'node:crypto';

import { AccountError } from '../account-error.mjs';
import { CounterphaseError } from '../errors.mjs';
import { readClients } from './clients.mjs';
import { LANDING, PROVIDER_IDS, PROVIDERS } from './providers.mjs';

const VALID_MS = 10 * 60_000;
/** After the browser came back, how long the result waits for the page to connect it. */
const READY_MS = 10 * 60_000;
const MAX_WAITING = 10;
const EARLY_MS = 60_000;
const PART_LENGTH = 1400;
const MAX_PARTS = 4;
const ORIGIN_RE = /^http:\/\/127\.0\.0\.1:(\d{2,5})$/;
const ADDRESS_RE = /^[^\s@]{1,200}@[a-z0-9.-]{1,200}\.[a-z0-9-]{2,63}$/i;

const random = () => crypto.randomBytes(32).toString('base64url');
const challengeOf = (verifier) => crypto.createHash('sha256').update(verifier).digest('base64url');
const invalid = (message) => new CounterphaseError(message, 'invalid_request');
/** One name per provider and address, so that its mail and its calendar find the same sign-in. */
export const keyOf = (provider, address) => crypto.createHash('sha256').update(`${provider}:${address.toLowerCase()}`).digest('hex').slice(0, 12);
const entryName = (key, part = 1) => (part === 1 ? `signin-${key}` : `signin-${key}-${part}`);

/**
 * Why a sign-in did not finish, in words for the person. Each says what they can do.
 * @type {Record<string, (name: string, more?: any) => string>}
 */
const PROBLEMS = {
  cancelled: () => 'Signing in was cancelled. Nothing was connected.',
  refused: () => 'Permission was not given, so nothing was connected. Try again and allow access.',
  permission: (name, parts) => `Counterphase needs permission to ${parts} to connect this account. Sign in again and leave that box ticked.`,
  wrongAccount: (_name, { got, wanted }) => `You signed in as ${got}. To reconnect this account, sign in as ${wanted}.`,
  slow: () => 'Signing in took too long. Start again.',
  network: (name) => `${name} could not be reached. Check your connection and try again.`,
  setup: (name) => `Signing in with ${name} is not set up correctly on this computer. Nothing was connected.`,
  noAddress: (name) => `${name} did not say which account you signed in with. Try again.`,
};

/**
 * @typedef {{ provider: 'microsoft' | 'google', key: string, address: string }} Grant   What an account remembers of its sign-in. No secret
 * @typedef {Grant & { accessToken: string, refreshToken: string, expiresAt: number, granted: Record<'mail' | 'calendar', boolean> }} Claim
 *
 * @param {{
 *   credentials: ReturnType<typeof import('../credentials.mjs').createCredentialStore>,
 *   fetchFn: (url: string, options: { form?: string, headers?: Record<string, string>, maxBytes?: number, signal?: AbortSignal }) => Promise<{ status: number, body: Buffer }>,
 *   now?: () => number,
 *   clients?: () => import('./clients.mjs').Clients,
 *   providers?: Record<string, import('./providers.mjs').Provider>,   For tests: stand-ins on this computer
 * }} options
 */
export function createSignInKeeper({ credentials, fetchFn, now = Date.now, clients = () => readClients(), providers = PROVIDERS }) {
  /** By `state`, which only the browser and this server know. */
  const waiting = new Map();
  /** By id, which the page uses to ask how it went. Holds tokens until the page connects the account, never longer than READY_MS. */
  const byId = new Map();
  /** Access tokens in memory, by key. */
  const access = new Map();
  /** One renewal at a time for each key. */
  const renewing = new Map();
  const renewed = [];

  const providerOf = (id) => {
    if (!PROVIDER_IDS.includes(id) || !providers[id]) throw invalid('Choose Google or Microsoft.');
    return providers[id];
  };
  const clientOf = (id) => clients()?.[id] || null;

  function tidy() {
    for (const [id, one] of byId) {
      const isOld = one.state === 'waiting' ? now() - one.at > VALID_MS : now() - one.at > VALID_MS + READY_MS;
      if (isOld) drop(id);
    }
    while (byId.size >= MAX_WAITING) drop(byId.keys().next().value);
  }
  function drop(id) {
    const one = byId.get(id);
    if (!one) return;
    waiting.delete(one.state_);
    byId.delete(id);
  }

  /** The provider's answer as JSON. What it says is never repeated to the person. */
  async function post(url, fields) {
    let answer;
    try {
      answer = await fetchFn(url, { form: new URLSearchParams(fields).toString(), headers: { Accept: 'application/json' }, maxBytes: 256 * 1024 });
    } catch {
      return { status: 0, value: null };
    }
    let value = null;
    try {
      value = JSON.parse(Buffer.from(answer.body).toString('utf8'));
    } catch {
      // Not JSON: treated as no answer.
    }
    return { status: answer.status, value: value && typeof value === 'object' ? value : null };
  }

  /** Who signed in, from the ID token that came straight from the provider over HTTPS (OpenID Connect Core 3.1.3.7). */
  function addressIn(idToken) {
    try {
      const claims = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'));
      const address = [claims.email, claims.preferred_username].find((one) => typeof one === 'string' && ADDRESS_RE.test(one.trim()));
      return address ? address.trim().toLowerCase() : '';
    } catch {
      return '';
    }
  }

  // ---- The refresh token in the credential store ----------------------------------------------

  async function saveRefresh(key, token) {
    if (typeof token !== 'string' || !/^[\x21-\x7e]+$/.test(token) || token.length > PART_LENGTH * MAX_PARTS) {
      throw new CounterphaseError('The sign-in could not be saved on this computer. Nothing was connected.', 'key_store_failed');
    }
    const parts = [];
    for (let at = 0; at < token.length; at += PART_LENGTH) parts.push(token.slice(at, at + PART_LENGTH));
    await credentials.set(entryName(key), `${parts.length}|${parts[0]}`);
    for (let part = 2; part <= MAX_PARTS; part += 1) {
      if (part <= parts.length) await credentials.set(entryName(key, part), parts[part - 1]);
      else if (await credentials.has(entryName(key, part))) await credentials.remove(entryName(key, part));
    }
  }
  async function readRefresh(key) {
    const first = await credentials.get(entryName(key));
    const [, count, start] = /^([1-4])\|(.+)$/s.exec(first || '') || [];
    if (!count) return null;
    let token = start;
    for (let part = 2; part <= Number(count); part += 1) {
      const more = await credentials.get(entryName(key, part));
      if (!more) return null;
      token += more;
    }
    return token;
  }
  async function removeRefresh(key) {
    for (let part = 1; part <= MAX_PARTS; part += 1) if (part === 1 || (await credentials.has(entryName(key, part)))) await credentials.remove(entryName(key, part));
  }

  // ---- Starting and finishing in the browser -----------------------------------------------------

  /**
   * @param {any} wanted   `provider`, `origin` (the page's own, on 127.0.0.1), `parts` and, to reconnect an account, its `address`
   * @returns {Promise<{ id: string, url: string }>}   `url` is the provider's page
   */
  async function begin(wanted) {
    const provider = providerOf(wanted?.provider);
    const client = clientOf(provider.id);
    if (!client) throw new CounterphaseError(`Signing in with ${provider.name} is not available on this computer.`, 'unavailable');
    const port = ORIGIN_RE.exec(typeof wanted.origin === 'string' ? wanted.origin : '')?.[1];
    if (!port) throw invalid('That request is not valid.');
    const parts = Array.isArray(wanted.parts) ? provider.parts.filter((part) => wanted.parts.includes(part)) : provider.parts;
    if (!parts.length) throw invalid('Choose mail or calendar.');
    const address = typeof wanted.address === 'string' && wanted.address ? wanted.address.trim().toLowerCase() : '';
    if (address && !ADDRESS_RE.test(address)) throw invalid('Enter your full email address.');
    tidy();
    const id = random();
    const state = random();
    const verifier = random();
    const redirect = `http://${provider.loopback}:${port}${LANDING}`;
    const scopes = provider.scopes(parts);
    const query = new URLSearchParams({
      client_id: client.clientId, response_type: 'code', redirect_uri: redirect, scope: scopes.join(' '), state,
      code_challenge: challengeOf(verifier), code_challenge_method: 'S256', ...provider.extra, ...(address ? { login_hint: address } : {}),
    });
    byId.set(id, { id, state_: state, provider: provider.id, parts, expected: address, verifier, redirect, scopes, at: now(), state: 'waiting', problem: '', kind: '' });
    waiting.set(state, id);
    return { id, url: `${provider.authorize}?${query}` };
  }

  /**
   * The browser comes back with `state` and `code`, or with `error`. Each sign-in ends once.
   * @param {URLSearchParams} query @returns {Promise<'signed-in' | 'failed' | 'unknown'>}
   */
  async function land(query) {
    const id = waiting.get(query.get('state') || '');
    const one = id && byId.get(id);
    if (!one || one.state !== 'waiting') return 'unknown';
    waiting.delete(one.state_);
    const provider = providers[one.provider];
    const fail = (kind, more) => {
      Object.assign(one, { state: 'failed', kind, problem: PROBLEMS[kind](provider.name, more), verifier: '', at: now() });
      return /** @type {const} */ ('failed');
    };
    if (now() - one.at > VALID_MS) return fail('slow');
    const error = query.get('error');
    if (error) return fail(error === 'access_denied' && !/AADSTS65004/.test(query.get('error_description') || '') ? 'cancelled' : 'refused');
    const code = query.get('code');
    if (!code) return fail('refused');
    const client = clientOf(provider.id);
    if (!client) return fail('setup');
    one.state = 'reading';
    const { status, value } = await post(provider.token, {
      grant_type: 'authorization_code', code, code_verifier: one.verifier, redirect_uri: one.redirect, client_id: client.clientId,
      ...(provider.usesSecret ? { client_secret: client.clientSecret } : {}),
    });
    one.verifier = '';
    if (!status) return fail('network');
    if (status !== 200 || typeof value?.access_token !== 'string') return fail(value?.error === 'invalid_client' || value?.error === 'unauthorized_client' ? 'setup' : 'refused');
    if (typeof value.refresh_token !== 'string') return fail('refused');
    const address = addressIn(value.id_token);
    if (!address) return fail('noAddress');
    if (one.expected && one.expected !== address) return fail('wrongAccount', { got: address, wanted: one.expected });
    const granted = provider.granted(typeof value.scope === 'string' ? value.scope : '', one.scopes);
    const allowed = one.parts.filter((part) => granted[part]);
    if (!allowed.length) return fail('permission', one.parts.includes('calendar') && one.parts.includes('mail') ? 'read your mail or calendar' : one.parts.includes('calendar') ? 'see and change your calendar' : 'read and send your mail');
    Object.assign(one, {
      state: 'ready', at: now(), address, granted: Object.fromEntries(one.parts.map((part) => [part, Boolean(granted[part])])),
      tokens: { accessToken: value.access_token, refreshToken: value.refresh_token, expiresAt: now() + lifetime(value.expires_in) },
    });
    return 'signed-in';
  }

  /** How the sign-in with this id is going, for the page. Never a token. @param {string} id */
  function progress(id) {
    tidy();
    const one = byId.get(String(id || ''));
    if (!one) throw new CounterphaseError('That sign-in is over. Start again.', 'not_found');
    return {
      state: one.state, provider: one.provider, parts: one.parts,
      ...(one.state === 'ready' ? { address: one.address, granted: one.granted } : {}),
      ...(one.state === 'failed' ? { problem: one.problem, kind: one.kind } : {}),
    };
  }

  /**
   * What an account needs to connect with this sign-in, for one part. The page connects mail and calendar one after the other,
   * and may try again after a server said no, so the result stays until the page says it is done (`cancel`) or it is too old.
   * @param {string} id @param {'mail' | 'calendar'} part @returns {Claim}
   */
  function claim(id, part) {
    tidy();
    const one = byId.get(String(id || ''));
    if (!one || one.state !== 'ready') throw invalid('That sign-in is over. Sign in again.');
    if (!one.granted[part]) throw invalid(part === 'calendar' ? 'Your calendar was not allowed when you signed in. Sign in again and allow it.' : 'Your mail was not allowed when you signed in. Sign in again and allow it.');
    return { provider: one.provider, key: keyOf(one.provider, one.address), address: one.address, granted: one.granted, ...one.tokens };
  }

  /** @param {string} id */
  const cancel = (id) => void drop(String(id || ''));

  // ---- Staying signed in ---------------------------------------------------------------------

  /** Keeps a new sign-in: the refresh token in the credential store, the access token here. @param {Claim} given */
  async function keep(given) {
    await saveRefresh(given.key, given.refreshToken);
    access.set(given.key, { token: given.accessToken, expiresAt: given.expiresAt });
    for (const listener of renewed) listener(given.key);
  }

  /**
   * A working access token for an account, renewed when it is about to run out.
   * @param {Grant} grant @returns {Promise<string>}
   */
  async function accessFor(grant) {
    const provider = providers[grant?.provider];
    if (!provider || typeof grant.key !== 'string') throw new AccountError('attention', 'This account’s sign-in is incomplete. Sign in again.');
    const cached = access.get(grant.key);
    if (cached && cached.expiresAt - EARLY_MS > now()) return cached.token;
    if (!renewing.has(grant.key)) {
      renewing.set(grant.key, renew(provider, grant.key).finally(() => renewing.delete(grant.key)));
    }
    return renewing.get(grant.key);
  }

  async function renew(provider, key) {
    const again = `Sign in to ${provider.name} again to keep this account connected.`;
    const client = clientOf(provider.id);
    if (!client) throw new AccountError('attention', `Signing in with ${provider.name} is no longer set up on this computer.`);
    const refreshToken = await readRefresh(key);
    if (!refreshToken) throw new AccountError('signin', again);
    const { status, value } = await post(provider.token, {
      grant_type: 'refresh_token', refresh_token: refreshToken, client_id: client.clientId,
      ...(provider.usesSecret ? { client_secret: client.clientSecret } : {}), ...(provider.refreshScope ? { scope: provider.refreshScope } : {}),
    });
    if (!status || status >= 500 || status === 429) throw new AccountError('temporary', `${provider.name} could not be reached. Counterphase will try again.`);
    if (status !== 200 || typeof value?.access_token !== 'string') {
      access.delete(key);
      if (value?.error === 'invalid_client' || value?.error === 'unauthorized_client') throw new AccountError('attention', `Signing in with ${provider.name} is not set up correctly on this computer.`);
      throw new AccountError('signin', again);
    }
    // Microsoft gives a new refresh token every time. The old one keeps working, so a failure to save it loses nothing yet.
    if (typeof value.refresh_token === 'string' && value.refresh_token !== refreshToken) await saveRefresh(key, value.refresh_token).catch(() => {});
    access.set(key, { token: value.access_token, expiresAt: now() + lifetime(value.expires_in) });
    return value.access_token;
  }

  /** After a server refused the access token: the next one is new. @param {string} key */
  const forgetAccess = (key) => void access.delete(key);

  /**
   * Signing out: the provider is asked to forget the sign-in where it can be (Google), and it is deleted here. Only when no
   * other account of Counterphase still uses it.
   * @param {Grant} grant
   */
  async function release(grant) {
    const provider = providers[grant?.provider];
    access.delete(grant.key);
    if (provider?.revoke) {
      const token = await readRefresh(grant.key).catch(() => null);
      if (token) await post(provider.revoke, { token });
    }
    await removeRefresh(grant.key);
  }

  return {
    /** Which providers can be offered here. Says nothing about the registrations themselves. */
    available: () => Object.fromEntries(PROVIDER_IDS.map((id) => [id, Boolean(providers[id] && clientOf(id))])),
    begin, land, progress, claim, cancel, keep, accessFor, forgetAccess, release,
    /** Called with the key whenever an account signed in again. @param {(key: string) => void} listener */
    onRenewed: (listener) => void renewed.push(listener),
    nameOf: (provider) => providers[provider]?.name || 'the provider',
    providers,
  };
}

/** Seconds from the provider, within reason. */
const lifetime = (seconds) => 1000 * (Number.isFinite(Number(seconds)) ? Math.min(Math.max(Number(seconds), 60), 24 * 3600) : 3600);
