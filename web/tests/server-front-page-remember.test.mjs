import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { openRememberedBrowsers, signedText } from '../server/remembered-browsers.mjs';
import { startServer } from '../server/run-server.mjs';
import { readRunningServer } from '../server/commands/running-server.mjs';
import { AGENT_HEADER } from '../server/live-server.mjs';
import { approveAgent, registerKeeper } from './approved-agent.mjs';
import { forgetBrowsers, REMEMBER_API, rememberBrowser, resumeSession } from '../src/adapter/rememberedBrowser.js';
import { createServerAdapter, openServerSession, SERVER_API } from '../src/adapter/serverAdapter.js';
import { renderBrowserStatus } from '../src/ui/browserDialog.js';

const DAY = 86_400_000;
async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-remember-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}
const memoryKeys = () => {
  let key;
  return { get: async () => key, set: async (value) => { key = value; }, clear: async () => { key = undefined; } };
};

function raw(port, { method = 'GET', pathname = '/', headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** A browser profile: one cookie jar for the host, as browsers have, and the rules of fetch that matter here. */
function createBrowser(port) {
  const browser = { port, cookie: '', seen: [], keys: memoryKeys() };
  browser.fetchFn = async (pathname, options) => {
    const withCookies = options.credentials === 'same-origin';
    const answer = await raw(browser.port, {
      method: options.method, pathname, body: options.body,
      headers: {
        ...options.headers, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors',
        ...(options.method === 'POST' ? { Origin: `http://127.0.0.1:${browser.port}` } : {}),
        ...(withCookies && browser.cookie ? { Cookie: browser.cookie } : {}),
      },
    });
    const [cookie] = answer.headers['set-cookie'] || [];
    if (cookie && withCookies) {
      browser.seen.push(cookie);
      browser.cookie = cookie.includes('Max-Age=0') ? '' : cookie.split(';')[0];
    }
    return new Response(answer.text, { status: answer.status });
  };
  browser.resume = (origin = `http://127.0.0.1:${browser.port}`) => resumeSession({ origin, keys: browser.keys, fetchFn: browser.fetchFn });
  return browser;
}

async function serve(t, dataDir, port = 0) {
  const server = await startServer({ dataDir, port, modules: [], refreshInBackground: false });
  let isOpen = true;
  const close = async () => {
    if (isOpen) await server.close();
    isOpen = false;
  };
  t.after(close);
  return { ...server, close };
}
const codeOf = (server) => new URL(server.url).hash.slice('#cap='.length);

test('a remembered browser comes back without a link, also after a restart, and can be forgotten', async (t) => {
  const dataDir = await tempDir(t);
  let server = await serve(t, dataDir);
  const { port } = server;
  const browser = createBrowser(port);
  assert.equal(await browser.resume(), null, 'off until chosen');
  const token = await openServerSession({ launchCode: codeOf(server), fetchFn: browser.fetchFn });
  const adapter = createServerAdapter({ token, fetchFn: browser.fetchFn, resume: browser.resume });
  await rememberBrowser({ call: adapter.callSession, keys: browser.keys });
  assert.match(browser.seen[0], new RegExp(`^counterphase_browser_${port}=[\\w-]{43}; Path=/api/session; Max-Age=2592000; HttpOnly; SameSite=Strict$`));
  assert.deepEqual(await adapter.callSession(REMEMBER_API.status), { ok: true, count: 1, isRemembered: true, days: 30 });
  assert.equal((await browser.keys.get()).extractable, false);

  const file = path.join(dataDir, 'remembered.json');
  const stored = await fs.readFile(file, 'utf8');
  assert.ok(!stored.includes(browser.cookie.split('=')[1]) && !stored.includes(token) && !stored.includes('PRIVATE'));
  if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o777, 0o600);

  // The bookmark, in a new tab.
  const saved = new Map();
  const storage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  const resumed = await openServerSession({ launchCode: null, storage, resume: browser.resume });
  assert.match(resumed, /^[\w-]{43}$/);
  assert.notEqual(resumed, token);

  // A page that stayed open while the server was restarted.
  await server.close();
  server = await serve(t, dataDir, port);
  assert.equal((await adapter.load()).items.length, 0);

  await forgetBrowsers({ call: adapter.callSession, keys: browser.keys });
  assert.equal(await browser.resume(), null);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')).browsers, []);
});

test('other programs cannot remember a browser, and a remembered browser cannot give out new access', async (t) => {
  const dataDir = await tempDir(t);
  const phone = { id: 'phone', start: async () => ({ routes: [
    { method: 'POST', path: '/api/phone/code', door: 'person', handle: async () => ({ body: { ok: true, rows: [] } }) },
    { method: 'GET', path: '/api/phone/status', door: 'none', handle: async () => ({ body: { ok: true } }) },
  ] }) };
  const server = await startServer({ dataDir, port: 0, modules: [registerKeeper, phone], refreshInBackground: false });
  t.after(() => server.close());
  const browser = createBrowser(server.port);
  const agentKey = await approveAgent(dataDir);
  const ask = async (token, pathname, body) => {
    const answer = await raw(server.port, {
      method: body ? 'POST' : 'GET', pathname, body: body && JSON.stringify(body),
      headers: { [SERVER_API.tokenHeader]: token, [AGENT_HEADER]: agentKey, ...(browser.cookie ? { Cookie: browser.cookie } : {}), ...(body ? { Origin: `http://127.0.0.1:${server.port}`, 'Content-Type': 'application/json' } : {}) },
    });
    return answer.status;
  };
  const key = (await crypto.subtle.exportKey('spki', (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])).publicKey));
  const publicKey = Buffer.from(key).toString('base64');

  // What the MCP server and the commands in a terminal get.
  const { token: program } = await readRunningServer(dataDir);
  assert.equal(await ask(program, SERVER_API.items), 200);
  assert.equal(await ask(program, REMEMBER_API.remember, { publicKey }), 403);
  assert.equal(await ask(program, REMEMBER_API.forget, {}), 403);
  assert.equal(await ask(program, REMEMBER_API.status), 403);
  assert.equal(await ask(program, '/api/phone/code', {}), 403, 'the code holds the key');

  const token = await openServerSession({ launchCode: codeOf(server), fetchFn: browser.fetchFn });
  assert.equal(await ask(token, '/api/phone/code', {}), 200);
  await rememberBrowser({ call: createServerAdapter({ token, fetchFn: browser.fetchFn }).callSession, keys: browser.keys });
  const resumed = await browser.resume();
  assert.equal(await ask(resumed, SERVER_API.items), 200);
  assert.equal(await ask(resumed, '/api/phone/status'), 200);
  assert.equal(await ask(resumed, REMEMBER_API.status), 200);
  assert.equal(await ask(resumed, '/api/phone/code', {}), 409);
  assert.equal(await ask(resumed, REMEMBER_API.remember, { publicKey }), 409, 'nor make itself last longer');
  assert.equal(await ask('', '/api/phone/code', {}), 403, 'the cookie alone does nothing');
});

