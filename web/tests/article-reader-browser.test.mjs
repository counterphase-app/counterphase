import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import ask from '../server/modules/ask/index.mjs';
import layoutModule from '../server/modules/layout/index.mjs';
import { EVENTS } from '../server/contract.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { FEED, openPaper, paper, png } from './server-reading-helpers.mjs';

const ARTICLE = 'https://quay.example/footbridge';
const POST = 'https://posts.example/@rosa/123';
const DESTINATION = 'https://notebook.example/clock';
const BLOCKED = 'https://notebook.example/unavailable';
const fixture = (name) => fs.readFile(new URL(`fixtures/article-reader/${name}.html`, import.meta.url), 'utf8');
const response = (body, headers = {}) => ({ body, headers: { 'content-type': 'text/html', ...headers } });

async function prepare(t) {
  const news = await fixture('news');
  const blog = await fixture('blog');
  const long = news.replace('</article>', `${news.match(/<p>People walked.*?<\/p>/)[0].repeat(18)}</article>`);
  const entries = [{ id: 'note', title: ARTICLE, text: `The tide was high when they opened the footbridge. ${ARTICLE}`, hoursAgo: 1 },
    { id: 'queued', title: 'Morning edition', text: 'The harbour edition is ready.', hoursAgo: 2 }];
  return openPaper(t, {
    entries, modules: [ask, layoutModule], pages: {
      [FEED.url]: paper(entries).replace('https://paper.example/note', POST),
      [ARTICLE]: response(long),
      [DESTINATION]: response(blog),
      [BLOCKED]: { status: 403, body: '', headers: { 'x-frame-options': 'DENY' } },
      'https://quay.example/footbridge.png': { body: png(), headers: { 'content-type': 'image/png' } },
      'https://paper.example/queued': response(long),
    },
  });
}

/** Far down a long text the card is still behind it, the actions are still above it and the Ask field still below it. */
async function staysFramed(page) {
  const seen = await page.run(async () => {
    const pane = document.querySelector('.detail-col:not(.link-pane)');
    // An item that was opened just now is put at its top once, after its layout.
    for (let tries = 0; tries < 10; tries += 1) {
      pane.scrollTop = 1500;
      await new Promise((resolve) => { setTimeout(resolve, 100); });
      if (pane.scrollTop === 1500) break;
    }
    const box = pane.getBoundingClientRect();
    const middle = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    const card = pane.querySelector('.rd');
    let behind = middle;
    while (behind && getComputedStyle(behind).backgroundColor === 'rgba(0, 0, 0, 0)') behind = behind.parentElement;
    const save = pane.querySelector('[data-reader-toolbar] [data-action="save"]');
    const button = save.getBoundingClientRect();
    const found = {
      scrolled: pane.scrollTop,
      isText: card.contains(middle),
      isOnCard: card.contains(behind) && getComputedStyle(behind).backgroundColor === getComputedStyle(card).backgroundColor,
      isSaveInFront: save.contains(document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2)),
      askGap: Math.round(box.bottom - pane.querySelector('#reader-ask-form').getBoundingClientRect().bottom),
      scrollers: [card, ...card.querySelectorAll('.bx, .qr')].filter((part) => /auto|scroll/.test(getComputedStyle(part).overflowY)).length,
    };
    pane.scrollTop = 0;
    return found;
  });
  assert.equal(seen.scrolled, 1500);
  assert.ok(seen.isText && seen.isOnCard && seen.isSaveInFront, JSON.stringify(seen));
  assert.ok(seen.askGap >= 0 && seen.askGap <= 40, JSON.stringify(seen));
  assert.equal(seen.scrollers, 0, 'only the pane scrolls');
}

