// In Chrome: newsletters in the sender's layout cannot run script, reach the app or load anything remote while pictures
// are off; links open in the reading pane; a site shown in the pane is locked in its own opaque origin.
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';
import { DIGEST_TITLE, FINAL, LINKS, NEWSLETTER_MAILS, SUBSTACK_TITLE, fixtureFetch, sortReadingPaneMail } from './reading-pane-fixture.mjs';

const HOSTILE_TITLE = 'Weekend market letter';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A newsletter that tries every way out of its frame. `trap` is a local server that counts any request that leaks. */
const hostileLetter = (trap) => `<html><head>
<meta http-equiv="refresh" content="0;url=${trap}/refresh">
<base href="${trap}/">
<link rel="stylesheet" href="${trap}/sheet.css">
<style>@import url(${trap}/import.css); .hero{background:url(${trap}/bg.png)} @font-face{font-family:x;src:url(${trap}/font.woff)}</style>
<script>window.__xss = 'head'; parent.__xss = 'head'; fetch('${trap}/script');</script>
</head><body onload="parent.__xss='onload'">
<table role="presentation" width="600"><tr><td class="hero" style="background-image:url(${trap}/inline.png)">
<img src="${trap}/pixel.gif" width="1" height="1" alt="">
<img src="https://pics.example/market.png" srcset="${trap}/srcset.png 2x" alt="Stalls on the quay">
<picture><source srcset="${trap}/source.png"><img src="${trap}/picture.png" alt=""></picture>
<svg><image href="${trap}/svg.png"/><script>parent.__xss='svg'</script></svg>
<iframe src="${trap}/frame"></iframe><object data="${trap}/object"></object><embed src="${trap}/embed">
<video poster="${trap}/poster.png" src="${trap}/video.mp4"></video><audio src="${trap}/audio.mp3"></audio>
<p>Safe line: the weekend market opens at eight.</p>
<p><a id="story" href="${LINKS.tracked}" target="_top">Read about the footbridge</a></p>
<p><a id="script-link" href="javascript:parent.__xss='href'">Prices</a> <a id="data-link" href="data:text/html,<script>parent.__xss='data'</script>">Map</a></p>
<p><img src="x" onerror="parent.__xss='onerror'" alt=""></p>
<form id="form" action="${trap}/form" method="post"><input name="email" value="reader@example.invalid"><button id="submit">Sign up</button></form>
</td></tr></table></body></html>`;

/** A site shown in the pane that tries to reach the app around it. It reports what it managed to its parent. */
const hostileSite = (app, trap) => `<!doctype html><body><h1>Fish market prices</h1><script>
const report = {};
const attempt = (name, fn) => { try { report[name] = String(fn()); } catch (err) { report[name] = 'blocked: ' + err.name; } };
attempt('parentDocument', () => parent.document.title);
attempt('parentToken', () => parent.sessionStorage.getItem('counterphase.web.server.token.v1'));
attempt('ownStorage', () => sessionStorage.length);
attempt('localStorage', () => localStorage.length);
attempt('cookie', () => document.cookie);
attempt('origin', () => self.origin);
attempt('popup', () => window.open('${trap}/popup'));
attempt('topNavigation', () => { top.location.href = '${trap}/top'; return 'tried'; });
attempt('form', () => { const f = document.createElement('form'); f.action = '${trap}/form'; f.method = 'post'; document.body.append(f); f.submit(); return 'tried'; });
fetch('${app}/api/mail/settings').then((r) => r.text()).then((text) => { report.appApi = 'read: ' + text.slice(0, 40); }, (err) => { report.appApi = 'blocked: ' + err.name; })
  .finally(() => parent.postMessage({ hostileSite: report }, '*'));
</script></body>`;

