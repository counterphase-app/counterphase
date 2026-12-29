/**
 * Browsers that may come back without a one-time link. Threat model: docs/remember-this-browser.md.
 *
 * Cookies are shared by every port on 127.0.0.1, so a cookie alone proves nothing. The browser must also
 * sign a one-time question with a key that scripts cannot read and that belongs to this exact port.
 */
import crypto from 'node:crypto';
import path from 'node:path';

import { CounterphaseError } from './errors.mjs';
import { JsonFile } from './storage.mjs';

const FORMAT = 'counterphase-remembered-1';
export const REMEMBER_DAYS = 30;
const REMEMBER_MS = REMEMBER_DAYS * 86_400_000;
const CHALLENGE_TTL_MS = 60_000;
const MAX_BROWSERS = 10;
const MAX_CHALLENGES = 20;
export const COOKIE_PATH = '/api/session';

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const random = () => crypto.randomBytes(32).toString('base64url');
const cookieName = (port) => `counterphase_browser_${port}`;
/** Names the origin, so that an answer is meant for this server only. */
export const signedText = (origin, challenge) => `counterphase-resume-1\n${origin}\n${challenge}`;

/** @param {{ dataDir: string, now?: () => number }} options */
export async function openRememberedBrowsers({ dataDir, now = Date.now }) {
  const file = new JsonFile(path.join(dataDir, 'remembered.json'), { validate: (value) => value.format === FORMAT && Array.isArray(value.browsers), now });
  /** @type {{ secretHash: string, publicKey: string, port: number, expiresAt: number }[]} */
  let browsers = (await file.read())?.browsers || [];
  /** @type {Map<string, { secretHash: string, expiresAt: number }>} */
  const challenges = new Map();

  const save = () => file.write({ format: FORMAT, browsers });

  /** Another port can add cookies with the same name, so every one is tried. */
  function find(cookieHeader, port) {
    const prefix = `${cookieName(port)}=`;
    const hashes = String(cookieHeader || '').split(/;\s*/).filter((part) => part.startsWith(prefix)).slice(0, 5).map((part) => sha256(part.slice(prefix.length)));
    return browsers.find((browser) => browser.port === port && browser.expiresAt > now() && hashes.includes(browser.secretHash)) || null;
  }

  return {
    /** @returns {Promise<string>} The Set-Cookie value */
    async remember({ publicKey, port, cookie }) {
      let key;
      try {
        key = crypto.createPublicKey({ key: Buffer.from(String(publicKey).slice(0, 500), 'base64'), format: 'der', type: 'spki' });
      } catch {
        // Handled below.
      }
      if (key?.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new CounterphaseError('This browser sent a key that Counterphase cannot use.', 'invalid_request');
      const secret = random();
      const before = browsers;
      const replaced = find(cookie, port);
      browsers = [
        ...browsers.filter((browser) => browser !== replaced && browser.expiresAt > now()),
        { secretHash: sha256(secret), publicKey: key.export({ format: 'der', type: 'spki' }).toString('base64'), port, expiresAt: now() + REMEMBER_MS },
      ].slice(-MAX_BROWSERS);
      try {
        await save();
      } catch (err) {
        browsers = before;
        throw err;
      }
      return `${cookieName(port)}=${secret}; Path=${COOKIE_PATH}; Max-Age=${REMEMBER_MS / 1000}; HttpOnly; SameSite=Strict`;
    },

    /** A question for a browser with a valid cookie, or null. */
    challenge({ cookie, port }) {
      const browser = find(cookie, port);
      if (!browser) return null;
      for (const [challenge, { expiresAt }] of challenges) if (expiresAt <= now()) challenges.delete(challenge);
      if (challenges.size >= MAX_CHALLENGES) challenges.delete(challenges.keys().next().value);
      const challenge = random();
      challenges.set(challenge, { secretHash: browser.secretHash, expiresAt: now() + CHALLENGE_TTL_MS });
      return challenge;
    },

    /** True when this browser answered its own question, once. */
    resume({ cookie, port, origin, challenge, signature }) {
      const asked = typeof challenge === 'string' ? challenges.get(challenge) : undefined;
      challenges.delete(challenge);
      const browser = find(cookie, port);
      if (!browser || !asked || asked.expiresAt <= now() || asked.secretHash !== browser.secretHash || typeof signature !== 'string') return false;
      try {
        return crypto.verify(
          'sha256', Buffer.from(signedText(origin, challenge)),
          { key: Buffer.from(browser.publicKey, 'base64'), format: 'der', type: 'spki', dsaEncoding: 'ieee-p1363' },
          Buffer.from(signature.slice(0, 200), 'base64'),
        );
      } catch {
        return false;
      }
    },

    /** @returns {Promise<string>} The Set-Cookie value that removes the cookie here */
    async forgetAll(port) {
      browsers = [];
      challenges.clear();
      await save();
      return `${cookieName(port)}=; Path=${COOKIE_PATH}; Max-Age=0; HttpOnly; SameSite=Strict`;
    },

    status: ({ cookie, port }) => ({
      count: browsers.filter(({ expiresAt }) => expiresAt > now()).length,
      isRemembered: Boolean(find(cookie, port)),
      days: REMEMBER_DAYS,
    }),
  };
}
