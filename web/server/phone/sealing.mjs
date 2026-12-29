/** Sealed records (Swift `Envelope` and `Sealer`). Stores and transports hold envelopes only; opening needs the keyring. */
import crypto from 'node:crypto';

import { fromBase64, isObject, parseObject, toBase64 } from './encoding.mjs';
import { PhoneLinkError } from './errors.mjs';
import { keyForVersion, keyID } from './keyring.mjs';

export const SCHEMA = 2;
/** Every kind the released phone knows. It drops the connection on any other, so nothing else may be sent. */
export const RECORD_KINDS = new Set(['brief', 'reading', 'intent', 'ack', 'device', 'mail', 'agents', 'text', 'thread', 'answer', 'draft', 'nudge']);
export const INTENT_STATES = new Set(['pending', 'claimed', 'withdrawn', 'unknown']);

/**
 * @typedef {{ kind: string, recordID: string, schema: number, keyVersion: number, sealedAt: number, sealed: string,
 *             keyID?: string, state?: string, stateBy?: string, expires?: number }} Envelope
 */

function authenticatedData(env) {
  const id = env.schema >= 2 ? `${Buffer.byteLength(env.recordID)}:${env.recordID}` : env.recordID;
  return Buffer.from(`counterphase-sync|${env.kind}|${id}|${env.schema}|${env.keyVersion}`);
}

/**
 * Seals a record under the current key. Dates in `record` are milliseconds since 1970.
 *
 * @param {{ kind: string, recordID: string, record: object, ring: import('./keyring.mjs').Keyring, now: number,
 *           expires?: number, nonce?: Uint8Array }} input `nonce` is only for the fixed test vectors.
 * @returns {Envelope}
 */
export function sealRecord({ kind, recordID, record, ring, now, expires, nonce = crypto.randomBytes(12) }) {
  const { version, key } = ring.current;
  /** @type {Envelope} */
  const env = { kind, recordID, schema: SCHEMA, keyVersion: version, sealedAt: now, sealed: '', keyID: keyID(ring.current) };
  if (kind === 'intent') env.state = 'pending';
  if (expires !== undefined) env.expires = expires;
  const plain = Buffer.from(JSON.stringify(record));
  const cipher = crypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  cipher.setAAD(authenticatedData(env), { plaintextLength: plain.length });
  env.sealed = toBase64(Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]));
  return env;
}

/** Opens an envelope of the expected kind. @param {Envelope} env @returns {Record<string, any>} */
export function openRecord(env, kind, ring) {
  if (env.kind !== kind) throw new PhoneLinkError('wrong_kind', 'The record is of another kind');
  if (env.schema > SCHEMA) throw new PhoneLinkError('newer_schema', 'The record is from a newer version');
  const syncKey = keyForVersion(ring, env.keyVersion);
  if (!syncKey) throw new PhoneLinkError('unknown_key', 'The record is sealed with a key this server does not have');
  if (env.keyID !== undefined && env.keyID !== keyID(syncKey)) throw new PhoneLinkError('other_key', 'The record is sealed with another key');
  const tampered = () => new PhoneLinkError('tampered', 'The record was changed after it was sealed');
  const sealed = fromBase64(env.sealed);
  if (!sealed || sealed.length < 28) throw tampered();
  let plain;
  try {
    const body = sealed.subarray(12, -16);
    const decipher = crypto.createDecipheriv('chacha20-poly1305', syncKey.key, sealed.subarray(0, 12), { authTagLength: 16 });
    decipher.setAAD(authenticatedData(env), { plaintextLength: body.length });
    decipher.setAuthTag(sealed.subarray(-16));
    plain = Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw tampered();
  }
  const record = parseObject(plain);
  if (!record) throw new PhoneLinkError('unreadable_record', 'The record is not valid JSON');
  return record;
}

/** Checks an envelope from the wire and keeps only the known fields. @returns {Envelope | null} */
export function parseEnvelope(value) {
  if (!isObject(value)) return null;
  const { kind, recordID, schema, keyVersion, sealedAt, sealed } = value;
  if (!RECORD_KINDS.has(kind) || typeof recordID !== 'string' || !Number.isSafeInteger(schema) || !Number.isSafeInteger(keyVersion)
    || !Number.isFinite(sealedAt) || !fromBase64(sealed)) return null;
  /** @type {Envelope} */
  const env = { kind, recordID, schema, keyVersion, sealedAt, sealed };
  for (const [field, type] of [['keyID', 'string'], ['state', 'string'], ['stateBy', 'string'], ['expires', 'number']]) {
    const extra = value[field];
    if (extra === undefined || extra === null) continue;
    if (typeof extra !== type) return null;
    env[field] = field === 'state' && !INTENT_STATES.has(extra) ? 'unknown' : extra;
  }
  return env;
}
