/**
 * The listener the iPhone connects to (Swift `DirectSyncServer`). Separate from the web server: another port, another
 * protocol, no HTTP. It carries sealed records between the phone and a record store and never opens one itself.
 */
import crypto from 'node:crypto';
import net from 'node:net';

import { fromBase64, parseObject, toBase64 } from './encoding.mjs';
import { PhoneLinkError } from './errors.mjs';
import { encodeFrame, FrameReader, MAX_FRAME_BYTES } from './framing.mjs';
import { keyForVersion, keyID } from './keyring.mjs';
import { authTag, ChannelCipher, deriveSessionKeys, tagsEqual, x25519KeyPair } from './session.mjs';
import { encodeMessage, parseRequest, reply } from './wire.mjs';

const CIPHER_OVERHEAD = 16;
/** A hello and a proof are about 300 bytes. */
export const MAX_HANDSHAKE_FRAME_BYTES = 4096;

/**
 * What the server needs from a store. `by` is the device that asks. A promise is awaited before the phone is answered,
 * because the phone forgets a choice once it has been told the store has it.
 *
 * @typedef {import('./sealing.mjs').Envelope} Envelope
 * @typedef {Pick<import('node:events').EventEmitter, 'on' | 'off'> & {
 *   put: (envelope: Envelope, by: string) => void | Promise<void>,
 *   list: (kind: string, by: string) => Envelope[],
 *   get: (kind: string, id: string, by: string) => Envelope | undefined,
 *   delete: (kind: string, id: string, by: string) => void | Promise<void>,
 *   transition: (id: string, to: string, by: string) => { state: string, by: string } | Promise<{ state: string, by: string }>,
 * }} PhoneRecordStore
 */

/**
 * The limits below are this server's own. The Mac has none: they change no message, only how long a peer may stall.
 *
 * @param {{
 *   store: PhoneRecordStore,
 *   ring: import('./keyring.mjs').Keyring,
 *   macID: string, macName: string,
 *   rpc?: Record<string, (payload: Buffer, deviceID: string) => Promise<object> | object>,
 *   now?: () => number,
 *   onEvent?: (event: { type: string, [field: string]: any }) => void,
 *   handshakeTimeoutMs?: number, maxConnections?: number, maxUnsentBytes?: number,
 * }} options
 */
