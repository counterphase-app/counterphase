/** A YouTube video's captions as its transcript, and Ask's offer to get one. A caption server of invented words; no network. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { CAPTION_HOSTS, CAPTIONS_FAILED, chooseTrack, fetchCaptions, NO_CAPTIONS, PLAYER_URL, readCaptions } from '../server/modules/sources/youtube-captions.mjs';
import { wayToTranscript, withoutUnanswerable } from '../server/modules/ask/offer.mjs';
import { safeFetch } from '../server/safe-fetch.mjs';
import { createAskModule } from '../server/modules/ask/index.mjs';
import { callTool } from '../server/modules/ask/endpoint.mjs';
import keep from '../server/modules/keep/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { ASK_LATER, renderTranscriptOffer, resumeWaitingQuestion, transcriptOfferActions } from '../src/places/ask/transcriptOffer.js';
import { renderMediaActs } from '../src/player/mediaActs.js';
import { renderTranscribing, transcribeSlice } from '../src/player/transcribe.js';
import { renderTranscript } from '../src/player/transcript.js';
import { renderMomentList } from '../src/shared/moments.js';
import { PRESS } from '../src/agent/table.js';
import { findSettings } from '../src/places/settings/search.js';
import { everything, openDemoStore } from './settings-helpers.mjs';
import { sectionOf, SETTING_SECTIONS, settingOf, settingsShown } from '../src/places/settings/table.js';
import { LABS } from '../src/shared/labs.js';
import { inventMemory } from './ask-helpers.mjs';
import { aiStandIn } from './mail-page-helpers.mjs';
import { CLAUDE } from './server-ai-helpers.mjs';
import { until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const VIDEO = 'abcdefghij1';
const captionUrl = (more = '') => `https://www.youtube.com/api/timedtext?v=${VIDEO}&signature=invented${more}`;
const track = (languageCode, kind, baseUrl = captionUrl(`&lang=${languageCode}${kind ? '&kind=asr' : ''}`)) => ({ languageCode, ...(kind ? { kind } : {}), baseUrl });
const player = (tracks, { id = VIDEO, status = 'OK', audio } = {}) => ({
  playabilityStatus: { status }, videoDetails: { videoId: id },
  ...(tracks ? { captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks, ...(audio ? { audioTracks: audio, defaultAudioTrackIndex: 0 } : {}) } } } : {}),
});
const run = (tStartMs, dDurationMs, ...words) => ({ tStartMs, dDurationMs, segs: words.map((utf8) => ({ utf8 })) });
const SPOKEN = { events: [run(1000, 2000, 'The harbour wall', ' will be repaired'), run(3000, 10, '\n'), run(40_000, 2000, 'work starts in <spring>')] };

/** Answers as YouTube would, and keeps what was asked. */
function captionServer({ answer = player([track('en')]), captions = SPOKEN } = {}) {
  const asked = [];
  const fetchFn = async (url, options) => {
    asked.push({ url, options });
    const body = url === PLAYER_URL ? answer : captions;
    if (body instanceof Error) throw body;
    return { status: typeof body === 'number' ? body : 200, url, headers: {}, body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) };
  };
  return { asked, fetchFn };
}

test('the player is asked without a key or a cookie, then one track, and only times and text are kept', async () => {
  const { asked, fetchFn } = captionServer();
  assert.deepEqual(await fetchCaptions(fetchFn, VIDEO), [
    { timeSec: 1, endSec: 3, text: 'The harbour wall will be repaired' },
    { timeSec: 40, endSec: 42, text: 'work starts in <spring>' },
  ]);
  assert.equal(asked.length, 2);
  assert.equal(JSON.parse(asked[0].options.json).videoId, VIDEO);
  assert.equal(new URL(asked[1].url).searchParams.get('fmt'), 'json3');
  for (const { url, options } of asked) {
    assert.ok(CAPTION_HOSTS.includes(new URL(url).hostname));
    assert.ok(!/[?&]key=/.test(url));
    assert.ok(options.httpsOnly && options.maxBytes <= 5 * 1024 * 1024 && options.timeoutMs);
    assert.ok(!Object.keys(options.headers || {}).some((name) => /cookie|authorization/i.test(name)));
  }
  assert.equal(options(asked[1]).isAllowedRedirect(new URL(asked[1].url), new URL('https://www.youtube.com/api/timedtext?a=1')), true);
  for (const to of ['https://evil.example/x', 'http://www.youtube.com/x', 'https://www.youtube.com:8443/x', 'https://youtube.com.evil.example/x']) {
    assert.equal(options(asked[1]).isAllowedRedirect(new URL(asked[1].url), new URL(to)), false, to);
  }
});
const options = (one) => one.options;

