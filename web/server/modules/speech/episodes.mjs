/**
 * Turns one podcast episode into a transcript on this computer, when the person asks. One at a time, at low priority, and
 * dictation goes first. The sound is fetched from the publisher, decoded to a file, read a part at a time and deleted.
 * A job lives only as long as this server. One that nobody asked for (shows.mjs) makes way for one that the person asks for.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

import { NO_DECODER } from '../../../src/player/transcript-request.js';
import { CounterphaseError } from '../../errors.mjs';
import { downloadAtMost } from '../../safe-download.mjs';
import { decodeAudio, findDecoder, formatOfFile, soundIn } from './decode.mjs';
import { SAMPLE_RATE } from './hearing.mjs';
import { transcribe } from './long.mjs';
import { MAX_AUTO_EPISODE_SECONDS } from './shows.mjs';

export const WORK_DIR = 'transcribe-work';
export const MAX_AUDIO_BYTES = 500 * 1000 ** 2;
export const MAX_EPISODE_SECONDS = 5 * 3600;
const FETCH_MS = 30 * 60_000;
const SPARE_ROOM = 300 * 1024 ** 2;
/** The time left is only said once there is a minute of work to go by. */
const ESTIMATE_AFTER_MS = 60_000;
const WAIT_MS = 250;
const TRIES = 3;
export const LOW_BATTERY = 20;
export const ACTIVE = ['fetching', 'decoding', 'transcribing', 'waiting'];