export function createPhoneServer({
  store, ring, macID, macName, rpc = {}, now = Date.now, onEvent = () => {},
  handshakeTimeoutMs = 10_000, maxConnections = 32, maxUnsentBytes = 4 * MAX_FRAME_BYTES,
}) {
  /** @type {Set<{ socket: net.Socket, deviceID: string, send: (reqID: number | undefined, body: object) => void, subscribed: boolean }>} */
  const peers = new Set();
  const sockets = new Set();

  async function answer(request, peer) {
    switch (request.type) {
      case 'ping': return reply.pong(macID, macName, now());
      case 'subscribe': peer.subscribed = true; return reply.ok();
      case 'put': await store.put(request.envelope, peer.deviceID); return reply.ok();
      case 'list': return reply.envelopes(store.list(request.kind, peer.deviceID));
      case 'get': return reply.envelope(store.get(request.kind, request.id, peer.deviceID));
      case 'delete': await store.delete(request.kind, request.id, peer.deviceID); return reply.ok();
      case 'transition': return reply.stamp(await store.transition(request.id, request.to, request.by));
      case 'rpc': {
        if (!Object.hasOwn(rpc, request.method)) return reply.error('unsupported', 'This server does not support that yet');
        return reply.rpcResult(Buffer.from(JSON.stringify(await rpc[request.method](request.payload, peer.deviceID))));
      }
      default: return reply.error('bad_request', 'Unexpected message type');
    }
  }

  /** Both sides prove they hold the shared key. Throws when they do not. */
  async function handshake(socket, frames) {
    const signal = AbortSignal.timeout(handshakeTimeoutMs);
    const sendHello = (hello) => socket.write(encodeFrame(Buffer.from(JSON.stringify({ v: 1, ...hello }))));
    const refuse = (code, error) => {
      socket.end(encodeFrame(Buffer.from(JSON.stringify({ v: 1, ok: false, error }))));
      return new PhoneLinkError(code, error);
    };

    const hello = parseObject(await frames.next(signal));
    const clientPub = fromBase64(hello?.clientPub);
    const clientNonce = fromBase64(hello?.clientNonce);
    if (!clientPub || !clientNonce || !Number.isSafeInteger(hello.v) || !Number.isSafeInteger(hello.keyVersion)
      || typeof hello.keyID !== 'string' || typeof hello.clientDeviceID !== 'string') {
      throw new PhoneLinkError('bad_message', 'The first message is not a hello');
    }
    if (hello.v !== 1) throw refuse('unsupported_version', `Unsupported protocol version ${hello.v}`);
    const syncKey = keyForVersion(ring, hello.keyVersion);
    if (!syncKey) throw refuse('unknown_key', `Unknown key version ${hello.keyVersion}`);
    if (keyID(syncKey) !== hello.keyID) throw refuse('other_key', 'Different sync key — pair this device again');

    const { privateKey, publicBytes: serverPub } = x25519KeyPair();
    const serverNonce = crypto.randomBytes(32);
    const keys = deriveSessionKeys({ privateKey, peerPublic: clientPub, syncKey, clientPub, serverPub, clientNonce, serverNonce });
    sendHello({
      ok: true, serverPub: toBase64(serverPub), serverNonce: toBase64(serverNonce), serverAuth: toBase64(authTag(keys, 'server')), macID, macName,
    });

    const proof = fromBase64(parseObject(await frames.next(signal))?.clientAuth);
    if (!proof || !tagsEqual(proof, authTag(keys, 'client'))) {
      throw new PhoneLinkError('authentication_failed', 'The phone did not prove it holds the key');
    }
    return { cipher: new ChannelCipher(keys, 'server'), deviceID: hello.clientDeviceID };
  }

  async function serve(socket) {
    const frames = new FrameReader(socket);
    frames.limit = MAX_HANDSHAKE_FRAME_BYTES;
    const { cipher, deviceID } = await handshake(socket, frames);
    frames.limit = MAX_FRAME_BYTES;
    const peer = {
      socket,
      deviceID,
      subscribed: false,
      /** Seals and writes in one step, so frames leave in counter order. */
      send(reqID, body) {
        if (socket.destroyed) return;
        if (socket.writableLength > maxUnsentBytes) { socket.destroy(); return; }       // not reading its answers
        let plain = encodeMessage(reqID, body);
        if (plain.length + CIPHER_OVERHEAD > MAX_FRAME_BYTES) plain = encodeMessage(reqID, reply.error('too_large', 'That is too large to send'));
        socket.write(encodeFrame(cipher.seal(plain)));
      },
    };
    peers.add(peer);
    onEvent({ type: 'connected', deviceID });
    try {
      // One request at a time, in order, like the Mac.
      for (;;) {
        const request = parseRequest(cipher.open(await frames.next()));
        let body;
        try {
          body = await answer(request, peer);
        } catch (error) {
          body = error instanceof PhoneLinkError && ['missing', 'unsupported'].includes(error.code)
            ? reply.error(error.code, error.message) : reply.error('internal', 'The server could not do that');
        }
        peer.send(request.reqID, body);
        onEvent({ type: 'answered', request: request.type, kind: request.kind ?? request.envelope?.kind, method: request.method });
      }
    } finally {
      peers.delete(peer);
      onEvent({ type: 'disconnected', deviceID });
    }
  }

  const server = net.createServer({ keepAlive: true, keepAliveInitialDelay: 30_000, noDelay: true }, (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});       // the reader sees the closed socket
    serve(socket).catch((error) => {
      onEvent({ type: 'closed', code: error instanceof PhoneLinkError ? error.code : 'internal' });
      // A refusal has already ended the socket and still has its reason to deliver.
      if (socket.writableEnded) setTimeout(() => socket.destroy(), 1_000).unref();
      else socket.destroy();
    });
  });
  server.maxConnections = maxConnections;

  const push = (kinds) => {
    for (const peer of peers) if (peer.subscribed) peer.send(undefined, reply.changed(kinds));
  };

  return {
    /** Loopback unless told otherwise. Nothing is advertised on the network. @returns {Promise<number>} the port */
    async listen({ host = '127.0.0.1', port = 0 } = {}) {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen({ host, port }, () => { server.off('error', reject); resolve(undefined); });
      });
      store.on('changed', push);
      return /** @type {net.AddressInfo} */ (server.address()).port;
    },
    async close() {
      store.off('changed', push);
      const closed = new Promise((resolve) => { server.close(() => resolve(undefined)); });
      for (const socket of sockets) socket.destroy();
      await closed;
    },
    get connectedPeers() { return peers.size; },
  };
}
