import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import test from 'node:test';

import { parseId3Chapters, readId3Chapters } from '../server/modules/sources/id3-chapters.mjs';
import { requestOnce, safeFetch } from '../server/safe-fetch.mjs';
import { NO_BROWSER } from './browser.mjs';
import { openPaperPages } from './server-reading-helpers.mjs';
import { daysAgo, launch, rss } from './server-sources-helpers.mjs';

function size(value, syncsafe) {
  const bytes = Buffer.alloc(4);
  if (syncsafe) {
    for (let i = 3; i >= 0; i -= 1) {
      bytes[i] = value & 127;
      value >>>= 7;
    }
  } else bytes.writeUInt32BE(value);
  return bytes;
}

const frame = (id, data, version) => Buffer.concat([Buffer.from(id), size(data.length, version === 4), Buffer.alloc(2), data]);
function chapter(id, milliseconds, title, version) {
  const metadata = Buffer.alloc(16, 0xff);
  metadata.writeUInt32BE(milliseconds);
  const text = version === 3
    ? Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(title, 'utf16le')])
    : Buffer.concat([Buffer.from([3]), Buffer.from(title)]);
  return frame('CHAP', Buffer.concat([Buffer.from(id + '\0'), metadata, frame('TIT2', text, version)]), version);
}
function tag(version) {
  const data = Buffer.concat([
    frame('APIC', Buffer.alloc(2048), version),
    chapter('b', 23450, 'Café', version),
    chapter('a', 0, 'Opening', version),
    chapter('duplicate', 0, 'Duplicate', version),
  ]);
  return Buffer.concat([Buffer.from([73, 68, 51, version, 0, 0]), size(data.length, true), data]);
}
const chapters = [{ startSec: 0, title: 'Opening' }, { startSec: 23.45, title: 'Café' }];

test('ID3v2.3 and v2.4 return sorted titles and preserve subsecond positions', () => {
  for (const version of [3, 4]) {
    const data = tag(version);
    assert.deepEqual(parseId3Chapters(data), chapters);
    assert.deepEqual(parseId3Chapters(data.subarray(0, -1)), []);
  }
});

