import test from 'node:test';
import assert from 'node:assert/strict';

import { parseChaptersJson, parseDuration, parseFeed } from '../server/feed-parser.mjs';
import { createAudioPlayer } from '../src/ui/audioPlayer.js';
import { renderAppHtml } from '../src/ui/render.js';
import { chaptersFromNotes, renderLinkedText } from '../src/ui/sourceViews.js';
import { launch, rss } from './server-sources-helpers.mjs';

const parse = (text, url = 'https://site.example/feed') => parseFeed(Buffer.from(text), { url, now: Date.UTC(2026, 11, 13) });
const FEED = { url: 'https://show.example/feed', title: 'Example Show' };
const episode = (n, extra = '') =>
  `<guid>e${n}</guid><title>Episode ${n}</title><description>Notes ${n}</description><pubDate>Sat, ${12 - n} Dec 2026 08:00:00 GMT</pubDate>
   <enclosure url="https://cdn.example/${n}.mp3" type="audio/mpeg" length="1000"/><itunes:duration>1:00:00</itunes:duration>${extra}`;

test('audio, length and chapters are read from RSS, Atom and JSON Feed', () => {
  const [a, b, c, d] = parse(rss('S',
    '<title>A</title><enclosure url="http://cdn.example/a.mp3" length="12" type="audio/mpeg"/><itunes:duration>62:03</itunes:duration><podcast:chapters url="https://cdn.example/a.json" type="application/json+chapters"/>',
    '<title>B</title><enclosure url="https://cdn.example/b.m4a?x=1" type=""/><psc:chapters><psc:chapter start="00:01:00.500" title="Second"/><psc:chapter start="0" title="&lt;b&gt;First"/></psc:chapters>',
    '<title>C</title><enclosure url="https://cdn.example/c.mp4" type="video/mp4"/>',
    '<title>D</title><enclosure url="https://cdn.example/d.jpg" type="image/jpeg"/>')).entries;
  assert.deepEqual([a.kind, a.media, a.body], ['podcast', { url: 'https://cdn.example/a.mp3', mimeType: 'audio/mpeg', durationSec: 3723, bytes: 12, chaptersUrl: 'https://cdn.example/a.json' }, 'This episode has no show notes.']);
  assert.deepEqual(b.media, { url: 'https://cdn.example/b.m4a?x=1', mimeType: 'audio/mp4', chapters: [{ startSec: 0, title: '<b>First' }, { startSec: 61, title: 'Second' }] });
  assert.equal(c.kind, 'video');
  assert.deepEqual([d.kind, d.media], [undefined, undefined]);

  const atom = parse('<feed><title>F</title><entry><id>1</id><title>T</title><link rel="enclosure" type="audio/ogg" href="https://cdn.example/t.ogg"/></entry></feed>').entries[0];
  assert.equal(atom.media.mimeType, 'audio/ogg');
  const json = parse(JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'J', items: [{ id: 1, title: 'T', attachments: [null, { url: 'https://cdn.example/j.mp3', mime_type: 'audio/mpeg', duration_in_seconds: 90 }] }] })).entries[0];
  assert.equal(json.media.durationSec, 90);
});

test('a feed cannot point playback at this computer, a private network or another scheme', () => {
  for (const url of ['http://127.0.0.1/a.mp3', 'https://192.168.1.1/a.mp3', 'https://nas.local/a.mp3', 'javascript:alert(1)', 'data:audio/mpeg;base64,AA', 'https://user:pass@cdn.example/a.mp3']) {
    const [entry] = parse(rss('S', `<title>A</title><enclosure url="${url}" type="audio/mpeg"/>`)).entries;
    assert.equal(entry.media, undefined, url);
  }
});

test('lengths and chapter files are checked', () => {
  assert.deepEqual(['3723', '62:03', '1:02:03', '1:02:03.9', '', 'abc', '-5', '1:2:3:4', '999999'].map(parseDuration), [3723, 3723, 3723, 3724, 0, 0, 0, 0, 0]);
  const json = (value) => parseChaptersJson(Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)));
  assert.deepEqual(json({ chapters: [{ startTime: 60.7, title: 'B' }, { startTime: 0, title: 'A' }, { startTime: 5, title: 'hidden', toc: false }, { startTime: -1, title: 'x' }, { title: 'x' }, { startTime: 9 }, null, { startTime: 7, title: { a: 1 } }] }),
    [{ startSec: 0, title: 'A' }, { startSec: 60, title: 'B' }]);
  for (const bad of ['not json', '[]', { chapters: 'x' }, '<html>']) assert.deepEqual(json(bad), []);
});

test('chapters in show notes are found, and ordinary times are not', () => {
  const notes = 'Hello\n(00:00) Intro\n12:30 - Bees\n• 1:02:03 Honey\nBye';
  assert.deepEqual(chaptersFromNotes(notes), [{ startSec: 0, title: 'Intro' }, { startSec: 750, title: 'Bees' }, { startSec: 3723, title: 'Honey' }]);
  assert.deepEqual(chaptersFromNotes(notes, 600), [], 'beyond the end of the episode');
  assert.deepEqual(chaptersFromNotes('We meet at 10:30 today.\n10:30 coffee\n9:00 earlier'), []);
});

