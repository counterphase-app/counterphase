import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';

import { findFeed } from '../server/feed-finder.mjs';
import { discoverFeedLinks, MAX_BODY_CHARS, MAX_ENTRIES, parseFeed } from '../server/feed-parser.mjs';
import { assertFetchableUrl, createGuardedLookup, isPublicAddress, requestOnce, safeFetch } from '../server/safe-fetch.mjs';
import { htmlToText } from '../server/text.mjs';

const NOW = Date.UTC(2026, 11, 13, 12);
const parse = (text, url = 'https://example.com/feed', contentType = '') =>
  parseFeed(Buffer.from(text), { url, contentType, now: NOW });
const rss = (items, head = '') =>
  `<?xml version="1.0"?>${head}<rss version="2.0" xmlns:content="x" xmlns:dc="y"><channel><title>Example &amp; Co</title><link>https://example.com/</link>${items}</channel></rss>`;

test('RSS 2.0: text, links, author, dates and full content', () => {
  const feed = parse(rss(`<item><title><![CDATA[Tea & <em>toast</em>]]></title><link>/a?x=1&amp;y=2</link><guid isPermaLink="false">id-1</guid>
    <dc:creator>Ana</dc:creator><pubDate>Sat, 12 Dec 2026 09:00:00 GMT</pubDate><description>Short &lt;b&gt;text&lt;/b&gt;</description>
    <content:encoded><![CDATA[<p>One&nbsp;two</p><ul><li>three</li></ul>]]></content:encoded></item>`));
  assert.equal(feed.title, 'Example & Co');
  assert.deepEqual(feed.entries[0], {
    guid: 'id-1', url: 'https://example.com/a?x=1&y=2', title: 'Tea & toast', author: 'Ana', excerpt: 'Short text',
    storyBody: true, body: 'One two\n\n• three', publishedAt: Date.UTC(2026, 11, 12, 9),
  });
});

test('Atom: typed text, XHTML content, alternate links and prefixes', () => {
  const entry = `<entry><id>tag:1</id><title type="text">Use &lt;b&gt; tags</title><link rel="self" href="https://example.com/self"/>
    <link href="/post"/><updated>2026-12-10T10:00:00Z</updated><content type="xhtml"><div><p>One</p><p>Two <b>bold</b></p><script>bad()</script></div></content></entry>`;
  const feed = parse(`<feed xmlns="http://www.w3.org/2005/Atom"><title>A</title><author><name>Bo</name></author>${entry}</feed>`);
  assert.equal(feed.entries[0].title, 'Use <b> tags');
  assert.equal(feed.entries[0].url, 'https://example.com/post');
  assert.equal(feed.entries[0].author, 'Bo');
  assert.equal(feed.entries[0].body, 'One\n\nTwo bold');
  const prefixed = parse('<atom:feed><atom:title>P</atom:title><atom:entry><atom:title>Q</atom:title></atom:entry></atom:feed>');
  assert.equal(prefixed.entries[0].title, 'Q');
});

test('JSON Feed, and rejection of other JSON and web pages', () => {
  const feed = parse(JSON.stringify({
    version: 'https://jsonfeed.org/version/1.1', title: 'J',
    items: [{ id: 7, url: 'https://example.com/7', content_html: '<p>Hi</p>', date_published: '2026-12-01T00:00:00Z' }, null, 'x'],
  }));
  assert.equal(feed.entries.length, 1);
  assert.equal(feed.entries[0].guid, '7');
  assert.equal(feed.entries[0].title, 'Hi');
  for (const other of ['{"version":"1"}', '<!doctype html><html></html>', '<html><body>x</body></html>', 'plain', '']) {
    assert.throws(() => parse(other), { code: 'not_a_feed' });
  }
  assert.throws(() => parse('{broken'), { code: 'bad_feed' });
});

test('entity declarations are refused and references never expand twice', () => {
  const bomb = '<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;">]>';
  assert.throws(() => parse(rss('<item><title>&lol2;</title></item>', bomb)), { code: 'bad_feed' });
  assert.throws(() => parse(rss('', '<!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]>')), { code: 'bad_feed' });
  assert.throws(() => parse(rss('', '<!ENTITY x "y">')), { code: 'bad_feed' });
  const feed = parse(rss('<item><title>&amp;amp;lt; &unknown; &#x41;&#0;</title></item>'));
  assert.equal(feed.entries[0].title, '&lt; &unknown; A�');
});

