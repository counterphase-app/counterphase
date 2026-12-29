import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { findFeed } from '../server/feed-finder.mjs';
import { parseFeed } from '../server/feed-parser.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { moduleForFeed, mostlyKind } from '../server/item-modules.mjs';
import { createRefresher } from '../server/refresher.mjs';

const T0 = Date.UTC(2026, 11, 20, 12, 0, 0);
const FEED_URL = 'https://chronicle.example/rss.xml';

const NEWS_WITH_ITUNES_OWNER = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
  xmlns:content="http://purl.org/rss/1.0/modules/content/"
  xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"
  xmlns:podcast="https://podcastindex.org/namespace/1.0">
  <channel>
    <title>Lausanne Chronicle</title>
    <link>https://chronicle.example/</link>
    <description>Regional reporting from the lake shore.</description>
    <itunes:owner>
      <itunes:name>Desk</itunes:name>
      <itunes:email>desk@chronicle.example</itunes:email>
    </itunes:owner>
    <itunes:author>Lausanne Chronicle</itunes:author>
    <itunes:image href="https://chronicle.example/logo.jpg"/>
    <podcast:locked>no</podcast:locked>
    <item>
      <guid>art-1</guid>
      <title>New ferry timetable starts on Monday</title>
      <link>https://chronicle.example/ferry-timetable</link>
      <pubDate>Sun, 20 Dec 2026 09:00:00 GMT</pubDate>
      <description>Morning crossings add two departures for commuters.</description>
      <content:encoded><![CDATA[<p>Morning crossings add two departures for commuters between Ouchy and Evian.</p><p>Tickets remain unchanged.</p>]]></content:encoded>
      <enclosure url="https://chronicle.example/ferry.jpg" type="image/jpeg" length="42000"/>
    </item>
    <item>
      <guid>art-2</guid>
      <title>Vineyard terraces reopen after repairs</title>
      <link>https://chronicle.example/vineyard-terraces</link>
      <pubDate>Sun, 20 Dec 2026 08:00:00 GMT</pubDate>
      <description>Dry-stone walls along the lower path have been rebuilt.</description>
    </item>
  </channel>
