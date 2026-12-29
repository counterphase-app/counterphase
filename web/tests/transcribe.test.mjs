/** Transcribing an episode on this computer. An invented recogniser, decoder and download; synthetic sound only. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { promisify } from 'node:util';

import keep from '../server/modules/keep/index.mjs';
import { MAX_AGE_MS, openMadeTranscripts } from '../server/modules/sources/made-transcripts.mjs';
import { commandOf, decodeAudio, findDecoder, formatOf, formatOfFile, soundIn } from '../server/modules/speech/decode.mjs';
import { createEngine } from '../server/modules/speech/engine.mjs';
import { isBatteryLow } from '../server/modules/speech/episodes.mjs';
import { LEAD, stitch, transcribe } from '../server/modules/speech/long.mjs';
import { downloadAtMost } from '../server/safe-download.mjs';
import { NO_DECODER } from '../src/player/transcript-request.js';
import { renderTranscribing, transcribeSlice } from '../src/player/transcribe.js';
import { progressLine } from '../src/player/transcribe.js';
import { speechStandIn } from './dictation-page-helpers.mjs';
import { openPaper } from './server-reading-helpers.mjs';
import { until } from './server-mail-helpers.mjs';

const RATE = 16_000;
const AUDIO = 'https://media.example/episode.mp3';
const CAPTIONED = 'https://media.example/captioned.mp3';

/** A tone for `seconds`, or silence with `level` 0. */
const sound = (seconds, level = 3000) => Int16Array.from({ length: Math.round(seconds * RATE) }, (_, at) => Math.round(level * Math.sin(at / 6)));
const joined = (...parts) => {
  const all = new Int16Array(parts.reduce((total, part) => total + part.length, 0));
  parts.reduce((at, part) => (all.set(part, at), at + part.length), 0);
  return all;
};
const wav = (samples) => {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + samples.length * 2, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(samples.length * 2, 40);
  return Buffer.concat([head, Buffer.from(samples.buffer)]);
};
const readerOf = (all) => async (from, to) => all.slice(from, to);
const tempDir = async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-transcribe-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
};

test('a long recording is cut in pauses, each line starts where the voice does, and nothing is said twice', async () => {
  // Speech, a pause, speech: the cut falls in the pause and no part overlaps.
  const paused = joined(sound(1, 0), sound(7), sound(1, 0), sound(6));
  const lengths = [];
  const cues = await transcribe({ total: paused.length, read: readerOf(paused), words: async (part) => `part ${lengths.push(part.length)}` });
  assert.deepEqual(cues.map(({ text }) => text), ['part 1', 'part 2']);
  assert.equal(cues[0].timeSec, 1);
  assert.ok(cues[0].endSec > 8 && cues[0].endSec < 9, `the cut at ${cues[0].endSec} is in the pause`);
  assert.ok(cues[1].timeSec >= 8.9 && cues[1].timeSec <= 9.1);

  // No pause at all: the next part starts a second earlier, and the words heard twice are said once.
  const through = sound(13);
  const heard = ['the harbour wall will be repaired in', 'be repaired in the spring of next year'];
  const parts = [];
  const lines = await transcribe({ total: through.length, read: readerOf(through), words: async (part) => heard[parts.push(part.length) - 1] });
  assert.equal(lines.map(({ text }) => text).join(' '), 'the harbour wall will be repaired in the spring of next year');
  assert.ok(Math.abs(parts[1] - (13 * RATE - lines[0].endSec * RATE + LEAD + RATE)) < RATE / 10, 'a second of the first part, and silence around it');

  assert.deepEqual(stitch('we asked at the coun', 'at the council today'), ['we asked at the', 'council today'], 'a word cut in half');
  assert.deepEqual(stitch('it was the', 'the end of it'), ['it was the', 'the end of it'], 'one short word is too often chance');
  assert.deepEqual(stitch('nothing in common', 'at all here'), ['nothing in common', 'at all here']);
  assert.deepEqual(await transcribe({ total: 3 * RATE, read: readerOf(sound(3, 0)), words: () => assert.fail('nobody spoke') }), []);
});

