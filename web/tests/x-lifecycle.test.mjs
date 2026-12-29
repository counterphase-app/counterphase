import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { openFeedStore } from '../server/feed-store.mjs';
import { openDoors } from '../server/door.mjs';
import { startModules } from '../server/module-host.mjs';
import { createXaiTransport, XaiTransportError } from '../server/modules/x/client.mjs';
import { CONSENT_STATEMENT, createXModule } from '../server/modules/x/index.mjs';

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

function grokEnvelope({ text, annotations = [], costTicks }) {
  return JSON.stringify({
    id: `resp_${Math.random().toString(16).slice(2, 8)}`,
    model: 'grok-4.3',
    status: 'completed',
    output: [{
      type: 'message',
      content: [{
        type: 'output_text',
        text,
        annotations: annotations.map((url) => ({ type: 'url_citation', url })),
      }],
    }],
    usage: {
      input_tokens: 800,
      output_tokens: 200,
      ...(costTicks !== undefined ? { cost_in_usd_ticks: costTicks } : {}),
    },
  });
}

async function openInstance({ dataDir, sendRequest, credentials, nowFn }) {
  const store = await openFeedStore({ dataDir, now: nowFn });
  const doors = openDoors(store);
  const host = await startModules([createXModule({ sendRequest, credentials, tickMs: 60_000 })], {
    dataDir,
    store,
    doors,
    readConfig: async () => ({ feeds: [] }),
    getFeeds: async () => [],
    fetchFn: async () => { throw new Error('Network disabled in tests'); },
    now: nowFn,
    onWarning: () => {},
  });
  const call = async (method, pathname, body, query = new URLSearchParams()) => {
    const route = host.getRoutes(pathname)?.[method];
    assert.ok(route, `Route ${method} ${pathname} exists`);
    const res = await route.handle({ body, query, by: 'person', door: doors.person });
    return res.body;
  };
  const close = async () => {
    await host.stop();
    await store.close();
  };
  return { store, doors, host, call, close };
}

test('stays off until key and exact cost agreement are provided; estimate is shown before switching on', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-x-life-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const clock = Date.parse('2026-12-14T10:00:00Z');
  const credentials = makeMemoryCredentials();
  let calls = 0;
  const sendRequest = async () => { calls += 1; return '{}'; };

  const inst = await openInstance({ dataDir, sendRequest, credentials, nowFn: () => clock });
  t.after(() => inst.close());

  // Off by default, estimate available before enabling
  const initial = await inst.call('GET', '/api/x/status', undefined, new URLSearchParams('people=15&topics=2'));
  assert.equal(initial.enabled, false);
  assert.equal(initial.hasKey, false);
  assert.equal(initial.hasConsent, false);
  assert.equal(initial.estimate.batches, 1);
  assert.equal(initial.estimate.topics, 2);
  assert.ok(initial.estimate.perMonthUsd > 0, 'Estimate is shown before switching on');

  // Cannot enable without key
  await assert.rejects(() => inst.call('POST', '/api/x/enable', { agreedStatement: CONSENT_STATEMENT }), /key/i);

  // Save key, still cannot enable without exact agreement
  await inst.call('POST', '/api/x/key', { key: 'xai-secret-key-999' });
  await assert.rejects(() => inst.call('POST', '/api/x/enable', {}), /agree/i);
  await assert.rejects(() => inst.call('POST', '/api/x/enable', { agreedStatement: 'yes' }), /agree/i);

  // Refresh refused while off
  await assert.rejects(() => inst.call('POST', '/api/x/refresh', { force: true }), /switch on/i);
  assert.equal(calls, 0);

  // Enable succeeds only with key + exact agreement
  const enabled = await inst.call('POST', '/api/x/enable', { agreedStatement: CONSENT_STATEMENT, monthlyLimitUsd: 10 });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.hasKey, true);
  assert.equal(enabled.hasConsent, true);
});

