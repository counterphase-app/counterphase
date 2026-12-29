import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import {
  buildLiveIndexHtml,
  EXIT_READER_UNAVAILABLE,
  fetchUpstreamSnapshot,
  formatLaunchCheckFailure,
  isWsl,
  launchLiveReaderServer,
  LIVE_MODE_MODULE_PATH,
  LOCAL_READER_FORMAT,
  LocalReaderError,
  LOOPBACK_IP,
  MAX_CREDENTIALS_BYTES,
  openLiveReaderUrl,
  parseLiveCliArgs,
  parseLocalReaderCredentials,
  readCredentialsFromStdin,
  WSL_CMD_PATH,
} from '../live-reader.mjs';
import { createStaticServer } from '../serve.mjs';
import { createDemoAdapter } from '../src/adapter/demoAdapter.js';
import {
  consumeTabCapability,
  createLiveReaderAdapter,
  createLiveRefreshController,
  LIVE_CAPABILITY_HEADER,
  LIVE_DISCONNECT_PATH,
  LIVE_REFRESH_INTERVAL_MS,
  LIVE_SNAPSHOT_PATH,
} from '../src/adapter/liveReaderAdapter.js';
import { LIVE_DEFAULT_SECTION_IDS } from '../src/state/customization.js';
import { LIVE_READER_MODE } from '../src/state/liveReaderMode.js';
import { createStore } from '../src/state/store.js';
import { handleKeydown } from '../src/ui/keyboard.js';
import { renderAppHtml } from '../src/ui/render.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const LIVE_CLI_PATH = path.join(WEB_ROOT, 'live-reader.mjs');

function makeSyntheticSnapshot(version = 1) {
  return {
    format: 'counterphase-snapshot-1',
    schema: 1,
    exportedAt: 1796400000000 + version * 60_000,
    source: 'Synthetic Mac Studio',
    brief: {
      composed: 1796400000000 + version * 60_000,
      device: 'mac-synth-1',
      greeting: `Good morning, Alex (refresh ${version})`,
      mail: [
        {
          id: 'mail-harbour-1',
          from: 'Clara Lind',
          subject: `Harbour ferry schedule update v${version}`,
          line: 'Morning crossing moved to 08:25 due to tide.',
          why: 'Needs a reply before 08:00',
          excerpt: `Synthetic ferry schedule details for refresh ${version}.`,
          received: 1796399000000,
          needsReply: true,
          unread: true,
          place: 'needsYou',
        },
        {
          id: 'mail-design-2',
          from: 'Samir Patel',
          subject: 'Coastal typography proofs',
          line: 'Updated specimen sheets for the harbour signage project.',
          excerpt: 'Synthetic coastal design notes ready for review.',
          received: 1796398000000,
          needsReply: false,
          unread: false,
          place: 'worthReading',
        },
      ],
      events: [
        {
          id: 'evt-walk-1',
          title: 'Harbour walk with Jo',
          start: 1796403600000,
          end: 1796407200000,
          location: 'North Pier',
        },
      ],
    },
    reading: {
      composed: 1796400000000 + version * 60_000,
      items: [
        {
          id: 'read-quiet-1',
          shelf: 'readingList',
          kind: 'article',
          source: 'Calm Craft Journal',
          author: 'Nadia Okafor',
          title: 'Designing quiet local software',
          gist: 'Why coastal calm and local-first boundaries reduce digital fatigue.',
          text: 'Synthetic article body about quiet software and clear boundaries.',
          url: 'https://example.org/quiet-local-software',
          minutes: 6,
          saved: 1796397000000,
        },
      ],
    },
  };
}

function createSpyStorage() {
  const map = new Map();
  let reads = 0;
  let writes = 0;
  return {
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    getItem(k) {
      reads += 1;
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      writes += 1;
      map.set(k, String(v));
    },
    removeItem(k) {
      writes += 1;
      map.delete(k);
    },
  };
}

function rawHttpRequest({ port, reqPath, method = 'GET', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: LOOPBACK_IP,
        port,
        path: reqPath,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (body !== null) {
      req.write(body);
    }
    req.end();
  });
}

/**
 * Start a synthetic Mac local-reader stub server on 127.0.0.1:0.
 */
