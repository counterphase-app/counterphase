/**
 * Transcripts that were made on this computer: the part of the transcript cache that is kept on disk, one file an
 * episode. They can be made again, so they go after 30 days unless the person saved the episode or wrote a note or
 * highlight on it, and together they never take more than 20 MB. A file that goes is removed, so its room comes back.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export const TRANSCRIPTS_DIR = 'transcripts';
export const MAX_AGE_MS = 30 * 86_400_000;
/** An hour of talk is about 80 KB, so this is well over 200 hours. */
export const MAX_BYTES = 20 * 1000 ** 2;
const PURGE_EVERY_MS = 6 * 3600_000;
const ID = /^[\w-]{1,100}$/;

const revisionOf = (id, url, at) => createHash('sha256').update(JSON.stringify(['on-this-computer', id, url, at])).digest('hex');

/** Why an episode can't be transcribed, as the person reads it, or '' when it can. @param {any} item   From the person's door */
export function whyNotTranscribed(item, isPrivate) {
  if (!item || item.kind !== 'podcast' || item.sourceId) return 'That is not a podcast episode.';
  if (isPrivate) return 'This item is private, so no transcript is made for it.';
  if (item.media?.transcript) return 'The publisher has a transcript of this episode.';
  if (!item.media?.url?.startsWith('https:')) return 'This episode has no sound file that can be fetched safely.';
  return '';
}

/**
 * @param {{ dir: string, isHeld: (id: string) => boolean, onGone?: (ids: string[]) => void, now?: () => number, maxBytes?: number }} options
 */
export async function openMadeTranscripts({ dir, isHeld, onGone = () => {}, now = Date.now, maxBytes = MAX_BYTES }) {
  /** @type {Map<string, { url: string, at: number, bytes: number }>} */
  const index = new Map();
  const fileOf = (id) => path.join(dir, `${id}.json`);

  for (const name of await fs.readdir(dir).catch(() => [])) {
    const id = name.replace(/\.json$/, '');
    try {
      const text = await fs.readFile(path.join(dir, name), 'utf8');
      const { url, at, cues } = JSON.parse(text);
      if (!name.endsWith('.json') || !ID.test(id) || typeof url !== 'string' || !Number.isFinite(at) || !Array.isArray(cues)) throw new Error('Not one of these.');
      index.set(id, { url, at, bytes: Buffer.byteLength(text) });
    } catch {
      await fs.rm(path.join(dir, name), { recursive: true, force: true });
    }
  }

  async function remove(ids) {
    const gone = [...ids].filter((id) => index.delete(id));
    if (!gone.length) return;
    onGone(gone);
    await Promise.all(gone.map((id) => fs.rm(fileOf(id), { force: true })));
  }

  /** Old ones first, and then the oldest until the rest fits: those that the person did not keep before those they did. */
  async function purge() {
    const all = [...index].map(([id, one]) => ({ id, ...one, isHeld: isHeld(id) })).sort((a, b) => Number(a.isHeld) - Number(b.isHeld) || a.at - b.at);
    const old = all.filter((one) => !one.isHeld && now() - one.at > MAX_AGE_MS);
    let total = all.reduce((sum, { bytes }) => sum + bytes, 0) - old.reduce((sum, { bytes }) => sum + bytes, 0);
    const over = [];
    for (const one of all) {
      if (total <= maxBytes) break;
      if (old.includes(one)) continue;
      over.push(one);
      total -= one.bytes;
    }
    await remove([...old, ...over].map(({ id }) => id));
  }

  await purge();
  const timer = setInterval(() => void purge().catch(() => {}), PURGE_EVERY_MS);
  timer.unref();

  return {
    /** When it was made, and the revision the page asks with. Only when it is of the sound the episode has now. */
    about(id, url) {
      const one = index.get(id);
      return one && one.url === url ? { at: one.at, revision: revisionOf(id, url, one.at) } : null;
    },
    /** @returns {{ timeSec: number, endSec: number, text: string }[] | null} */
    read(id) {
      if (!index.has(id)) return null;
      try {
        return JSON.parse(readFileSync(fileOf(id), 'utf8')).cues;
      } catch {
        return null;
      }
    },
    async keep(id, url, cues) {
      if (!ID.test(id)) return;
      const at = now();
      const text = JSON.stringify({ url, at, cues });
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      await fs.writeFile(`${fileOf(id)}.part`, text, { mode: 0o600 });
      await fs.rename(`${fileOf(id)}.part`, fileOf(id));
      index.set(id, { url, at, bytes: Buffer.byteLength(text) });
      await purge();
    },
    remove,
    purge,
    clear: () => remove([...index.keys()]),
    size: () => [...index.values()].reduce((sum, { bytes }) => sum + bytes, 0),
    stop: () => clearInterval(timer),
  };
}