test('a redirect elsewhere is refused by the safe fetcher itself, before anything is asked there', async () => {
  const seen = [];
  const transport = async (url) => {
    seen.push(url.href);
    if (url.href === PLAYER_URL) return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(player([track('en')]))) };
    return { status: 302, headers: { location: 'https://elsewhere.example/captions' }, body: Buffer.alloc(0) };
  };
  await assert.rejects(fetchCaptions((url, more) => safeFetch(url, { ...more, transport }), VIDEO), { message: CAPTIONS_FAILED });
  assert.equal(seen.length, 2);
});

test('a track address on another host or path is never asked', async () => {
  for (const baseUrl of ['https://evil.example/api/timedtext', 'http://www.youtube.com/api/timedtext', 'https://www.youtube.com/watch', 'https://user@www.youtube.com.evil.example/api/timedtext', 'nonsense']) {
    const { asked, fetchFn } = captionServer({ answer: player([track('en', '', baseUrl)]) });
    await assert.rejects(fetchCaptions(fetchFn, VIDEO), { message: CAPTIONS_FAILED }, baseUrl);
    assert.equal(asked.length, 1);
  }
});

test('the video’s own language first, else English; written captions before automatic ones', () => {
  const pick = (...tracks) => { const found = chooseTrack({ captionTracks: tracks }); return `${found.languageCode}${found.kind ? ':auto' : ''}`; };
  assert.equal(pick(track('en'), track('en', 'asr'), track('de')), 'en');
  assert.equal(pick(track('en'), track('de', 'asr'), track('de-DE')), 'de-DE');
  assert.equal(pick(track('en'), track('de', 'asr')), 'de:auto');
  assert.equal(pick(track('fr'), track('en-GB'), track('de')), 'en-GB');
  assert.equal(pick(track('en', 'asr'), track('fr')), 'en:auto');
  assert.equal(pick(track('fr'), track('ja')), 'fr');
});

test('“no captions” is only said when YouTube says so, and everything else is a failure', async () => {
  for (const [answer, captions, message] of [
    [player(null), SPOKEN, NO_CAPTIONS],
    [player([]), SPOKEN, NO_CAPTIONS],
    [player(null, { status: 'LOGIN_REQUIRED' }), SPOKEN, CAPTIONS_FAILED],
    [player([track('en')], { id: 'another1234' }), SPOKEN, CAPTIONS_FAILED],
    [{}, SPOKEN, CAPTIONS_FAILED],
    ['<html>consent</html>', SPOKEN, CAPTIONS_FAILED],
    [429, SPOKEN, CAPTIONS_FAILED],
    [new Error('offline'), SPOKEN, CAPTIONS_FAILED],
    [player([track('en')]), '', CAPTIONS_FAILED],
    [player([track('en')]), { events: [] }, CAPTIONS_FAILED],
    [player([track('en')]), 404, CAPTIONS_FAILED],
  ]) {
    await assert.rejects(fetchCaptions(captionServer({ answer, captions }).fetchFn, VIDEO), { message });
  }
});

test('the short runs of automatic captions become lines, and a pause starts a new one', () => {
  const lines = readCaptions({ events: [run(0, 2000, 'one'), run(1000, 2000, 'two'), run(20_000, 1000, 'three'), { tStartMs: -1, segs: [{ utf8: 'x' }] }, { tStartMs: 5 }] });
  assert.deepEqual(lines, [{ timeSec: 0, endSec: 3, text: 'one two' }, { timeSec: 20, endSec: 21, text: 'three' }]);
});

