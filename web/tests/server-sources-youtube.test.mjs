import test from 'node:test';
import assert from 'node:assert/strict';

import { renderAppHtml } from '../src/ui/render.js';
import { daysAgo, launch } from './server-sources-helpers.mjs';

const ID = `UC${'a'.repeat(22)}`;
const FEED = `https://www.youtube.com/feeds/videos.xml?channel_id=${ID}`;
const feed = `<?xml version="1.0"?><feed xmlns:yt="y" xmlns:media="m" xmlns="http://www.w3.org/2005/Atom"><title>Example Channel</title>
  <link rel="alternate" href="https://www.youtube.com/channel/${ID}"/><author><name>Example Channel</name></author>
  <entry><id>yt:video:abc</id><yt:videoId>abc</yt:videoId><title>A &lt;b&gt;video</title><link rel="alternate" href="https://www.youtube.com/watch?v=abc"/>
  <published>${daysAgo(1)}</published><media:group><media:description>About it: https://a.example/x
Second line</media:description><media:thumbnail url="https://i.ytimg.com/x.jpg"/></media:group></entry>
  <entry><id>yt:video:def</id><yt:videoId>def</yt:videoId><title>Second</title><link rel="alternate" href="https://www.youtube.com/watch?v=def"/><published>${daysAgo(2)}</published></entry></feed>`;
const channelPage = { headers: { 'content-type': 'text/html' }, body: `<html><link rel="alternate" type="application/rss+xml" title="RSS" href="${FEED}"></html>` };

test('a channel address of any form leads to its public feed, and videos are links', async (t) => {
  for (const address of [`youtube.com/channel/${ID}/videos`, FEED, 'https://m.youtube.com/@example/videos?x=1', 'https://www.youtube.com/user/example', 'youtube.com/c/example']) {
    const { ask, internet } = await launch(t, { pages: { [FEED]: feed, 'https://www.youtube.com/@example': channelPage, 'https://www.youtube.com/user/example': channelPage, 'https://www.youtube.com/c/example': channelPage } });
    assert.deepEqual(await ask('/api/sources/add', { address }), { added: 'Example Channel', sources: [{ id: FEED, type: 'youtube', title: 'Example Channel', address: FEED }] }, address);
    assert.ok(internet.requests.every(({ url }) => url.startsWith('https://www.youtube.com/')));
  }
  const { ask, refresh, store } = await launch(t, { pages: { [FEED]: feed } });
  await ask('/api/sources/add', { address: FEED });
  const state = await refresh();
  assert.deepEqual(state.items.map(({ kind, title, body }) => [kind, title, body]), [
    ['video', 'A <b>video', 'About it: https://a.example/x\nSecond line'], ['video', 'Second', 'This video has no description.'],
  ]);
  assert.ok(state.visibleSections.some(({ id }) => id === 'video'));
  store.setSection('video');
  store.selectItem(state.items[0].id);
  const html = renderAppHtml(store.getState());
  assert.match(html, /href="https:\/\/www\.youtube\.com\/watch\?v=abc"[^>]*rel="noopener noreferrer"[^>]*aria-label="Open original"/);
  assert.match(html, /<a href="https:\/\/a\.example\/x"/);
  assert.ok(!/<iframe|<img|ytimg|<b>video/.test(html));
});

test('a single video and a channel without a feed are explained', async (t) => {
  const { ask, internet } = await launch(t, { pages: { 'https://www.youtube.com/@nofeed': '<html></html>' } });
  for (const address of ['https://youtu.be/abc', 'https://www.youtube.com/watch?v=abc', 'youtube.com', 'https://www.youtube.com/channel/short']) {
    await assert.rejects(ask('/api/sources/add', { address }), /not a YouTube channel.*youtube\.com\/@name/, address);
  }
  assert.equal(internet.requests.length, 0);
  for (const address of ['youtube.com/@nofeed', 'youtube.com/@gone']) await assert.rejects(ask('/api/sources/add', { address }), /did not name a public feed/);
});
