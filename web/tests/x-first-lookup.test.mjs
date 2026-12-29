// First X look-up on Setup/Save, status visibility in Setup and Feed empty states, live arrival without reload,
// and single paid request per source per window on the shipped default server (DRAFT_MODULES).
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { startServer } from '../server/run-server.mjs';
import { DRAFT_MODULES } from '../server/modules/index.mjs';
import { CONSENT_STATEMENT, createXModule } from '../server/modules/x/index.mjs';
import { createXaiTransport } from '../server/modules/x/client.mjs';
import { renderSourceFilterEmpty } from '../src/places/feed/sourceFilter.js';
import { renderEmptyState } from '../src/shared/emptyState.js';
import { renderStart } from '../src/places/start/views.js';
import { xStatusMessage } from '../src/shared/xStatus.js';
import { saveXChanges } from '../src/places/settings/xSettings.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';

const TWITTER_EPOCH = 1_288_834_974_657;
const snowflakeFor = (ms, seq = 1n) => ((BigInt(Math.max(0, ms - TWITTER_EPOCH)) << 22n) + seq).toString();

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms waiting for ${label}`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function boundedSignal(signal, ms = 15_000) {
  const limit = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, limit]) : limit;
}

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

function peopleEnvelope(handle, text, nowMs, seq = 1n) {
  const postTime = nowMs - 600_000;
  const postUrl = `https://x.com/${handle}/status/${snowflakeFor(postTime, seq)}`;
  const payload = JSON.stringify({
    people: [{
      handle,
      display_name: handle,
      headline: 'Harbour update',
      summary: text,
      key_points: [text],
      posts: [{
        url: postUrl,
        handle,
        display_name: handle,
        time: new Date(postTime).toISOString(),
        kind: 'post',
        text,
        in_reply_to: { handle: '', display_name: '', url: '', text: '' },
        quoted: { handle: '', display_name: '', url: '', text: '' },
        images: [],
      }],
    }],
  });
  return JSON.stringify({
    id: `resp_people_${seq}`,
    model: 'grok-4.3',
    status: 'completed',
    citations: [postUrl],
    output: [{ type: 'message', content: [{ type: 'output_text', text: payload }] }],
    usage: { input_tokens: 120, output_tokens: 60, cost_in_usd_ticks: 1_500_000_000 },
  });
}

function topicEnvelope(query, gist, nowMs, seq = 1n) {
  const postTime = nowMs - 900_000;
  const postUrl = `https://x.com/harbour_desk/status/${snowflakeFor(postTime, seq)}`;
  const payload = JSON.stringify({
    headline: query,
    summary: gist,
    key_points: [gist],
    notable_posts: [{
      author_handle: 'harbour_desk',
      display_name: 'Harbour Desk',
      url: postUrl,
      gist,
      time: new Date(postTime).toISOString(),
      kind: 'post',
      in_reply_to: { handle: '', display_name: '', url: '', text: '' },
      quoted: { handle: '', display_name: '', url: '', text: '' },
      images: [],
    }],
  });
  return JSON.stringify({
    id: `resp_topic_${seq}`,
    model: 'grok-4.3',
    status: 'completed',
    citations: [postUrl],
    output: [{ type: 'message', content: [{ type: 'output_text', text: payload }] }],
    usage: { input_tokens: 100, output_tokens: 50, cost_in_usd_ticks: 1_500_000_000 },
  });
}