</rss>`;

test('a feed with itunes:owner and no audio enclosures parses as ordinary articles, not a podcast', async () => {
  const parsed = parseFeed(Buffer.from(NEWS_WITH_ITUNES_OWNER), { url: FEED_URL, now: T0 });
  assert.equal(parsed.entries.length, 2);
  for (const entry of parsed.entries) {
    assert.equal(entry.kind, undefined);
    assert.equal(entry.media, undefined);
  }
  assert.equal(parsed.entries[0].storyBody, true);
  assert.match(parsed.entries[0].body, /Ouchy and Evian/);
  assert.equal(parsed.entries[0].picture, 'https://chronicle.example/ferry.jpg');
  assert.equal(parsed.entries[1].picture, undefined, 'article items must not inherit channel itunes:image');
  assert.equal(mostlyKind(parsed.entries), undefined);
  assert.equal(moduleForFeed(FEED_URL, mostlyKind(parsed.entries)), 'feeds');

  const found = await findFeed(FEED_URL, {
    fetchFn: async (url) => ({ status: 200, url, headers: { 'content-type': 'application/rss+xml' }, body: Buffer.from(NEWS_WITH_ITUNES_OWNER) }),
  });
  assert.equal(found.kind, undefined);

  const atomWithItunes = `<?xml version="1.0"?>
    <feed xmlns="http://www.w3.org/2005/Atom" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
      <title>Atom Paper</title>
      <itunes:owner><itunes:name>Editor</itunes:name></itunes:owner>
      <entry>
        <id>a-1</id>
        <title>City budget approved</title>
        <link href="https://chronicle.example/budget"/>
        <updated>2026-12-20T10:00:00Z</updated>
        <summary>Councillors approved the transport allocation overnight.</summary>
      </entry>
    </feed>`;
  const atom = parseFeed(Buffer.from(atomWithItunes), { url: 'https://chronicle.example/atom.xml', now: T0 });
  assert.equal(atom.entries[0].kind, undefined);
  assert.equal(atom.entries[0].media, undefined);
  assert.match(atom.entries[0].body, /transport allocation/);
});

test('a mixed feed classifies each item strictly by its own audio or video enclosure', () => {
  const xml = `<?xml version="1.0"?>
  <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
    <channel>
      <title>Mixed Desk</title>
      <link>https://mixed.example/</link>
      <itunes:owner><itunes:name>Desk</itunes:name></itunes:owner>
      <itunes:image href="https://mixed.example/show.jpg"/>
      <item>
        <guid>m-article</guid>
        <title>Plain article in a mixed feed</title>
        <link>https://mixed.example/article</link>
        <description>Written report with no audio attachment.</description>
        <itunes:duration>15:00</itunes:duration>
      </item>
      <item>
        <guid>m-audio</guid>
        <title>Audio briefing</title>
        <link>https://mixed.example/audio</link>
        <description>Weekly audio round-up.</description>
        <enclosure url="https://mixed.example/briefing.mp3" type="audio/mpeg" length="9000"/>
        <itunes:duration>12:30</itunes:duration>
      </item>
      <item>
        <guid>m-video</guid>
        <title>Harbour clip</title>
        <link>https://mixed.example/video</link>
        <description>Short harbour film.</description>
        <enclosure url="https://mixed.example/harbour.mp4" type="video/mp4" length="25000"/>
      </item>
      <item>
        <guid>m-photo</guid>
        <title>Photo essay</title>
        <link>https://mixed.example/photo</link>
        <description>Winter light over the pier.</description>
        <enclosure url="https://mixed.example/pier.jpg" type="image/jpeg" length="12000"/>
      </item>
    </channel>
  </rss>`;

  const parsed = parseFeed(Buffer.from(xml), { url: 'https://mixed.example/rss', now: T0 });
  assert.deepEqual(
    parsed.entries.map((entry) => ({
      guid: entry.guid,
      kind: entry.kind,
      hasMedia: Boolean(entry.media),
      picture: entry.picture,
    })),
    [
      { guid: 'm-article', kind: undefined, hasMedia: false, picture: undefined },
      { guid: 'm-audio', kind: 'podcast', hasMedia: true, picture: 'https://mixed.example/show.jpg' },
      { guid: 'm-video', kind: 'video', hasMedia: true, picture: undefined },
      { guid: 'm-photo', kind: undefined, hasMedia: false, picture: 'https://mixed.example/pier.jpg' },
    ],
  );
  assert.equal(parsed.entries[1].media.durationSec, 750);
  assert.equal(parsed.entries[2].media.mimeType, 'video/mp4');
});

test('items already stored as podcasts from an itunes:owner news feed are corrected on the next fetch', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'counterphase-feed-kind-'));
  let now = T0;
  let store = await openFeedStore({ dataDir, now: () => now });
  t.after(async () => {
    await store.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  // Simulate items previously stored before the fix: misclassified as podcast + podcasts module,
  // including one older item that has since scrolled off the feed and an ETag that would return 304.
  await store.recordFetch(FEED_URL, [
    {
      guid: 'art-1',
      url: 'https://chronicle.example/ferry-timetable',
      title: 'New ferry timetable starts on Monday',
      author: 'Lausanne Chronicle',
      excerpt: '',
      body: 'This episode has no show notes.',
      publishedAt: T0 - 3 * 3600_000,
      kind: 'podcast',
    },
    {
      guid: 'art-old',
      url: 'https://chronicle.example/old-story',
      title: 'Earlier bridge inspection',
      author: 'Lausanne Chronicle',
      excerpt: 'Engineers inspected the arch.',
      body: 'This episode has no show notes.',
      publishedAt: T0 - 24 * 3600_000,
      kind: 'podcast',
    },
  ], {
    module: 'podcasts',
    lastAttemptAt: T0 - 3600_000,
    lastSuccessAt: T0 - 3600_000,
    nextAttemptAt: T0,
    etag: '"v1"',
  });

  const feedConfig = { url: FEED_URL, title: 'Lausanne Chronicle', module: 'podcasts' };
  const before = store.listItems([feedConfig]);
  assert.deepEqual(before.map(({ title, kind, itemType, module }) => [title, kind, itemType, module]), [
    ['New ferry timetable starts on Monday', 'podcast', 'podcast', 'podcasts'],
    ['Earlier bridge inspection', 'podcast', 'podcast', 'podcasts'],
  ]);

  // On next fetch, even if the server would answer 304 for matching If-None-Match, refresher re-fetches
  // to repair stored podcast-without-media items and corrects kind, itemType, body, and module.
  const requests = [];
  const refresher = createRefresher({
    store,
    getFeeds: async () => [feedConfig],
    now: () => now,
    fetchFn: async (url, { headers }) => {
      requests.push(headers);
      if (headers['If-None-Match'] === '"v1"') {
        return { status: 304, url, headers: { etag: '"v1"' }, body: Buffer.alloc(0) };
      }
      return {
        status: 200,
        url,
        headers: { 'content-type': 'application/rss+xml', etag: '"v1"' },
        body: Buffer.from(NEWS_WITH_ITUNES_OWNER),
      };
    },
  });
  t.after(() => refresher.stop());

  now += 60_000;
  await refresher.refresh();
  assert.equal(requests.length, 1);
  assert.equal(requests[0]['If-None-Match'], undefined, 'skipped conditional 304 so misclassified items are reparsed');

  const checkItems = (list) => {
    const byTitle = new Map(list.map((item) => [item.title, item]));
    assert.equal(byTitle.get('New ferry timetable starts on Monday').kind, 'reading');
    assert.equal(byTitle.get('New ferry timetable starts on Monday').itemType, 'article');
    assert.equal(byTitle.get('New ferry timetable starts on Monday').module, 'feeds');
    assert.match(byTitle.get('New ferry timetable starts on Monday').body, /Ouchy and Evian/);
    assert.equal(byTitle.get('Vineyard terraces reopen after repairs').kind, 'reading');
    assert.equal(byTitle.get('Vineyard terraces reopen after repairs').itemType, 'article');
    assert.equal(byTitle.get('Vineyard terraces reopen after repairs').module, 'feeds');
    assert.equal(byTitle.get('Earlier bridge inspection').kind, 'reading');
    assert.equal(byTitle.get('Earlier bridge inspection').itemType, 'article');
    assert.equal(byTitle.get('Earlier bridge inspection').module, 'feeds');
    assert.equal(byTitle.get('Earlier bridge inspection').body, 'Engineers inspected the arch.');
  };

  checkItems(store.listItems([feedConfig]));
  assert.equal(store.getFeedStatus(FEED_URL).module, 'feeds');

  // Verify the corrected kinds and bodies survive reopening the database.
  await store.close();
  store = await openFeedStore({ dataDir, now: () => now });
  checkItems(store.listItems([feedConfig]));
});