/** Whether it runs on a battery that is nearly empty. Where that can't be seen cheaply, the answer is no. */
export async function isBatteryLow({ platform = process.platform, run = promisify(execFile), power = '/sys/class/power_supply' } = {}) {
  try {
    if (platform === 'darwin') {
      const { stdout } = await run('/usr/bin/pmset', ['-g', 'batt'], { timeout: 2000 });
      return /'Battery Power'/.test(stdout) && Number(/(\d+)%/.exec(stdout)?.[1]) < LOW_BATTERY;
    }
    if (platform !== 'linux') return false;
    for (const name of await fs.readdir(power)) {
      if (!name.startsWith('BAT')) continue;
      const read = async (file) => (await fs.readFile(path.join(power, name, file), 'utf8')).trim();
      if (await read('status') === 'Discharging' && Number(await read('capacity')) < LOW_BATTERY) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * @param {object} options
 * @param {string} options.dataDir
 * @param {{ words: (sound: Int16Array, how: { isBackground: boolean }) => Promise<string>, release?: () => Promise<void> }} options.engine
 * @param {() => boolean} options.isDictating
 * @param {() => void} options.onChange
 * @param {(id: string, url: string, lines: { timeSec: number, endSec: number, text: string }[]) => Promise<boolean>} options.keep   False when the episode may no longer have one
 * @param {(id: string, how: { isAuto: boolean }) => Promise<'written' | 'notes'>} options.summarise
 * @param {(seconds: number) => void} [options.onAutoSound]   An automatic job is about to transcribe this much
 * @param {(id: string) => void} [options.onAutoEnded]   An automatic job is over, and not because it made way
 * @param {typeof downloadAtMost} [options.download]   This and what follows are for tests
 * @param {typeof findDecoder} [options.decoder]
 * @param {typeof decodeAudio} [options.decode]
 * @param {() => Promise<boolean>} [options.isLow]
 * @param {number} [options.estimateAfterMs]
 * @param {() => number} [options.now]
 */
export function createEpisodeJobs({ dataDir, engine, isDictating, onChange, keep, summarise, onAutoSound = () => {}, onAutoEnded = () => {}, onIdle = () => {}, download = downloadAtMost, decoder = findDecoder, decode = decodeAudio, isLow = isBatteryLow, estimateAfterMs = ESTIMATE_AFTER_MS, now = performance.now.bind(performance) }) {
  const work = path.join(dataDir, WORK_DIR);
  /** @type {null | { id: string, title: string, state: string, abort: AbortController, done: number, of: number, leftSec?: number, message?: string, summary?: string, isAuto?: boolean, madeWay?: boolean }} */
  let job = null;
  let running = Promise.resolve();
  /** Summaries that are being written from a transcript. The next episode of the person's own does not wait for them. */
  let writing = 0;
  let written = Promise.resolve();
  let isStarting = false;
  let isStopping = false;

  const forgetWork = () => fs.rm(work, { recursive: true, force: true });
  const view = () => {
    if (!job) return null;
    const { abort: _abort, ...shown } = job;
    return shown;
  };

  async function run(one, { url, durationSec }) {
    const { signal } = one.abort;
    /** Only the job that is still the current one is shown. */
    const set = (next) => {
      const isNew = next.state && next.state !== one.state;
      Object.assign(one, next);
      // The page asks for the numbers itself while it watches.
      if (isNew) onChange();
    };
    try {
      await forgetWork();
      await fs.mkdir(work, { recursive: true, mode: 0o700 });
      const disk = await fs.statfs(work);
      const expected = Math.min(durationSec || MAX_EPISODE_SECONDS, MAX_EPISODE_SECONDS) * 2 * SAMPLE_RATE;
      if (disk.bavail * disk.bsize < expected + SPARE_ROOM) throw new CounterphaseError('There is not enough room on this disk.', 'storage_write');

      const fetched = path.join(work, 'episode');
      await download(url, fetched, {
        maxBytes: MAX_AUDIO_BYTES,
        signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_MS)]),
        onProgress: (done, of) => void set({ done, of }),
      });
      const format = await formatOfFile(fetched);
      if (!format) throw new CounterphaseError('This episode’s sound is in a format that can’t be transcribed here.', 'bad_response');
      const input = `${fetched}.${format}`;
      await fs.rename(fetched, input);

      set({ state: 'decoding', done: 0, of: 0 });
      const found = await decoder();
      if (!found) throw new CounterphaseError(NO_DECODER, 'unavailable');
      const output = path.join(work, 'sound.wav');
      const most = one.isAuto ? MAX_AUTO_EPISODE_SECONDS : MAX_EPISODE_SECONDS;
      await decode(found, { input, format, output, seconds: most, signal });
      await fs.rm(input, { force: true });

      const handle = await fs.open(output, 'r');
      let lines;
      try {
        const { start, samples } = await soundIn(handle);
        if (samples > (one.isAuto ? most : MAX_EPISODE_SECONDS) * SAMPLE_RATE) throw new CounterphaseError('This episode is too long to transcribe.', 'too_large');
        if (one.isAuto) onAutoSound(Math.round(samples / SAMPLE_RATE));
        set({ state: 'transcribing', done: 0, of: Math.round(samples / SAMPLE_RATE) });
        let working = 0;
        lines = await transcribe({
          total: samples,
          async read(from, to) {
            const bytes = Buffer.alloc((to - from) * 2);
            const { bytesRead } = await handle.read(bytes, 0, bytes.length, start + from * 2);
            const sound = new Int16Array(bytesRead >> 1);
            for (let at = 0; at < sound.length; at += 1) sound[at] = bytes.readInt16LE(at * 2);
            return sound;
          },
          async words(sound) {
            for (let tried = 1; ; tried += 1) {
              while (isDictating()) {
                set({ state: 'waiting' });
                await sleep(WAIT_MS, undefined, { signal });
              }
              signal.throwIfAborted();
              set({ state: 'transcribing' });
              const before = now();
              try {
                const text = await engine.words(sound, { isBackground: true });
                working += now() - before;
                signal.throwIfAborted();
                return text;
              } catch (err) {
                signal.throwIfAborted();
                // Speaking ends the process that was working on this part.
                if (isDictating()) tried = 0;
                else if (tried >= TRIES) throw err;
              }
            }
          },
          onProgress(done) {
            const seconds = done / SAMPLE_RATE;
            const leftSec = working >= estimateAfterMs && seconds ? Math.round(((samples / SAMPLE_RATE - seconds) * working) / seconds / 1000) : undefined;
            set({ done: Math.round(seconds), ...(leftSec === undefined ? {} : { leftSec }) });
          },
        });
      } finally {
        await handle.close();
      }
      await forgetWork();
      signal.throwIfAborted();
      if (!lines.length) throw new CounterphaseError('No speech was heard in this episode.', 'bad_response');
      if (!await keep(one.id, url, lines)) throw new CounterphaseError('This episode can no longer have a transcript.', 'conflict');
      set({ state: 'done', summary: 'writing', leftSec: undefined });
      void engine.release?.().catch(() => {});
      writing += 1;
      const summed = summarise(one.id, { isAuto: Boolean(one.isAuto) }).catch(() => 'notes').then((summary) => {
        writing -= 1;
        set({ summary });
        onChange();
        onIdle();
      });
      written = Promise.all([written, summed]).then(() => {});
    } catch (err) {
      if (signal.aborted) set({ state: 'cancelled', message: undefined });
      else {
        const message = err instanceof CounterphaseError ? err.message : err?.code === 'ENOSPC' ? 'There is not enough room on this disk.' : 'It could not be transcribed. Try again.';
        set({ state: 'failed', message: err?.code === 'too_large' && one.state === 'fetching' ? 'This episode’s sound file is too large to transcribe.' : message });
      }
      void engine.release?.().catch(() => {});
    } finally {
      await forgetWork().catch(() => {});
      if (one.isAuto && !one.madeWay && !isStopping) onAutoEnded(one.id);
    }
  }

  return {
    view,
    isRunning: () => Boolean(job && ACTIVE.includes(job.state)),
    /** Whether something is still being made, so that nothing should start by itself. */
    isBusy: () => isStarting || writing > 0 || Boolean(job && ACTIVE.includes(job.state)),
    /** What an earlier server left behind. */
    clean: forgetWork,
    /** @param {{ id: string, title: string, url: string, durationSec?: number }} episode */
    async start(episode, { isAuto = false } = {}) {
      const isActive = Boolean(job && ACTIVE.includes(job.state));
      const makesWay = isActive && job.isAuto && !isAuto && job.id !== episode.id;
      if (isStarting || (isActive && !makesWay)) {
        if (job?.id === episode.id) {
          // Asked for while it is made by itself: it is the person's now.
          if (!isAuto) job.isAuto = false;
          return;
        }
        throw new CounterphaseError('Another episode is being transcribed. Try again when it is done.', 'conflict');
      }
      isStarting = true;
      try {
        if (!await decoder()) throw new CounterphaseError(NO_DECODER, 'unavailable');
        if (await isLow()) throw new CounterphaseError(`The battery is below ${LOW_BATTERY}%. Connect the charger and try again.`, 'conflict');
        // The one that was not asked for stops here, and waits for its turn again.
        if (makesWay) {
          job.madeWay = true;
          job.abort.abort();
        }
        // One that was cancelled may still be clearing up.
        await running;
        job = { id: episode.id, title: episode.title, state: 'fetching', abort: new AbortController(), done: 0, of: 0, ...(isAuto ? { isAuto } : {}) };
        running = run(job, episode);
        onChange();
        void running.then(onIdle);
      } finally {
        isStarting = false;
      }
    },
    /** @param {string} id   Only when nobody asked for it */
    cancelAuto(id) {
      if (job?.id !== id || !job.isAuto || !ACTIVE.includes(job.state)) return;
      job.abort.abort();
      job.state = 'cancelled';
      onChange();
    },
    /** @param {string} [id] */
    cancel(id) {
      if (!job || (id !== undefined && job.id !== id) || !ACTIVE.includes(job.state)) return;
      job.abort.abort();
      job.state = 'cancelled';
      onChange();
    },
    /** For tests and for stopping: until the job has cleared up. */
    settled: () => running.then(() => written),
    async stop() {
      isStopping = true;
      job?.abort.abort();
      await running;
    },
  };
}
