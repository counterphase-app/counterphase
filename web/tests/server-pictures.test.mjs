/** Pictures come through the server, so that no website sees the person. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { parseFeed } from '../server/feed-parser.mjs';
import { describePicture } from '../server/modules/reading/picture-file.mjs';
import { copyAtWidth } from '../server/modules/reading/picture-copy.mjs';
import { openPictures, PICTURES_DIR } from '../server/modules/reading/pictures.mjs';
import { FEED, openPaper, paper, PICTURE, png } from './server-reading-helpers.mjs';

const pictureIn = (more, text) => parseFeed(Buffer.from(paper([{ id: 'one', more, text }])), { url: FEED.url }).entries[0].picture;

test('a feed says in several ways which picture belongs to an entry', () => {
  assert.equal(pictureIn('<media:thumbnail url="/a.jpg"/>'), 'https://paper.example/a.jpg');
  assert.equal(pictureIn('<media:group><media:content medium="image" width="300" url="https://p.example/s.jpg"/><media:content medium="image" width="1200" url="https://p.example/m.jpg"/><media:content medium="image" width="4000" url="https://p.example/l.jpg"/></media:group>'), 'https://p.example/m.jpg');
  assert.equal(pictureIn('<enclosure type="image/jpeg" url="https://p.example/e.jpg"/>'), 'https://p.example/e.jpg');
  assert.equal(pictureIn('<itunes:image href="https://p.example/i.jpg"/>'), 'https://p.example/i.jpg');
  assert.equal(pictureIn('', '&lt;img width="1" height="1" src="https://track.example/x.gif"&gt;&lt;img src="https://p.example/real.jpg"&gt; Text'), 'https://p.example/real.jpg', 'a dot that counts readers is no picture');
  assert.equal(pictureIn('', '&lt;img src="data:image/gif;base64,AAAA" data-src="https://p.example/later.jpg"&gt;'), 'https://p.example/later.jpg');
  assert.equal(pictureIn('<media:thumbnail url="https://p.example/logo.svg"/>'), undefined);
  assert.equal(pictureIn('<media:thumbnail url="javascript:alert(1)"/>'), undefined);
});

test('only real pictures of a sensible size count, whatever a site calls them', () => {
  assert.deepEqual(describePicture(png(640, 400)), { mimeType: 'image/png', extension: 'png', width: 640, height: 400, hasAlpha: false });
  for (const [name, bytes] of Object.entries({
    svg: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="900" height="900"/></svg>'),
    html: Buffer.from('<!doctype html><script>alert(1)</script>                        '),
    'a bomb': png(60, 60, [30_000, 30_000]),
    'a dot': png(1, 1),
    nothing: Buffer.alloc(0),
    'a cut-off file': png().subarray(0, 20),
  })) assert.equal(describePicture(bytes), null, name);
});

test('the page gets a picture from this server, and never learns its address', async (t) => {
  const { person, agent, idOf, asked, dataDir } = await openPaper(t);
  const id = await idOf('About boat');
  const { body: { items }, text } = await person('/api/items');
  assert.equal(items[0].hasPicture, true);
  assert.ok(!text.includes('pics.example'));
  assert.equal(asked(PICTURE), 0, 'a site is not asked before someone looks');

  const first = await person(`/api/reading/picture?id=${id}&size=small`);
  assert.match(first.body.picture, /^data:image\/(?:png|jpeg);base64,/);
  await Promise.all([1, 2, 3].map(() => person(`/api/reading/picture?id=${id}&size=small`)));
  assert.equal(asked(PICTURE), 1, 'it is asked for once');
  assert.equal((await fs.readdir(path.join(dataDir, PICTURES_DIR))).length, 1);
  assert.equal((await agent(`/api/reading/picture?id=${id}&size=small`)).status, 403);
  assert.equal((await person('/api/reading/picture?id=feed-000000000000000000000000')).status, 404);
});

test('nothing is fetched for a private item, and what was there goes', async (t) => {
  const { person, idOf, asked, dataDir } = await openPaper(t);
  const id = await idOf('About boat');
  await person(`/api/reading/picture?id=${id}`);
  await person('/api/choices/private', { id, private: true });
  assert.equal((await person(`/api/reading/picture?id=${id}`)).body.picture, null);
  for (let i = 0; i < 100 && (await fs.readdir(path.join(dataDir, PICTURES_DIR))).length; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(await fs.readdir(path.join(dataDir, PICTURES_DIR)), []);
  assert.equal(asked(PICTURE), 1);
});

test('something that is no picture is not shown, and not asked for again at once', async (t) => {
  const { person, idOf, asked } = await openPaper(t, { pages: { [PICTURE]: { headers: { 'content-type': 'image/png' }, body: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' } } });
  const id = await idOf('About boat');
  for (let i = 0; i < 3; i += 1) assert.equal((await person(`/api/reading/picture?id=${id}`)).body.picture, null);
  assert.equal(asked(PICTURE), 1);
});

test('the folder has a limit, and the pictures seen longest ago go first', async (t) => {
  const { inside } = await openPaper(t);
  const bytes = png();
  const item = (n) => `feed-${String(n).padStart(24, '0')}`;
  const dataDir = await fs.mkdtemp(path.join(inside.dataDir, 'limit-'));
  const ctx = { dataDir, now: Date.now, store: { hasItem: () => true, privacy: { isPrivate: () => false } }, fetchFn: async (url) => ({ status: 200, url, headers: {}, body: bytes }) };
  const pictures = await openPictures(/** @type {any} */ (ctx), { maxFolderBytes: bytes.length * 2 + 10, copy: async () => null });
  for (const n of [1, 2]) await pictures.get(item(n), `https://p.example/${n}.png`, 'small');
  await pictures.get(item(1), 'https://p.example/1.png', 'small');
  await pictures.get(item(3), 'https://p.example/3.png', 'small');
  const left = (await fs.readdir(path.join(dataDir, PICTURES_DIR))).map((name) => name.slice(0, 29)).sort();
  assert.deepEqual(left, [item(1), item(3)]);
});

