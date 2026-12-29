import test from 'node:test';
import assert from 'node:assert/strict';

import { parseFeed } from '../server/feed-parser.mjs';
import { parseTranscript } from '../server/modules/sources/transcripts.mjs';
import { safeFetch } from '../server/safe-fetch.mjs';
import { createServerAdapter } from '../src/adapter/serverAdapter.js';
import { createStore } from '../src/state/store.js';
import { PRESS } from '../src/agent/table.js';
import { playerActions } from '../src/player/actions.js';
import { renderStories } from '../src/places/feed/story-view.js';
import { renderSourceList } from '../src/places/settings/sourcesDialog.js';
import { until } from './server-mail-helpers.mjs';
import { renderTranscript } from '../src/player/transcript.js';
import { TRANSCRIPT_CONSENT } from '../src/player/transcript-request.js';
import { FEED, openPaper, paper } from './server-reading-helpers.mjs';

const PATH = '/api/sources/transcript';
const AUDIO = 'https://media.example/episode.mp3';
const CAPTIONS = 'https://media.example/episode.vtt';
const REPLACEMENT = 'https://media.example/revised.vtt';
const VTT = 'WEBVTT\n\n00:01.200 --> 00:03.000 align:start\n<v Sam>First &amp; second</v>\n\n00:05.000 --> 00:06.000\nLast words';
const episode = (url = CAPTIONS) => ({
  id: 'one', title: 'Episode one',
  more: `<enclosure url="${AUDIO}" type="audio/mpeg" /><itunes:duration>60</itunes:duration>${url ? `<podcast:transcript xmlns:podcast="https://podcastindex.org/namespace/1.0" url="${url}" type="text/vtt" />` : ''}`,
});
const requestFor = (item) => ({ id: item.id, revision: item.transcriptRevision, consent: TRANSCRIPT_CONSENT });

test('publisher transcript metadata resolves relative URLs and prefers a supported timed file', () => {
  const entries = paper([{
    ...episode(''),
    more: episode('').more + `<pc:transcript url="doc.txt" type="text/plain"/>
      <pc:transcript url="http://media.example/insecure.vtt" type="text/vtt"/>
      <pc:transcript url="https://127.0.0.1/local.vtt" type="text/vtt"/>
      <pc:transcript url="${AUDIO}" type="text/vtt"/>
      <pc:transcript url="captions.srt#track" type="application/x-subrip"/>
      <other:transcript url="wrong.vtt" type="text/vtt"/>`,
  }]).replace('<rss ', '<rss xmlns:pc="https://podcastindex.org/namespace/1.0" xmlns:other="https://other.example/" ');
  const [{ media }] = parseFeed(Buffer.from(entries), { url: FEED.url }).entries;
  assert.equal(media.transcript.url, 'https://paper.example/captions.srt');
  assert.equal(media.transcript.type, 'application/x-subrip');
  assert.match(media.transcript.revision, /^[a-f0-9]{64}$/);
  const atom = `<feed xmlns:p="https://podcastindex.org/namespace/1.0"><title>Cast</title><entry><title>Episode</title>
    <link rel="enclosure" href="${AUDIO}" type="audio/mpeg"/><p:transcript url="${CAPTIONS}" type="text/vtt"/></entry></feed>`;
  assert.equal(parseFeed(Buffer.from(atom), { url: FEED.url }).entries[0].media.transcript.url, CAPTIONS);
});

test('WebVTT, SRT and Podcasting 2.0 JSON preserve cue timing, while plain text is untimed', () => {
  const parse = (text, type, mime = type, duration = 60) => parseTranscript(Buffer.from(text), type, mime, duration);
  assert.deepEqual(parse(VTT, 'text/vtt'), [
    { timeSec: 1.2, endSec: 3, text: 'First & second', speaker: 'Sam' },
    { timeSec: 5, endSec: 6, text: 'Last words' },
  ]);
  assert.deepEqual(parse('1\r\n00:00:02,500 --> 00:00:04,000\r\n<i>Hello</i>', 'application/x-subrip', 'text/plain', 3),
    [{ timeSec: 2.5, endSec: 3, text: 'Hello' }]);
  assert.deepEqual(parse(JSON.stringify({ segments: [
    { startTime: 6, endTime: 8, body: 'Later' }, { startTime: 1, endTime: 2, body: 'Earlier', speaker: 'Jo' },
    { startTime: 70, endTime: 72, body: 'Beyond duration' }, { startTime: 2, endTime: 1, body: 'Backwards' },
  ] }), 'application/json'), [{ timeSec: 1, endSec: 2, text: 'Earlier', speaker: 'Jo' }, { timeSec: 6, endSec: 8, text: 'Later' }]);
  assert.deepEqual(parse('First\n\nSecond', 'text/plain'), [{ text: 'First' }, { text: 'Second' }]);
  assert.deepEqual(parse('<html>Not a transcript</html>', 'text/plain', 'text/html'), []);
  assert.deepEqual(parse('x'.repeat(512 * 1024 + 1), 'text/plain'), []);
  assert.deepEqual(parse(JSON.stringify({ segments: Array(5001).fill({ startTime: 1, body: 'Cue' }) }), 'application/json'), []);
});

