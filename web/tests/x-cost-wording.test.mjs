import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { openFeedStore } from '../server/feed-store.mjs';
import { openDoors } from '../server/door.mjs';
import { startModules } from '../server/module-host.mjs';
import { planMonthlyPacing, TWICE_DAILY_MS } from '../server/modules/x/budget.mjs';
import { createXModule } from '../server/modules/x/index.mjs';
import { formatXBudgetProgress, formatXCostPlan } from '../src/shared/xCostPlan.js';
import { formatEstimate, renderXSettings } from '../src/places/settings/xSettings.js';
import { renderStart } from '../src/places/start/views.js';
import { fakeCredentials } from './server-mail-helpers.mjs';

test('planMonthlyPacing arithmetic for 84 accounts + 1 topic at $15, $75, $1, and with reported xAI costs', () => {
  // Marc's case: 84 accounts (5 batches of 20) + 1 topic, $15/mo limit
  const marc = planMonthlyPacing({ peopleCount: 84, topicCount: 1, limitUsd: 15 });
  assert.equal(marc.batches, 5);
  assert.equal(marc.topics, 1);
  assert.equal(marc.perCycleUsd, 1.15);
  assert.equal(marc.perDayUsd, 2.3);
  assert.equal(marc.perMonthUsd, 69);
  assert.equal(marc.isFromRecent, false);
  assert.equal(marc.isPaced, true);
  assert.equal(marc.belowOneCycle, false);
  assert.equal(marc.cyclesPerMonth, 13);
  assert.ok(marc.daysBetweenRuns > 2.3 && marc.daysBetweenRuns < 2.32);
  assert.ok(marc.intervalMs > 2 * 24 * 3_600_000, 'paced interval exceeds 2 days instead of 12 hours');

  const marcText = formatXCostPlan(marc, 15);
  assert.match(marcText, /Your accounts and topics would cost about \$69\.00 a month \(\$2\.30 a day\) at two look-ups a day \(estimate/);
  assert.match(marcText, /Your limit is \$15 a month\./);
  assert.match(marcText, /With a \$15 limit Counterphase looks up X about once every two days so your budget lasts the month\./);

  // Limit above twice-a-day estimate -> unpaced twice daily
  const roomy = planMonthlyPacing({ peopleCount: 84, topicCount: 1, limitUsd: 75 });
  assert.equal(roomy.isPaced, false);
  assert.equal(roomy.intervalMs, TWICE_DAILY_MS);
  assert.match(formatXCostPlan(roomy, 75), /With a \$75 limit Counterphase looks up X twice a day\./);

  // Limit below one full cycle -> explicit guidance
  const tiny = planMonthlyPacing({ peopleCount: 84, topicCount: 1, limitUsd: 1 });
  assert.equal(tiny.isPaced, true);
  assert.equal(tiny.belowOneCycle, true);
  assert.match(formatXCostPlan(tiny, 1), /One full look-up costs about \$1\.15; raise the limit or follow fewer accounts\./);

  // Once xAI reports real costs (e.g. $0.05/request -> $0.30/cycle -> $18/month), both estimate and pacing refine
  const refined = planMonthlyPacing({ peopleCount: 84, topicCount: 1, limitUsd: 15, recentCosts: [0.05, 0.05, 0.05] });
  assert.equal(refined.isFromRecent, true);
  assert.equal(refined.perCycleUsd, 0.3);
  assert.equal(refined.perMonthUsd, 18);
  assert.equal(refined.cyclesPerMonth, 50);
  assert.match(formatXCostPlan(refined, 15), /based on recent xAI costs/);
  assert.match(formatXCostPlan(refined, 15), /about once a day/);
});

test('Settings and Setup before enabling show the same cost/limit/pacing sentence plus spent and remaining budget', () => {
  const estimate = planMonthlyPacing({ peopleCount: 84, topicCount: 1, limitUsd: 15 });
  const budget = { month: '2026-12', limitUsd: 15, spentUsd: 4.2, remainingUsd: 10.8, share: 0.28, isWarning: false, isStopped: false, runs: 4 };
  const expectedLine = formatXCostPlan(estimate, 15);
  assert.equal(formatEstimate(estimate, 15), expectedLine);
  assert.equal(formatXBudgetProgress(budget), 'Spent so far this month: $4.20 · $10.80 left of your $15 limit.');

  const settingsHtml = renderXSettings({
    enabled: false,
    hasKey: false,
    hasConsent: false,
    consentStatement: 'Consent',
    people: Array.from({ length: 84 }, (_, i) => `user_${i + 1}`),
    topics: [{ id: 't1', query: 'clean energy', label: 'Clean energy', enabled: true }],
    budget,
    estimate,
    lastError: null,
  });
  assert.ok(settingsHtml.includes(expectedLine), 'Settings shows the full cost + limit + pacing sentence');
  assert.ok(settingsHtml.includes('Spent so far this month: $4.20 · $10.80 left of your $15 limit.'), 'Settings shows spent and remaining');

  const startHtml = renderStart({
    start: {
      isOpen: true,
      isReady: true,
      step: 'sources',
      way: 'full',
      use: { social: true, mail: true, calendar: true },
      people: [],
      feeds: [],
      sources: [],
      picks: [],
      added: [],
      known: [],
      interests: [],
    },
    server: {
      x: { enabled: false, people: Array.from({ length: 84 }, (_, i) => `user_${i + 1}`), topics: [{ id: 't1', query: 'clean energy' }], budget, estimate },
      ai: { providers: [] },
      sources: { list: [] },
    },
    items: [],
    chosen: { modules: [] },
  });
  assert.ok(startHtml.includes(expectedLine), 'Setup before enabling shows the exact same sentence as Settings');
});

test('X module enforces paced interval instead of running twice a day when monthly limit is below estimate', async (t) => {
  let clock = Date.parse('2026-12-01T08:00:00Z');
  let requests = 0;
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-x-cost-'));
  const creds = fakeCredentials();
  const store = await openFeedStore({ dataDir, now: () => clock });
  const doors = openDoors(store);
  const host = await startModules([
    createXModule({
      credentials: creds,
      tickMs: 60 * 60_000,
      sendRequest: async ({ kind }) => {
        requests += 1;
        return JSON.stringify({
          id: `resp_${requests}`,
          model: 'grok-4.3',
          status: 'completed',
          output: [{
            type: 'message',
            content: [{
              type: 'output_text',
              text: kind === 'people' ? JSON.stringify({ people: [] }) : JSON.stringify({ headline: 'Weather', summary: 'Clear.', key_points: [], notable_posts: [] }),
              annotations: [],
            }],
          }],
          usage: { input_tokens: 500, output_tokens: 100 },
        });
      },
    }),
  ], {
    dataDir,
    store,
    doors,
    readConfig: async () => ({ feeds: [] }),
    getFeeds: async () => [],
    fetchFn: async () => { throw new Error('Network disabled in tests'); },
    now: () => clock,
    onWarning: () => {},
  });
  t.after(async () => {
    await host.stop();
    await store.close();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  });

  const handles = Array.from({ length: 84 }, (_, i) => `acct_${i + 1}`);
  const call = async (method, p, body) => {
    const route = host.getRoutes(p)?.[method];
    assert.ok(route, `Route ${method} ${p} exists`);
    return route.handle({ body, query: new URLSearchParams(), by: 'person', door: doors.person });
  };
  await call('POST', '/api/x/key', { key: 'xai-test-key' });
  await call('POST', '/api/x/people', { handles });
  await call('POST', '/api/x/topic-add', { query: 'maritime weather' });
  await call('POST', '/api/x/limit', { limitUsd: 15 });
  const status0 = (await call('GET', '/api/x/status')).body;
  assert.equal(status0.estimate.perMonthUsd, 69);
  assert.equal(status0.estimate.cyclesPerMonth, 13);
  await call('POST', '/api/x/enable', { agreedStatement: status0.consentStatement });
  const first = (await call('POST', '/api/x/refresh', { force: false })).body;
  assert.equal(first.ran, 6, 'initial look-up cycle completes (5 batches + 1 topic)');
  assert.equal(requests, 6);

  // Advance 13 hours (past twice-a-day 12h, but well under the ~55h paced interval): must NOT run again!
  clock += 13 * 3_600_000;
  const after13h = (await call('POST', '/api/x/refresh', { force: false })).body;
  assert.equal(after13h.ran, 0);
  assert.equal(requests, 6, '13h later: paced budget holds back look-ups so $15 is not burned in 6.5 days');

  // Advance to 56 hours after first run (past the ~55.2h paced interval for 13 cycles/30 days): runs cleanly!
  clock += 43 * 3_600_000;
  const after56h = (await call('POST', '/api/x/refresh', { force: false })).body;
  assert.equal(after56h.ran, 6, '56h later: next paced look-up cycle runs on schedule');
  assert.equal(requests, 12);
});
