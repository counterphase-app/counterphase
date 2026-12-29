/** Dictation on the server, with an invented recogniser and an invented internet. The real one: see docs/dictation.md. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';

import { writeTar } from '../../packaging/build-release.mjs';
import { downloadTo } from '../server/safe-download.mjs';
import { partsFor } from '../server/modules/speech/catalogue.mjs';
import { createEngine } from '../server/modules/speech/engine.mjs';
import { createHearing, hasVoice, MAX_SECONDS, placeToCut, SAMPLE_RATE } from '../server/modules/speech/hearing.mjs';
import { createSpeechModule } from '../server/modules/speech/index.mjs';
import { openModel, SPEECH_DIR } from '../server/modules/speech/model.mjs';
import { deleteOwnFiles } from '../server/commands/delete-data.mjs';
import { until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const tone = (seconds, level = 3000) => Int16Array.from({ length: Math.round(seconds * SAMPLE_RATE) }, (_, at) => level * Math.sin(at / 9));
const asText = (sound) => Buffer.from(sound.buffer, sound.byteOffset, sound.byteLength).toString('base64');
/** Says how many tenths of a second it heard, without the silence that is put around. */
const counter = () => {
  const heard = [];
  return { heard, warm() {}, isBusy: () => false, stop: async () => {}, words: async (sound) => { heard.push(sound.length - SAMPLE_RATE); return `w${heard.length}`; } };
};

const PROGRAM = gzipSync(writeTar([{ name: 'package/a.node', bytes: Buffer.from('program'), executable: true }, { name: 'package/README.md', bytes: Buffer.from('read me') }]));
const MODEL = Buffer.alloc(5000, 7);
const PARTS = {
  program: { name: 'program.tgz', url: 'https://files.example.org/p', size: PROGRAM.length, sha256: hash(PROGRAM), holds: ['a.node'] },
  model: [{ name: 'model.bin', url: 'https://files.example.org/m', size: MODEL.length, sha256: hash(MODEL) }],
};
const FILES = { '/p': PROGRAM, '/m': MODEL };

/** One site. `cut` ends the connection after so many bytes, once for each entry. */
function site(files, { cut = [] } = {}) {
  const asked = [];
  return {
    asked,
    request: async (url, { from }) => {
      asked.push([url.pathname, from]);
      const bytes = files[url.pathname];
      if (!bytes) return Object.assign(Readable.from([]), { statusCode: 404, headers: {} });
      if (typeof bytes === 'string') return Object.assign(Readable.from([]), { statusCode: 302, headers: { location: bytes } });
      const end = cut.length ? from + cut.shift() : bytes.length;
      return Object.assign(Readable.from([bytes.subarray(from, end)]), { statusCode: from ? 206 : 200, headers: {} });
    },
  };
}

test('a large file goes on after a lost connection, and only a right one gets its name', async (t) => {
  const file = path.join(await tempDir(t), 'model.bin');
  const [what] = PARTS.model;
  const lost = site(FILES, { cut: [1000, 1500] });
  const seen = [];
  await downloadTo(what, file, { request: lost.request, pauseMs: 1, onProgress: (bytes) => seen.push(bytes) });
  assert.deepEqual(await fs.readFile(file), MODEL);
  assert.deepEqual(lost.asked, [['/m', 0], ['/m', 1000], ['/m', 2500]]);
  assert.equal(seen.at(-1), MODEL.length);

  const other = `${file}2`;
  await assert.rejects(downloadTo(what, other, { request: site({ '/m': Buffer.alloc(5000, 8) }).request }), /not the file that was expected/);
  await assert.rejects(downloadTo(what, other, { request: site({ '/m': Buffer.alloc(6000, 7) }).request }), /larger than expected/);
  await assert.rejects(downloadTo(what, other, { request: site({}).request }), /refused \(404\)/);
  await assert.rejects(downloadTo(what, other, { request: site({ '/m': 'https://192.168.1.4/m' }).request }), /invalid redirect/);
  await assert.rejects(downloadTo(what, other, { request: site({ '/m': 'http://files.example.org/x' }).request }), /invalid redirect/);
  assert.deepEqual((await fs.readdir(path.dirname(file))).filter((name) => name.endsWith('2')), []);
  await downloadTo(what, other, { request: site({ '/m': 'https://cdn.example.org/real', '/real': MODEL }).request });
  assert.deepEqual(await fs.readFile(other), MODEL);
});

