/**
 * Chapters in mini players, publisher transcript formats (including HTML), and Listen & watch
 * In progress / History + Glance Continue on the shipped default server (DRAFT_MODULES).
 * Invented data only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { parseChaptersJson, parseFeed } from '../server/feed-parser.mjs';
import { createPlayback } from '../server/modules/sources/playback.mjs';
import { openSettings } from '../server/modules/sources/settings.mjs';
import { publisherTranscript } from '../server/modules/sources/transcript-metadata.mjs';
import { parseTranscript } from '../server/modules/sources/transcripts.mjs';
import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { startServer } from '../server/run-server.mjs';
import { chaptersFromNotes, chaptersOf, currentChapterOf } from '../src/player/chapters.js';
import { hasDeclaredTranscript } from '../src/player/transcript.js';
import { renderNowPlaying } from '../src/player/views.js';
import { parseYouTubeChapters } from '../src/player/youtube.js';
import { groupHistoryByDay, mediaHistoryItems, mediaInProgress } from '../src/places/saved/inProgress.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPanelTab } from './page-helpers.mjs';
import { EventEmitter } from 'node:events';

const SILENT_MEDIA = `Object.defineProperties(HTMLMediaElement.prototype, {
  src: { set(v) { this._src = v; }, get() { return this._src || ''; } },
  readyState: { get() { return 4; } },
  duration: { get() { return this._dur || 1800; } },
  currentTime: { get() { return this._at || 0; }, set(value) { this._at = Number(value) || 0; } },
  paused: { get() { return !this._playing; } },
  ended: { get() { return Boolean(this._ended); } },
  load: { value() { this._playing = false; } },
  play: {
    value() {
      this._playing = true;
      this._ended = false;
      window.__lastMedia = this;
      setTimeout(() => {
        this.dispatchEvent(new Event('durationchange'));
        this.dispatchEvent(new Event('playing'));
        this.dispatchEvent(new Event('timeupdate'));
      }, 10);
      return Promise.resolve();
    },
  },
  pause: { value() { this._playing = false; this.dispatchEvent(new Event('pause')); } },
});`;

test('chapter parsers and source precedence cover podcast:chapters JSON, Podlove, show notes, and YouTube embed', () => {
  // 1. podcast:chapters JSON
  const jsonChapters = parseChaptersJson(Buffer.from(JSON.stringify({
    version: '1.2.0',
    chapters: [
      { startTime: 0, title: 'Harbour opening' },
      { startTime: 185.4, title: 'Tide gauges' },
      { startTime: 420, title: 'Hidden sponsor', toc: false },
      { startTime: 610, title: 'Closing bell' },
    ],
  })));
  assert.deepEqual(jsonChapters, [
    { startSec: 0, title: 'Harbour opening' },
    { startSec: 185, title: 'Tide gauges' },
    { startSec: 610, title: 'Closing bell' },
  ]);

  // 2. Podlove Simple Chapters inline in RSS
  const rss = `<?xml version="1.0"?><rss version="2.0" xmlns:psc="http://podlove.org/simple-chapters" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
    <channel><title>Harbour Radio</title><item>
      <guid>ep-podlove</guid><title>Winter Ferries</title>
      <enclosure url="https://audio.example/ferries.mp3" type="audio/mpeg" length="1234"/>
      <itunes:duration>1800</itunes:duration>
      <psc:chapters>
        <psc:chapter start="00:00:00" title="Dockside"/>
        <psc:chapter start="00:05:30" title="Engine room"/>
        <psc:chapter start="00:15:00" title="Crossing"/>
      </psc:chapters>
    </item></channel></rss>`;
  const podlove = parseFeed(Buffer.from(rss), { url: 'https://audio.example/feed.xml' }).entries[0].media.chapters;
  assert.deepEqual(podlove, [
    { startSec: 0, title: 'Dockside' },
    { startSec: 330, title: 'Engine room' },
    { startSec: 900, title: 'Crossing' },
  ]);

  // 3. Show-notes timestamps: requires >= 3 ascending lines
  assert.deepEqual(
    chaptersFromNotes('0:00 Morning\n4:30 Midday\n12:00 Evening', 1800),
    [{ startSec: 0, title: 'Morning' }, { startSec: 270, title: 'Midday' }, { startSec: 720, title: 'Evening' }],
  );
  assert.deepEqual(chaptersFromNotes('0:00 Only two\n5:00 Lines', 1800), []);
  assert.deepEqual(chaptersFromNotes('0:00 First\n10:00 Second\n5:00 Backwards', 1800), []);

  // 4. YouTube embed chapter formats
  assert.deepEqual(
    parseYouTubeChapters({ chapters: [{ startSec: 0, title: 'Intro' }, { startTime: 95, title: 'Timber framing' }] }, 600),
    [{ startSec: 0, title: 'Intro' }, { startSec: 95, title: 'Timber framing' }],
  );
  assert.deepEqual(
    parseYouTubeChapters({
      multiMarkersPlayerBarRenderer: {
        markersMap: [{
          value: {
            chapters: [
              { chapterRenderer: { timeRangeStartMillis: 0, title: { simpleText: 'Start' } } },
              { chapterRenderer: { timeRangeStartMillis: 120_000, title: { runs: [{ text: 'Keel' }] } } },
            ],
          },
        }],
      },
    }, 600),
    [{ startSec: 0, title: 'Start' }, { startSec: 120, title: 'Keel' }],
  );

  // Precedence: podcast:chapters JSON > Podlove > show notes > YouTube embed
  const item = {
    id: 'ep-1',
    body: '0:00 Note A\n2:00 Note B\n4:00 Note C',
    durationSec: 1800,
    media: { chapters: [{ startSec: 0, title: 'Podlove A' }] },
  };
  assert.equal(chaptersOf({ podcast: { chapters: { 'ep-1': [{ startSec: 0, title: 'JSON A' }] }, embedChapters: { 'ep-1': [{ startSec: 0, title: 'Embed A' }] } } }, item)[0].title, 'JSON A');
  assert.equal(chaptersOf({ podcast: { chapters: {}, embedChapters: { 'ep-1': [{ startSec: 0, title: 'Embed A' }] } } }, item)[0].title, 'Podlove A');
  assert.equal(chaptersOf({ podcast: { chapters: {}, embedChapters: { 'ep-1': [{ startSec: 0, title: 'Embed A' }] } } }, { ...item, media: {} })[0].title, 'Note A');
  assert.equal(chaptersOf({ podcast: { chapters: {}, embedChapters: { 'ep-1': [{ startSec: 0, title: 'Embed A' }] } } }, { ...item, body: 'Plain notes', media: {} })[0].title, 'Embed A');
  assert.equal(currentChapterOf(podlove, 400).title, 'Engine room');

  // No chapters and no transcript: no controls, no empty chapter slot
  const bareItem = { id: 'ep-bare', kind: 'podcast', title: 'Plain episode', sourceLabel: 'Plain Show', durationSec: 600, positionSec: 30, body: 'No timestamps here.', media: { url: 'https://audio.example/plain.mp3', mimeType: 'audio/mpeg' } };
  const bareState = {
    isServerMode: true, isReadOnly: false, items: [bareItem], shortcuts: {}, view: {},
    podcast: { currentId: bareItem.id, playingId: bareItem.id, queue: [], chapters: {}, embedChapters: {}, speed: 1 },
    server: { ai: { state: 'off' } },
  };
  const cardHtml = renderNowPlaying(bareState, { inGlance: true });
  assert.equal(cardHtml.includes('data-pod-chapter'), false);
  assert.equal(cardHtml.includes('pod-chapter-prev'), false);
  assert.equal(cardHtml.includes('data-menu="chapters"'), false);
  assert.equal(cardHtml.includes('pod-open-transcript'), false);
  assert.equal(hasDeclaredTranscript(bareState, bareItem), false);
});

test('transcript format preference and parsers handle VTT, SRT, JSON, plain text, and HTML', () => {
  const feedUrl = 'https://cast.example/feed.xml';
  const mediaUrl = 'https://cast.example/ep1.mp3';
  const pick = (links) => publisherTranscript(links, feedUrl, mediaUrl, 1200)?.type;
  assert.equal(pick([{ url: 'https://cast.example/t.html', type: 'text/html' }, { url: 'https://cast.example/t.txt', type: 'text/plain' }]), 'text/plain');
  assert.equal(pick([{ url: 'https://cast.example/t.html', type: 'text/html' }, { url: 'https://cast.example/t.json', type: 'application/json' }]), 'application/json');
  assert.equal(pick([{ url: 'https://cast.example/t.json', type: 'application/json' }, { url: 'https://cast.example/t.srt', type: 'application/srt' }]), 'application/x-subrip');
  assert.equal(pick([{ url: 'https://cast.example/t.srt', type: 'application/srt' }, { url: 'https://cast.example/t.vtt', type: 'text/vtt' }]), 'text/vtt');
  assert.equal(pick([{ url: 'https://cast.example/t.html', type: 'text/html' }]), 'text/html');

  // HTML transcript parser strips scripts/styles and extracts paragraphs
  const htmlDoc = '<!doctype html><html><head><style>p{color:red}</style><script>alert(1)</script></head><body><p>Welcome to Harbour Radio.</p><p>Today we inspect the dry dock.</p></body></html>';
  assert.deepEqual(
    parseTranscript(Buffer.from(htmlDoc), 'text/html', 'text/html; charset=utf-8', 600),
    [{ text: 'Welcome to Harbour Radio.' }, { text: 'Today we inspect the dry dock.' }],
  );
  // Non-HTML types still refuse HTML responses
  assert.deepEqual(parseTranscript(Buffer.from(htmlDoc), 'text/plain', 'text/html', 600), []);
  // Size cap still enforced for HTML
  assert.deepEqual(parseTranscript(Buffer.from(`<p>${'a'.repeat(512 * 1024)}</p>`), 'text/html', 'text/html', 600), []);
});

test('playback settings migrate legacy positions without loss, track finished/lastPlayedAt, and keep history local to person door', async () => {
  let stored = {
    feeds: [],
    positions: { 'ep-old': 245, 'vid-old': 90 },
    positionsAt: { 'ep-old': 1_700_000_000_000 },
    watched: ['vid-done'],
  };
  const settings = await openSettings({
    read: async () => structuredClone(stored),
    write: async (next) => { stored = structuredClone(next); },
  });
  assert.equal(settings.value.positions['ep-old'], 245, 'existing positions kept intact');
  assert.equal(settings.value.history['ep-old'].positionSec, 245);
  assert.equal(settings.value.history['ep-old'].lastPlayedAt, 1_700_000_000_000);
  assert.equal(settings.value.history['ep-old'].finished, false);
  assert.equal(settings.value.history['vid-done'].finished, true);

  const items = [
    { id: 'ep-old', kind: 'podcast', title: 'Old Ep', durationSec: 1200, status: 'active' },
    { id: 'vid-done', kind: 'video', title: 'Done Vid', durationSec: 600, status: 'active' },
  ];
  const ctx = {
    store: { events: new EventEmitter(), touch() {}, noteUse() {} },
    fetchFn: async () => ({ status: 404, body: Buffer.alloc(0) }),
    now: () => 1_700_000_500_000,
  };
  const playback = createPlayback(ctx, settings);
  const personDoor = { name: 'person', getItem: (id) => items.find((i) => i.id === id) };
  const agentDoor = { name: 'agent', getItem: (id) => items.find((i) => i.id === id) };

  const decoratedPerson = playback.decorate(items, personDoor);
  assert.equal(decoratedPerson[0].positionSec, 245);
  assert.equal(decoratedPerson[0].lastPlayedAt, 1_700_000_000_000);
  assert.equal(decoratedPerson[1].finished, true);

  const decoratedAgent = playback.decorate(items, agentDoor);
  assert.equal(decoratedAgent[0].lastPlayedAt, undefined, 'history timestamps stay private to person door');
  assert.equal(decoratedAgent[1].finished, undefined);

  await playback.updateHistory({ id: 'ep-old', action: 'mark-played' }, personDoor);
  const afterMark = playback.decorate(items, personDoor);
  assert.equal(afterMark[0].finished, true);
  assert.equal(afterMark[0].positionSec, undefined);
  assert.equal(mediaInProgress(afterMark).length, 0);
  assert.equal(mediaHistoryItems(afterMark).length, 2);

  await playback.updateHistory({ id: 'ep-old', action: 'remove' }, personDoor);
  const afterRemove = playback.decorate(items, personDoor);
  assert.equal(afterRemove[0].finished, undefined);
  assert.equal(afterRemove[0].lastPlayedAt, undefined);

  const now = new Date(2026, 11, 22, 15, 0).getTime();
  const grouped = groupHistoryByDay([
    { id: 'a', kind: 'podcast', finished: true, lastPlayedAt: now - 3600_000 },
    { id: 'b', kind: 'video', finished: true, lastPlayedAt: now - 26 * 3600_000 },
  ], now);
  assert.deepEqual(grouped.map((g) => g.label), ['Today', 'Yesterday']);
});

test('shipped default server: chapters seek in Glance & top-bar pill, transcript follows & seeks in Context, In progress & History survive reload and resume at saved second', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-player-hist-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  const FEED_URL = 'https://harbour.example/podcast.xml';
  const VIDEO_FEED_URL = 'https://harbour.example/videos.xml';
  const CHAPTERS_URL = 'https://harbour.example/ep1-chapters.json';
  const TRANSCRIPT_URL = 'https://harbour.example/ep1.vtt';
  const AUDIO_1 = 'https://harbour.example/ep1.mp3';
  const AUDIO_2 = 'https://harbour.example/ep2.mp3';
  const VIDEO_1 = 'https://harbour.example/vid1.mp4';

  const now = Date.now();
  const podcastRss = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0">
      <channel><title>Harbour Dispatch</title>
        <item>
          <guid>ep-1</guid><title>Tide Tables Explained</title>
          <description>An episode about tide tables.</description>
          <pubDate>${new Date(now - 3600_000).toUTCString()}</pubDate>
          <itunes:duration>1800</itunes:duration>
          <enclosure url="${AUDIO_1}" type="audio/mpeg" length="120000"/>
          <podcast:chapters url="${CHAPTERS_URL}" type="application/json+chapters"/>
          <podcast:transcript url="${TRANSCRIPT_URL}" type="text/vtt"/>
        </item>
        <item>
          <guid>ep-2</guid><title>Quiet Harbour Notes</title>
          <description>An episode with no chapters and no transcript.</description>
          <pubDate>${new Date(now - 7200_000).toUTCString()}</pubDate>
          <itunes:duration>900</itunes:duration>
          <enclosure url="${AUDIO_2}" type="audio/mpeg" length="80000"/>
        </item>
      </channel>
    </rss>`;

  const videoRss = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
      <channel><title>Boatyard Films</title>
        <item>
          <guid>vid-1</guid><title>Caulking the Hull</title>
          <description>0:00 Prep\n1:00 Oakum\n3:00 Pitch</description>
          <pubDate>${new Date(now - 1800_000).toUTCString()}</pubDate>
          <itunes:duration>600</itunes:duration>
          <enclosure url="${VIDEO_1}" type="video/mp4" length="240000"/>
        </item>
      </channel>
    </rss>`;

  const chaptersJson = JSON.stringify({
    version: '1.2.0',
    chapters: [
      { startTime: 0, title: 'Harbour opening' },
      { startTime: 180, title: 'Spring tides' },
      { startTime: 600, title: 'Listener mail' },
    ],
  });

  const vtt = `WEBVTT

00:00:00.000 --> 00:03:00.000
<v Maya>Welcome to Harbour Dispatch.</v>

00:03:00.000 --> 00:06:00.000
<v Maya>Spring tides rise highest around the equinox.</v>

00:10:00.000 --> 00:12:00.000
<v Maya>Thank you for writing in from Selby Quay.</v>`;

  const fetched = [];
  const pages = {
    [FEED_URL]: { status: 200, headers: { 'content-type': 'application/rss+xml' }, body: Buffer.from(podcastRss) },
    [VIDEO_FEED_URL]: { status: 200, headers: { 'content-type': 'application/rss+xml' }, body: Buffer.from(videoRss) },
    [CHAPTERS_URL]: { status: 200, headers: { 'content-type': 'application/json+chapters' }, body: Buffer.from(chaptersJson) },
    [TRANSCRIPT_URL]: { status: 200, headers: { 'content-type': 'text/vtt' }, body: Buffer.from(vtt) },
  };

  await createConfigFile(dataDir).write({
    format: CONFIG_FORMAT,
    ai: { type: 'none' },
    interests: { status: 'chosen', topics: [] },
    accounts: 'later',
    feeds: [
      { url: FEED_URL, title: 'Harbour Dispatch' },
      { url: VIDEO_FEED_URL, title: 'Boatyard Films' },
    ],
  });

  const server = await startServer({
    dataDir,
    port: 0,
    refreshInBackground: false,
    fetchFn: async (url) => {
      fetched.push(String(url));
      const hit = pages[String(url)];
      return hit ? { ...hit, url: String(url) } : { status: 404, url: String(url), headers: {}, body: Buffer.alloc(0) };
    },
  });
  t.after(() => server.close());

  const launch = new URL(server.url);
  const origin = launch.origin;
  const sessionRes = await fetch(`${origin}/api/session`, {
    method: 'POST',
    headers: { Origin: origin, 'X-Counterphase-Launch': launch.hash.slice('#cap='.length) },
  });
  assert.equal(sessionRes.status, 200, 'session exchange succeeds');
  const { token } = await sessionRes.json();
  const api = async (endpoint, body) => {
    const res = await fetch(`${origin}/api/${endpoint}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: origin, 'X-Counterphase-Token': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal(res.ok, true, `${endpoint} returned ${res.status}`);
    return res.json();
  };

  await api('refresh', {});
  for (let i = 0; i < 400 && (await api('items')).refreshing; i += 1) await new Promise((r) => setTimeout(r, 10));
  const allItems = (await api('items')).items;
  const ep1 = allItems.find((i) => i.title === 'Tide Tables Explained');
  const ep2 = allItems.find((i) => i.title === 'Quiet Harbour Notes');
  const vid1 = allItems.find((i) => i.title === 'Caulking the Hull');
  assert.ok(ep1 && ep2 && vid1, 'seeded podcast and video items present');

  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());

  const page = await browser.page(`${origin}/feed/listen`, {
    width: 1440, height: 900,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)});\n${SILENT_MEDIA}`,
  });

  // Wait for Listen & watch to load; selecting ep1 must NOT fetch chapters or transcript yet!
  await page.until((title) => [...document.querySelectorAll('[data-action="select-item"]')].some((b) => b.textContent.includes(title)), ep1.title);

  // First play ep2 (no chapters, no transcript) -> verify NO chapter or transcript controls exist
  await page.run((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)?.click(), ep2.id);
  await page.until((title) => document.querySelector('[data-part="reader"]')?.textContent.includes(title), ep2.title);
  await page.click('[data-part="reader"] [data-action="pod-play"]');
  await page.until(() => document.querySelector('[data-part="panel"] [data-widget="playing"]')?.textContent.includes('Quiet Harbour Notes'));
  assert.equal(await page.run(() => Boolean(document.querySelector('[data-part="panel"] [data-pod-chapter]'))), false, 'no chapter label when episode has no chapters');
  assert.equal(await page.run(() => Boolean(document.querySelector('[data-part="panel"] [data-action="pod-chapter-next"]'))), false, 'no next-chapter button when episode has no chapters');
  assert.equal(await page.run(() => Boolean(document.querySelector('[data-part="panel"] [data-menu="chapters"]'))), false, 'no Chapters menu when episode has no chapters');
  assert.equal(await page.run(() => Boolean(document.querySelector('[data-part="panel"] [data-action="pod-open-transcript"]'))), false, 'no Transcript button when episode has no transcript');

  // Now select ep1 -> must NOT fetch chapters or transcript before play
  await page.run((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)?.click(), ep1.id);
  await page.until((title) => document.querySelector('[data-part="reader"]')?.textContent.includes(title), ep1.title);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(fetched.filter((u) => u === CHAPTERS_URL).length, 0, 'chapters JSON not fetched before play');
  assert.equal(fetched.filter((u) => u === TRANSCRIPT_URL).length, 0, 'transcript not fetched before ask');

  // Press Play on ep1 -> chapters JSON fetched once, Glance Now playing shows current chapter + prev/next + Chapters + Transcript
  await page.click('[data-part="reader"] [data-action="pod-play"]');
  await page.until(() => document.querySelector('[data-part="panel"] [data-pod-chapter]')?.textContent === 'Harbour opening');
  assert.equal(fetched.filter((u) => u === CHAPTERS_URL).length, 1, 'chapters JSON fetched once on play');
  assert.equal(await page.run(() => Boolean(document.querySelector('[data-part="panel"] [data-action="pod-chapter-next"]'))), true);
  assert.equal(await page.run(() => Boolean(document.querySelector('[data-part="panel"] [data-action="pod-open-transcript"]'))), true);

  // Seek by chapter via Next chapter button in Glance Now playing card
  await page.click('[data-part="panel"] [data-action="pod-chapter-next"]');
  await page.until(() => document.querySelector('[data-part="panel"] [data-pod-chapter]')?.textContent === 'Spring tides');
  assert.equal(await page.run(() => Math.floor(window.__lastMedia.currentTime)), 180);

  // Open Chapters menu from Glance Now playing card and seek to chapter 3 ("Listener mail")
  await page.click('[data-part="panel"] [data-menu="chapters"]');
  await page.until(() => [...document.querySelectorAll('.pop button')].some((b) => b.textContent.includes('Listener mail')));
  await page.run(() => [...document.querySelectorAll('.pop button')].find((b) => b.textContent.includes('Listener mail')).click());
  await page.until(() => document.querySelector('[data-part="panel"] [data-pod-chapter]')?.textContent === 'Listener mail');
  assert.equal(await page.run(() => Math.floor(window.__lastMedia.currentTime)), 600);

  // Close panel -> open top-bar audio pill popover -> shows current chapter & Chapters list, clicking seeks
  await page.click('[data-action="toggle-panel"]');
  await page.until(() => document.querySelector('.route-design-header .rail-play .rail-art'));
  await page.click('.route-design-header .rail-play .rail-art');
  await page.until(() => document.querySelector('.pop.player-pill-pop [data-pod-chapter]')?.textContent === 'Listener mail');
  await page.click('.pop.player-pill-pop [data-do="chapters"]');
  await page.until(() => document.querySelector('.pop.player-pill-pop .pill-chapter-list .cue-row.is-current')?.textContent.includes('Listener mail'));
  await page.click('.pop.player-pill-pop .pill-chapter-list [data-sec="180"]');
  await page.until(() => document.querySelector('.pop.player-pill-pop [data-pod-chapter]')?.textContent === 'Spring tides');
  await page.press('Escape');

  // Open a different item (ep2) in reader so reader is busy, then click Transcript from top-bar pill -> opens in Context tab
  await page.run((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)?.click(), ep2.id);
  await page.until((title) => document.querySelector('[data-part="reader"]')?.textContent.includes(title), ep2.title);
  await page.click('.route-design-header .rail-play .rail-art');
  await page.until(() => document.querySelector('.pop.player-pill-pop [data-do="transcript"]'));
  await page.click('.pop.player-pill-pop [data-do="transcript"]');
  await page.until(() => document.querySelector('[data-part="panel"] [data-transcript-id]')?.textContent.includes('Spring tides rise highest'));
  assert.equal(fetched.filter((u) => u === TRANSCRIPT_URL).length, 1, 'transcript fetched once on ask');
  // Current cue highlighted at 180s
  assert.match(await page.run(() => document.querySelector('[data-part="panel"] .transcript-list .cue-row.is-current')?.textContent || ''), /Spring tides rise highest/);
  // Clicking cue at 600s seeks playback and updates highlight
  await page.click('[data-part="panel"] .transcript-list [data-sec="600"]');
  await page.until(() => Math.floor(window.__lastMedia.currentTime) === 600);
  await page.until(() => document.querySelector('[data-part="panel"] .transcript-list .cue-row.is-current')?.textContent.includes('Selby Quay'));
  // Filter box searches the transcript
  await page.run(() => {
    const input = document.querySelector('[data-part="panel"] #transcript-search-input');
    input.value = 'equinox';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.until(() => document.querySelectorAll('[data-part="panel"] .transcript-list .cue-row').length === 1);
  // Clear filter and seek ep1 back to 180s
  await page.run(() => {
    const input = document.querySelector('[data-part="panel"] #transcript-search-input');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.click('[data-part="panel"] .transcript-list [data-sec="180"]');
  await page.until(() => Math.floor(window.__lastMedia.currentTime) === 180);

  // Now play a second item (video vid1 with show-notes chapters) and verify the floating video mini player shows chapters + seeks
  await page.run((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)?.click(), vid1.id);
  await page.until((title) => document.querySelector('[data-part="reader"]')?.textContent.includes(title), vid1.title);
  await page.click('.video-slot .video-start');
  await page.until(() => window.__lastMedia && document.querySelector('.video-reader-tools [aria-label="Pause"]'));
  // Select ep2 and ensure panel is closed so the playing video moves into the floating video mini player
  if (await page.run(() => document.querySelector('.app-root')?.dataset.panel === 'open')) {
    await page.click('[data-action="toggle-panel"]');
    await page.until(() => document.querySelector('.app-root')?.dataset.panel === 'closed');
  }
  await page.run((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)?.click(), ep2.id);
  await page.until(() => document.querySelector('.app-root')?.dataset.video === 'small');
  await page.until(() => document.querySelector('[data-part="player"] .now-video [data-pod-chapter]')?.textContent === 'Prep');
  assert.equal(await page.run(() => Boolean(document.querySelector('[data-part="player"] .now-video [data-action="pod-chapter-next"]'))), true, 'video mini player shows next chapter button');
  assert.equal(await page.run(() => Boolean(document.querySelector('[data-part="player"] .now-video [data-menu="chapters"]'))), true, 'video mini player shows Chapters button');
  await page.click('[data-part="player"] .now-video [data-action="pod-chapter-next"]');
  await page.until(() => document.querySelector('[data-part="player"] .now-video [data-pod-chapter]')?.textContent === 'Oakum');
  assert.equal(await page.run(() => Math.floor(window.__lastMedia.currentTime)), 60);

  // Save positions for ep1 (180s) and vid1 (90s, newer) and reload
  await api('sources/position', { id: ep1.id, positionSec: 180, durationSec: 1800 });
  await new Promise((r) => setTimeout(r, 20));
  await api('sources/position', { id: vid1.id, positionSec: 90, durationSec: 600 });

  // Reload the page completely and verify In progress, History, Glance Continue, and Resume at saved second
  await page.reload();

  // Glance Continue widget automatically shows in-progress items
  await openPanelTab(page, 'glance');
  await page.until(() => document.querySelector('[data-widget="continue"]')?.textContent.includes('Caulking the Hull'));
  assert.match(await page.run(() => document.querySelector('[data-widget="continue"]').textContent), /Tide Tables Explained/);

  await page.goTo(`${origin}/library/in-progress`);
  // Library > In progress shows both items newest played first with Resume · N min left
  await page.click('[data-action="library-tab"][data-tab="in-progress"]');
  await page.until(() => document.querySelectorAll('[data-library-list="in-progress"] .lib-row').length === 2);
  const order = await page.run(() => [...document.querySelectorAll('[data-library-list="in-progress"] .lib-row h3')].map((h) => h.textContent.trim()));
  assert.deepEqual(order, ['Caulking the Hull', 'Tide Tables Explained'], 'newest played first');
  const resumeText = await page.run((id) => document.querySelector(`[data-library-list="in-progress"] [data-id="${id}"] .plb`)?.textContent, ep1.id);
  assert.match(resumeText, /Resume · 27 min left/);

  // Clicking Resume continues at the saved second (180s)
  await page.click(`[data-library-list="in-progress"] [data-id="${ep1.id}"] .plb`);
  await page.until(() => window.__lastMedia && Math.floor(window.__lastMedia.currentTime) === 180);

  // The episode just resumed moves to the top. A press before that can land on the row that takes its place.
  await page.until((title) => document.querySelector('[data-library-list="in-progress"] .lib-row h3')?.textContent.trim() === title, ep1.title);

  // Mark as played moves ep1 out of In progress and into History (under Today)
  await page.click(`[data-library-list="in-progress"] [data-id="${ep1.id}"] [data-action="media-mark-played"]`);
  await page.until(() => document.querySelectorAll('[data-library-list="in-progress"] .lib-row').length === 1);
  await page.click('[data-action="library-tab"][data-tab="history"]');
  await page.until(() => document.querySelector('[data-library-list="history"] h2')?.textContent.includes('Today'));
  assert.ok(await page.run(() => document.querySelector('[data-library-list="history"]')?.textContent.includes('Tide Tables Explained')));
  assert.ok(await page.run((id) => Boolean(document.querySelector(`[data-library-list="history"] [data-id="${id}"] [data-action="media-play-again"]`)), ep1.id));

  // Remove from history removes vid1 and persists across reload
  await page.click(`[data-library-list="history"] [data-id="${vid1.id}"] [data-action="library-remove-history"]`);
  await page.until((title) => !document.querySelector('[data-library-list="history"]')?.textContent.includes(title), vid1.title);
  await page.reload();
  await page.until(() => document.querySelector('[data-action="library-tab"][data-tab="history"]'));
  await page.click('[data-action="library-tab"][data-tab="history"]');
  await page.until(() => document.querySelector('[data-library-list="history"]')?.textContent.includes('Tide Tables Explained'));
  assert.equal(await page.run((title) => document.querySelector('[data-library-list="history"]')?.textContent.includes(title), vid1.title), false);
  // Marked as played while it was in the player: the mark is what is kept, not where it was.
  const marked = (await api('items')).items.find((i) => i.id === ep1.id);
  assert.deepEqual([marked.finished, marked.positionSec || 0], [true, 0]);
});