test('a stolen cookie, a repeated answer, another port and other sites get nothing', async (t) => {
  const dataDir = await tempDir(t);
  const server = await serve(t, dataDir);
  const { port } = server;
  const origin = `http://127.0.0.1:${port}`;
  const browser = createBrowser(port);
  const token = await openServerSession({ launchCode: codeOf(server), fetchFn: browser.fetchFn });
  const adapter = createServerAdapter({ token, fetchFn: browser.fetchFn });
  await rememberBrowser({ call: adapter.callSession, keys: browser.keys });
  const { cookie } = browser;
  const post = (pathname, body, headers = {}) =>
    raw(port, { method: 'POST', pathname, body: JSON.stringify(body), headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', ...headers } });
  const ask = async () => JSON.parse((await post(REMEMBER_API.challenge, {})).text).challenge;
  const sign = async (key, text) => Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(text))).toString('base64');
  const key = await browser.keys.get();

  // The cookie without the key.
  const thief = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])).privateKey;
  let challenge = await ask();
  assert.equal((await post(REMEMBER_API.resume, { challenge, signature: await sign(thief, signedText(origin, challenge)) })).status, 403);
  assert.equal((await post(REMEMBER_API.resume, { challenge, signature: await sign(key, signedText(origin, challenge)) })).status, 403, 'a question is used up, also by a wrong answer');
  for (const bad of [{}, { challenge: 5, signature: 5 }, { challenge: await ask(), signature: '' }, null]) assert.equal((await post(REMEMBER_API.resume, bad)).status, 403);

  // An answer that was made for another port, and the key without the cookie.
  challenge = await ask();
  assert.equal((await post(REMEMBER_API.resume, { challenge, signature: await sign(key, signedText('http://127.0.0.1:9', challenge)) })).status, 403);
  assert.equal((await post(REMEMBER_API.challenge, {}, { Cookie: '' })).status, 403);

  // A good answer works once.
  challenge = await ask();
  const good = { challenge, signature: await sign(key, signedText(origin, challenge)) };
  const answer = await post(REMEMBER_API.resume, good);
  assert.equal(answer.status, 200);
  assert.equal(JSON.parse(answer.text).ok, true);
  assert.equal((await post(REMEMBER_API.resume, good)).status, 403);

  // Other sites, other ports and DNS rebinding.
  for (const headers of [
    { Origin: 'https://evil.example' }, { Origin: 'http://127.0.0.1:3000' }, { Origin: `http://localhost:${port}` }, { Origin: 'null' },
    { Host: `evil.example:${port}`, Origin: `http://evil.example:${port}` }, { Host: `localhost:${port}` }, { 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Mode': 'navigate' },
  ]) {
    for (const pathname of [REMEMBER_API.challenge, REMEMBER_API.resume]) assert.equal((await post(pathname, good, headers)).status, 403, JSON.stringify(headers));
  }
  assert.equal((await raw(port, { method: 'POST', pathname: REMEMBER_API.challenge, headers: { Cookie: cookie } })).status, 403, 'a program without Origin');

  // The cookie alone opens nothing else, and choosing or forgetting needs this run's token.
  assert.equal((await raw(port, { pathname: SERVER_API.items, headers: { Cookie: cookie } })).status, 403);
  for (const pathname of [REMEMBER_API.remember, REMEMBER_API.forget]) assert.equal((await post(pathname, {})).status, 403);
  assert.equal((await raw(port, { pathname: REMEMBER_API.status, headers: { Cookie: cookie } })).status, 403);

  // The server on another port, as when a program has taken the usual one.
  await server.close();
  const moved = await serve(t, dataDir);
  if (moved.port !== port) {
    const there = await raw(moved.port, { method: 'POST', pathname: REMEMBER_API.challenge, body: '{}', headers: { Origin: `http://127.0.0.1:${moved.port}`, Cookie: `${cookie}; ${cookie.replace(String(port), String(moved.port))}` } });
    assert.equal(there.status, 403);
  }
});

