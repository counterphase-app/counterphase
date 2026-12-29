/** TEST ONLY. The phone's side of the link, as small as it can be. The real app is tested from Swift. */
import crypto from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';

import { fromBase64, toBase64 } from '../../server/phone/encoding.mjs';
import { encodeFrame, FrameReader } from '../../server/phone/framing.mjs';
import { keyID } from '../../server/phone/keyring.mjs';
import { decodePairingLink } from '../../server/phone/pairing.mjs';
import { openRecord, sealRecord } from '../../server/phone/sealing.mjs';
import { authTag, ChannelCipher, deriveSessionKeys, x25519KeyPair } from '../../server/phone/session.mjs';
import { encodeMessage } from '../../server/phone/wire.mjs';

export const newID = () => crypto.randomUUID().toUpperCase();

/** @param {string} link @param {{ deviceID?: string }} [options] */
export async function connectPhone(link, { deviceID = 'node-phone' } = {}) {
  const { host, port, ring } = decodePairingLink(link);
  const socket = net.connect({ host, port });
  await once(socket, 'connect');
  socket.on('error', () => {});
  const frames = new FrameReader(socket);
  const read = () => frames.next(AbortSignal.timeout(10_000));
  const send = (bytes) => socket.write(encodeFrame(bytes));

  const { privateKey, publicBytes: clientPub } = x25519KeyPair();
  const clientNonce = crypto.randomBytes(32);
  send(Buffer.from(JSON.stringify({
    v: 1, keyVersion: ring.current.version, keyID: keyID(ring.current), clientPub: toBase64(clientPub), clientNonce: toBase64(clientNonce), clientDeviceID: deviceID,
  })));
  const hello = JSON.parse((await read()).toString());
  if (!hello.ok) { socket.destroy(); throw new Error(hello.error); }
  const serverPub = fromBase64(hello.serverPub);
  const keys = deriveSessionKeys({ privateKey, peerPublic: serverPub, syncKey: ring.current, clientPub, serverPub, clientNonce, serverNonce: fromBase64(hello.serverNonce) });
  send(Buffer.from(JSON.stringify({ clientAuth: toBase64(authTag(keys, 'client')) })));

  const cipher = new ChannelCipher(keys, 'client');
  const answers = new Map();
  let listeners = [];
  let isOpen = true;
  const changes = [];
  (async () => {
    for (;;) {
      const { reqID, body } = JSON.parse(cipher.open(await frames.next()).toString());
      if (reqID !== undefined) { answers.get(reqID)(body); answers.delete(reqID); }
      else changes.push(...body.changed._0);
      for (const check of listeners) check();
    }
  })().catch(() => {
    isOpen = false;
    for (const resolve of answers.values()) resolve({ closed: true });
    for (const check of listeners) check();
  });

  let last = 0;
  const phone = {
    deviceID,
    /** Kinds announced so far. */
    changes,
    get isOpen() { return isOpen; },
    ask(body) {
      last += 1;
      const answer = new Promise((resolve) => { answers.set(last, resolve); });
      send(cipher.seal(encodeMessage(last, body)));
      return answer;
    },
    async get(kind, id = 'current') {
      const { envelope } = await phone.ask({ get: { kind, id } });
      return envelope._0 ? openRecord(envelope._0, kind, ring) : null;
    },
    async list(kind) {
      const { envelopes } = await phone.ask({ list: { _0: kind } });
      return envelopes._0.map((envelope) => openRecord(envelope, kind, ring));
    },
    seal: (kind, recordID, record) => sealRecord({ kind, recordID, record, ring, now: Date.now() }),
    put: (kind, recordID, record) => phone.ask({ put: { _0: phone.seal(kind, recordID, record) } }),
    /** A choice, as the app makes it. @returns {Promise<string>} its id, after the server has stored it */
    async choose(item, verb, extra = {}) {
      const intent = { id: newID(), created: Date.now(), device: deviceID, target: { kind: 'reading', id: item }, verb: typeof verb === 'string' ? { kind: verb } : verb, ...extra };
      const answer = await phone.put('intent', intent.id, intent);
      if (!answer.ok) throw new Error(JSON.stringify(answer));
      return intent.id;
    },
    /** Waits for the answer to a choice, then removes it, as the app does. */
    async answerTo(id, { keep = false } = {}) {
      return phone.until(async () => {
        const ack = await phone.get('ack', id);
        if (ack && !keep) await phone.ask({ delete: { kind: 'ack', id } });
        return ack;
      });
    },
    async until(check, ms = 10_000) {
      const end = Date.now() + ms;
      for (;;) {
        const value = await check();
        if (value) return value;
        if (Date.now() > end || !isOpen) throw new Error('The phone waited too long.');
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 250);
          listeners.push(() => { clearTimeout(timer); resolve(undefined); });
        });
        listeners = [];
      }
    },
    close() { socket.destroy(); },
  };
  return phone;
}