test('Chrome fetches the Feed pane after a stay, and shows an RSS post above its linked article', { skip: NO_BROWSER }, async (t) => {
  const app = await prepare(t);
  assert.equal((await app.person('/api/layout/change', { askBarOpen: true })).status, 200);
  assert.ok(app.port > 4950);
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const before = `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`;
  const shots = process.env.COUNTERPHASE_ARTICLE_READER_SHOTS;
  if (shots) await fs.mkdir(shots, { recursive: true });

  for (const width of [1440, 390]) {
    const page = await browser.page(`${app.origin}/feed`, { before, width, height: width === 390 ? 844 : 900 });
    const row = '.lp [data-feed-type="post"]';
    await page.until((row) => document.querySelector(row), row);
    if (width === 390) await page.click(`${row} .open`);
    await page.until(() => document.querySelector('.linked-article .is-whole'));
    assert.equal(await page.run(() => document.querySelector('.linked-title').textContent), 'Harbour footbridge reopens');
    assert.equal(await page.run(() => document.querySelector('.post-link .linked-source').textContent), 'Quay Gazette');
    assert.equal(await page.run(() => document.querySelector('.post-words').textContent.includes('quay.example')), false, 'the card stands in for the bare address');
    assert.equal(await page.run((row) => document.querySelector(row).innerText.includes('https://'), row), false);
    assert.equal(app.asked(POST), 0);
    assert.equal(app.asked(ARTICLE), 1);
    if (width === 1440) assert.equal(await page.run(() => location.search), '');
    await page.run(() => document.querySelector('.linked-article figure').scrollIntoView({ block: 'center' }));
    await page.until(() => document.querySelector('.linked-article figure img'));
    assert.match(await page.run(() => getComputedStyle(document.querySelector('.linked-article .article-text')).fontFamily), /Source Serif/);
    const toast = '[data-action="dismiss-toast"]';
    if (await page.run((selector) => document.querySelector(selector)?.checkVisibility(), toast)) await page.click(toast);
    await staysFramed(page);
    if (shots) await page.picture(path.join(shots, `linked-post-${width}.png`));

    const articleLink = '.linked-article a[href*="notebook.example"]';
    await page.run((selector) => document.querySelector(selector).scrollIntoView({ block: 'center' }), articleLink);
    await page.click(articleLink);
    // The linked page takes the place of the open item in the reading pane, not a sheet over it.
    await page.until(() => document.querySelector('.link-pane .link-page .article-text pre'));
    assert.equal(await page.run(() => document.querySelector('dialog.link-reader').open), false);
    assert.equal(await page.run(() => document.querySelector('.link-page h2').textContent), 'Notes from the clock room');
    assert.equal(await page.run(() => document.querySelector('[data-link-mode]').textContent), 'Website');
    assert.equal(await page.run(() => getComputedStyle(document.querySelector('.detail-col:not(.link-pane)')).visibility), 'hidden');
    assert.equal(await page.run(() => document.activeElement.matches('[data-link-back]')), true);
    assert.equal(await page.run(() => location.pathname), '/feed');
    if (shots) await page.picture(path.join(shots, `in-app-reader-${width}.png`));
    if (width === 1440) {
      await page.call('Fetch.enable', { patterns: [{ urlPattern: DESTINATION }] });
      page.on('Fetch.requestPaused', ({ requestId }) => {
        void page.call('Fetch.fulfillRequest', {
          requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/html' }],
          body: Buffer.from('<!doctype html><p>Local website fixture</p>').toString('base64'),
        }).catch(() => {});
      });
      await page.click('[data-link-mode]');
      assert.deepEqual(await page.run(() => {
        const frame = document.querySelector('.link-page iframe');
        return [frame.src, frame.getAttribute('sandbox'), frame.referrerPolicy, frame.hasAttribute('credentialless')];
      }), [DESTINATION, 'allow-scripts', 'no-referrer', true]);
      await page.click('[data-link-mode]');
      await page.until(() => document.querySelector('.link-pane .link-page pre'));
    }
    const beforeBack = await page.run(() => document.querySelector('.detail-col').scrollTop);
    if (width === 1440) await page.press('Escape');
    else await page.click('[data-link-back]');
    await page.until(() => !document.querySelector('.link-pane .link-page > *'));
    assert.equal(await page.run(() => document.querySelector('.detail-col').scrollTop), beforeBack);
    assert.equal(await page.run(() => document.activeElement.textContent), 'Read the notebook');

    await page.run(() => history.forward());
    await page.until(() => document.querySelector('.link-pane .link-page pre'));
    await page.run(() => history.back());
    await page.until(() => !document.querySelector('.link-pane .link-page > *'));
    await page.close();
  }
});

