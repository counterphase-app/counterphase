/**
 * HTTP(S) for untrusted addresses: GET, and one POST of a form that is never sent on to another address.
 *
 * Every hop, including redirects, must be http/https without credentials and must resolve only to
 * public addresses. The connection uses the addresses that were checked, so a DNS answer cannot
 * change between the check and the request.
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';

import { CounterphaseError } from './errors.mjs';
import { pageRedirect } from './page-redirect.mjs';

export const MAX_FEED_BYTES = 5 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 15_000;
export const MAX_REDIRECTS = 5;
/**
 * For a link that a person opens, from a mail or an article. A newsletter link often passes an email provider's click
 * tracker (one or two hops), an ad server or link shortener (one or two), then the publisher's own http to https, www,
 * country, consent or sign-in steps (up to four), and a page that refreshes to the next address now and then. Twelve
 * covers those together with room to spare and stays well below the 20 that browsers allow. Every hop is still checked.
 */
export const MAX_OPENED_REDIRECTS = 12;
export const MAX_URL_LENGTH = 2000;
const USER_AGENT = 'Counterphase/0.3 (feed reader)';
const MAX_CHAIN_COOKIES = 50;
const MAX_COOKIE_HEADER_BYTES = 4096;
const COOKIE_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const COOKIE_VALUE_RE = /^[^\x00-\x1F\x7F;]*$/;
const PUBLIC_SUFFIX_2_RE = /^(?:co|com|org|net|gov|edu|ac|ne|or|go|mil|sch|nhs|mod|nic|gob|gv|lg|gr|ed|ad)\.[a-z]{2}$/;
const PRIVATE_HOST_RE = /(^|\.)(localhost|local|internal|lan|home\.arpa)$/;

const blockedV4 = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) {
  blockedV4.addSubnet(address, prefix, 'ipv4');
}

// Global unicast is allowlisted. Transition and documentation ranges inside it stay blocked.
const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const blockedV6 = new net.BlockList();
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  blockedV6.addSubnet(address, prefix, 'ipv6');
}

/** True only for a literal IP address that is reachable on the public internet. */
export function isPublicAddress(address) {
  const bare = String(address).replace(/^\[|\]$/g, '');
  const family = net.isIP(bare);
  if (family === 4) return !blockedV4.check(bare, 'ipv4');
  if (family !== 6 || bare.includes('%')) return false;
  const embedded = embeddedV4(bare);
  if (embedded) return !blockedV4.check(embedded, 'ipv4');
  return globalV6.check(bare, 'ipv6') && !blockedV6.check(bare, 'ipv6');
}

