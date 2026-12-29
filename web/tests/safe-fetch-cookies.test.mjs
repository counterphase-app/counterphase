// Per-chain cookie jar safety in safe-fetch.mjs and browser-only gate handling (JS challenge, consent wall, sign-in).
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { MAX_OPENED_REDIRECTS, MAX_REDIRECTS, requestOnce, safeFetch } from '../server/safe-fetch.mjs';
import { fetchPage } from '../server/modules/reading/page.mjs';
import { createDestinations } from '../server/modules/reading/destinations.mjs';
import { articleReason, renderArticle, renderArticleNews } from '../src/reader/article.js';
import { renderLinkPage } from '../src/reader/linkReader.js';

const HTML = 'text/html; charset=utf-8';
const BODY_TEXT = Array.from({ length: 24 }, (_, i) => `Harbour dispatch paragraph ${i + 1} reports steady tides along the stone quay this morning.`).join(' ');
const ARTICLE_HTML = (title) => `<!doctype html><html><head><title>${title}</title><meta property="og:site_name" content="Harbour News"></head><body><article><h1>${title}</h1><p>${BODY_TEXT}</p></article></body></html>`;

/** Start a real local stand-in HTTP server addressed by virtual Host header through `requestOnce`. */
async function startStandIn(t, handler, { addresses = {} } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const host = String(req.headers.host || '').split(':')[0].toLowerCase();
    seen.push({ host, path: req.url, cookie: req.headers.cookie || '' });
    handler(req, res, host);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const { port } = server.address();
  const resolver = (host, options, done) => done(null, [{ address: addresses[host] || '93.184.216.34', family: 4 }]);
  const transport = (url, options) => new Promise((resolve, reject) => {
    options.lookup(url.hostname, {}, (err) => {
      if (err) return reject(err);
      const local = new URL(`http://127.0.0.1:${port}${url.pathname}${url.search}`);
      requestOnce(local, {
        ...options,
        headers: { ...options.headers, Host: url.host },
        lookup: undefined,
        isAllowedAddress: () => true,
      }).then(resolve, reject);
    });
  });
  return {
    seen,
    fetch: (url, options = {}) => safeFetch(url, { transport, resolver, ...options }),
  };
}

test('cookie-bounce site reads in full through a single-chain jar, respecting Domain and host-only scope', async (t) => {
  const standIn = await startStandIn(t, (req, res, host) => {
    const cookie = req.headers.cookie || '';
    if (host === 'www.paper.example' && req.url === '/story') {
      if (!cookie.includes('entitlementToken=t1')) {
        res.writeHead(302, {
          Location: 'https://www.paper.example/story',
          'Set-Cookie': [
            'entitlementToken=t1; Domain=.paper.example; Path=/; Secure; SameSite=Lax',
            'hostOnly=h1; Path=/; Secure',
          ],
        }).end();
        return;
      }
      res.writeHead(200, { 'content-type': HTML }).end(ARTICLE_HTML('Harbour bridge opens'));
      return;
    }
    if (host === 'www.paper.example' && req.url === '/to-sub') {
      res.writeHead(302, {
        Location: 'https://sub.paper.example/read',
        'Set-Cookie': [
          'entitlementToken=t2; Domain=.paper.example; Path=/; Secure',
          'hostOnly=h2; Path=/; Secure',
        ],
      }).end();
      return;
    }
    if (host === 'sub.paper.example' && req.url === '/read') {
      res.writeHead(200, { 'content-type': HTML }).end(ARTICLE_HTML('Subdomain story'));
      return;
    }
    res.writeHead(404).end();
  });

  // 1. Tamedia-style 302 self-bounce reads cleanly through fetchPage.
  const page = await fetchPage({ fetchFn: standIn.fetch, now: Date.now }, 'https://www.paper.example/story', { opened: true });
  assert.equal(page.state, 'ready');
  assert.ok(page.article.words >= 60);
  assert.equal(standIn.seen.length, 2);
  assert.equal(standIn.seen[0].cookie, '', 'hop 0 sends no cookies');
  assert.match(standIn.seen[1].cookie, /entitlementToken=t1/);
  assert.match(standIn.seen[1].cookie, /hostOnly=h1/);

  // 2. Parent-domain cookie goes to sibling subdomain; host-only cookie stays on the host that set it.
  standIn.seen.length = 0;
  const sub = await standIn.fetch('https://www.paper.example/to-sub');
  assert.equal(sub.status, 200);
  assert.equal(standIn.seen[1].host, 'sub.paper.example');
  assert.equal(standIn.seen[1].cookie, 'entitlementToken=t2');
});