test('how long is left is only said once the server can tell', () => {
  assert.equal(progressLine({ state: 'transcribing', done: 720, of: 3480 }), 'Transcribing on this computer: 12 of 58 minutes.');
  assert.match(progressLine({ state: 'transcribing', done: 720, of: 3480, leftSec: 350 }), /About 6 minutes left\.$/);
  assert.match(progressLine({ state: 'transcribing', done: 720, of: 3480, leftSec: 20 }), /Less than a minute left\.$/);
  assert.equal(progressLine({ state: 'waiting' }), 'Paused while you dictate.');
});

test('speaking goes first: the recogniser is lowered for an episode, and started afresh for dictation', async () => {
  const children = [];
  const lowered = [];
  const start = () => {
    const child = Object.assign(new EventEmitter(), {
      pid: children.length + 1, held: [],
      send(message) { child.held.push(message); },
      kill() { queueMicrotask(() => child.emit('exit')); },
      answer: () => child.held.splice(0).forEach(({ id }) => child.emit('message', { id, text: `from ${child.pid}` })),
    });
    queueMicrotask(() => child.emit('message', { ready: true }));
    return child;
  };
  const engine = createEngine({ dir: '/nowhere', start: () => (children.push(start()), children.at(-1)), lower: (child) => lowered.push(child.pid) });
  const background = engine.words(sound(0.1), { isBackground: true });
  await until(() => children[0]?.held.length);
  assert.deepEqual(lowered, [1]);
  assert.equal(engine.isBusy(), false, 'dictation does not wait for an episode');
  engine.warm();
  await assert.rejects(background, { code: 'unavailable' });
  const spoken = engine.words(sound(0.1));
  await until(() => children[1]?.held.length);
  children[1].answer();
  assert.equal(await spoken, 'from 2');
  assert.deepEqual(lowered, [1], 'the one for dictation is not lowered');
  await engine.stop();
});

