// Podcast audio blocked by CSP `media-src 'self' blob: data: https:` (e.g. an HTTPS enclosure redirecting to http://)
// shows a plain sentence with Open in browser instead of silently never playing, without weakening safe-fetch or CSP.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createAudioPlayer, INSECURE_AUDIO_PROBLEM } from '../src/player/audioPlayer.js';
import { renderEpisodePlayer, renderNowPlaying } from '../src/player/views.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPaper } from './server-reading-helpers.mjs';

const EXPECTED_LINE = "This episode's audio is not served securely, so Counterphase did not load it.";

class PretendAudio extends EventTarget {
  paused = true; ended = false; seeking = false; readyState = 0; currentTime = 0; duration = NaN; playbackRate = 1; defaultPlaybackRate = 1; #src = null; error = null; playCalls = 0;
  set src(value) { this.#src = value; this.paused = true; this.ended = false; this.readyState = 0; this.currentTime = 0; }
  get src() { return this.#src; }
  getAttribute() { return this.#src; }
  removeAttribute() { this.#src = null; }
  load() { this.paused = true; this.readyState = 0; }
  play() { this.playCalls += 1; this.paused = false; return this.onPlay ? this.onPlay() : Promise.resolve(); }
  pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
}

function makeStore(item) {
  const state = {
    isServerMode: true,
    isReadOnly: false,
    section: 'feed',
    theme: 'paper',
    look: {},
    shortcuts: {},
    panel: { isOpen: true, tab: 'glance', order: ['playing'], folded: [], widgetOptions: {} },
    items: [item],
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
    reportPodcast: (id, { stopped, loading, problem } = {}) => {
      const next = { ...state.podcast };
      if (loading !== undefined) next.loading = loading;
      if (problem !== undefined) next.problem = problem;
      if (stopped && next.playingId === id) next.playingId = null;
      state.podcast = next;
      notify();
    },
    playNext() {},
  };
}

test('CSP media-src violation reports insecure audio immediately without retrying and renders Open in browser in every view', async () => {
  assert.equal(INSECURE_AUDIO_PROBLEM, EXPECTED_LINE);
  const item = {
    id: 'feed-bbc-1',
    kind: 'podcast',
    title: 'Global News',
    sourceLabel: 'BBC World Service',
    sourceUrl: 'https://www.bbc.co.uk/programmes/p0pvjqzw',
    media: { url: 'https://open.live.bbc.co.uk/mediaselector/6/redir/version/2.0/mediaset/audio-nondrm-download-rss-low/proto/http/vpid/p0pvjqpd.mp3', mimeType: 'audio/mpeg' },
  };
  const store = makeStore(item);
  const audio = new PretendAudio();
  const policyTarget = new EventTarget();
  let tMs = 1000;
  audio.onPlay = () => {
    // Simulate Chrome firing securitypolicyviolation alongside NotSupportedError on an http:// redirect.
    const spv = new Event('securitypolicyviolation');
    Object.defineProperty(spv, 'effectiveDirective', { value: 'media-src' });
    policyTarget.dispatchEvent(spv);
    audio.error = { code: 4 };
    audio.dispatchEvent(new Event('error'));
    return Promise.reject(Object.assign(new Error('not supported'), { name: 'NotSupportedError' }));
  };
  createAudioPlayer({ store, audio, policyTarget, now: () => tMs, mediaSession: undefined, savePosition: () => {}, againMs: [5, 5] });

  store.togglePodcastPlay(item.id);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(audio.playCalls, 1, 'does not retry a CSP-blocked insecure audio stream');
  assert.equal(store.getState().podcast.playingId, null);
  assert.equal(store.getState().podcast.problem, EXPECTED_LINE);

  // Also test the reverse event order: audio error fails first, then securitypolicyviolation arrives milliseconds later.
  const store2 = makeStore(item);
  const audio2 = new PretendAudio();
  const policyTarget2 = new EventTarget();
  audio2.onPlay = () => {
    audio2.error = { code: 4 };
    return Promise.reject(Object.assign(new Error('not supported'), { name: 'NotSupportedError' }));
  };
  createAudioPlayer({ store: store2, audio: audio2, policyTarget: policyTarget2, now: () => tMs, mediaSession: undefined, savePosition: () => {}, againMs: [] });
  store2.togglePodcastPlay(item.id);
  await new Promise((resolve) => setImmediate(resolve));
  const spvLate = new Event('securitypolicyviolation');
  Object.defineProperty(spvLate, 'effectiveDirective', { value: 'media-src' });
  policyTarget2.dispatchEvent(spvLate);
  assert.equal(store2.getState().podcast.problem, EXPECTED_LINE);

  // Every podcast player surface renders the message visibly with Open in browser.
  const state = store.getState();
  const escapedLine = EXPECTED_LINE.replaceAll("'", '&#39;');
  for (const [label, html] of [
    ['episode designed', renderEpisodePlayer(state, item, { designed: true })],
    ['episode plain', renderEpisodePlayer({ ...state, panel: { ...state.panel, isOpen: false } }, item, { designed: false })],
    ['glance card', renderNowPlaying(state, { inGlance: true })],
    ['designed bottom bar', renderNowPlaying({ ...state, panel: { ...state.panel, isOpen: false } }, { inGlance: false })],
  ]) {
    assert.ok(html.includes(escapedLine), `${label} includes exact insecure-audio sentence`);
    assert.match(html, /data-open-browser href="https:\/\/www\.bbc\.co\.uk\/programmes\/p0pvjqzw"/, `${label} links Open in browser to episode page`);
    assert.match(html, /Open in browser/, `${label} shows Open in browser label`);
    assert.doesNotMatch(html, /sr-only is-problem/, `${label} renders problem visibly, not sr-only`);
  }
});

test('headless Chrome: HTTPS podcast enclosure redirecting to http:// hits Counterphase CSP and shows plain message with Open in browser', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const enclosureUrl = 'https://bbc-standin.example/mediaselector/episode.mp3';
  const episodePage = 'https://bbc-standin.example/programmes/p0test01';
  const feedUrl = 'https://bbc-standin.example/feed.rss';
  const feedXml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>World Stand-in</title><link>https://bbc-standin.example/</link>
    <item><guid>bbc-1</guid><title>Morning Headlines</title><link>${episodePage}</link>
    <pubDate>${new Date(Date.now() - 3600_000).toUTCString()}</pubDate>
    <description>Daily news summary.</description><itunes:duration>1800</itunes:duration>
    <enclosure url="${enclosureUrl}" type="audio/mpeg" length="123456"/></item></channel></rss>`;

  const { origin, token, idOf } = await openPaper(t, {
    feeds: [{ title: 'World Stand-in', module: 'podcasts', url: feedUrl }],
    pages: { [feedUrl]: feedXml },
  });
  const id = await idOf('Morning Headlines');
  const browser = await openBrowser({ flags: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(() => browser.close());
  const page = await browser.page(null, {
    before: `(() => { if (location.origin !== ${JSON.stringify(origin)}) return; sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)}); })();`,
  });

  // Intercept the HTTPS enclosure in Chrome and respond with a 302 redirect to plain http:// (exactly like Triton Digital).
  await page.call('Fetch.enable', { patterns: [{ urlPattern: 'https://bbc-standin.example/*' }] });
  page.on('Fetch.requestPaused', ({ requestId }) => void page.call('Fetch.fulfillRequest', {
    requestId,
    responseCode: 302,
    responseHeaders: [{ name: 'Location', value: 'http://insecure-cdn.example/v1/variant/episode.mp3' }],
    body: '',
  }).catch(() => {}));

  await page.goTo(`${origin}/feed`);
  await page.until((itemId) => document.querySelector(`.feed-col [data-action="select-item"][data-id="${itemId}"]`), id);
  await page.click(`.feed-col [data-action="select-item"][data-id="${id}"]`);
  await page.until(() => document.querySelector('.episode-panel [data-action="pod-play"]'));
  await page.click('.episode-panel [data-action="pod-play"]');

  await page.until((line) => (document.querySelector('.episode-panel .pod-message')?.textContent || '').includes(line), EXPECTED_LINE, 15_000);
  const shown = await page.run(() => {
    const panel = document.querySelector('.episode-panel');
    const msg = panel?.querySelector('.pod-message');
    const open = panel?.querySelector('.pod-open-browser[data-open-browser]');
    return {
      text: msg?.textContent?.trim() || '',
      visible: Boolean(msg?.getClientRects().length),
      openLabel: open?.textContent?.trim() || '',
      openHref: open?.getAttribute('href') || '',
      openVisible: Boolean(open?.getClientRects().length),
    };
  });
  assert.deepEqual(shown, {
    text: EXPECTED_LINE,
    visible: true,
    openLabel: 'Open in browser',
    openHref: episodePage,
    openVisible: true,
  });
});