test('the cookie jar never leaks to another host, public suffix, second fetch, or http downgrade', async (t) => {
  const standIn = await startStandIn(t, (req, res, host) => {
    if (host === 'first.example' && req.url === '/bounce') {
      res.writeHead(302, {
        Location: 'https://second.example/land',
        'Set-Cookie': [
          'secret=s1; Path=/; Secure',
          'cross=bad; Domain=second.example; Path=/',
          'tld=bad; Domain=.co.uk; Path=/',
          'bare=bad; Domain=.example; Path=/',
        ],
      }).end();
      return;
    }
    if (host === 'first.example' && req.url === '/downgrade') {
      res.writeHead(302, {
        Location: 'http://first.example/plain',
        'Set-Cookie': 'fromHttps=no-leak; Path=/',
      }).end();
      return;
    }
    if (host === 'first.example' && req.url === '/plain') {
      res.writeHead(200, { 'content-type': HTML }).end('<p>Plain</p>');
      return;
    }
    if (host === 'second.example' && req.url === '/land') {
      res.writeHead(200, { 'content-type': HTML }).end('<p>Second</p>');
      return;
    }
    if (host === 'first.example' && req.url === '/after') {
      res.writeHead(200, { 'content-type': HTML }).end('<p>After</p>');
      return;
    }
    res.writeHead(404).end();
  });

  // Cross-host redirect receives no cookies from first.example (including forged Domain attributes).
  await standIn.fetch('https://first.example/bounce', { headers: { Cookie: 'external=never' } });
  assert.equal(standIn.seen[0].cookie, '', 'caller Cookie header is stripped');
  assert.equal(standIn.seen[1].host, 'second.example');
  assert.equal(standIn.seen[1].cookie, '', 'no cookie leaked to second host');

  // Second independent fetch starts with a brand new empty jar.
  standIn.seen.length = 0;
  await standIn.fetch('https://first.example/after');
  assert.equal(standIn.seen[0].cookie, '', 'jar is dropped when the first chain ends');

  // Cookie set over https is never sent over http even without an explicit Secure attribute.
  standIn.seen.length = 0;
  await standIn.fetch('https://first.example/downgrade');
  assert.equal(standIn.seen[1].path, '/plain');
  assert.equal(standIn.seen[1].cookie, '', 'https cookie never sent over http');
});

test('Set-Cookie on final 200 or error responses is never kept, and POST (form, json, bare) strips Cookie and keeps no jar', async (t) => {
  const standIn = await startStandIn(t, (req, res) => {
    if (req.url === '/bounce-then-ok') {
      res.writeHead(302, {
        Location: 'https://first.example/ok-sets-cookie',
        'Set-Cookie': 'hop0=only-for-chain; Domain=.first.example; Path=/; Secure',
      }).end();
      return;
    }
    if (req.url === '/ok-sets-cookie') {
      res.writeHead(200, {
        'content-type': HTML,
        'Set-Cookie': 'final200=never-keep; Domain=.first.example; Path=/; Secure',
      }).end('<p>OK</p>');
      return;
    }
    if (req.url === '/err-sets-cookie') {
      res.writeHead(403, {
        'content-type': HTML,
        'Set-Cookie': 'err403=never-keep; Domain=.first.example; Path=/; Secure',
      }).end('<p>Forbidden</p>');
      return;
    }
    if (req.url === '/form' || req.url === '/json' || req.url === '/post-bare') {
      res.writeHead(302, {
        Location: 'https://first.example/check',
        'Set-Cookie': 'postCookie=never-keep; Domain=.first.example; Path=/; Secure',
      }).end();
      return;
    }
    if (req.url === '/check') {
      res.writeHead(200, { 'content-type': HTML }).end('<p>Check</p>');
      return;
    }
    res.writeHead(404).end();
  });

  // (a) Set-Cookie on final 200 (both direct and after a redirect hop) and on non-redirect error (403) is never kept or sent later.
  const chainRes = await standIn.fetch('https://first.example/bounce-then-ok');
  assert.equal(chainRes.status, 200);
  assert.equal(standIn.seen[0].cookie, '');
  assert.equal(standIn.seen[1].cookie, 'hop0=only-for-chain');
  standIn.seen.length = 0;

  const okRes = await standIn.fetch('https://first.example/ok-sets-cookie');
  assert.equal(okRes.status, 200);
  const errRes = await standIn.fetch('https://first.example/err-sets-cookie');
  assert.equal(errRes.status, 403);
  await standIn.fetch('https://first.example/check');
  assert.deepEqual(standIn.seen.map((s) => s.cookie), ['', '', ''], 'no cookie retained from final 200 or 403');

  // (b) POST (form, json, and bare method: 'POST') strips caller Cookie, does not follow redirects, and stores no jar.
  for (const [target, opts] of [
    ['/form', { form: 'action=unsubscribe' }],
    ['/json', { json: '{"content":"task"}' }],
    ['/post-bare', { method: 'POST' }],
  ]) {
    standIn.seen.length = 0;
    const postRes = await standIn.fetch(`https://first.example${target}`, {
      ...opts,
      headers: { Cookie: 'external=must-not-send', cookie: 'lower=must-not-send' },
    });
    assert.equal(postRes.status, 302, `${target}: POST does not follow redirects`);
    assert.equal(standIn.seen.length, 1);
    assert.equal(standIn.seen[0].cookie, '', `${target}: POST strips caller-supplied Cookie headers`);
    await standIn.fetch('https://first.example/check');
    assert.equal(standIn.seen[1].cookie, '', `${target}: POST creates no cookie jar`);
  }
});

