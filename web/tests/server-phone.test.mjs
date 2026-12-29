/** The iPhone's encrypted link: the fixed vectors made by the app's Swift code, then a live server on 127.0.0.1. */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';

import { fromBase64, toBase64 } from '../server/phone/encoding.mjs';
import { encodeFrame, FrameReader, MAX_FRAME_BYTES } from '../server/phone/framing.mjs';
import { exportKeyring, generateKeyring, importKeyring, keyID } from '../server/phone/keyring.mjs';
import { decodePairingLink, encodePairingLink } from '../server/phone/pairing.mjs';
import { createPhoneServer, MAX_HANDSHAKE_FRAME_BYTES } from '../server/phone/phone-server.mjs';
import { qrCode } from '../server/phone/qr-code.mjs';
import { MemoryRecordStore } from '../server/phone/record-store.mjs';
import { openRecord, sealRecord } from '../server/phone/sealing.mjs';
import { authTag, ChannelCipher, deriveSessionKeys, pskBytes, x25519KeyPair } from '../server/phone/session.mjs';
import { encodeMessage, parseRequest } from '../server/phone/wire.mjs';
import { makeNodeVectors, NODE_VECTORS, SWIFT_VECTORS, testSession } from './phone-link/make-vectors.mjs';
import { TEST, testRing } from './phone-link/test-identity.mjs';

const swift = JSON.parse(await fs.readFile(SWIFT_VECTORS, 'utf8'));
const ring = testRing();
const INTENT = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';
const code = (expected) => (error) => error.code === expected;

// ---- Fixed vectors ----

test('the committed Node vectors are what the code makes', async () => {
  assert.deepEqual(JSON.parse(await fs.readFile(NODE_VECTORS, 'utf8')), JSON.parse(JSON.stringify(makeNodeVectors())));
});

test('keys, transcript and proofs match Swift byte for byte', () => {
  for (const side of ['client', 'server']) {
    const { client, server, keys } = testSession(side);
    assert.deepEqual({
      keyIDs: [keyID(ring.previous[0]), keyID(ring.current)],
      psks: [pskBytes(ring.previous[0]), pskBytes(ring.current)].map(toBase64),
      clientPub: toBase64(client.publicBytes), serverPub: toBase64(server.publicBytes),
      transcript: toBase64(keys.transcript), clientToServer: toBase64(keys.clientToServer), serverToClient: toBase64(keys.serverToClient),
      authKey: toBase64(keys.authKey), serverAuth: toBase64(authTag(keys, 'server')), clientAuth: toBase64(authTag(keys, 'client')),
    }, Object.fromEntries(['keyIDs', 'psks', 'clientPub', 'serverPub', 'transcript', 'clientToServer', 'serverToClient', 'authKey', 'serverAuth', 'clientAuth']
      .map((name) => [name, swift[name]])));
  }
});

test('a pairing link and keyring made by Swift read the same', () => {
  assert.deepEqual(decodePairingLink(` ${swift.pairingLink}\n`), {
    host: TEST.host, port: TEST.port, macID: TEST.macID, macName: TEST.macName, ring,
  });
  assert.deepEqual(importKeyring(Buffer.from(swift.keyring)), ring);
});

test('every request Swift sends opens, in order', () => {
  const cipher = new ChannelCipher(testSession('server').keys, 'server');
  const requests = Object.fromEntries(swift.clientFrames.map((frame) => {
    const framed = fromBase64(frame.framed);
    assert.equal(framed.readUInt32BE(), framed.length - 4);
    const plain = cipher.open(framed.subarray(4));
    assert.equal(plain.toString(), frame.plain);
    return [frame.name, parseRequest(plain)];
  }));
  assert.deepEqual(requests, {
    subscribe: { reqID: 1, type: 'subscribe' },
    ping: { reqID: 2, type: 'ping' },
    put: { reqID: 3, type: 'put', envelope: swift.envelopes.intent },
    list: { reqID: 4, type: 'list', kind: 'ack' },
    get: { reqID: 5, type: 'get', kind: 'brief', id: 'current' },
    delete: { reqID: 6, type: 'delete', kind: 'ack', id: INTENT },
    transition: { reqID: 7, type: 'transition', id: INTENT, to: 'withdrawn', by: TEST.deviceID },
    rpc: { reqID: 8, type: 'rpc', method: 'sync.refresh', payload: Buffer.from('{}') },
  });
});