test('Ask’s offer follows the facts, and no question is suggested where nothing could answer it', () => {
  const standing = { has: { has: true, canFetchCaptions: false }, can: { has: false, canFetchCaptions: true }, none: { has: false, canFetchCaptions: false } };
  const ctx = { transcriptStanding: (id) => standing[id.split('-')[0]], canTranscribeItem: (id) => id.endsWith('-speech') };
  assert.equal(wayToTranscript(ctx, { id: 'can', kind: 'video' }), 'captions');
  assert.equal(wayToTranscript(ctx, { id: 'none-speech', kind: 'podcast' }), 'speech');
  assert.equal(wayToTranscript(ctx, { id: 'none', kind: 'podcast' }), '');
  assert.equal(wayToTranscript(ctx, { id: 'has', kind: 'video' }), '');
  assert.equal(wayToTranscript(ctx, { id: 'can', kind: 'reading' }), '');
  const asks = ['Which points does Ada make about rivers?', 'Who is Ada Kovac of Northwick?', 'Save the date of the Leeds meeting'];
  const items = ['can', 'has', 'none'].map((id) => ({ id, kind: 'video', asks }));
  assert.deepEqual(withoutUnanswerable(ctx, items).map((one) => one.asks), [asks, asks, [asks[1], asks[2]]]);
  assert.deepEqual(withoutUnanswerable(ctx, items).map((one) => one.noTranscriptWay), [undefined, undefined, true]);
  const [bare] = withoutUnanswerable(ctx, [{ id: 'none', kind: 'video', asks: [asks[0]] }]);
  assert.deepEqual(['asks' in bare, bare.noTranscriptWay], [false, true]);
  const moments = [{ at: 5, topic: 'The wall' }];
  assert.match(renderMomentList({ id: 'a', kind: 'video', moments }), /In this video/);
  assert.match(renderMomentList({ id: 'a', kind: 'podcast', moments }), /In this episode/);
});

const CHANNEL = { url: `https://www.youtube.com/feeds/videos.xml?channel_id=UC${'a'.repeat(22)}`, title: 'Invented Channel' };
const SECOND = 'klmnopqrst2';
const entry = (id, title) => `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><title>${title}</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=${id}"/><published>${new Date(Date.now() - 3_600_000).toISOString()}</published>
  <media:group><media:description>Ada Kovac walks along the harbour wall in Northwick and talks about repairs and rivers.</media:description></media:group></entry>`;
const CHANNEL_FEED = `<?xml version="1.0"?><feed xmlns:yt="y" xmlns:media="m" xmlns="http://www.w3.org/2005/Atom"><title>Invented Channel</title>${entry(VIDEO, 'The harbour wall')}${entry(SECOND, 'The quiet river')}</feed>`;
const LINES = { events: [run(0, 4000, 'Ada Kovac says the harbour wall is 140 metres long.'), run(760_000, 4000, 'Divers found 12 cracks in it.')] };
const SUMMARY_ROW = { n: 1, overview: 'Divers found 12 cracks in the Northwick harbour wall.', paragraphs: ['Ada Kovac says the harbour wall is 140 metres long, and divers found 12 cracks in it.'], points: ['The wall is 140 metres long.'], moments: [{ time: '12:40', topic: 'The 12 cracks the divers found' }] };

/** The whole server: a channel, a stub YouTube, and a stand-in for the person's AI. */
async function openVideos(t, { isOn = true } = {}) {
  const sent = [];
  const read = [];
  const youtube = { captions: true };
  const ai = aiStandIn(async (request) => {
    sent.push(request);
    return { tokens: [900, 100], text: JSON.stringify({ items: [SUMMARY_ROW] }) };
  }, { talkClaude: async ({ talk, prompt }) => {
    const ref = /Open item:\n- (i\d+) /.exec(prompt)?.[1];
    read.push((await callTool(talk.tools, 'read_item', { id: ref })).text);
    return { text: 'Here is what I have.', tokens: [100, 20] };
  } });
  const home = await inventMemory();
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const app = await openReaders(t, {
    accounts: [], feeds: [CHANNEL], ai: CLAUDE, modules: [sources, ai, createAskModule({ memoryHome: home, waitMs: 50 }), keep],
    pages: {
      [CHANNEL.url]: CHANNEL_FEED,
      [PLAYER_URL]: async (_url, options) => {
        await youtube.onPlayer?.();
        const id = JSON.parse(options.json).videoId;
        return { status: 200, body: JSON.stringify(player(youtube.captions ? [track('en', '', `https://www.youtube.com/api/timedtext?v=${id}`)] : null, { id })) };
      },
      'https://www.youtube.com/api/timedtext': { body: JSON.stringify(LINES) },
    },
  });
  if (isOn) await app.person('/api/sources/labs', { id: 'youtubeCaptions', on: true });
  await app.person('/api/refresh', {});
  const items = async () => (await app.person('/api/items')).body.items;
  await until(async () => (await items()).length === 2);
  const byTitle = async (title) => (await items()).find((item) => item.title === title);
  const captionRequests = () => app.internet.requests.filter(({ url }) => /youtubei|timedtext/.test(url)).length;
  const viewer = 'a'.repeat(16);
  const turnsOf = async (conversation) => (await app.person(`/api/ask/wait?conversation=${conversation}`)).body.conversation.turns;
  const ask = async (text, id, conversation) => {
    const { body } = await app.person('/api/ask/question', { text, viewer, screen: { place: 'Feed', open: id }, ...(conversation ? { conversation } : {}) });
    await until(async () => (await turnsOf(body.conversation)).find((one) => one.id === body.turn && one.state !== 'working'));
    return { conversation: body.conversation, turn: (await turnsOf(body.conversation)).find((one) => one.id === body.turn) };
  };
  return { ...app, sent, read, youtube, items, byTitle, captionRequests, ask, turnsOf, files: () => fs.readdir(path.join(app.dataDir, 'transcripts')).catch(() => []) };
}