async function startWorld(t, { sites = {} } = {}) {
  const trapHits = [];
  const trapServer = http.createServer((req, res) => {
    trapHits.push(req.url);
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('caught');
  });
  await new Promise((resolve) => trapServer.listen(0, '127.0.0.1', resolve));
  t.after(() => trapServer.close());
  const trap = `http://127.0.0.1:${trapServer.address().port}`;
  const app = await startMailPage({
    withOffice: false, draftsOnly: true, fetchFn: fixtureFetch(), modules: [aiStandIn(sortReadingPaneMail)],
    home: [{ from: 'Quay Market <letters@quaymarket.example>', subject: HOSTILE_TITLE, ago: 1, html: hostileLetter(trap), headers: { 'List-Id': '<market.quaymarket.example>' } }, ...NEWSLETTER_MAILS],
  });
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(async () => {
    await browser.close();
    await app.close();
  });
  const page = await browser.page(null, {
    before: `(() => { if (location.origin !== ${JSON.stringify(app.origin)}) return; sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)}); window.__xss = undefined; })();`,
  });
  // Every request that is not for the app itself, the frame's included.
  const outside = [];
  page.on('Network.requestWillBeSent', ({ request }) => {
    const url = request?.url || '';
    if (url && !/^(data|about|blob):/.test(url) && !url.startsWith(app.origin)) outside.push(url);
  });
  await page.call('Network.enable');
  // The sites a link leads to, served by the test in place of the network.
  const pages = { ...sites };
  for (const [url, html] of Object.entries(pages)) pages[url] = typeof html === 'function' ? html(app.origin, trap) : html;
  if (Object.keys(pages).length) {
    await page.call('Fetch.enable', { patterns: Object.keys(pages).map((urlPattern) => ({ urlPattern })) });
    page.on('Fetch.requestPaused', ({ requestId, request }) => void page.call('Fetch.fulfillRequest', {
      requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/html' }], body: Buffer.from(pages[request.url] || '').toString('base64'),
    }).catch(() => {}));
  }
  await page.goTo(`${app.origin}/mail`);
  await page.until(() => document.querySelector('.route-design.app'));
  const open = async (subject) => {
    await page.until((words) => [...document.querySelectorAll('.open[data-id]')].some((row) => row.textContent.includes(words)), subject);
    await page.run((words) => [...document.querySelectorAll('.open[data-id]')].find((row) => row.textContent.includes(words)).click(), subject);
    await page.until((words) => document.querySelector('.detail-col:not(.link-pane) .detail-title')?.textContent.includes(words), subject);
  };
  const paneReady = () => page.until(() => {
    const pane = document.querySelector('.link-pane .link-page');
    return pane?.children.length && !pane.querySelector('[role=status]') ? document.querySelector('.link-page-site')?.textContent || 'shown' : '';
  }, 20_000);
  return { app, page, open, paneReady, outside, trapHits, trap };
}

