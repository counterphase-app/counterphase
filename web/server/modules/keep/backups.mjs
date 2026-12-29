/**
 * A compressed copy of everything for each day, the 7 newest, and 1 from before a restore. They are in `backups/daily/`.
 * The installer makes its own before each update (keeping 2), in `backups/`. This only lists those.
 *
 * A copy has no password, key or token: what gives access is not copied at all. See `isCopied`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { compressFile, DATABASE_FILE, DATABASE_GZ_FILE, hasBackupDatabase } from '../../database.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { JsonFile } from '../../storage.mjs';
import { folderSize } from './space.mjs';

export const KEPT_DAILY = 7;
/** Kept as a way back from the last restore. */
export const KEPT_BEFORE_RESTORE = 1;
const NAME_RE = /^(\d{13})-(daily|restore)$/;
const UPDATE_RE = /^(\d{13})-before-(\d[\w.+-]{0,40})$/;
const PART = '.part';
/** A backup must never be what fills the disk (keep at least 512 MB or 2x DB size free). */
export const MIN_FREE_BYTES = 512 * 1024 * 1024;

/**
 * Settings that are copied. Not: accounts, the iPhone and this feature's own switch, which stay as they are now, and what is
 * trending, which is about the last days and is made again. Their names
 * are here once more by what they are, so that a key in a new file is not copied either. What ends in `.key` is never copied and
 * never put back: the key of the iPhone, the keys of agents, and which agents the person approved or removed.
 * @param {string} name   In `modules`
 */
export const isCopied = (name) => /^[a-z][a-z-]*\.json$/.test(name) && !['mail.json', 'mail-preferences.json', 'phone.json', 'keep.json', 'trending.json', 'social-actions.json'].includes(name);

/** The date where the person is, so that a day of 23 or 25 hours is one day. @param {number} time */
export const dayOf = (time) => {
  const date = new Date(time);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
};

/** @typedef {{ id: string, at: number, kind: 'daily' | 'restore' | 'update', version?: string, dir: string }} Backup */

/**
 * @param {{ dataDir: string, store: { copyTo: (file: string) => Promise<void> }, now?: () => number,
 *   freeBytes?: (dir: string) => Promise<number> }} options
 */