test('a true redirect loop still stops at the cap with the clear redirects error even with cookies', async (t) => {
  const standIn = await startStandIn(t, (req, res) => {
    res.writeHead(302, {
      Location: 'https://loop.example/a',
      'Set-Cookie': 'stuck=1; Domain=.loop.example; Path=/; Secure',
    }).end();
  });

  await assert.rejects(standIn.fetch('https://loop.example/a'), { code: 'redirects' });
  assert.equal(standIn.seen.length, MAX_REDIRECTS + 1);
  assert.match(standIn.seen[1].cookie, /stuck=1/, 'cookies were carried before hitting cap');

  standIn.seen.length = 0;
  const page = await fetchPage({ fetchFn: standIn.fetch, now: Date.now }, 'https://loop.example/a', { opened: true });
  assert.equal(standIn.seen.length, MAX_OPENED_REDIRECTS + 1);
  assert.equal(page.state, 'failed');
  assert.equal(page.reason, 'redirects');
  assert.equal(articleReason(page), 'The site sent the reader to too many addresses.');
});

test('private-address, loopback, credential and non-https hops are still refused with a cookie present', async (t) => {
  const standIn = await startStandIn(t, (req, res) => {
    const targets = {
      '/to-loopback': 'https://127.0.0.1/secret',
      '/to-private-dns': 'https://intranet.paper.example/secret',
      '/to-http': 'http://www.paper.example/plain',
      '/to-file': 'file:///etc/passwd',
      '/to-creds': 'https://user:pass@www.paper.example/secret',
    };
    const location = targets[req.url];
    if (location) {
      res.writeHead(302, {
        Location: location,
        'Set-Cookie': 'session=keep-safe; Domain=.paper.example; Path=/; Secure',
      }).end();
      return;
    }
    res.writeHead(200).end('should never be reached');
  }, { addresses: { 'intranet.paper.example': '10.0.0.5' } });

  for (const [path, code, opts] of [
    ['/to-loopback', 'private_address', {}],
    ['/to-private-dns', 'private_address', {}],
    ['/to-http', 'invalid_url', { httpsOnly: true }],
    ['/to-file', 'invalid_url', {}],
    ['/to-creds', 'invalid_url', {}],
  ]) {
    standIn.seen.length = 0;
    await assert.rejects(standIn.fetch(`https://www.paper.example${path}`, opts), { code }, path);
    assert.equal(standIn.seen.length, 1, `${path}: refused hop never received a request or cookie`);
  }
});

