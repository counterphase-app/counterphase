/**
 * One request to a calendar server (CalDAV), over HTTPS and to public addresses only, with the same checks as for feeds.
 * The sign-in details go to the server that the person entered and to others of the same provider, never further.
 */
import https from 'node:https';
import zlib from 'node:zlib';

import { AccountError } from '../../account-error.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { assertFetchableUrl, createGuardedLookup, isPublicAddress } from '../../safe-fetch.mjs';

const TIMEOUT_MS = 30_000;
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_REDIRECTS = 4;

/** @typedef {{ status: number, headers: Record<string, any>, body: string, url: string }} DavAnswer */

/** `caldav.icloud.com` may point to `p42-caldav.icloud.com`, and no server to another company. */
export function isSameProvider(from, to) {
  if (from === to) return true;
  const parts = from.split('.');
  const shared = parts.length > 2 ? parts.slice(1).join('.') : from;
  return shared.split('.').length > (shared.length - shared.lastIndexOf('.') === 3 ? 2 : 1) && (to === shared || to.endsWith(`.${shared}`));
}

/**
 * @param {{ user: string, password?: string, accessToken?: string, url: string }} signIn   `accessToken` for a calendar joined by signing in
 * @param {{ signal?: AbortSignal, transport?: typeof sendOnce }} [options]   `transport` is for tests
 */
export function openDav(signIn, { signal, transport = sendOnce } = {}) {
  const home = new URL(signIn.url).hostname;
  const authorization = signIn.accessToken ? `Bearer ${signIn.accessToken}` : `Basic ${Buffer.from(`${signIn.user}:${signIn.password}`).toString('base64')}`;

  /** @param {string} method @param {string} address @param {{ headers?: Record<string, string>, body?: string }} [request] @returns {Promise<DavAnswer>} */
  return async function request(method, address, { headers = {}, body } = {}) {
    let url = checkedUrl(address, signIn.url);
    for (let hop = 0; ; hop += 1) {
      if (url.protocol !== 'https:') throw new AccountError('attention', 'The calendar server does not use encryption, so it is not used.');
      if (!isSameProvider(home, url.hostname)) throw new AccountError('attention', 'The calendar server points to a server of somebody else, so it is not used.');
      const deadline = AbortSignal.timeout(TIMEOUT_MS);
      let answer;
      try {
        answer = await transport(url, {
          method, body, signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
          headers: { Authorization: authorization, 'User-Agent': 'Counterphase/0.3 (calendar)', ...(body ? { 'Content-Type': 'application/xml; charset=utf-8' } : {}), ...headers },
        });
      } catch (err) {
        if (signal?.aborted) throw new AccountError('stopped', 'Stopped.');
        if (err instanceof CounterphaseError) throw new AccountError('attention', err.message);
        throw new AccountError('temporary', 'The calendar server could not be reached.');
      }
      if (![301, 302, 307, 308].includes(answer.status) || !answer.headers.location) return { ...answer, url: url.href };
      if (hop >= MAX_REDIRECTS) throw new AccountError('attention', 'The calendar server redirected too many times.');
      url = checkedUrl(String(answer.headers.location), url);
    }
  };
}

function checkedUrl(address, base) {
  try {
    return assertFetchableUrl(new URL(address, base));
  } catch (err) {
    throw new AccountError('attention', err instanceof CounterphaseError ? err.message : 'The calendar server sent an address that does not work.');
  }
}

/** @param {URL} url @returns {Promise<{ status: number, headers: Record<string, any>, body: string }>} */
export function sendOnce(url, { method, headers, body, signal, isAllowedAddress = isPublicAddress, lookup = createGuardedLookup(), ...more }) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      ...more, method, signal, agent: false, lookup,
      headers: { 'Accept-Encoding': 'gzip, deflate', ...headers, ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }) },
    }, (response) => {
      const fail = (err) => {
        request.destroy();
        reject(err);
      };
      if (!isAllowedAddress(response.socket?.remoteAddress || '')) return fail(new CounterphaseError('Addresses on this computer or a private network are refused.', 'private_address'));
      const isPacked = /^(?:x-)?gzip$|^deflate$/i.test(String(response.headers['content-encoding'] || '').trim());
      const stream = isPacked ? response.pipe(zlib.createUnzip()) : response;
      const chunks = [];
      let total = 0;
      stream.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX_BYTES) fail(new CounterphaseError('The calendar is too large.', 'too_large'));
        else chunks.push(chunk);
      });
      stream.on('end', () => resolve({ status: response.statusCode || 0, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }));
      stream.on('error', fail);
      response.on('close', () => !response.complete && fail(new Error('The connection closed early.')));
    });
    request.on('error', reject);
    request.end(body);
  });
}