test('the decoder is the system’s, is told the format, and reads only the file it is given', async (t) => {
  const head = (text) => Buffer.from(text.padEnd(16, '\0'), 'latin1');
  assert.deepEqual([head('\xff\xfb\x90'), head('\xff\xf1\x50'), head('\0\0\0\x20ftypM4A '), head('OggS'), head('fLaC'), head('#EXTM3U'), head('<html>')].map(formatOf),
    ['mp3', 'aac', 'm4a', 'ogg', 'flac', null, null]);
  const dir = await tempDir(t);
  await fs.writeFile(path.join(dir, 'tagged'), Buffer.concat([Buffer.from('ID3\x04\0\0\0\0\0\x04', 'latin1'), Buffer.alloc(4), head('\xff\xf1\x50')]));
  assert.equal(await formatOfFile(path.join(dir, 'tagged')), 'aac');

  const ffmpeg = commandOf({ name: 'ffmpeg', path: '/usr/bin/ffmpeg' }, { input: '/w/episode.mp3', format: 'mp3', output: '/w/sound.wav', seconds: 10, work: '/w' });
  assert.deepEqual(ffmpeg.slice(1, 8), ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mp3'], 'no playlist can point anywhere else');
  assert.equal((await findDecoder({ platform: 'linux', env: { PATH: '/opt/x' }, can: async () => false })), null);
  assert.equal((await findDecoder({ platform: 'linux', env: { PATH: '/opt/x' }, can: async (file) => file === '/opt/x/ffmpeg' })).name, 'ffmpeg');

  assert.equal(await isBatteryLow({ platform: 'darwin', run: async () => ({ stdout: "Now drawing from 'Battery Power'\n -x 15%; discharging" }) }), true);
  assert.equal(await isBatteryLow({ platform: 'darwin', run: async () => ({ stdout: "Now drawing from 'AC Power'\n -x 15%; charging" }) }), false);
});

test('a Mac decodes with afconvert, inside its sandbox', { skip: process.platform !== 'darwin' && 'macOS only' }, async (t) => {
  const dir = await tempDir(t);
  const source = path.join(dir, 'tone.wav');
  await fs.writeFile(source, wav(sound(2)));
  const input = path.join(dir, 'episode.m4a');
  await promisify(execFile)('/usr/bin/afconvert', ['-f', 'm4af', '-d', 'aac', source, input]);
  const output = path.join(dir, 'sound.wav');
  await decodeAudio(await findDecoder(), { input, format: 'm4a', output, seconds: 60, signal: new AbortController().signal });
  const handle = await fs.open(output);
  const { samples } = await soundIn(handle);
  await handle.close();
  assert.ok(Math.abs(samples - 2 * RATE) < RATE / 4, `${samples} samples`);
});

test('an episode of unknown size is fetched over https only, and never past its limit', async (t) => {
  const file = path.join(await tempDir(t), 'episode');
  const request = (status, body, headers = {}) => async () => Object.assign(Readable.from(body), { statusCode: status, headers });
  await downloadAtMost(AUDIO, file, { maxBytes: 10, request: request(200, [Buffer.from('12345')]) });
  assert.equal(await fs.readFile(file, 'utf8'), '12345');
  for (const [url, options, code] of [
    [AUDIO, { request: request(200, [Buffer.alloc(8), Buffer.alloc(8)]) }, 'too_large'],
    [AUDIO, { request: request(200, [], { 'content-length': '11' }) }, 'too_large'],
    [AUDIO, { request: request(404, []) }, 'refused'],
    [AUDIO, { request: request(302, [], { location: 'http://media.example/plain.mp3' }) }, 'redirects'],
    [AUDIO, { request: request(302, [], { location: 'https://127.0.0.1/x' }) }, 'redirects'],
  ]) {
    await assert.rejects(downloadAtMost(url, file, { maxBytes: 10, ...options }), { code });
    await assert.rejects(fs.stat(file), { code: 'ENOENT' }, 'nothing stays');
  }
});

test('old transcripts go, kept ones stay, and the ceiling takes the oldest first', async (t) => {
  const dir = path.join(await tempDir(t), 'transcripts');
  const held = new Set(['feed-held']);
  let at = 1_000;
  const gone = [];
  const open = (maxBytes) => openMadeTranscripts({ dir, isHeld: (id) => held.has(id), now: () => at, maxBytes, onGone: (ids) => gone.push(...ids) });
  const cues = [{ timeSec: 0, endSec: 1, text: 'x'.repeat(1000) }];
  const first = await open(1e6);
  for (const id of ['feed-held', 'feed-old', 'feed-new']) {
    at += 1000;
    await first.keep(id, AUDIO, cues);
  }
  at += MAX_AGE_MS - 500;
  await first.purge();
  assert.deepEqual(gone, ['feed-old'], 'after 30 days, unless it was saved or noted');
  assert.deepEqual((await fs.readdir(dir)).sort(), ['feed-held.json', 'feed-new.json']);
  assert.ok(first.about('feed-new', AUDIO).revision.length === 64);
  assert.equal(first.about('feed-new', CAPTIONED), null, 'not of another sound file');
  first.stop();

  // Room for two: the oldest that was not kept goes first, and a kept one only when nothing else is left.
  const second = await open(2500);
  at += 1;
  await second.keep('feed-newer', AUDIO, cues);
  assert.deepEqual((await fs.readdir(dir)).sort(), ['feed-held.json', 'feed-newer.json']);
  held.add('feed-newer');
  await second.keep('feed-newest', AUDIO, cues);
  assert.deepEqual((await fs.readdir(dir)).sort(), ['feed-held.json', 'feed-newer.json'], 'the one just made is the only one not kept');
  assert.ok(second.size() <= 2500);
  await second.clear();
  assert.deepEqual([await fs.readdir(dir), second.size()], [[], 0]);
  second.stop();
});

const episode = (id, url, more = '') => ({ id, title: `Episode ${id}`, more: `<enclosure url="${url}" type="audio/mpeg" /><itunes:duration>16</itunes:duration>${more}` });
const CAPTIONS = '<podcast:transcript xmlns:podcast="https://podcastindex.org/namespace/1.0" url="https://media.example/c.vtt" type="text/vtt" />';

async function openEpisodes(t, { isReady = true, entries = [episode('one', AUDIO), episode('two', CAPTIONED, CAPTIONS)] } = {}) {
  const fetched = [];
  const asked = [];
  const gate = { hold: false, release: () => {} };
  let ai;
  const speech = speechStandIn({
    isReady, summaryEveryMs: 5,
    episodes: {
      decoder: async () => ({ name: 'ffmpeg', path: '/invented' }),
      isLow: async () => false,
      estimateAfterMs: 0,
      async download(url, file, { signal }) {
        fetched.push(url);
        if (gate.hold) await new Promise((resolve) => { gate.release = resolve; signal.addEventListener('abort', resolve); });
        signal.throwIfAborted();
        await fs.writeFile(file, Buffer.from('ID3\x04\0\0\0\0\0\0\xff\xfb\x90\0\0\0\0\0\0\0\0\0\0\0\0\0', 'latin1'));
      },
      decode: async (_found, { output }) => fs.writeFile(output, wav(joined(sound(7), sound(1, 0), sound(8)))),
    },
  });
  // Stands in for the AI feature: what is asked of it, and by whom. Its answer is that of a person without an AI.
  const fakeAi = { id: 'ai', start: async (ctx) => {
    ai = ctx;
    return { routes: [{ method: 'POST', path: '/api/ai/summary', door: 'caller', handle: async ({ body, by }) => {
      asked.push({ by, id: body.id, fromTranscript: body.fromTranscript, detail: body.detail });
      return { body: { ok: true, state: 'off' } };
    } }] };
  } };
  const app = await openPaper(t, {
    entries,
    modules: [fakeAi, speech.module, keep],
  });
  if (isReady) {
    await app.person('/api/speech/fetch', {});
    await until(async () => (await app.person('/api/speech/status')).body.state === 'ready');
  }
  const items = async () => (await app.person('/api/items')).body.items;
  const byTitle = async (title) => (await items()).find((item) => item.title === `About ${title}` || item.title === `Episode ${title}`);
  const job = async () => (await app.person('/api/speech/status')).body.job;
  const files = async (name) => fs.readdir(path.join(app.dataDir, name)).catch(() => []);
  return { ...app, speech, fetched, asked, gate, ai: () => ai, items, byTitle, job, files };
}

test('the person’s press makes a transcript that is shown, searched by time, private where it must be, and cleared', async (t) => {
  const app = await openEpisodes(t);
  const { person, agent, byTitle, job, files } = app;
  const [one, two] = [await byTitle('one'), await byTitle('two')];
  assert.equal((await agent('/api/speech/transcribe', { id: one.id })).status, 403);
  assert.match((await person('/api/speech/transcribe', { id: two.id })).body.message, /publisher has a transcript/);
  assert.equal(app.fetched.length, 0);

  assert.equal((await person('/api/speech/transcribe', { id: one.id })).status, 200);
  await until(async () => (await job())?.summary === 'notes');
  assert.deepEqual(app.fetched, [AUDIO]);
  assert.deepEqual(app.asked, [{ by: 'person', id: one.id, fromTranscript: true, detail: true }]);
  assert.deepEqual(await files('transcribe-work'), [], 'the sound is deleted');
  assert.equal((await files('transcripts')).length, 1);

  const made = await byTitle('one');
  assert.match(made.transcriptRevision, /^[a-f0-9]{64}$/);
  assert.ok(made.transcriptMadeAt > 0);
  const shown = await person('/api/sources/transcript', { id: made.id, revision: made.transcriptRevision, consent: 'publisher-transcript' });
  assert.equal(shown.body.state, 'shown');
  assert.equal(shown.body.cues.length, 2);
  assert.ok(shown.body.cues[1].timeSec >= 7.9);
  assert.match(app.ai().transcriptOf(made.id), /Lunch with Noor/);

  const space = async () => (await person('/api/keep/space')).body.caches.find(({ id }) => id === 'sources.transcripts');
  assert.ok((await space()).bytes > 100);
  await person('/api/keep/caches/clear', { id: 'sources.transcripts' });
  assert.deepEqual([(await space()).bytes, await files('transcripts'), (await byTitle('one')).transcriptRevision, app.ai().transcriptOf(made.id)], [0, [], undefined, undefined]);

  // Private: what was made goes, no other is made, and nothing is fetched for it.
  await person('/api/speech/transcribe', { id: one.id });
  await until(async () => (await job())?.summary === 'notes');
  assert.equal((await files('transcripts')).length, 1);
  assert.equal((await person('/api/choices/private', { id: one.id, private: true })).status, 200);
  await until(async () => (await files('transcripts')).length === 0);
  assert.equal(app.ai().transcriptOf(one.id), undefined);
  assert.match((await person('/api/speech/transcribe', { id: one.id })).body.message, /private/);
  assert.equal(app.fetched.length, 2);
});

test('one at a time, dictation pauses it, and Cancel clears up', async (t) => {
  const app = await openEpisodes(t);
  const { person, byTitle, job, files } = app;
  const one = await byTitle('one');
  app.gate.hold = true;
  await person('/api/speech/transcribe', { id: one.id });
  await until(async () => app.fetched.length === 1);
  assert.equal((await job()).state, 'fetching');
  assert.match((await person('/api/speech/remove', {})).body.message, /being transcribed/);

  const talk = (await person('/api/speech/start', {})).body.id;
  app.gate.release();
  await until(async () => (await job()).state === 'waiting');
  await person('/api/speech/drop', { id: talk });
  await until(async () => (await job()).state === 'done');

  app.gate.hold = true;
  await person('/api/keep/caches/clear', { id: 'sources.transcripts' });
  await person('/api/speech/transcribe', { id: one.id });
  await until(async () => app.fetched.length === 2);
  await person('/api/speech/transcribe/cancel', { id: one.id });
  await until(async () => (await files('transcribe-work')).length === 0);
  assert.equal((await job()).state, 'cancelled');
  assert.deepEqual(await files('transcripts'), []);
});

test('without the speech model nothing is fetched', async (t) => {
  const app = await openEpisodes(t, { isReady: false });
  const one = await app.byTitle('one');
  assert.match((await app.person('/api/speech/transcribe', { id: one.id })).body.message, /speech model is not on this computer/);
  assert.equal(app.fetched.length, 0);
});

test('without ffmpeg the page says what to install, and Check again starts what was asked for', async () => {
  let isInstalled = false;
  const starts = [];
  const item = { id: 'one', kind: 'podcast', media: { url: AUDIO } };
  const state = { isServerMode: true, server: { speech: { state: 'ready' } } };
  const core = { state, notify() {}, followSpeech() {}, own: { activeAdapter: { async callFeature(path, { id }) {
    if (!isInstalled) throw new Error(NO_DECODER);
    starts.push({ path, id });
    return { state: 'ready', job: { id, state: 'fetching' } };
  } } } };
  const actions = transcribeSlice(core);
  await actions.transcribeEpisode('one');
  assert.match(renderTranscribing(state, item), /sudo apt install ffmpeg.*Check again/s);
  await actions.transcribeEpisode('one');
  assert.match(renderTranscribing(state, item), /not found yet/);
  isInstalled = true;
  await actions.transcribeEpisode('one');
  assert.deepEqual(starts, [{ path: '/api/speech/transcribe', id: 'one' }]);
  assert.equal(state.transcribing, null);
  assert.doesNotMatch(renderTranscribing(state, item), /ffmpeg/);
});

test('a show that is switched on is transcribed by itself, from the newest episode on', async (t) => {
  const app = await openEpisodes(t, { entries: [episode('one', AUDIO)] });
  const { person, agent, byTitle, job } = app;
  const { sources } = (await person('/api/sources/list')).body;
  const feed = sources.find(({ type }) => type === 'podcast').id;
  assert.equal((await agent('/api/speech/shows', { id: feed, on: true })).status, 403);
  const on = await person('/api/speech/shows', { id: feed, on: true });
  assert.equal(on.status, 200);
  assert.deepEqual(on.body.auto.shows.map(({ id }) => id), [feed]);
  await until(async () => (await job())?.summary === 'notes');
  assert.equal((await job()).isAuto, true);
  assert.equal((await job()).id, (await byTitle('one')).id);
  assert.equal((await byTitle('one')).showFeed, feed);
  assert.equal((await person('/api/speech/shows', { id: feed, on: false })).body.auto.shows.length, 0);
});