test('a video’s captions become its transcript, for follow-along, the longer summary, the moments and Ask', async (t) => {
  const app = await openVideos(t);
  const { person, agent, byTitle } = app;
  const video = await byTitle('The harbour wall');
  assert.equal(video.kind, 'video');
  assert.equal((await agent('/api/sources/captions', { id: video.id })).status, 403);

  // Ask, before there is one: the button is offered under the answer.
  const first = await app.ask('Which points does Ada Kovac make?', video.id);
  assert.deepEqual(first.turn.offer, { item: video.id, way: 'captions' });
  assert.match(app.read.at(-1), /harbour wall in Northwick/);
  assert.doesNotMatch(app.read.at(-1), /Transcript:/);
  assert.equal(app.captionRequests(), 0, 'nothing is fetched by asking');

  assert.equal((await person('/api/sources/captions', { id: video.id })).status, 200);
  assert.equal(app.captionRequests(), 2);
  const made = await byTitle('The harbour wall');
  assert.match(made.transcriptRevision, /^[a-f0-9]{64}$/);
  assert.ok(made.transcriptMadeAt > 0);

  // Follow-along.
  const shown = await person('/api/sources/transcript', { id: made.id, revision: made.transcriptRevision, consent: 'publisher-transcript' });
  assert.deepEqual(shown.body.cues.map(({ timeSec }) => timeSec), [0, 760]);
  // The longer summary and the moments, asked for by itself, from the transcript inside its fence.
  await until(async () => (await byTitle('The harbour wall')).moments);
  const summed = await byTitle('The harbour wall');
  assert.equal(summed.overviewWriter.from, 'transcript');
  assert.deepEqual(summed.moments, [{ at: 760, topic: 'The 12 cracks the divers found' }]);
  assert.match(app.sent.find(({ prompt }) => prompt.includes('[12:40]')).prompt, /^<<<EPISODE_[a-f0-9]+>>>\n/);
  // Ask reads it, and offers nothing more.
  const again = await app.ask('Which points does Ada Kovac make?', video.id, first.conversation);
  assert.match(app.read.at(-1), /Transcript:(?:\\n|\n)Ada Kovac says the harbour wall[\s\S]*Divers found 12 cracks/);
  assert.equal(again.turn.offer, undefined);

  // Asking twice fetches once, and "Clear" takes it.
  await person('/api/sources/captions', { id: video.id });
  assert.equal(app.captionRequests(), 2);
  assert.equal((await app.files()).length, 1);
  await person('/api/keep/caches/clear', { id: 'sources.transcripts' });
  assert.deepEqual([await app.files(), (await byTitle('The harbour wall')).transcriptRevision], [[], undefined]);
});

test('Labs: one entry makes the switch, last in Settings, found by its search, and never an agent’s', async () => {
  const state = everything((await openDemoStore()).getState());
  assert.equal(SETTING_SECTIONS.at(-1).title, 'Labs');
  assert.deepEqual(settingsShown(state).filter(({ id }) => sectionOf(id) === 'labs').map(({ id }) => id), LABS.map(({ id }) => `labs.${id}`));
  for (const words of ['labs', 'experiments', 'captions']) assert.ok(findSettings(state, words).some(({ id }) => id === 'labs.youtubeCaptions'), words);
  const { control, note } = settingOf('labs.youtubeCaptions');
  assert.equal(control.value(state), false);
  assert.equal(control.value({ ...state, server: { sources: { labs: ['youtubeCaptions'] } } }), true);
  assert.match(note, /not an official YouTube method and may stop working\. No audio or video is downloaded\./);
  assert.equal(PRESS['switch-setting'], 'person');
});

