/** Writes node-vectors.json: what Node makes, for Swift to open. Fixed inputs, so the output never varies. */
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { toBase64 } from '../../server/phone/encoding.mjs';
import { encodeFrame } from '../../server/phone/framing.mjs';
import { exportKeyring, keyID } from '../../server/phone/keyring.mjs';
import { encodePairingLink } from '../../server/phone/pairing.mjs';
import { sealRecord } from '../../server/phone/sealing.mjs';
import { authTag, ChannelCipher, deriveSessionKeys, pskBytes, x25519KeyPair } from '../../server/phone/session.mjs';
import { encodeMessage, reply } from '../../server/phone/wire.mjs';
import { TEST, testRing } from './test-identity.mjs';
import { ack, briefSnapshot, readingItem, readingSnapshot } from './test-records.mjs';

export const NODE_VECTORS = new URL('../fixtures/phone-link/node-vectors.json', import.meta.url);
export const SWIFT_VECTORS = new URL('../fixtures/phone-link/swift-vectors.json', import.meta.url);

/** The session both vector files describe, from the side that holds `privateKey`. */
export function testSession(side) {
  const client = x25519KeyPair(TEST.clientPrivate);
  const server = x25519KeyPair(TEST.serverPrivate);
  const keys = deriveSessionKeys({
    privateKey: (side === 'client' ? client : server).privateKey,
    peerPublic: (side === 'client' ? server : client).publicBytes,
    syncKey: testRing().current,
    clientPub: client.publicBytes, serverPub: server.publicBytes, clientNonce: TEST.clientNonce, serverNonce: TEST.serverNonce,
  });
  return { client, server, keys };
}

export function makeNodeVectors() {
  const ring = testRing();
  const { client, server, keys } = testSession('server');
  const { macID, macName, t0 } = TEST;
  const seal = (kind, recordID, record, n, extra) => sealRecord({ kind, recordID, record, ring, now: t0, nonce: Buffer.alloc(12, n), ...extra });
  const intentID = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';
  const envelopes = {
    brief: seal('brief', 'current', briefSnapshot(macID, t0, 'Hello from Node / “test” é 🧪'), 1),
    reading: seal('reading', 'current', readingSnapshot(macID, t0, [readingItem('node-item-1', 'A synthetic item', { url: 'https://example.invalid/a?b=c' })]), 2),
    ack: seal('ack', intentID, ack(intentID, 'applied', 'Done', t0), 3),
    // Not in ASCII, so the authenticated length must count bytes; and with the clear deadline.
    oddID: seal('brief', 'é🧪', briefSnapshot(macID, t0, 'Odd id'), 4, { expires: t0 + 1_000 }),
  };
  const cipher = new ChannelCipher(keys, 'server');
  const frames = [
    ['ok', 1, reply.ok()],
    ['pong', 2, reply.pong(macID, macName, t0)],
    ['noEnvelope', 3, reply.envelope(undefined)],
    ['envelope', 4, reply.envelope(envelopes.brief)],
    ['envelopes', 5, reply.envelopes([envelopes.ack, envelopes.reading])],
    ['noEnvelopes', 6, reply.envelopes([])],
    ['stamp', 7, reply.stamp({ state: 'withdrawn', by: TEST.deviceID })],
    ['rpcResult', 8, reply.rpcResult(Buffer.from('{}'))],
    ['error', 9, reply.error('missing', 'gone')],
    ['changed', undefined, reply.changed(['reading', 'ack'])],
  ].map(([name, reqID, body]) => {
    const plain = encodeMessage(reqID, body);
    return { name, plain: plain.toString(), framed: toBase64(encodeFrame(cipher.seal(plain))) };
  });
  return {
    note: 'TEST ONLY. Synthetic keys, made by web/tests/phone-link/make-vectors.mjs. Never use these keys.',
    pairingLink: encodePairingLink({ host: TEST.host, port: TEST.port, macID, macName, ring }),
    keyring: exportKeyring(ring).toString(),
    keyIDs: [keyID(ring.previous[0]), keyID(ring.current)],
    psks: [pskBytes(ring.previous[0]), pskBytes(ring.current)].map(toBase64),
    clientPub: toBase64(client.publicBytes),
    serverPub: toBase64(server.publicBytes),
    transcript: toBase64(keys.transcript),
    clientToServer: toBase64(keys.clientToServer),
    serverToClient: toBase64(keys.serverToClient),
    authKey: toBase64(keys.authKey),
    serverAuth: toBase64(authTag(keys, 'server')),
    clientAuth: toBase64(authTag(keys, 'client')),
    serverHello: JSON.stringify({
      v: 1, ok: true, serverPub: toBase64(server.publicBytes), serverNonce: toBase64(TEST.serverNonce), serverAuth: toBase64(authTag(keys, 'server')), macID, macName,
    }),
    refusal: JSON.stringify({ v: 1, ok: false, error: 'Unknown key version 9' }),
    envelopes,
    serverFrames: frames,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await fs.writeFile(NODE_VECTORS, `${JSON.stringify(makeNodeVectors(), null, 2)}\n`);
}