test('the transcript fetch rechecks each redirect and refuses HTTPS downgrades', async () => {
  for (const [location, code] of [['http://media.example/transcript.vtt', 'invalid_url'], ['https://127.0.0.1/local', 'private_address']]) {
    const requests = [];
    await assert.rejects(safeFetch(CAPTIONS, {
      httpsOnly: true,
      transport: async (url) => {
        requests.push(url.href);
        return { status: 302, headers: { location }, body: Buffer.alloc(0) };
      },
    }), { code });
    assert.deepEqual(requests, [CAPTIONS]);
  }
});

test('only a consented person request for the current public episode fetches a transcript', async (t) => {
  const { person, agent, asked, internet } = await openPaper(t, { entries: [episode()], pages: { [CAPTIONS]: VTT } });
  const [item] = (await person('/api/items')).body.items;
  const payload = requestFor(item);
  assert.match(item.transcriptRevision, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(item).includes(CAPTIONS), false);
  assert.equal(asked(CAPTIONS), 0);
  assert.equal((await agent(PATH, payload)).status, 403);
  assert.equal((await person(PATH, { ...payload, consent: '' })).status, 400);
  assert.equal((await person(PATH, { ...payload, url: CAPTIONS })).status, 400);
  assert.deepEqual((await person(PATH, { ...payload, revision: 'a'.repeat(64) })).body, { state: 'unavailable' });
  assert.equal(asked(CAPTIONS), 0);
  const result = await person(PATH, payload);
  assert.equal(result.body.state, 'shown');
  assert.equal(result.body.cues[0].text, 'First & second');
  assert.equal(asked(CAPTIONS), 1);
  assert.equal(asked(AUDIO), 0);
  const { options } = internet.requests.find(({ url }) => url === CAPTIONS);
  assert.deepEqual([options.httpsOnly, options.timeoutMs, options.maxBytes, options.maxRedirects, options.form], [true, 10_000, 512 * 1024, 3, undefined]);
  assert.equal((await person('/api/choices/private', { id: item.id, private: true })).status, 200);
  assert.deepEqual((await person(PATH, payload)).body, { state: 'unavailable' });
  assert.equal(asked(CAPTIONS), 1);
});

test('Stories show late publisher transcript passages only after consent', async (t) => {
  const first = 'First, the bridge closes to traffic on 24 January.';
  const second = 'Second, the shuttle runs every 15 minutes from the library.';
  const vtt = `WEBVTT

00:01.000 --> 00:29.000
${'Welcome back. Please stick around for the full story. '.repeat(80)}

00:35.000 --> 00:39.000
<v Jo>${first}</v>

00:45.000 --> 00:49.000
<v Jo>${second}</v>`;
  const { person, asked } = await openPaper(t, { entries: [episode()], pages: { [CAPTIONS]: vtt } });
  const items = async () => (await person('/api/items')).body.items;
  const [item] = await items();
  assert.equal(item.storyEvidence, undefined);
  assert.equal(asked(CAPTIONS), 0);
  assert.equal((await person(PATH, requestFor(item))).body.state, 'shown');
  const visibleItems = await items();
  assert.deepEqual(visibleItems[0].storyEvidence.passages.map(({ quote, timeSec }) => [quote, timeSec]),
    [[first, 35], [second, 45]]);
  const html = renderStories({ flow: { desktopLook: 'stories' }, visibleItems });
  assert.ok(html.includes(first) && html.includes(second));
  assert.match(html, /Jo · Transcript excerpt · 0:45/);
  assert.doesNotMatch(html, /Welcome back/);
  assert.equal(asked(CAPTIONS), 1);
});

for (const revocation of ['opt-out', 'private']) {
  test(`preparation drops an in-flight reply after ${revocation} even if permission returns`, { timeout: 15_000 }, async (t) => {
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const excerpt = 'The council opens 120 extra bike spaces beside the east entrance.';
    const timed = `WEBVTT\n\n00:35.000 --> 00:39.000\n<v Jo>${excerpt}</v>`;
    t.after(() => release.resolve(timed));
    const path = '/api/sources/prepare-transcripts';
    const staged = { ...episode(), id: 'staged', title: 'Staged episode' };
    const next = { ...episode(REPLACEMENT), id: 'next', title: 'Next episode' };
    const app = await openPaper(t, { entries: [episode('')], pages: {
      [CAPTIONS]: (_url, { signal }) => { started.resolve(signal); return release.promise; },
      [REPLACEMENT]: timed,
    } });
    const { person, store, asked } = app;
    const { body: { sources } } = await person('/api/sources/list');
    const settings = renderSourceList(sources);
    assert.match(settings, /type="checkbox" data-prepare-transcripts/);
    assert.match(settings, /publisher’s transcript host/);
    assert.match(settings, /on your Counterphase server/);
    assert.doesNotMatch(settings, / checked/);

    const opt = (on) => person(path, { id: FEED.url, on });
    const ingest = (entries) => store.recordFetch(FEED.url, parseFeed(Buffer.from(paper(entries)), { url: FEED.url }).entries,
      { lastSuccessAt: Date.now(), module: 'podcasts' });
    const item = async (title) => (await person('/api/items')).body.items.find((one) => one.title === title);
    assert.equal((await opt(true)).status, 200);
    await ingest([staged]);
    const signal = await started.promise;
    const { id } = await item(staged.title);
    const change = (allowed) => revocation === 'opt-out' ? opt(allowed) : person('/api/choices/private', { id, private: !allowed });
    assert.equal((await change(false)).status, 200);
    assert.equal(signal.aborted, true);
    assert.equal((await change(true)).status, 200);

    await ingest([next, staged]);
    release.resolve(timed);
    await until(async () => (await item(next.title))?.storyEvidence, 'next prepared episode');
    assert.equal((await item(next.title)).storyEvidence.quote, excerpt);
    assert.equal((await item(staged.title)).storyEvidence, undefined);
    assert.equal(asked(CAPTIONS), 1);

    // A separate episode-page consent still works.
    if (revocation === 'opt-out') await opt(false);
    assert.equal((await person(PATH, requestFor(await item(staged.title)))).body.state, 'shown');
    assert.equal(asked(CAPTIONS), 2);
  });
}