test('“YouTube captions” is off until the person turns it on, and while it is off nothing asks YouTube', async (t) => {
  const app = await openVideos(t, { isOn: false });
  const { person, agent, byTitle } = app;
  const video = await byTitle('The harbour wall');
  const isOn = async () => Boolean((await person('/api/items')).body.modules.sources.labs?.includes('youtubeCaptions'));
  assert.equal(await isOn(), false);
  assert.equal((await byTitle('The harbour wall')).noTranscriptWay, true, 'no way, so no fixed question about what was said');
  assert.match((await person('/api/sources/captions', { id: video.id })).body.message, /captions are off/);
  assert.equal((await app.ask('Which points does Ada Kovac make?', video.id)).turn.offer, undefined);
  assert.equal((await agent('/api/sources/labs', { id: 'youtubeCaptions', on: true })).status, 403);
  assert.deepEqual([await isOn(), app.captionRequests()], [false, 0]);

  // Switched off while YouTube is being asked: the captions themselves are not fetched, and nothing is kept.
  await person('/api/sources/labs', { id: 'youtubeCaptions', on: true });
  assert.equal(await isOn(), true);
  assert.equal((await byTitle('The harbour wall')).noTranscriptWay, undefined);
  app.youtube.onPlayer = () => person('/api/sources/labs', { id: 'youtubeCaptions', on: false });
  assert.match((await person('/api/sources/captions', { id: video.id })).body.message, /captions are off/);
  assert.deepEqual([app.captionRequests(), await app.files()], [1, []]);
});

test('a waiting question is kept for ten minutes after its transcript, and asked once', async (t) => {
  // Before the server starts, so that its clock is this one.
  const real = Date.now;
  let ahead = 0;
  Date.now = () => real() + ahead;
  t.after(() => { Date.now = real; });
  const app = await openVideos(t);
  const { person, agent, byTitle } = app;
  const video = await byTitle('The harbour wall');
  const first = await app.ask('Which points does Ada Kovac make?', video.id);
  const about = { conversation: first.conversation, turn: first.turn.id };
  const waiting = async () => (await app.turnsOf(first.conversation)).find((one) => one.id === first.turn.id).later;
  assert.equal((await agent('/api/ask/later', about)).status, 403);
  await person('/api/ask/later', about);
  assert.deepEqual(await waiting(), { item: video.id });
  await person('/api/ask/later', { ...about, drop: true });
  assert.equal(await waiting(), undefined);

  await person('/api/ask/later', about);
  await person('/api/sources/captions', { id: video.id });
  const after = (minutes) => { ahead = minutes * 60_000; };
  after(9);
  assert.deepEqual(await waiting(), { item: video.id });
  after(11);
  assert.equal(await waiting(), undefined);
  after(0);

  // The page that pressed the button, or the next one: the server takes the question once.
  const again = () => app.person('/api/ask/question', { text: 'Which points does Ada Kovac make?', viewer: 'a'.repeat(16), screen: { place: 'Feed', open: video.id }, conversation: first.conversation, after: first.turn.id });
  const [one, two] = [(await again()).body, (await again()).body];
  assert.ok(one.turn);
  assert.equal(two.turn, '');
  await until(async () => (await app.turnsOf(first.conversation)).every((turn) => turn.state === 'done'));
  assert.equal((await app.turnsOf(first.conversation)).length, 2);
});

test('no captions is said once and remembered, and a private video is never asked about', async (t) => {
  const app = await openVideos(t);
  const { person, byTitle } = app;
  const video = await byTitle('The harbour wall');
  app.youtube.captions = false;
  assert.equal((await person('/api/sources/captions', { id: video.id })).body.message, NO_CAPTIONS);
  assert.deepEqual(await app.files(), []);
  assert.equal((await app.ask('Which points does Ada Kovac make?', video.id)).turn.offer, undefined, 'no way is left to offer');

  const other = await byTitle('The quiet river');
  app.youtube.captions = true;
  await person('/api/sources/captions', { id: other.id });
  assert.equal((await app.files()).length, 1);
  await person('/api/choices/private', { id: other.id, private: true });
  await until(async () => (await app.files()).length === 0);
  const before = app.captionRequests();
  assert.match((await person('/api/sources/captions', { id: other.id })).body.message, /private/);
  assert.equal(app.captionRequests(), before);
});

