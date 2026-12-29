/**
 * Pictures of items. Only this server asks a site for them, so no site learns who reads what and when.
 * They are kept in a folder with a limit. Nothing is fetched for a private item, and what was there goes when it becomes one.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { folderSize } from '../keep/space.mjs';

import { copyAtWidth } from './picture-copy.mjs';
import { isReported, whyOfError } from '../mail/pictures.mjs';
import { describePicture, pictureOfAnswer } from './picture-file.mjs';
import { isNetworkError } from '../../source-checks.mjs';

export const ACCEPT_PICTURES = 'image/avif,image/webp,image/jpeg,image/png,image/gif';
export const PICTURES_DIR = 'pictures';
export const SIZES = Object.freeze({ small: 260, large: 1440 });
const MAX_BYTES = 12 * 1024 * 1024;
/** What the page gets when no smaller copy could be made. */
const MAX_UNCOPIED = 3 * 1024 * 1024;
const MAX_FOLDER_BYTES = 200 * 1024 * 1024;
const MAX_AT_ONCE = 4;
const RETRY_AFTER_MS = 3600_000;
const MAX_FAILED = 2000;
const NAME_RE = /^((?:feed|src)-[0-9a-f]{24})-[0-9a-f]{12}-(?:small|large)\.(jpg|png|gif|webp|avif)$/;
const MIME = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' };

const YOUTUBE_PICTURE = /^(https:\/\/i\d?\.ytimg\.com\/vi\/[\w-]+\/)(?:hq|mq|sd|maxres)?default\.jpg(?:\?.*)?$/;

/**
 * Where to ask for a picture, best first. YouTube's feeds give a 4:3 picture with black bars in it. The same host has the
 * same picture in 16:9, but not in every size for every video, so the address from the feed stays the last one.
 */
export function pictureAddresses(address, size) {
  const [, folder] = YOUTUBE_PICTURE.exec(address) || [];
  if (!folder) return [address];
  const better = size === 'small' ? ['mqdefault.jpg'] : ['maxresdefault.jpg', 'sddefault.jpg'];
  return [...new Set([...better.map((name) => folder + name), address])];
}