test('every computer gets its own program, all of it pinned', () => {
  for (const name of ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64']) {
    const { program, model } = partsFor(...name.split('-'));
    for (const { url, size, sha256 } of [program, ...model]) assert.ok(/^https:/.test(url) && size > 1000 && /^[0-9a-f]{64}$/.test(sha256), url);
  }
  assert.equal(partsFor('freebsd', 'x64'), null);
});

test('the model is fetched once, can be stopped, goes on, and can be removed', async (t) => {
  const dataDir = await tempDir(t);
  let changes = 0;
  const { request, asked } = site(FILES);
  const gate = Promise.withResolvers();
  const download = async (part, file, options) => {
    if (part.name === 'model.bin') {
      options.onProgress(2000);
      await Promise.race([gate.promise, new Promise((resolve) => options.signal.addEventListener('abort', resolve))]);
      if (options.signal.aborted) throw new Error('stopped');
    }
    await downloadTo(part, file, { ...options, request });
  };
  const open = (more = {}) => openModel({ dataDir, onChange: () => void (changes += 1), parts: PARTS, memory: 8 * 1024 ** 3, download, ...more });
  const model = await open();
  const bytes = PROGRAM.length + MODEL.length;
  assert.deepEqual(model.describe(), { state: 'missing', bytes });
  model.fetch();
  model.fetch();
  await until(() => model.describe().done === PROGRAM.length + 2000, 'progress');
  await model.stop();
  assert.deepEqual(model.describe(), { state: 'missing', bytes }, 'stopping is not a fault');
  gate.resolve();
  model.fetch();
  await until(() => model.isReady(), 'the model');
  assert.deepEqual(asked.map(([name]) => name), ['/p', '/m'], 'what was here is not fetched again');
  assert.equal(await fs.readFile(path.join(model.dir, 'a.node'), 'utf8'), 'program');
  assert.equal(changes, 4);
  assert.equal((await open()).describe().state, 'ready', 'after a restart');
  await model.remove();
  assert.deepEqual([model.describe().state, await fs.readdir(dataDir)], ['missing', []]);

  assert.match((await open({ memory: 2 * 1024 ** 3 })).describe().problem, /at least 4 GB/);
  assert.equal((await open({ parts: null })).describe().state, 'unsupported');
  const broken = await open({ download: async () => { throw Object.assign(new Error('x'), { code: 'ENOSPC' }); } });
  broken.fetch();
  await until(() => broken.describe().problem, 'the problem');
  assert.deepEqual(broken.describe(), { state: 'missing', bytes, problem: 'There is not enough room on this disk.' });
});

test('silence never reaches the recogniser, and a long text is cut where it is quiet', async () => {
  assert.equal(hasVoice(tone(2, 40)), false);
  assert.equal(hasVoice(new Int16Array()), false);
  assert.equal(hasVoice(tone(0.2)), true);
  const long = tone(12);
  long.fill(0, 6 * SAMPLE_RATE, 6.5 * SAMPLE_RATE);
  const at = placeToCut(long) / SAMPLE_RATE;
  assert.ok(at > 6 && at < 6.5, String(at));

  const engine = counter();
  const hearing = createHearing({ engine });
  const { id, seconds } = hearing.start();
  assert.equal(seconds, MAX_SECONDS);
  assert.deepEqual(await hearing.add({ id, n: 0, sound: asText(tone(3, 20)) }), { next: 1, text: '' });
  assert.equal(engine.heard.length, 0);
  for (let n = 0; n < 12; n += 1) await hearing.add({ id, n: n + 1, sound: asText(long.subarray(n * SAMPLE_RATE, (n + 1) * SAMPLE_RATE)) });
  const { text } = await hearing.finish({ id });
  assert.equal(text.split(' ').length, 2, text);
  assert.equal(hearing.isOpen(), false);
});

