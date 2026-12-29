/**
 * Suggested questions in a real browser: the reader's chips and the Ask panel show the same ones, choosing one asks
 * it, and an item without any shows no canned question. Invented mail and articles only. Pictures in Mist when
 * SHOTS names a folder.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { startAsk } from './ask-helpers.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPanelTab } from './page-helpers.mjs';
import { GENERIC_ASKS } from '../server/modules/ai/asks.mjs';

const SHOTS = process.env.SHOTS || '';
const ASKS = {
  // At most two, each resting on what the item says.
  'Why small museums are growing': ['Who ran the study of 210 museums?', 'Do evening openings beat volunteers?'],
  // The sorter sees the start of the mail, so questions rest on that part.
  'Friday’s book stall: can you take the afternoon?': ['Can I take 13:00 to 16:00 on Friday?', 'Reply yes to Odile about Friday'],
};
/** Written by the review only when someone opens Ask on it: the newsletter is held, so its sort wrote none. */
const NEWSLETTER_ASKS = ['Is glue or oak dearer for the chair?', 'Why is a chair with three legs waiting?'];
const reviews = [];

const { HOME, SORTED } = await import('./mail-page-helpers.mjs');
/** The invented newsletter, with enough to say. */
const LETTERS = HOME.map((letter) => (letter.subject === 'On mending things' ? { ...letter, html: '<p>A chair with three legs is not broken. It is waiting. This week: why glue beats screws on old oak, and what a good repair costs. Glue is 4.20 a tin; oak for a new leg is 11.00.</p><p>Next week: the tools a first repair needs.</p><p><a href="https://slowletter.example/read">Read the whole letter</a></p>' } : letter));

async function askClaude(request) {
  const input = JSON.parse(request.prompt);
  const answer = (items) => ({ tokens: [500, 100], text: JSON.stringify({ items }) });
  if (request.systemPrompt.startsWith('You summarise one mail')) return { tokens: [10, 10], text: JSON.stringify({ summary: 'A short summary of the mail.' }) };
  if (request.systemPrompt.startsWith('You sort the mail')) {
    return answer(input.mails.map(({ n, subject }) => {
      const { hours, ...made } = SORTED[subject] || { group: 'good', line: 'An ordinary mail.' };
      return { n, ...made, ...(ASKS[subject] ? { asks: ASKS[subject] } : {}) };
    }));
  }
  if (request.systemPrompt.startsWith('You sort and summarise')) {
    return { tokens: [500, 100], text: JSON.stringify({ items: input.items.map(({ n, title }) => ({ n, importance: ASKS[title] ? 60 : 20, ...(ASKS[title] ? { asks: ASKS[title] } : {}) })), events: [] }) };
  }
  if (request.systemPrompt.startsWith('Review which items')) {
    reviews.push(input.items.map(({ title }) => title));
    return answer(input.items.flatMap(({ n, title, firstSort }) => (title === 'On mending things' && firstSort.canAsk ? [{ n, asks: NEWSLETTER_ASKS }] : [])));
  }
  return answer([]);
}

async function script({ text }) {
  return `About “${text}”: here is what the item says.`;
}

const chipTexts = (page, selector) => page.run((css) => [...document.querySelectorAll(css)].map((el) => el.textContent.trim()), selector);

