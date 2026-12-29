/**
 * A large public file straight to disk, with the same checks of addresses as safe-fetch.mjs. What came in before a
 * connection was lost is kept and continued. The file only gets its name once its size and SHA-256 are right.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import { Transform } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';

import { CounterphaseError } from './errors.mjs';
import { assertFetchableUrl, createGuardedLookup, isPublicAddress, MAX_REDIRECTS } from './safe-fetch.mjs';

const SILENCE_MS = 45_000;
const TRIES = 4;
const REDIRECTS = [301, 302, 303, 307, 308];

const unreachable = () => new CounterphaseError('The connection was lost.', 'unreachable');

/** The answer itself, after the redirects. The addresses are checked at every step. */
async function open(address, { from, signal, request }) {
  let url = assertFetchableUrl(address);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (url.protocol !== 'https:') throw new CounterphaseError('The site sent an invalid redirect.', 'redirects');
    const response = await request(url, { from, signal });
    if (!REDIRECTS.includes(response.statusCode)) return response;
    response.destroy();
    try {
      url = assertFetchableUrl(new URL(String(response.headers.location || ''), url));
    } catch {
      throw new CounterphaseError('The site sent an invalid redirect.', 'redirects');
    }
  }
  throw new CounterphaseError('The site redirected too many times.', 'redirects');
}

/** @returns {Promise<import('node:http').IncomingMessage>} */
function requestPublic(url, { from, signal }) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      agent: false, lookup: createGuardedLookup(), signal, timeout: SILENCE_MS,
      headers: { 'User-Agent': 'Counterphase/0.3', 'Accept-Encoding': 'identity', ...(from ? { Range: `bytes=${from}-` } : {}) },
    }, (response) => {
      if (isPublicAddress(response.socket?.remoteAddress || '')) return resolve(response);
      request.destroy();
      reject(new CounterphaseError('Addresses on this computer or a private network are refused.', 'private_address'));
    });
    request.on('timeout', () => request.destroy(unreachable()));
    request.on('error', reject);
  });
}

const sizeOf = (file) => fs.promises.stat(file).then(({ size }) => size, () => 0);

async function hashOf(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * A public file whose size and content are not known beforehand, such as the sound of an episode. The same checks of
 * addresses and redirects, https only, and never more than `maxBytes`. Nothing is continued: a lost connection fails.
 *
 * @param {string} url
 * @param {string} file
 * @param {{ maxBytes: number, signal?: AbortSignal, onProgress?: (bytes: number, of: number) => void, request?: typeof requestPublic }} options   `of` is
 *   what the site says the size is, or 0. `request` is for tests
 */
export async function downloadAtMost(url, file, { maxBytes, signal, onProgress = () => {}, request = requestPublic }) {
  const tooLarge = () => new CounterphaseError('The file is larger than expected.', 'too_large');
  let response;
  try {
    response = await open(url, { from: 0, signal, request });
    if (response.statusCode !== 200) throw new CounterphaseError(`The site refused (${response.statusCode}).`, 'refused');
    const of = Number(response.headers['content-length']) || 0;
    if (of > maxBytes) throw tooLarge();
    let total = 0;
    const count = new Transform({
      transform(chunk, _encoding, done) {
        total += chunk.length;
        if (total > maxBytes) return done(tooLarge());
        onProgress(total, of);
        done(null, chunk);
      },
    });
    await pipeline(response, count, fs.createWriteStream(file, { mode: 0o600 }), { signal });
    if (of && total < of) throw unreachable();
  } catch (err) {
    response?.destroy();
    await fs.promises.rm(file, { force: true });
    if (err instanceof CounterphaseError) throw err;
    if (signal?.aborted) throw new CounterphaseError(signal.reason?.name === 'TimeoutError' ? 'The site took too long to answer.' : 'Stopped.', 'cancelled');
    if (err.code === 'ENOSPC') throw new CounterphaseError('There is not enough room on this disk.', 'storage_write');
    throw unreachable();
  }
}

/**
 * @param {{ url: string, size: number, sha256: string }} what
 * @param {string} file
 * @param {{ onProgress?: (bytes: number) => void, signal?: AbortSignal, request?: typeof requestPublic, pauseMs?: number }} [options]   `onProgress`
 *   gets how much of the file is here. `request` and `pauseMs` are for tests
 */
export async function downloadTo({ url, size, sha256 }, file, { onProgress = () => {}, signal, request = requestPublic, pauseMs = 1500 } = {}) {
  const part = `${file}.part`;
  for (let attempt = 1; ; attempt += 1) {
    let here = await sizeOf(part);
    if (here > size) {
      await fs.promises.rm(part, { force: true });
      here = 0;
    }
    try {
      if (here < size) await append(here);
      break;
    } catch (err) {
      if (signal?.aborted) throw new CounterphaseError('Stopped.', 'cancelled');
      if (err.code === 'ENOSPC') throw new CounterphaseError('There is not enough room on this disk.', 'storage_write');
      // A site that refuses will refuse again. A lost connection goes on where it stopped.
      if (['refused', 'redirects', 'private_address', 'too_large'].includes(err.code)) throw err;
      if ((await sizeOf(part)) > here) attempt = 0;
      if (attempt >= TRIES) throw unreachable();
      await new Promise((resolve) => setTimeout(resolve, pauseMs * attempt));
    }
  }
  if ((await hashOf(part)) !== sha256) {
    await fs.promises.rm(part, { force: true });
    throw new CounterphaseError('What came in is not the file that was expected, so it was thrown away.', 'bad_response');
  }
  await fs.promises.rename(part, file);

  async function append(from) {
    const response = await open(url, { from, signal, request });
    const isRest = response.statusCode === 206;
    if (!isRest && response.statusCode !== 200) {
      response.destroy();
      throw response.statusCode >= 500 ? unreachable() : new CounterphaseError(`The site refused (${response.statusCode}).`, 'refused');
    }
    let total = isRest ? from : 0;
    onProgress(total);
    const out = fs.createWriteStream(part, { flags: isRest ? 'a' : 'w', mode: 0o600 });
    const ended = finished(out);
    ended.catch(() => {});
    try {
      for await (const chunk of response) {
        total += chunk.length;
        if (total > size) throw new CounterphaseError('The file is larger than expected.', 'too_large');
        if (!out.write(chunk)) await Promise.race([new Promise((resolve) => out.once('drain', resolve)), ended]);
        onProgress(total);
      }
    } finally {
      response.destroy();
      out.end();
      await ended;
    }
    if (total < size) throw unreachable();
  }
}