test('one switch removes posts, people, topics, consent and key — and holds across restart', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-x-wipe-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const clock = Date.parse('2026-12-14T10:00:00Z');
  const credentials = makeMemoryCredentials();

  const sendRequest = async ({ kind }) => {
    if (kind === 'people') {
      return grokEnvelope({
        text: JSON.stringify({
          people: [{
            handle: 'ada',
            posts: [{ url: 'https://x.com/ada/status/501', handle: 'ada', time: new Date(clock - 600_000).toISOString(), kind: 'post', text: 'Hello from Ada.' }],
          }],
        }),
        annotations: ['https://x.com/ada/status/501'],
        costTicks: 2_000_000_000,
      });
    }
    return grokEnvelope({
      text: JSON.stringify({
        headline: 'Space telescopes',
        summary: 'New mirrors tested.',
        key_points: ['First light next year'],
        notable_posts: [{ author_handle: 'astro', url: 'https://x.com/astro/status/502', gist: 'Mirror alignment passed.', time: new Date(clock - 600_000).toISOString() }],
      }),
      annotations: ['https://x.com/astro/status/502'],
      costTicks: 1_500_000_000,
    });
  };

  const inst1 = await openInstance({ dataDir, sendRequest, credentials, nowFn: () => clock });
  await inst1.call('POST', '/api/x/people', { handles: ['ada'] });
  await inst1.call('POST', '/api/x/topic-add', { query: 'space telescopes', label: 'Telescopes' });
  await inst1.call('POST', '/api/x/enable', { key: 'xai-test-key-remove', agreedStatement: CONSENT_STATEMENT, monthlyLimitUsd: 5 });
  await inst1.call('POST', '/api/x/refresh', { force: true });

  assert.equal(inst1.doors.person.listItems([]).length, 2);
  assert.equal(await credentials.has('xai'), true);

  // One switch removes everything: posts, people, topics, consent and key
  const afterRemove = await inst1.call('POST', '/api/x/remove', {});
  assert.equal(afterRemove.enabled, false);
  assert.equal(afterRemove.hasKey, false);
  assert.equal(afterRemove.hasConsent, false);
  assert.deepEqual(afterRemove.people, []);
  assert.deepEqual(afterRemove.topics, []);
  assert.equal(inst1.doors.person.listItems([]).length, 0);
  assert.equal(await credentials.has('xai'), false);
  assert.equal(await credentials.get('xai'), null);
  await inst1.close();

  // Restart confirms everything stayed removed
  const inst2 = await openInstance({ dataDir, sendRequest, credentials, nowFn: () => clock });
  t.after(() => inst2.close());
  const status2 = await inst2.call('GET', '/api/x/status');
  assert.equal(status2.enabled, false);
  assert.equal(status2.hasKey, false);
  assert.equal(status2.hasConsent, false);
  assert.deepEqual(status2.people, []);
  assert.deepEqual(status2.topics, []);
  assert.equal(inst2.doors.person.listItems([]).length, 0);
});

test('module-level budget stops at limit across restart, concurrent runs, and cost-less answers', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-x-cap-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const clock = Date.parse('2026-12-14T10:00:00Z');
  const credentials = makeMemoryCredentials({ xai: 'xai-cap-key-123' });
  let calls = 0;

  // Answer names NO cost -> must count the $0.20 estimate, never 0
  const sendRequest = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 10));
    return grokEnvelope({
      text: JSON.stringify({
        people: [{
          handle: 'ada',
          posts: [{ url: `https://x.com/ada/status/${700 + calls}`, handle: 'ada', time: new Date(clock - 600_000).toISOString(), kind: 'post', text: `Update ${calls}` }],
        }],
      }),
      annotations: [`https://x.com/ada/status/${700 + calls}`],
      costTicks: undefined,
    });
  };

  const inst1 = await openInstance({ dataDir, sendRequest, credentials, nowFn: () => clock });
  await inst1.call('POST', '/api/x/people', { handles: ['ada'] });
  // Limit $1.00 = at most 5 runs of $0.20 estimate
  await inst1.call('POST', '/api/x/enable', { agreedStatement: CONSENT_STATEMENT, monthlyLimitUsd: 1 });

  // 4 runs -> $0.80 -> warning at 80%
  for (let i = 0; i < 4; i += 1) {
    await inst1.call('POST', '/api/x/refresh', { force: true });
  }
  const at80 = await inst1.call('GET', '/api/x/status');
  assert.equal(at80.budget.spentUsd, 0.8);
  assert.equal(at80.budget.isWarning, true);
  assert.equal(at80.budget.isStopped, false);

  // Two concurrent refreshes race for the last $0.20 slot: only ONE may run
  const [r1, r2] = await Promise.all([
    inst1.call('POST', '/api/x/refresh', { force: true }),
    inst1.call('POST', '/api/x/refresh', { force: true }),
  ]);
  assert.deepEqual([r1.ran, r2.ran, r1.status.budget.runs], [1, 1, 5], 'both windows wait for the same look-up');
  assert.equal(calls, 5);
  await inst1.close();

  // After restart, limit still holds -> 0 more calls
  const inst2 = await openInstance({ dataDir, sendRequest, credentials, nowFn: () => clock });
  t.after(() => inst2.close());
  const blocked = await inst2.call('POST', '/api/x/refresh', { force: true });
  assert.equal(blocked.ran, 0);
  assert.equal(blocked.status.budget.isStopped, true);
  assert.equal(calls, 5);
});

