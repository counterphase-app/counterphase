/** A picture site of our own on 127.0.0.1, reached through the real safe fetcher. Invented pictures only, no network. */
import http from 'node:http';

import { requestOnce, safeFetch } from '../server/safe-fetch.mjs';

export const SITE = 'https://pics.example';

export const png = (width, height) => {
  const bytes = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(bytes);
  bytes.write('IHDR', 12, 'latin1');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
};
export const DOT_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
/** Only the beginning of one, as some trackers send it. */
export const SHORT_GIF = DOT_GIF.subarray(0, 20);
export const SVG = Buffer.from('<?xml version="1.0"?><!-- drawn --><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
export const AVIF = Buffer.concat([Buffer.from([0, 0, 0, 28]), Buffer.from('ftypavif\0\0\0\0avifmif1miaf', 'latin1'), Buffer.alloc(40)]);

const redirect = (location) => ({ status: 302, headers: { location } });
const ANSWERS = {
  '/boat.png': { body: png(600, 300) }, '/pier.png': { body: png(300, 200) }, '/dot.gif': { body: DOT_GIF }, '/short.gif': { body: SHORT_GIF },
  '/logo.svg': { body: SVG }, '/tide.avif': { body: AVIF }, '/gone.png': { status: 404 }, '/kept-back.png': { status: 403 }, '/broken.png': { status: 503 },
  '/huge.png': { body: Buffer.concat([png(9000, 9000), Buffer.alloc(3 * 1024 * 1024)]) }, '/moved.png': redirect('/boat.png'),
  '/inward.png': redirect('http://127.0.0.1/boat.png'), '/page.png': { body: Buffer.from('<!doctype html><title>Sign in</title><svg></svg>') },
  '/slow.png': { waits: true },
};

/** @returns {Promise<{ fetchFn: typeof safeFetch, asked: string[], answers: Record<string, any> }>}   `answers` may be changed while it runs */
export async function startPictureSite(t, { timeoutMs = 250 } = {}) {
  const asked = [];
  const answers = { ...ANSWERS };
  const server = http.createServer((req, res) => {
    asked.push(req.url);
    const { status = 200, headers = {}, body = '', waits } = answers[req.url] || { status: 404 };
    if (waits) return;
    res.writeHead(status, headers);
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  // Every check of an address runs as it does in the app. Only the last step goes to this computer.
  const fetchFn = /** @type {typeof safeFetch} */ ((url, options) => safeFetch(url, {
    ...options, timeoutMs,
    transport: (to, rest) => requestOnce(new URL(to.pathname, `http://127.0.0.1:${port}`), { ...rest, isAllowedAddress: () => true }),
  }));
  return { fetchFn, asked, answers };
}
