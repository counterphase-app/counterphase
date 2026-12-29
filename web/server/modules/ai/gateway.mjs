/**
 * The only way out for one run of an AI program: a small door on this computer that passes encrypted connections to the
 * named hosts of its provider and to nothing else. The name inside the encrypted connection must be the same one, because many
 * sites can stand behind one address. The wall of guarded-program.mjs closes every other way. The door can't
 * read what passes. It belongs to the server, so when that ends in any way, the connections end too.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';

import { readServerName } from './server-name.mjs';

const TUNNEL_PORT = 443;

/**
 * @param {string[]} hosts   Whole names. Nothing under them is meant
 * @param {{ connect?: (port: number, host: string) => net.Socket }} [options]   `connect` is for tests
 * @returns {Promise<{ port: number, url: string, refused: string[], close: () => void }>} `refused` are hosts that were asked for and not given
 */
export async function openGateway(hosts, { connect = net.connect } = {}) {
  const key = crypto.randomBytes(32).toString('base64url');
  const digest = (text) => crypto.createHash('sha256').update(String(text || '')).digest();
  const expected = digest(`Basic ${Buffer.from(`program:${key}`).toString('base64')}`);
  const refused = [];
  const sockets = new Set();
  const follow = (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  };

  // A plain request has no business here: everything that a provider gets is encrypted.
  const server = http.createServer((_req, res) => res.writeHead(403).end());
  server.on('connection', follow);
  server.on('connect', (req, socket, head) => {
    const refuse = (status) => socket.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\n\r\n`);
    if (!crypto.timingSafeEqual(digest(req.headers['proxy-authorization']), expected)) return refuse('407 Proxy Authentication Required');
    const host = hosts.find((one) => req.url === `${one}:${TUNNEL_PORT}`);
    if (!host) {
      if (refused.length < 20) refused.push(String(req.url).slice(0, 200));
      return refuse('403 Forbidden');
    }
    let hello = head;
    const look = (chunk) => {
      if (chunk) hello = Buffer.concat([hello, chunk]);
      const name = readServerName(hello);
      if (name === undefined) return;
      socket.off('data', look);
      if (name !== host) {
        if (refused.length < 20) refused.push(`${String(name).slice(0, 200)} inside ${host}`);
        return void socket.destroy();
      }
      socket.pause();
      const out = connect(TUNNEL_PORT, host);
      follow(out);
      out.once('connect', () => {
        out.write(hello);
        out.pipe(socket);
        socket.pipe(out);
      });
      out.on('close', () => socket.destroy());
      socket.on('close', () => out.destroy());
    };
    socket.on('data', look);
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (hello.length) look();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(undefined));
  });
  const { port } = /** @type {net.AddressInfo} */ (server.address());
  return {
    port, refused, url: `http://program:${key}@127.0.0.1:${port}`,
    close() {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}
