/**
 * The pairing link (Swift `DirectPairingPayload`): `counterphase-pair://v1?p=<base64url JSON>`.
 * It carries the whole keyring, so treat a link exactly like a password.
 */
import { fromBase64, parseObject, toBase64 } from './encoding.mjs';
import { PhoneLinkError } from './errors.mjs';
import { exportKeyring, importKeyring } from './keyring.mjs';

export const PAIRING_SCHEME = 'counterphase-pair';
export const PAIRING_VERSION = 1;

export function normaliseHost(raw) {
  let host = raw.trim();
  for (const prefix of ['https://', 'http://', 'tcp://']) {
    if (host.toLowerCase().startsWith(prefix)) host = host.slice(prefix.length);
  }
  return host.split('/', 1)[0].replace(/\.+$/, '').trim();
}

const validPort = (port) => Number.isInteger(port) && port > 0 && port <= 65_535;

/**
 * @param {{ host: string, port: number, macID: string, macName: string, ring: import('./keyring.mjs').Keyring }} payload
 */
export function encodePairingLink({ host, port, macID, macName, ring }) {
  const h = normaliseHost(host);
  if (!h) throw new PhoneLinkError('empty_host', 'The pairing link needs a host');
  if (!validPort(port)) throw new PhoneLinkError('invalid_port', 'The pairing link needs a port');
  const wire = { v: PAIRING_VERSION, h, p: port, id: macID, n: macName, k: toBase64(exportKeyring(ring)) };
  return `${PAIRING_SCHEME}://v${PAIRING_VERSION}?p=${Buffer.from(JSON.stringify(wire)).toString('base64url')}`;
}

/** @param {string} link */
export function decodePairingLink(link) {
  const invalid = () => new PhoneLinkError('invalid_link', 'Not a Counterphase pairing link');
  let url;
  try { url = new URL(link.trim()); } catch { throw invalid(); }
  if (url.protocol !== `${PAIRING_SCHEME}:`) throw invalid();
  // Read `p` without URLSearchParams, which would turn a stray "+" into a space.
  const param = /[?&]p=([A-Za-z0-9_-]+)(?:[&#]|$)/.exec(link.trim())?.[1];
  const wire = param ? parseObject(Buffer.from(param, 'base64url')) : null;
  if (!wire || !Number.isInteger(wire.v) || ![wire.h, wire.id, wire.n, wire.k].every((s) => typeof s === 'string')) throw invalid();
  if (wire.v !== PAIRING_VERSION) throw new PhoneLinkError('unsupported_version', 'The pairing link is from another version');
  const host = normaliseHost(wire.h);
  if (!host) throw new PhoneLinkError('empty_host', 'The pairing link has no host');
  if (!validPort(wire.p)) throw new PhoneLinkError('invalid_port', 'The pairing link has no valid port');
  const ringBytes = fromBase64(wire.k);
  if (!ringBytes) throw new PhoneLinkError('unreadable_keyring', 'The keyring cannot be read');
  return { host, port: wire.p, macID: wire.id, macName: wire.n, ring: importKeyring(ringBytes) };
}
