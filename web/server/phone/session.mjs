/**
 * Session keys and the encrypted channel (Swift `DirectSessionKeys` and `DirectChannelCipher`).
 *
 * X25519 with fresh keys per connection, mixed with a key derived from the shared keyring. Both sides prove they hold
 * it over a hash of the public keys and nonces. Frames are ChaCha20-Poly1305 with one key and one counter per direction.
 */
import crypto from 'node:crypto';

import { PhoneLinkError } from './errors.mjs';
import { keyID } from './keyring.mjs';

const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const TAG_BYTES = 16;
const ALGORITHM = 'chacha20-poly1305';

/** A fresh key pair; `raw` is only for the fixed test vectors. @param {Uint8Array} [raw] */
export function x25519KeyPair(raw) {
  const privateKey = raw
    ? crypto.createPrivateKey({ key: Buffer.concat([PKCS8_X25519, raw]), format: 'der', type: 'pkcs8' })
    : crypto.generateKeyPairSync('x25519').privateKey;
  const spki = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  return { privateKey, publicBytes: spki.subarray(SPKI_X25519.length) };
}

/** The connection's pre-shared key: derived, so the sealing key itself never does transport work. */
export function pskBytes(syncKey) {
  return Buffer.from(crypto.hkdfSync('sha256', syncKey.key, 'counterphase-direct', `tls-psk v${syncKey.version}`, 32));
}

/**
 * @param {{ privateKey: crypto.KeyObject, peerPublic: Uint8Array, syncKey: import('./keyring.mjs').SyncKey,
 *           clientPub: Uint8Array, serverPub: Uint8Array, clientNonce: Uint8Array, serverNonce: Uint8Array }} input
 */
export function deriveSessionKeys({ privateKey, peerPublic, syncKey, clientPub, serverPub, clientNonce, serverNonce }) {
  const invalid = () => new PhoneLinkError('invalid_peer_key', 'The other side sent an invalid key');
  if (peerPublic.length !== 32 || clientNonce.length !== 32 || serverNonce.length !== 32) throw invalid();
  let shared;
  try {
    const publicKey = crypto.createPublicKey({ key: Buffer.concat([SPKI_X25519, peerPublic]), format: 'der', type: 'spki' });
    shared = crypto.diffieHellman({ privateKey, publicKey });
  } catch {
    throw invalid();       // includes low-order points, which would give an all-zero secret
  }
  const transcript = crypto.createHash('sha256')
    .update(`cp-direct-v1|${syncKey.version}|${keyID(syncKey)}|`)
    .update(clientPub).update(serverPub).update(clientNonce).update(serverNonce)
    .digest();
  const okm = Buffer.from(crypto.hkdfSync('sha256', Buffer.concat([shared, pskBytes(syncKey)]), transcript, 'cp-direct-session-v1', 96));
  return { clientToServer: okm.subarray(0, 32), serverToClient: okm.subarray(32, 64), authKey: okm.subarray(64, 96), transcript };
}

/** Proof of the shared key over the transcript. @param {'server' | 'client'} side */
export function authTag(keys, side) {
  return crypto.createHmac('sha256', keys.authKey).update(`${side}|`).update(keys.transcript).digest();
}

export function tagsEqual(a, b) {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** 12 bytes, used as both nonce and authenticated data: direction, version 1, two zeros, 64-bit big-endian counter. */
function nonceFor(direction, counter) {
  const nonce = Buffer.alloc(12);
  nonce[0] = direction;
  nonce[1] = 0x01;
  nonce.writeBigUInt64BE(counter, 4);
  return nonce;
}

const MAX_COUNTER = 0xffff_ffff_ffff_ffffn;

/** One side's cipher. Any frame that does not open ends the session: the counter has already moved on. */
export class ChannelCipher {
  #sendKey; #recvKey; #sendDirection; #recvDirection;
  #sent = 0n;
  #received = 0n;

  /** @param {ReturnType<typeof deriveSessionKeys>} keys @param {'server' | 'client'} role */
  constructor(keys, role) {
    const client = { key: keys.clientToServer, direction: 0x43 };       // 'C'
    const server = { key: keys.serverToClient, direction: 0x53 };       // 'S'
    const [mine, theirs] = role === 'server' ? [server, client] : [client, server];
    this.#sendKey = mine.key; this.#sendDirection = mine.direction;
    this.#recvKey = theirs.key; this.#recvDirection = theirs.direction;
  }

  seal(plain) {
    if (this.#sent >= MAX_COUNTER) throw new PhoneLinkError('nonce_exhausted', 'The session has run out of counters');
    const nonce = nonceFor(this.#sendDirection, this.#sent++);
    const cipher = crypto.createCipheriv(ALGORITHM, this.#sendKey, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(nonce, { plaintextLength: plain.length });
    return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  }

  open(sealed) {
    if (this.#received >= MAX_COUNTER) throw new PhoneLinkError('nonce_exhausted', 'The session has run out of counters');
    const failed = () => new PhoneLinkError('decryption_failed', 'A frame did not open');
    if (sealed.length < TAG_BYTES) throw failed();
    const nonce = nonceFor(this.#recvDirection, this.#received++);
    const body = sealed.subarray(0, sealed.length - TAG_BYTES);
    try {
      const decipher = crypto.createDecipheriv(ALGORITHM, this.#recvKey, nonce, { authTagLength: TAG_BYTES });
      decipher.setAAD(nonce, { plaintextLength: body.length });
      decipher.setAuthTag(sealed.subarray(body.length));
      return Buffer.concat([decipher.update(body), decipher.final()]);
    } catch {
      throw failed();
    }
  }
}
