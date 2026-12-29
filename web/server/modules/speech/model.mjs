/** The speech model on this computer: whether it is there, fetching it once, and removing it. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

import { CounterphaseError } from '../../errors.mjs';
import { downloadTo } from '../../safe-download.mjs';
import { folderSize } from '../keep/space.mjs';
import { FOLDER, partsFor } from './catalogue.mjs';

export const SPEECH_DIR = 'speech';
/** While it listens it takes about 2 GB. */
const MIN_MEMORY = 4 * 1024 ** 3;
const SPARE_ROOM = 300 * 1024 ** 2;
const READY = 'ready.json';

/** The named files of an npm archive, which is a plain tar with short names. */
export function unpack(tar, names) {
  const found = new Map();
  for (let at = 0; at + 512 <= tar.length && tar[at];) {
    const text = (from, length) => tar.toString('latin1', at + from, at + from + length).split('\0')[0].trim();
    const size = Number.parseInt(text(124, 12), 8) || 0;
    const name = text(0, 100).replace(/^package\//, '');
    if (names.includes(name) && ['0', ''].includes(text(156, 1))) found.set(name, tar.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  if (found.size !== names.length) throw new CounterphaseError('What came in is not complete.', 'bad_response');
  return found;
}

/**
 * @param {{ dataDir: string, onChange: () => void, parts?: ReturnType<typeof partsFor>, memory?: number, download?: typeof downloadTo }} options   The last three are for tests
 */
export async function openModel({ dataDir, onChange, parts = partsFor(), memory = os.totalmem(), download = downloadTo }) {
  const home = path.join(dataDir, SPEECH_DIR);
  const dir = path.join(home, FOLDER);
  const files = parts ? [parts.program, ...parts.model] : [];
  const bytes = files.reduce((total, { size }) => total + size, 0);
  const isReady = () => fs.access(path.join(dir, READY)).then(() => true, () => false);

  /** @type {{ state: 'unsupported' | 'missing' | 'fetching' | 'ready', problem?: string }} */
  let now = { state: 'missing' };
  if (!parts) now = { state: 'unsupported', problem: 'Dictation is unavailable on this computer.' };
  else if (memory < MIN_MEMORY) now = { state: 'unsupported', problem: 'Dictation needs a computer with at least 4 GB of memory.' };
  else if (await isReady()) now = { state: 'ready' };

  let done = 0;
  /** @type {AbortController | null} */
  let stop = null;
  let work = Promise.resolve();
  const set = (next) => {
    now = next;
    onChange();
  };

  async function fetchAll(signal) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const here = await folderSize(dir);
    const disk = await fs.statfs(dir);
    if (disk.bavail * disk.bsize < bytes - here + SPARE_ROOM) throw new CounterphaseError('There is not enough room on this disk.', 'storage_write');
    let before = 0;
    for (const part of files) {
      const file = path.join(dir, part.name);
      const has = await fs.stat(file).then(({ size }) => size === part.size, () => false);
      if (!has) await download(part, file, { signal, onProgress: (count) => void (done = before + count) });
      before += part.size;
      done = before;
    }
    const archive = await promisify(gunzip)(await fs.readFile(path.join(dir, parts.program.name)));
    for (const [name, content] of unpack(archive, parts.program.holds)) await fs.writeFile(path.join(dir, name), content, { mode: 0o700 });
    if (signal.aborted) throw new CounterphaseError('Stopped.', 'cancelled');
    await fs.writeFile(path.join(dir, READY), '{}\n', { mode: 0o600 });
    // Of an earlier version.
    for (const name of await fs.readdir(home)) if (name !== FOLDER) await fs.rm(path.join(home, name), { recursive: true, force: true });
  }

  return {
    dir,
    describe: () => ({ ...now, bytes, ...(now.state === 'fetching' ? { done } : {}) }),
    isReady: () => now.state === 'ready',
    size: () => folderSize(home),
    /** Answers at once. How it goes is in `describe`. */
    fetch() {
      if (now.state !== 'missing') return;
      done = 0;
      stop = new AbortController();
      const { signal } = stop;
      set({ state: 'fetching' });
      work = fetchAll(signal).then(
        () => set({ state: 'ready' }),
        (err) => set({ state: 'missing', ...(signal.aborted ? {} : { problem: err instanceof CounterphaseError ? err.message : err.code === 'ENOSPC' ? 'There is not enough room on this disk.' : 'It could not be saved on this computer.' }) }),
      );
    },
    /** What is here already is kept, so that fetching goes on from there. */
    async stop() {
      stop?.abort();
      await work;
    },
    async remove() {
      stop?.abort();
      await work;
      await fs.rm(home, { recursive: true, force: true });
      if (now.state !== 'unsupported') set({ state: 'missing' });
    },
  };
}