/** @param {import('../../contract.mjs').ModuleContext} ctx @param {{ maxFolderBytes?: number, copy?: typeof copyAtWidth }} [options]   For tests */
export async function openPictures(ctx, { maxFolderBytes = MAX_FOLDER_BYTES, copy = copyAtWidth } = {}) {
  const dir = path.join(ctx.dataDir, PICTURES_DIR);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  /** @type {Map<string, number>} file name -> bytes. What was seen longest ago is first */
  const files = new Map();
  /** @type {Map<string, Promise<{ found: { name: string, bytes: Buffer } | null, needsConnection: boolean, why?: string }>>} */
  const working = new Map();
  /** @type {Map<string, { until: number, why?: string }>} */
  const failed = new Map();
  let running = 0;
  const waiting = [];

  const listed = await Promise.all((await fs.readdir(dir)).map(async (name) => ({ name, stat: await fs.stat(path.join(dir, name)).catch(() => null) })));
  for (const { name, stat } of listed.filter(({ stat }) => stat).sort((a, b) => a.stat.mtimeMs - b.stat.mtimeMs)) {
    if (NAME_RE.test(name) && ctx.store.hasItem(NAME_RE.exec(name)[1])) files.set(name, stat.size);
    else await fs.rm(path.join(dir, name), { recursive: true, force: true });
  }

  const isOpen = (id) => ctx.store.hasItem(id) && !ctx.store.privacy.isPrivate(id);

  async function drop(name) {
    files.delete(name);
    await fs.rm(path.join(dir, name), { force: true });
  }

  async function trim() {
    let total = [...files.values()].reduce((sum, bytes) => sum + bytes, 0);
    for (const [name, bytes] of [...files]) {
      if (total <= maxFolderBytes) return;
      total -= bytes;
      await drop(name);
    }
  }

  async function inTurn(work) {
    if (running >= MAX_AT_ONCE) await new Promise((resolve) => waiting.push(resolve));
    running += 1;
    try {
      return await work();
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  }

  /** Throws `why` for a picture that cannot be shown. Nothing at all when the item went meanwhile. */
  async function load(id, addresses, size, stem) {
    let answer = null;
    let file = null;
    let why;
    for (const address of addresses) {
      answer = await ctx.fetchFn(address, { headers: { Accept: ACCEPT_PICTURES }, maxBytes: MAX_BYTES });
      ({ file, why } = pictureOfAnswer(answer));
      if (file) break;
    }
    if (!file) throw { why };
    const isSmallEnough = file.width && file.width <= SIZES[size] * 1.2 && answer.body.length <= 400_000 && file.extension !== 'gif';
    const copied = isSmallEnough ? null : await copy(answer.body, file, Math.min(SIZES[size], file.width || SIZES[size]));
    const made = copied && describePicture(copied);
    const bytes = made ? copied : answer.body;
    if (!made && bytes.length > MAX_UNCOPIED) throw { why: 'large' };
    // It can have become private, or be gone, while it was on its way.
    if (!isOpen(id)) return null;
    const name = `${stem}.${(made || file).extension}`;
    files.set(name, bytes.length);
    await fs.writeFile(path.join(dir, name), bytes, { mode: 0o600 });
    if (!isOpen(id)) {
      await drop(name);
      return null;
    }
    await trim();
    return { name, bytes };
  }

  async function read(name) {
    try {
      const bytes = await fs.readFile(path.join(dir, name));
      // Last in the list: used most recently. Unless it was dropped meanwhile.
      if (!files.delete(name)) return null;
      files.set(name, bytes.length);
      void fs.utimes(path.join(dir, name), new Date(), new Date()).catch(() => {});
      return { name, bytes };
    } catch {
      files.delete(name);
      return null;
    }
  }

  const asData = (found) => (found ? `data:${MIME[path.extname(found.name).slice(1)]};base64,${found.bytes.toString('base64')}` : null);

  return {
    /**
     * @param {string} id   Of the item it belongs to
     * @param {string | undefined} address
     * @param {'small' | 'large'} size
     * @param {{ cachedOnly?: boolean }} [options]
     */
    async getWithStatus(id, address, size, { cachedOnly = false } = {}) {
      if (!address || !isOpen(id)) return { picture: null, needsConnection: false };
      const none = ({ needsConnection = false, why }) => ({ picture: null, needsConnection, ...(isReported(why) ? { reason: why } : {}) });
      const addresses = pictureAddresses(address, size);
      // Named after the best address, so a poorer copy kept earlier is not used again.
      const stem = `${id}-${crypto.createHash('sha256').update(addresses[0]).digest('hex').slice(0, 12)}-${size}`;
      const kept = Object.keys(MIME).map((extension) => `${stem}.${extension}`).find((name) => files.has(name));
      if (kept) {
        const found = await read(kept);
        if (found) return { picture: asData(found), needsConnection: false };
      }
      const before = failed.get(stem);
      if (cachedOnly || before?.until > ctx.now()) return none({ why: before?.why });
      if (!working.has(stem)) {
        working.set(stem, inTurn(() => load(id, addresses, size, stem))
          .then((found) => ({ found, needsConnection: false }), (err) => ({ found: null, needsConnection: isNetworkError(err), why: err?.why || whyOfError(err) }))
          .then((outcome) => {
            working.delete(stem);
            // Do not cache transient network/offline failures for an hour so pictures load once back online.
            if (!outcome.found && !outcome.needsConnection) {
              if (failed.size >= MAX_FAILED) failed.delete(failed.keys().next().value);
              failed.set(stem, { until: ctx.now() + RETRY_AFTER_MS, why: outcome.why });
            }
            return outcome;
          }));
      }
      const outcome = await working.get(stem);
      return outcome.found ? { picture: asData(outcome.found), needsConnection: false } : none(outcome);
    },

    async get(id, address, size) {
      return (await this.getWithStatus(id, address, size)).picture;
    },

    /** Everything of these items goes. @param {string[]} ids */
    async forget(ids) {
      const gone = new Set(ids);
      for (const name of [...files.keys()]) if (gone.has(NAME_RE.exec(name)[1])) await drop(name);
    },
    /** Bytes currently stored in the on-disk picture cache folder. */
    size: () => folderSize(dir),
    /** Clear all cached picture files; items and saved text stay untouched. */
    async clear() {
      files.clear();
      failed.clear();
      const names = await fs.readdir(dir).catch(() => []);
      for (const name of names) await fs.rm(path.join(dir, name), { recursive: true, force: true }).catch(() => {});
    },
  };
}