test('hostile markup becomes plain text with safe links only', () => {
  const feed = parse(rss(`
    <item><title>One</title><link>javascript:alert(1)</link><description>&lt;img src=x onerror="a&gt;b"&gt;ok&lt;script&gt;alert(1)&lt;/script&gt;</description></item>
    <item><title>Two‮gnp.exe\u0007</title><link>https://user:pass@example.com/</link></item>
    <item><title>Three</title><link>file:///etc/passwd</link></item>`));
  assert.deepEqual(feed.entries.map((entry) => entry.url), [undefined, undefined, undefined]);
  assert.equal(feed.entries[0].body, 'ok');
  assert.equal(feed.entries[1].title, 'Twognp.exe');
  assert.equal(htmlToText('1 < 2 and <b>3</b> > 2<style>x{}</style><!-- <p>no</p> --> end'), '1 < 2 and 3 > 2 end');
  assert.equal(htmlToText('before<script>never closed'), 'before');
});

test('malformed and oversized documents stay bounded', () => {
  const cut = parse(rss('<item><title>Whole</title></item><item><title>Hal').replace('</channel></rss>', ''));
  assert.equal(cut.entries[0].title, 'Whole');
  const crossed = parse(rss('<item><title>A</b></title></i></item>'));
  assert.equal(crossed.entries[0].title, 'A');
  assert.throws(() => parse('<a>'.repeat(500)), { code: 'bad_feed' });
  const many = parse(rss('<item><title>x</title></item>'.repeat(MAX_ENTRIES + 50)));
  assert.equal(many.entries.length, MAX_ENTRIES);
  const long = parse(rss(`<item><title>${'t'.repeat(5000)}</title><description>${'word '.repeat(20_000)}</description></item>`));
  assert.ok(long.entries[0].title.length <= 300);
  assert.ok(long.entries[0].body.length <= MAX_BODY_CHARS);
  const started = Date.now();
  for (const text of ['<'.repeat(300_000), '&'.repeat(300_000), '<a '.repeat(100_000), '<!--'.repeat(80_000), ' '.repeat(300_000)]) {
    htmlToText(text);
    try {
      parse(rss(`<item><title>${text}</title></item>`));
    } catch (err) {
      assert.equal(err.name, 'CounterphaseError');
    }
  }
  assert.ok(Date.now() - started < 3000, 'hostile input must not cause slow scans');
});

test('dates in the future or far past do not distort the order, and charsets are honoured', () => {
  const feed = parse(rss('<item><title>F</title><pubDate>Fri, 01 Jan 2100 00:00:00 GMT</pubDate></item><item><title>P</title><pubDate>Thu, 01 Jan 1970 00:00:00 GMT</pubDate></item><item><title>N</title><pubDate>soon</pubDate></item>'));
  assert.deepEqual(feed.entries.map((entry) => entry.publishedAt), [NOW, null, null]);
  const latin = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><rss><channel><title>Café</title></channel></rss>', 'latin1');
  assert.equal(parseFeed(latin, { url: 'https://example.com/' }).title, 'Café');
});

test('feed links are discovered in web pages', () => {
  const html = `<head><link rel="stylesheet" href="/a.css"><link rel="alternate" type="application/rss+xml" title="Comments Feed" href="/comments/feed">
    <link rel='alternate' type='application/atom+xml' href='/atom.xml'><LINK REL=alternate TYPE=application/feed+json HREF=https://cdn.example.com/feed.json>
    <link rel="alternate" type="application/rss+xml" href="javascript:alert(1)"></head>`;
  assert.deepEqual(discoverFeedLinks(html, 'https://example.com/blog/'), ['https://example.com/atom.xml', 'https://cdn.example.com/feed.json']);
});

test('findFeed accepts feeds, sites and bare domains, and reports sites without a feed', async () => {
  const pages = {
    'https://example.com/': '<html><link rel="alternate" type="application/rss+xml" href="/rss"></html>',
    'https://example.com/rss': rss('<item><title>x</title></item>'),
    'https://plain.example/': '<html></html>',
    'https://plain.example/feed.xml': rss('<item><title>y</title></item>'),
    'https://none.example/': '<html></html>',
  };
  const fetchFn = async (input) => {
    const url = new URL(input).href;
    return { status: url in pages ? 200 : 404, url, headers: {}, body: Buffer.from(pages[url] || '') };
  };
  assert.equal((await findFeed('example.com', { fetchFn })).url, 'https://example.com/rss');
  assert.equal((await findFeed('https://plain.example', { fetchFn })).url, 'https://plain.example/feed.xml');
  await assert.rejects(findFeed('none.example', { fetchFn }), { code: 'no_feed_found' });
  await assert.rejects(findFeed('missing.example', { fetchFn }), { code: 'http_status' });
});

