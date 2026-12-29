import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { openFeedStore } from '../server/feed-store.mjs';
import { openDoors } from '../server/door.mjs';
import { startModules } from '../server/module-host.mjs';
import { CONSENT_STATEMENT, createXModule, TWICE_DAILY_MS } from '../server/modules/x/index.mjs';
import { GROK_WORDING_NOTICE } from '../server/modules/x/parser.mjs';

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

function grokEnvelope({ text, annotations = [], costTicks = 1_500_000_000 }) {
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
      input_tokens: 1000,
      output_tokens: 300,
      ...(costTicks !== null ? { cost_in_usd_ticks: costTicks } : {}),
    },
  });
}

async function setupX(t, { sendRequest, credentials, nowFn }) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-x-mod-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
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
  return { dataDir, store, doors, host, call };
}

test('favourite people and topics run twice a day and write Feed posts with Grok notice and valid links only', async (t) => {
  let clock = Date.parse('2026-12-14T08:00:00Z');
  const calls = [];
  const credentials = makeMemoryCredentials({ xai: 'xai-test-key-123456' });

  const sendRequest = async ({ kind, batch, topic }) => {
    calls.push({ kind, batch, topicQuery: topic?.query, at: clock });
    if (kind === 'people') {
      return grokEnvelope({
        text: JSON.stringify({
          people: [{
            handle: 'ada', display_name: 'Ada', headline: 'Parser update', summary: 'Shipped v2.',
            posts: [
              { url: 'https://x.com/ada/status/101', handle: 'ada', time: new Date(clock - 1800_000).toISOString(), kind: 'post', text: 'Parser v2 is live now.' },
              { url: 'https://x.com/ada/status/999', handle: 'ada', time: new Date(clock - 1800_000).toISOString(), kind: 'post', text: 'Uncited link must be dropped.' },
            ],
          }],
        }),
        annotations: ['https://x.com/ada/status/101'],
      });
    }
    return grokEnvelope({
      text: JSON.stringify({
        headline: 'UK heat pump grants',
        summary: 'New figures show steady growth.',
        key_points: ['Applications up 18%'],
        notable_posts: [
          { author_handle: 'energy_uk', url: 'https://x.com/energy_uk/status/202', gist: 'Quarterly numbers released.', time: new Date(clock - 3600_000).toISOString() },
          { author_handle: 'no_link_user', url: '', gist: 'Summary without a direct post link.', time: new Date(clock - 3600_000).toISOString() },
        ],
      }),
      annotations: ['https://x.com/energy_uk/status/202'],
    });
  };

  const { doors, call } = await setupX(t, { sendRequest, credentials, nowFn: () => clock });
  await call('POST', '/api/x/people', { handles: ['@ada', 'bo'] });
  await call('POST', '/api/x/topic-add', { query: 'UK heat pump grants', label: 'Heat pumps' });
  await call('POST', '/api/x/enable', { agreedStatement: CONSENT_STATEMENT, monthlyLimitUsd: 25 });

  // First cycle runs both people and topic
  const first = await call('POST', '/api/x/refresh', { force: false });
  assert.equal(first.ran, 2);
  const { budget } = await call('GET', '/api/x/status');
  assert.equal(budget.reportedUsd, 0.30);
  assert.equal(budget.reportedRuns, 2);
  assert.equal(calls.length, 2, 'reading usage makes no xAI requests');
  assert.equal(first.added, 2, 'a post without a link that Grok found is left out');

  const items = doors.person.listItems([]);
  assert.equal(items.length, 2);
  for (const item of items) {
    assert.equal(item.kind, 'social');
    assert.ok(item.body.includes(GROK_WORDING_NOTICE), 'Every post says the wording is Grok’s');
    assert.equal(item.extra?.grokNotice, GROK_WORDING_NOTICE);
  }
  const byTitle = (sub) => items.find((i) => i.title.includes(sub));
  assert.equal(byTitle('Parser v2')?.sourceUrl, 'https://x.com/ada/status/101');
  assert.equal(byTitle('Quarterly numbers')?.sourceUrl, 'https://x.com/energy_uk/status/202');

  // 2 hours later: not due yet (twice a day = ~12h)
  clock += 2 * 3_600_000;
  const tooSoon = await call('POST', '/api/x/refresh', { force: false });
  assert.equal(tooSoon.ran, 0);
  assert.equal(calls.length, 2);

  // After 12 hours: due again
  clock += TWICE_DAILY_MS;
  const second = await call('POST', '/api/x/refresh', { force: false });
  assert.equal(second.ran, 2);
  assert.equal(calls.length, 4);
});

test('estimate route calculates live preview on the server and is restricted to the person door', async (t) => {
  const clock = Date.parse('2026-12-14T08:00:00Z');
  const credentials = makeMemoryCredentials();
  let keyChecks = 0;
  credentials.has = async () => { keyChecks += 1; return false; };
  const sendRequest = async () => { throw new Error('Should not be called'); };

  const { host, doors } = await setupX(t, { sendRequest, credentials, nowFn: () => clock });
  const route = host.getRoutes('/api/x/estimate')?.GET;
  assert.ok(route, 'GET /api/x/estimate exists');
  assert.equal(route.door, 'person', 'estimate route is person-only');

  const ask = async (qs) => (await route.handle({ body: undefined, query: new URLSearchParams(qs), by: 'person', door: doors.person })).body;
  const before = keyChecks;

  const empty = await ask('people=0&topics=0');
  assert.equal(empty.estimate.runsPerDay, 0);
  assert.equal(empty.estimate.perMonthUsd, 0);

  const preview = await ask('people=25&topics=2');
  assert.equal(preview.estimate.batches, 2);
  assert.equal(preview.estimate.topics, 2);
  assert.equal(preview.estimate.runsPerDay, 8);
  assert.ok(preview.estimate.perMonthUsd > 0);
  assert.equal(keyChecks, before, 'estimate preview does not touch the credential store');
});
