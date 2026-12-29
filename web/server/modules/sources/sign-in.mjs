/**
 * Signing in to Bluesky or Mastodon, on their own page, to bring in the people that the person follows there. It asks for the
 * smallest right that says who they are. What it gives is used once and then given back: posts are read in public, as for everyone.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import { findAccount, parseAccount, readBlueskyFollows, readMastodonFollows } from './social.mjs';

/** Where the network sends the browser back to. */
export const LANDING = '/signed-in';
const BLUESKY = 'https://bsky.social';
const VALID_MS = 10 * 60_000;
const MAX_WAITING = 10;
const NAMES = { bluesky: 'Bluesky', mastodon: 'Mastodon' };
const ORIGIN_RE = /^http:\/\/127\.0\.0\.1:\d{2,5}$/;

const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const random = () => randomBytes(32).toString('base64url');
const json = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const challengeOf = (verifier) => createHash('sha256').update(verifier).digest('base64url');

/** @typedef {{ network: 'bluesky' | 'mastodon', state: 'waiting' | 'reading' | 'ready' | 'failed', at: number, people: any[], hidden: number, problem: string, finish?: (code: string, query: URLSearchParams) => Promise<{ people: any[], hidden: number }> }} SignIn */

/** @param {{ fetchFn: import('../../contract.mjs').ModuleContext['fetchFn'], now: () => number }} options */
export function createSignIn({ fetchFn, now }) {
  /** By the random `state` that the network gives back, so nobody else can end a sign-in. @type {Map<string, SignIn>} */
  const all = new Map();

  function tidy() {
    for (const [id, one] of all) if (one.state === 'waiting' && now() - one.at > VALID_MS) all.delete(id);
    while (all.size >= MAX_WAITING) all.delete(all.keys().next().value);
  }

  /** A password or a key never goes along to another address. */
  async function post(url, fields, headers = {}) {
    const answer = await fetchFn(url, { form: new URLSearchParams(fields).toString(), headers: { Accept: 'application/json', ...headers }, maxBytes: 1024 * 1024 });
    let value = null;
    try {
      value = JSON.parse(answer.body.toString('utf8'));
    } catch {
      // It says no, or is some other kind of site.
    }
    return { ...answer, value };
  }

  // ---- Bluesky ---------------------------------------------------------------------------------

  async function beginBluesky({ origin, state }) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const { kty, crv, x, y } = publicKey.export({ format: 'jwk' });
    let nonce = '';
    const proof = (url) => {
      const text = `${json({ typ: 'dpop+jwt', alg: 'ES256', jwk: { kty, crv, x, y } })}.${json({ jti: random(), htm: 'POST', htu: url, iat: Math.floor(now() / 1000), ...(nonce ? { nonce } : {}) })}`;
      return `${text}.${sign('sha256', Buffer.from(text), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
    };
    /** The first answer only says which number has to be in the proof. */
    const ask = async (url, fields) => {
      for (let tries = 0; ; tries += 1) {
        const answer = await post(url, fields, { DPoP: proof(url) });
        const next = String(answer.headers['dpop-nonce'] || '');
        const isNew = Boolean(next) && next !== nonce;
        nonce = next || nonce;
        if (tries || !isNew || ![400, 401].includes(answer.status)) return answer;
      }
    };
    const redirect = `${origin}${LANDING}`;
    // For programs on a person's own computer, which have no address of their own. Every port counts as the same one.
    const client = `http://localhost?${new URLSearchParams({ redirect_uri: `http://127.0.0.1${LANDING}`, scope: 'atproto' })}`;
    const verifier = random();
    const { value } = await ask(`${BLUESKY}/oauth/par`, { client_id: client, response_type: 'code', code_challenge: challengeOf(verifier), code_challenge_method: 'S256', state, redirect_uri: redirect, scope: 'atproto' });
    if (typeof value?.request_uri !== 'string') throw invalid('Bluesky did not open its sign-in page. Try again in a moment.');
    return {
      url: `${BLUESKY}/oauth/authorize?${new URLSearchParams({ client_id: client, request_uri: value.request_uri })}`,
      async finish(code, query) {
        if (query.get('iss') !== BLUESKY) throw invalid('That answer did not come from Bluesky.');
        const { value: given } = await ask(`${BLUESKY}/oauth/token`, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect, client_id: client });
        if (!given?.sub || !String(given.scope).split(' ').includes('atproto')) throw invalid('Bluesky did not complete the sign-in. Try again.');
        // Who they are is all that was needed.
        const token = given.refresh_token || given.access_token;
        if (token) await ask(`${BLUESKY}/oauth/revoke`, { token, client_id: client }).catch(() => {});
        return readBlueskyFollows(given.sub, fetchFn);
      },
    };
  }

  // ---- Mastodon --------------------------------------------------------------------------------

  async function beginMastodon({ origin, state, address }) {
    const host = await serverOf(address);
    const redirect = `${origin}${LANDING}`;
    const { value: app } = await post(`https://${host}/api/v1/apps`, { client_name: 'Counterphase', redirect_uris: redirect, scopes: 'read:accounts read:follows' });
    if (typeof app?.client_id !== 'string' || typeof app.client_secret !== 'string') throw invalid(`${host} did not answer like a Mastodon server. Check the name.`);
    const { client_id, client_secret } = app;
    const verifier = random();
    return {
      url: `https://${host}/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id, redirect_uri: redirect, scope: 'read:accounts read:follows', state, code_challenge: challengeOf(verifier), code_challenge_method: 'S256' })}`,
      async finish(code) {
        const { value: given } = await post(`https://${host}/oauth/token`, { grant_type: 'authorization_code', code, client_id, client_secret, redirect_uri: redirect, code_verifier: verifier });
        if (typeof given?.access_token !== 'string') throw invalid(`${host} did not complete the sign-in. Try again.`);
        try {
          return await readMastodonFollows(host, given.access_token, fetchFn);
        } finally {
          await post(`https://${host}/oauth/revoke`, { client_id, client_secret, token: given.access_token }).catch(() => {});
        }
      },
    };
  }

  /** `@name@example.social`, the address of a profile, or only the name of the server. */
  async function serverOf(input) {
    const address = typeof input === 'string' ? input.trim().replace(/\/+$/, '') : '';
    const account = parseAccount(address);
    if (account?.type === 'mastodon') {
      const found = await findAccount({ ...account, isCertain: false }, fetchFn);
      return found ? found.host : account.host;
    }
    const host = address.replace(/^https?:\/\//i, '').toLowerCase();
    if (!parseAccount(`@name@${host}`)) throw invalid('Type your Mastodon name, like @name@mastodon.social.');
    return host;
  }

  return {
    /** @param {any} wanted @returns {Promise<{ id: string, url: string }>}   `url` is the page of the network to sign in on */
    async begin({ network, address, origin }) {
      if (!(network in NAMES) || typeof origin !== 'string' || !ORIGIN_RE.test(origin)) throw invalid('That request is not valid.');
      const state = random();
      const { url, finish } = await (network === 'bluesky' ? beginBluesky({ origin, state }) : beginMastodon({ origin, state, address }));
      tidy();
      all.set(state, { network, state: 'waiting', at: now(), people: [], hidden: 0, problem: '', finish });
      return { id: state, url };
    },

    /** The browser comes back. Each sign-in ends once. @param {URLSearchParams} query */
    land(query) {
      const one = all.get(query.get('state') || '');
      if (!one || one.state !== 'waiting') return;
      const { finish } = one;
      one.finish = undefined;
      const code = query.get('code');
      if (!code || now() - one.at > VALID_MS) {
        Object.assign(one, { state: 'failed', problem: code ? 'That took too long. Sign in once more.' : `You did not sign in to ${NAMES[one.network]}.` });
        return;
      }
      one.state = 'reading';
      finish(code, query).then(
        ({ people, hidden }) => Object.assign(one, { state: 'ready', people, hidden }),
        (err) => Object.assign(one, { state: 'failed', problem: err instanceof CounterphaseError ? cleanLine(err.message, 300) : 'The people you follow could not be read. Try again.' }),
      );
    },

    /** @param {string} id */
    read(id) {
      const one = all.get(id);
      if (!one) throw new CounterphaseError('That sign-in is over. Sign in once more.', 'not_found');
      const { network, state, people, hidden, problem } = one;
      return { network, state, people, hidden, problem };
    },
  };
}