test('suggested questions: the same in the reader and in Ask, chosen to ask, and never generic', { skip: NO_BROWSER, timeout: 240_000 }, async (t) => {
  const app = await startAsk(t, { script, letters: LETTERS, ai: { askClaude } });
  await app.call('ai/settings', { experienceLimit: 8 });
  await app.call('layout/change', { theme: 'paper', askBarOpen: true });
  const items = async () => (await app.call('items')).items;
  await app.until(async () => (await items()).some((item) => item.asks?.length) && (await items()).some((item) => item.mail?.asks?.length), 60_000);
  if (SHOTS) await fs.mkdir(SHOTS, { recursive: true });
  const browser = await openBrowser();
  t.after(() => browser.close());

  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const isPhone = width < 600;
    const open = async (where, title) => browser.page(`${app.origin}${where}?item=${await app.idOf(title)}`, {
      width, height, isPhone, before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}'); localStorage.setItem('counterphase.web.theme.v1', 'paper')`,
    });
    const shot = async (page, name) => SHOTS && page.picture(path.join(SHOTS, `${width}-${name}.png`));
    const openAsk = async (page) => {
      // On a desktop the toolbar has no Ask button any more (design of 21 December): the panel's Ask is about the open item.
      if (isPhone) await page.click('#reader-ask-form [data-action="open-ask"], .mail-write [data-action="open-ask"]');
      else await openPanelTab(page, 'ask');
      await page.until(() => document.querySelector('.ask-start'));
    };

    // An article: chips above the box, the same under “Ask about this”.
    let page = await open('/feed', 'Why small museums');
    await page.until(() => document.querySelectorAll('.ask-ideas [data-action="ask-suggestion"]').length === 3);
    assert.deepEqual(await chipTexts(page, '.ask-ideas [data-action="ask-suggestion"]'), [...ASKS['Why small museums are growing'], 'Explain this']);
    await shot(page, 'article-reader');
    await openAsk(page);
    await page.until(() => document.querySelectorAll('.ask-start .ask-example').length === 2);
    assert.deepEqual(await chipTexts(page, '.ask-start .ask-example'), ASKS['Why small museums are growing'], 'the reader and Ask agree');
    assert.match(await page.run(() => document.querySelector('.ask-start h2').textContent), /Ask about this/);
    await shot(page, 'article-ask');
    await page.close?.();

    // A personal mail: the suggestions sit with the quick replies.
    page = await open('/mail', 'Friday’s book stall');
    await page.until(() => document.querySelectorAll('.ask-ideas [data-action="ask-suggestion"]').length === 3);
    assert.deepEqual(await chipTexts(page, '.ask-ideas [data-action="ask-suggestion"]'), [...ASKS['Friday’s book stall: can you take the afternoon?'], 'What do they need from me?']);
    await shot(page, 'mail-reader');
    await openAsk(page);
    await page.until(() => document.querySelectorAll('.ask-start .ask-example').length === 2);
    assert.deepEqual(await chipTexts(page, '.ask-start .ask-example'), ASKS['Friday’s book stall: can you take the afternoon?']);
    await shot(page, 'mail-ask');
    // The panel keeps its tab from page to page; leave it on Glance so the newsletter's first look is before Ask opens.
    if (!isPhone) await openPanelTab(page, 'glance');
    await page.close?.();

    // A newsletter without suggestions: no canned question; opening Ask puts it at the front of the review.
    page = await open('/mail', 'On mending things');
    await page.until(() => document.querySelector('.rd, .detail-col'));
    const firstLook = await page.run(() => document.body.textContent);
    for (const generic of GENERIC_ASKS) assert.ok(!firstLook.includes(generic), `no “${generic}”`);
    if (width === 1440) {
      assert.deepEqual(await chipTexts(page, '.ask-ideas [data-action="ask-suggestion"]'), ['Explain this'], 'the fixed one is there before any is written');
      await openAsk(page);
      const panel = await page.run(() => document.querySelector('.ask-start').textContent);
      for (const generic of GENERIC_ASKS) assert.ok(!panel.includes(generic), `no “${generic}” in Ask`);
      assert.match(panel, /On mending things/);
      await shot(page, 'newsletter-ask-before');
      await page.until(() => document.querySelectorAll('.ask-start .ask-example').length === 2);
      assert.deepEqual(await chipTexts(page, '.ask-start .ask-example'), NEWSLETTER_ASKS);
      assert.deepEqual(reviews.at(-1), ['On mending things'], 'the review took the newsletter alone and first');
      await page.until(() => document.querySelectorAll('.ask-ideas [data-action="ask-suggestion"]').length === 3);
      assert.deepEqual(await chipTexts(page, '.ask-ideas [data-action="ask-suggestion"]'), [...NEWSLETTER_ASKS, 'Explain this'], 'the reader shows them too');
      await shot(page, 'newsletter-ask-after');
      // Choosing one asks it.
      await page.click('.ask-start .ask-example');
      await page.until((words) => [...document.querySelectorAll('.ask-mine')].at(-1)?.textContent.includes(words), NEWSLETTER_ASKS[0]);
      await page.until(() => document.querySelector('.ask-conversation')?.textContent.includes('here is what the item says'));
      await shot(page, 'newsletter-asked');
    } else {
      await page.until(() => document.querySelectorAll('.ask-ideas [data-action="ask-suggestion"]').length === 3);
      await shot(page, 'newsletter-reader');
      await page.click('.ask-ideas .qs');
      await page.until((words) => [...document.querySelectorAll('.ask-mine')].at(-1)?.textContent.includes(words), NEWSLETTER_ASKS[0]);
      await shot(page, 'newsletter-asked');
    }
    await page.close?.();
  }
});

test('an event has no canned question: the heading, its title and the box', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const { createCalendarModule } = await import('../server/modules/calendar/index.mjs');
  const { DAV_PASSWORD, DAV_USER, startCalendarServer, vcalendar, vevent } = await import('./server-calendar-helpers.mjs');
  const { fakeCredentials } = await import('./server-mail-helpers.mjs');
  const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
  const dav = await startCalendarServer(t, { calendars: [{ path: 'home', name: 'Home', events: {
    a: vcalendar(vevent('UID:proof', `DTSTART:${day}T090000Z`, `DTEND:${day}T100000Z`, 'SUMMARY:Leaflet proof with Pressroom', 'LOCATION:Mill Lane 4', 'DESCRIPTION:The last round of the winter leaflet.')),
  } }] });
  const app = await startAsk(t, { script, ai: { askClaude }, modules: [createCalendarModule({ credentials: fakeCredentials(), tickMs: 200, transport: dav.transport })] });
  await app.call('layout/change', { theme: 'paper' });
  await app.call('calendar/accounts', { kind: 'dav', url: 'caldav.example.org', user: DAV_USER, password: DAV_PASSWORD, label: 'Ada', ai: 'agent' });
  const { accounts } = await app.call('calendar/accounts');
  await app.call('choices/account', { account: accounts[0].id, ai: 'agent' });
  const id = await app.until(() => app.idOf('Leaflet proof'));
  const browser = await openBrowser();
  t.after(() => browser.close());
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.page(`${app.origin}/calendar?item=${id}`, {
      width, height, isPhone: width < 600, before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}'); localStorage.setItem('counterphase.web.theme.v1', 'paper')`,
    });
    await page.until(() => document.body.textContent.includes('Leaflet proof with Pressroom'));
    await page.run(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })));
    await page.until(() => document.querySelector('.ask-start h2'));
    const start = await page.run(() => document.querySelector('.ask-start').textContent);
    assert.match(start, /Ask about this/);
    assert.match(start, /Leaflet proof with Pressroom/);
    assert.equal(await page.run(() => document.querySelectorAll('.ask-start .ask-example').length), 0);
    for (const generic of GENERIC_ASKS) assert.ok(!start.includes(generic), `no “${generic}”`);
    if (SHOTS) await page.picture(path.join(SHOTS, `${width}-event-ask.png`));
    await page.close?.();
  }
});