test('sealing the same plain frames gives the same bytes as Swift, in both directions', () => {
  for (const [role, frames] of [['client', swift.clientFrames], ['server', swift.serverFrames]]) {
    const cipher = new ChannelCipher(testSession(role).keys, role);
    for (const frame of frames) assert.equal(toBase64(encodeFrame(cipher.seal(Buffer.from(frame.plain)))), frame.framed, frame.name);
  }
});

test('Node writes each answer in the shape Swift writes it', () => {
  const shape = (plain) => JSON.parse(plain);
  const node = Object.fromEntries(makeNodeVectors().serverFrames.map((f) => [f.name, shape(f.plain)]));
  const theirs = Object.fromEntries(swift.serverFrames.map((f) => [f.name, shape(f.plain)]));
  for (const name of ['ok', 'pong', 'noEnvelope', 'noEnvelopes', 'stamp', 'rpcResult', 'error', 'changed']) assert.deepEqual(node[name], theirs[name], name);
});

test('records sealed by Swift open, including an older key, schema 1 and an id outside ASCII', () => {
  const { envelopes } = swift;
  assert.equal(openRecord(envelopes.brief, 'brief', ring).greeting, 'Hello from Swift / “test” é 🧪');
  assert.equal(openRecord(envelopes.reading, 'reading', ring).items[0].url, 'https://example.invalid/a?b=c');
  assert.equal(envelopes.device.recordID, TEST.deviceID);
  assert.equal(openRecord(envelopes.device, 'device', ring).platform, 'iPhone');
  assert.equal(envelopes.olderKey.keyVersion, 1);
  for (const name of ['intent', 'schema1', 'olderKey']) {
    const intent = openRecord(envelopes[name], 'intent', ring);
    assert.deepEqual([intent.id, intent.target, intent.verb, Math.round(intent.created)],
      [INTENT, { kind: 'reading', id: 'node-item-1' }, { kind: 'done' }, TEST.t0]);
  }
  assert.equal(envelopes.intent.state, 'pending');
});

// ---- Refusals ----

test('a changed, moved or foreign record is refused', () => {
  const env = swift.envelopes.brief;
  const open = (change, kind = 'brief', keys = ring) => () => openRecord({ ...env, ...change }, kind, keys);
  const bytes = fromBase64(env.sealed);
  for (const index of [0, 12, bytes.length - 1]) {
    const flipped = Buffer.from(bytes);
    flipped[index] ^= 1;
    assert.throws(open({ sealed: toBase64(flipped) }), code('tampered'));
  }
  assert.throws(open({ sealed: '' }), code('tampered'));
  assert.throws(open({ recordID: 'other' }), code('tampered'));
  assert.throws(open({ schema: 1 }), code('tampered'));
  assert.throws(open({ schema: 3 }), code('newer_schema'));
  assert.throws(open({ keyVersion: 9 }), code('unknown_key'));
  assert.throws(open({}, 'mail'), code('wrong_kind'));
  assert.throws(open({}, 'brief', { current: { version: 2, key: Buffer.alloc(32, 0x33) }, previous: [] }), code('other_key'));
});

test('broken pairing links and keyrings are refused without repeating them', () => {
  const link = (change) => {
    const wire = JSON.parse(Buffer.from(swift.pairingLink.split('p=')[1], 'base64url').toString());
    return `counterphase-pair://v1?p=${Buffer.from(JSON.stringify({ ...wire, ...change })).toString('base64url')}`;
  };
  assert.equal(decodePairingLink(link({})).port, TEST.port);
  for (const [bad, expected] of [
    ['https://example.com', 'invalid_link'], ['counterphase-pair://v1?p=not-json', 'invalid_link'], ['counterphase-pair://v1', 'invalid_link'],
    [link({ v: 2 }), 'unsupported_version'], [link({ h: ' / ' }), 'empty_host'], [link({ p: 0 }), 'invalid_port'], [link({ p: 70_000 }), 'invalid_port'],
    [link({ k: 'AAAA' }), 'unreadable_keyring'], [link({ k: '***' }), 'unreadable_keyring'],
  ]) {
    assert.throws(() => decodePairingLink(bad), (error) => error.code === expected && !error.message.includes(bad));
  }
  const short = Buffer.from(JSON.stringify({ format: 1, keys: [{ version: 1, key: toBase64(Buffer.alloc(31)) }] }));
  assert.throws(() => importKeyring(short), code('unreadable_keyring'));
  const fresh = generateKeyring();
  assert.deepEqual(importKeyring(exportKeyring(fresh)), fresh);
  assert.equal(decodePairingLink(encodePairingLink({ host: 'tcp://Mac.Test./x', port: 1, macID: 'a', macName: 'b', ring: fresh })).host, 'Mac.Test');
});

