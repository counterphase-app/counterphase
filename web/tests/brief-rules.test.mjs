/** What the person wants less of, or never, counts in the Brief at once, and Undo brings it back. Invented data only. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createBriefModule } from '../server/modules/brief/index.mjs';
import { collectNeeds } from '../server/needs.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { HOME } from './server-choices-helpers.mjs';
import { article, HARBOUR, letter, ok, openRules, PAPER, standIn } from './server-rules-helpers.mjs';

const browser = { skip: NO_BROWSER, timeout: 120_000 };
const needs = '[aria-labelledby="part-needs"] :is(.item-title, .br:not([data-missed-id]) .bl2)';
const picks = '[aria-labelledby="part-picks"] .br .bl2';
const titles = (selector) => [...document.querySelectorAll(selector)].map((one) => one.textContent.trim());
const missedText = () => document.querySelector('.bd .br[data-missed-id]')?.innerText.replace(/\s+/g, ' ') || '';
const isGone = (selector, title) => ![...document.querySelectorAll(selector)].some((one) => one.textContent.includes(title));
const isThere = (selector, title) => [...document.querySelectorAll(selector)].some((one) => one.textContent.includes(title));
const focusOn = (title) => [...document.querySelectorAll('.bd :is(.br, .item-card)')].find((one) => one.textContent.includes(title)).querySelector('.bo-open, .open').focus();
/** The row's ··· menu, then the named choice in it. */
const chooseInMenu = (title, choice) => {
  [...document.querySelectorAll('.bd .br')].find((one) => one.textContent.includes(title)).querySelector('.btr [aria-label^="More"]').click();
  [...document.querySelectorAll('[role="menuitem"]')].find((one) => one.textContent.includes(choice)).click();
};

/** A feature that says which mail asks something, as the mail feature will. */
const asking = { id: 'asking', start: async () => ({ needs: ({ items }) => items.filter(({ kind, title }) => kind === 'mail' && title.endsWith('?')).map((item) => ({ id: `mail:${item.id}`, kind: 'mail', item: item.id, title: item.title, detail: 'Answer by noon.' })) }) };
const mails = [[HOME, [
  letter('1', { title: 'Can you come on Friday?', author: 'Odile Farrow <odile@stall.example>', sender: 'odile@stall.example' }),
  letter('2', { title: 'Will you renew?', author: 'Harbour Shop <deals@shop.example>', sender: 'deals@shop.example' }),
  letter('3', { title: 'Send the invoice by tomorrow?', body: 'Please send the invoice by tomorrow.', author: 'Claire Bell <claire@workshop.example>', sender: 'claire@workshop.example' }),
]]];
const articles = [article(1, { title: 'Roses in winter', author: 'Sam Reed' }), article(2, { title: 'A wall of ivy', author: 'Ines Vale' }), article(3, { title: 'Ferns at home', author: 'Tom Berg' })];

/** Each article comes from its own feed: Worth opening has one row for each source at a time. */
const others = ['The Gazette', 'The Quarterly'].map((title, index) => ({ url: `https://paper${index}.example/feed`, title }));
const otherFeeds = { id: 'other-feeds', start: async ({ store }) => {
  for (const [index, feed] of others.entries()) await store.recordFetch(feed.url, [articles[index + 1]], ok);
  return {};
} };

/** It writes one sentence about every item it gets. */
function writer() {
  const ai = standIn({});
  return { ...ai, ask: async (request) => {
    const input = JSON.parse(request.prompt);
    // Feed sorting gives a reason at 40 or more, as the prompt asks; only a rating with a reason reaches the Brief.
    if (request.systemPrompt?.startsWith('You sort and summarise')) {
      return { text: JSON.stringify({ items: input.items.map(({ n }) => ({ n, importance: 50, summary: 'A summary.', why: 'A concrete new development.' })) }) };
    }
    if (!input.greetings) return ai.ask(request);
    return { text: JSON.stringify({ glance: input.items.slice(0, 3).map(({ n, title }) => ({ text: `${title.replace('?', '')} is here.`, items: [n] })), greeting: '', mood: 'usual' }) };
  } };
}

async function openPage(t) {
  const ai = writer();
  const app = await openRules(t, { ai, mails, open: [HOME], videos: [], articles: articles.slice(0, 1), feeds: [HARBOUR, PAPER, ...others], extra: [otherFeeds, createBriefModule(), asking] });
  await app.list();
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(app.origin + '/brief', {
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
  });
  const since = await page.run(() => performance.timeOrigin);
  await openPriorities(page);
  await page.until(isThere, needs, 'Will you renew?');
  // Before sorting, the held page has one provisional pick per source: the lead. The articles the Feed puts on top
  // after sorting fill the places left, in this same page, and the held pick stays first.
  await page.until(isThere, picks, 'Roses in winter');
  await page.until(isThere, picks, 'A wall of ivy');
  assert.equal((await page.run(titles, picks))[0], 'Roses in winter', 'the held pick keeps its place');
  assert.equal(await page.run(() => performance.timeOrigin), since, 'no reload');
  await page.until(() => document.querySelector('.bd .br[data-missed-id]'));
  return { app, page };
}

