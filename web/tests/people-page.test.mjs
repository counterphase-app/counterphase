/** Real-browser & DOM tests for Your algorithm → People (L2): controls, why-this link, owner.js closure, XSS safety and responsive layout. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createAiModule } from '../server/modules/ai/index.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import { createPeopleModule } from '../server/modules/people/index.mjs';
import { DAY_MS } from '../server/modules/people/evidence.mjs';
import { createRulesModule } from '../server/modules/rules/index.mjs';
import { ownerOf } from '../src/agent/owner.js';
import { renderPeople } from '../src/places/algorithm/peopleViews.js';
import { NO_BROWSER } from './browser.mjs';
import { openServerPage } from './page-helpers.mjs';
import { article, HOME, ok } from './server-choices-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const browser = { skip: NO_BROWSER, timeout: 120_000 };
const ROOT = '#setting-you\\.people';
const FEED = { url: 'https://harbour.example/feed', title: 'Harbour Journal' };
const T0 = Date.now() - 60_000;

const has = (selector, text) => document.querySelector(selector)?.innerText.replace(/\s+/g, ' ').includes(text);
const lacks = (selector, text) => document.querySelector(selector) && !document.querySelector(selector).innerText.replace(/\s+/g, ' ').includes(text);

async function openPeopleApp(t) {
  let api = null;
  const people = createPeopleModule({ onStart: (a) => { api = a; } });
  const ai = createAiModule({ askClaude: async () => { throw new Error('away'); }, tickMs: 50, settleMs: 0 });
  const app = await openReaders(t, {
    feeds: [FEED],
    accounts: [HOME],
    modules: [ai, people, createLayoutModule(), createRulesModule()],
  });
  await app.person('/api/choices/account', { account: HOME.id, ai: 'agent' });
  await app.store.recordFetch(FEED.url, [
    article(1, { title: 'Morning tides in the estuary', author: 'Jo Patel', body: 'Long harbour article. '.repeat(35), publishedAt: T0 }),
    article(2, { title: 'Boatyard winter schedule', author: 'Samira Chen', body: 'Another article. '.repeat(35), publishedAt: T0 - 1000 }),
  ], ok);

  const joMail = { kind: 'email', address: 'jo@example.com', label: 'Jo' };
  const joByline = { kind: 'byline', source: FEED.url, sourceLabel: FEED.title, name: 'Jo Patel' };
  const mayaMail = { kind: 'email', address: 'maya@example.com', label: 'Maya' };

  // Four mail replies to Jo across 4 days + contactCardId matching joByline
  api.recordEvidence(joMail, 'replied', T0 - 4 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'm1', contactCardId: 'card-jo' });
  api.recordEvidence(joMail, 'replied', T0 - 3 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'm2' });
  api.recordEvidence(joMail, 'replied', T0 - 2 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'm3' });
  api.recordEvidence(joMail, 'replied', T0 - 1 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'm4' });

  // Three post replies to Jo Patel across 3 days with same contactCardId (suggests join!)
  api.recordEvidence(joByline, 'replied-post', T0 - 3 * DAY_MS, { sourceId: FEED.url, refId: 'fp1', contactCardId: 'card-jo' });
  api.recordEvidence(joByline, 'replied-post', T0 - 2 * DAY_MS, { sourceId: FEED.url, refId: 'fp2' });
  api.recordEvidence(joByline, 'replied-post', T0 - 1 * DAY_MS, { sourceId: FEED.url, refId: 'fp3' });

  // Maya: contact only
  api.recordEvidence(mayaMail, 'contact', T0, { sourceId: `mail:${HOME.id}` });
  await api.flush();
  return { app, api };
}

test('People page controls: Join, Family, Not family, Important, Not important, Split, Pause, Off, Reset and Forget', browser, async (t) => {
  const { app } = await openPeopleApp(t);
  const page = await openServerPage(t, app, '/settings#you.people', { width: 1440, height: 900 });

  await page.until(has, ROOT, 'You replied to Jo in four conversations this month.');
  assert.ok(await page.run(has, ROOT, 'Suggested joins'));
  assert.ok(await page.run(has, ROOT, 'Same contact card. Joined only if you say yes.'));

  // Accept suggested join
  await page.click('[data-action="people-accept-join"]');
  await page.until(lacks, ROOT, 'Suggested joins');
  assert.ok(await page.run(has, ROOT, '2 identities'));

  // Open Jo's row and verify controls + linked identities
  await page.click('[data-action="people-open"]');
  await page.until(() => document.querySelector('.alg-people-about'));
  assert.ok(await page.run(has, '.alg-people-about', 'jo@example.com'));
  assert.ok(await page.run(has, '.alg-people-about', 'Jo Patel · Harbour Journal'));

  // Family -> badge appears; Not family -> badge updates
  await page.click('[data-action="people-family"]');
  await page.until(has, ROOT, 'Confirmed family.');
  await page.click('[data-action="people-not-family"]');
  await page.until(has, '.alg-people-badges', 'Not family');

  // Important -> Not important -> clear back to Important
  await page.click('[data-action="people-important"]');
  await page.until(has, '.alg-people-badges', 'Important');
  await page.click('[data-action="people-not-important"]');
  await page.until(has, ROOT, 'Marked as not important.');
  await page.click('[data-action="people-important"]');
  await page.until(has, '.alg-people-badges', 'Important');

  // Split restores both identities into separate people
  await page.click('[data-action="people-split"]');
  await page.until(has, ROOT, 'People (3)');

  // Pause -> Resume -> Off -> On
  await page.click('#people-pause');
  await page.until(has, ROOT, 'People learning is paused. Nothing new is recorded; what Counterphase has learnt stays.');
  await page.click('#people-resume');
  await page.until(lacks, ROOT, 'People learning is paused');
  await page.click('#people-off');
  await page.until(has, ROOT, 'People learning is off. Nothing new is recorded, and past learning isn’t used to rank items. Your own rules and choices still apply.');
  await page.click('#people-on');
  await page.until(lacks, ROOT, 'People learning is off');

  // Reset clears behavioural evidence while keeping explicit Important choice
  await page.click('#people-reset');
  await page.until(has, ROOT, 'People (1)');
  assert.ok(await page.run(has, ROOT, 'Important'));

  // Forget removes the remaining person
  if (!(await page.run(() => Boolean(document.querySelector('.alg-people-about'))))) {
    await page.click('[data-action="people-open"]');
    await page.until(() => document.querySelector('.alg-people-about'));
  }
  await page.click('[data-action="people-forget"]');
  await page.until(has, ROOT, 'No people here yet.');

  // Check responsive fit at 390px and 1440px
  for (const width of [390, 1440]) {
    await page.resize(width, 900);
    const fits = await page.run(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    assert.ok(fits, `no horizontal overflow at ${width}px`);
  }
  assert.deepEqual(page.problems, []);
});

test('Why this? on a feed item is hidden because parts.js whyOf rejects worded counts like "three posts"', browser, async (t) => {
  const { app } = await openPeopleApp(t);
  const page = await openServerPage(t, app, '/feed', { width: 1440, height: 900 });
  await page.until(has, 'body', 'Morning tides in the estuary');
  await page.run(() => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].find((el) => el.textContent.includes('Morning tides in the estuary'))?.click());
  await page.until(() => document.querySelector('[data-action="open-people-why"]'));
  assert.ok(await page.run(has, '.reader-why', 'You replied to three posts by Jo Patel this month.'));

  await page.click('[data-action="open-people-why"]');
  await page.until(has, ROOT, 'Jo Patel · Harbour Journal');
  assert.ok(await page.run(() => Boolean(document.querySelector('.alg-people-about'))), 'opens the person details directly');
  assert.deepEqual(page.problems, []);
});

test('owner.js closes People panel and why-this link to the page agent, and renderPeople escapes untrusted text', () => {
  const fakeEl = (selectorMatch) => ({
    closest: (css) => (css.includes(selectorMatch) ? {} : null),
  });
  for (const cls of ['.alg-people', '.alg-people-list', '.alg-people-suggestions', '.why-people-link']) {
    assert.deepEqual(ownerOf(fakeEl(cls), { items: [], mail: {}, calendar: {} }), { is: 'unknown' }, `${cls} must be closed to page agent`);
  }

  const evil = '<img src=x onerror=alert(1)>"';
  const html = renderPeople({
    people: {
      data: {
        mode: 'on',
        pauseUntil: null,
        agentAccess: 'none',
        suggestions: [{ id: 's1', reason: evil, first: { name: evil, display: evil }, second: { name: evil, display: evil } }],
        people: [{
          id: 'per-1',
          name: evil,
          choices: { important: true, notImportant: false, family: false, notFamily: false },
          scores: { mail: { score: 0, starting: 0, items: 0, days: 0 }, feed: { score: 0, starting: 0, items: 0, days: 0 } },
          why: evil,
          identities: [{ key: evil, kind: 'email', display: evil }, { key: 'k2', kind: 'byline', display: evil }],
        }],
      },
      open: 'per-1',
      isBusy: false,
      problem: evil,
    },
  });
  assert.ok(!/<img/i.test(html) && !/="[^"]*<img/.test(html), 'HTML must be escaped');

  // Visual/copy checks: rounded whole-number points, "starts at +", and single name when both suggested identities share a name
  const rendered = renderPeople({
    people: {
      data: {
        mode: 'on',
        pauseUntil: null,
        agentAccess: 'none',
        suggestions: [
          { id: 's-same', reason: 'Same contact card', first: { name: 'Jo Patel', display: 'jo@example.com' }, second: { name: 'Jo Patel', display: '@jo@mastodon.example (Mastodon)' } },
          { id: 's-diff', reason: 'Same contact card', first: { name: 'Jo', display: 'jo@example.com' }, second: { name: 'Jo Patel', display: 'Jo Patel · Harbour' } },
        ],
        people: [{
          id: 'per-1',
          name: 'Jo Patel',
          choices: { important: false, notImportant: false, family: true, notFamily: false },
          scores: { mail: { score: 11.33, starting: 12, items: 4, days: 4 }, feed: { score: 7.73, starting: 0, items: 4, days: 4 } },
          why: 'Confirmed family.',
          identities: [{ key: 'email:jo@example.com', kind: 'email', display: 'jo@example.com' }],
        }],
      },
      open: 'per-1',
      isBusy: false,
      problem: '',
    },
  });
  assert.ok(rendered.includes('<b>Jo Patel</b>'), 'same display name shown once');
  assert.ok(!rendered.includes('Jo Patel &amp; Jo Patel'), 'never repeats identical name');
  assert.ok(rendered.includes('<b>Jo &amp; Jo Patel</b>'), 'different names still shown together');
  assert.ok(rendered.includes('Mail: 11 pts · 4 items across 4 days · starts at +12'));
  assert.ok(rendered.includes('Feed: 8 pts · 4 items across 4 days'));
  assert.ok(!rendered.includes('11.33') && !rendered.includes('7.73'));
});