test('remembering ends after 30 days, is limited to ten browsers, and questions expire', async (t) => {
  const clock = { at: Date.UTC(2026, 11, 13) };
  const dataDir = await tempDir(t);
  const open = () => openRememberedBrowsers({ dataDir, now: () => clock.at });
  let remembered = await open();
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const spki = Buffer.from(await crypto.subtle.exportKey('spki', publicKey)).toString('base64');
  const origin = 'http://127.0.0.1:4187';
  const answer = async (challenge) => Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, Buffer.from(signedText(origin, challenge)))).toString('base64');
  const add = async () => (await remembered.remember({ publicKey: spki, port: 4187 })).split(';')[0];
  const first = await add();
  const me = { cookie: first, port: 4187 };

  let challenge = remembered.challenge(me);
  clock.at += 61_000;
  assert.equal(remembered.resume({ ...me, origin, challenge, signature: await answer(challenge) }), false);
  // A cookie with the same name from another port must not lock the browser out.
  const tossed = { ...me, cookie: `counterphase_browser_4187=planted; ${first}` };
  challenge = remembered.challenge(tossed);
  assert.equal(remembered.resume({ ...tossed, origin, challenge, signature: await answer(challenge) }), true);
  clock.at += 29 * DAY;
  remembered = await open();
  assert.ok(remembered.challenge(me), 'kept after a restart');
  clock.at += DAY;
  assert.equal(remembered.challenge(me), null, 'use does not extend it');

  const cookies = [];
  for (let i = 0; i < 11; i += 1) cookies.push(await add());
  assert.equal(remembered.status({ port: 4187 }).count, 10);
  assert.equal(remembered.challenge({ cookie: cookies[0], port: 4187 }), null);
  assert.ok(remembered.challenge({ cookie: cookies[10], port: 4187 }));
  for (const bad of [undefined, 'x', '', {}]) await assert.rejects(remembered.remember({ publicKey: bad, port: 4187 }), { code: 'invalid_request' });
});

test('a service worker left by another program is told to remove itself, and the choice is explained', async (t) => {
  const server = await serve(t, await tempDir(t));
  const answer = await raw(server.port, { pathname: '/left-behind.js', headers: { 'Service-Worker': 'script' } });
  assert.match(answer.text, /registration\.unregister/);
  assert.match(answer.headers['content-type'], /javascript/);
  const off = renderBrowserStatus({ count: 0, isRemembered: false, days: 30 });
  assert.match(off, /not remembered/);
  assert.match(off, /computer that nobody else has an account on/);
  assert.ok(!off.includes('browser-forget') && renderBrowserStatus({ count: 2, isRemembered: true, days: 30 }).includes('browser-forget'));
});
