/** The shared keyring (Swift `SyncKeyring`): the newest key seals, older ones only open. Never log one. */
import crypto from 'node:crypto';

import { fromBase64, isObject, parseObject, toBase64 } from './encoding.mjs';
import { PhoneLinkError } from './errors.mjs';

/** @typedef {{ version: number, key: Buffer }} SyncKey */
/** @typedef {{ current: SyncKey, previous: SyncKey[] }} Keyring */

/** Eight hex characters that name a key in the clear without revealing it. @param {SyncKey} syncKey */
export function keyID(syncKey) {
  return crypto.createHash('sha256').update('counterphase-keyid|').update(syncKey.key).digest('hex').slice(0, 8);
}

/** @param {Keyring} ring @param {number} version @returns {SyncKey | undefined} */
export function keyForVersion(ring, version) {
  return [ring.current, ...ring.previous].find((k) => k.version === version);
}

/** @returns {Keyring} */
export function generateKeyring() {
  return { current: { version: 1, key: crypto.randomBytes(32) }, previous: [] };
}

/** @param {Keyring} ring @returns {Buffer} */
export function exportKeyring(ring) {
  const keys = [ring.current, ...ring.previous].map((k) => ({ version: k.version, key: toBase64(k.key) }));
  return Buffer.from(JSON.stringify({ format: 1, keys }));
}

/** @param {Uint8Array} bytes @returns {Keyring} */
export function importKeyring(bytes) {
  const stored = parseObject(bytes);
  const unreadable = () => new PhoneLinkError('unreadable_keyring', 'The keyring cannot be read');
  if (stored?.format !== 1 || !Array.isArray(stored.keys) || stored.keys.length === 0) throw unreadable();
  const keys = stored.keys.map((entry) => {
    const key = isObject(entry) ? fromBase64(entry.key) : null;
    if (!key || key.length !== 32 || !Number.isSafeInteger(entry.version)) throw unreadable();
    return { version: entry.version, key };
  }).sort((a, b) => b.version - a.version);
  return { current: keys[0], previous: keys.slice(1) };
}
