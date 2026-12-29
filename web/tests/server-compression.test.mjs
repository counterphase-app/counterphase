import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { createConfigFile, CONFIG_FORMAT } from '../server/config.mjs';
import { chooseEncoding } from '../server/live-server.mjs';
import { startServer } from '../server/run-server.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';

function rawRequest(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('chooseEncoding negotiates brotli, gzip, weights and q=0 exclusions', () => {
  assert.equal(chooseEncoding(''), null);
  assert.equal(chooseEncoding(undefined), null);
  assert.equal(chooseEncoding('identity'), null);
  assert.equal(chooseEncoding('gzip, deflate, br'), 'br');
  assert.equal(chooseEncoding('gzip, deflate'), 'gzip');
  assert.equal(chooseEncoding('x-gzip'), 'gzip');
  assert.equal(chooseEncoding('br;q=0.5, gzip;q=0.9'), 'gzip');
  assert.equal(chooseEncoding('br;q=0, gzip;q=1'), 'gzip');
  assert.equal(chooseEncoding('br;q=0, gzip;q=0'), null);
  assert.equal(chooseEncoding('br;q=0, *'), 'gzip');
  assert.equal(chooseEncoding('gzip;q=0, *;q=0.5'), 'br');
  assert.equal(chooseEncoding('*;q=0'), null);
});

test('API answers negotiate brotli and gzip for large payloads and skip compression for small ones', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-compress-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }));
  await createConfigFile(dataDir).write({
    format: CONFIG_FORMAT,
    ai: { type: 'none' },
    interests: { status: 'chosen', topics: [] },
    accounts: 'later',
    feeds: [],
  });

  let fixtureStore;
  const fixture = {
    name: 'compress-fixture',
    start({ store }) { fixtureStore = store; },
    routes: () => [],
  };

  const server = await startServer({ dataDir, port: 0, modules: [fixture] });
  t.after(() => server.close());

  const { origin, hash } = new URL(server.url);
  const launch = hash.slice('#cap='.length);
  const sessionRes = await rawRequest(`${origin}${SERVER_API.session}`, {
    method: 'POST',
    headers: { Origin: origin, [SERVER_API.launchHeader]: launch },
  });
  assert.equal(sessionRes.status, 200);
  const { token } = JSON.parse(sessionRes.body.toString('utf8'));

  // Populate enough items so /api/items is well above the compression threshold.
  const AT = Date.now();
  const items = Array.from({ length: 20 }, (_, i) => ({
    externalId: `art-${i}`,
    kind: 'reading',
    title: `Long article number ${i} about local-first software and transport efficiency`,
    excerpt: 'A concise summary of the article.',
    body: `Paragraph ${i}. `.repeat(60),
    url: `https://example.test/art-${i}`,
    publishedAt: AT - i * 60_000,
  }));
  await fixtureStore.upsertItems('saved:compress-test', items, { complete: true });

  const auth = { [SERVER_API.tokenHeader]: token };

  // Wait for startup's initial refresh to settle so all consecutive requests see the exact same snapshot.
  let plain;
  let plainJson;
  for (let i = 0; i < 40; i += 1) {
    plain = await rawRequest(`${origin}${SERVER_API.items}`, { headers: auth });
    plainJson = JSON.parse(plain.body.toString('utf8'));
    if (!plainJson.refreshing) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  // 1. Plain identity request (no Accept-Encoding).
  assert.equal(plain.status, 200);
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.match(String(plain.headers.vary || ''), /Accept-Encoding/i);
  assert.equal(plainJson.items.length, 20);

  // 2. Brotli preferred when both br and gzip are accepted.
  const br = await rawRequest(`${origin}${SERVER_API.items}`, {
    headers: { ...auth, 'Accept-Encoding': 'gzip, deflate, br' },
  });
  assert.equal(br.status, 200);
  assert.equal(br.headers['content-encoding'], 'br');
  assert.match(String(br.headers.vary || ''), /Accept-Encoding/i);
  assert.ok(br.body.length < plain.body.length * 0.4, `expected br (${br.body.length}) << plain (${plain.body.length})`);
  assert.deepEqual(JSON.parse(zlib.brotliDecompressSync(br.body).toString('utf8')), plainJson);

  // 3. Gzip when only gzip is accepted or weighted higher than br.
  const gz = await rawRequest(`${origin}${SERVER_API.items}`, {
    headers: { ...auth, 'Accept-Encoding': 'br;q=0.4, gzip;q=0.9' },
  });
  assert.equal(gz.status, 200);
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.ok(gz.body.length < plain.body.length * 0.4, `expected gzip (${gz.body.length}) << plain (${plain.body.length})`);
  assert.deepEqual(JSON.parse(zlib.gunzipSync(gz.body).toString('utf8')), plainJson);

  // 4. Explicit q=0 disables compression.
  const none = await rawRequest(`${origin}${SERVER_API.items}`, {
    headers: { ...auth, 'Accept-Encoding': 'br;q=0, gzip;q=0' },
  });
  assert.equal(none.status, 200);
  assert.equal(none.headers['content-encoding'], undefined);
  assert.deepEqual(JSON.parse(none.body.toString('utf8')), plainJson);

  // 5. Small payload (unchanged 200 response < 1024 bytes) stays uncompressed even with Accept-Encoding: br, gzip.
  const small = await rawRequest(`${origin}${SERVER_API.items}`, {
    headers: {
      ...auth,
      [SERVER_API.revisionHeader]: plainJson.revision,
      'Accept-Encoding': 'gzip, br',
    },
  });
  assert.equal(small.status, 200);
  assert.equal(small.headers['content-encoding'], undefined);
  assert.equal(JSON.parse(small.body.toString('utf8')).unchanged, true);
});