/** Starts a loopback HTTP stand-in for api.x.ai and boots the shipped default server (`DRAFT_MODULES`). */
async function startShippedWithXStandIn(t, handler, { credentials = makeMemoryCredentials() } = {}) {
  const requests = [];
  const xaiServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const entry = { at: Date.now(), body, auth: req.headers.authorization || '' };
      requests.push(entry);
      Promise.resolve(handler(entry, res)).catch((err) => {
        if (!res.headersSent) res.writeHead(500).end(String(err));
      });
    });
  });
  await withTimeout(new Promise((resolve) => xaiServer.listen(0, '127.0.0.1', resolve)), 5000, 'xaiServer.listen');
  t.after(() => withTimeout(new Promise((resolve) => { xaiServer.close(resolve); xaiServer.closeAllConnections(); }), 5000, 'xaiServer.close').catch(() => {}));
  const { port: xaiPort } = xaiServer.address();

  const transport = createXaiTransport({
    fetchFn: (_url, init = {}) => fetch(`http://127.0.0.1:${xaiPort}/v1/responses`, { ...init, signal: boundedSignal(init.signal, 15_000) }),
  });
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-x-first-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  // Shipped default DRAFT_MODULES, replacing only X's transport/credentials (keeps default 5-minute tickMs!).
  const modules = DRAFT_MODULES.map((m) => (m.id === 'x' ? createXModule({ sendRequest: transport, credentials }) : m));
  const started = await withTimeout(startServer({
    dataDir, port: 0, modules, refreshInBackground: false, fetchFn: async () => { throw new Error('Network disabled in tests'); },
  }), 15_000, 'startServer');
  t.after(() => withTimeout(started.close(), 10_000, 'started.close').catch(() => {}));

  const launchUrl = new URL(started.url);
  const origin = launchUrl.origin;
  const code = new URLSearchParams(launchUrl.hash.slice(1)).get('cap');
  const sessionRes = await fetch(`${origin}/api/session`, {
    method: 'POST',
    headers: { Origin: origin, 'X-Counterphase-Launch': code },
    signal: AbortSignal.timeout(15_000),
  });
  const { token } = await sessionRes.json();
  const call = async (method, pathname, body) => {
    const res = await fetch(`${origin}${pathname}`, {
      method,
      headers: {
        Origin: origin,
        'X-Counterphase-Token': token,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    return { status: res.status, body: await res.json() };
  };
  return { origin, token, launchUrl: started.url, call, requests, dataDir };
}

test('X status messages cover running, pending, every failure state, and genuine empty look-ups in Feed and Setup', () => {
  const retryAt = Date.parse('2026-12-22T10:15:00Z');
  const baseX = {
    enabled: true, running: false, hasKey: true, hasConsent: true,
    people: ['ada_harbour'], topics: [], budget: { isStopped: false },
    lastPeopleRunAt: 0, lastTopicRuns: {}, hasCompletedRun: false,
    lastError: null, lastErrorKind: null, nextRetryAt: null,
  };
  const feedState = (x) => ({
    section: 'social', statusFilter: 'active', query: '',
    feed: { sourceFilter: { kind: 'network', id: 'x', label: 'X' } },
    server: { x, choices: { modules: [{ id: 'social', on: true }] } },
  });
  const setupState = (x) => ({
    start: { isOpen: true, isReady: true, way: 'steps', step: 'sources', use: { mail: true, calendar: true, social: true, articles: true, podcasts: true, video: true }, chosen: [], named: [], added: [], off: [], followed: [], topics: [], newest: {} },
    server: { x },
  });

  // 1. Running round -> "Looking up X now." (never bare "Nothing from X in Social.")
  const runningHtml = renderSourceFilterEmpty(feedState({ ...baseX, running: true }));
  assert.match(runningHtml, /Looking up X now\./);
  assert.doesNotMatch(runningHtml, /Nothing from X in Social/);
  assert.match(renderStart(setupState({ ...baseX, running: true })), /Looking up X now\./);

  // 2. Never completed a run yet -> never bare "Nothing from X in Social."
  const pendingHtml = renderSourceFilterEmpty(feedState(baseX));
  assert.match(pendingHtml, /Looking up X now\./);
  assert.doesNotMatch(pendingHtml, /Nothing from X in Social/);

  // 3. Key refused -> plain reason + link to X settings
  const authHtml = renderSourceFilterEmpty(feedState({ ...baseX, lastError: 'xAI did not accept the key.', lastErrorKind: 'auth' }));
  assert.match(authHtml, /key was refused/i);
  assert.match(authHtml, /data-action="open-x"/);
  assert.match(renderStart(setupState({ ...baseX, lastError: 'xAI did not accept the key.', lastErrorKind: 'auth' })), /key was refused/i);

  // 4. Monthly limit reached -> plain reason + link to X settings
  const budgetHtml = renderSourceFilterEmpty(feedState({ ...baseX, budget: { isStopped: true }, lastErrorKind: 'budget' }));
  assert.match(budgetHtml, /Monthly X limit reached/i);
  assert.match(budgetHtml, /data-action="open-x"/);

  // 5. xAI did not answer -> next try at HH:MM + link to X settings
  const netHtml = renderSourceFilterEmpty(feedState({ ...baseX, lastError: 'xAI could not be reached.', lastErrorKind: 'network', nextRetryAt: retryAt }));
  assert.match(netHtml, /xAI did not answer: next try at \d{2}:\d{2}\./);
  assert.match(netHtml, /data-action="open-x"/);

  // 6. No handles chosen -> plain reason + link to X settings
  const noHandlesHtml = renderSourceFilterEmpty(feedState({ ...baseX, people: [], topics: [] }));
  assert.match(noHandlesHtml, /No X handles or topics chosen/i);
  assert.match(noHandlesHtml, /data-action="open-x"/);

  // 7. Genuine succeeded run with 0 posts -> "Nothing new from these accounts in the last 2 days."
  const emptyHtml = renderSourceFilterEmpty(feedState({ ...baseX, lastPeopleRunAt: Date.now() - 60_000, hasCompletedRun: true }));
  assert.match(emptyHtml, /Nothing new from these accounts in the last 2 days\./);
  assert.match(emptyHtml, /data-action="open-x"/);

  // 8. Social tab with ONLY X connected (no source filter chip selected) also shows X status, never bare generic empty.
  const onlyXEmpty = renderEmptyState({
    section: 'social', statusFilter: 'active', query: '', isServerMode: true,
    feed: {}, server: { x: { ...baseX, running: true }, sources: { networks: [] } }, items: [],
  });
  assert.match(onlyXEmpty, /Looking up X now\./);
  assert.equal(xStatusMessage({ enabled: false }), null);
});

test('shipped server: single save fires one request per source per window, adding a topic later runs only that topic, and Social toggle wakes X', { timeout: 30_000 }, async (t) => {
  let seq = 0n;
  const app = await startShippedWithXStandIn(t, (entry, res) => {
    seq += 1n;
    const isPeople = Array.isArray(entry.body.tools?.[0]?.allowed_x_handles);
    const body = isPeople
      ? peopleEnvelope('ada_harbour', 'Harbour gate opened on time.', Date.now(), seq)
      : topicEnvelope('Harbour ferries', 'Morning ferry running on schedule.', Date.now(), seq);
    res.writeHead(200, { 'content-type': 'application/json' }).end(body);
  });

  // Save people + topic + key + limit + enable in one Save via saveXChanges (same order as UI).
  const initial = (await app.call('GET', '/api/x/status')).body;
  const apiCall = async (pathname, payload) => {
    const r = await app.call('POST', pathname, payload);
    assert.equal(r.status, 200, `${pathname} -> 200`);
    return r.body;
  };
  await saveXChanges({
    status: initial,
    draft: {
      people: ['ada_harbour'],
      topics: ['Harbour ferries'],
      topicLinks: new Set(),
      key: 'xai-synthetic-key-1',
      replacingKey: false,
      limitText: '15',
      consent: true,
    },
    call: apiCall,
    switchOn: true,
  });

  // Wait for the immediate first round to settle (no 5-minute tick, no manual /api/x/refresh!).
  const deadline = Date.now() + 8000;
  let st;
  while (Date.now() < deadline) {
    st = (await app.call('GET', '/api/x/status')).body;
    if (!st.running && st.hasCompletedRun) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.equal(st.running, false);
  assert.equal(st.hasCompletedRun, true);
  assert.equal(app.requests.length, 2, 'exactly 1 people batch + 1 topic (no double-fire)');

  const items1 = (await app.call('GET', '/api/items')).body.items.filter((i) => i.kind === 'social');
  assert.equal(items1.length, 2, 'both people and topic posts arrived immediately');

  // Adding another handle in the same 12-hour window must NOT trigger a second paid people request.
  await app.call('POST', '/api/x/people', { handles: ['ada_harbour', 'bo_quay'] });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(app.requests.length, 2, 'never a second paid request for the same source in the same window');

  // Adding a brand-new topic later while enabled immediately runs ONLY that new topic (+1 request).
  await app.call('POST', '/api/x/topic-add', { query: 'North sea weather' });
  const deadline2 = Date.now() + 8000;
  while (Date.now() < deadline2) {
    st = (await app.call('GET', '/api/x/status')).body;
    if (!st.running && Object.keys(st.lastTopicRuns || {}).length === 2) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.equal(app.requests.length, 3, 'only the newly added topic ran (+1 request)');

  // Verify Social switch off -> add topic -> Social switch on immediately triggers that topic without waiting for tick.
  const mods = (await app.call('GET', '/api/choices/modules')).body.modules;
  await app.call('POST', '/api/choices/modules', { modules: mods.map((m) => (m.id === 'social' ? { ...m, on: false } : m)) });
  await app.call('POST', '/api/x/topic-add', { query: 'Tide timetable' });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(app.requests.length, 3, 'nothing runs while Social is switched off');

  await app.call('POST', '/api/choices/modules', { modules: mods.map((m) => (m.id === 'social' ? { ...m, on: true } : m)) });
  const deadline3 = Date.now() + 8000;
  while (Date.now() < deadline3) {
    st = (await app.call('GET', '/api/x/status')).body;
    if (!st.running && Object.keys(st.lastTopicRuns || {}).length === 3) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.equal(app.requests.length, 4, 'turning Social on immediately runs the due topic');
});

test('shipped server: failure states (auth refused, server unreachable with nextRetryAt) are exposed in status', { timeout: 30_000 }, async (t) => {
  let mode = 'auth';
  const app = await startShippedWithXStandIn(t, (_entry, res) => {
    if (mode === 'auth') return res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"invalid key"}');
    return res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"unavailable"}');
  });

  await app.call('POST', '/api/x/people', { handles: ['ada_harbour'] });
  await app.call('POST', '/api/x/key', { key: 'xai-bad-key' });
  await app.call('POST', '/api/x/enable', { agreedStatement: CONSENT_STATEMENT, monthlyLimitUsd: 10 });

  let st;
  const d1 = Date.now() + 5000;
  while (Date.now() < d1) {
    st = (await app.call('GET', '/api/x/status')).body;
    if (!st.running && st.lastError) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.equal(st.lastErrorKind, 'auth');
  assert.equal(st.hasCompletedRun, false);
  assert.equal(st.nextRetryAt, null, 'auth failure does not schedule a retry until key is fixed');
  assert.match(xStatusMessage(st).text, /key was refused/i);

  // Replace key while server returns 503 -> triggers immediate retry and reports server failure with nextRetryAt!
  mode = 'server';
  await app.call('POST', '/api/x/key', { key: 'xai-replaced-key' });
  const d2 = Date.now() + 5000;
  while (Date.now() < d2) {
    st = (await app.call('GET', '/api/x/status')).body;
    if (!st.running && st.lastErrorKind === 'server') break;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.equal(st.lastErrorKind, 'server');
  assert.ok(Number.isFinite(st.nextRetryAt) && st.nextRetryAt > Date.now(), 'nextRetryAt is set in the future');
  assert.match(xStatusMessage(st).text, /xAI did not answer: next try at \d{2}:\d{2}\./);
});

test('headless Chrome on shipped server: Setup with X shows Looking up X now and posts arrive in Feed > Social without reload', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  let releaseResponse;
  let sawRequest;
  const requestArrived = new Promise((resolve) => { sawRequest = resolve; });
  const responseGate = new Promise((resolve) => { releaseResponse = resolve; });
  const gateTimer = setTimeout(() => releaseResponse(), 45_000);
  gateTimer.unref?.();
  t.after(() => { clearTimeout(gateTimer); releaseResponse(); });

  const app = await startShippedWithXStandIn(t, async (_entry, res) => {
    sawRequest();
    await responseGate;
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      peopleEnvelope('ada_harbour', 'The harbour gate opened right on schedule this morning.', Date.now(), 1n),
    );
  });

  const browser = await withTimeout(openBrowser(), 20_000, 'openBrowser');
  t.after(() => withTimeout(browser.close(), 10_000, 'browser.close').catch(() => {}));
  const page = await withTimeout(browser.page(app.origin, {
    width: 1440,
    height: 900,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});`,
  }), 20_000, 'browser.page');

  // Walk two-screen Setup: Screen 1 (Welcome + agent) -> Screen 2 (What do you follow? -> X -> Connect).
  await page.until(() => document.querySelector('[data-action="start-use-setup"]:not(:disabled), [data-action="start-skip-ai"]:not(:disabled)'));
  await page.click('[data-action="start-use-setup"]:not(:disabled), [data-action="start-skip-ai"]:not(:disabled)');
  await page.until(() => document.querySelector('[data-action="open-x"]'));
  await page.click('[data-action="open-x"]');
  await page.until(() => document.querySelector('#x-people-input'));

  // Enter handle, synthetic xAI key, consent, and click Switch on.
  await page.click('#x-people-input');
  await page.type('@ada_harbour');
  await page.press('Enter');
  await page.until(() => document.querySelectorAll('#x-people-list .x-pill').length === 1);
  await page.click('#x-key-input');
  await page.type('xai-synthetic-setup-key');
  await page.click('#x-consent');
  await page.click('#x-save');
  await page.until(() => !document.querySelector('.x-dialog'));

  // First look-up must already be in flight (within seconds, no 5-minute tick) and Setup's X card shows "Looking up X now."
  await withTimeout(requestArrived, 15_000, 'first xAI request');
  assert.equal(app.requests.length, 1, 'first look-up started immediately on Switch on');
  await page.until(() => /Looking up X now/.test(document.querySelector('[data-social="x"]')?.innerText || ''));

  // Finish Setup directly from Screen 2 via "Open my Feed" while look-up is still in flight.
  await page.until(() => !document.querySelector('[data-action="start-open-feed"]')?.disabled);
  await page.click('[data-action="start-open-feed"]');

  // Open Feed > Social while X look-up is still running -> must show "Looking up X now." and NEVER bare "Nothing from X in Social."
  await page.until(() => !document.querySelector('main.start'));
  await page.until(() => [...document.querySelectorAll('[data-part="list"] button')].some((b) => b.textContent.trim() === 'Social'));
  await page.run(() => {
    const socialBtn = [...document.querySelectorAll('[data-part="list"] button')].find((b) => b.textContent.trim() === 'Social');
    socialBtn?.click();
  });
  await page.until(() => /Looking up X now/.test(document.querySelector('[data-part="list"]')?.innerText || ''));
  assert.doesNotMatch(await page.run(() => document.querySelector('[data-part="list"]')?.innerText || ''), /Nothing from X in Social/);

  // Also select source X explicitly from "All sources" menu -> still shows "Looking up X now." (never bare "Nothing from X in Social.").
  await page.click('[data-menu="feedSources"]');
  await page.until(() => document.querySelector('[data-sf-kind="network"][data-sf-id="x"]'));
  await page.click('[data-sf-kind="network"][data-sf-id="x"]');
  await page.until(() => /Looking up X now/.test(document.querySelector('[data-part="list"]')?.innerText || ''));
  assert.doesNotMatch(await page.run(() => document.querySelector('[data-part="list"]')?.innerText || ''), /Nothing from X in Social/);

  // Release the stand-in api.x.ai response -> post MUST appear in Feed > Social (source X) without reloading!
  releaseResponse();
  await page.until(() => /The harbour gate opened right on schedule/.test(document.querySelector('[data-part="list"]')?.innerText || ''), undefined, 15_000);
  assert.equal(app.requests.length, 1, 'still exactly 1 xAI request');
});
