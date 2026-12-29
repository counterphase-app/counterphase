// When a browser content or tracker blocker blocks an intermediate podcast redirect hop (such as podtrac, mgln.ai,
// clrtpod or pscrb.fm), Counterphase resolves the HTTPS redirect chain on the local server and plays the final HTTPS
// CDN audio URL directly without weakening CSP or downloading the episode body.
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import test from 'node:test';

import { readId3Chapters } from '../server/modules/sources/id3-chapters.mjs';
import { requestOnce, safeFetch } from '../server/safe-fetch.mjs';
import { createAudioPlayer, INSECURE_AUDIO_PROBLEM, PRESS_PLAY_AGAIN } from '../src/player/audioPlayer.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPaper } from './server-reading-helpers.mjs';

class PretendAudio extends EventTarget {
  paused = true; ended = false; seeking = false; readyState = 0; currentTime = 0; duration = NaN; playbackRate = 1; defaultPlaybackRate = 1; #src = null; error = null; playCalls = 0; removeCalls = 0; srcs = [];
  set src(value) { this.#src = value; this.srcs.push(value); this.error = null; this.paused = true; this.ended = false; this.readyState = 0; this.currentTime = 0; }
  get src() { return this.#src; }
  getAttribute() { return this.#src; }
  removeAttribute() { this.#src = null; this.removeCalls += 1; }
  load() { this.paused = true; this.readyState = 0; }
  play() { this.playCalls += 1; this.paused = false; return this.onPlay ? this.onPlay(this.#src, this) : Promise.resolve(); }
  pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
}

function makeStore(items) {
  const state = {
    isServerMode: true,
    isReadOnly: false,
    section: 'feed',
    theme: 'paper',
    look: {},
    shortcuts: {},
    panel: { isOpen: true, tab: 'glance', order: ['playing'], folded: [], widgetOptions: {} },
    items,
    podcast: { playingId: null, currentId: null, speed: 1, seekSeq: 0, loading: false, queue: [], problem: null },
  };
  const listeners = [];
  const notify = () => listeners.forEach((fn) => fn(state));
  return {
    getState: () => state,
    subscribe: (fn) => listeners.push(fn),
    togglePodcastPlay: (id) => {
      state.podcast = { ...state.podcast, playingId: state.podcast.playingId === id ? null : id, currentId: id, problem: null };
      notify();
    },
    reportPodcast: (id, { stopped, loading, problem, positionSec } = {}) => {
      const next = { ...state.podcast };
      if (loading !== undefined) next.loading = loading;
      if (problem !== undefined) next.problem = problem;
      if (stopped && next.playingId === id) next.playingId = null;
      if (positionSec !== undefined) {
        const item = state.items.find((entry) => entry.id === id);
        if (item) item.positionSec = positionSec;
      }
      state.podcast = next;
      notify();
    },
    playNext() {},
  };
}

function tinyWav() {
  const sampleRate = 8000;
  const samples = 4000;
  const dataSize = samples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

const TRACKED_URL = 'https://www.podtrac.example/pts/redirect.mp3/mgln.example/e/613/clrtpod.example/pscrb.example/upgrade652.mp3';
const RESOLVED_URL = 'https://content.libsyn.example/p/upgrade652.mp3?Signature=abc123';

test('audioPlayer resolves blocked tracker enclosure in place, caches it, and refreshes on later signed-URL expiry', async () => {
  const item = { id: 'pod-1', kind: 'podcast', title: '652: Upgradies', sourceLabel: 'Upgrade', positionSec: 0, durationSec: 7125, media: { url: TRACKED_URL, mimeType: 'audio/mpeg' } };
  const store = makeStore([item]);
  const audio = new PretendAudio();
  let tMs = 1000;
  let resolves = 0;
  const resolvedQueue = [
    { url: RESOLVED_URL },
    { url: 'https://content.libsyn.example/p/upgrade652.mp3?Signature=fresh456' },
  ];
  audio.onPlay = (src, el) => {
    if (src === TRACKED_URL) {
      el.error = { code: 4 };
      el.dispatchEvent(new Event('error'));
      return Promise.reject(Object.assign(new Error('blocked'), { name: 'NotSupportedError' }));
    }
    if (src === RESOLVED_URL && resolves === 1 && el.currentTime >= 30) {
      el.error = { code: 2 };
      el.dispatchEvent(new Event('error'));
      return Promise.reject(Object.assign(new Error('expired'), { name: 'NotSupportedError' }));
    }
    el.readyState = 4;
    el.dispatchEvent(new Event('playing'));
    return Promise.resolve();
  };

  createAudioPlayer({
    store,
    audio,
    now: () => tMs,
    mediaSession: undefined,
    savePosition: () => {},
    againMs: [5, 5],
    resolveAudio: async () => {
      resolves += 1;
      return resolvedQueue.shift();
    },
  });

  store.togglePodcastPlay(item.id);
  await new Promise((resolve) => setTimeout(resolve, 25));

  assert.equal(resolves, 1);
  assert.equal(audio.src, RESOLVED_URL);
  assert.equal(audio.removeCalls, 1, 'switches src in place after resolve without an extra unload');
  assert.equal(store.getState().podcast.playingId, item.id);
  assert.equal(store.getState().podcast.problem, null);

  // Advance playback so the player knows audio really played, then simulate a signed URL expiring after a pause.
  audio.currentTime = 30;
  audio.dispatchEvent(new Event('timeupdate'));
  audio.error = { code: 2 };
  audio.dispatchEvent(new Event('error'));
  await new Promise((resolve) => setTimeout(resolve, 25));

  assert.equal(resolves, 2, 're-resolves when a previously resolved signed URL fails later');
  assert.equal(audio.src, 'https://content.libsyn.example/p/upgrade652.mp3?Signature=fresh456');
  assert.equal(audio.currentTime, 30);
  assert.equal(store.getState().podcast.playingId, item.id);
});

test('audioPlayer surfaces insecure redirect from server resolution, handles NotAllowedError cleanly, and drops stale resolves', async () => {
  // 1. Server reports insecure http:// redirect hop.
  const item1 = { id: 'pod-http', kind: 'podcast', title: 'Legacy Show', sourceLabel: 'Radio', media: { url: TRACKED_URL, mimeType: 'audio/mpeg' } };
  const store1 = makeStore([item1]);
  const audio1 = new PretendAudio();
  audio1.onPlay = (_src, el) => {
    el.error = { code: 4 };
    return Promise.reject(Object.assign(new Error('blocked'), { name: 'NotSupportedError' }));
  };
  createAudioPlayer({
    store: store1, audio: audio1, mediaSession: undefined, savePosition: () => {}, againMs: [5],
    resolveAudio: async () => ({ url: null, insecure: true }),
  });
  store1.togglePodcastPlay(item1.id);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(store1.getState().podcast.problem, INSECURE_AUDIO_PROBLEM);
  assert.equal(audio1.playCalls, 1);

  // 2. Autoplay policy rejects async play() after resolve: keeps cached resolved URL so next Play starts synchronously.
  const item2 = { id: 'pod-safari', kind: 'podcast', title: 'Safari Show', sourceLabel: 'Upgrade', media: { url: TRACKED_URL, mimeType: 'audio/mpeg' } };
  const store2 = makeStore([item2]);
  const audio2 = new PretendAudio();
  let blockedAutoplayOnce = false;
  let safariResolves = 0;
  audio2.onPlay = (src, el) => {
    if (src === TRACKED_URL) {
      return Promise.reject(Object.assign(new Error('blocked'), { name: 'NotSupportedError' }));
    }
    if (!blockedAutoplayOnce) {
      blockedAutoplayOnce = true;
      return Promise.reject(Object.assign(new Error('user gesture required'), { name: 'NotAllowedError' }));
    }
    el.readyState = 4;
    el.dispatchEvent(new Event('playing'));
    return Promise.resolve();
  };
  createAudioPlayer({
    store: store2, audio: audio2, mediaSession: undefined, savePosition: () => {}, againMs: [5],
    resolveAudio: async () => { safariResolves += 1; return { url: RESOLVED_URL }; },
  });
  store2.togglePodcastPlay(item2.id);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(store2.getState().podcast.problem, PRESS_PLAY_AGAIN);
  assert.equal(store2.getState().podcast.playingId, null);

  store2.togglePodcastPlay(item2.id);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(safariResolves, 1, 'reuses cached resolved URL on second Play click');
  assert.equal(audio2.src, RESOLVED_URL);
  assert.equal(store2.getState().podcast.playingId, item2.id);
  assert.equal(store2.getState().podcast.problem, null);

  // 3. Dead enclosure (server returns null) does not resolve twice, and pausing mid-resolve cancels cleanly.
  const item3 = { id: 'pod-dead', kind: 'podcast', title: 'Dead Show', sourceLabel: 'Radio', media: { url: TRACKED_URL, mimeType: 'audio/mpeg' } };
  const store3 = makeStore([item3]);
  const audio3 = new PretendAudio();
  let deadResolves = 0;
  audio3.onPlay = (_src, el) => {
    el.error = { code: 4 };
    return Promise.reject(Object.assign(new Error('missing'), { name: 'NotSupportedError' }));
  };
  createAudioPlayer({
    store: store3, audio: audio3, mediaSession: undefined, savePosition: () => {}, againMs: [5],
    resolveAudio: async () => { deadResolves += 1; return { url: null }; },
  });
  store3.togglePodcastPlay(item3.id);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(deadResolves, 1, 'never resolves twice for a dead episode');
  assert.match(store3.getState().podcast.problem, /could not be played/);

  // 4. Pausing while resolveAudio is in flight discards the late response.
  const item4 = { id: 'pod-cancel', kind: 'podcast', title: 'Cancel Show', sourceLabel: 'Radio', media: { url: TRACKED_URL, mimeType: 'audio/mpeg' } };
  const store4 = makeStore([item4]);
  const audio4 = new PretendAudio();
  let finishResolve;
  audio4.onPlay = (src, el) => {
    if (src === TRACKED_URL) {
      el.error = { code: 4 };
      return Promise.reject(Object.assign(new Error('blocked'), { name: 'NotSupportedError' }));
    }
    return Promise.resolve();
  };
  createAudioPlayer({
    store: store4, audio: audio4, mediaSession: undefined, savePosition: () => {}, againMs: [5],
    resolveAudio: () => new Promise((resolve) => { finishResolve = resolve; }),
  });
  store4.togglePodcastPlay(item4.id);
  await new Promise((resolve) => setTimeout(resolve, 10));
  store4.togglePodcastPlay(item4.id); // Pause while resolving.
  finishResolve({ url: RESOLVED_URL });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(store4.getState().podcast.playingId, null);
  assert.equal(audio4.playCalls, 1, 'paused episode does not start when late resolve returns');
});

test('GET /api/sources/audio-url follows 6+ HTTPS hops safely, blocks agents, flags http:// downgrade, and skips HTML error pages', async (t) => {
  const hops = [
    'https://hop1.example/a',
    'https://hop2.example/b',
    'https://hop3.example/c',
    'https://hop4.example/d',
    'https://hop5.example/e',
    'https://hop6.example/f',
    'https://cdn.example/final.mp3?sig=1',
  ];
  const feedUrl = 'https://show.example/feed.rss';
  const feedXml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>Six Hop Show</title><link>https://show.example/</link>
    <item><guid>six-hops</guid><title>Six Hops</title><link>https://show.example/1</link>
      <pubDate>${new Date(Date.now() - 3600_000).toUTCString()}</pubDate><itunes:duration>600</itunes:duration>
      <enclosure url="${hops[0]}" type="audio/mpeg"/></item>
    <item><guid>no-range</guid><title>No Range Host</title><link>https://show.example/2</link>
      <pubDate>${new Date(Date.now() - 7200_000).toUTCString()}</pubDate><itunes:duration>600</itunes:duration>
      <enclosure url="https://tracker.example/norange.mp3" type="audio/mpeg"/></item>
    <item><guid>downgrade</guid><title>Insecure Downgrade</title><link>https://show.example/3</link>
      <pubDate>${new Date(Date.now() - 10800_000).toUTCString()}</pubDate><itunes:duration>600</itunes:duration>
      <enclosure url="https://tracker.example/downgrade.mp3" type="audio/mpeg"/></item>
    <item><guid>html-200</guid><title>Html Soft Error</title><link>https://show.example/4</link>
      <pubDate>${new Date(Date.now() - 14400_000).toUTCString()}</pubDate><itunes:duration>600</itunes:duration>
      <enclosure url="https://tracker.example/html.mp3" type="audio/mpeg"/></item>
  </channel></rss>`;

  // Run an actual local HTTP fixture behind safeFetch's transport hook to verify 6 redirects, Range 206, 200 cancel, and httpsOnly rejection.
  let noRangeCancelled = false;
  const fixture = http.createServer((req, res) => {
    const hopIdx = ['/a', '/b', '/c', '/d', '/e', '/f'].indexOf(req.url);
    if (hopIdx >= 0) {
      res.writeHead(302, { Location: hops[hopIdx + 1] });
      return res.end();
    }
    if (req.url === '/final.mp3?sig=1') {
      res.writeHead(206, { 'Content-Type': 'audio/mpeg', 'Content-Range': 'bytes 0-0/1000' });
      return res.end(Buffer.from([0xff]));
    }
    if (req.url === '/norange.mp3') {
      res.writeHead(302, { Location: 'https://cdn.example/full200.mp3' });
      return res.end();
    }
    if (req.url === '/full200.mp3') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
      res.write(Buffer.alloc(1024));
      res.on('close', () => { noRangeCancelled = true; });
      return;
    }
    if (req.url === '/downgrade.mp3') {
      res.writeHead(302, { Location: 'http://insecure.example/episode.mp3' });
      return res.end();
    }
    if (req.url === '/html.mp3') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<html>Not found</html>');
    }
    res.writeHead(404);
    res.end();
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  t.after(() => { fixture.closeAllConnections(); fixture.close(); });
  const origin = `http://127.0.0.1:${fixture.address().port}`;

  const fetchFn = (url, options = {}) => {
    if (String(url) === feedUrl) return Promise.resolve({ status: 200, url: feedUrl, headers: {}, body: Buffer.from(feedXml) });
    return safeFetch(url, {
      ...options,
      transport: (remote, init) => requestOnce(new URL(remote.pathname + remote.search, origin), { ...init, isAllowedAddress: () => true }),
    });
  };

  const { person, agent, idOf } = await openPaper(t, {
    feeds: [{ title: 'Six Hop Show', module: 'podcasts', url: feedUrl }],
    pages: {
      [feedUrl]: feedXml,
      [hops[0]]: (url, options) => fetchFn(url, options),
      'https://tracker.example/norange.mp3': (url, options) => fetchFn(url, options),
      'https://tracker.example/downgrade.mp3': (url, options) => fetchFn(url, options),
      'https://tracker.example/html.mp3': (url, options) => fetchFn(url, options),
    },
  });
  const [sixId, noRangeId, downgradeId, htmlId] = await Promise.all(['Six Hops', 'No Range Host', 'Insecure Downgrade', 'Html Soft Error'].map(idOf));

  assert.equal((await agent(`/api/sources/audio-url?id=${encodeURIComponent(sixId)}`)).status, 403, 'agents cannot call audio-url');
  assert.deepEqual((await person(`/api/sources/audio-url?id=${encodeURIComponent(sixId)}`)).body, { url: 'https://cdn.example/final.mp3?sig=1' });
  assert.deepEqual((await person(`/api/sources/audio-url?id=${encodeURIComponent(noRangeId)}`)).body, { url: 'https://cdn.example/full200.mp3' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(noRangeCancelled, true, '200 response ignoring Range is aborted immediately without downloading audio');
  assert.deepEqual((await person(`/api/sources/audio-url?id=${encodeURIComponent(downgradeId)}`)).body, { url: null, insecure: true });
  assert.deepEqual((await person(`/api/sources/audio-url?id=${encodeURIComponent(htmlId)}`)).body, { url: null });
  assert.equal((await person('/api/sources/audio-url?id=missing')).status, 404);

  // readId3Chapters also tolerates 6 redirects instead of failing at MAX_REDIRECTS = 5.
  assert.deepEqual(await readId3Chapters(hops[0], fetchFn), []);
});

test('headless Chrome: podcast with browser-blocked tracker redirect resolves via server and plays from CDN', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const wav = tinyWav();
  const feedUrl = 'https://relay-standin.example/upgrade/feed';
  const trackedEnclosure = 'https://www.podtrac-standin.example/pts/redirect.mp3/upgrade652.mp3';
  const finalCdn = 'https://content.libsyn-standin.example/p/upgrade652.mp3?sig=ok';
  const feedXml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>Upgrade</title><link>https://relay-standin.example/upgrade</link>
    <item><guid>upgrade-652</guid><title>652: The 2026 Upgradies</title><link>https://relay-standin.example/upgrade/652</link>
      <pubDate>${new Date(Date.now() - 3600_000).toUTCString()}</pubDate><itunes:duration>1800</itunes:duration>
      <enclosure url="${trackedEnclosure}" type="audio/mpeg" length="${wav.length}"/></item></channel></rss>`;

  const { origin, token, idOf } = await openPaper(t, {
    feeds: [{ title: 'Upgrade', module: 'podcasts', url: feedUrl }],
    pages: {
      [feedUrl]: feedXml,
      [trackedEnclosure]: () => ({ status: 206, url: finalCdn, headers: { 'content-type': 'audio/wav' }, body: wav.subarray(0, 1) }),
    },
  });
  const id = await idOf('652: The 2026 Upgradies');
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(() => browser.close());
  const page = await browser.page(null, {
    before: `(() => { if (location.origin !== ${JSON.stringify(origin)}) return; sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)}); })();`,
  });

  // Simulate a browser content/tracker blocker blocking podtrac while allowing the final audio CDN.
  await page.call('Fetch.enable', {
    patterns: [
      { urlPattern: 'https://www.podtrac-standin.example/*' },
      { urlPattern: 'https://content.libsyn-standin.example/*' },
    ],
  });
  const browserRequests = [];
  page.on('Fetch.requestPaused', ({ requestId, request }) => {
    browserRequests.push(request.url);
    if (request.url.startsWith('https://www.podtrac-standin.example/')) {
      void page.call('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
      return;
    }
    void page.call('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'audio/wav' },
        { name: 'Content-Length', value: String(wav.length) },
        { name: 'Accept-Ranges', value: 'bytes' },
      ],
      body: wav.toString('base64'),
    }).catch(() => {});
  });

  await page.goTo(`${origin}/feed`);
  await page.until((itemId) => document.querySelector(`.feed-col [data-action="select-item"][data-id="${itemId}"]`), id);
  await page.click(`.feed-col [data-action="select-item"][data-id="${id}"]`);
  await page.until(() => document.querySelector('.episode-panel [data-action="pod-play"]'));
  await page.click('.episode-panel [data-action="pod-play"]');

  // Wait until playback actually starts (not merely the optimistic loading state) after falling back to finalCdn.
  await page.until(() => {
    const play = document.querySelector('.episode-panel [data-action="pod-play"]');
    const msg = document.querySelector('.episode-panel .pod-message')?.textContent?.trim() || '';
    return play?.getAttribute('aria-label') === 'Pause' && !msg;
  }, null, 15_000);
  const state = await page.run(() => ({
    problem: document.querySelector('.episode-panel .pod-message.is-problem')?.textContent?.trim() || '',
    playLabel: document.querySelector('.episode-panel [data-action="pod-play"]')?.getAttribute('aria-label') || '',
  }));
  assert.deepEqual(state, { problem: '', playLabel: 'Pause' });
  assert.ok(browserRequests.includes(trackedEnclosure), `tried direct enclosure first: ${JSON.stringify(browserRequests)}`);
  assert.ok(browserRequests.includes(finalCdn), `fell back to server-resolved HTTPS CDN URL: ${JSON.stringify(browserRequests)}`);
});
