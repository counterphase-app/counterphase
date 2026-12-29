/** Adversarial tests for OPML parsing and both import routes. Invented data only, no real network. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createConfigFile, MAX_FEEDS } from '../server/config.mjs';
import { readOpml } from '../server/modules/sources/opml.mjs';
import { renderSourceList } from '../src/places/settings/sourcesDialog.js';
import { openNewServer } from './new-server-helpers.mjs';
import { openNew } from './start-helpers.mjs';

const CLAUDE = { type: 'cli', cli: 'claude', model: 'default' };
const opml = (body, head = '<title>Feeds</title>', attrs = 'version="2.0"') =>
  `<?xml version="1.0" encoding="UTF-8"?><opml ${attrs}><head>${head}</head><body>${body}</body></opml>`;
const feedList = (count, prefix = 'site') =>
  Array.from({ length: count }, (_, i) => `<outline text="Feed ${i + 1}" xmlUrl="https://${prefix}-${i + 1}.example/feed"/>`).join('');

test('normal exports from NetNewsWire, Feedly and Reeder parse cleanly', () => {
  const netNewsWire = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="1.1">
  <head><title>Subscriptions-On My Mac.opml</title></head>
  <body>
    <outline text="Gardens &amp; Plants" title="Gardens &amp; Plants">
      <outline text="Garden Post" title="Garden Post &mdash; Weekly" description="" type="rss" version="RSS" htmlUrl="https://garden.example/" xmlUrl="https://garden.example/feed"/>
      <outline text="Deep Folder" title="Deep Folder">
        <outline text="Moss &#38; Ferns" title="Moss &#x2019;n&#39; Ferns" type="rss" xmlUrl="https://moss.example/rss.xml" htmlUrl="https://moss.example/"/>
      </outline>
    </outline>
    <outline text="Empty Folder" title="Empty Folder"/>
    <outline text="Top Level" title="Top Level" type="rss" xmlUrl="https://top.example/atom.xml"/>
  </body>
</opml>`;
  assert.deepEqual(readOpml(netNewsWire), {
    feeds: [
      { url: 'https://garden.example/feed', title: 'Garden Post — Weekly' },
      { url: 'https://moss.example/rss.xml', title: "Moss ’n' Ferns" },
      { url: 'https://top.example/atom.xml', title: 'Top Level' },
    ],
    refused: 0,
  });

  const feedly = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="1.0">
  <head><title>Feedly subscriptions</title></head>
  <body>
    <outline text="Slow Travel" title="Slow Travel">
      <outline type="rss" xmlUrl="https://platform.example/feed?format=rss&amp;lang=en" title="The Long Platform" text="The Long Platform" htmlUrl="https://platform.example/"/>
      <outline htmlUrl="https://www.youtube.com/channel/UC1234567890123456789012" xmlUrl="https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012" title="Signal Box" text="Signal Box" type="rss"/>
    </outline>
    <outline text="Railways" title="Railways">
      <outline type="rss" text="Platform Copy" title="Platform Copy" xmlUrl="https://platform.example/feed?format=rss&amp;lang=en"/>
    </outline>
  </body>
</opml>`;
  assert.deepEqual(readOpml(feedly), {
    feeds: [
      { url: 'https://platform.example/feed?format=rss&lang=en', title: 'The Long Platform' },
      { url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012', title: 'Signal Box', module: 'youtube' },
    ],
    refused: 0,
  });

  const reeder = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>
<OPML version="1.0">
  <head><title><![CDATA[Reeder & Friends]]></title></head>
  <body>
    <!-- <outline text="Commented Out" xmlUrl="https://commented.example/feed"/> -->
    <![CDATA[<outline text="Inside CDATA" xmlUrl="https://cdata.example/feed"/>]]>
    <outline text='Lighthouses'>
      <outline xmlUrl='https://beacon.example/feed' text='Beacon &amp; Fog' type='rss'/>
      <outline XMLURL="feed:https://ferries.example/feed" text="Harbour Ferries"/>
      <outline xmlurl="feed://bakers.example/rss" text="Morning Loaves"/>
      <outline xmlUrl="https://untitled.example/feed"/>
    </outline>
  </body>
</OPML>`;
  assert.deepEqual(readOpml(reeder), {
    feeds: [
      { url: 'https://beacon.example/feed', title: 'Beacon & Fog' },
      { url: 'https://ferries.example/feed', title: 'Harbour Ferries' },
      { url: 'http://bakers.example/rss', title: 'Morning Loaves' },
      { url: 'https://untitled.example/feed', title: 'untitled.example' },
    ],
    refused: 0,
  });
});

test('the same feed listed twice is kept once', () => {
  const xml = opml(`
    <outline text="First" xmlUrl="https://garden.example/feed"/>
    <outline text="Duplicate Exact" xmlUrl="https://garden.example/feed"/>
    <outline text="Duplicate Case" xmlUrl="HTTPS://GARDEN.EXAMPLE/feed"/>
    <outline text="Duplicate Feed Scheme" xmlUrl="feed:https://garden.example/feed"/>
    <outline text="Root Without Slash" xmlUrl="https://bridges.example"/>
    <outline text="Root With Slash" xmlUrl="https://bridges.example/"/>
  `);
  assert.deepEqual(readOpml(xml), {
    feeds: [
      { url: 'https://garden.example/feed', title: 'First' },
      { url: 'https://bridges.example/', title: 'Root Without Slash' },
    ],
    refused: 0,
  });
});

test('non-OPML inputs and OPML without feeds are refused', () => {
  for (const input of [
    null,
    undefined,
    42,
    {},
    '',
    'just plain text',
    '{"feeds":["https://garden.example/feed"]}',
    '<!DOCTYPE html><html><body><p>Hello</p></body></html>',
    '<rss version="2.0"><channel><title>Not OPML</title></channel></rss>',
    '<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title></feed>',
    opml(''),
    opml('<outline text="Folder Only"><outline text="Subfolder"/></outline>'),
    opml('<outline text="Bad Only" xmlUrl="javascript:alert(1)"/>'),
  ]) {
    assert.throws(() => readOpml(input), { code: 'invalid_request' }, String(input).slice(0, 60));
  }
});

test('non-OPML documents mentioning <opml> in comments or CDATA are still refused', () => {
  const htmlWithComment = '<html><body><!-- <opml> --><outline text="Sneaky" xmlUrl="https://site.example/feed"/></body></html>';
  const rssWithCdata = '<rss version="2.0"><channel><title><![CDATA[How to export <opml>]]></title><outline text="Sneaky" xmlUrl="https://site.example/feed"/></channel></rss>';
  assert.throws(() => readOpml(htmlWithComment), { code: 'invalid_request' }, 'HTML root with <opml> in a comment is not OPML');
  assert.throws(() => readOpml(rssWithCdata), { code: 'invalid_request' }, 'RSS root with <opml> in CDATA is not OPML');
});

test('huge files are refused cleanly on readOpml and both import routes', async (t) => {
  const overMaxChars = opml(`<outline text="A" xmlUrl="https://a.example/feed"/><!-- ${'x'.repeat(3_000_000)} -->`);
  assert.throws(() => readOpml(overMaxChars), { code: 'invalid_request' });

  const server = await openNewServer(t);
  const setup = await openNew(t);
  for (const [label, ask] of [['sources', server.person], ['start', setup.person]]) {
    const path = label === 'sources' ? '/api/sources/import' : '/api/start/import';
    const overChars = await ask(path, { text: overMaxChars });
    assert.equal(overChars.status, 400, `${label}: over MAX_CHARS`);
    const overBody = await ask(path, { text: 'a'.repeat(4_500_000) });
    assert.equal(overBody.status, 413, `${label}: over MAX_BODY_BYTES`);
  }
});

test('many sibling outlines under MAX_CHARS and MAX_NODES do not overflow the stack', () => {
  // 150,000 empty sibling outlines (~1.5 MB): well under MAX_CHARS (3 MB) and MAX_NODES (200,000).
  const manySiblings = `<opml version="2.0"><body>${'<outline/>'.repeat(150_000)}<outline text="Last" xmlUrl="https://last.example/feed"/></body></opml>`;
  const parsed = readOpml(manySiblings);
  assert.deepEqual(parsed, { feeds: [{ url: 'https://last.example/feed', title: 'Last' }], refused: 0 });
});

test('entity expansion and external entities are refused or never expanded', async (t) => {
  const billionLaughs = `<?xml version="1.0"?>
<!DOCTYPE opml [
  <!ENTITY lol "lol">
  <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
  <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
  <!ENTITY lol4 "&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;">
]>
<opml version="2.0"><body><outline text="&lol4;" xmlUrl="https://garden.example/feed"/></body></opml>`;
  const xxeFile = '<!DOCTYPE opml [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><opml version="2.0"><body><outline text="&xxe;" xmlUrl="https://garden.example/feed"/></body></opml>';
  const xxeParam = '<!DOCTYPE opml [<!ENTITY % dtd SYSTEM "http://127.0.0.1:1/evil.dtd">%dtd;]><opml version="2.0"><body><outline text="A" xmlUrl="https://garden.example/feed"/></body></opml>';
  const bareEntity = '<!ENTITY x "secret"><opml version="2.0"><body><outline text="&x;" xmlUrl="https://garden.example/feed"/></body></opml>';

  const started = Date.now();
  for (const xml of [billionLaughs, xxeFile, xxeParam, bareEntity]) {
    assert.throws(() => readOpml(xml), { code: 'invalid_request' });
  }
  assert.ok(Date.now() - started < 1000);

  // An external DOCTYPE without internal subset must neither contact any host nor expand custom entities.
  const externalDtd = '<!DOCTYPE opml SYSTEM "http://127.0.0.1:1/evil.dtd"><opml version="2.0"><body><outline text="&xxe; &amp;amp;lt;" xmlUrl="https://garden.example/feed"/></body></opml>';
  const app = await openNew(t);
  const res = await app.person('/api/start/import', { text: externalDtd });
  assert.equal(res.status, 200);
  assert.equal(res.body.sources[0].title, '&xxe; &amp;lt;');
  assert.equal(app.internet.requests.length, 0);
});

test('javascript:, file:, data: and private network addresses are refused', () => {
  const unsafe = [
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'file:///etc/passwd',
    'data:text/xml,<rss/>',
    'ftp://files.example/feed.xml',
    'feed:javascript:alert(1)',
    'feed://127.0.0.1/feed',
    'feed:http://192.168.1.1/feed',
    'http://127.0.0.1/feed',
    'http://localhost/feed',
    'http://sub.localhost/feed',
    'http://10.0.0.1/feed',
    'http://172.16.0.1/feed',
    'http://192.168.1.1/feed',
    'http://169.254.169.254/latest/meta-data/',
    'http://0.0.0.0/feed',
    'http://[::1]/feed',
    'http://[::ffff:127.0.0.1]/feed',
    'http://[fc00::1]/feed',
    'http://[fe80::1]/feed',
    'http://2130706433/feed',
    'http://0x7f.1/feed',
    'http://router.local/feed',
    'http://box.internal/feed',
    'http://nas.lan/feed',
    'http://printer.home.arpa/feed',
    'http://intranet/feed',
    `https://long.example/${'a'.repeat(2000)}`,
  ];
  const xml = opml(
    `${unsafe.map((u, i) => `<outline text="Bad ${i}" xmlUrl="${u.replace(/&/g, '&amp;').replace(/</g, '&lt;')}"/>`).join('')}<outline text="Good" xmlUrl="https://garden.example/feed"/>`,
  );
  assert.deepEqual(readOpml(xml), {
    feeds: [{ url: 'https://garden.example/feed', title: 'Good' }],
    refused: unsafe.length,
  });
});

test('addresses carrying a password or key are refused and never echoed in any answer', async (t) => {
  const markers = [
    'pass_secret_alpha',
    'user_secret_beta',
    'tok_secret_gamma',
    'apikey_secret_delta',
    'key_secret_epsilon',
    'pwd_secret_zeta',
    'sec_secret_eta',
    'auth_secret_theta',
    'acc_secret_iota',
    'sig_secret_kappa',
    'priv_secret_lambda',
    'feed_secret_mu',
    'entity_secret_nu',
  ];
  const secretUrls = [
    'https://reader:pass_secret_alpha@private-a.example/feed',
    'https://user_secret_beta@private-b.example/feed',
    'https://private-c.example/feed?token=tok_secret_gamma',
    'https://private-d.example/feed?api_key=apikey_secret_delta',
    'https://private-e.example/feed?key=key_secret_epsilon',
    'https://private-f.example/feed?password=pwd_secret_zeta',
    'https://private-g.example/feed?secret=sec_secret_eta',
    'https://private-h.example/feed?auth=auth_secret_theta',
    'https://private-i.example/feed?access_token=acc_secret_iota',
    'https://private-j.example/feed?sig=sig_secret_kappa',
    'https://private-k.example/feed?private=priv_secret_lambda',
    'feed:https://reader:feed_secret_mu@private-l.example/feed',
    'https://private-m.example/feed?a=1&amp;TOKEN=entity_secret_nu',
  ];
  const secretOutlines = secretUrls.map((u, i) => `<outline text="Secret ${i}" xmlUrl="${u}"/>`).join('');
  const mixedXml = opml(`${secretOutlines}<outline text="Public Feed" xmlUrl="https://garden.example/feed"/>`);
  const onlySecretsXml = opml(secretOutlines);

  const parsed = readOpml(mixedXml);
  assert.deepEqual(parsed, { feeds: [{ url: 'https://garden.example/feed', title: 'Public Feed' }], refused: secretUrls.length });
  for (const marker of markers) assert.ok(!JSON.stringify(parsed).includes(marker), marker);

  assert.throws(() => readOpml(onlySecretsXml), (err) => err.code === 'invalid_request' && markers.every((m) => !err.message.includes(m)));

  const server = await openNewServer(t);
  const setup = await openNew(t);
  for (const [ask, route] of [[server.person, '/api/sources/import'], [setup.person, '/api/start/import']]) {
    const mixed = await ask(route, { text: mixedXml });
    assert.equal(mixed.status, 200);
    assert.equal(mixed.body.refused, secretUrls.length);
    for (const marker of markers) assert.ok(!mixed.text.includes(marker), `${route} mixed echoed ${marker}`);

    const only = await ask(route, { text: onlySecretsXml });
    assert.equal(only.status, 400);
    for (const marker of markers) assert.ok(!only.text.includes(marker), `${route} error echoed ${marker}`);
  }
});

test('markup, control characters and long strings in titles are handled safely', async (t) => {
  const xml = opml(`
    <outline title="&lt;script&gt;alert(1)&lt;/script&gt;&lt;b&gt;Garden&lt;/b&gt;" xmlUrl="https://garden.example/feed"/>
    <outline text="&lt;img src=x onerror=alert(1)&gt;\u202egnp.exe\u0007\nSecond Line" xmlUrl="https://bridges.example/feed"/>
    <outline title="${'Word '.repeat(100)}" xmlUrl="https://longtitle.example/feed"/>
    <outline title="\u0007\u202e   " xmlUrl="https://emptytitle.example/feed"/>
  `);
  const server = await openNewServer(t);
  const res = await server.person('/api/sources/import', { text: xml });
  assert.equal(res.status, 200);
  const byUrl = new Map(res.body.sources.map((s) => [s.address, s]));
  assert.ok(!byUrl.get('https://bridges.example/feed').title.includes('\u202e'));
  assert.ok(!byUrl.get('https://bridges.example/feed').title.includes('\u0007'));
  assert.ok(!byUrl.get('https://bridges.example/feed').title.includes('\n'));
  assert.ok(byUrl.get('https://longtitle.example/feed').title.length <= 200);
  assert.equal(byUrl.get('https://emptytitle.example/feed').title, 'emptytitle.example');

  const html = renderSourceList(res.body.sources);
  assert.ok(!/<script|<img|<b>/i.test(html), 'rendered source list must escape markup in titles');
});

test('quoted attribute values with spaces around = and > inside do not drop xmlUrl', () => {
  // Valid XML allows spaces around '=' and '>' inside quoted attribute values.
  const spacedAttr = opml('<outline title = "A > B" xmlUrl = "https://spaced.example/feed"/>');
  assert.deepEqual(readOpml(spacedAttr), {
    feeds: [{ url: 'https://spaced.example/feed', title: 'A > B' }],
    refused: 0,
  });
});

test('broken XML either keeps intact outlines or refuses cleanly without crashing', () => {
  const cutOff = '<opml version="2.0"><body><outline text="Intact" xmlUrl="https://intact.example/feed"/><outline text="Cut';
  assert.deepEqual(readOpml(cutOff), {
    feeds: [{ url: 'https://intact.example/feed', title: 'Intact' }],
    refused: 0,
  });

  const broken = [
    '<opml><body><123bad><outline xmlUrl="https://a.example/feed"/></body></opml>',
    '<opml><body><!-- unclosed comment <outline xmlUrl="https://a.example/feed"/>',
    '<opml><body><![CDATA[ unclosed <outline xmlUrl="https://a.example/feed"/>',
    '<opml><body><outline text="unclosed xmlUrl="https://a.example/feed"/></body></opml>',
    `<opml><body>${'<outline>'.repeat(500)}<outline xmlUrl="https://a.example/feed"/></body></opml>`,
    `<opml><body>${'<x/>'.repeat(210_000)}<outline xmlUrl="https://a.example/feed"/></body></opml>`,
    '<opml><body><<<>>></body></opml>',
  ];
  for (const xml of broken) {
    assert.throws(() => readOpml(xml), { code: 'invalid_request' }, xml.slice(0, 50));
  }
});

test('very long attributes do not trigger catastrophic backtracking', () => {
  const hostile = [
    opml(`<outline title="${'a'.repeat(500_000)}" xmlUrl="https://a.example/feed"/>`),
    opml(`<outline title="${'a '.repeat(250_000)}" xmlUrl="https://a.example/feed"/>`),
    opml(`<outline title="${'&amp;'.repeat(100_000)}" xmlUrl="https://a.example/feed"/>`),
    opml(`<outline title="${'&'.repeat(500_000)}" xmlUrl="https://a.example/feed"/>`),
    opml(`<outline ${'a'.repeat(500_000)}="x" xmlUrl="https://a.example/feed"/>`),
    opml(`<outline title = "${'a'.repeat(500_000)}></body></opml>`),
    opml(`<outline ${' '.repeat(500_000)} xmlUrl="https://a.example/feed"/>`),
    opml(`<outline ${'a="1" '.repeat(50_000)}xmlUrl="https://a.example/feed"/>`),
    opml(`<outline ${'a='.repeat(50_000)} xmlUrl="https://a.example/feed"/>`),
    `<opml><body><outline text="${'a'.repeat(500_000)}<outline xmlUrl="https://a.example/feed"/></body></opml>`,
  ];
  const started = Date.now();
  for (const xml of hostile) {
    try {
      readOpml(xml);
    } catch (err) {
      assert.equal(err.code, 'invalid_request');
    }
  }
  assert.ok(Date.now() - started < 1500, 'hostile long attributes must parse in linear time');
});

test('MAX_FEEDS cap and already-followed counting work on POST /api/sources/import', async (t) => {
  const existing = Array.from({ length: 5 }, (_, i) => ({
    url: `https://existing-${i + 1}.example/feed`,
    title: `Existing ${i + 1}`,
  }));
  const app = await openNewServer(t, { feeds: existing });

  // 2 already-followed + 310 new = 312 feeds; room left is MAX_FEEDS - 5.
  const overlap = existing.slice(0, 2).map((f) => `<outline text="${f.title}" xmlUrl="${f.url}"/>`).join('');
  const first = await app.person('/api/sources/import', { text: opml(overlap + feedList(310, 'fresh')) });
  assert.equal(first.status, 200);
  assert.deepEqual(
    { added: first.body.added, known: first.body.known, refused: first.body.refused, left: first.body.left, total: first.body.sources.length },
    { added: MAX_FEEDS - 5, known: 2, refused: 0, left: 310 - (MAX_FEEDS - 5), total: MAX_FEEDS },
  );
  assert.equal(app.internet.requests.length, 0, 'import must not contact feeds');

  // Re-importing already-followed feeds adds nothing and counts them as known.
  const again = await app.person('/api/sources/import', { text: opml(`${overlap}<outline text="Feed 1" xmlUrl="https://fresh-1.example/feed"/>`) });
  assert.equal(again.status, 200);
  assert.deepEqual(
    { added: again.body.added, known: again.body.known, refused: again.body.refused, left: again.body.left },
    { added: 0, known: 3, refused: 0, left: 0 },
  );
});

test('during setup, import follows nothing and contacts nothing until the person starts, and respects MAX_FEEDS and known feeds', async (t) => {
  const app = await openNew(t);
  const config = createConfigFile(app.dataDir);
  const smallOpml = opml('<outline text="Garden Post" xmlUrl="https://garden.example/feed"/><outline text="Bridge Notes" xmlUrl="https://bridges.example/feed"/>');

  const preview = await app.person('/api/start/import', { text: smallOpml });
  assert.equal(preview.status, 200);
  assert.deepEqual(
    { count: preview.body.sources.length, known: preview.body.known, refused: preview.body.refused, left: preview.body.left, max: preview.body.max },
    { count: 2, known: 0, refused: 0, left: 0, max: MAX_FEEDS },
  );
  assert.deepEqual((await config.read()).feeds, [], 'nothing written to config before start');
  assert.deepEqual((await app.person('/api/sources/list')).body.sources, [], 'nothing followed before start');
  assert.equal(app.internet.requests.length, 0, 'nothing contacted before start');
  assert.equal(app.asked.length, 0, 'no AI before start');

  // Over MAX_FEEDS during initial setup caps the offer and still follows/contacts nothing.
  const hugeList = await app.person('/api/start/import', { text: opml(feedList(MAX_FEEDS + 25, 'setup')) });
  assert.equal(hugeList.status, 200);
  assert.deepEqual(
    { count: hugeList.body.sources.length, known: hugeList.body.known, left: hugeList.body.left, max: hugeList.body.max },
    { count: MAX_FEEDS, known: 0, left: 25, max: MAX_FEEDS },
  );
  assert.deepEqual((await config.read()).feeds, []);
  assert.equal(app.internet.requests.length, 0);

  // Only when the person starts are the chosen imported feeds followed, and contacted on refresh.
  const began = await app.person('/api/start/begin', { topics: [], feeds: ['https://garden.example/feed', 'https://bridges.example/feed'], ai: CLAUDE });
  assert.equal(began.status, 200);
  assert.equal(began.body.started, 2);
  assert.deepEqual((await config.read()).feeds.map(({ url }) => url), ['https://garden.example/feed', 'https://bridges.example/feed']);
  assert.equal(app.internet.requests.length, 0, 'begin itself does not fetch feed XML');

  // Running setup again counts already-followed feeds as known and subtracts them from MAX_FEEDS.
  await app.person('/api/start/finish', {});
  await app.person('/api/start/again', {});
  const reimport = await app.person('/api/start/import', { text: opml(`<outline text="Garden Post" xmlUrl="https://garden.example/feed"/>${feedList(MAX_FEEDS + 5, 'more')}`) });
  assert.equal(reimport.status, 200);
  assert.deepEqual(
    { count: reimport.body.sources.length, known: reimport.body.known, left: reimport.body.left, max: reimport.body.max },
    { count: MAX_FEEDS - 2, known: 1, left: 7, max: MAX_FEEDS },
  );

  await app.refresh();
  assert.ok(app.internet.requests.some(({ url }) => url === 'https://garden.example/feed'));
});

test('an agent is refused on both OPML import routes and changes nothing', async (t) => {
  const valid = opml('<outline text="Garden Post" xmlUrl="https://garden.example/feed"/>');
  const server = await openNewServer(t);
  const setup = await openNew(t);

  const sourcesRes = await server.agent('/api/sources/import', { text: valid });
  assert.equal(sourcesRes.status, 403);
  assert.deepEqual((await server.person('/api/sources/list')).body.sources, []);
  assert.equal(server.internet.requests.length, 0);

  const startRes = await setup.agent('/api/start/import', { text: valid });
  assert.equal(startRes.status, 403);
  assert.deepEqual((await createConfigFile(setup.dataDir).read()).feeds, []);
  assert.deepEqual((await setup.person('/api/sources/list')).body.sources, []);
  assert.equal(setup.internet.requests.length, 0);
});