test('changed, replayed, reordered and short frames do not open', () => {
  const sealed = () => {
    const cipher = new ChannelCipher(testSession('client').keys, 'client');
    return [cipher.seal(Buffer.from('one')), cipher.seal(Buffer.from('two'))];
  };
  const receiver = () => new ChannelCipher(testSession('server').keys, 'server');
  const [one, two] = sealed();
  const replayed = receiver();
  assert.equal(replayed.open(one).toString(), 'one');
  assert.throws(() => replayed.open(one), code('decryption_failed'));
  assert.throws(() => receiver().open(two), code('decryption_failed'));
  assert.throws(() => receiver().open(one.subarray(0, 15)), code('decryption_failed'));
  const changed = Buffer.from(one);
  changed[0] ^= 1;
  assert.throws(() => receiver().open(changed), code('decryption_failed'));
  // A frame sent back to the side that made it.
  assert.throws(() => new ChannelCipher(testSession('client').keys, 'client').open(one), code('decryption_failed'));
});

test('a public key that would give a known secret is refused', () => {
  const { privateKey, publicBytes } = x25519KeyPair();
  const derive = (peerPublic) => () => deriveSessionKeys({
    privateKey, peerPublic, syncKey: ring.current, clientPub: peerPublic, serverPub: publicBytes, clientNonce: TEST.clientNonce, serverNonce: TEST.serverNonce,
  });
  for (const bad of [Buffer.alloc(32), Buffer.concat([Buffer.from([1]), Buffer.alloc(31)]), Buffer.alloc(31, 9)]) assert.throws(derive(bad), code('invalid_peer_key'));
});

// ---- Live on 127.0.0.1 ----

async function start(t, options = {}) {
  const events = [];
  const waiting = new Set();
  const store = options.store ?? new MemoryRecordStore();
  const server = createPhoneServer({
    store, ring, macID: TEST.macID, macName: TEST.macName, ...options,
    onEvent: (event) => { events.push(event); for (const check of waiting) check(); },
  });
  const port = await server.listen();
  t.after(() => server.close());
  /** The code of the next connection the server closes. */
  const closed = () => new Promise((resolve) => {
    const check = () => {
      const index = events.findIndex((e) => e.type === 'closed');
      if (index >= 0) { waiting.delete(check); resolve(events.splice(index, 1)[0].code); }
    };
    waiting.add(check);
    check();
  });
  return { server, store, port, events, closed };
}

async function dial(t, port) {
  const socket = net.connect({ host: '127.0.0.1', port });
  socket.on('error', () => {});
  t.after(() => socket.destroy());
  const frames = new FrameReader(socket);
  await once(socket, 'connect');
  return Object.assign(socket, { frames });
}

const send = (socket, value) => socket.write(encodeFrame(Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value))));
const readJSON = async (socket) => JSON.parse((await socket.frames.next(AbortSignal.timeout(5_000))).toString());

function hello(syncKey = ring.current) {
  const client = x25519KeyPair();
  return {
    client,
    message: { v: 1, keyVersion: syncKey.version, keyID: keyID(syncKey), clientPub: toBase64(client.publicBytes), clientNonce: toBase64(TEST.clientNonce), clientDeviceID: 'node-test' },
  };
}

/** A phone as small as it can be. The real one is tested from Swift. */
async function connect(t, port, syncKey = ring.current) {
  const socket = await dial(t, port);
  const { client, message } = hello(syncKey);
  send(socket, message);
  const answer = await readJSON(socket);
  assert.equal(answer.ok, true);
  const serverPub = fromBase64(answer.serverPub);
  const keys = deriveSessionKeys({
    privateKey: client.privateKey, peerPublic: serverPub, syncKey, clientPub: client.publicBytes, serverPub,
    clientNonce: TEST.clientNonce, serverNonce: fromBase64(answer.serverNonce),
  });
  assert.equal(answer.serverAuth, toBase64(authTag(keys, 'server')));
  send(socket, { clientAuth: toBase64(authTag(keys, 'client')) });
  const cipher = new ChannelCipher(keys, 'client');
  const next = async () => JSON.parse(cipher.open(await socket.frames.next(AbortSignal.timeout(5_000))).toString());
  let reqID = 0;
  return {
    socket, cipher, next,
    async ask(body) {
      reqID += 1;
      send(socket, cipher.seal(encodeMessage(reqID, body)));
      const message2 = await next();
      assert.equal(message2.reqID, reqID);
      return message2.body;
    },
  };
}