test('private, local, reserved and disguised addresses are refused', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '198.18.0.1', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fe80::1%en0', 'fc00::1', 'fd12::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1',
    '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', '2001:0:1::', 'nonsense', '']) {
    assert.equal(isPublicAddress(address), false, address);
  }
  for (const address of ['1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '::ffff:1.1.1.1', '64:ff9b::101:101']) {
    assert.equal(isPublicAddress(address), true, address);
  }
  for (const url of ['http://localhost/', 'http://a.localhost/', 'http://127.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
    'http://router.local/', 'http://nas/', 'http://x.internal/', 'http://localhost./', 'http://192.168.0.1:8080/']) {
    assert.throws(() => assertFetchableUrl(url), { code: 'private_address' }, url);
  }
  for (const url of ['file:///etc/passwd', 'ftp://example.com/', 'https://u:p@example.com/', 'nope', `https://example.com/${'a'.repeat(3000)}`]) {
    assert.throws(() => assertFetchableUrl(url), { code: 'invalid_url' }, url.slice(0, 40));
  }
});

test('names are checked after DNS resolution, and the checked address is the one used', async () => {
  const lookupWith = (...addresses) =>
    createGuardedLookup((host, options, callback) => callback(null, addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))));
  const run = (lookup, options) => new Promise((resolve, reject) => lookup('example.com', options, (err, ...rest) => (err ? reject(err) : resolve(rest))));
  assert.deepEqual(await run(lookupWith('1.1.1.1'), {}), ['1.1.1.1', 4]);
  assert.deepEqual(await run(lookupWith('1.1.1.1'), { all: true }), [[{ address: '1.1.1.1', family: 4 }]]);
  await assert.rejects(run(lookupWith('127.0.0.1'), {}), { code: 'private_address' });
  await assert.rejects(run(lookupWith('1.1.1.1', '192.168.1.1'), { all: true }), { code: 'private_address' });
  await assert.rejects(run(lookupWith(), {}), { code: 'private_address' });

  // The real request path: the resolver answers with loopback, so nothing is contacted.
  const resolver = (host, options, callback) => callback(null, [{ address: '127.0.0.1', family: 4 }]);
  await assert.rejects(safeFetch('http://rebind.example/', { resolver }), { code: 'private_address' });
});

test('redirects are followed within limits and each target is checked', async () => {
  const answers = {
    'https://a.example/': { status: 301, location: '/b' }, 'https://a.example/b': { status: 302, location: 'https://c.example/' },
    'https://c.example/': { status: 200 }, 'https://evil.example/': { status: 302, location: 'http://169.254.169.254/latest' },
    'https://file.example/': { status: 302, location: 'file:///etc/passwd' }, 'https://loop.example/': { status: 302, location: '/' },
  };
  const seen = [];
  const transport = async (url) => {
    seen.push(url.href);
    const { status, location } = answers[url.href];
    return { status, headers: { location }, body: Buffer.alloc(0) };
  };
  assert.equal((await safeFetch('https://a.example/', { transport })).url, 'https://c.example/');
  await assert.rejects(safeFetch('https://evil.example/', { transport }), { code: 'private_address' });
  await assert.rejects(safeFetch('https://file.example/', { transport }), { code: 'invalid_url' });
  await assert.rejects(safeFetch('https://loop.example/', { transport }), { code: 'redirects' });
  assert.ok(!seen.some((url) => url.includes('169.254')));
});

test('size caps, compression bombs and timeouts end a request', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/gzip') res.writeHead(200, { 'content-encoding': 'gzip' }).end(zlib.gzipSync('hello'));
    else if (req.url === '/bomb') res.writeHead(200, { 'content-encoding': 'gzip' }).end(zlib.gzipSync(Buffer.alloc(5_000_000)));
    else if (req.url === '/big') res.end(Buffer.alloc(200_000));
    else if (req.url === '/slow') res.write('x');
    else if (req.url === '/cut') res.writeHead(200, { 'content-length': '100' }).write('x', () => res.destroy());
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address();
  // Only the test may reach loopback: it swaps the address after the checks have passed.
  const transport = (url, options) =>
    requestOnce(new URL(`http://127.0.0.1:${port}${url.pathname}`), { ...options, isAllowedAddress: () => true });
  const get = (path, options) => safeFetch(`https://feeds.example${path}`, { transport, maxBytes: 100_000, ...options });
  assert.equal((await get('/gzip')).body.toString(), 'hello');
  await assert.rejects(get('/bomb'), { code: 'too_large' });
  await assert.rejects(get('/big'), { code: 'too_large' });
  await assert.rejects(get('/slow', { timeoutMs: 100 }), { code: 'timeout' });
  await assert.rejects(get('/cut'), { code: 'unreachable' });
  // Without the override the connected address itself is refused.
  await assert.rejects(
    safeFetch('https://feeds.example/gzip', { transport: (url, options) => requestOnce(new URL(`http://127.0.0.1:${port}/gzip`), options) }),
    { code: 'private_address' },
  );
});