async function startSyntheticMacStub({ token, handler } = {}) {
  const expectedToken = token || crypto.randomBytes(32).toString('base64url');
  let mode = 'ok'; // 'ok' | 'expired' | 'redirect' | 'oversized' | 'slow' | 'secret' | 'stopped'
  let snapshotVersion = 1;
  let customSnapshot = null;
  const seenRequests = [];

  const server = http.createServer((req, res) => {
    seenRequests.push({
      method: req.method,
      url: req.url,
      headers: { ...req.headers },
    });

    if (typeof handler === 'function') {
      handler(req, res);
      return;
    }

    if (req.url !== '/v1/snapshot' || req.method !== 'GET') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }

    if (mode === 'redirect') {
      res.writeHead(302, { Location: 'http://127.0.0.1:9/elsewhere' });
      res.end();
      return;
    }

    if (mode === 'slow') {
      // Intentionally stall until client timeout aborts socket.
      return;
    }

    if (mode === 'expired' || req.headers.authorization !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    if (mode === 'stopped') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'stopped' }));
      return;
    }

    if (mode === 'oversized') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ format: 'counterphase-snapshot-1', schema: 1, pad: 'x'.repeat(20_000) }));
      return;
    }

    if (mode === 'secret') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          format: 'counterphase-snapshot-1',
          schema: 1,
          api_key: 'must-be-rejected',
          brief: { composed: 1796400000000, greeting: 'Hi', mail: [] },
        }),
      );
      return;
    }

    const payload = customSnapshot || makeSyntheticSnapshot(snapshotVersion);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(payload));
  });

  await new Promise((resolve) => server.listen(0, LOOPBACK_IP, resolve));
  const { port } = server.address();

  return {
    port,
    token: expectedToken,
    seenRequests,
    setMode(nextMode) {
      mode = nextMode;
    },
    setSnapshotVersion(v) {
      snapshotVersion = v;
      customSnapshot = null;
    },
    setCustomSnapshot(snap) {
      customSnapshot = snap;
    },
    close() {
      return new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}

test('CLI arg parser and bounded stdin credentials parser strictly validate input and never leak tokens', async () => {
  assert.deepEqual(parseLiveCliArgs([]), { openBrowser: true, help: false });
  assert.deepEqual(parseLiveCliArgs(['--no-open']), { openBrowser: false, help: false });
  assert.deepEqual(parseLiveCliArgs(['--help']), { openBrowser: true, help: true });

  // Disallowed flags (including accidental --token) are rejected WITHOUT echoing the secret value
  const secretProbe = 'SuperSecretTokenValue_1234567890';
  for (const badArgs of [
    ['--token', secretProbe],
    [`--token=${secretProbe}`],
    ['--port', '4173'],
    ['--host', '0.0.0.0'],
    ['--file', 'creds.json'],
    [secretProbe],
  ]) {
    assert.throws(
      () => parseLiveCliArgs(badArgs),
      (err) => err instanceof LocalReaderError && !err.message.includes(secretProbe),
    );
  }

  // Valid credentials with trailing newline (as produced by pbpaste)
  const validToken = crypto.randomBytes(32).toString('base64url');
  const parsed = parseLocalReaderCredentials(
    `${JSON.stringify({ format: LOCAL_READER_FORMAT, port: 51234, token: validToken })}\n`,
  );
  assert.deepEqual(parsed, {
    format: LOCAL_READER_FORMAT,
    port: 51234,
    token: validToken,
  });

  // Reject wrong format, unknown keys, pollution keys, invalid ports, padded or malformed tokens
  const badTokenWithPad = `${validToken.slice(0, 22)}==`;
  const invalidPayloads = [
    '',
    'not-json',
    '[]',
    JSON.stringify({ format: 'other-format', port: 51234, token: validToken }),
    JSON.stringify({ format: LOCAL_READER_FORMAT, port: 0, token: validToken }),
    JSON.stringify({ format: LOCAL_READER_FORMAT, port: 65536, token: validToken }),
    JSON.stringify({ format: LOCAL_READER_FORMAT, port: '51234', token: validToken }),
    JSON.stringify({ format: LOCAL_READER_FORMAT, port: 51234.5, token: validToken }),
    JSON.stringify({ format: LOCAL_READER_FORMAT, port: 51234, token: badTokenWithPad }),
    JSON.stringify({ format: LOCAL_READER_FORMAT, port: 51234, token: 'short' }),
    JSON.stringify({ format: LOCAL_READER_FORMAT, port: 51234, token: 'has+plus/slash' }),
    JSON.stringify({ format: LOCAL_READER_FORMAT, port: 51234, token: validToken, extra: true }),
    `{"format":"${LOCAL_READER_FORMAT}","port":51234,"token":"${validToken}","__proto__":{}}`,
  ];

  for (const raw of invalidPayloads) {
    assert.throws(
      () => parseLocalReaderCredentials(raw),
      (err) =>
        err instanceof LocalReaderError &&
        !err.message.includes(validToken) &&
        !err.message.includes(badTokenWithPad),
    );
  }

  // Stdin refuses TTY and enforces bounded size
  const ttyStdin = Readable.from([]);
  ttyStdin.isTTY = true;
  await assert.rejects(
    () => readCredentialsFromStdin(ttyStdin),
    (err) => err instanceof LocalReaderError && err.code === 'tty_stdin',
  );

  const oversizedStdin = Readable.from([Buffer.alloc(MAX_CREDENTIALS_BYTES + 128, 'a')]);
  oversizedStdin.isTTY = false;
  await assert.rejects(
    () => readCredentialsFromStdin(oversizedStdin),
    (err) => err instanceof LocalReaderError && err.code === 'credentials_too_large',
  );

  const okStdin = Readable.from([
    Buffer.from(JSON.stringify({ format: LOCAL_READER_FORMAT, port: 55555, token: validToken })),
  ]);
  okStdin.isTTY = false;
  const fromStdin = await readCredentialsFromStdin(okStdin);
  assert.equal(fromStdin.port, 55555);
  assert.equal(fromStdin.token, validToken);

  // openLiveReaderUrl accepts ONLY 127.0.0.1 with #cap=... fragment and spawns without shell
  assert.throws(() => openLiveReaderUrl('https://example.org/#cap=abcdefghijklmnop'), /Refused/i);
  assert.throws(() => openLiveReaderUrl('http://127.0.0.1:4173/'), /Refused/i);
  assert.throws(() => openLiveReaderUrl('http://127.0.0.1:4173/?cap=abcdefghijklmnop'), /Refused/i);

  const spawned = [];
  const fakeSpawn = (cmd, args, opts) => {
    spawned.push({ cmd, args, opts });
    const emitter = new EventEmitter();
    emitter.unref = () => {};
    queueMicrotask(() => emitter.emit('spawn'));
    return emitter;
  };
  const cap = crypto.randomBytes(32).toString('base64url');
  const openRes = await openLiveReaderUrl(`http://127.0.0.1:54321/#cap=${cap}`, {
    platform: 'darwin',
    spawnFn: fakeSpawn,
  });
  assert.equal(openRes.ok, true);
  assert.equal(spawned[0].cmd, 'open');
  assert.deepEqual(spawned[0].args, [`http://127.0.0.1:54321/#cap=${cap}`]);
  assert.equal(spawned[0].opts.shell, undefined);
});

test('fetchUpstreamSnapshot sends Bearer auth with no Origin, refuses redirects/oversized/timeout/secret payloads', async () => {
  const stub = await startSyntheticMacStub();
  try {
    // Normal fetch
    const ok = await fetchUpstreamSnapshot({ port: stub.port, token: stub.token });
    assert.ok(ok.byteLength > 0);
    assert.equal(stub.seenRequests.length, 1);
    assert.equal(stub.seenRequests[0].url, '/v1/snapshot');
    assert.equal(stub.seenRequests[0].headers.authorization, `Bearer ${stub.token}`);
    assert.equal(stub.seenRequests[0].headers.origin, undefined);
    assert.equal(stub.seenRequests[0].headers.cookie, undefined);

    // Refuses 3xx redirects without following
    stub.setMode('redirect');
    await assert.rejects(
      () => fetchUpstreamSnapshot({ port: stub.port, token: stub.token }),
      (err) => err instanceof LocalReaderError && err.code === 'upstream_redirect',
    );

    // Enforces size cap
    stub.setMode('oversized');
    await assert.rejects(
      () => fetchUpstreamSnapshot({ port: stub.port, token: stub.token, maxBytes: 2048 }),
      (err) => err instanceof LocalReaderError && err.code === 'snapshot_too_large',
    );

    // Enforces timeout
    stub.setMode('slow');
    await assert.rejects(
      () => fetchUpstreamSnapshot({ port: stub.port, token: stub.token, timeoutMs: 80 }),
      (err) => err instanceof LocalReaderError && err.code === 'upstream_timeout',
    );

    // Rejects secret-bearing upstream payload via snapshot validator
    stub.setMode('secret');
    await assert.rejects(
      () => fetchUpstreamSnapshot({ port: stub.port, token: stub.token }),
      (err) => err instanceof LocalReaderError && err.code === 'invalid_snapshot',
    );

    // Maps 401 -> access_lost
    stub.setMode('expired');
    await assert.rejects(
      () => fetchUpstreamSnapshot({ port: stub.port, token: stub.token }),
      (err) => err instanceof LocalReaderError && err.code === 'access_lost',
    );
  } finally {
    await stub.close();
  }

  // Stopped upstream -> upstream_stopped
  await assert.rejects(
    () => fetchUpstreamSnapshot({ port: stub.port, token: stub.token }),
    (err) => err instanceof LocalReaderError && err.code === 'upstream_stopped',
  );
});

test('live reader server enforces fresh ephemeral port, live-only CSP (demo untouched), strict Host/Origin, no CORS/cache, and independent tab capability', async () => {
  const demoIndexOnDisk = await fs.readFile(path.join(WEB_ROOT, 'index.html'), 'utf8');
  assert.match(demoIndexOnDisk, /connect-src 'none'/);
  assert.equal(LIVE_READER_MODE.enabled, false);

  // Confirm plain demo server still keeps connect-src 'none' unchanged
  const demoServer = createStaticServer(WEB_ROOT);
  await new Promise((resolve) => demoServer.listen(0, LOOPBACK_IP, resolve));
  try {
    const demoRes = await rawHttpRequest({
      port: demoServer.address().port,
      reqPath: '/',
      headers: { Host: `127.0.0.1:${demoServer.address().port}` },
    });
    assert.equal(demoRes.status, 200);
    assert.match(demoRes.body, /connect-src 'none'/);
  } finally {
    await new Promise((resolve) => demoServer.close(resolve));
  }

  const stub = await startSyntheticMacStub();
  const running = await launchLiveReaderServer({
    credentials: { format: LOCAL_READER_FORMAT, port: stub.port, token: stub.token },
    rootDir: WEB_ROOT,
  });

  try {
    const hostHeader = `127.0.0.1:${running.port}`;
    const originHeader = `http://${hostHeader}`;

    assert.equal(running.host, LOOPBACK_IP);
    assert.ok(running.port > 0 && running.port !== 4173 && running.port !== stub.port);
    assert.notEqual(running.tabCapability, stub.token);
    assert.equal(running.openUrl, `http://127.0.0.1:${running.port}/#cap=${running.tabCapability}`);

    // Live index.html rewrites ONLY connect-src 'self' in memory while disk remains connect-src 'none'
    const indexRes = await rawHttpRequest({
      port: running.port,
      reqPath: '/',
      headers: { Host: hostHeader },
    });
    assert.equal(indexRes.status, 200);
    assert.match(indexRes.body, /connect-src 'self'/);
    assert.doesNotMatch(indexRes.body, /connect-src 'none'/);
    assert.match(indexRes.headers['content-security-policy'], /connect-src 'self'/);
    assert.match(indexRes.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.match(indexRes.headers['cache-control'], /no-store/);
    assert.equal(indexRes.headers['x-frame-options'], 'DENY');
    assert.equal(indexRes.headers['referrer-policy'], 'no-referrer');
    assert.equal(indexRes.headers['cross-origin-resource-policy'], 'same-origin');
    assert.equal(indexRes.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(indexRes.headers['access-control-allow-origin'], undefined);
    assert.equal(indexRes.body.includes(stub.token), false);
    assert.equal(indexRes.body.includes(running.tabCapability), false);
    assert.equal(await fs.readFile(path.join(WEB_ROOT, 'index.html'), 'utf8'), demoIndexOnDisk);

    // Live mode module exposes NO token, NO upstream port, and NO tab capability
    const modeRes = await rawHttpRequest({
      port: running.port,
      reqPath: LIVE_MODE_MODULE_PATH,
      headers: { Host: hostHeader, 'Sec-Fetch-Site': 'same-origin' },
    });
    assert.equal(modeRes.status, 200);
    assert.match(modeRes.headers['cache-control'], /no-store/);
    assert.match(modeRes.body, /"enabled":true/);
    assert.equal(modeRes.body.includes(stub.token), false);
    assert.equal(modeRes.body.includes(running.tabCapability), false);
    assert.equal(modeRes.body.includes(String(stub.port)), false);

    // Strict Host enforcement (rejects DNS rebinding, localhost alias, wrong port)
    for (const badHost of ['evil.example.org', `localhost:${running.port}`, '127.0.0.1:4173', `[::1]:${running.port}`]) {
      const res = await rawHttpRequest({
        port: running.port,
        reqPath: '/',
        headers: { Host: badHost },
      });
      assert.equal(res.status, 403, `Expected 403 for Host ${badHost}`);
    }

    // No CORS: OPTIONS refused without Access-Control-* headers
    const optRes = await rawHttpRequest({
      port: running.port,
      reqPath: LIVE_SNAPSHOT_PATH,
      method: 'OPTIONS',
      headers: { Host: hostHeader, Origin: 'https://evil.example.org' },
    });
    assert.equal(optRes.status, 403);
    assert.equal(optRes.headers['access-control-allow-origin'], undefined);

    const sameOriginOptRes = await rawHttpRequest({
      port: running.port,
      reqPath: LIVE_SNAPSHOT_PATH,
      method: 'OPTIONS',
      headers: { Host: hostHeader, Origin: originHeader },
    });
    assert.equal(sameOriginOptRes.status, 405);
    assert.equal(sameOriginOptRes.headers['access-control-allow-origin'], undefined);

    // Reject missing/wrong tab capability, or trying to use the upstream Mac token as capability
    for (const headers of [
      { Host: hostHeader, 'Sec-Fetch-Site': 'same-origin' },
      { Host: hostHeader, 'Sec-Fetch-Site': 'same-origin', [LIVE_CAPABILITY_HEADER]: 'wrong-capability-value-123456' },
      { Host: hostHeader, 'Sec-Fetch-Site': 'same-origin', [LIVE_CAPABILITY_HEADER]: stub.token },
      { Host: hostHeader, Origin: 'https://evil.example.org', [LIVE_CAPABILITY_HEADER]: running.tabCapability },
      { Host: hostHeader, Origin: 'null', [LIVE_CAPABILITY_HEADER]: running.tabCapability },
      { Host: hostHeader, 'Sec-Fetch-Site': 'cross-site', [LIVE_CAPABILITY_HEADER]: running.tabCapability },
      { Host: hostHeader, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate', [LIVE_CAPABILITY_HEADER]: running.tabCapability },
      { Host: hostHeader, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'no-cors', [LIVE_CAPABILITY_HEADER]: running.tabCapability },
    ]) {
      const res = await rawHttpRequest({
        port: running.port,
        reqPath: LIVE_SNAPSHOT_PATH,
        headers,
      });
      assert.equal(res.status, 403);
    }

    // Valid authenticated same-origin snapshot fetch succeeds and never leaks token
    const snapRes = await rawHttpRequest({
      port: running.port,
      reqPath: LIVE_SNAPSHOT_PATH,
      headers: {
        Host: hostHeader,
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Mode': 'cors',
        [LIVE_CAPABILITY_HEADER]: running.tabCapability,
      },
    });
    assert.equal(snapRes.status, 200);
    assert.match(snapRes.headers['cache-control'], /no-store/);
    assert.equal(snapRes.headers['access-control-allow-origin'], undefined);
    assert.equal(snapRes.body.includes(stub.token), false);
    const snapJson = JSON.parse(snapRes.body);
    assert.equal(snapJson.brief.greeting, 'Good morning, Alex (refresh 1)');

    // Disallowed non-UI files are blocked
    for (const blocked of ['/live-reader.mjs', '/serve.mjs', '/propose-layout.mjs', '/README.md', '/customization/example.json', '/../PROJECT.md', '/.env']) {
      const res = await rawHttpRequest({
        port: running.port,
        reqPath: blocked,
        headers: { Host: hostHeader },
      });
      assert.ok(res.status === 403 || res.status === 404, `Expected 403/404 for ${blocked}, got ${res.status}`);
    }

    // Disconnect requires exact Origin + capability and wipes upstream token from bridge memory
    const badDisc = await rawHttpRequest({
      port: running.port,
      reqPath: LIVE_DISCONNECT_PATH,
      method: 'POST',
      headers: { Host: hostHeader, [LIVE_CAPABILITY_HEADER]: running.tabCapability },
    });
    assert.equal(badDisc.status, 403);
    assert.equal(running.hasUpstreamToken(), true);

    const okDisc = await rawHttpRequest({
      port: running.port,
      reqPath: LIVE_DISCONNECT_PATH,
      method: 'POST',
      headers: {
        Host: hostHeader,
        Origin: originHeader,
        'Sec-Fetch-Site': 'same-origin',
        [LIVE_CAPABILITY_HEADER]: running.tabCapability,
      },
    });
    assert.equal(okDisc.status, 200);
    assert.equal(running.hasUpstreamToken(), false);
    assert.equal(running.isActive(), false);

    // Subsequent snapshot fetch returns 410 and never contacts upstream
    const beforeCount = stub.seenRequests.length;
    const afterDisc = await rawHttpRequest({
      port: running.port,
      reqPath: LIVE_SNAPSHOT_PATH,
      headers: {
        Host: hostHeader,
        'Sec-Fetch-Site': 'same-origin',
        [LIVE_CAPABILITY_HEADER]: running.tabCapability,
      },
    });
    assert.equal(afterDisc.status, 410);
    assert.equal(stub.seenRequests.length, beforeCount);
  } finally {
    await running.close();
    await stub.close();
  }
});

test('browser live reader clears URL fragment, writes zero storage, preserves selection/filter/topics across refreshes, and clears memory on expiry/stop/disconnect', async () => {
  // 1. URL fragment capability is extracted and immediately cleared via history.replaceState
  const capValue = crypto.randomBytes(32).toString('base64url');
  const replaced = [];
  const fakeLoc = { pathname: '/', search: '', hash: `#cap=${capValue}` };
  const fakeHist = {
    replaceState(stateObj, title, url) {
      replaced.push({ stateObj, title, url });
      fakeLoc.hash = '';
    },
  };
  assert.equal(consumeTabCapability(fakeLoc, fakeHist), capValue);
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].url, '/');
  assert.equal(fakeLoc.hash, '');

  // Second load (e.g. reload with empty hash) yields null capability
  assert.equal(consumeTabCapability(fakeLoc, fakeHist), null);

  // 2. End-to-end browser adapter + store against real live bridge + synthetic Mac stub
  const stub = await startSyntheticMacStub();
  const running = await launchLiveReaderServer({
    credentials: { format: LOCAL_READER_FORMAT, port: stub.port, token: stub.token },
    rootDir: WEB_ROOT,
  });

  const makeBridgeFetch = () => {
    return async (reqPath, init = {}) => {
      const headers = {
        Host: `127.0.0.1:${running.port}`,
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Mode': 'cors',
        ...(init.headers || {}),
      };
      if ((init.method || 'GET').toUpperCase() === 'POST') {
        headers.Origin = `http://127.0.0.1:${running.port}`;
      }
      const res = await rawHttpRequest({
        port: running.port,
        reqPath,
        method: init.method || 'GET',
        headers,
      });
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        async text() {
          return res.body;
        },
      };
    };
  };

  try {
    const themeSpy = createSpyStorage();
    const interestSpy = createSpyStorage();
    const customSpy = createSpyStorage();
    const sessionSpy = createSpyStorage();

    const adapter = createLiveReaderAdapter({
      initialCapability: running.tabCapability,
      fetchFn: makeBridgeFetch(),
    });
    const store = createStore(adapter, {
      themeStorage: themeSpy,
      interestStorage: interestSpy,
      customizationStorage: customSpy,
      proposalSessionStorage: sessionSpy,
    });

    await store.init();
    let state = store.getState();
    assert.equal(state.isLiveMode, true);
    assert.equal(state.isReadOnly, true);
    assert.equal(state.live.status, 'connected');
    assert.equal(state.greeting, 'Good morning, Alex (refresh 1)');
    assert.equal(state.items.length, 4);

    // Zero browser storage reads or writes on load
    assert.equal(themeSpy.reads, 0);
    assert.equal(themeSpy.writes, 0);
    assert.equal(interestSpy.reads, 0);
    assert.equal(interestSpy.writes, 0);
    assert.equal(customSpy.reads, 0);
    assert.equal(customSpy.writes, 0);
    assert.equal(sessionSpy.reads, 0);
    assert.equal(sessionSpy.writes, 0);

    // Render live UI: shows Live banner/chip/Refresh/Disconnect/Customise layout, only Today/Mail/Reading, no demo triage/Reset/Import
    assert.deepEqual(state.visibleSectionIds, [...LIVE_DEFAULT_SECTION_IDS]);
    const liveHtml = renderAppHtml(state);
    assert.match(liveHtml, /Live from Mac · Read-only in memory/);
    assert.match(liveHtml, /Refreshes every 60s when visible/);
    assert.match(liveHtml, /data-action="live-refresh"/);
    assert.match(liveHtml, /data-action="live-disconnect"/);
    assert.match(liveHtml, /data-section="settings"/);
    assert.doesNotMatch(liveHtml, /data-section="podcast"/);
    assert.doesNotMatch(liveHtml, /data-section="note"/);
    assert.doesNotMatch(liveHtml, /data-section="saved"/);
    assert.doesNotMatch(liveHtml, /data-action="reset-demo"/);
    assert.doesNotMatch(liveHtml, /data-action="trigger-import"/);

    // Set section, status filter, search query, selection, session-only theme, and session-only topic
    store.setTheme('mocha');
    store.addInterest('coastal');
    store.setSection('mail');
    store.setStatusFilter('all');
    store.selectItem('mail:mail-design-2');
    store.setQuery('coastal');

    state = store.getState();
    assert.equal(state.theme, 'mocha');
    assert.deepEqual(state.interests, ['coastal']);
    assert.equal(state.section, 'mail');
    assert.equal(state.statusFilter, 'all');
    assert.equal(state.query, 'coastal');
    assert.equal(state.selectedId, 'mail:mail-design-2');

    // Demo write verbs remain strictly blocked in live mode
    store.toggleDone('mail:mail-design-2');
    assert.equal(store.getState().items.find((i) => i.id === 'mail:mail-design-2')?.status, 'active');

    // Refresh with updated snapshot v2: preserves selection, section, filter, query, theme, and session topics!
    stub.setSnapshotVersion(2);
    const refreshRes = await store.refreshLiveSnapshot();
    assert.equal(refreshRes.ok, true);

    state = store.getState();
    assert.equal(state.live.status, 'connected');
    assert.equal(state.greeting, 'Good morning, Alex (refresh 2)');
    assert.equal(state.section, 'mail');
    assert.equal(state.statusFilter, 'all');
    assert.equal(state.query, 'coastal');
    assert.equal(state.selectedId, 'mail:mail-design-2');
    assert.equal(state.theme, 'mocha');
    assert.deepEqual(state.interests, ['coastal']);

    // Still zero browser storage touches after theme, interests, and refresh
    assert.equal(themeSpy.writes, 0);
    assert.equal(interestSpy.writes, 0);
    assert.equal(customSpy.writes, 0);
    assert.equal(sessionSpy.writes, 0);

    // Access loss (upstream 401): clears bridge token, browser items, topics, query, capability, and renders clear disconnect UX
    stub.setMode('expired');
    const expiredRes = await store.refreshLiveSnapshot();
    assert.equal(expiredRes.ok, false);
    assert.equal(expiredRes.reason, 'access_lost');
    assert.equal(running.hasUpstreamToken(), false);
    assert.equal(adapter.hasCapability(), false);

    state = store.getState();
    assert.equal(state.live.status, 'disconnected');
    assert.equal(state.live.disconnectReason, 'access_lost');
    assert.deepEqual(state.items, []);
    assert.equal(state.greeting, '');
    assert.equal(state.atAGlance, '');
    assert.equal(state.selectedId, null);
    assert.equal(state.query, '');
    assert.deepEqual(state.interests, []);
    assert.equal(state.theme, 'computer');
    assert.deepEqual(state.visibleSectionIds, [...LIVE_DEFAULT_SECTION_IDS]);
    assert.equal(state.canCustomizeLayout, false);

    const discHtml = renderAppHtml(state);
    assert.match(discHtml, /Live reader access ended/);
    assert.match(discHtml, /All snapshot data has been cleared from browser memory/);
    assert.match(discHtml, /pbpaste \| node web\/live-reader\.mjs/);
    assert.doesNotMatch(discHtml, /data-action="toggle-customization"/);
    assert.doesNotMatch(discHtml, /Coastal typography proofs/);
    assert.doesNotMatch(discHtml, /Harbour ferry schedule/);
  } finally {
    await running.close();
    await stub.close();
  }

  // 3. Missing capability (e.g. reload after fragment cleared) shows clear disconnect UX with zero fetches
  let fetchCalled = 0;
  const noCapAdapter = createLiveReaderAdapter({
    initialCapability: null,
    fetchFn: async () => {
      fetchCalled += 1;
      throw new Error('must not fetch');
    },
  });
  const noCapStore = createStore(noCapAdapter, {
    themeStorage: createSpyStorage(),
    interestStorage: createSpyStorage(),
    customizationStorage: createSpyStorage(),
    proposalSessionStorage: createSpyStorage(),
  });
  await noCapStore.init();
  assert.equal(fetchCalled, 0);
  assert.equal(noCapStore.getState().live.status, 'disconnected');
  assert.equal(noCapStore.getState().live.disconnectReason, 'missing_capability');

  // 4. Stale in-flight refresh resolving AFTER user Disconnect never repopulates cleared memory
  let resolveSlowFetch;
  let loadCount = 0;
  const raceAdapter = {
    getInfo() {
      return {
        id: 'local-live-reader',
        mode: 'live',
        isLive: true,
        readOnly: true,
        label: 'Live from Mac · read-only',
        detail: 'Synthetic live adapter',
      };
    },
    clearCapability() {},
    async disconnect() {
      return true;
    },
    async saveItems() {},
    async reset() {
      return this.load();
    },
    async load() {
      loadCount += 1;
      if (loadCount === 1) {
        return {
          info: this.getInfo(),
          greeting: 'Initial live greeting',
          briefDateLabel: 'Live',
          atAGlance: 'Live',
          items: [
            {
              id: 'mail:1',
              kind: 'mail',
              sourceLabel: 'Mail',
              author: 'Alex',
              avatarInitials: 'AL',
              avatarTone: 'amber',
              title: 'Initial item',
              gist: 'Initial gist',
              body: 'Initial body',
              timestampLabel: 'Now',
              sortOrder: 0,
              priority: 'normal',
              status: 'active',
              saved: false,
              pinned: false,
              chips: [],
            },
          ],
        };
      }
      return new Promise((resolve) => {
        resolveSlowFetch = resolve;
      });
    },
  };
  const raceStore = createStore(raceAdapter, {
    themeStorage: null,
    interestStorage: null,
    customizationStorage: null,
    proposalSessionStorage: null,
  });
  await raceStore.init();
  assert.equal(raceStore.getState().items.length, 1);

  const inFlightRefresh = raceStore.refreshLiveSnapshot();
  await raceStore.disconnectLiveReader({ notifyBridge: true, reason: 'user_disconnected' });
  resolveSlowFetch({
    info: raceAdapter.getInfo(),
    greeting: 'Late greeting that must be ignored',
    briefDateLabel: 'Late',
    atAGlance: 'Late',
    items: [{ id: 'mail:late', kind: 'mail', title: 'Late item', status: 'active' }],
  });
  const raceResult = await inFlightRefresh;
  assert.equal(raceResult.superseded, true);
  assert.equal(raceStore.getState().live.status, 'disconnected');
  assert.deepEqual(raceStore.getState().items, []);
  assert.equal(raceStore.getState().greeting, '');
});

test('visibility-aware 60s refresh controller only refreshes while visible, catches up cleanly, and stops on disconnect', async () => {
  let currentTime = 1_000_000;
  let visible = true;
  let nextTimerId = 1;
  const timers = new Map();
  let visibilityCb = null;
  let refreshCount = 0;
  let continueRefreshing = true;

  const controller = createLiveRefreshController({
    intervalMs: LIVE_REFRESH_INTERVAL_MS,
    isVisible: () => visible,
    now: () => currentTime,
    setTimer: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, runAt: currentTime + ms });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id);
    },
    addVisibilityListener: (fn) => {
      visibilityCb = fn;
    },
    removeVisibilityListener: (fn) => {
      if (visibilityCb === fn) visibilityCb = null;
    },
    onRefresh: async () => {
      refreshCount += 1;
      return continueRefreshing;
    },
  });

  function advanceBy(ms) {
    currentTime += ms;
    const due = [...timers.entries()].filter(([, t]) => t.runAt <= currentTime);
    for (const [id, t] of due) {
      timers.delete(id);
      t.fn();
    }
  }

  controller.start();
  assert.equal(controller.isRunning(), true);
  assert.equal(refreshCount, 0);

  // 59s elapsed: not yet
  advanceBy(59_000);
  await Promise.resolve();
  assert.equal(refreshCount, 0);

  // 60s elapsed while visible: refreshes once
  advanceBy(1_000);
  await Promise.resolve();
  assert.equal(refreshCount, 1);

  // Tab hidden before next 60s tick: MUST NOT refresh while hidden
  visible = false;
  advanceBy(60_000);
  await Promise.resolve();
  assert.equal(refreshCount, 1);

  // Returning visible after >= 60s elapsed triggers catch-up refresh immediately
  visible = true;
  visibilityCb();
  await Promise.resolve();
  assert.equal(refreshCount, 2);

  // Brief 10s hide/show does NOT burst-refresh
  visible = false;
  advanceBy(10_000);
  visible = true;
  visibilityCb();
  await Promise.resolve();
  assert.equal(refreshCount, 2);

  // Remaining 50s while visible triggers refresh #3, which returns false (disconnected) -> stops cleanly
  continueRefreshing = false;
  advanceBy(50_000);
  await Promise.resolve();
  assert.equal(refreshCount, 3);
  assert.equal(controller.isRunning(), false);
  assert.equal(visibilityCb, null);
  assert.equal(timers.size, 0);
});

