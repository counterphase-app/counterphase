/** "Transcribe new episodes" of a show, and "In this episode". Invented shows, a pretend recogniser and model. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { markTranscript, readMoments, unmarked } from '../server/modules/ai/moments.mjs';
import { maxInputTokensOf } from '../server/modules/ai/pack.mjs';
import { collect } from '../server/modules/brief/editions.mjs';
import { createEpisodeJobs } from '../server/modules/speech/episodes.mjs';
import { MAX_AUTO_SECONDS_A_DAY, openAutoShows } from '../server/modules/speech/shows.mjs';
import { momentsLine, renderMomentList } from '../src/shared/moments.js';

const FEED = 'https://harbour.example/feed.xml';
const episode = (id, publishedAt, more = {}) => ({ id, kind: 'podcast', feedUrl: FEED, title: `Episode ${id}`, publishedAt, media: { url: `https://harbour.example/${id}.mp3`, durationSec: 3600 }, ...more });

async function shows({ items, isReady = () => true, hasDecoder = () => true, isPublic = () => true } = {}) {
  let saved = null;
  const started = [];
  let busy = false;
  const jobs = { isBusy: () => busy, cancelAuto() {}, async start({ id }) { started.push(id); busy = true; } };
  const auto = await openAutoShows({
    settings: { read: async () => saved, write: async (value) => { saved = structuredClone(value); } },
    jobs, isModelReady: isReady, decoder: async () => hasDecoder(), getItem: (id) => items.find((item) => item.id === id), isPublic,
    podcast: async () => ({ title: 'Harbour Notes', items }), mayTranscribe: (item) => !item.media.transcript && !item.private, onChange() {},
  });
  const finish = async () => { busy = false; auto.ended(started.at(-1)); await auto.pump(); };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { auto, started, finish, settle, saved: () => saved };
}

test('switching a show on takes the newest episode and what arrives after it, never the ones before', async () => {
  const items = [episode('old', 1000), episode('newest', 2000)];
  const h = await shows({ items });
  await h.auto.set(FEED, true);
  await h.settle();
  assert.deepEqual(h.started, ['newest']);
  items.push(episode('older-still', 500), episode('next', 3000), episode('captioned', 4000, { media: { url: 'https://harbour.example/c.mp3', transcript: {} } }));
  h.auto.arrived(['older-still', 'next', 'captioned', 'old']);
  await h.finish();
  await h.finish();
  assert.deepEqual(h.started, ['newest', 'next']);
  await h.auto.set(FEED, false);
  assert.deepEqual(h.auto.view().shows, []);
});

test('it waits for the speech model, says once that ffmpeg is missing, and keeps to the day’s limit', async () => {
  let ready = false;
  let ffmpeg = false;
  const items = [episode('a', 1000)];
  const h = await shows({ items, isReady: () => ready, hasDecoder: () => ffmpeg });
  await h.auto.set(FEED, true);
  await h.settle();
  assert.match(h.auto.view().note, /sudo apt install ffmpeg/);
  ffmpeg = true;
  await h.auto.pump();
  assert.equal(h.auto.view().note, undefined);
  assert.deepEqual(h.started, [], 'nothing without the model');
  ready = true;
  h.auto.spend(MAX_AUTO_SECONDS_A_DAY - 60);
  await h.auto.pump();
  assert.deepEqual(h.started, [], 'an hour does not fit into the minute that is left');
  assert.deepEqual(h.saved().waiting, ['a']);
});

test('a private show cannot be switched on', async () => {
  const h = await shows({ items: [episode('a', 1000)], isPublic: () => false });
  await assert.rejects(h.auto.set(FEED, true), /public podcast/);
});

test('the person’s own episode goes first, and the one that made way waits', async (t) => {
  const ended = [];
  const downloads = [];
  const jobs = createEpisodeJobs({
    dataDir: await (await import('node:fs/promises')).mkdtemp(`${(await import('node:os')).tmpdir()}/auto-`),
    engine: { words: async () => 'Words.' }, isDictating: () => false, onChange() {}, keep: async () => true, summarise: async () => 'notes',
    onAutoEnded: (id) => ended.push(id), decoder: async () => ({ name: 'ffmpeg', path: '/invented' }), isLow: async () => false,
    download: (url, _file, { signal }) => new Promise((_resolve, reject) => { downloads.push(url); if (signal.aborted) reject(new Error('stopped')); signal.addEventListener('abort', () => reject(new Error('stopped'))); }),
  });
  t.after(() => jobs.stop());
  await jobs.start({ id: 'auto', title: 'A', url: 'https://harbour.example/a.mp3' }, { isAuto: true });
  await assert.rejects(jobs.start({ id: 'other', title: 'B', url: 'https://harbour.example/b.mp3' }, { isAuto: true }), /Another episode/);
  await jobs.start({ id: 'mine', title: 'C', url: 'https://harbour.example/c.mp3' });
  assert.equal(jobs.view().id, 'mine');
  assert.equal(jobs.view().isAuto, undefined);
  assert.deepEqual(ended, [], 'it was not over, it made way');
});

test('a moment is kept only with a time mark that was sent and names that were said', () => {
  const marked = markTranscript([
    { timeSec: 0, text: 'Welcome to the programme.' }, { timeSec: 12, text: 'Today the tide gauge in Oldwick.' },
    { timeSec: 760, text: 'Ines Calder read 5 metres at the north quay.' },
  ]);
  assert.equal(marked, '[0:00] Welcome to the programme.\nToday the tide gauge in Oldwick.\n[12:40] Ines Calder read 5 metres at the north quay.');
  assert.deepEqual(readMoments([
    { time: '12:40', topic: 'The reading of 5 metres at the north quay' }, { time: '0:12', topic: 'The tide gauge' },
    { time: '0:00', topic: 'Talking to Marta Quill' }, { time: '[0:00]', topic: 'The tide gauge in Oldwick' },
  ], marked, unmarked(marked)), [{ at: 0, topic: 'The tide gauge in Oldwick' }, { at: 760, topic: 'The reading of 5 metres at the north quay' }]);
  const item = { id: 'a', moments: [{ at: 0, topic: 'The <gauge>' }, { at: 760, topic: 'The quay' }, { at: 900, topic: 'Third' }] };
  assert.match(momentsLine(item), /0:00<\/b> The &lt;gauge&gt;.*12:40<\/b> The quay/);
  assert.doesNotMatch(momentsLine(item), /Third/);
  assert.match(renderMomentList(item), /data-action="pod-seek" data-id="a" data-sec="760"/);
  assert.equal(momentsLine({ ...item, private: true }), '');
});

test('a long text goes whole only to a model that is known to have room', () => {
  assert.equal(maxInputTokensOf({ account: 'claude' }, { isLong: true }), 100_000);
  assert.equal(maxInputTokensOf({ account: 'claude' }), 12_000);
  assert.equal(maxInputTokensOf({ account: 'custom' }, { isLong: true }), 12_000);
  assert.equal(maxInputTokensOf({ account: 'ollama', isLocal: true }, { isLong: true }), 8192);
});

test('the Brief is given the summary made from what was said, and never the transcript', () => {
  const at = Date.UTC(2026, 11, 20, 12);
  const item = { id: 'a', kind: 'podcast', status: 'active', title: 'Harbour Notes 4', sourceLabel: 'Harbour Notes', excerpt: 'Show notes about the harbour.', publishedAt: at - 3600_000, forYouPick: true, priority: 'lifted' };
  const summed = 'Ines Calder read 5 metres at the north quay.';
  const facts = (ctx) => collect([item], { getItem: () => item }, at, [], { localEdition: () => false, ...ctx });
  assert.match(JSON.stringify(facts({})), /Show notes about the harbour/);
  const given = JSON.stringify(facts({ spokenSummaryOf: () => ({ overview: summed }), transcriptOf: () => assert.fail('the Brief does not read transcripts') }));
  assert.match(given, /5 metres at the north quay/);
});