// IPv4-mapped (::ffff:0:0/96) and NAT64 (64:ff9b::/96) addresses are judged by the IPv4 address inside.
function embeddedV4(address) {
  // URL parsing gives the canonical compressed form, with the last 32 bits as two hex groups.
  const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const match = /^(?:::ffff|64:ff9b:):([0-9a-f]{1,4}:)?([0-9a-f]{1,4})$/.exec(canonical);
  if (!match) return null;
  const high = match[1] ? Number.parseInt(match[1], 16) : 0;
  const low = Number.parseInt(match[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

/**
 * Check an address before any network use. Throws a CounterphaseError that does not repeat the input.
 * @param {string | URL} input
 * @returns {URL}
 */
export function assertFetchableUrl(input) {
  let url;
  try {
    url = new URL(String(input));
  } catch {
    throw new CounterphaseError('That is not a valid web address.', 'invalid_url');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new CounterphaseError('Only http and https addresses are supported.', 'invalid_url');
  }
  if (url.username || url.password) {
    throw new CounterphaseError('Addresses that contain a user name or password are refused.', 'invalid_url');
  }
  if (url.href.length > MAX_URL_LENGTH) {
    throw new CounterphaseError('That address is too long.', 'invalid_url');
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const isLiteral = net.isIP(host.replace(/^\[|\]$/g, '')) !== 0;
  if (isLiteral ? !isPublicAddress(host) : PRIVATE_HOST_RE.test(host) || !host.includes('.')) {
    throw privateAddressError();
  }
  return url;
}

const normalizeHost = (url) => url.hostname.toLowerCase().replace(/\.$/, '');

function defaultCookiePath(pathname) {
  if (!pathname || !pathname.startsWith('/')) return '/';
  const slash = pathname.lastIndexOf('/');
  return slash <= 0 ? '/' : pathname.slice(0, slash);
}

const cookieDomainMatches = (host, domain, hostOnly) => (hostOnly ? host === domain : host === domain || host.endsWith(`.${domain}`));
const cookiePathMatches = (pathname, path) => pathname === path || (path.endsWith('/') ? pathname.startsWith(path) : pathname.startsWith(`${path}/`));

/**
 * In-memory cookie jar scoped to a single `safeFetch` redirect chain. Never written to disk, never shared across
 * fetches, never populated from outside the chain, and never sent across sites or downgraded from https to http.
 */
function createChainCookieJar() {
  /** @type {Map<string, { name: string, value: string, domain: string, hostOnly: boolean, path: string, secure: boolean }>} */
  const cookies = new Map();

  function store(url, rawHeader) {
    const lines = Array.isArray(rawHeader) ? rawHeader : rawHeader ? [rawHeader] : [];
    if (!lines.length) return;
    const requestHost = normalizeHost(url);
    const requestIsIp = net.isIP(requestHost.replace(/^\[|\]$/g, '')) !== 0;
    for (const line of lines) {
      if (typeof line !== 'string' || !line.trim()) continue;
      const parts = line.split(';');
      const pair = parts[0];
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!COOKIE_NAME_RE.test(name) || !COOKIE_VALUE_RE.test(value)) continue;

      let domain = requestHost;
      let hostOnly = true;
      let path = defaultCookiePath(url.pathname);
      let secure = url.protocol === 'https:';
      let hasMaxAge = false;
      let expired = false;
      let invalid = false;

      for (let i = 1; i < parts.length; i += 1) {
        const attr = parts[i].trim();
        if (!attr) continue;
        const idx = attr.indexOf('=');
        const key = (idx === -1 ? attr : attr.slice(0, idx)).trim().toLowerCase();
        const val = idx === -1 ? '' : attr.slice(idx + 1).trim();
        if (key === 'domain') {
          const clean = val.replace(/^\./, '').replace(/\.$/, '').toLowerCase();
          if (!clean) continue;
          if (requestIsIp || !clean.includes('.') || clean.includes('..') || !/^[a-z0-9.-]+$/.test(clean)
            || net.isIP(clean) !== 0 || PRIVATE_HOST_RE.test(clean) || PUBLIC_SUFFIX_2_RE.test(clean)
            || !(requestHost === clean || requestHost.endsWith(`.${clean}`))) {
            invalid = true;
            break;
          }
          domain = clean;
          hostOnly = false;
        } else if (key === 'path' && val.startsWith('/')) {
          path = val;
        } else if (key === 'secure') {
          secure = true;
        } else if (key === 'max-age' && /^-?\d+$/.test(val)) {
          hasMaxAge = true;
          expired = Number(val) <= 0;
        } else if (key === 'expires' && !hasMaxAge) {
          const at = Date.parse(val);
          if (Number.isFinite(at)) expired = at <= Date.now();
        }
      }
      if (invalid) continue;
      const key = `${hostOnly ? '=' : '.'}${domain}\0${path}\0${name}`;
      if (expired) {
        cookies.delete(key);
        continue;
      }
      if (!cookies.has(key) && cookies.size >= MAX_CHAIN_COOKIES) continue;
      cookies.set(key, { name, value, domain, hostOnly, path, secure });
    }
  }

  function headerFor(url) {
    if (!cookies.size) return '';
    const host = normalizeHost(url);
    const pathname = url.pathname || '/';
    const matched = [];
    for (const cookie of cookies.values()) {
      if (cookie.secure && url.protocol !== 'https:') continue;
      if (!cookieDomainMatches(host, cookie.domain, cookie.hostOnly)) continue;
      if (!cookiePathMatches(pathname, cookie.path)) continue;
      matched.push(cookie);
    }
    if (!matched.length) return '';
    matched.sort((a, b) => b.path.length - a.path.length);
    const pairs = [];
    let bytes = 0;
    for (const cookie of matched) {
      const piece = `${cookie.name}=${cookie.value}`;
      const added = Buffer.byteLength(piece) + (pairs.length ? 2 : 0);
      if (bytes + added > MAX_COOKIE_HEADER_BYTES) break;
      pairs.push(piece);
      bytes += added;
    }
    return pairs.join('; ');
  }

  return { store, headerFor };
}

function privateAddressError() {
  return new CounterphaseError('Addresses on this computer or a private network are refused.', 'private_address');
}

/** Wrap a resolver so that a host with any non-public address is refused. */
export function createGuardedLookup(resolver = dns.lookup) {
  return (hostname, options, callback) => {
    const opts = typeof options === 'function' ? {} : typeof options === 'number' ? { family: options } : options || {};
    const done = typeof options === 'function' ? options : callback;
    resolver(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return done(err);
      if (!addresses.length || !addresses.every((entry) => isPublicAddress(entry.address))) {
        return done(privateAddressError());
      }
      return opts.all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family);
    });
  };
}

/**
 * @typedef {Object} FetchResult
 * @property {number} status
 * @property {string} url            Final address after redirects
 * @property {http.IncomingHttpHeaders} headers
 * @property {Buffer} body           Empty for a 304
 */

/**
 * `transport` and `resolver` exist for offline tests. `transport` replaces one request, after the
 * address checks have run.
 *
 * @param {string} input
 * @param {{
 *   headers?: Record<string, string>, method?: 'GET' | 'POST' | 'DELETE', form?: string, json?: string, maxRedirects?: number, timeoutMs?: number, maxBytes?: number, signal?: AbortSignal, prefixBytes?: number, httpsOnly?: boolean,
 *   isAllowedRedirect?: (from: URL, to: URL) => boolean, followPageRedirects?: boolean, resolver?: typeof dns.lookup, transport?: typeof requestOnce,
 * }} [options]   `followPageRedirects` also follows a small page that only sends the reader on (`page-redirect.mjs`). Such a
 *   hop counts against `maxRedirects` and never goes from https back to http. `isAllowedRedirect` can only refuse: a hop
 *   that it allows still passes every other check.
 * @returns {Promise<FetchResult>}
 */
export async function safeFetch(input, options = {}) {
  const { headers = {}, method, form, json, timeoutMs = FETCH_TIMEOUT_MS, maxBytes = MAX_FEED_BYTES, maxRedirects = MAX_REDIRECTS, transport = requestOnce, prefixBytes } = options;
  // DELETE changes something too: no redirects are followed and no cookies are kept, as for POST.
  const isDelete = method === 'DELETE';
  const isPost = isDelete || method === 'POST' || form !== undefined || json !== undefined;
  if (form !== undefined && json !== undefined) throw new RangeError('Cannot send both form and json bodies');
  if (prefixBytes !== undefined && (!Number.isSafeInteger(prefixBytes) || prefixBytes < 1 || prefixBytes > maxBytes || isPost)) {
    throw new RangeError('Invalid response prefix length');
  }
  const lookup = createGuardedLookup(options.resolver);
  // One deadline covers every redirect and the whole body.
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;

  const check = (address) => {
    const url = assertFetchableUrl(address);
    if (options.httpsOnly && url.protocol !== 'https:') {
      throw new CounterphaseError('This request needs a secure web address.', 'invalid_url');
    }
    return url;
  };
  const baseHeaders = Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'cookie'));
  const jar = !isPost ? createChainCookieJar() : null;
  let url = check(input);
  // Where a chain of redirects had got to when it failed, so that the person can be told which site it was.
  const reached = (err) => {
    if (url.href !== String(input) && err instanceof CounterphaseError && !err.details.reached) err.details.reached = url.href;
    return err;
  };
  for (let hop = 0; ; hop += 1) {
    const cookie = jar ? jar.headerFor(url) : '';
    const hopHeaders = cookie ? { ...baseHeaders, Cookie: cookie } : baseHeaders;
    let result;
    try {
      result = await transport(url, { headers: hopHeaders, ...(isPost ? { method: isDelete ? 'DELETE' : 'POST' } : {}), form, json, maxBytes, lookup, signal, prefixBytes });
    } catch (err) {
      if (err instanceof CounterphaseError) throw reached(err);
      if (deadline.aborted) throw reached(new CounterphaseError('The site took too long to answer.', 'timeout'));
      if (signal.aborted) throw reached(new CounterphaseError('The request was cancelled.', 'cancelled'));
      throw reached(new CounterphaseError('The site could not be reached.', 'unreachable', { cause: safeErrorCode(err) }));
    }
    const isRedirect = !isPost && [301, 302, 303, 307, 308].includes(result.status);
    const onPage = !isRedirect && options.followPageRedirects && !isPost && prefixBytes === undefined && result.status === 200
      ? pageRedirect(result.body, url.href, result.headers['content-type']) : '';
    if (!isRedirect && !onPage) return { ...result, url: url.href };
    // A page may not lead from a secure address to an insecure one. The page itself is then the answer.
    if (onPage && url.protocol === 'https:' && !onPage.startsWith('https:')) return { ...result, url: url.href };
    if (jar && result.headers?.['set-cookie']) jar.store(url, result.headers['set-cookie']);
    if (hop >= maxRedirects) throw reached(new CounterphaseError('The site redirected too many times.', 'redirects'));
    let next;
    try {
      next = new URL(onPage || String(result.headers.location || ''), url);
    } catch {
      throw reached(new CounterphaseError('The site sent an invalid redirect.', 'redirects'));
    }
    try {
      next = check(next);
    } catch (err) {
      throw reached(err);
    }
    if (options.isAllowedRedirect && !options.isAllowedRedirect(new URL(url), new URL(next))) {
      throw reached(new CounterphaseError('The site redirected to an address that is not allowed here.', 'redirects'));
    }
    url = next;
  }
}