test('Chrome uses the same Reader for protected mail links and tells the person when Website is refused', { skip: NO_BROWSER }, async (t) => {
  const app = await prepare(t);
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/feed`, {
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`,
  });
  await page.until(() => document.querySelector('.lp [data-feed-type="post"]'));
  const detail = await page.run(async (url) => {
    const { syncMailFrames } = await import('/src/places/mail/frame.js');
    const iframe = document.createElement('iframe');
    iframe.className = 'mail-frame';
    iframe.setAttribute('sandbox', 'allow-same-origin');
    iframe.srcdoc = `<a href="${url}">A newsletter link</a>`;
    document.body.append(iframe);
    await new Promise((resolve) => iframe.addEventListener('load', resolve, { once: true }));
    syncMailFrames(document.body, { theme: 'paper', mail: {} });
    iframe.contentDocument.querySelector('a').click();
    return iframe.getAttribute('sandbox');
  }, BLOCKED);
  assert.equal(detail, 'allow-same-origin');
  // The site refused the server and forbids framing: one sentence, and the way to the browser.
  await page.until(() => document.querySelector('.link-page .link-page-news')?.innerText === 'This site declined the request.');
  assert.equal(await page.run(() => Boolean(document.querySelector('[data-link-mode]'))), false);
  assert.equal(await page.run(() => Boolean(document.querySelector('.link-page iframe'))), false);
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('.link-page [data-open-browser]')].map((link) => link.href)), [BLOCKED]);
  await page.press('Escape');
  await page.until(() => !document.querySelector('.link-page > *'));
});

test('a page grants one real fetch-ahead request and a summary consumer can read the stored article', async (t) => {
  const news = await fixture('news');
  const layout = { id: 'layout', start: async () => ({ status: () => ({ wholeArticles: true, interests: [] }) }) };
  const ai = { id: 'ai', start: async () => ({ status: () => ({ sortingJobs: { feed: { state: 'off' } } }), decorate: (items) => items.map((item) => ({ ...item, sortState: 'provisional' })) }) };
  const app = await openPaper(t, {
    entries: [{ id: 'queued', title: 'Harbour footbridge reopens' }], modules: [layout, ai],
    pages: { 'https://paper.example/queued': response(news) },
  });
  const id = await app.idOf('Harbour footbridge reopens');
  const stored = [];
  app.store.events.on(EVENTS.articleStored, (entry) => stored.push(entry));
  const connection = { online: true, metered: false, ids: [id] };
  assert.equal((await app.agent('/api/reading/fetch-ahead', connection)).status, 403);
  assert.equal((await app.person('/api/reading/fetch-ahead', { ...connection, online: false })).status, 200);
  assert.equal((await app.person('/api/reading/fetch-ahead', { ...connection, ids: [] })).status, 200);
  assert.equal(app.asked('https://paper.example/queued'), 0);
  assert.equal((await app.person('/api/reading/fetch-ahead', connection)).status, 200);
  assert.deepEqual(stored, [{ id }]);
  assert.equal(app.asked('https://paper.example/queued'), 1);
  assert.match(app.inside.articleTextOf(id), /high tide/);
  assert.equal((await app.person(`/api/reading/article?id=${id}`)).body.state, 'ready');
  assert.equal(app.asked('https://paper.example/queued'), 1);
  assert.equal((await app.person('/api/choices/private', { id, private: true })).status, 200);
  assert.equal(app.inside.articleTextOf(id), undefined);
});

test('desktop Cards keeps the Feed preview beside the list and fetches after keyboard selection', { skip: NO_BROWSER }, async (t) => {
  const app = await prepare(t);
  assert.equal((await app.person('/api/layout/change', { askBarOpen: true })).status, 200);
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/feed`, {
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`,
  });
  await page.until(() => document.querySelector('.lp [data-feed-type="post"]'));
  const presentation = '[data-action="feed-presentation"]';
  await page.click(`${presentation}[data-view="list"]`);
  await page.until(() => document.querySelector('[data-feed-type][data-presentation="list"]'));
  await page.click(`${presentation}[data-view="cards"]`);
  await page.until(() => document.querySelector('[data-action="feed-presentation"][data-view="cards"][aria-pressed="true"]')
    && document.querySelector('.priority-list .pc') && document.querySelector('.detail-col .route-feed-reader, .detail-col.route-feed-reader'));
  const columns = await page.run(() => {
    const list = document.querySelector('.feed-col').getBoundingClientRect();
    const reader = document.querySelector('.detail-col').getBoundingClientRect();
    return { list: list.width, reader: reader.width, gap: reader.left - list.right };
  });
  assert.ok(columns.list > 0 && columns.reader > 0 && columns.gap >= -1, JSON.stringify(columns));
  await page.press('j');
  await page.until(() => document.querySelector('.detail-col .detail-title')?.textContent === 'Morning edition');
  await page.until(() => document.querySelector('.detail-col .article-text.is-whole'));
  await staysFramed(page);
  assert.equal(app.asked('https://paper.example/queued'), 1);
  assert.equal(await page.run(() => location.search), '');
});
