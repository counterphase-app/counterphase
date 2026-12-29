/** Test 7, B5: "Open original" shows the site in the reading pane, with the reading view one switch away. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPaper } from './server-reading-helpers.mjs';

const fixture = (name) => fs.readFile(new URL(`fixtures/article-reader/${name}.html`, import.meta.url), 'utf8');
const response = (body, headers = {}) => ({ body, headers: { 'content-type': 'text/html', ...headers } });

test('Open original opens the site in the pane, switches to the text, and says when a site refuses to be shown', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const news = await fixture('news');
  const long = news.replace('</article>', `${news.match(/<p>People walked.*?<\/p>/)[0].repeat(18)}</article>`);
  const app = await openPaper(t, {
    entries: [{ id: 'open', title: 'The footbridge reopens', hoursAgo: 1 }, { id: 'locked', title: 'The ferry timetable', hoursAgo: 2 }],
    pages: {
      'https://paper.example/open': response(long),
      'https://paper.example/locked': response(long, { 'x-frame-options': 'DENY' }),
    },
  });
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/feed`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`, width: 1440, height: 900 });
  const openItem = async (title) => {
    await page.until((title) => [...document.querySelectorAll('[data-action="select-item"]')].some((b) => b.textContent.includes(title)), title);
    await page.run((title) => [...document.querySelectorAll('[data-action="select-item"]')].find((b) => b.textContent.includes(title)).click(), title);
    await page.until(() => document.querySelector('.detail-col [data-reader-toolbar] .source-link-pill'));
  };

  await openItem('The footbridge reopens');
  assert.equal(await page.run(() => document.querySelector('[data-reader-toolbar] .source-link-pill').hasAttribute('data-open-browser')), false, 'not sent to the system browser');
  await page.click('[data-reader-toolbar] .source-link-pill');
  await page.until(() => document.querySelector('.link-pane .link-page.shows-website iframe.link-page-frame'));
  assert.equal(await page.run(() => document.querySelector('dialog.link-reader').open), false, 'in the pane, not over the page');
  assert.equal(await page.run(() => document.querySelector('.link-page-frame').getAttribute('src')), 'https://paper.example/open');
  assert.equal(await page.run(() => document.querySelector('[data-link-mode]').textContent), 'Reader');
  await page.click('[data-link-mode]');
  await page.until(() => document.querySelector('.link-pane .link-page .link-page-text'));
  assert.equal(await page.run(() => document.querySelector('[data-link-mode]').textContent), 'Website');
  await page.click('[data-link-back]');
  await page.until(() => !document.querySelector('.link-pane .link-page *'));

  // A site that refuses frames: its text, and one line that says why the site itself is not shown.
  await openItem('The ferry timetable');
  await page.click('[data-reader-toolbar] .source-link-pill');
  await page.until(() => document.querySelector('.link-pane .link-page .link-page-text'));
  assert.equal(await page.run(() => document.querySelector('.link-page-refused')?.textContent), 'This site doesn’t allow being shown inside other apps.');
  assert.equal(await page.run(() => Boolean(document.querySelector('.link-page iframe, [data-link-mode]'))), false);
  assert.equal(await page.run(() => document.querySelector('.link-page-bar [data-open-browser]')?.textContent.trim()), 'Open in browser');
});