test('CLI subprocess reads credentials only from stdin, never logs upstream token or data, serves live snapshot, and exits cleanly on Disconnect', async () => {
  // Invalid stdin exits non-zero and never logs the secret token
  const badSecret = 'BadSecretToken_ShouldNeverAppearInStderr123';
  const badRes = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [LIVE_CLI_PATH, '--no-open'], {
      cwd: WEB_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c.toString('utf8')));
    child.stderr.on('data', (c) => (stderr += c.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(JSON.stringify({ format: 'wrong', port: 50000, token: badSecret }));
  });
  assert.equal(badRes.code, 1);
  assert.equal(badRes.stdout.includes(badSecret), false);
  assert.equal(badRes.stderr.includes(badSecret), false);

  await exerciseReaderCLI(false);
});

test('CLI rejects access revoked after launch but before the first tab read', () => exerciseReaderCLI(true));

async function exerciseReaderCLI(revoke) {
  const stub = await startSyntheticMacStub();
  const child = spawn(process.execPath, [LIVE_CLI_PATH, '--no-open'], {
    cwd: WEB_ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  try {
    const openUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for live-reader URL. stdout=${stdout} stderr=${stderr}`)),
        5000,
      );
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
        const match = stdout.match(/Open URL[^:]*:\s+(http:\/\/127\.0\.0\.1:\d+\/#cap=[A-Za-z0-9_-]+)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`CLI exited early with code ${code}: ${stderr}`));
      });
      child.stdin.end(
        JSON.stringify({ format: LOCAL_READER_FORMAT, port: stub.port, token: stub.token }),
      );
    });

    const parsedUrl = new URL(openUrl);
    const port = Number(parsedUrl.port);
    const cap = new URLSearchParams(parsedUrl.hash.slice(1)).get('cap');
    assert.ok(port > 0 && port !== stub.port);
    assert.ok(cap && cap !== stub.token);

    if (revoke) stub.setMode('expired');
    const snapRes = await rawHttpRequest({
      port,
      reqPath: LIVE_SNAPSHOT_PATH,
      headers: {
        Host: `127.0.0.1:${port}`,
        'Sec-Fetch-Site': 'same-origin',
        [LIVE_CAPABILITY_HEADER]: cap,
      },
    });
    if (revoke) {
      assert.ok(snapRes.status >= 400);
      assert.doesNotMatch(snapRes.body, /Harbour ferry/);
      assert.equal(stub.seenRequests.length, 2);
      return;
    }
    assert.equal(snapRes.status, 200);
    assert.match(snapRes.body, /Harbour ferry schedule update v1/);
    // The tab must recheck access even immediately after the launch check.
    assert.equal(stub.seenRequests.length, 2);

    // Later reads always go to the Mac.
    stub.setSnapshotVersion(2);
    const secondRes = await rawHttpRequest({
      port,
      reqPath: LIVE_SNAPSHOT_PATH,
      headers: {
        Host: `127.0.0.1:${port}`,
        'Sec-Fetch-Site': 'same-origin',
        [LIVE_CAPABILITY_HEADER]: cap,
      },
    });
    assert.equal(secondRes.status, 200);
    assert.match(secondRes.body, /Harbour ferry schedule update v2/);
    assert.equal(stub.seenRequests.length, 3);

    // Disconnect via POST /api/live/disconnect -> CLI subprocess exits cleanly with code 0
    const exitPromise = new Promise((resolve) => child.once('exit', resolve));
    const discRes = await rawHttpRequest({
      port,
      reqPath: LIVE_DISCONNECT_PATH,
      method: 'POST',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
        'Sec-Fetch-Site': 'same-origin',
        [LIVE_CAPABILITY_HEADER]: cap,
      },
    });
    assert.equal(discRes.status, 200);

    const exitCode = await exitPromise;
    assert.equal(exitCode, 0);

    // Neither stdout nor stderr ever logged the upstream Mac token or any snapshot content
    assert.equal(stdout.includes(stub.token), false);
    assert.equal(stderr.includes(stub.token), false);
    assert.equal(stdout.includes('Harbour ferry'), false);
    assert.equal(stderr.includes('Harbour ferry'), false);
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
    }
    await stub.close();
  }
}

test('buildLiveIndexHtml fails closed if demo CSP template is missing connect-src none', () => {
  assert.throws(() => buildLiveIndexHtml('<html></html>'), /Unexpected index\.html CSP template/);
});

test('invalid upstream data ends the bridge session and drops access', async () => {
  const stub = await startSyntheticMacStub();
  const running = await launchLiveReaderServer({
    credentials: { format: LOCAL_READER_FORMAT, port: stub.port, token: stub.token },
    rootDir: WEB_ROOT,
  });
  try {
    stub.setMode('secret');
    const response = await rawHttpRequest({
      port: running.port, reqPath: LIVE_SNAPSHOT_PATH,
      headers: {
        Host: `127.0.0.1:${running.port}`,
        'Sec-Fetch-Site': 'same-origin',
        [LIVE_CAPABILITY_HEADER]: running.tabCapability,
      },
    });
    assert.equal(JSON.parse(response.body).code, 'invalid_snapshot');
    assert.equal(running.hasUpstreamToken(), false);
    assert.equal(running.isActive(), false);
  } finally {
    await running.close();
    await stub.close();
  }
});

test('live reader supports native section selection/ordering (Today, Mail, Reading only), preserves layout across refresh, and clears all temporary state on disconnect', async () => {
  let version = 1;
  let fetchCalls = 0;
  let disconnectCalls = 0;
  const adapter = createLiveReaderAdapter({
    initialCapability: crypto.randomBytes(32).toString('base64url'),
    fetchFn: async (reqPath, init = {}) => {
      if (reqPath === LIVE_DISCONNECT_PATH) {
        disconnectCalls += 1;
        return { ok: true, status: 200, async text() { return '{"ok":true}'; } };
      }
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify(makeSyntheticSnapshot(version));
        },
      };
    },
  });

  const themeSpy = createSpyStorage();
  const interestSpy = createSpyStorage();
  const customSpy = createSpyStorage();
  const sessionSpy = createSpyStorage();

  const store = createStore(adapter, {
    themeStorage: themeSpy,
    interestStorage: interestSpy,
    customizationStorage: customSpy,
    proposalSessionStorage: sessionSpy,
  });
  await store.init();

  // Starts with ONLY Today, Mail, Reading (no empty demo-only tabs)
  let state = store.getState();
  assert.deepEqual(state.visibleSectionIds, ['today', 'mail', 'reading']);
  assert.deepEqual(
    state.visibleSections.map((s) => `${s.shortcut}:${s.id}`),
    ['1:today', '2:mail', '3:reading'],
  );
  assert.equal(state.canCustomizeLayout, true);

  // Demo-only sections cannot be routed to or navigated via keys 4..6
  store.setSection('podcast');
  store.setSection('note');
  store.setSection('saved');
  assert.equal(store.getState().section, 'today');
  assert.equal(handleKeydown({ key: '4', target: { tagName: 'BODY' } }, store), false);
  assert.equal(handleKeydown({ key: '5', target: { tagName: 'BODY' } }, store), false);
  assert.equal(handleKeydown({ key: '6', target: { tagName: 'BODY' } }, store), false);

  // Settings arranges Mail and Reading. The dialog only looks at a layout from an agent.
  store.openSetting('modules.list');
  const listHtml = renderAppHtml(store.getState());
  for (const id of ['module-today', 'module-mail', 'module-feeds', 'module-up-feeds']) assert.equal(listHtml.split(`id="${id}"`).length, 2, id);
  for (const id of ['module-podcasts', 'module-notes', 'module-saved']) assert.ok(!listHtml.includes(`id="${id}"`), id);
  store.setSection('today');
  assert.equal(store.toggleCustomization(true), true);
  const modalHtml = renderAppHtml(store.getState());
  assert.match(modalHtml, /Layout from your agent/);
  assert.match(modalHtml, /<details id="customization-advanced" class="customization-advanced"\s*>/);

  assert.equal(store.setLayoutSections(['today', 'saved']).ok, false);
  assert.equal(store.setLayoutSections([]).ok, false);

  // Reorder Reading to first, hide Mail, switch theme and add session interest
  assert.equal(store.setLayoutSections(['reading', 'today', 'mail']).ok, true);
  assert.deepEqual(store.getState().visibleSectionIds, ['reading', 'today', 'mail']);

  store.setSection('mail');
  assert.equal(store.getState().section, 'mail');
  assert.equal(store.setLayoutSections(['reading', 'today']).ok, true);
  // Active section 'mail' was hidden -> deterministic fallback to 'today'
  assert.deepEqual(store.getState().visibleSectionIds, ['reading', 'today']);
  assert.equal(store.getState().section, 'today');
  assert.deepEqual(
    store.getState().visibleSections.map((s) => `${s.shortcut}:${s.id}`),
    ['1:reading', '2:today'],
  );

  // While modal is open, feed shortcuts stay isolated; Escape closes modal cleanly from a modal input
  assert.equal(handleKeydown({ key: '1', target: { tagName: 'BODY' } }, store), false);
  assert.equal(handleKeydown({ key: 'Escape', target: { tagName: 'INPUT' } }, store), true);
  assert.equal(store.getState().customizationOpen, false);

  // Keyboard shortcuts follow live visible order (1=Feed, 2=Brief, 3=ignored)
  assert.equal(handleKeydown({ key: '1', target: { tagName: 'BODY' } }, store), true);
  assert.equal(store.getState().section, 'feed');
  assert.equal(handleKeydown({ key: '3', target: { tagName: 'BODY' } }, store), false);

  store.toggleCustomization(true);
  store.setTheme('graphite');
  store.addInterest('coastal');
  store.toggleReaderScale();

  // Refresh live snapshot (v2): layout, theme, interests, active section, and selection survive!
  const fetchCountBeforeRefresh = fetchCalls;
  version = 2;
  const refreshed = await store.refreshLiveSnapshot();
  assert.equal(refreshed.ok, true);
  assert.equal(fetchCalls, fetchCountBeforeRefresh + 1);

  state = store.getState();
  assert.deepEqual(state.visibleSectionIds, ['reading', 'today']);
  assert.equal(state.section, 'feed');
  assert.equal(state.theme, 'graphite');
  assert.deepEqual(state.interests, ['coastal']);
  assert.equal(state.readerScale, 'large');
  assert.equal(state.greeting, 'Good morning, Alex (refresh 2)');
  assert.equal(state.isCustomized, true);
  assert.equal(state.canUndoCustomization, true);

  // Zero browser storage touches throughout
  for (const spy of [themeSpy, interestSpy, customSpy, sessionSpy]) {
    assert.equal(spy.reads, 0);
    assert.equal(spy.writes, 0);
  }

  // Stage an unapplied draft before disconnecting to verify ALL temporary drafts/settings clear
  store.setCustomizationDraft('{"format":"counterphase-web-config-1","version":1,"theme":"black"}');
  assert.equal(store.getState().customizationOpen, true);
  assert.ok(store.getState().customizationDraftText.length > 0);

  await store.disconnectLiveReader({ notifyBridge: true, reason: 'user_disconnected' });
  assert.equal(disconnectCalls, 1);

  state = store.getState();
  assert.equal(state.live.status, 'disconnected');
  assert.deepEqual(state.visibleSectionIds, ['today', 'mail', 'reading']);
  assert.equal(state.section, 'today');
  assert.equal(state.theme, 'computer');
  assert.deepEqual(state.interests, []);
  assert.equal(state.readerScale, 'normal');
  assert.equal(state.customizationOpen, false);
  assert.equal(state.customizationDraftText, '');
  assert.equal(state.customizationReview, null);
  assert.equal(state.customizationError, null);
  assert.equal(state.canUndoCustomization, false);
  assert.equal(state.isCustomized, false);
  assert.equal(state.canCustomizeLayout, false);

  // Post-disconnect mutations are strictly blocked
  assert.equal(store.toggleCustomization(true), false);
  assert.equal(store.setLayoutSections(['today']).ok, false);
  assert.equal(store.addInterest('blocked').ok, false);
  store.setTheme('mocha');
  assert.equal(store.getState().theme, 'computer');
});

test('live reader reuses validated config review for optional agent JSON proposals with strict live allowlist, XSS safety, zero storage, zero egress, and read-only items', async () => {
  let version = 1;
  let networkCalls = 0;
  const adapter = createLiveReaderAdapter({
    initialCapability: crypto.randomBytes(32).toString('base64url'),
    fetchFn: async (reqPath) => {
      networkCalls += 1;
      if (reqPath === LIVE_DISCONNECT_PATH) {
        return { ok: true, status: 200, async text() { return '{"ok":true}'; } };
      }
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify(makeSyntheticSnapshot(version));
        },
      };
    },
  });

  const themeSpy = createSpyStorage();
  const interestSpy = createSpyStorage();
  const customSpy = createSpyStorage();
  const sessionSpy = createSpyStorage();

  const store = createStore(adapter, {
    themeStorage: themeSpy,
    interestStorage: interestSpy,
    customizationStorage: customSpy,
    proposalSessionStorage: sessionSpy,
  });
  await store.init();
  assert.equal(networkCalls, 1);

  store.toggleCustomization(true);

  // 1. Staged CLI proposals remain blocked in live mode (manual/local review only)
  assert.equal(
    store.openStagedProposal({
      id: 'cli-1',
      rawJson: JSON.stringify({ format: 'counterphase-web-config-1', version: 1, theme: 'mocha' }),
    }).reason,
    'read_only',
  );

  // 2. Demo-only sections and unsafe/script/CSS/secret fields are strictly rejected
  for (const [payload, expectedCode] of [
    [{ format: 'counterphase-web-config-1', version: 1, sections: ['today', 'podcast'] }, 'invalid_section_id'],
    [{ format: 'counterphase-web-config-1', version: 1, sections: ['today', 'note'] }, 'invalid_section_id'],
    [{ format: 'counterphase-web-config-1', version: 1, sections: ['today', 'saved'] }, 'invalid_section_id'],
    [{ format: 'counterphase-web-config-1', version: 1, theme: 'mocha', script: 'alert(1)' }, 'unknown_field'],
    [{ format: 'counterphase-web-config-1', version: 1, theme: 'mocha', customCss: 'body{}' }, 'unknown_field'],
    [{ format: 'counterphase-web-config-1', version: 1, theme: 'mocha', apiKey: 'sk-test' }, 'unknown_field'],
  ]) {
    const res = store.reviewCustomization(JSON.stringify(payload));
    assert.equal(res.ok, false);
    assert.equal(res.code, expectedCode);
    assert.equal(store.getState().customizationReview, null);
    assert.ok(store.getState().customizationError);
  }

  // Prototype pollution rejected
  const protoRes = store.reviewCustomization(
    '{"format":"counterphase-web-config-1","version":1,"theme":"mocha","__proto__":{"polluted":true}}',
  );
  assert.equal(protoRes.ok, false);
  assert.equal(protoRes.code, 'unsafe_key');

  // 3. Built-in live example validates cleanly with live-only sections
  const exampleRes = store.loadCustomizationExample();
  assert.equal(exampleRes.ok, true);
  assert.deepEqual(exampleRes.config.sections, ['reading', 'today', 'mail']);
  // Review does NOT auto-apply
  assert.deepEqual(store.getState().visibleSectionIds, ['today', 'mail', 'reading']);
  assert.equal(store.getState().theme, 'computer');

  // 4. Review valid agent JSON with XSS payloads -> strictly escaped, zero script injection, zero network calls
  const agentProposalJson = JSON.stringify({
    format: 'counterphase-web-config-1',
    version: 1,
    title: '<script>alert("x")</script>Morning live',
    summary: '<img src=x onerror=alert(1)>Calm reading first',
    sections: ['reading', 'today'],
    theme: 'mocha',
    interests: ['quiet software', '<b>coastal</b>'],
  });
  const reviewed = store.reviewCustomization(agentProposalJson, { fileName: 'agent-live.json' });
  assert.equal(reviewed.ok, true);
  assert.equal(reviewed.diff.hasChanges, true);
  // Diff hides ONLY Mail (never mentions demo-only Podcasts/Notes/Saved)
  const sectionsChange = reviewed.diff.changes.find((c) => c.field === 'sections');
  assert.match(sectionsChange.detail, /Hides Mail$/);

  const reviewHtml = renderAppHtml(store.getState());
  assert.doesNotMatch(reviewHtml, /<script/i);
  assert.doesNotMatch(reviewHtml, /<img\b/i);
  assert.match(reviewHtml, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;Morning live/);
  assert.match(reviewHtml, /data-action="apply-customization"/);

  // Apply explicit reviewed config -> updates live session layout, theme, and interests in memory only
  const applied = store.applyCustomization();
  assert.equal(applied.ok, true);
  assert.equal(applied.changed, true);

  let state = store.getState();
  assert.equal(state.customizationOpen, false);
  assert.deepEqual(state.visibleSectionIds, ['reading', 'today']);
  assert.equal(state.theme, 'mocha');
  assert.deepEqual(state.interests, ['quiet software', '<b>coastal</b>']);

  // Items remain strictly read-only after applying layout config
  const firstMailId = state.items.find((i) => i.kind === 'mail').id;
  store.toggleDone(firstMailId);
  store.toggleSave(firstMailId);
  store.saveUserNote(firstMailId, 'Must not stick');
  assert.equal(store.createNote({ title: 'Blocked', body: 'Blocked' }), null);
  assert.equal(store.getState().items.find((i) => i.id === firstMailId).status, 'active');
  assert.equal(store.getState().items.find((i) => i.id === firstMailId).saved, false);
  assert.equal(store.getState().items.find((i) => i.id === firstMailId).userNote, '');

  // ZERO extra network calls were sent during validation/review/apply (no data sent to agent)
  assert.equal(networkCalls, 1);

  // Refresh preserves agent-applied layout, theme, and interests
  version = 2;
  assert.equal((await store.refreshLiveSnapshot()).ok, true);
  assert.equal(networkCalls, 2);
  state = store.getState();
  assert.deepEqual(state.visibleSectionIds, ['reading', 'today']);
  assert.equal(state.theme, 'mocha');
  assert.deepEqual(state.interests, ['quiet software', '<b>coastal</b>']);

  // Undo and Reset work in memory during the live session
  assert.equal(store.undoCustomization(), true);
  assert.deepEqual(store.getState().visibleSectionIds, ['today', 'mail', 'reading']);
  assert.equal(store.getState().theme, 'computer');
  assert.deepEqual(store.getState().interests, []);

  // Re-apply via local File API picker & verify disconnect supersedes in-flight file read
  let resolveFileText;
  const slowFile = {
    name: 'slow-proposal.json',
    size: Buffer.byteLength(agentProposalJson, 'utf8'),
    text() {
      return new Promise((resolve) => {
        resolveFileText = resolve;
      });
    },
  };
  store.toggleCustomization(true);
  const pendingFileReview = store.reviewCustomizationFile(slowFile);
  await store.disconnectLiveReader({ notifyBridge: true, reason: 'user_disconnected' });
  resolveFileText(agentProposalJson);
  assert.equal((await pendingFileReview).code, 'superseded');
  assert.equal(store.getState().customizationReview, null);
  assert.equal(store.getState().customizationDraftText, '');
  assert.equal(store.getState().customizationOpen, false);

  // Zero browser storage reads or writes across the entire session
  for (const spy of [themeSpy, interestSpy, customSpy, sessionSpy]) {
    assert.equal(spy.reads, 0);
    assert.equal(spy.writes, 0);
  }
});

test('disconnect during the initial live load (pagehide while connecting) notifies the bridge once and ignores the late snapshot', async () => {
  let resolveInitial;
  let disconnectCalls = 0;
  let loads = 0;
  const adapter = {
    getInfo() {
      return { id: 'local-live-reader', mode: 'live', isLive: true, readOnly: true, label: 'Live', detail: 'Synthetic' };
    },
    clearCapability() {},
    async disconnect() {
      disconnectCalls += 1;
      return true;
    },
    async saveItems() {},
    async reset() {
      return this.load();
    },
    load() {
      loads += 1;
      return new Promise((resolve) => {
        resolveInitial = resolve;
      });
    },
  };
  const store = createStore(adapter, {
    themeStorage: null,
    interestStorage: null,
    customizationStorage: null,
    proposalSessionStorage: null,
  });
  assert.equal(store.getState().live.status, 'connecting');
  const initPromise = store.init();
  assert.equal(await store.disconnectLiveReader(), true);
  assert.equal(await store.disconnectLiveReader(), false, 'second pagehide/disconnect is a no-op');
  resolveInitial({
    info: adapter.getInfo(),
    greeting: 'Late synthetic greeting',
    briefDateLabel: 'Late',
    atAGlance: 'Late',
    items: [{ id: 'mail:late', kind: 'mail', title: 'Late synthetic item', status: 'active' }],
  });
  const state = await initPromise;
  assert.equal(disconnectCalls, 1);
  assert.equal(loads, 1);
  assert.equal(state.live.status, 'disconnected');
  assert.deepEqual(state.items, []);
  assert.equal(state.greeting, '');
  const refresh = await store.refreshLiveSnapshot();
  assert.equal(refresh.disconnected, true);
  assert.equal(loads, 1, 'no further upstream reads after disconnect');
});

function runLiveCli(stdinText, args = ['--no-open'], { timeoutMs = 15_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [LIVE_CLI_PATH, ...args], {
      cwd: WEB_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`live-reader did not exit within ${timeoutMs} ms. stdout=${stdout} stderr=${stderr}`));
    }, timeoutMs);
    child.stdout.on('data', (c) => (stdout += c.toString('utf8')));
    child.stderr.on('data', (c) => (stderr += c.toString('utf8')));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(stdinText);
  });
}

function assertFailedFastWithoutUrl(result, token, reasonPattern) {
  assert.equal(result.code, EXIT_READER_UNAVAILABLE, `stderr=${result.stderr}`);
  assert.equal(result.stdout, '', 'nothing on stdout: no ready banner and no URL');
  assert.doesNotMatch(result.stderr, /127\.0\.0\.1|#cap=|http:\/\//);
  assert.match(result.stderr, reasonPattern);
  assert.match(result.stderr, /No browser was opened and no reader URL was printed\./);
  assert.match(result.stderr, /Copy connection details and run this command again/);
  assert.equal(result.stderr.includes(token), false);
  assert.equal(result.stdout.includes(token), false);
}

test('CLI fails fast with exit 3 and a recovery message, before any URL, when access has expired or the Mac reader has stopped', async () => {
  const stub = await startSyntheticMacStub();
  try {
    const payload = JSON.stringify({ format: LOCAL_READER_FORMAT, port: stub.port, token: stub.token });

    stub.setMode('expired');
    const expired = await runLiveCli(payload);
    assertFailedFastWithoutUrl(expired, stub.token, /access has expired or was revoked/);

    stub.setMode('stopped');
    const stopped = await runLiveCli(payload);
    assertFailedFastWithoutUrl(stopped, stub.token, /not running on this Mac, or its session has stopped/);

    // Exactly one bounded launch check per attempt; no retries and no further reads.
    assert.equal(stub.seenRequests.length, 2);
    for (const req of stub.seenRequests) {
      assert.equal(req.url, '/v1/snapshot');
      assert.equal(req.headers.origin, undefined);
    }
  } finally {
    await stub.close();
  }

  // Mac session gone entirely (listener closed): connection refused.
  const closed = await startSyntheticMacStub();
  const closedPort = closed.port;
  const closedToken = closed.token;
  await closed.close();
  const unreachable = await runLiveCli(
    JSON.stringify({ format: LOCAL_READER_FORMAT, port: closedPort, token: closedToken }),
  );
  assertFailedFastWithoutUrl(unreachable, closedToken, /not running on this Mac/);
});

test('launch-check failure messages are fixed, bounded and never echo upstream text', () => {
  const timeout = formatLaunchCheckFailure(
    new LocalReaderError('Timed out waiting for Counterphase local reader.', 'upstream_timeout', 504),
    { timeoutMs: 10_000 },
  );
  assert.match(timeout, /did not respond within 10 seconds/);

  const hostile = formatLaunchCheckFailure(
    new LocalReaderError('<script>steal()</script> api_key=hunter2', 'invalid_snapshot', 502),
  );
  assert.match(hostile, /returned a response the web reader could not use/);
  assert.equal(hostile.includes('hunter2'), false);
  assert.equal(hostile.includes('<script>'), false);

  const unknown = formatLaunchCheckFailure(new Error('raw socket detail'));
  assert.equal(unknown.includes('raw socket detail'), false);
  for (const text of [timeout, hostile, unknown]) {
    assert.match(text, /No browser was opened and no reader URL was printed\./);
  }
});

test('openLiveReaderUrl detects WSL and uses wslview or cmd.exe start, never explorer.exe, with strict URL validation and fallback', async () => {
  const cap = crypto.randomBytes(32).toString('base64url');
  const validUrl = `http://127.0.0.1:54321/#cap=${cap}`;

  // WSL detection via WSL_DISTRO_NAME or /proc/sys/kernel/osrelease (case-insensitive)
  assert.equal(isWsl({ platform: 'linux', env: { WSL_DISTRO_NAME: 'Ubuntu' }, readOsRelease: () => '6.8.0-generic' }), true);
  assert.equal(isWsl({ platform: 'linux', env: {}, readOsRelease: () => '5.15.153.1-microsoft-standard-WSL2\n' }), true);
  assert.equal(isWsl({ platform: 'linux', env: { WSL_DISTRO_NAME: '' }, readOsRelease: () => '4.4.0-19041-Microsoft\n' }), true);
  assert.equal(isWsl({ platform: 'linux', env: {}, readOsRelease: () => '6.8.0-45-generic\n' }), false);
  assert.equal(isWsl({ platform: 'linux', env: {}, readOsRelease: () => { throw new Error('ENOENT'); } }), false);
  assert.equal(isWsl({ platform: 'darwin', env: { WSL_DISTRO_NAME: 'Ubuntu' }, readOsRelease: () => 'microsoft' }), false);
  assert.equal(isWsl({ platform: 'win32', env: { WSL_DISTRO_NAME: 'Ubuntu' }, readOsRelease: () => 'microsoft' }), false);

  // Refuses any URL that is not our 127.0.0.1:<port>/#cap=... link before touching the spawner
  const refusedCalls = [];
  const neverSpawn = (cmd, args, opts) => {
    refusedCalls.push({ cmd, args, opts });
    throw new Error('should not spawn');
  };
  for (const badUrl of [
    `https://example.org/#cap=${cap}`,
    `http://localhost:54321/#cap=${cap}`,
    `https://127.0.0.1:54321/#cap=${cap}`,
    `http://127.0.0.1:0/#cap=${cap}`,
    `http://127.0.0.1:70000/#cap=${cap}`,
    `http://127.0.0.1:0080/#cap=${cap}`,
    'http://127.0.0.1:54321/',
    `http://127.0.0.1:54321/?cap=${cap}`,
    `http://127.0.0.1:54321/other#cap=${cap}`,
    'file:///C:/Windows/System32/calc.exe',
    `http://127.0.0.1:54321/#cap=${cap}&calc.exe`,
    `http://127.0.0.1:54321/#cap=${cap};cmd.exe`,
    `http://127.0.0.1:54321/#cap=${cap}^&calc.exe`,
    `http://127.0.0.1:54321/#cap=${cap}|calc.exe`,
    `http://127.0.0.1:54321/#cap=${cap}%PATH%`,
    `http://127.0.0.1:54321/#cap=${cap}" & calc.exe`,
    '',
    null,
  ]) {
    assert.throws(
      () => openLiveReaderUrl(badUrl, {
        platform: 'linux',
        env: { WSL_DISTRO_NAME: 'Ubuntu', PATH: '/usr/bin' },
        isExecutable: () => true,
        spawnFn: neverSpawn,
      }),
      (err) => err instanceof LocalReaderError && err.code === 'invalid_url',
      String(badUrl),
    );
  }
  assert.equal(refusedCalls.length, 0);

  const makeSpawner = ({ failCmds = new Set(), exitCodeAfterSpawn = null } = {}) => {
    const calls = [];
    const spawnFn = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      const emitter = new EventEmitter();
      emitter.unref = () => {};
      queueMicrotask(() => {
        if (failCmds.has(cmd)) {
          emitter.emit('error', new Error(`spawn ${cmd} ENOENT`));
        } else {
          emitter.emit('spawn');
          if (exitCodeAfterSpawn !== null) {
            emitter.emit('exit', exitCodeAfterSpawn, null);
            emitter.emit('close', exitCodeAfterSpawn, null);
          }
        }
      });
      return emitter;
    };
    return { calls, spawnFn };
  };

  // 1. WSL with wslview on PATH uses wslview directly (no shell)
  {
    const { calls, spawnFn } = makeSpawner();
    const res = await openLiveReaderUrl(validUrl, {
      platform: 'linux',
      env: { WSL_DISTRO_NAME: 'Ubuntu', PATH: '/usr/local/bin:/usr/bin' },
      isExecutable: (p) => p === '/usr/bin/wslview' || p === WSL_CMD_PATH,
      spawnFn,
    });
    assert.deepEqual(res, { ok: true, command: 'wslview', args: [validUrl] });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, 'wslview');
    assert.deepEqual(calls[0].args, [validUrl]);
    assert.equal(calls[0].opts.shell, undefined);
  }

  const startArgs = ['/c', 'start', '', validUrl];

  // 2. WSL detected via osrelease without wslview starts the address with cmd.exe, as one argument.
  {
    const { calls, spawnFn } = makeSpawner({ exitCodeAfterSpawn: 1 });
    const res = await openLiveReaderUrl(validUrl, {
      platform: 'linux',
      env: { PATH: '/usr/bin:/bin' },
      readOsRelease: () => '5.15.153.1-microsoft-standard-WSL2',
      isExecutable: (p) => p === WSL_CMD_PATH,
      spawnFn,
    });
    assert.deepEqual(res, { ok: true, command: WSL_CMD_PATH, args: startArgs });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].opts.shell, undefined);
  }

  // 3. Windows mounted elsewhere: cmd.exe on PATH.
  {
    const { calls, spawnFn } = makeSpawner();
    const res = await openLiveReaderUrl(validUrl, {
      platform: 'linux',
      env: { WSL_DISTRO_NAME: 'Ubuntu', PATH: '/usr/bin:/c/Windows/System32' },
      isExecutable: (p) => p === '/c/Windows/System32/cmd.exe',
      spawnFn,
    });
    assert.deepEqual(res, { ok: true, command: 'cmd.exe', args: startArgs });
    assert.equal(calls.length, 1);
  }

  // 4. WSL where wslview fails to spawn falls back to cmd.exe
  {
    const { calls, spawnFn } = makeSpawner({ failCmds: new Set(['wslview']) });
    const res = await openLiveReaderUrl(validUrl, {
      platform: 'linux',
      env: { WSL_DISTRO_NAME: 'Ubuntu', PATH: '/usr/bin' },
      isExecutable: (p) => p === '/usr/bin/wslview' || p === WSL_CMD_PATH,
      spawnFn,
    });
    assert.deepEqual(res, { ok: true, command: WSL_CMD_PATH, args: startArgs });
    assert.deepEqual(calls.map((c) => c.cmd), ['wslview', WSL_CMD_PATH]);
  }

  // 5. Neither wslview nor cmd.exe: no xdg-open, no explorer.exe, and ok: false so that the link is printed.
  {
    const { calls, spawnFn } = makeSpawner();
    const res = await openLiveReaderUrl(validUrl, {
      platform: 'linux',
      env: { WSL_DISTRO_NAME: 'Ubuntu', PATH: '/usr/bin:/mnt/c/Windows' },
      isExecutable: (p) => p === '/usr/bin/xdg-open' || p === '/mnt/c/Windows/explorer.exe',
      spawnFn,
    });
    assert.equal(res.ok, false);
    assert.equal(calls.length, 0);
  }

  // 6. WSL where cmd.exe fails to launch returns ok: false so callers fall back to printing the link
  {
    const { calls, spawnFn } = makeSpawner({ failCmds: new Set([WSL_CMD_PATH]) });
    const res = await openLiveReaderUrl(validUrl, {
      platform: 'linux',
      env: { WSL_DISTRO_NAME: 'Ubuntu', PATH: '/usr/bin' },
      isExecutable: (p) => p === WSL_CMD_PATH,
      spawnFn,
    });
    assert.equal(res.ok, false);
    assert.deepEqual(calls.map((c) => c.cmd), [WSL_CMD_PATH]);
  }

  // 7. Non-WSL Linux keeps xdg-open
  {
    const { calls, spawnFn } = makeSpawner();
    const res = await openLiveReaderUrl(validUrl, {
      platform: 'linux',
      env: { PATH: '/usr/bin:/bin' },
      readOsRelease: () => '6.8.0-45-generic\n',
      isExecutable: () => false,
      spawnFn,
    });
    assert.deepEqual(res, { ok: true, command: 'xdg-open', args: [validUrl] });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, 'xdg-open');
    assert.deepEqual(calls[0].args, [validUrl]);
    assert.equal(calls[0].opts.shell, undefined);
  }
});