export async function openBackups({ dataDir, store, now = Date.now, freeBytes = async (dir) => fs.statfs(dir).then(({ bavail, bsize }) => bavail * bsize) }) {
  const updates = path.join(dataDir, 'backups');
  const root = path.join(updates, 'daily');
  const file = new JsonFile(path.join(dataDir, 'modules', 'keep.json'), { now });
  let isOn = (await file.read())?.backups !== false;
  /** @type {{ at: number, isFull: boolean } | null} */
  let problem = null;
  let queue = Promise.resolve();

  /** @returns {Promise<Backup[]>} Newest first */
  async function list() {
    const names = async (dir) => (await fs.readdir(dir).catch(() => []));
    const own = (await names(root)).flatMap((name) => {
      const [, at, kind] = NAME_RE.exec(name) || [];
      return at ? [{ id: name, at: Number(at), kind: /** @type {'daily' | 'restore'} */ (kind), dir: path.join(root, name) }] : [];
    });
    const before = (await names(updates)).flatMap((name) => {
      const [, at, version] = UPDATE_RE.exec(name) || [];
      return at ? [{ id: name, at: Number(at), kind: /** @type {const} */ ('update'), version, dir: path.join(updates, name) }] : [];
    });
    // An update from before there was a database has nothing to go back to.
    const hasData = await Promise.all(before.map(({ dir }) => hasBackupDatabase(dir)));
    return [...own, ...before.filter((_, i) => hasData[i])].sort((a, b) => b.at - a.at);
  }

  async function requiredFreeBytes() {
    const { size } = await fs.stat(path.join(dataDir, DATABASE_FILE)).catch(() => ({ size: 0 }));
    const attachSize = await folderSize(path.join(dataDir, 'attachments'));
    return Math.max(MIN_FREE_BYTES, size * 2) + attachSize;
  }

  /** The folder gets its name when everything is in it. Until then the older ones stay. @param {'daily' | 'restore'} kind @param {string} [needed]   One that must stay now */
  async function make(kind, needed = '') {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const part = path.join(root, PART);
    await fs.rm(part, { recursive: true, force: true });
    const at = now();
    try {
      await fs.stat(path.join(dataDir, DATABASE_FILE));
      if ((await freeBytes(root)) < (await requiredFreeBytes())) throw Object.assign(new Error('No room'), { code: 'ENOSPC' });
      await fs.mkdir(path.join(part, 'modules'), { recursive: true, mode: 0o700 });
      const rawDb = path.join(part, DATABASE_FILE);
      await store.copyTo(rawDb);
      await compressFile(rawDb, path.join(part, DATABASE_GZ_FILE));
      await fs.rm(rawDb, { force: true });
      await copySettings(dataDir, part);
      await copyAttachments(dataDir, part);
      await fs.rename(part, path.join(root, `${String(at).padStart(13, '0')}-${kind}`));
      problem = null;
    } catch (err) {
      problem = { at, isFull: isFull(err) };
      throw new CounterphaseError(`${problem.isFull ? 'There is no room for a backup. Free some space on this computer.' : 'The backup could not be made. Check disk space and permissions.'} Your earlier backups are still there.`, 'storage_write');
    } finally {
      await fs.rm(part, { recursive: true, force: true }).catch(() => {});
    }
    const kept = kind === 'daily' ? KEPT_DAILY : KEPT_BEFORE_RESTORE;
    // The new one stays, also when the clock was ahead and the others seem newer.
    const older = (await list()).filter((one) => one.kind === kind && one.at !== at && one.id !== needed);
    for (const { dir } of older.slice(kept - 1)) await fs.rm(dir, { recursive: true, force: true });
  }

  function inTurn(work) {
    const run = queue.then(work);
    queue = run.catch(() => {});
    return run;
  }

  return {
    list,
    /** Today's, when there is none yet. @returns {Promise<boolean>} Whether one was made */
    daily: () => inTurn(async () => {
      const today = dayOf(now());
      if (!isOn || (await list()).some(({ kind, at }) => kind === 'daily' && dayOf(at) === today)) return false;
      await make('daily');
      return true;
    }),
    /** @param {string} id   What is going to be restored */
    beforeRestore: (id) => inTurn(() => make('restore', id)),
    /** @param {string} id @returns {Promise<Backup>} */
    async find(id) {
      const found = (await list()).find((one) => one.id === id);
      if (!found) throw new CounterphaseError('That backup is no longer there.', 'not_found');
      return found;
    },
    /** @param {boolean} next */
    async setOn(next) {
      await fs.mkdir(path.dirname(file.filePath), { recursive: true, mode: 0o700 });
      await file.write({ backups: next });
      isOn = next;
    },
    /** For the page. */
    async describe() {
      const backups = await Promise.all((await list()).map(async ({ dir, ...backup }) => ({ ...backup, bytes: await folderSize(dir) })));
      const free = await freeBytes(dataDir).catch(() => Infinity);
      const lowDisk = Boolean(problem?.isFull || free < (await requiredFreeBytes()));
      return { on: isOn, kept: KEPT_DAILY, backups, lowDisk, ...(problem ? { problem } : {}) };
    },
    flush: () => queue,
  };
}

/** SQLite says this with a number of its own. */
const isFull = (err) => ['ENOSPC', 'EDQUOT'].includes(err.code) || (Number(err.errcode) & 0xff) === 13;

/** What the person chose, apart from what is in the database. @param {string} from @param {string} to */
export async function copySettings(from, to) {
  const copy = (name) => fs.copyFile(path.join(from, name), path.join(to, name)).then(() => fs.chmod(path.join(to, name), 0o600)).catch((err) => {
    if (err.code !== 'ENOENT') throw err;
  });
  await copy('config.json');
  await fs.mkdir(path.join(to, 'modules'), { recursive: true, mode: 0o700 });
  for (const name of (await fs.readdir(path.join(from, 'modules')).catch(() => [])).filter(isCopied)) await copy(path.join('modules', name));
}

/** Draft attachments kept on disk. @param {string} from @param {string} to */
export async function copyAttachments(from, to) {
  const srcDir = path.join(from, 'attachments');
  const names = (await fs.readdir(srcDir).catch(() => [])).filter((name) => /^att-[0-9a-f]{24}$/.test(name));
  if (!names.length) return;
  const dstDir = path.join(to, 'attachments');
  await fs.mkdir(dstDir, { recursive: true, mode: 0o700 });
  for (const name of names) {
    await fs.copyFile(path.join(srcDir, name), path.join(dstDir, name));
    await fs.chmod(path.join(dstDir, name), 0o600);
  }
}