test('headless Chrome: a hostile newsletter in the sender’s layout runs no script, loads nothing and its links open in the pane', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const { app, page, open, paneReady, outside, trapHits } = await startWorld(t);
  await open(HOSTILE_TITLE);
  await page.until(() => document.querySelector('.detail-col iframe.mail-frame')?.contentDocument?.body?.textContent.includes('Safe line'), 15_000);
  await wait(500);
  const frame = await page.run((token) => {
    const f = document.querySelector('.detail-col iframe.mail-frame');
    const doc = f.contentDocument;
    return {
      sandbox: f.getAttribute('sandbox'),
      location: f.contentWindow.location.href,
      parentXss: window.__xss ?? null,
      frameXss: f.contentWindow.__xss ?? null,
      csp: doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '',
      dangerous: doc.querySelectorAll('script, iframe, object, embed, form, svg, base, link, meta[http-equiv="refresh" i], video, audio, picture source').length,
      handlers: [...doc.querySelectorAll('*')].flatMap((el) => [...el.attributes].map((a) => a.name)).filter((name) => /^on/i.test(name)).length,
      remote: [...doc.querySelectorAll('[src], [srcset], [poster], [href]')].flatMap((el) => ['src', 'srcset', 'poster'].map((name) => el.getAttribute(name) || ''))
        .filter((value) => value && !value.startsWith('data:')),
      hasToken: Boolean(token) && f.srcdoc.includes(token),
      scriptLinks: [...doc.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).filter((href) => !/^(https?:|mailto:|#)/i.test(href)),
    };
  }, app.token);
  assert.equal(frame.sandbox, 'allow-same-origin', 'scripts, forms, popups and navigation of the top page stay off');
  assert.equal(frame.location, 'about:srcdoc');
  assert.equal(frame.parentXss, null, 'no script ran in the app');
  assert.equal(frame.frameXss, null, 'no script ran in the frame');
  assert.match(frame.csp, /default-src 'none'; img-src data:;.*script-src 'none'/);
  assert.equal(frame.dangerous, 0, 'no script, frame, form, base, refresh or media element is left');
  assert.equal(frame.handlers, 0, 'no event handler attribute is left');
  assert.deepEqual(frame.remote, [], 'no remote address is left while pictures are off');
  assert.equal(frame.hasToken, false, 'the frame never holds the app’s token');
  assert.deepEqual(frame.scriptLinks, [], 'no javascript: or data: link is left');

  // Clicking the links: the script and data links do nothing, the real one opens in the pane, and the frame never navigates.
  for (const id of ['script-link', 'data-link']) {
    await page.run((which) => document.querySelector('.detail-col iframe.mail-frame').contentDocument.getElementById(which)?.click(), id);
  }
  await wait(300);
  assert.equal(await page.run(() => window.__xss ?? null), null);
  assert.equal(await page.run(() => Boolean(document.querySelector('.link-pane .link-page > *'))), false, 'a link with no web address opens nothing');
  await page.run(() => document.querySelector('.detail-col iframe.mail-frame').contentDocument.getElementById('story').click());
  assert.equal(await paneReady(), 'The Quay Post', 'the header names the site, not the tracker');
  const opened = await page.run(() => ({
    path: location.pathname,
    frame: document.querySelector('.detail-col:not(.link-pane) iframe.mail-frame').contentWindow.location.href,
    focus: document.activeElement.getAttribute('aria-label'),
    browser: document.querySelector('.link-page-bar [data-open-browser]')?.href,
    dialog: Boolean(document.querySelector('dialog.link-reader[open]')),
  }));
  assert.deepEqual(opened, { path: '/mail', frame: 'about:srcdoc', focus: 'Back to the mail', browser: FINAL.footbridge, dialog: false });
  await page.press('Escape');
  await page.until(() => !document.querySelector('.link-pane .link-page > *'));
  assert.equal(await page.run(() => document.activeElement.tagName === 'IFRAME' && document.activeElement.contentDocument.activeElement.id), 'story', 'focus returns to the link');

  // Submitting the sign-up button goes nowhere.
  await page.run(() => document.querySelector('.detail-col iframe.mail-frame').contentDocument.querySelector('button')?.click());
  await wait(300);

  // The well-behaved newsletters, with pictures off, load nothing either.
  for (const { subject } of NEWSLETTER_MAILS.slice(0, 3)) {
    await open(subject);
    await page.until(() => document.querySelector('.detail-col:not(.link-pane) iframe.mail-frame')?.contentDocument?.body?.textContent.trim().length > 40, 15_000);
  }
  await wait(500);
  assert.deepEqual(trapHits, [], 'nothing reached the trap server');
  assert.deepEqual(outside, [], 'the page made no request outside the app');
});

test('headless Chrome: a site shown in the pane is locked in its own origin, and the pane keeps the place in the mail', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const { page, open, paneReady, trapHits } = await startWorld(t, { sites: { [FINAL.ferry]: hostileSite } });
  await page.run(() => {
    window.__reports = [];
    window.addEventListener('message', ({ data }) => data?.hostileSite && window.__reports.push(data.hostileSite));
  });
  await open(DIGEST_TITLE);
  await page.until(() => document.querySelector('.detail-col iframe.mail-frame')?.contentDocument?.querySelector('a[href*="ferry3"]'), 15_000);
  await wait(500);
  const before = await page.run(() => {
    const link = document.querySelector('.detail-col iframe.mail-frame').contentDocument.querySelector('a[href*="ferry3"]');
    link.scrollIntoView({ block: 'center' });
    const scroller = [document.querySelector('.detail-col:not(.link-pane)'), ...document.querySelectorAll('.detail-col:not(.link-pane) *')]
      .find((el) => el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY));
    const top = scroller.scrollTop;
    link.click();
    return top;
  });
  assert.ok(before > 100, 'the link sits below the top of the mail');
  assert.equal(await paneReady(), 'Quay Ferries');
  const shown = await page.run(() => {
    const f = document.querySelector('.link-page-frame');
    return { sandbox: f?.getAttribute('sandbox'), credentialless: f?.hasAttribute('credentialless'), referrer: f?.getAttribute('referrerpolicy'), src: f?.getAttribute('src'),
      reader: getComputedStyle(document.querySelector('.detail-col:not(.link-pane)')).visibility };
  });
  assert.deepEqual(shown, { sandbox: 'allow-scripts', credentialless: true, referrer: 'no-referrer', src: FINAL.ferry, reader: 'hidden' });
  const report = await page.until(() => window.__reports[0], 15_000);
  assert.match(report.parentDocument, /^blocked/, 'cannot read the app’s page');
  assert.match(report.parentToken, /^blocked/, 'cannot read the app’s token');
  assert.match(report.ownStorage, /^blocked/, 'has no storage of its own: its origin is opaque');
  assert.match(report.localStorage, /^blocked/);
  assert.match(report.cookie, /^blocked|^$/);
  assert.equal(report.origin, 'null');
  assert.equal(report.popup, 'null', 'cannot open a window');
  assert.match(report.topNavigation, /^blocked/, 'cannot navigate the app');
  assert.match(report.appApi, /^blocked/, 'cannot read the app’s API');
  await wait(500);
  assert.equal(await page.run(() => location.pathname), '/mail', 'cannot move the app away');
  assert.deepEqual(trapHits, [], 'the popup, the top navigation and the form went nowhere');

  // Back by the browser's own Back returns to the same place in the mail.
  await page.run(() => history.back());
  await page.until(() => !document.querySelector('.link-pane .link-page > *'));
  await wait(300);
  const after = await page.run(() => {
    const scroller = [document.querySelector('.detail-col:not(.link-pane)'), ...document.querySelectorAll('.detail-col:not(.link-pane) *')]
      .find((el) => el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY));
    return { top: scroller.scrollTop, reader: getComputedStyle(document.querySelector('.detail-col:not(.link-pane)')).visibility };
  });
  assert.deepEqual(after, { top: before, reader: 'visible' });

  // Focus has only the text, and leaving it brings the sender's layout back.
  await open(SUBSTACK_TITLE);
  await page.until(() => document.querySelector('.detail-col:not(.link-pane) iframe.mail-frame'));
  await page.run(() => document.querySelector('[data-action="open-focus"]').click());
  await page.until(() => document.querySelector('.focus .mail-text p'));
  const reading = await page.run(() => ({ frame: Boolean(document.querySelector('.focus iframe')), text: document.querySelector('.focus').innerText }));
  assert.equal(reading.frame, false);
  assert.doesNotMatch(reading.text, /READ IN APP|Restack/);
  await page.press('Escape');
  await page.until(() => document.querySelector('.detail-col:not(.link-pane) iframe.mail-frame'));
});