test('it listens on this computer only', async (t) => {
  const { port } = await start(t);
  const lan = Object.values((await import('node:os')).networkInterfaces()).flat().find((a) => a && !a.internal && a.family === 'IPv4');
  if (!lan) { t.skip('no other network address here'); return; }
  const socket = net.connect({ host: lan.address, port });
  await assert.rejects(once(socket, 'connect'));
});

test('a phone stores, reads, moves and deletes sealed records', async (t) => {
  const { port, store } = await start(t);
  const phone = await connect(t, port);
  const env = swift.envelopes.intent;
  assert.deepEqual(Object.keys(await phone.ask({ ping: {} })), ['pong']);
  assert.deepEqual(await phone.ask({ get: { kind: 'intent', id: INTENT } }), { envelope: {} });
  assert.deepEqual(await phone.ask({ put: { _0: env } }), { ok: {} });
  assert.deepEqual(store.get('intent', INTENT), env);
  assert.deepEqual(await phone.ask({ get: { kind: 'intent', id: INTENT } }), { envelope: { _0: env } });
  assert.deepEqual(await phone.ask({ transition: { id: INTENT, to: 'withdrawn', by: 'phone' } }), { stamp: { state: 'withdrawn', by: 'phone' } });
  assert.deepEqual(await phone.ask({ transition: { id: INTENT, to: 'claimed', by: 'mac' } }), { stamp: { state: 'withdrawn', by: 'phone' } });
  assert.deepEqual(await phone.ask({ list: { _0: 'intent' } }), { envelopes: { _0: [{ ...env, state: 'withdrawn', stateBy: 'phone' }] } });
  assert.deepEqual(await phone.ask({ delete: { kind: 'intent', id: INTENT } }), { ok: {} });
  assert.deepEqual(await phone.ask({ transition: { id: INTENT, to: 'claimed', by: 'mac' } }), { error: { code: 'missing', message: INTENT } });
  assert.equal((await phone.ask({ rpc: { method: 'ask', payload: '' } })).error.code, 'unsupported');
});

test('a subscribed phone hears of real changes only', async (t) => {
  const { port, store } = await start(t);
  const phone = await connect(t, port);
  const record = () => sealRecord({ kind: 'brief', recordID: 'current', record: {}, ring, now: 1 });
  store.put(record());       // before subscribing: not announced
  await phone.ask({ subscribe: {} });
  store.delete('ack', 'never-there');
  store.put(record());
  assert.deepEqual(await phone.next(), { body: { changed: { _0: ['brief'] } } });
});

test('an older key still connects; a wrong, unknown or unproven one does not', async (t) => {
  const { port, server, closed } = await start(t);
  await connect(t, port, ring.previous[0]);
  for (const [syncKey, expected, text] of [
    [{ version: 2, key: Buffer.alloc(32, 0x33) }, 'other_key', /Different sync key/],
    [{ version: 9, key: Buffer.alloc(32, 0x33) }, 'unknown_key', /Unknown key version 9/],
  ]) {
    const socket = await dial(t, port);
    send(socket, hello(syncKey).message);
    const answer = await readJSON(socket);
    assert.equal(answer.ok, false);
    assert.match(answer.error, text);
    assert.equal(await closed(), expected);
  }
  // The right key id, but no proof of the key.
  const socket = await dial(t, port);
  send(socket, hello().message);
  assert.equal((await readJSON(socket)).ok, true);
  send(socket, { clientAuth: toBase64(Buffer.alloc(32)) });
  assert.equal(await closed(), 'authentication_failed');
  const version = await dial(t, port);
  send(version, { ...hello().message, v: 2 });
  assert.equal((await readJSON(version)).error, 'Unsupported protocol version 2');
  assert.equal(server.connectedPeers, 1);
});

