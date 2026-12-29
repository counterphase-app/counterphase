/**
 * Messages inside encrypted frames (Swift `DirectWireMessage`): `{ reqID?, body: { <case>: { … } } }`, the shape Swift
 * gives an enum with associated values. Unlabelled values are `_0`. Dates are milliseconds, bytes are base64.
 */
import { fromBase64, isObject, parseObject, toBase64 } from './encoding.mjs';
import { PhoneLinkError } from './errors.mjs';
import { INTENT_STATES, parseEnvelope, RECORD_KINDS } from './sealing.mjs';

const text = (value) => typeof value === 'string';
const kindAndID = ({ kind, id }) => (RECORD_KINDS.has(kind) && text(id) ? { kind, id } : null);

/** Each request the phone can send, checked into a plain object, or null when malformed. */
const REQUESTS = {
  ping: () => ({}),
  subscribe: () => ({}),
  put: ({ _0 }) => { const envelope = parseEnvelope(_0); return envelope && { envelope }; },
  list: ({ _0 }) => (RECORD_KINDS.has(_0) ? { kind: _0 } : null),
  get: kindAndID,
  delete: kindAndID,
  transition: ({ id, to, by }) => (text(id) && text(to) && text(by) ? { id, to: INTENT_STATES.has(to) ? to : 'unknown', by } : null),
  rpc: ({ method, payload }) => { const bytes = fromBase64(payload); return text(method) && bytes ? { method, payload: bytes } : null; },
};

/** @returns {{ reqID: number, type: string, [field: string]: any }} */
export function parseRequest(bytes) {
  const message = parseObject(bytes);
  const cases = isObject(message?.body) ? Object.keys(message.body) : [];
  const [type] = cases;
  const parse = cases.length === 1 && Object.hasOwn(REQUESTS, type) ? REQUESTS[type] : null;
  const fields = parse && isObject(message.body[type]) ? parse(message.body[type]) : null;
  if (!fields || !Number.isSafeInteger(message.reqID) || message.reqID < 0) {
    throw new PhoneLinkError('bad_message', 'The phone sent a message this server cannot read');
  }
  return { ...fields, reqID: message.reqID, type };
}

export const reply = {
  ok: () => ({ ok: {} }),
  pong: (macID, macName, serverTime) => ({ pong: { macID, macName, serverTime } }),
  envelopes: (list) => ({ envelopes: { _0: list } }),
  envelope: (env) => ({ envelope: env ? { _0: env } : {} }),
  stamp: ({ state, by }) => ({ stamp: { state, by } }),
  rpcResult: (bytes) => ({ rpcResult: { payload: toBase64(bytes) } }),
  error: (code, message) => ({ error: { code, message } }),
  changed: (kinds) => ({ changed: { _0: [...kinds] } }),
};

/** @param {number | undefined} reqID Undefined for a push. */
export function encodeMessage(reqID, body) {
  return Buffer.from(JSON.stringify({ reqID, body }));
}