test('addresses in plain text become links, and nothing else does', () => {
  assert.equal(renderLinkedText('See https://a.example/x_(y), ok (https://b.example).'),
    // Since 41a18dee a bare address shows its site, with the whole address in the tooltip.
    '<p>See <a href="https://a.example/x_(y)" target="_blank" rel="noopener noreferrer" title="https://a.example/x_(y)">a.example</a>, ok (<a href="https://b.example" target="_blank" rel="noopener noreferrer" title="https://b.example">b.example</a>).</p>');
  const hostile = renderLinkedText('<script>x</script> javascript:alert(1) https://a.example/"onmouseover="x https://u:p@a.example/ &');
  assert.ok(!/<script|href="javascript|"onmouseover|u:p@a\.example\/"/.test(hostile), hostile);
});

test('the position is remembered on the server, and chapters are fetched once and on request', async (t) => {
  const chapters = { chapters: [{ startTime: 0, title: 'Start' }, { startTime: 90, title: 'Middle' }] };
  const options = {
    feeds: [FEED],
    pages: { [FEED.url]: rss('S', episode(1, '<podcast:chapters url="https://cdn.example/1.json"/>'), episode(2)), 'https://cdn.example/1.json': chapters },
  };
  const first = await launch(t, options);
  let state = await first.refresh();
  assert.deepEqual(state.visibleSections.map(({ id }) => id), ['today', 'reading', 'video', 'social', 'podcast', 'mail', 'event', 'note', 'saved']);
  const [one, two] = state.items.map(({ id }) => id);
  assert.equal(first.internet.requests.length, 1, 'nothing but the feed is contacted');
  assert.deepEqual((await first.ask(`/api/sources/chapters?id=${one}`)).chapters, [{ startSec: 0, title: 'Start' }, { startSec: 90, title: 'Middle' }]);
  await first.ask(`/api/sources/chapters?id=${one}`);
  assert.deepEqual((await first.ask(`/api/sources/chapters?id=${two}`)).chapters, []);
  assert.equal(first.internet.requests.length, 2);

  await first.ask('/api/sources/position', { id: one, positionSec: 125.8 });
  await first.ask('/api/sources/position', { id: two, positionSec: 10 });
  await first.ask('/api/sources/position', { id: two, positionSec: 0 });
  for (const bad of [{ id: one, positionSec: -1 }, { id: one, positionSec: 'x' }, { id: one }, { id: 'feed-x', positionSec: 1 }, { id: { a: 1 }, positionSec: 1 }]) {
    await assert.rejects(first.ask('/api/sources/position', bad), undefined, JSON.stringify(bad));
  }
  await first.close();

  const second = await launch(t, { ...options, dataDir: first.dataDir });
  await second.store.init();
  state = second.store.getState();
  assert.deepEqual(state.items.map(({ positionSec }) => positionSec), [125, undefined]);
});

/** Enough of an audio element to follow the player. Events are sent by hand. */
class PretendAudio extends EventTarget {
  paused = true; ended = false; seeking = false; readyState = 0; currentTime = 0; duration = NaN; playbackRate = 1; defaultPlaybackRate = 1; #src = null; refuse = null;
  set src(value) { this.#src = value; this.paused = true; this.ended = false; this.readyState = 0; this.currentTime = 0; }
  get src() { return this.#src; }
  getAttribute() { return this.#src; }
  removeAttribute() { this.#src = null; }
  load() { this.paused = true; this.readyState = 0; }
  play() { this.paused = false; return this.refuse ? Promise.reject(this.refuse) : Promise.resolve(); }
  pause() { this.paused = true; this.send('pause'); }
  send(name) { this.dispatchEvent(new Event(name)); }
  ready(at = this.currentTime) { this.readyState = 4; this.currentTime = at; this.send('playing'); this.send('timeupdate'); }
}

test('the player follows play, pause, seek, speed and a change of episode', async (t) => {
  const { refresh, store } = await launch(t, { feeds: [FEED], pages: { [FEED.url]: rss('S', episode(1), episode(2)) } });
  const [one, two] = (await refresh()).items;
  const audio = new PretendAudio();
  const saved = [];
  const painted = [];
  let at = 0;
  createAudioPlayer({ store, audio, now: () => at, mediaSession: undefined, savePosition: (...args) => saved.push(args), onProgress: (id, sec) => painted.push(sec) });
  const podcast = () => store.getState().podcast;
  const positionOf = (id) => store.getState().items.find((item) => item.id === id).positionSec;

  store.seekPodcast(one.id, 100);
  await Promise.resolve();
  assert.equal(audio.src, null, 'the publisher is not contacted before play');
  store.togglePodcastPlay(one.id);
  await Promise.resolve();
  assert.deepEqual([audio.src, audio.currentTime, audio.paused], ['https://cdn.example/1.mp3', 100, false]);
  assert.match(renderAppHtml(store.getState()), /Loading audio…/);
  audio.ready();
  await Promise.resolve();
  assert.equal(podcast().loading, false);

  let redraws = 0;
  store.subscribe(() => { redraws += 1; });
  audio.currentTime = 110;
  audio.send('timeupdate');
  await Promise.resolve();
  assert.deepEqual([positionOf(one.id), painted.at(-1), redraws], [110, 110, 0], 'progress does not redraw the page');
  at += 20_000;
  audio.send('timeupdate');
  store.skipPodcast(one.id, 30);
  await Promise.resolve();
  assert.equal(audio.currentTime, 140);
  store.cyclePodcastSpeed();
  await Promise.resolve();
  assert.equal(audio.playbackRate, 1.25);

  // A refresh during playback must not move the position back.
  await refresh();
  assert.equal(positionOf(one.id), 140);

  store.togglePodcastPlay(two.id);
  await Promise.resolve();
  assert.deepEqual([audio.src, audio.currentTime, podcast().currentId], ['https://cdn.example/2.mp3', 0, two.id]);
  audio.ready(7);
  audio.pause();
  await Promise.resolve();
  assert.equal(podcast().playingId, null, 'a media key pauses the page too');
  assert.deepEqual(saved, [[one.id, 100], [one.id, 110], [one.id, 140], [one.id, 140], [two.id, 7]]);

  store.togglePodcastPlay(two.id);
  await Promise.resolve();
  assert.equal(audio.currentTime, 7);
  audio.ready();
  audio.ended = true;
  audio.send('pause');
  audio.send('ended');
  await Promise.resolve();
  assert.deepEqual([saved.at(-1), positionOf(two.id), podcast().playingId], [[two.id, 0], 0, null]);

  store.togglePodcastPlay(one.id);
  await Promise.resolve();
  audio.ready(150);
  store.closePodcast();
  await Promise.resolve();
  assert.deepEqual([audio.src, saved.at(-1)], [null, [one.id, 150]]);
});

test('an episode that cannot be played says so and can be tried again', async (t) => {
  const { refresh, store } = await launch(t, { feeds: [FEED], pages: { [FEED.url]: rss('S', episode(1)) } });
  const [one] = (await refresh()).items;
  const audio = new PretendAudio();
  createAudioPlayer({ store, audio, mediaSession: undefined, savePosition: () => {} });
  audio.refuse = Object.assign(new Error('no'), { name: 'NotSupportedError' });
  store.togglePodcastPlay(one.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.getState().podcast.playingId, null);
  assert.match(renderAppHtml(store.getState()), /is-problem" role="status">This episode could not be played/);
  audio.refuse = null;
  store.togglePodcastPlay(one.id);
  audio.ready(1);
  assert.deepEqual([store.getState().podcast.playingId, store.getState().podcast.problem], [one.id, null]);
});

test('a podcast stream that fails before playback retries the original enclosure once', async (t) => {
  const { refresh, store } = await launch(t, { feeds: [FEED], pages: { [FEED.url]: rss('S', episode(1)) } });
  const [one] = (await refresh()).items;
  const audio = new PretendAudio();
  const attempts = [];
  audio.play = async () => {
    attempts.push([audio.src, audio.currentTime]);
    if (attempts.length === 1) {
      // Browsers can report a failed media request as an unsupported source.
      audio.error = { code: 4 };
      audio.send('error');
      throw new DOMException('The media request failed', 'NotSupportedError');
    }
    audio.error = null;
    audio.paused = false;
  };
  createAudioPlayer({ store, audio, mediaSession: undefined, savePosition: () => {}, againMs: [0, 0] });

  assert.deepEqual(attempts, []);
  store.togglePodcastPlay(one.id);
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.deepEqual(attempts, [[one.media.url, 0], [one.media.url, 0]]);
  audio.ready(1);
  assert.deepEqual([store.getState().podcast.playingId, store.getState().podcast.problem], [one.id, null]);
});

test('an episode that loses its connection goes on by itself where it was, and only then says so', async (t) => {
  const { refresh, store } = await launch(t, { feeds: [FEED], pages: { [FEED.url]: rss('S', episode(1)) } });
  const [one] = (await refresh()).items;
  const audio = new PretendAudio();
  createAudioPlayer({ store, audio, mediaSession: undefined, savePosition: () => {}, againMs: [1, 1] });
  store.togglePodcastPlay(one.id);
  await Promise.resolve();
  audio.ready(1102);
  audio.send('timeupdate');
  const later = () => new Promise((resolve) => setTimeout(resolve, 15));
  audio.currentTime = 0;
  audio.send('error');
  assert.equal(store.getState().podcast.problem ?? null, null);
  await later();
  assert.deepEqual([audio.currentTime, store.getState().podcast.playingId], [1102, one.id]);
  for (let i = 0; i < 2; i += 1) {
    audio.send('error');
    await later();
  }
  assert.equal(store.getState().podcast.playingId, null);
  assert.match(store.getState().podcast.problem, /connection to this episode was lost/);
  assert.equal(store.getState().items.find(({ id }) => id === one.id).positionSec, 1102);
});