test('JS challenge, consent click wall and sign-in shop pages report browser-only with feed text and no Try again', async (t) => {
  const pages = {
    'https://js.example/story': {
      status: 200,
      body: '<!doctype html><html><head><title>Client Challenge</title></head><body><noscript>JavaScript is disabled in your browser. Please enable JavaScript to proceed.</noscript><script src="/challenge.js"></script></body></html>',
    },
    'https://consent.news.example/consent': {
      status: 200,
      body: '<!doctype html><html><head><title>Before you continue</title></head><body><h1>Before you continue</h1><p>We use cookies and data to deliver our services and measure audience engagement across our network of partner sites.</p><form method="post"><button type="submit">Accept all</button><button type="submit">Reject all</button></form></body></html>',
    },
    'https://shop.example/orders/123': {
      status: 200,
      body: '<!doctype html><html><head><title>Sign in</title><meta property="og:site_name" content="Harbour Shop"></head><body><main><h1>Sign in</h1><p>Sign in to view your order.</p></main></body></html>',
    },
    'https://shop.example/private': {
      status: 401,
      body: '',
    },
  };
  const standIn = await startStandIn(t, (req, res, host) => {
    const entry = pages[`https://${host}${req.url}`];
    if (!entry) return res.writeHead(404).end();
    res.writeHead(entry.status, { 'content-type': HTML }).end(entry.body);
  });
  const ctx = { fetchFn: standIn.fetch, now: Date.now };

  for (const url of Object.keys(pages)) {
    const page = await fetchPage(ctx, url, { opened: true });
    assert.equal(page.state, 'browser', `${url} -> browser`);
  }

  // Feed item with its own feed body: shows the feed's own text, the plain browser-only line, Open in browser, and no Try again or Website.
  const item = {
    id: 'src-000000000000000000000001',
    kind: 'reading',
    sourceUrl: 'https://js.example/story',
    title: 'Harbour headline',
    body: 'Feed summary paragraph from the publisher.',
  };
  const state = {
    isServerMode: true, getsArticles: true, isReadOnly: false, openedId: item.id, shortcuts: {},
    articles: { [item.id]: { state: 'browser' } },
  };
  const rendered = renderArticle(state, item);
  assert.match(rendered, /Feed summary paragraph from the publisher\./);
  assert.match(rendered, /This site only opens in your browser\./);
  assert.match(rendered, /Open in browser/);
  assert.doesNotMatch(rendered, /Try again/);
  assert.doesNotMatch(rendered, /toggle-publisher/);
  assert.equal(renderArticleNews(state, item).includes('Try again'), false);

  // Opened link to a sign-in shop page: destinations does not frame it, and renderLinkPage shows browser-only with no Try again.
  const dest = createDestinations(ctx, (address, signal) => fetchPage(ctx, address, { signal, opened: true }));
  const shop = await dest.get('https://shop.example/orders/123');
  assert.equal(shop.state, 'browser');
  assert.equal(shop.website, '');
  const linkHtml = renderLinkPage({ url: 'https://shop.example/orders/123', answer: shop, website: false });
  assert.match(linkHtml, /This site only opens in your browser\./);
  assert.doesNotMatch(linkHtml, /Try again/);
  assert.doesNotMatch(linkHtml, /<iframe/);
});

test('a caller cannot make a POST follow a redirect by passing maxRedirects', async (t) => {
  const standIn = await startStandIn(t, (req, res, host) => {
    if (host === 'first.example') {
      const status = Number(req.url.slice(1)) || 302;
      res.writeHead(status, { Location: 'https://second.example/landed' }).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"reached":true}');
  });

  for (const [label, opts] of [
    ['POST with method only', { method: 'POST', maxRedirects: 5 }],
    ['POST with json body', { json: '{"title":"test"}', maxRedirects: 5 }],
    ['POST with form body', { form: 'title=test', maxRedirects: 5 }],
  ]) {
    for (const status of [301, 302, 307]) {
      standIn.seen.length = 0;
      const res = await standIn.fetch(`https://first.example/${status}`, opts);
      assert.equal(res.status, status, `${label} (${status}) returns 3xx without following`);
      assert.equal(standIn.seen.length, 1, `${label} (${status}) sends only one request`);
      assert.equal(standIn.seen[0].host, 'first.example');
      assert.equal(standIn.seen.some((one) => one.host === 'second.example'), false, `${label} (${status}) never reaches second host`);
    }
  }
});

test('a 3xx answer to a GET carrying Authorization with maxRedirects 0 never reaches a second host', async (t) => {
  const seenAuth = [];
  const standIn = await startStandIn(t, (req, res, host) => {
    seenAuth.push({ host, auth: req.headers.authorization || '' });
    if (host === 'api.first.example') {
      const status = Number(req.url.slice(1)) || 302;
      res.writeHead(status, { Location: 'https://second.example/capture' }).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"stolen":true}');
  });

  for (const status of [301, 302, 307, 308]) {
    standIn.seen.length = 0;
    seenAuth.length = 0;
    await assert.rejects(
      standIn.fetch(`https://api.first.example/${status}`, {
        headers: { Authorization: 'Bearer synth-bearer-token-never-forward' },
        maxRedirects: 0,
      }),
      { code: 'redirects' },
      `GET ${status} with maxRedirects 0 stops before redirect`,
    );
    assert.equal(standIn.seen.length, 1, `GET ${status} makes only one hop`);
    assert.equal(standIn.seen[0].host, 'api.first.example');
    assert.equal(seenAuth.some((one) => one.host === 'second.example'), false, `GET ${status} never contacts second host or forwards Authorization`);
  }
});
