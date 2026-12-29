// Subscriber-only and frame-blocked articles never open as a blank or broken iframe.
// Stand-in site sending X-Frame-Options, CSP frame-ancestors, cookie-bounce paywall, and paywall stubs.
import assert from 'node:assert/strict';
import test from 'node:test';

import { safeFetch } from '../server/safe-fetch.mjs';
import { fetchPage } from '../server/modules/reading/page.mjs';
import { createDestinations } from '../server/modules/reading/destinations.mjs';
import { renderArticleNews, renderArticleText } from '../src/reader/article.js';
import { renderLinkPage } from '../src/reader/linkReader.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPaper } from './server-reading-helpers.mjs';

const SUBSCRIBER_LINE = 'This article is for subscribers. Open it in your browser.';

const PAGES = {
  // 1. Paywall stub + X-Frame-Options: SAMEORIGIN + teaser lead.
  'https://gazette.example/paid-xfo': {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'SAMEORIGIN' },
    body: `<!doctype html><html><head><title>Lake ferry expansion | Gazette</title><meta property="og:site_name" content="Gazette"></head>
      <body><article><h1>Lake ferry expansion</h1><p>Canton planners unveiled the new pier timetable this morning.</p>
      <div class="paywall">Réservé aux abonnés — souscrivez un abonnement pour lire la suite.</div></article></body></html>`,
  },
  // 2. Paywall stub + CSP frame-ancestors 'none' + no teaser text.
  'https://gazette.example/paid-csp': {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" },
    body: `<!doctype html><html><head><title>Budget vote | Gazette</title><meta property="og:site_name" content="Gazette">
      <script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":false}</script></head>
      <body><div class="paywall">Subscribe to continue reading.</div></body></html>`,
  },
  // 3. Tamedia / 24heures.ch-style cookie-bounce paywall with NO X-Frame-Options or CSP.
  'https://gazette.example/paid-cookie': {
    cookieBounce: true,
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: `<!doctype html><html><head><title>Winter market report | Gazette</title><meta property="og:site_name" content="Gazette">
      <script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":false}</script></head>
      <body><article><h1>Winter market report</h1><p>Stallholders say turnout rose twelve percent over the weekend.</p>
      <div class="paywall">Subscribers only — sign in to read more.</div></article></body></html>`,
  },
  // 4. Non-paywall short stub that forbids framing via CSP frame-ancestors 'self'.
  'https://gazette.example/blocked-csp': {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "frame-ancestors 'self'" },
    body: `<!doctype html><html><head><title>Interactive map | Gazette</title><meta property="og:site_name" content="Gazette"></head>
      <body><article><p>Explore the live traffic map below.</p></article></body></html>`,
  },
  // 5. Non-paywall short stub with X-Frame-Options: ALLOW-FROM.
  'https://gazette.example/blocked-allow-from': {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'ALLOW-FROM https://gazette.example' },
    body: `<!doctype html><html><head><title>Gallery | Gazette</title><meta property="og:site_name" content="Gazette"></head>
      <body><div id="root"></div></body></html>`,
  },
};

function standInFetch() {
  const transport = async (url, { headers }) => {
    const page = PAGES[url.href];
    if (!page) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
    if (page.cookieBounce && !String(headers?.Cookie || '').includes('entitlement=1')) {
      return {
        status: 302,
        headers: { location: url.href, 'set-cookie': 'entitlement=1; Path=/; Secure' },
        body: Buffer.alloc(0),
      };
    }
    return { status: page.status, headers: page.headers, body: Buffer.from(page.body) };
  };
  const resolver = (_host, _options, done) => done(null, [{ address: '93.184.216.34', family: 4 }]);
  return (url, options = {}) => safeFetch(url, { ...options, transport, resolver });
}