test('the reader offers “Get transcript”, says what happened, and the button under an answer asks again', async () => {
  const item = { id: 'feed-1', kind: 'video', title: 'The harbour wall', sourceUrl: `https://www.youtube.com/watch?v=${VIDEO}` };
  const state = { isServerMode: true, server: { sources: { labs: ['youtubeCaptions'] } }, items: [item], podcast: {} };
  assert.doesNotMatch(renderMediaActs({ ...state, server: { sources: {} } }, item, 'reader'), /pod-captions/, 'the switch is off');
  assert.match(renderMediaActs(state, item, 'reader'), /data-action="pod-captions"[^>]*>.*Get transcript/s);
  for (const other of [{ ...item, private: true }, { ...item, sourceUrl: 'https://vimeo.com/123' }, { ...item, id: `linked-youtube-${VIDEO}` }]) {
    assert.doesNotMatch(renderMediaActs({ ...state, items: [other] }, other, 'reader'), /pod-captions/);
  }
  let fails = true;
  const core = { state, notify() {}, syncServer: async () => {}, own: { activeAdapter: { async callFeature() {
    if (fails) throw new Error(NO_CAPTIONS);
    return { ok: true };
  } } } };
  const slice = transcribeSlice(core);
  assert.deepEqual(await slice.getCaptions(item.id), { problem: NO_CAPTIONS });
  assert.match(renderTranscribing(state, item), /YouTube gave no captions for this video\.[\s\S]*href="https:\/\/www\.youtube\.com\/watch\?v=abcdefghij1"[^>]*>Open in browser/);
  fails = false;
  await slice.getCaptions(item.id);
  assert.equal(state.transcribing, null);
  assert.match(renderTranscript(state, { ...item, transcriptRevision: 'r', transcriptMadeAt: Date.UTC(2026, 11, 23) }), /From YouTube’s captions, 23 December\./);

  const turn = { id: 't1', text: 'Which points?', offer: { item: item.id, way: 'captions' } };
  assert.match(renderTranscriptOffer(turn, state, { isLast: true }), /Get the transcript and answer/);
  assert.equal(renderTranscriptOffer(turn, state, { isLast: false }), '');
  const did = [];
  const ask = { id: 'c1', conversation: { id: 'c1', turns: [turn] } };
  let marked = true;
  const world = { ...state, ask };
  const store = {
    getState: () => world,
    setAskTranscript: (next) => { world.askTranscript = next; },
    getCaptions: async (id) => { did.push(['captions', id]); return fails ? { problem: CAPTIONS_FAILED } : {}; },
    markAskLater: async (conversation, id, { drop = false } = {}) => { did.push([drop ? 'drop' : 'mark', id]); return marked; },
    syncServer: async () => {},
    addToAsk: (id) => did.push(['add', id]),
    sendQuestion: async (text, more) => did.push(['send', text, more]),
    say: (words) => did.push(['say', words]),
  };
  const press = () => transcriptOfferActions['ask-transcript']({ store, id: 't1', event: { isTrusted: true } });
  await press();
  assert.deepEqual(did, [['mark', 't1'], ['captions', item.id], ['add', item.id], ['send', 'Which points?', { after: 't1' }]]);
  // Another conversation is open by the time it is ready: the question stays with its own.
  did.length = 0;
  const getCaptions = store.getCaptions;
  store.getCaptions = async (id) => { world.ask = { id: 'c2', conversation: { turns: [] }, list: [{ id: 'c1' }] }; return getCaptions(id); };
  await press();
  assert.deepEqual(did.at(-1), ['say', ASK_LATER]);
  assert.ok(!did.some(([what]) => what === 'send'));
  store.getCaptions = getCaptions;
  world.ask = ask;

  // Back in it, or in a page opened later: asked once, and only when the transcript is there.
  did.length = 0;
  store.peek = () => world;
  const waiting = { ...turn, offer: undefined, later: { item: item.id } };
  Object.assign(world, { panel: { isOpen: true, tab: 'ask' }, ask: { id: 'c1', conversation: { id: 'c1', turns: [waiting] } } });
  resumeWaitingQuestion(store);
  await Promise.resolve();
  assert.deepEqual(did, [], 'no transcript yet');
  world.items = [{ ...item, transcriptRevision: 'r' }];
  resumeWaitingQuestion(store);
  resumeWaitingQuestion(store);
  await until(async () => did.length === 2);
  assert.deepEqual(did, [['add', item.id], ['send', 'Which points?', { after: 't1' }]]);
  Object.assign(world, { items: [item], ask });
  fails = true;
  await press();
  const failedHtml = renderTranscriptOffer(turn, world, { isLast: true });
  assert.match(failedHtml, /could not be fetched[\s\S]*Open in browser/);
  assert.doesNotMatch(failedHtml, /data-action="ask-transcript"/);
});