test('oversized, cut off, unreadable and replayed input closes only that connection', async (t) => {
  const { port, closed } = await start(t);
  const good = await connect(t, port);
  const raw = async (bytes, end) => {
    const socket = await dial(t, port);
    if (end) socket.end(bytes); else socket.write(bytes);
    return closed();
  };
  const header = (length) => { const b = Buffer.alloc(4); b.writeUInt32BE(length); return b; };
  assert.equal(await raw(header(MAX_FRAME_BYTES + 1)), 'frame_too_large');
  assert.equal(await raw(Buffer.concat([header(100), Buffer.alloc(40)]), true), 'truncated_frame');
  assert.equal(await raw(header(1).subarray(0, 2), true), 'truncated_frame');
  assert.equal(await raw(encodeFrame(Buffer.alloc(0))), 'bad_message');
  assert.equal(await raw(encodeFrame(Buffer.from('not json'))), 'bad_message');

  const replay = await connect(t, port);
  const frame = encodeFrame(replay.cipher.seal(encodeMessage(1, { ping: {} })));
  replay.socket.write(Buffer.concat([frame, frame]));
  assert.ok((await replay.next()).body.pong);
  assert.equal(await closed(), 'decryption_failed');

  for (const body of [{ put: { _0: { kind: 'brief' } } }, { list: { _0: 'unknown-kind' } }, { constructor: {} }, { ping: {}, ok: {} }]) {
    const phone = await connect(t, port);
    send(phone.socket, phone.cipher.seal(encodeMessage(1, body)));
    assert.equal(await closed(), 'bad_message');
  }
  assert.ok((await good.ask({ ping: {} })).pong);
});

test('a silent or slow peer is dropped during the handshake, a quiet phone is not', async (t) => {
  const { port, closed } = await start(t, { handshakeTimeoutMs: 150 });
  const phone = await connect(t, port);
  await dial(t, port);
  assert.equal(await closed(), 'timed_out');
  const slow = await dial(t, port);
  slow.write(Buffer.from([0, 0, 1, 0]));
  const drip = setInterval(() => slow.write('x'), 20);       // always something new, never a whole frame
  t.after(() => clearInterval(drip));
  assert.equal(await closed(), 'timed_out');
  assert.ok((await phone.ask({ ping: {} })).pong);
});

test('a frame that arrives a byte at a time is read whole', async (t) => {
  const { port } = await start(t);
  const phone = await connect(t, port);
  for (const byte of encodeFrame(phone.cipher.seal(encodeMessage(5, { ping: {} })))) {
    phone.socket.write(Buffer.from([byte]));
    await new Promise(setImmediate);
  }
  assert.equal((await phone.next()).reqID, 5);
});

test('a phone that never reads its answers is dropped', async (t) => {
  const store = new MemoryRecordStore();
  store.put({ kind: 'text', recordID: 'big', schema: 2, keyVersion: 2, sealedAt: 1, sealed: toBase64(Buffer.alloc(2_000_000)) });
  const { port, server } = await start(t, { store, maxUnsentBytes: 1_000_000 });
  const phone = await connect(t, port);
  phone.socket.pause();
  for (let n = 1; n <= 20; n += 1) send(phone.socket, phone.cipher.seal(encodeMessage(n, { get: { kind: 'text', id: 'big' } })));
  const limit = Date.now() + 5_000;
  while (server.connectedPeers > 0 && Date.now() < limit) await new Promise((resolve) => { setTimeout(resolve, 10); });
  assert.equal(server.connectedPeers, 0);
});

test('an answer too large for one frame is an error, not a dropped connection', async (t) => {
  const store = new MemoryRecordStore();
  for (const id of ['a', 'b']) store.put({ kind: 'text', recordID: id, schema: 2, keyVersion: 2, sealedAt: 1, sealed: toBase64(Buffer.alloc(2_000_000)) });
  const { port } = await start(t, { store });
  const phone = await connect(t, port);
  assert.equal((await phone.ask({ list: { _0: 'text' } })).error.code, 'too_large');
  assert.ok((await phone.ask({ ping: {} })).pong);
});

test('a stranger cannot make the server hold a large frame', async (t) => {
  const { port, closed } = await start(t);
  const socket = await dial(t, port);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(MAX_HANDSHAKE_FRAME_BYTES + 1);
  socket.write(header);
  assert.equal(await closed(), 'frame_too_large');
});

/** The same texts were read back with Apple's Vision framework, as pictures, when these were recorded. */
test('the pairing code is the one a camera has read', () => {
  const text = (length) => Array.from({ length }, (_, i) => String.fromCharCode(33 + ((i * 7 + length) % 90))).join('');
  const print = (length) => crypto.createHash('sha256').update(qrCode(text(length)).map((row) => row.map(Number).join('')).join('\n')).digest('hex').slice(0, 16);
  assert.deepEqual(Object.fromEntries([17, 18, 300, 858].map((length) => [length, print(length)])), { 17: 'd8506d85a08127d1', 18: '803ea77e89179b26', 300: 'ad68da74eb9ae3c6', 858: 'daa17b45cfe5694c' });
  assert.throws(() => qrCode('x'.repeat(859)));
});