/** A clock that can be moved, and a look-up that ends as the test says. */
async function openTicking(t, { sendRequest, people = ['ada'] }) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-x-tick-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const clock = { at: Date.parse('2026-12-14T10:00:00Z') };
  const credentials = makeMemoryCredentials({ xai: 'xai-tick-key' });
  const open = () => openInstance({ dataDir, sendRequest, credentials, nowFn: () => clock.at });
  let inst = await open();
  t.after(() => inst.close());
  await inst.call('POST', '/api/x/people', { handles: people });
  await inst.call('POST', '/api/x/enable', { agreedStatement: CONSENT_STATEMENT, monthlyLimitUsd: 5 });
  return { clock, credentials, call: (...args) => inst.call(...args), items: () => inst.store.listAll(() => 'social'), restart: async () => { await inst.close(); inst = await open(); } };
}

test('a look-up that keeps failing is not repeated every few minutes, also after a restart', async (t) => {
  let calls = 0;
  const app = await openTicking(t, { sendRequest: async () => { calls += 1; throw new XaiTransportError('server', 'Broken.'); } });
  const tries = [];
  for (let minutes = 0; minutes < 24 * 60; minutes += 5) {
    const before = calls;
    await app.call('POST', '/api/x/refresh', { force: false });
    if (calls > before) tries.push(minutes / 60);
    if (minutes === 30) await app.restart();
    app.clock.at += 5 * 60_000;
  }
  assert.deepEqual(tries, [0, 1, 3, 7, 15]);
  assert.equal((await app.call('GET', '/api/x/status')).budget.spentUsd, 1, 'each of them can have cost money');
});

test('a connection that is lost while waiting counts, one that was never made does not', async () => {
  const failing = (code) => createXaiTransport({ fetchFn: /** @type {any} */ (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code } }); }) });
  await assert.rejects(failing('ECONNRESET')({ key: 'k', body: {} }), { free: false });
  await assert.rejects(failing(undefined)({ key: 'k', body: {} }), { free: false });
  await assert.rejects(failing('ENOTFOUND')({ key: 'k', body: {} }), { free: true });
});

test('removing everything during a look-up leaves nothing behind', async (t) => {
  let answer;
  let hasStarted;
  const started = new Promise((resolve) => { hasStarted = resolve; });
  const app = await openTicking(t, { sendRequest: () => new Promise((resolve) => { answer = resolve; hasStarted(); }) });
  const running = app.call('POST', '/api/x/refresh', { force: true });
  await started;
  const removed = app.call('POST', '/api/x/remove');
  answer(grokEnvelope({
    text: JSON.stringify({ people: [{ handle: 'ada', posts: [{ url: 'https://x.com/ada/status/900', handle: 'ada', time: new Date(app.clock.at - 600_000).toISOString(), kind: 'post', text: 'Late' }] }] }),
    annotations: ['https://x.com/ada/status/900'],
  }));
  assert.equal((await running).added, 0);
  const status = await removed;
  assert.deepEqual([status.enabled, status.hasKey, status.people, status.lastPeopleRunAt], [false, false, [], 0]);
  assert.equal(app.items().length, 0);
  assert.equal(status.budget.spentUsd, 0.2, 'what was spent this month stays');
});

test('topic story links can be changed on an existing paused topic and survive restart', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-x-topic-links-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  let calls = 0;
  const options = {
    dataDir, credentials: makeMemoryCredentials(), nowFn: () => Date.parse('2026-12-14T10:00:00Z'),
    sendRequest: async () => { calls += 1; throw new Error('Unexpected provider call'); },
  };
  const first = await openInstance(options);
  const before = await first.call('POST', '/api/x/topic-add', { query: 'space telescopes', label: 'Telescopes' });
  const [topic] = before.topics;
  const setLinks = (instance, publicTopic) => instance.call('POST', '/api/x/topic-links', { id: topic.id, publicTopic });
  try {
    assert.equal(topic.publicTopic, undefined);
    await assert.rejects(setLinks(first, 'true'), /Choose whether/);
    assert.deepEqual(await setLinks(first, true), { ...before, topics: [{ ...topic, publicTopic: true }] });
  } finally {
    await first.close();
  }
  const restarted = await openInstance(options);
  try {
    const status = await restarted.call('GET', '/api/x/status');
    assert.deepEqual(status.topics, [{ ...topic, publicTopic: true }]);
    assert.deepEqual((await setLinks(restarted, false)).topics, [topic]);
  } finally {
    await restarted.close();
  }
  const reopened = await openInstance(options);
  try {
    assert.deepEqual((await reopened.call('GET', '/api/x/status')).topics, [topic]);
    assert.equal(calls, 0);
  } finally {
    await reopened.close();
  }
});
