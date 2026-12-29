import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { readOpml, writeOpml } from '../server/modules/sources/opml.mjs';
import { NO_BROWSER } from './browser.mjs';
import { openNewPage, openNewServer } from './new-server-helpers.mjs';
import { article } from './server-choices-helpers.mjs';

const feeds = [{ url: 'https://paper.example/feed?a=1&b=2', title: 'Paper & "Ink"' }];
const route = '/api/sources/export';

test('OPML export round-trips public feed names and URLs and omits other sources', () => {
  const sources = [
    { address: feeds[0].url, title: feeds[0].title },
    { address: 'https://paper.example/subscribed?token=placeholder', title: 'Secret fixture' },
    { address: 'http://127.0.0.1/feed', title: 'Local fixture' },
    { address: '@writer@example.social', title: 'Social account' },
    { address: 'https://paper.example/off', off: true, title: 'Switched off' },
  ];
  const xml = writeOpml(sources);
  assert.match(xml, /<opml version="2.0">/);
  assert.match(xml, /Paper &amp; &quot;Ink&quot;/);
  assert.ok(!xml.includes('placeholder'));
  assert.deepEqual(readOpml(xml).feeds, feeds);
  assert.equal(writeOpml(sources.slice(1)), '');
});

test('Only the person can export sources, and exporting fetches no feeds', async (t) => {
  const app = await openNewServer(t, { feeds });
  const result = await app.person(route);
  assert.equal(result.status, 200);
  assert.deepEqual(readOpml(result.body.text).feeds, feeds);
  assert.equal((await app.agent(route)).status, 403);
  assert.equal(app.internet.requests.length, 0);
  await app.person('/api/sources/remove', { id: feeds[0].url });
  assert.equal((await app.person(route)).body.text, '');
});

test('OPML export leaves out an otherwise public feed marked private', async (t) => {
  const [{ url }] = feeds;
  const now = Date.now();
  const app = await openNewServer(t, {
    feeds,
    seed: (store) => store.recordFetch(url, [{ ...article(1), publishedAt: now }], { lastSuccessAt: now }),
  });
  const id = await app.idOf('Article 1');
  assert.ok(id);
  const changed = await app.person('/api/choices/private', { id, private: true, alwaysFor: 'sender' });
  assert.equal(changed.status, 200);
  assert.equal((await app.person(route)).body.text, '');
});

test('Sources downloads an OPML file on desktop and phone', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const app = await openNewServer(t, { feeds });
  const shots = process.env.COUNTERPHASE_MAC_PARITY_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await openNewPage(t, app, '/settings#feed.sources', { width, height });
    const download = path.join(app.dataDir, 'counterphase-feeds.opml');
    await page.call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: app.dataDir });
    const manage = '#control-feed\\.sources';
    // The link scrolls to its setting in the frame after the page is drawn. A click before that lands on another row.
    await page.until(() => document.querySelector('#setting-feed\\.sources.is-target'));
    await page.run(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve)))));
    await page.click(manage);
    await page.until(() => document.querySelector('.src-list')?.textContent.includes('Paper & "Ink"'));
    if (shots) await page.picture(path.join(shots, `sources-export-opml-${width}.png`));
    await page.click('#src-export');
    const end = Date.now() + 5000;
    let text = '';
    while (!text && Date.now() < end) {
      text = await readFile(download, 'utf8').catch(() => '');
      if (!text) await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.deepEqual(readOpml(text).feeds, feeds);
    await rm(download);
    await page.press('Escape');
    await page.until((selector) => !document.querySelector('.src-dialog') && document.activeElement?.matches(selector), manage);
    await page.close();
  }
});