test('pieces count once and in order, and a recording ends by itself', async () => {
  const engine = counter();
  const hearing = createHearing({ engine, forgetAfterMs: 60 });
  const { id } = hearing.start();
  await hearing.add({ id, n: 0, sound: asText(tone(1)) });
  assert.equal((await hearing.add({ id, n: 0, sound: asText(tone(1)) })).next, 1);
  assert.deepEqual(engine.heard, [SAMPLE_RATE, SAMPLE_RATE], 'the same second, not two');
  await assert.rejects(hearing.add({ id, n: 5, sound: '' }), /A piece is missing/);
  await assert.rejects(hearing.add({ id, n: 1, sound: 'é' }), /not sound/);
  await assert.rejects(hearing.add({ id, n: 1, sound: 'QQ==' }), /not sound/);
  hearing.start();
  assert.throws(() => hearing.start(), { code: 'conflict' });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(hearing.isOpen(), false);
  await assert.rejects(hearing.finish({ id }), { code: 'not_found' });

  const { id: long } = createHearing({ engine }).start();
  assert.ok(long);
  const limited = createHearing({ engine: { ...engine, isBusy: () => true } });
  const { id: last } = limited.start();
  for (let n = 0; n < 5; n += 1) await limited.add({ id: last, n, sound: asText(new Int16Array(60 * SAMPLE_RATE)) });
  await assert.rejects(limited.add({ id: last, n: 5, sound: asText(new Int16Array(6 * SAMPLE_RATE)) }), { code: 'payload_too_large' });
});

/** Like a child process, as far as the engine uses one. */
function invented({ dies = false } = {}) {
  const child = Object.assign(new EventEmitter(), {
    kill() { setImmediate(() => child.emit('exit', null)); return true; },
    send({ id, sound }, done) {
      done(null);
      if (dies) child.kill();
      else setImmediate(() => child.emit('message', { id, text: String(sound.length) }));
    },
  });
  setImmediate(() => child.emit('message', { ready: true }));
  return child;
}

test('the recogniser starts when it is needed, answers in turn, and ends when nobody speaks', async () => {
  const started = [];
  const engine = createEngine({ dir: 'x', restAfterMs: 30, start: () => { started.push(invented()); return /** @type {any} */ (started.at(-1)); } });
  engine.warm();
  assert.deepEqual(await Promise.all([engine.words(tone(1)), engine.words(tone(2))]), ['16000', '32000']);
  assert.equal(started.length, 1);
  const ended = new Promise((resolve) => started[0].once('exit', resolve));
  await ended;
  assert.equal(await engine.words(tone(1)), '16000');
  assert.equal(started.length, 2);
  await engine.stop();

  let dies = true;
  const weak = createEngine({ dir: 'x', start: () => /** @type {any} */ (invented({ dies })) });
  await assert.rejects(weak.words(tone(1)), { code: 'unavailable' });
  dies = false;
  assert.equal(await weak.words(tone(1)), '16000', 'a new one after a fault');
  await weak.stop();
});

test('only the person dictates, nothing of it is written, and deleting everything takes the model along', async (t) => {
  const said = 'a word that is nowhere else';
  const engine = { ...counter(), words: async () => said };
  const speech = createSpeechModule({ engine, model: { parts: PARTS, memory: 8 * 1024 ** 3, download: (part, file, options) => downloadTo(part, file, { ...options, request: site(FILES).request }) } });
  const app = await openReaders(t, { modules: [speech] });
  const ask = async (name, body) => (await app.person(`/api/speech/${name}`, body)).body;
  assert.equal((await ask('start', {})).message, 'The speech model is not on this computer yet.');
  await ask('fetch', {});
  for (let tries = 0; (await ask('status')).state !== 'ready'; tries += 1) {
    assert.ok(tries < 200);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal((await app.person('/api/items')).body.modules.speech.state, 'ready');
  assert.deepEqual((await app.agent('/api/items')).body.modules.speech, {});
  for (const name of ['start', 'add', 'finish', 'drop', 'fetch', 'fetch/stop', 'remove']) assert.equal((await app.agent(`/api/speech/${name}`, {})).status, 403, name);

  const { id } = await ask('start', {});
  assert.deepEqual(await ask('add', { id, n: 0, sound: asText(tone(1)) }), { ok: true, next: 1, text: said });
  assert.equal((await ask('remove', {})).code, 'conflict');
  assert.equal((await ask('finish', { id })).text, said);
  assert.equal((await app.person('/api/speech/finish', { id })).status, 404);
  const { id: dropped } = await ask('start', {});
  await ask('drop', { id: dropped });
  assert.equal((await app.person('/api/speech/add', { id: dropped, n: 0, sound: '' })).status, 404);
  await app.close();
  for (const entry of await fs.readdir(app.dataDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) assert.ok(!(await fs.readFile(path.join(entry.parentPath, entry.name))).includes(said), entry.name);
  }
  assert.deepEqual(app.warnings, []);
  await deleteOwnFiles(app.dataDir);
  assert.ok(!(await fs.readdir(app.dataDir).catch(() => [])).includes(SPEECH_DIR));
});