function safeErrorCode(err) {
  const code = err?.code || err?.errors?.[0]?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{2,60}$/.test(code) ? code : 'network error';
}

/** One request, no redirects. Also checks the connected address. `isAllowedAddress` exists for offline tests. */
export function requestOnce(url, { headers, method, form, json, maxBytes, lookup, signal, prefixBytes, isAllowedAddress = isPublicAddress }) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const isPost = method === 'POST' || method === 'DELETE' || form !== undefined || json !== undefined;
    const body = form !== undefined ? form : json;
    const bodyHeaders = form !== undefined
      ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(Buffer.byteLength(form)) }
      : json !== undefined
        ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(json)) }
        : isPost
          ? { 'Content-Length': '0' }
          : {};
    const req = client.request(
      url,
      {
        agent: false,
        lookup,
        signal,
        method: method === 'DELETE' ? 'DELETE' : isPost ? 'POST' : 'GET',
        headers: {
          'User-Agent': USER_AGENT, 'Accept-Encoding': 'gzip, deflate, br',
          ...bodyHeaders, ...headers,
          ...(prefixBytes === undefined ? {} : { Range: `bytes=0-${prefixBytes - 1}`, 'Accept-Encoding': 'identity' }),
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        const fail = (err) => {
          req.destroy();
          reject(err);
        };
        if (!isAllowedAddress(res.socket?.remoteAddress || '')) return fail(privateAddressError());
        if (isPost && status === 204 && prefixBytes === undefined) {
          res.resume();
          return resolve({ status, headers: res.headers, body: Buffer.alloc(0) });
        }
        const encoding = String(res.headers['content-encoding'] || '').trim().toLowerCase();
        const range = /^bytes 0-(\d+)\/(\d+|\*)$/i.exec(String(res.headers['content-range'] || ''));
        const expected = range ? Number(range[1]) + 1 : 0;
        const valid = prefixBytes === undefined
          ? status === 200 || (isPost && status === 201)
          : status === 206 && expected === prefixBytes && (range[2] === '*' || Number(range[2]) >= expected) && (!encoding || encoding === 'identity');
        if (!valid) {
          req.destroy();
          return resolve({ status, headers: res.headers, body: Buffer.alloc(0) });
        }
        // The cap applies to decompressed bytes, so a compression bomb stops early.
        let stream = res;
        if (encoding === 'gzip' || encoding === 'x-gzip' || encoding === 'deflate') stream = res.pipe(zlib.createUnzip());
        else if (encoding === 'br') stream = res.pipe(zlib.createBrotliDecompress());
        else if (encoding && encoding !== 'identity') {
          return fail(new CounterphaseError('The site used an unsupported encoding.', 'bad_response'));
        }
        const chunks = [];
        let total = 0;
        stream.on('data', (chunk) => {
          total += chunk.length;
          if (total > (prefixBytes ?? maxBytes)) {
            stream.destroy();
            fail(new CounterphaseError('The response is too large.', 'too_large'));
          } else {
            chunks.push(chunk);
          }
        });
        stream.on('end', () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
        stream.on('error', fail);
        res.on('error', fail);
        res.on('close', () => {
          if (!res.complete) fail(new CounterphaseError('The connection closed early.', 'unreachable'));
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}
