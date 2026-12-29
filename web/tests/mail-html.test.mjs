/**
 * Security & layout tests for HTML mail rendering (four-layer defence, ported from Mac MessageBodyView / MessageRender).
 * Synthetic mail only. Written first (TDD) before the implementation.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import {
  MAIL_HTML_CSP,
  buildPlainFallbackDocument,
  prepareMailHtml,
  renderMailHtmlDocument,
  sanitiseMailHtml,
  scrubCss,
} from '../server/modules/mail/html-document.mjs';
import { renderBlocks } from '../src/reader/article.js';
import { renderMailForFocus } from '../src/places/mail/message.js';
import { repeatsTitle } from '../src/shared/sameTitle.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { PICTURE, startMailPage } from './mail-page-helpers.mjs';

/** Synthetic 48x48 teal PNG banner emblem (valid PNG bytes, zero external fetches). */
const BANNER_PNG = Buffer.from(PICTURE, 'base64');

/**
 * Every hostile-mail case required by the brief.
 * `url` uses a synthetic host (plus an optional canary origin injected for live browser tests).
 */
export function buildHostileFixtures(canaryOrigin = 'https://evil.example') {
  return [
    {
      name: 'script',
      html: `<p>Safe line</p><script>window.__xss='script';parent.__xss='script';fetch('${canaryOrigin}/script');</script>`,
      forbidden: /<script|__xss|\/script/i,
    },
    {
      name: 'onerror',
      html: `<p>Safe line</p><img src="${canaryOrigin}/err.png" onerror="window.__xss='onerror';parent.__xss='onerror'"><div onclick="window.__xss='click'" onmouseover="window.__xss='over'">Hi</div>`,
      forbidden: /\bonerror\b|\bonclick\b|\bonmouseover\b|__xss/i,
    },
    {
      name: 'svg script',
      html: `<p>Safe line</p><svg onload="window.__xss='svg'"><script>window.__xss='svg-script'</script><image href="${canaryOrigin}/svg.png" width="100" height="100"/></svg>`,
      forbidden: /<svg|<script|__xss|svg\.png/i,
    },
    {
      name: 'css url()',
      html: `<style>body{background:url('${canaryOrigin}/css-bg.png')} p{background-image:\\75 rl(${canaryOrigin}/css-esc.png)} span{background-image:image-set(url(${canaryOrigin}/css-set.png) 1x)}</style><div style="background-image:url(${canaryOrigin}/inline-bg.png);color:#222">Safe line</div>`,
      forbidden: /css-bg\.png|css-esc\.png|css-set\.png|inline-bg\.png|url\s*\(/i,
    },
    {
      name: '@import',
      html: `<style>@import url("${canaryOrigin}/import1.css"); @import "${canaryOrigin}/import2.css"; p{color:#222}</style><link rel="stylesheet" href="${canaryOrigin}/ext.css"><p>Safe line</p>`,
      forbidden: /@import|import1\.css|import2\.css|ext\.css|<link/i,
    },
    {
      name: 'meta refresh',
      html: `<head><meta http-equiv="refresh" content="0;url=${canaryOrigin}/refresh"></head><body><p>Safe line</p></body>`,
      forbidden: /http-equiv\s*=\s*["']?refresh|\/refresh/i,
    },
    {
      name: 'form',
      html: `<p>Safe line</p><form action="${canaryOrigin}/steal" method="post"><input name="secret" value="hunter2"><textarea>bad</textarea><button type="submit">Send</button></form>`,
      forbidden: /<form|<input|<textarea|<button|\/steal|hunter2/i,
    },
    {
      name: 'iframe',
      html: `<p>Safe line</p><iframe src="${canaryOrigin}/frame" srcdoc="<script>window.__xss='iframe'</script>"></iframe><object data="${canaryOrigin}/obj.swf"></object><embed src="${canaryOrigin}/emb.swf">`,
      forbidden: /<iframe|<object|<embed|\/frame|obj\.swf|emb\.swf|__xss/i,
    },
    {
      name: 'javascript: links',
      html: `<p>Safe line <a href="javascript:window.__xss='js'">Run JS</a> and <a href="  java&#x0a;script:window.__xss='js2'">Encoded JS</a></p>`,
      forbidden: /javascript:|__xss/i,
    },
    {
      name: 'data:text/html',
      html: `<p>Safe line <a href="data:text/html,<script>window.__xss='data'</script>">Data link</a><img src="data:text/html,<script>window.__xss='dataimg'</script>"><img src="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIj48L3N2Zz4="></p>`,
      forbidden: /data:text\/html|data:image\/svg|__xss/i,
    },
    {
      name: 'base href',
      html: `<head><base href="${canaryOrigin}/"></head><body><p>Safe line</p><img src="rel-pic.png" width="200" height="100"><a href="rel-link">Relative</a></body>`,
      forbidden: /<base|rel-pic\.png|href="rel-link"/i,
    },
    {
      name: 'remote images with Remote images off',
      html: `<p>Safe line</p><img src="${canaryOrigin}/hero.png" srcset="${canaryOrigin}/hero-2x.png 2x" width="600" height="300" alt="Hero photo">`,
      forbidden: /hero\.png|hero-2x\.png|<img/i,
      expectHiddenImages: 1,
    },
    {
      name: 'tracking pixel',
      html: `<p>Safe line</p><img src="${canaryOrigin}/open.gif" width="1" height="1"><img src="${canaryOrigin}/px.png" style="width:1px;height:1px"><img src="${canaryOrigin}/hid1.png" style="display:none" width="200" height="100"><img src="${canaryOrigin}/hid2.png" hidden width="200" height="100"><img src="https://pixel.evil.example/o.png"><img src="https://mail.list-manage.com/track/open.php?u=1">`,
      forbidden: /open\.gif|px\.png|hid1\.png|hid2\.png|pixel\.evil|list-manage|<img/i,
      expectHiddenImages: 0,
    },
  ];
}

/** Synthetic Substack-style newsletter fixture (invented text, zero real mail). */
export function buildSubstackFixture({ remoteBannerUrl = 'https://dispatch.example/banner.png' } = {}) {
  return `<!doctype html>
<html>
<head>
  <style>
    body { margin: 0; padding: 0; background-color: #ffffff; color: #1a1a1a; font-family: Georgia, serif; }
    .outer { width: 100%; background-color: #ffffff; }
    .col { width: 600px; max-width: 600px; margin: 0 auto; }
    .kicker { font-family: -apple-system, Helvetica, Arial, sans-serif; font-size: 12px; letter-spacing: 0.06em; text-transform: uppercase; color: #666666; }
    .cta-btn { display: inline-block; padding: 12px 24px; background-color: #ff6719; color: #ffffff; text-decoration: none; border-radius: 8px; font-family: -apple-system, sans-serif; font-weight: 600; font-size: 15px; }
    .pill-btn { display: inline-block; padding: 7px 14px; border: 1px solid #d4d4d8; border-radius: 999px; color: #222222; text-decoration: none; font-family: -apple-system, sans-serif; font-size: 13px; font-weight: 600; }
    blockquote { margin: 20px 0; padding: 4px 0 4px 18px; border-left: 3px solid #ff6719; color: #3a3a3a; font-style: italic; }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#ffffff;color:#1a1a1a;">
  <table class="outer" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#ffffff;">
    <tr>
      <td align="center" style="padding:20px 16px;">
        <table class="col" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;margin:0 auto;text-align:left;">
          <tr>
            <td style="padding-bottom:16px;border-bottom:1px solid #e5e7eb;">
              <table width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="middle">
                    <img src="data:image/png;base64,${PICTURE}" width="32" height="32" alt="Harbour Dispatch mark" style="vertical-align:middle;border-radius:6px;">
                    <span style="margin-left:8px;font-family:-apple-system,sans-serif;font-weight:700;font-size:15px;color:#111111;vertical-align:middle;">The Harbour Dispatch</span>
                  </td>
                  <td align="right" valign="middle">
                    <a class="pill-btn" href="https://dispatch.example/app" style="display:inline-block;padding:7px 14px;border:1px solid #d4d4d8;border-radius:999px;color:#222222;text-decoration:none;font-family:-apple-system,sans-serif;font-size:13px;font-weight:600;">Read in app</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:24px 0 12px;">
              <div class="kicker">Issue 48 · Coastal Notes</div>
              <h1 style="margin:8px 0 10px;font-size:28px;line-height:1.25;color:#111111;">Why Old Timber Piers Outlast Concrete</h1>
              <p style="margin:0;font-family:-apple-system,sans-serif;font-size:14px;color:#555555;">By Clara North · 15 December 2026</p>
            </td>
          </tr>
          <tr>
            <td style="padding:12px 0 20px;">
              <img src="${remoteBannerUrl}" width="600" height="220" alt="Timber pilings at low tide" style="display:block;width:100%;max-width:600px;height:auto;border-radius:8px;">
            </td>
          </tr>
          <tr>
            <td style="font-size:17px;line-height:1.65;color:#1f2328;">
              <p style="margin:0 0 16px;">Every winter storm tests the seafront in ways no scale model predicts. Along the north quay, oak pilings driven in 1894 still flex under a spring swell while reinforced piers poured fifty years later show spalling at the waterline.</p>
              <blockquote style="margin:20px 0;padding:4px 0 4px 18px;border-left:3px solid #ff6719;color:#3a3a3a;font-style:italic;">
                “A harbour structure fails the moment it refuses to bend. Salt water always wins an argument with rigid steel.”
              </blockquote>
              <p style="margin:0 0 20px;">Surveyors measured twelve municipal jetties across the estuary this autumn. Three findings stood out for anyone maintaining coastal timber work: keep iron bolts above the splash zone, inspect cross-bracing after equinox tides, and let greenheart weather uncoated.</p>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:12px 0 24px;">
              <a class="cta-btn" href="https://dispatch.example/gift" style="display:inline-block;padding:12px 24px;background-color:#ff6719;color:#ffffff;text-decoration:none;border-radius:8px;font-family:-apple-system,sans-serif;font-weight:600;font-size:15px;">Send a gift</a>
            </td>
          </tr>
          <tr>
            <td style="padding-top:16px;border-top:1px solid #e5e7eb;font-family:-apple-system,sans-serif;font-size:12px;color:#6b7280;">
              <p style="margin:0;">You are reading a synthetic test issue of The Harbour Dispatch. <a href="https://dispatch.example/archive" style="color:#2a5db0;">Browse the archive</a>.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
  <img src="https://track.dispatch.example/open.gif" width="1" height="1" alt="">
</body>
</html>`;
}

// ---- Layer 1: Server sanitiser unit tests ----------------------------------------------------------

test('server sanitiser strips every hostile vector and emits strict CSP with no remote fetches', () => {
  const fixtures = buildHostileFixtures('https://evil.example');
  for (const fx of fixtures) {
    const out = sanitiseMailHtml(fx.html, { pictures: {} });
    assert.doesNotMatch(out.html, fx.forbidden, `hostile case "${fx.name}" leaked into sanitised fragment`);
    assert.match(out.html, /Safe line/, `hostile case "${fx.name}" should preserve safe text`);
    if (fx.expectHiddenImages !== undefined) {
      assert.equal(out.hidden, fx.expectHiddenImages, `hostile case "${fx.name}" hidden image count`);
    }
    const prepared = prepareMailHtml(fx.html);
    const doc = renderMailHtmlDocument(prepared, { pictures: {}, plainText: 'Safe line' });
    assert.ok(doc.html.includes(MAIL_HTML_CSP), `hostile case "${fx.name}" must include strict CSP`);
    assert.doesNotMatch(doc.html, fx.forbidden, `hostile case "${fx.name}" leaked into full document`);
  }
});

test('CSS scrubber strips escapes, comments, @import, url(), image-set(), expression() and schemes', () => {
  const nasty = [
    "background: url('https://evil.example/a.png')",
    'background: \\75\\72\\6c(https://evil.example/b.png)',
    '/* comment */ @import url(https://evil.example/c.css); color: #333;',
    'background-image: -webkit-image-set(url(https://evil.example/d.png) 1x)',
    'width: expression(alert(1)); behavior: url(x.htc); -moz-binding: url(x.xml)',
    'content: "</style><script>alert(1)</script>"',
  ];
  for (const css of nasty) {
    const scrubbed = scrubCss(css);
    assert.doesNotMatch(scrubbed, /evil\.example|@import|url\s*\(|expression\s*\(|behavior\s*:|-moz-binding|<\/style|<script/i, css);
  }
});

test('server sanitiser preserves designed layout, valid http(s) links, and rewrites fetched images to data: URIs', () => {
  const html = buildSubstackFixture();
  const prepared = prepareMailHtml(html);
  assert.deepEqual(prepared.images, ['https://dispatch.example/banner.png'], 'only non-tracker remote image is listed');

  // With remote images off: banner becomes a layout placeholder, inline data: PNG mark stays, tracker is dropped.
  const withoutRemote = renderMailHtmlDocument(prepared, { pictures: {}, plainText: 'Fallback' });
  assert.equal(withoutRemote.hidden, 1);
  assert.doesNotMatch(withoutRemote.html, /dispatch\.example\/banner\.png/);
  assert.doesNotMatch(withoutRemote.html, /track\.dispatch\.example/);
  assert.match(withoutRemote.html, /ap-blocked/);
  assert.match(withoutRemote.html, /href="https:\/\/dispatch\.example\/gift"/);
  assert.match(withoutRemote.html, /rel="noopener noreferrer"/);
  assert.match(withoutRemote.html, /background-color:#ff6719/);

  // With server-fetched data: picture: remote banner is rewritten to data: URI.
  const dataUrl = `data:image/png;base64,${BANNER_PNG.toString('base64')}`;
  const withRemote = renderMailHtmlDocument(prepared, {
    pictures: { 'https://dispatch.example/banner.png': dataUrl },
    plainText: 'Fallback',
  });
  assert.equal(withRemote.hidden, 0);
  assert.ok(withRemote.html.includes(`src="${dataUrl}"`));
  assert.doesNotMatch(withRemote.html, /https:\/\/dispatch\.example\/banner\.png/);
});

test('fail closed: sanitiser error produces escaped plain-text document under strict CSP', () => {
  const fallback = buildPlainFallbackDocument('Hello <script>alert(1)</script> & "friends"');
  assert.match(fallback, /default-src 'none'; style-src 'unsafe-inline'/);
  assert.doesNotMatch(fallback, /<script>/);
  assert.match(fallback, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;friends&quot;/);

  // Trigger an explicit sanitisation failure via fault injection and verify fail-closed fallback.
  const failed = renderMailHtmlDocument(
    /** @type {any} */ ({ get body() { throw new Error('boom'); } }),
    { pictures: {}, plainText: 'Safe <plain> fallback' },
  );
  assert.equal(failed.fallback, true);
  assert.match(failed.html, /Safe &lt;plain&gt; fallback/);
  assert.doesNotMatch(failed.html, /<plain>/);
});

// ---- The title is said once ------------------------------------------------------------------------

test('a heading that repeats the title is recognised without case, quotes, punctuation, Re: and the name of the publication', () => {
  const heading = 'Don’t trust the harbour clock';
  for (const title of ["Don't trust the harbour clock", 'DON’T TRUST  THE HARBOUR CLOCK!', 'Fwd: Re: Don’t trust the harbour clock', '[Quay Post] Don’t trust the harbour clock',
    'Fwd: [Quay Post] Don’t trust the harbour clock', 'Don’t trust the harbour clock - Quay Post', 'Don’t trust the harbour clock | Quay Post']) assert.ok(repeatsTitle(heading, title), title);
  for (const title of ['Don’t trust the harbour master', 'Quay Post', '', '[Quay Post]']) assert.equal(repeatsTitle(heading, title), false, title);
  assert.equal(repeatsTitle('', ''), false);
});

test('the first heading of a mail is hidden when it repeats the subject, and the stored mail stays as it came', () => {
  const forwarded = '<p>Forwarded this email? <a href="https://quay.example/sub">Subscribe here</a> for more</p>';
  const shown = (html, title) => renderMailHtmlDocument(prepareMailHtml(html), { title }).html.replace(/<style>[\s\S]*?<\/style>/g, '');
  const prepared = prepareMailHtml(`${forwarded}<h1 class="post-title" style="color:#111"><a href="https://quay.example/p/clock">Don&rsquo;t trust the harbour clock</a></h1><h2>Three minutes fast</h2>`);
  const before = structuredClone(prepared);
  const doc = renderMailHtmlDocument(prepared, { title: "[Quay Post] Don't trust the harbour clock" }).html;
  assert.match(doc, /<h1 class="cp-same-title post-title" style="color:#111">/);
  assert.match(doc, /\.cp-same-title\{display:none !important\}/);
  assert.match(doc, /<h2>Three minutes fast<\/h2>/);
  assert.deepEqual(prepared, before);
  assert.match(shown(`${forwarded}<h1>The clock</h1>`, 'The clock'), /<h1 class="cp-same-title">/);
  // A logo in a heading comes before the first heading with words.
  assert.match(shown('<h1><img src="https://quay.example/logo.png" width="90" height="30"></h1><h2>The clock</h2>', 'The clock'), /<h2 class="cp-same-title">/);
  // Another heading first, another title, or no title: everything stays.
  for (const [html, title] of [['<h1>Quay Post</h1><h2>The clock</h2>', 'The clock'], ['<h1>The bell</h1>', 'The clock'], ['<h1>The clock</h1>', '']]) assert.doesNotMatch(shown(html, title), /cp-same-title/);
});

test('Focus and articles say the title once too, and keep a heading that differs', () => {
  const heading = (text) => ({ t: 'h', c: [text] });
  const focus = (words, title) => renderMailForFocus({ mail: { details: { m: { isLoaded: true, text: '', files: [], rich: [{ t: 'p', c: ['Forwarded this email? Subscribe here for more'] }, heading(words), { t: 'p', c: ['It runs fast.'] }] } }, pictures: {} }, items: [] },
    { id: 'm', kind: 'mail', title, body: '', mail: { category: 'newsletter' } });
  assert.doesNotMatch(focus('The clock', 'The clock - Quay Post'), /<h2/);
  assert.match(focus('The clock', 'The clock - Quay Post'), /It runs fast/);
  assert.match(focus('The bell', 'The clock'), /<h2[^>]*>The bell/);

  const runs = (text) => [{ text }];
  const article = (words, ahead = []) => ({ blocks: [...ahead, { type: 'h2', runs: runs(words) }, { type: 'p', runs: runs('It runs fast.') }] });
  const draw = (one, title) => renderBlocks(one, { id: 'a' }, { title });
  const same = article('“The clock”');
  assert.doesNotMatch(draw(same, 'The clock'), /<h2/);
  assert.match(draw(same, 'The clock'), /<p data-block="1"/, 'the places of the other blocks stay');
  assert.match(draw(same, 'The bell'), /<h2/, 'drawn again for another title');
  assert.match(draw(article('The clock', [{ type: 'p', runs: runs('One.') }, { type: 'p', runs: runs('Two.') }]), 'The clock'), /<h2/, 'only in the opening of the text');
});

// ---- Layers 2, 3, 4: Headless Chrome end-to-end security, layout, autosize, dark mode & links -----

test('headless Chrome: all 13 hostile fixtures trigger 0 network requests and 0 script executions', { skip: NO_BROWSER }, async (t) => {
  // Local canary trap server to catch any leaked fetch from any hostile vector.
  const canaryHits = [];
  const canary = http.createServer((req, res) => {
    canaryHits.push({ method: req.method, url: req.url, headers: req.headers });
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(BANNER_PNG);
  });
  await new Promise((resolve) => canary.listen(0, '127.0.0.1', resolve));
  t.after(() => canary.close());
  const canaryOrigin = `http://127.0.0.1:${canary.address().port}`;

  const fixtures = buildHostileFixtures(canaryOrigin);
  const home = fixtures.map((fx, i) => ({
    from: `Hostile ${i} <hostile${i}@evil.example>`,
    subject: `Hostile case: ${fx.name}`,
    ago: i + 1,
    html: fx.html,
  }));

  const app = await startMailPage({ home, withOffice: false, hasAgent: false });
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(async () => {
    await browser.close();
    await app.close();
  });

  const page = await browser.page(`${app.origin}/mail`, {
    before: `
      sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}');
      window.__xss = undefined;
    `,
  });

  // Enable CDP Network tracking to count EVERY request initiated by the page or any subframe.
  const cdpNonAppRequests = [];
  page.on('Network.requestWillBeSent', (params) => {
    const url = params.request?.url || '';
    if (!url || url.startsWith('data:') || url.startsWith('about:') || url.startsWith(app.origin)) return;
    cdpNonAppRequests.push({ url, type: params.type, initiator: params.initiator?.type });
  });
  await page.call('Network.enable');
  await page.run(() => {
    window.__observedUrls = [];
    const po = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__observedUrls.push(entry.name);
    });
    po.observe({ type: 'resource', buffered: true });
  });

  for (const fx of fixtures) {
    const title = `Hostile case: ${fx.name}`;
    await page.until((words) => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].some((row) => row.textContent.includes(words)), title);
    await page.run((words) => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].find((row) => row.textContent.includes(words)).click(), title);
    await page.until((words) => document.querySelector('.detail-title')?.textContent.includes(words), title);
    await page.until(() => {
      const f = document.querySelector('iframe.mail-frame');
      return f && f.contentDocument?.body?.textContent?.includes('Safe line');
    });

    // Give any async/meta-refresh/script attempt a moment to fire if broken.
    await new Promise((resolve) => setTimeout(resolve, 60));

    const check = await page.run(() => {
      const f = document.querySelector('iframe.mail-frame');
      const sandbox = (f?.getAttribute('sandbox') || '').split(/\s+/).filter(Boolean);
      const doc = f?.contentDocument;
      return {
        hasFrame: Boolean(f),
        hasAllowScripts: sandbox.includes('allow-scripts'),
        location: f?.contentWindow?.location?.href || '',
        parentXss: window.__xss ?? null,
        frameXss: f?.contentWindow?.__xss ?? null,
        scriptTags: doc?.querySelectorAll('script').length ?? -1,
        iframeTags: doc?.querySelectorAll('iframe, object, embed, form, svg').length ?? -1,
        baseTags: doc?.querySelectorAll('base, link, meta[http-equiv="refresh" i]').length ?? -1,
        csp: doc?.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') || '',
        externalResources: (window.__observedUrls || []).filter((u) => !u.startsWith(location.origin)),
      };
    });

    assert.equal(check.hasFrame, true, `${fx.name}: should render in iframe.mail-frame`);
    assert.equal(check.hasAllowScripts, false, `${fx.name}: allow-scripts MUST be absent`);
    assert.equal(check.location, 'about:srcdoc', `${fx.name}: iframe must stay on about:srcdoc`);
    assert.equal(check.parentXss, null, `${fx.name}: no script ran in parent`);
    assert.equal(check.frameXss, null, `${fx.name}: no script ran in iframe`);
    assert.equal(check.scriptTags, 0, `${fx.name}: zero script tags in iframe`);
    assert.equal(check.iframeTags, 0, `${fx.name}: zero iframe/object/embed/form/svg tags in iframe`);
    assert.equal(check.baseTags, 0, `${fx.name}: zero base/link/meta-refresh tags in iframe`);
    assert.ok(check.csp.includes("default-src 'none'"), `${fx.name}: strict CSP meta present`);
    assert.deepEqual(check.externalResources, [], `${fx.name}: zero external resource requests`);
  }

  assert.equal(canaryHits.length, 0, `canary trap server must receive 0 requests, got ${canaryHits.length}`);
  assert.equal(cdpNonAppRequests.length, 0, `CDP Network must observe 0 non-app requests, got ${JSON.stringify(cdpNonAppRequests)}`);
});

test('headless Chrome: Substack newsletter layout, autosize, dark mode, link click, Simplified view, Remote images Ask first, and plain-text unchanged', { skip: NO_BROWSER }, async (t) => {
  const fetchedRemote = [];
  const home = [
    {
      from: 'The Harbour Dispatch <dispatch@harbour.example>',
      subject: 'Why Old Timber Piers Outlast Concrete',
      ago: 1,
      html: buildSubstackFixture(),
    },
    {
      from: 'Night Ledger <desk@nightledger.example>',
      subject: 'Evening Shipping Bulletin',
      ago: 1.5,
      html: '<html><body style="background-color:#111318;color:#eef1f6;padding:20px;"><div style="max-width:600px;margin:0 auto;"><h1 style="color:#ffffff;">Evening Shipping Bulletin</h1><p style="color:#d6dce6;">All channel buoys are lit and reporting clear visibility across the sound.</p></div></body></html>',
    },
    {
      from: 'Odile Farrow <odile@farrow.example>',
      subject: 'Friday book stall',
      ago: 2,
      text: 'Morning!\n\nCould you take 13:00 to 16:00 on Friday? The boxes are already packed.\n\n> Are we still on for Friday?\n\nOdile',
    },
  ];
  const app = await startMailPage({
    home,
    withOffice: false,
    hasAgent: false,
    fetchFn: async (url) => {
      fetchedRemote.push(String(url));
      return { status: 200, url: String(url), headers: { 'content-type': 'image/png' }, body: BANNER_PNG };
    },
  });
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(async () => {
    await browser.close();
    await app.close();
  });

  const page = await browser.page(`${app.origin}/mail`, {
    width: 1280,
    height: 900,
    before: `
      sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}');
      window.__opened = [];
      window.open = (url, target, features) => { window.__opened.push({ url, target, features }); return null; };
    `,
  });

  const openMail = async (title) => {
    await page.until((words) => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].some((row) => row.textContent.includes(words)), title);
    await page.run((words) => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].find((row) => row.textContent.includes(words)).click(), title);
    await page.until((words) => document.querySelector('.detail-title')?.textContent.includes(words), title);
  };

  // 1. Plain-text personal mail is unchanged (no iframe, renders in .mail-text).
  await openMail('Friday book stall');
  await page.until(() => document.querySelector('.mail-text')?.textContent?.includes('boxes are already packed'));
  assert.equal(await page.run(() => document.querySelectorAll('iframe.mail-frame').length), 0, 'plain-text mail must not use iframe');

  // 2. Newsletter fixture: Remote images Ask first by default -> 0 remote fetches until clicked.
  await openMail('Why Old Timber Piers Outlast Concrete');
  await page.until(() => {
    const f = document.querySelector('iframe.mail-frame');
    return f && f.getBoundingClientRect().height > 200 && f.contentDocument?.body?.textContent?.includes('Timber Piers');
  });
  assert.equal(fetchedRemote.length, 0, 'Ask first: zero remote fetches before Show pictures');
  assert.ok(await page.run(() => document.querySelector('[data-action="mail-pictures"]') !== null), 'Ask first bar shown');

  // 3. Layout, centring, buttons, quotes, and autosize (no inner scrollbar).
  const layout = await page.run(() => {
    const f = document.querySelector('iframe.mail-frame');
    const doc = f.contentDocument;
    const win = f.contentWindow;
    const fRect = f.getBoundingClientRect();
    const col = doc.querySelector('table.col') || doc.querySelector('.cp-mail-wrap');
    const colRect = col.getBoundingClientRect();
    const cta = [...doc.querySelectorAll('a')].find((a) => a.textContent.includes('Send a gift'));
    const quote = doc.querySelector('blockquote');
    const ctaCs = win.getComputedStyle(cta);
    const quoteCs = win.getComputedStyle(quote);
    return {
      frameHeight: fRect.height,
      bodyScrollHeight: doc.body.scrollHeight,
      docOverflow: doc.documentElement.scrollHeight - doc.documentElement.clientHeight,
      colWidth: colRect.width,
      leftGap: colRect.left,
      rightGap: doc.documentElement.clientWidth - colRect.right,
      ctaBg: ctaCs.backgroundColor,
      quoteBorderLeft: quoteCs.borderLeftWidth,
    };
  });
  assert.ok(layout.colWidth <= 680 && layout.colWidth >= 300, `newsletter column capped around 680px, got ${layout.colWidth}`);
  assert.ok(Math.abs(layout.leftGap - layout.rightGap) <= 8, `newsletter centred: left=${layout.leftGap} right=${layout.rightGap}`);
  assert.ok(layout.frameHeight >= layout.bodyScrollHeight - 2, `autosize: frame=${layout.frameHeight} body=${layout.bodyScrollHeight}`);
  assert.ok(layout.docOverflow <= 4, `no inner scrollbar: overflow=${layout.docOverflow}`);
  assert.equal(layout.ctaBg, 'rgb(255, 103, 25)', 'CTA button keeps its orange colour');
  assert.equal(layout.quoteBorderLeft, '3px', 'blockquote keeps its left border');

  // 4. Plain clicks open Reader. A modified click opens a new tab. The mail iframe never navigates.
  await page.run(() => {
    const doc = document.querySelector('iframe.mail-frame').contentDocument;
    const cta = [...doc.querySelectorAll('a')].find((a) => a.textContent.includes('Send a gift'));
    cta.click();
  });
  // The page opens in the reading pane, in place of the mail (reader/linkReader.js).
  await page.until(() => document.querySelector('.link-pane .link-page [data-open-browser]')?.href === 'https://dispatch.example/gift');
  assert.equal(await page.run(() => window.__opened.length), 0);
  await page.press('Escape');
  await page.until(() => !document.querySelector('.link-pane .link-page > *'));
  await page.run(() => {
    const frame = document.querySelector('iframe.mail-frame');
    const cta = [...frame.contentDocument.querySelectorAll('a')].find((a) => a.textContent.includes('Send a gift'));
    cta.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true, button: 0 }));
  });
  const linkCheck = await page.run(() => ({
    opened: window.__opened,
    loc: document.querySelector('iframe.mail-frame').contentWindow.location.href,
  }));
  assert.equal(linkCheck.loc, 'about:srcdoc', 'iframe never navigated');
  assert.equal(linkCheck.opened.length, 1);
  assert.equal(linkCheck.opened[0].url, 'https://dispatch.example/gift');
  assert.equal(linkCheck.opened[0].target, '_blank');
  assert.match(linkCheck.opened[0].features, /noopener/);
  assert.match(linkCheck.opened[0].features, /noreferrer/);

  // Layer 3 defence: even if a non-http(s) link exists in the frame DOM, parent click interception cancels it.
  const badLinkCheck = await page.run(() => {
    const doc = document.querySelector('iframe.mail-frame').contentDocument;
    const bad = doc.createElement('a');
    bad.setAttribute('href', 'javascript:window.__xss=99');
    bad.textContent = 'bad';
    doc.body.appendChild(bad);
    bad.click();
    const bad2 = doc.createElement('a');
    bad2.setAttribute('href', 'data:text/html,<b>hi</b>');
    bad2.textContent = 'bad2';
    doc.body.appendChild(bad2);
    bad2.click();
    bad.remove();
    bad2.remove();
    return { openedCount: window.__opened.length, loc: document.querySelector('iframe.mail-frame').contentWindow.location.href };
  });
  assert.equal(badLinkCheck.openedCount, 1, 'non-http(s) links must never call window.open');
  assert.equal(badLinkCheck.loc, 'about:srcdoc', 'iframe never navigated on bad link');

  // 5. Remote images: clicking "Show pictures" fetches via server (not tracker!) and embeds as data: URI.
  await page.click('[data-action="mail-pictures"]');
  await page.until(() => {
    const imgs = [...(document.querySelector('iframe.mail-frame')?.contentDocument?.querySelectorAll('img') || [])];
    return imgs.length === 2 && imgs.every((img) => img.src.startsWith('data:image/') && img.naturalWidth > 0);
  });
  assert.deepEqual(fetchedRemote, ['https://dispatch.example/gift', 'https://dispatch.example/banner.png'], 'Reader fetches the link and Show pictures fetches only the non-tracker banner');

  // 6. Dark mode: no black on black, CTA button preserved, readable contrast.
  await page.media({ 'prefers-color-scheme': 'dark' });
  await page.until(() => {
    const doc = document.querySelector('iframe.mail-frame')?.contentDocument;
    return doc && Boolean(doc.getElementById('counterphase-reader-dark-base'));
  });
  const darkAudit = await page.run(() => {
    const f = document.querySelector('iframe.mail-frame');
    const doc = f.contentDocument;
    const win = f.contentWindow;
    const p = [...doc.querySelectorAll('p')].find((el) => el.textContent.includes('Every winter storm'));
    const h1 = doc.querySelector('h1');
    const cta = [...doc.querySelectorAll('a')].find((a) => a.textContent.includes('Send a gift'));
    return {
      bodyBg: win.getComputedStyle(doc.body).backgroundColor,
      pColor: win.getComputedStyle(p).color,
      h1Color: win.getComputedStyle(h1).color,
      ctaBg: win.getComputedStyle(cta).backgroundColor,
      ctaColor: win.getComputedStyle(cta).color,
    };
  });
  assert.notEqual(darkAudit.bodyBg, 'rgb(255, 255, 255)', 'dark mode darkened white newsletter background');
  assert.notEqual(darkAudit.pColor, 'rgb(0, 0, 0)', 'never black text on dark background');
  assert.notEqual(darkAudit.h1Color, 'rgb(0, 0, 0)', 'heading never black on dark background');
  assert.notEqual(darkAudit.bodyBg, darkAudit.pColor, 'text and background must contrast');

  // Native-dark newsletter stays dark without being washed out or inverted to light.
  await openMail('Evening Shipping Bulletin');
  await page.until(() => document.querySelector('iframe.mail-frame')?.contentDocument?.body?.textContent?.includes('channel buoys'));
  const nativeDark = await page.run(() => {
    const f = document.querySelector('iframe.mail-frame');
    const doc = f.contentDocument;
    const win = f.contentWindow;
    const p = doc.querySelector('p');
    const wrap = doc.querySelector('.cp-mail-wrap > div');
    return {
      bg: win.getComputedStyle(wrap).backgroundColor,
      color: win.getComputedStyle(p).color,
    };
  });
  assert.equal(nativeDark.bg, 'rgb(17, 19, 24)', 'native-dark newsletter keeps its own dark surface');
  assert.equal(nativeDark.color, 'rgb(214, 220, 230)', 'native-dark newsletter keeps its own light ink');

  await openMail('Why Old Timber Piers Outlast Concrete');
  await page.until(() => document.querySelector('iframe.mail-frame')?.contentDocument?.body?.textContent?.includes('Timber Piers'));

  // 7. Focus in the toolbar shows the text alone, and Escape brings the HTML iframe back.
  await page.click('[data-mail-toolbar] [data-action="open-focus"]');
  await page.until(() => document.querySelector('.focus .mail-text')?.textContent?.includes('Every winter storm') && !document.querySelector('iframe.mail-frame'));
  await page.press('Escape');
  await page.until(() => document.querySelector('iframe.mail-frame'));

  assert.deepEqual(page.problems, []);
});
