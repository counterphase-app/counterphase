/**
 * Test 8, finding 71: a row of Just in can be archived or put off from there, with the actions of the list.
 * Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { recentArrivals, renderJustInPopoverHtml } from '../src/places/mail/justIn.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';

const rowsIn = (page) => page.run(() => [...document.querySelectorAll('.jip .jr')].map((row) => row.querySelector('.jr-body > span').textContent));
const currentIn = (page) => page.run(() => document.activeElement?.closest('.jip .jr')?.querySelector('.jr-body > span').textContent || '');

const mail = (id) => ({
  id, kind: 'mail', status: 'active', title: `Subject ${id}`, author: `Sender ${id} <${id}@example.org>`, publishedAt: Date.now() - 60_000,
  mail: { account: 'mail:home', conversation: id, box: 'inbox', group: 'good', lane: 'recent', sortState: 'model' },
});
const stateWith = (more = {}) => ({
  section: 'mail', statusFilter: 'active', query: '', items: [mail('one'), mail('two')], shortcuts: {}, felt: {},
  mail: { isOn: true, account: '', lists: {}, details: {}, folders: [], drafts: {} }, server: { mail: { list: [{ source: 'mail:home', ai: 'agent' }], settings: {} } }, ...more,
});

test('the row actions follow the setting for Archive, and there are none in read-only', () => {
  const state = stateWith();
  const arrivals = recentArrivals(state);
  assert.equal(arrivals.length, 2);
  const html = renderJustInPopoverHtml(arrivals, { state });
  assert.match(html, /data-action="done"[^>]*aria-label="Archive: Subject one" title="Archive \(E\)"/);
  assert.match(html, /data-action="later"[^>]*title="Later \(L\)"/);
  assert.match(html, /Archive all 2/);
  const bin = stateWith({ server: { mail: { list: state.server.mail.list, settings: { done: 'bin' } } } });
  assert.match(renderJustInPopoverHtml(arrivals, { state: bin }), /title="Delete \(E\)"/);
  assert.doesNotMatch(renderJustInPopoverHtml(arrivals, { state: { ...state, isReadOnly: true } }), /data-action="(done|later)"|Archive all/);
});

test('rows of Just in are archived, put off and brought back while it stays open', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const app = await startMailPage({
    withOffice: false,
    home: Array.from({ length: 6 }, (_, i) => ({
      from: `Friend ${i + 1} <friend${i + 1}@example.test>`, subject: `Update ${i + 1}`, ago: 1 + i, text: `Friendly update number ${i + 1}.`,
    })),
    modules: [aiStandIn(({ prompt }) => {
      const { mails = [] } = JSON.parse(prompt);
      return { tokens: [10, 10], text: JSON.stringify({ items: mails.map(({ n, subject }) => ({ n, group: 'good', line: `About ${subject}.` })) }) };
    })],
  });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')` });
  await page.until(() => document.querySelector('.ji') && document.querySelectorAll('[data-part="list"] [data-action="select-item"]').length >= 6);
  const inList = (subject) => page.run((text) => document.querySelector('[data-part="list"] .feed-col, .feed-col').textContent.includes(text), subject);
  const boxFor = async (subject) => (await app.call('items')).items.find((item) => item.title === subject)?.mail?.box;

  await page.click('.ji');
  await page.until(() => document.querySelector('.jip .jr'));
  assert.deepEqual(await rowsIn(page), [1, 2, 3, 4, 5, 6].map((n) => `Update ${n}`));
  assert.equal(await currentIn(page), 'Update 1');

  // The actions show on the chosen row only, clear of the time and the words.
  const look = await page.run(() => [...document.querySelectorAll('.jip .jr')].slice(0, 2).map((row) => {
    const acts = row.querySelector('.jr-acts');
    return {
      opacity: getComputedStyle(acts).opacity, label: getComputedStyle(row.querySelector('em')).opacity,
      isClear: acts.getBoundingClientRect().left >= row.querySelector('.jr-body').getBoundingClientRect().right - 1,
      names: [...acts.children].map((one) => one.getAttribute('aria-label')),
    };
  }));
  assert.deepEqual(look[0], { opacity: '1', label: '0', isClear: true, names: ['Later: Update 1', 'Archive: Update 1'] });
  assert.equal(look[1].opacity, '0');
  assert.equal(look[1].label, '1');

  // The mouse over another row shows them there too.
  const over = await page.run(() => { const box = document.querySelectorAll('.jip .jr')[3].getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; });
  await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...over });
  await page.until(() => getComputedStyle(document.querySelectorAll('.jip .jr')[3].querySelector('.jr-acts')).opacity === '1');

  // The keyboard focus on an action shows them as well.
  await page.run(() => document.querySelectorAll('.jip .jr')[1].querySelector('[data-action="done"]').focus());
  assert.equal(await page.run(() => getComputedStyle(document.querySelectorAll('.jip .jr')[1].querySelector('.jr-acts')).opacity), '1');

  // E: the row leaves here and in the list, the next one is chosen, and the notice with Undo stands in the panel.
  await page.press('e');
  await page.until(() => document.querySelectorAll('.jip .jr').length === 5);
  assert.equal(await currentIn(page), 'Update 3');
  assert.equal(await inList('Update 2'), false);
  assert.match(await page.run(() => document.querySelector('.jip .ji-notice .toast')?.textContent || ''), /Archived.*Undo/s);
  assert.equal(await page.run(() => [...document.querySelectorAll('.toast')].filter((one) => one.getClientRects().length).length), 1);
  await app.until(async () => (await boxFor('Update 2')) !== 'inbox');

  // Undo from the panel: the row is back in its place and chosen.
  await page.click('.jip .toast-undo');
  await page.until(() => document.querySelectorAll('.jip .jr').length === 6);
  assert.deepEqual(await rowsIn(page), [1, 2, 3, 4, 5, 6].map((n) => `Update ${n}`));
  assert.equal(await currentIn(page), 'Update 2');
  await app.until(async () => (await boxFor('Update 2')) === 'inbox');

  // J, K and the arrows move. The last row archived: the one before it is chosen. The button does the same as the key.
  for (const key of ['j', 'j', 'k', 'ArrowDown', 'j', 'j']) await page.press(key);
  assert.equal(await currentIn(page), 'Update 6');
  await page.click('.jip .jr:last-child [data-action="done"]');
  await page.until(() => document.querySelectorAll('.jip .jr').length === 5);
  assert.equal(await currentIn(page), 'Update 5');

  // L puts it off with the action of the list, and Z takes that back.
  await page.press('l');
  await page.until(() => document.querySelectorAll('.jip .jr').length === 4);
  assert.equal(await currentIn(page), 'Update 4');
  await page.press('z');
  await page.until(() => document.querySelectorAll('.jip .jr').length === 5);
  assert.equal(await currentIn(page), 'Update 5');

  // With "Delete" chosen in Settings, E moves it to the bin.
  await app.call('mail/settings', { done: 'bin' });
  await page.run(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.until(() => document.querySelector('.jip [data-action="done"]')?.title.startsWith('Delete'), undefined, 20_000);
  await page.press('e');
  await page.until(() => /Moved to the bin/.test(document.querySelector('.jip .toast')?.textContent || ''));
  assert.deepEqual(await rowsIn(page), [1, 2, 3, 4].map((n) => `Update ${n}`));

  // Archive all asks first, in a menu over the panel that leaves it open.
  await page.click('[data-ji-archive-all]');
  await page.until(() => document.querySelector('.pop[role="menu"]'));
  await page.press('Escape');
  assert.equal(await page.run(() => !document.querySelector('.pop[role="menu"]') && document.querySelectorAll('.jip .jr').length), 4);
  await page.click('[data-ji-archive-all]');
  await page.until(() => document.querySelector('.pop[role="menu"]'));
  await page.press('Enter');
  await page.until(() => document.querySelector('.jip .ji-empty'));
  assert.equal(await page.run(() => document.querySelector('.jip .ji-empty').textContent), 'Nothing new in the last 24 hours.');
  assert.match(await page.run(() => document.querySelector('.jip .toast').textContent), /Archived 4 conversations/);

  // It stays, empty, until it is closed.
  await page.press('e');
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(await page.run(() => Boolean(document.querySelector('.jip .ji-empty'))), true);
  await page.press('Escape');
  assert.equal(await page.run(() => Boolean(document.querySelector('.ji-popover'))), false);
});