test('a small copy is made where the computer can do that', { skip: process.platform === 'darwin' ? false : 'only macOS has the tool' }, async () => {
  const bytes = png(1600, 900);
  const copied = await copyAtWidth(bytes, /** @type {any} */ (describePicture(bytes)), 260);
  assert.equal(describePicture(/** @type {Buffer} */ (copied))?.width, 260);
});

test('video thumbnails from YouTube feeds and video links are fetched through this server on a cold cache', async (t) => {
  const thumb = 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg';
  const atomThumb = 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg';
  const youtubeAtom = `<?xml version="1.0"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
    <title>Example Channel</title>
    <entry><id>yt:video:abcdefghijk</id><yt:videoId>abcdefghijk</yt:videoId><title>Channel video</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=abcdefghijk"/>
    <published>${new Date().toISOString()}</published>
    <media:group><media:thumbnail url="${atomThumb}" width="480" height="360"/></media:group></entry></feed>`;
  const linkFeed = `<rss version="2.0"><channel><title>Link Feed</title><item><guid>hn-1</guid><title>Linked video</title><link>https://www.youtube.com/watch?v=dQw4w9WgXcQ</link><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`;
  const parsedAtom = parseFeed(Buffer.from(youtubeAtom), { url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012' });
  const parsedLink = parseFeed(Buffer.from(linkFeed), { url: FEED.url });
  assert.equal(parsedAtom.entries[0].picture, atomThumb);
  assert.equal(parsedLink.entries[0].picture, thumb);

  const { person, idOf, asked } = await openPaper(t, {
    pages: {
      [FEED.url]: youtubeAtom,
      [atomThumb]: () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: png(480, 360) }),
    },
  });
  const id = await idOf('Channel video');
  const { body: { items }, text } = await person('/api/items');
  assert.equal(items[0].kind, 'video');
  assert.equal(items[0].hasPicture, true);
  assert.ok(!text.includes('i.ytimg.com'), 'thumbnail address stays on the server');
  const first = await person(`/api/reading/picture?id=${id}&size=small`);
  assert.match(first.body.picture, /^data:image\/(?:png|jpeg);base64,/);
  assert.equal(asked(atomThumb), 1);
});