test('enclosure inspection only accepts bounded prefix ranges and cancels an ignored range', async (t) => {
  const data = tag(4);
  const ranges = [];
  let stopped;
  const cancelled = new Promise((resolve) => { stopped = resolve; });
  const server = http.createServer((req, res) => {
    const range = req.headers.range;
    ranges.push(range);
    assert.equal(req.headers['accept-encoding'], 'identity');
    if (req.url === '/ignored') {
      res.writeHead(200);
      res.write(data);
      const drip = setInterval(() => res.write(data), 10);
      res.on('close', () => { clearInterval(drip); stopped(); });
      return;
    }
    const end = Number(range.split('-')[1]);
    res.writeHead(206, { 'Content-Range': `bytes 0-${end}/${data.length + 100}` });
    res.end(data.subarray(0, end + 1));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  // The production fetcher rejects loopback. Substitute transport only to exercise actual HTTP on a fixture.
  const fetchFn = (url, options) => safeFetch(url, {
    ...options,
    transport: (remote, init) => requestOnce(new URL(remote.pathname, origin), { ...init, isAllowedAddress: () => true }),
  });
  await assert.rejects(safeFetch(origin, { prefixBytes: 10 }), { code: 'private_address' });
  assert.deepEqual(await readId3Chapters('https://audio.example/episode', fetchFn), chapters);
  assert.deepEqual(await readId3Chapters('https://audio.example/ignored', fetchFn), []);
  await cancelled;
  assert.deepEqual(ranges, ['bytes=0-9', `bytes=0-${data.length - 1}`, 'bytes=0-9']);
});

test('chapter JSON wins, inline chapters are the next fallback, and plain MP3s can have no chapters', async (t) => {
  const feed = { title: 'Fixture Radio', url: 'https://fixture.example/feed' };
  const inline = '<psc:chapters><psc:chapter start="0" title="Inline"/><psc:chapter title="Missing time"/></psc:chapters>';
  const entries = ['JSON', 'Inline', 'Plain'].map((title, n) =>
    `<guid>${n}</guid><title>${title}</title><pubDate>${new Date(daysAgo(n + 1)).toUTCString()}</pubDate>
    <enclosure url="https://fixture.example/${n}.mp3" type="audio/mpeg"/>
    ${n === 2 ? '' : inline + `<podcast:chapters url="https://fixture.example/${n}.json"/>`}`);
  const { refresh, ask, internet } = await launch(t, {
    feeds: [feed],
    pages: {
      [feed.url]: rss(feed.title, ...entries),
      'https://fixture.example/0.json': { chapters: [{ startTime: 0, title: 'JSON' }, { startTime: null, title: 'Missing' }] },
      'https://fixture.example/2.mp3': { status: 206, body: Buffer.alloc(10) },
    },
  });
  const { items } = await refresh();
  for (const item of items) {
    const result = await ask(`/api/sources/chapters?id=${item.id}&embedded=1`);
    assert.deepEqual(result.chapters, item.title === 'Plain' ? [] : [{ startSec: 0, title: item.title }]);
  }
  assert.deepEqual(internet.requests.filter(({ url }) => url.endsWith('.mp3')).map(({ url }) => url), ['https://fixture.example/2.mp3']);
});

test('web navigation loads embedded chapters after play, seeks by keyboard, and reconnects', { skip: NO_BROWSER }, async (t) => {
  const feed = { title: 'Fixture Radio', url: 'https://fixture.example/feed' };
  const media = 'https://fixture.example/episode.mp3';
  const data = tag(4);
  const { page, asked } = await openPaperPages(t, {
    feeds: [feed],
    pages: {
      [feed.url]: rss(feed.title, `<guid>one</guid><title>Fixture episode</title><description>Show notes without timestamps</description>
        <pubDate>${new Date(daysAgo(1)).toUTCString()}</pubDate><itunes:duration>100</itunes:duration>
        <enclosure url="${media}" type="audio/mpeg"/>`),
      [media]: (_url, { prefixBytes }) => ({ status: 206, body: data.subarray(0, prefixBytes) }),
    },
  });
  const tab = await page('/feed', { before: `Object.defineProperties(HTMLMediaElement.prototype, {
    src: { get() { return this.fixtureSrc; }, set(value) { this.fixtureSrc = value; this.on = false; this.at = 0; this.attempts = (this.attempts || 0) + 1; } },
    getAttribute: { value(name) { return name === 'src' ? this.fixtureSrc : Element.prototype.getAttribute.call(this, name); } },
    readyState: { get() { return this.on ? 4 : 0; } },
    paused: { get() { return !this.on; } },
    currentTime: { get() { return this.at || 0; }, set(value) { this.at = value; } },
    play: { value() { window.sound = this; this.on = true; setTimeout(() => this.dispatchEvent(new Event('playing'))); return Promise.resolve(); } },
  });` });
  await tab.run(() => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].find((item) => item.textContent.includes('Fixture episode')).click());
  await tab.until(() => document.querySelector('.detail-title')?.textContent === 'Fixture episode');
  assert.equal(asked(media), 0);
  await tab.click('[data-part="reader"] [data-action="pod-play"]');
  await tab.until(() => document.querySelectorAll('.chs .cue-row, .pod-chapters .cue-row').length >= 2);
  assert.equal(asked(media), 2);
  await tab.run(() => document.querySelector('.cue-row[data-sec="23.45"]').focus());
  await tab.press('Enter');
  await tab.until(() => window.sound.currentTime === 23.45 && document.querySelector('.cue-row[data-sec="23.45"]').getAttribute('aria-current') === 'true');
  await tab.run(() => {
    window.sound.currentTime = 44;
    window.sound.dispatchEvent(new Event('timeupdate'));
    window.sound.on = false;
    window.sound.dispatchEvent(new Event('error'));
    window.sound.dispatchEvent(new Event('pause'));
  });
  await tab.until(() => window.sound.attempts === 2 && window.sound.currentTime === 44 && !window.sound.paused);
  await tab.run(() => {
    window.sound.currentTime = 1;
    window.sound.dispatchEvent(new Event('timeupdate'));
  });
  await tab.until(() => document.querySelector('.cue-row[aria-current="true"]')?.dataset.sec === '0');
  assert.equal(asked(media), 2);
});
