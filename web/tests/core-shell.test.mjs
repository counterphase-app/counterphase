import assert from 'node:assert/strict';
import test from 'node:test';
import search from '../server/modules/search/index.mjs';
import { NO_BROWSER } from './browser.mjs';
import { clickMediaTarget } from './media-click.mjs';
import { openServerPage, selectPanelMenuItem } from './page-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const destinations = ['Brief', 'Feed', 'Mail', 'Agenda'];
const feed = { url: 'https://example.test/rss', title: 'Field Notes' };

async function open(t, size) {
  const app = await openReaders(t, {
    accounts: [], feeds: [feed], modules: [search],
    async seed(store) {
      const now = Date.now();
      await store.recordFetch(feed.url, [{
        guid: 'shell-story', url: 'https://example.test/story', title: 'A synthetic story',
        body: 'One story for checking the reader.', publishedAt: now,
      }], { lastAttemptAt: now, lastSuccessAt: now, nextAttemptAt: now + 60_000, failures: 0, error: null });
    },
  });
  return { app, page: await openServerPage(t, app, '/feed', size) };
}

test('desktop shell keeps the core destinations, saved reader and old bookmarks', { skip: NO_BROWSER, timeout: 45_000 }, async (t) => {
  const { app, page } = await open(t);
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('.hd .nav button, .nav-list .nav span:not(.tile):not(.nav-count)')].map((el) => el.textContent.trim())), destinations);
  await clickMediaTarget(page, '.hd [data-action="open-find"], .nav-find');
  await page.until(() => document.querySelector('#find-input'));
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('.find-row[data-act="nav"] b')].map((el) => el.textContent)), [...destinations, 'Settings']);
  await page.press('Escape');

  await page.click('[data-part="list"] [data-action="select-item"]');
  await page.until(() => document.querySelector('[data-reader-toolbar] [data-action="save"]'));
  await page.click('[data-reader-toolbar] [data-action="save"]');
  await page.until(() => document.querySelector('.toast')?.textContent.includes('Saved'));
  await page.click('.feed-saved');
  await page.until(() => location.pathname === '/library' && document.querySelector('[data-library-list="saved"] .lib-row')?.textContent.includes('A synthetic story'));
  // The saved list updates before the server acknowledges the write. Wait for the leave-page guard to clear.
  await page.until(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  await page.goTo(app.origin + '/saved');
  await page.until(() => location.pathname === '/library' && document.querySelector('[data-library-list="saved"] .lib-row')?.textContent.includes('A synthetic story'));

  await page.goTo(app.origin + '/projects');
  await page.until(() => location.pathname === '/brief');
  await page.goTo(app.origin + '/settings#brief.work');
  await page.until(() => location.hash === '#general' && document.querySelector('.settings-body h2')?.textContent === 'General');
  await page.goTo(app.origin + '/what-it-does');
  await page.until(() => document.querySelector('#wid-calendar'));
  assert.equal(await page.run(() => document.querySelector('#wid-calendar h2').textContent), 'Agenda');
  assert.equal(await page.run(() => document.body.textContent.includes('Optional private daily journal')), false);
});

test('phone shell puts Agenda in the fourth tab and opens Context', { skip: NO_BROWSER, timeout: 45_000 }, async (t) => {
  const { page } = await open(t, { width: 390, height: 850 });
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('[data-part="tabs"] nav button')].map((el) => el.textContent.trim())), destinations);
  await page.click('[data-part="tabs"] [data-section="event"]');
  await page.until(() => document.querySelector('main[aria-label="Agenda"]'));
  await page.click('[data-part="tabs"] [data-section="feed"]');
  await page.click('[data-action="select-item"][data-id]');
  await page.click('[data-part="reader"] [data-menu="item"]');
  await selectPanelMenuItem(page, 'View…');
  await selectPanelMenuItem(page, 'Context');
  await page.until(() => document.querySelector('#panel-tab-summary[aria-selected="true"]'));
  assert.equal(await page.run(() => document.querySelectorAll('#panel-tab-glance').length), 1);
});