test('player discards stale requests after refresh and retries with the current metadata', { timeout: 15_000 }, async (t) => {
  const firstFetch = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => release.resolve(VTT));
  const app = await openPaper(t, { entries: [episode()], pages: {
    [CAPTIONS]: () => { firstFetch.resolve(); return release.promise; },
  } });
  const { internet, origin, token } = app;
  const replies = [];
  const adapter = createServerAdapter({ token, fetchFn: async (path, options) => {
    const response = await fetch(origin + path, {
      ...options, headers: { ...options.headers, ...(options.method === 'POST' ? { Origin: origin } : {}) },
    });
    if (path === PATH) replies.push(await response.clone().json());
    return response;
  } });
  const store = createStore(adapter);
  await store.init();
  async function refreshWith(entry) {
    const parsed = parseFeed(Buffer.from(paper([entry])), { url: FEED.url });
    await app.store.recordFetch(FEED.url, parsed.entries, { lastSuccessAt: Date.now(), module: 'podcasts' });
    await store.syncServer();
  }
  const item = store.getState().items[0];
  store.selectItem(item.id);
  assert.match(renderTranscript(store.getState(), item), /Load transcript/);
  const load = store.loadPublisherTranscript(item.id);
  await firstFetch.promise;
  assert.match(renderTranscript(store.getState(), item), /role="status">Loading transcript/);
  await refreshWith({ ...episode(REPLACEMENT), text: '' });
  const current = () => store.getState().items.find(({ id }) => id === item.id);
  assert.notEqual(current().transcriptRevision, item.transcriptRevision);
  release.resolve(VTT);
  await load;
  const render = () => renderTranscript(store.getState(), current());
  assert.doesNotMatch(render(), /First &amp; second|Loading transcript/);
  assert.deepEqual(replies, [{ state: 'unavailable' }]);
  assert.deepEqual((await app.person(PATH, requestFor(item))).body, { state: 'unavailable' });

  await store.loadPublisherTranscript(item.id);
  const failed = render();
  assert.match(failed, /data-action="pod-load-transcript"[^>]*>Try again<\/button>/);
  assert.match(failed, /role="status">Couldn’t load the transcript\.<\/p>/);
  assert.doesNotMatch(failed, /show notes|play the episode/i);
  internet.pages[REPLACEMENT] = VTT;
  await store.loadPublisherTranscript(item.id);
  store.seekPodcast(item.id, 1.5);
  assert.match(render(), /aria-current="true" data-action="pod-seek".*data-sec="1.2"/);
  store.seekPodcast(item.id, 4);
  assert.doesNotMatch(render(), /aria-current/);
  store.setTranscriptQuery('sam');
  assert.match(render(), /First &amp; second/);
  assert.doesNotMatch(render(), /Last words/);

  await refreshWith(episode(''));
  assert.equal(render(), '');
});

test('plain text is searchable without a seek button and the load action requires a trusted click', () => {
  const item = { id: 'episode', transcriptRevision: 'rev' };
  const state = { isServerMode: true, transcriptQuery: 'hello', podcast: { publisherTranscript: {
    id: item.id, revision: 'rev', cues: [{ text: 'Hello <script>' }, { text: 'Goodbye' }],
  } } };
  const html = renderTranscript(state, item);
  assert.match(html, /Hello &lt;script&gt;/);
  assert.doesNotMatch(html, /pod-seek|Goodbye|aria-current/);
  assert.equal(PRESS['pod-load-transcript'], 'person');
  let loads = 0;
  const store = { loadPublisherTranscript: () => loads++ };
  playerActions['pod-load-transcript']({ store, id: item.id, event: { isTrusted: false } });
  assert.equal(loads, 0);
  playerActions['pod-load-transcript']({ store, id: item.id, event: { isTrusted: true } });
  assert.equal(loads, 1);
});