async function openPriorities(page) {
  const control = '[data-action="brief-toggle-priorities"][aria-expanded="false"]';
  const collapsed = await page.until((control, needs) => {
    if (document.querySelector(control)) return 'collapsed';
    if (document.querySelector(needs)) return 'visible';
  }, control, needs);
  if (collapsed === 'collapsed') await page.click(control);
}

test('Less on a line of "Needs you" takes it out at once, You might have missed does not repeat below, and Undo brings back', browser, async (t) => {
  const { app, page } = await openPage(t);
  assert.equal(await page.run(() => Boolean(document.querySelector('.glance'))), false, 'At a glance is replaced by You might have missed');
  assert.match(await page.run(missedText), /Send the invoice by tomorrow/);
  assert.doesNotMatch(await page.run(missedText), /Will you renew/, 'promotional deals@ sender is never in You might have missed');
  assert.equal((await page.run(titles, needs)).includes('Send the invoice by tomorrow?'), false, 'item in You might have missed does not repeat in Needs you');
  // Mail is a row in Waiting for you, never a card: Less is its key on the row.
  await page.run(focusOn, 'Will you renew?');
  await page.press('-');
  await page.until(isGone, needs, 'Will you renew?');
  assert.deepEqual(await page.run(titles, needs), ['Can you come on Friday?']);
  assert.match(await page.run(missedText), /Send the invoice by tomorrow/, 'the other item stays in You might have missed');
  assert.match(await page.run(() => document.querySelector('.toast').innerText), /Less of email from Harbour Shop/);
  assert.deepEqual(await app.lowered(), ['Will you renew?'], 'it stays in Mail');
  await page.press('z');
  await page.until(isThere, needs, 'Will you renew?');
  // Not important, in the row's ··· menu, removes the waiting row and Undo brings it back.
  await page.run(chooseInMenu, 'Send the invoice by tomorrow', 'Not important');
  await page.until(() => !document.querySelector('.bd .br[data-missed-id]'));
  assert.equal((await page.run(titles, needs)).includes('Send the invoice by tomorrow?'), false);
  await page.click('.toast-undo');
  await page.until(() => /Send the invoice by tomorrow/.test(document.querySelector('.bd .br[data-missed-id]')?.innerText || ''));
  assert.equal((await page.run(titles, needs)).includes('Send the invoice by tomorrow?'), false);
  assert.deepEqual(page.problems, []);
});

test('the key counts for the row that has the focus, also in the feed', browser, async (t) => {
  const { page } = await openPage(t);
  await page.run(focusOn, 'A wall of ivy');
  await page.press('-');
  await page.until(isGone, picks, 'A wall of ivy');
  await page.until((css) => document.querySelectorAll(css).length === 2, picks);
  await page.press('z');
  await page.until(isThere, picks, 'A wall of ivy');
  await page.run(focusOn, 'Will you renew?');
  await page.press('-');
  await page.until(isGone, needs, 'Will you renew?');
});

test('a rule in words empties its places in the Brief when the person comes back to it, and Undo fills them', browser, async (t) => {
  const { app, page } = await openPage(t);
  await page.goTo(`${app.origin}/settings#you.rules`);
  await page.until(() => document.querySelector('#rule-text'));
  await page.click('#rule-text');
  await page.type('Never show me email from Harbour Shop');
  await page.click('#rule-form [type="submit"]');
  await page.until(() => document.querySelector('[data-action="save-rule"]'));
  await page.click('[data-action="save-rule"]');
  await page.until(() => document.querySelector('.rule-list'));
  await page.run(() => document.querySelector('[data-action="nav"][data-section="today"]').click());
  await openPriorities(page);
  await page.until(isThere, needs, 'Can you come');
  await page.until(isGone, needs, 'Will you renew?');
  assert.doesNotMatch(await page.run(() => document.querySelector('.bd').innerText), /renew/);
  await page.press('z');
  await page.until(isThere, needs, 'Will you renew?');
});

test('a rule or "less" takes away a line, but never a reminder', () => {
  const line = (id, kind, item) => ({ id, kind, item, title: id });
  const started = [{ id: 'one', running: { needs: () => [line('a', 'mail', 'hidden'), line('b', 'mail', 'lower'), line('c', 'reminder', 'hidden'), line('d', 'mail', 'open')] } }];
  const items = [{ id: 'hidden', hiddenBy: { id: 'r', label: 'Never' }, lowered: true }, { id: 'lower', lowered: true }, { id: 'open' }];
  const about = /** @type {any} */ ({ door: { name: 'person', getItem: () => ({}) }, items, checks: [], at: 0 });
  assert.deepEqual(collectNeeds(/** @type {any} */ (started), about).map(({ id }) => id), ['c', 'd']);
});
