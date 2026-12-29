/**
 * X through Grok: documented xAI error shapes (401/403/404), key redaction, configurable model setting,
 * preserving auth errors across idle ticks, "Try again" and re-saving key recovery, and self-healing orphaned state.
 * Synthetic data and loopback stand-in only; never contacts xAI or reads real profiles.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { openFeedStore } from '../server/feed-store.mjs';
import { openDoors } from '../server/door.mjs';
import { startModules } from '../server/module-host.mjs';
import {
  createXaiTransport,
  DEFAULT_MODEL,
  extractXaiErrorDetail,
  MODEL_OPTIONS,
  normaliseModel,
  XaiTransportError,
} from '../server/modules/x/client.mjs';
import { CONSENT_STATEMENT, createXModule } from '../server/modules/x/index.mjs';
import { renderSourceFilterEmpty } from '../src/places/feed/sourceFilter.js';
import { renderXSettings, saveXChanges } from '../src/places/settings/xSettings.js';
import { renderEmptyState } from '../src/shared/emptyState.js';
import { xStatusMessage } from '../src/shared/xStatus.js';

function makeMemoryCredentials(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    availability: async () => ({ available: true, where: 'memory' }),
    has: async (name) => map.has(name),
    get: async (name) => map.get(name) ?? null,
    set: async (name, value) => { map.set(name, value); },
    remove: async (name) => { map.delete(name); },
  };
}

const TWITTER_EPOCH = 1_288_834_974_657;
const snowflakeFor = (ms, seq = 1n) => ((BigInt(Math.max(0, ms - TWITTER_EPOCH)) << 22n) + seq).toString();

function peopleEnvelope(model = DEFAULT_MODEL, nowMs = Date.now()) {
  const postTime = nowMs - 600_000;
  const url = `https://x.com/ada/status/${snowflakeFor(postTime, 1n)}`;
  return JSON.stringify({
    id: 'resp_ok_1',
    model,
    status: 'completed',
    citations: [url],
    output: [{
      type: 'message',
      content: [{
        type: 'output_text',
        text: JSON.stringify({
          people: [{
            handle: 'ada',
            display_name: 'Ada',
            headline: 'Harbour update',
            summary: 'Ferry schedule updated.',
            key_points: ['Ferry schedule updated.'],
            posts: [{
              url,
              handle: 'ada',
              display_name: 'Ada',
              time: new Date(postTime).toISOString(),
              kind: 'post',
              text: 'Ferry schedule updated for Tuesday.',
              in_reply_to: { handle: '', display_name: '', url: '', text: '' },
              quoted: { handle: '', display_name: '', url: '', text: '' },
              images: [],
            }],
          }],
        }),
      }],
    }],
    usage: { input_tokens: 120, output_tokens: 60, cost_in_usd_ticks: 1_500_000_000 },
  });
}

function topicEnvelope(model = DEFAULT_MODEL, nowMs = Date.now()) {
  const postTime = nowMs - 600_000;
  const url = `https://x.com/harbour_desk/status/${snowflakeFor(postTime, 2n)}`;
  return JSON.stringify({
    id: 'resp_topic_ok_1',
    model,
    status: 'completed',
    citations: [url],
    output: [{
      type: 'message',
      content: [{
        type: 'output_text',
        text: JSON.stringify({
          headline: 'Harbour timetable',
          summary: 'Winter ferry timetable published.',
          key_points: ['Winter ferry timetable published.'],
          notable_posts: [{
            author_handle: 'harbour_desk',
            display_name: 'Harbour Desk',
            url,
            gist: 'Winter ferry timetable published.',
            time: new Date(postTime).toISOString(),
            kind: 'post',
            in_reply_to: { handle: '', display_name: '', url: '', text: '' },
            quoted: { handle: '', display_name: '', url: '', text: '' },
            images: [],
          }],
        }),
      }],
    }],
    usage: { input_tokens: 100, output_tokens: 50, cost_in_usd_ticks: 1_500_000_000 },
  });
}

async function startXStandIn(t, handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const entry = { body, headers: req.headers };
      seen.push(entry);
      handler(entry, res);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const { port } = server.address();
  const transport = createXaiTransport({
    fetchFn: (_url, init) => fetch(`http://127.0.0.1:${port}/v1/responses`, init),
  });
  return { seen, transport };
}

async function setupModule(t, { dataDir, sendRequest, credentials, nowFn }) {
  const dir = dataDir || await fs.mkdtemp(path.join(os.tmpdir(), 'cp-x-refused-'));
  if (!dataDir) t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = await openFeedStore({ dataDir: dir, now: nowFn });
  const doors = openDoors(store);
  const host = await startModules([createXModule({ sendRequest, credentials, tickMs: 60_000 })], {
    dataDir: dir,
    store,
    doors,
    readConfig: async () => ({ feeds: [] }),
    getFeeds: async () => [],
    fetchFn: async () => { throw new Error('Network disabled in tests'); },
    now: nowFn,
    onWarning: () => {},
  });
  t.after(async () => {
    await host.stop();
    await store.close();
  });
  const call = async (method, pathname, body) => {
    const route = host.getRoutes(pathname)?.[method];
    assert.ok(route, `Route ${method} ${pathname} exists`);
    const res = await route.handle({ body, query: new URLSearchParams(), by: 'person', door: doors.person });
    return res.body;
  };
  return { dataDir: dir, store, doors, host, call };
}

test('transport preserves HTTP status and xAI documented error text while redacting keys', async (t) => {
  const secretKey = 'xai-synthetic-test-key-0123456789';
  let reply = { status: 403, contentType: 'application/json', body: '' };
  const { seen, transport } = await startXStandIn(t, (_entry, res) => {
    res.writeHead(reply.status, { 'Content-Type': reply.contentType });
    res.end(reply.body);
  });

  // 1. xAI legacy/gRPC-gateway 403 shape (credits/licenses)
  reply = {
    status: 403,
    contentType: 'application/json',
    body: JSON.stringify({
      code: 'Some resource has been exhausted',
      error: "Your newly created team doesn't have any credits or licenses yet.",
    }),
  };
  await assert.rejects(
    transport({ key: secretKey, body: { model: 'grok-4.3', input: 'test' } }),
    (err) => {
      assert.ok(err instanceof XaiTransportError);
      assert.equal(err.kind, 'auth');
      assert.equal(err.status, 403);
      assert.match(err.message, /xAI returned 403: Your newly created team doesn't have any credits or licenses yet\./);
      assert.equal(seen[0].headers['user-agent'], 'Counterphase');
      return true;
    },
  );

  // 2. OpenAI/Responses 403 shape (key permission / model ACL)
  reply = {
    status: 403,
    contentType: 'application/json',
    body: JSON.stringify({
      error: {
        message: 'API key does not have permission to access endpoint /v1/responses.',
        type: 'permission_error',
        code: 'forbidden',
      },
    }),
  };
  await assert.rejects(
    transport({ key: secretKey, body: { model: 'grok-4.3', input: 'test' } }),
    (err) => {
      assert.equal(err.kind, 'auth');
      assert.equal(err.status, 403);
      assert.match(err.message, /xAI returned 403: API key does not have permission to access endpoint \/v1\/responses\./);
      return true;
    },
  );

  // 3. 401 echoing key: status + message kept, key redacted
  reply = {
    status: 401,
    contentType: 'application/json',
    body: JSON.stringify({
      code: 'Client specified an invalid argument',
      error: `Incorrect API key provided: ${secretKey}`,
    }),
  };
  await assert.rejects(
    transport({ key: secretKey, body: { model: 'grok-4.3', input: 'test' } }),
    (err) => {
      assert.equal(err.kind, 'auth');
      assert.equal(err.status, 401);
      assert.match(err.message, /xAI returned 401: Incorrect API key provided: \[redacted\]/);
      assert.ok(!err.message.includes(secretKey), 'API key is never exposed in error text');
      return true;
    },
  );

  // 4. 404 model not found
  reply = {
    status: 404,
    contentType: 'application/json',
    body: JSON.stringify({ error: { message: 'The model grok-old does not exist.' } }),
  };
  await assert.rejects(
    transport({ key: secretKey, body: { model: 'grok-old', input: 'test' } }),
    (err) => {
      assert.equal(err.kind, 'bad_request');
      assert.equal(err.status, 404);
      assert.match(err.message, /xAI returned 404: The model grok-old does not exist\./);
      return true;
    },
  );

  // 5. HTML 403 (WAF/Cloudflare) strips tags cleanly
  assert.equal(extractXaiErrorDetail('<html><body><h1>403 Forbidden</h1><p>Access denied</p></body></html>'), '403 Forbidden Access denied');
});

test('auth refusal stays visible across idle ticks, exposes Try again, and recovers on Try again or re-saving key', async (t) => {
  let clock = Date.parse('2026-12-22T10:00:00Z');
  let mode = 'forbid';
  const { seen, transport } = await startXStandIn(t, (entry, res) => {
    if (mode === 'forbid') {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        error: { message: 'API key lacks x_search permission on this team.', code: 'forbidden' },
      }));
      return;
    }
    if (mode === 'unauth') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 'Invalid argument', error: 'Incorrect API key provided.' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const isTopic = entry.body?.text?.format?.name === 'counterphase_grok_research';
    res.end(isTopic ? topicEnvelope(entry.body.model, clock) : peopleEnvelope(entry.body.model, clock));
  });
  const credentials = makeMemoryCredentials({ xai: 'xai-synthetic-first-key' });
  const { call, doors } = await setupModule(t, { sendRequest: transport, credentials, nowFn: () => clock });

  await call('POST', '/api/x/people', { handles: ['@ada'] });
  await call('POST', '/api/x/topic-add', { query: 'harbour timetable' });
  await call('POST', '/api/x/enable', { agreedStatement: CONSENT_STATEMENT, monthlyLimitUsd: 10 });

  // Wait for the initial enable kick to complete and record the 403.
  for (let i = 0; i < 40; i += 1) {
    const st = await call('GET', '/api/x/status');
    if (!st.running && st.lastError) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const failed = await call('GET', '/api/x/status');
  assert.equal(failed.lastErrorKind, 'auth');
  assert.equal(failed.lastErrorStatus, 403);
  assert.match(failed.lastError, /xAI returned 403: API key lacks x_search permission on this team\./);
  const callsAfterFail = seen.length;

  // Idle background ticks (5, 10, 65 minutes later) must NOT clear lastError or silently turn X dead!
  for (const stepMs of [5 * 60_000, 5 * 60_000, 60 * 60_000]) {
    clock += stepMs;
    const idle = await call('POST', '/api/x/refresh', { force: false });
    assert.equal(idle.ran, 0);
    const st = await call('GET', '/api/x/status');
    assert.equal(st.lastErrorKind, 'auth', 'auth error kind survives idle ticks');
    assert.equal(st.lastErrorStatus, 403);
    assert.match(st.lastError, /API key lacks x_search permission/);
  }
  assert.equal(seen.length, callsAfterFail, 'no silent retries burned during auth failure');

  // UI status & empty states show real status/reason AND a Try again button.
  const msg = xStatusMessage(failed);
  assert.equal(msg.kind, 'auth');
  assert.equal(msg.canRetry, true);
  assert.match(msg.text, /Your xAI key was refused \(403\): API key lacks x_search permission on this team\./);

  const feedEmptyHtml = renderSourceFilterEmpty({
    section: 'feed',
    statusFilter: 'active',
    query: '',
    feed: { sourceFilter: { kind: 'network', id: 'x', label: 'X' } },
    server: { x: failed, choices: { modules: [{ id: 'social', on: true }] } },
  });
  assert.match(feedEmptyHtml, /data-action="x-retry">Try again</);
  assert.match(feedEmptyHtml, /API key lacks x_search permission/);

  const socialEmptyHtml = renderEmptyState({
    section: 'social',
    statusFilter: 'active',
    query: '',
    feed: {},
    items: [],
    server: { x: failed, choices: { modules: [{ id: 'social', on: true }] } },
  });
  assert.match(socialEmptyHtml, /data-action="x-retry">Try again</);

  const settingsHtml = renderXSettings(failed);
  assert.match(settingsHtml, /id="x-retry">Try again</);
  assert.match(settingsHtml, /xAI returned 403: API key lacks x_search permission on this team\./);
  assert.match(settingsHtml, /id="x-model-input"/);

  // Pressing Try again (POST /api/x/refresh { force: true }) resets tries and runs immediately.
  mode = 'ok';
  const retried = await call('POST', '/api/x/refresh', { force: true });
  assert.equal(retried.status.lastError, null);
  assert.equal(retried.status.lastErrorKind, null);
  assert.equal(retried.status.lastErrorStatus, null);
  assert.ok(retried.status.lastPeopleRunAt > 0);
  assert.ok(doors.person.listItems([]).length >= 1, 'posts stored after Try again succeeds');

  // Simulate another 401 failure, then re-saving the key resets tries and runs look-up at once!
  mode = 'unauth';
  clock += 12 * 3_600_000;
  await call('POST', '/api/x/refresh', { force: true });
  assert.equal((await call('GET', '/api/x/status')).lastErrorStatus, 401);

  mode = 'ok';
  const callsBeforeSaveKey = seen.length;
  await call('POST', '/api/x/key', { key: 'xai-synthetic-replacement-key' });
  for (let i = 0; i < 40; i += 1) {
    const st = await call('GET', '/api/x/status');
    if (!st.running && seen.length > callsBeforeSaveKey) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const afterKey = await call('GET', '/api/x/status');
  assert.ok(seen.length > callsBeforeSaveKey, 're-saving key runs look-up at once');
  assert.equal(afterKey.lastError, null);
  assert.equal(afterKey.lastErrorKind, null);
});

test('model is configurable with sane default and persists into xAI requests', async (t) => {
  let clock = Date.parse('2026-12-22T11:00:00Z');
  const { seen, transport } = await startXStandIn(t, (entry, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const isTopic = entry.body?.text?.format?.name === 'counterphase_grok_research';
    res.end(isTopic ? topicEnvelope(entry.body.model, clock) : peopleEnvelope(entry.body.model, clock));
  });
  const credentials = makeMemoryCredentials({ xai: 'xai-synthetic-model-key' });
  const { call, dataDir, host, store } = await setupModule(t, { sendRequest: transport, credentials, nowFn: () => clock });

  assert.equal(normaliseModel('grok-4.7'), 'grok-4.7');
  assert.equal(normaliseModel(''), null);
  assert.equal(normaliseModel('bad model with spaces'), null);

  const initial = await call('GET', '/api/x/status');
  assert.equal(initial.model, DEFAULT_MODEL);
  assert.deepEqual(initial.modelOptions, [...MODEL_OPTIONS]);

  await call('POST', '/api/x/people', { handles: ['@ada'] });
  await call('POST', '/api/x/enable', { agreedStatement: CONSENT_STATEMENT, monthlyLimitUsd: 10 });
  for (let i = 0; i < 40 && seen.length === 0; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal(seen[0].body.model, 'grok-4.3');

  // Change model via saveXChanges -> calls POST /api/x/model and immediately runs with the new model.
  const currentStatus = await call('GET', '/api/x/status');
  const res = await saveXChanges({
    status: currentStatus,
    draft: {
      people: ['ada'],
      topics: [],
      topicLinks: new Set(),
      key: '',
      model: 'grok-4.7',
      limitText: '10',
      consent: true,
    },
    call: (pathname, body) => call('POST', pathname, body),
  });
  assert.equal(res.status.model, 'grok-4.7');
  for (let i = 0; i < 40 && !seen.some((s) => s.body.model === 'grok-4.7'); i += 1) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(seen.some((s) => s.body.model === 'grok-4.7'), 'requests use the chosen model');

  await host.stop();
  await store.close();
  const reopened = await setupModule(t, { dataDir, sendRequest: transport, credentials, nowFn: () => clock });
  assert.equal((await reopened.call('GET', '/api/x/status')).model, 'grok-4.7', 'chosen model persists across restart');
});

test('orphaned profile with cleared lastError and stuck failed tries self-heals on load', async (t) => {
  const clock = Date.parse('2026-12-22T12:00:00Z');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-x-orphan-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, 'modules'), { recursive: true });
  await fs.writeFile(path.join(dir, 'modules', 'x.json'), JSON.stringify({
    format: 'counterphase-x-1',
    enabled: true,
    consent: { statement: CONSENT_STATEMENT, acceptedAt: clock - 3600_000 },
    people: ['ada'],
    topics: [],
    lastPeopleRunAt: 0,
    lastTopicRuns: {},
    tries: { people: { at: clock - 60_000, failed: 1 } },
    lastError: null,
    lastErrorKind: null,
    budget: { limitUsd: 15, month: '2026-12', spentUsd: 0, runs: 0 },
  }));

  const { seen, transport } = await startXStandIn(t, (entry, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const isTopic = entry.body?.text?.format?.name === 'counterphase_grok_research';
    res.end(isTopic ? topicEnvelope(entry.body.model, clock) : peopleEnvelope(entry.body.model, clock));
  });
  const credentials = makeMemoryCredentials({ xai: 'xai-synthetic-orphan-key' });
  const { call } = await setupModule(t, { dataDir: dir, sendRequest: transport, credentials, nowFn: () => clock });

  // Non-forced tick now sees people as due because orphaned tries were healed on load.
  const ran = await call('POST', '/api/x/refresh', { force: false });
  assert.equal(ran.ran, 1, 'orphaned tries no longer block look-up');
  assert.equal(seen.length, 1);
});