test('stand-in paywall and frame-blocked pages never return a framable website and keep any fetched text', async () => {
  const ctx = { fetchFn: standInFetch(), now: Date.now };
  const dest = createDestinations(ctx, (address, signal) => fetchPage(ctx, address, { signal, opened: true }));

  const xfo = await dest.get('https://gazette.example/paid-xfo');
  assert.equal(xfo.state, 'paid');
  assert.equal(xfo.frameBlocked, true);
  assert.equal(xfo.website, '', 'never framed');
  assert.ok(xfo.blocks?.length > 0, 'teaser text preserved');
  const xfoHtml = renderLinkPage({ url: xfo.url, answer: xfo, website: false });
  assert.doesNotMatch(xfoHtml, /<iframe/);
  assert.match(xfoHtml, /Canton planners unveiled the new pier timetable/);
  assert.match(xfoHtml, new RegExp(SUBSCRIBER_LINE.replace(/\./g, '\\.')));

  const csp = await dest.get('https://gazette.example/paid-csp');
  assert.equal(csp.state, 'paid');
  assert.equal(csp.frameBlocked, true);
  assert.equal(csp.website, '');
  const cspHtml = renderLinkPage({ url: csp.url, answer: csp, website: false });
  assert.doesNotMatch(cspHtml, /<iframe/);
  assert.match(cspHtml, new RegExp(SUBSCRIBER_LINE.replace(/\./g, '\\.')));

  const cookiePaid = await dest.get('https://gazette.example/paid-cookie');
  assert.equal(cookiePaid.state, 'paid');
  assert.equal(cookiePaid.website, '', 'cookie-bounce paywall without XFO is never framed');
  assert.ok(cookiePaid.blocks?.length > 0);
  const cookieHtml = renderLinkPage({ url: cookiePaid.url, answer: cookiePaid, website: false });
  assert.doesNotMatch(cookieHtml, /<iframe/);
  assert.match(cookieHtml, /Stallholders say turnout rose twelve percent/);
  assert.match(cookieHtml, new RegExp(SUBSCRIBER_LINE.replace(/\./g, '\\.')));

  const blockedCsp = await dest.get('https://gazette.example/blocked-csp');
  assert.equal(blockedCsp.state, 'short');
  assert.equal(blockedCsp.frameBlocked, true);
  assert.equal(blockedCsp.website, '');
  const blockedCspHtml = renderLinkPage({ url: blockedCsp.url, answer: blockedCsp, website: false });
  assert.doesNotMatch(blockedCspHtml, /<iframe/);
  assert.match(blockedCspHtml, /Explore the live traffic map below\./);
  assert.match(blockedCspHtml, /The whole article could not be read here\./);
  assert.match(renderLinkPage({ url: blockedCsp.url, answer: blockedCsp, website: false, original: true }), /This site doesn’t allow being shown inside other apps\./);

  const allowFrom = await dest.get('https://gazette.example/blocked-allow-from');
  assert.equal(allowFrom.frameBlocked, true);
  assert.equal(allowFrom.website, '');

  // Feed reader also uses the subscriber sentence and omits the Website iframe button.
  const item = { id: 'feed-1', kind: 'reading', sourceUrl: 'https://gazette.example/paid-cookie', body: '' };
  const state = { isServerMode: true, getsArticles: true, isReadOnly: false, openedId: item.id, articles: { [item.id]: { state: 'paid' } } };
  const newsHtml = renderArticleNews(state, item);
  assert.match(newsHtml, new RegExp(SUBSCRIBER_LINE.replace(/\./g, '\\.')));
  assert.match(newsHtml, /data-open-browser/);
  assert.doesNotMatch(newsHtml, /toggle-publisher/, 'no Website button for a subscriber article');
  assert.doesNotMatch(renderArticleText(state, item), /No article text available/);
});

test('headless Chrome: subscriber article in Feed reader and Open original never draws a blank iframe', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const paidUrl = 'https://paper.example/paid-xfo';
  const paidHtml = `<!doctype html><html><head><title>Lake ferry expansion | Gazette</title><meta property="og:site_name" content="Gazette">
    <script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":false}</script></head>
    <body><article><h1>Lake ferry expansion</h1><p>Canton planners unveiled the new pier timetable this morning.</p>
    <div class="paywall">Réservé aux abonnés — abonnez-vous pour lire la suite.</div></article></body></html>`;
  const { origin, token, idOf } = await openPaper(t, {
    entries: [{ id: 'paid-xfo', title: 'Lake ferry expansion', text: 'Canton planners unveiled the new pier timetable this morning.' }],
    pages: {
      [paidUrl]: { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'SAMEORIGIN', 'content-security-policy': "frame-ancestors 'self'" }, body: paidHtml },
    },
  });
  const id = await idOf('Lake ferry expansion');
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(() => browser.close());
  const page = await browser.page(`${origin}/feed/read`, {
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)});`,
  });
  await page.until((itemId) => document.querySelector(`.feed-col [data-action="select-item"][data-id="${itemId}"]`), id);
  await page.click(`.feed-col [data-action="select-item"][data-id="${id}"]`);
  await page.until(() => document.querySelector('.detail-col .article-news')?.textContent.includes('This article is for subscribers.'));
  const reader = await page.run(() => ({
    iframe: Boolean(document.querySelector('.detail-col iframe')),
    text: document.querySelector('.detail-col:not(.link-pane)')?.innerText || '',
    openBrowser: document.querySelector('.detail-col .article-news [data-open-browser]')?.getAttribute('href') || '',
    websiteBtn: Boolean(document.querySelector('.detail-col [data-action="toggle-publisher"]')),
  }));
  assert.equal(reader.iframe, false, 'Feed reader renders no iframe');
  assert.equal(reader.websiteBtn, false, 'Feed reader offers no Website iframe button');
  assert.match(reader.text, /Canton planners unveiled the new pier timetable/);
  assert.match(reader.text, /This article is for subscribers\. Open it in your browser\./);
  assert.equal(reader.openBrowser, paidUrl);

  // Clicking "Open original" also never opens a blank/broken iframe: shows teaser + subscriber line + Open in browser.
  await page.click('.detail-col .source-link-pill');
  await page.until(() => document.querySelector('.link-pane .link-page-news')?.textContent.includes('This article is for subscribers.'));
  const pane = await page.run(() => ({
    iframe: Boolean(document.querySelector('.link-pane iframe')),
    text: document.querySelector('.link-pane .link-page')?.innerText || '',
    openBrowser: document.querySelector('.link-pane .link-page-bar [data-open-browser]')?.getAttribute('href') || '',
  }));
  assert.equal(pane.iframe, false, 'Open original never renders a blank/broken iframe');
  assert.match(pane.text, /Canton planners unveiled the new pier timetable/);
  assert.match(pane.text, /This article is for subscribers\. Open it in your browser\./);
  assert.equal(pane.openBrowser, paidUrl);
});
