// Test 6 stage 5: what a person types during setup is saved, also when they never pressed "Preview", and it is shown
// back before they open Counterphase. Synthetic data only, a stub model, a local port above 4950.
import test from 'node:test';
import assert from 'node:assert/strict';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openNew, PAGES } from './start-helpers.mjs';
import { rss } from './server-sources-helpers.mjs';

const source = 'https://garden.example/feed';
const pages = { ...PAGES, [source]: rss('Garden Post', `<guid>g1</guid><link>https://garden.example/1</link><title>Design council opens a workshop</title><description>The design council opens a workshop.</description><pubDate>${new Date().toUTCString()}</pubDate>`) };

for (const width of [1440, 390]) {
  test(`typed priorities are saved on Open my Feed without a preview step (${width})`, { skip: NO_BROWSER }, async (t) => {
    const app = await openNew(t, { pages, reply: ({ prompt }) => ({ text: JSON.stringify({ items: (JSON.parse(prompt).items || []).map(({ n }) => ({ n, importance: 22 })) }) }) });
    const save = await app.person('/api/start/save', { step: 'sources', chosen: [], added: [source], ai: { type: 'cli', cli: 'claude', model: 'default' } });
    assert.equal(save.status, 200, save.body?.message);
    const browser = await openBrowser({ flags: ['--proxy-server=http://127.0.0.1:1'] });
    t.after(() => browser.close());
    const page = await browser.page(app.origin, { width, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})` });
    await page.until(() => document.querySelector('.start')?.dataset.stage === 'sources');
    await page.click('#start-priority-text');
    await page.type('More design');
    // Straight to Open my Feed, without a separate Preview or Preparing page.
    await page.until(() => !document.querySelector('[data-action=start-open-feed]')?.disabled);
    await page.click('[data-action=start-open-feed]');
    await page.until(() => !document.querySelector('.start') && document.querySelector('[data-action="nav"][data-section="feed"][aria-current="page"]'));
    const goals = (await app.person('/api/ai/goals')).body.goals.goals;
    assert.ok(goals.some((goal) => goal.topics?.some((topic) => /^design$/i.test(topic.name))), JSON.stringify(goals));
    if (process.env.COUNTERPHASE_ROUTE_PROOF) await page.picture(`${process.env.COUNTERPHASE_ROUTE_PROOF}/onboarding-ready-${width}.png`);
  });
}
