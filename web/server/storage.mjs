/**
 * Per-user data directory and small atomic JSON files.
 *
 * The files are for setup and settings. What the person reads and writes is in the database, see database.mjs.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CLOSED_OFF, CounterphaseError, isRefused } from './errors.mjs';

export const DATA_DIR_ENV = 'COUNTERPHASE_DATA_DIR';

/**
 * Separate from the Mac app's own support folder, so neither can overwrite the other.
 *
 * @param {{ env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, home?: string }} [options]
 */
export function resolveDataDir({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (env[DATA_DIR_ENV]) return path.resolve(env[DATA_DIR_ENV]);
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Counterphase Server');
  if (platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Counterphase Server');
  }
  const xdg = env.XDG_DATA_HOME;
  return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(home, '.local', 'share'), 'counterphase-server');
}

export async function ensureDataDir(dataDir) {
  try {
    await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
    await fs.access(dataDir, fs.constants.W_OK);
  } catch (err) {
    throw new CounterphaseError(`Counterphase ${isRefused(err) ? 'may not write in' : 'could not make'} its data folder: ${dataDir}\n${isRefused(err) ? CLOSED_OFF : `Reason: ${err.code}`}`, 'storage_write');
  }
}

/**
 * One JSON document, written by temp file + fsync + rename, so a crash leaves the old or the new
 * version and never half a file. Writes are serialised per instance.
 */
export class JsonFile {
  /**
   * @param {string} filePath
   * @param {{ validate?: (value: any) => boolean, now?: () => number }} [options]
   */
  constructor(filePath, { validate = () => true, now = Date.now } = {}) {
    this.filePath = filePath;
    this.validate = validate;
    this.now = now;
    this.queue = Promise.resolve();
  }

  /**
   * Returns null when the file does not exist. An unreadable document is moved aside, never overwritten.
   * @returns {Promise<any>}
   */
  async read() {
    let text;
    try {
      text = await fs.readFile(this.filePath, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw new CounterphaseError(`Could not read ${path.basename(this.filePath)} (${err.code}).`, 'storage_read');
    }
    try {
      const value = JSON.parse(text);
      if (value && typeof value === 'object' && this.validate(value)) return value;
    } catch {
      // Fall through to the quarantine below.
    }
    this.quarantinedTo = `${this.filePath}.unreadable-${this.now()}`;
    await fs.rename(this.filePath, this.quarantinedTo);
    return null;
  }

  /** @param {unknown} value */
  write(value) {
    const text = `${JSON.stringify(value)}\n`;
    const run = this.queue.then(() => writeAtomic(this.filePath, text));
    this.queue = run.catch(() => {});
    return run;
  }
}

async function writeAtomic(filePath, text) {
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    const handle = await fs.open(tmp, 'wx', 0o600);
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameWithRetry(tmp, filePath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw new CounterphaseError(
      `Could not save ${path.basename(filePath)} (${err.code || 'write error'}). Check disk space and permissions.`,
      'storage_write',
    );
  }
}

// On Windows a virus scanner can hold the target open for a moment.
async function renameWithRetry(from, to, attempts = 5) {
  for (let i = 1; ; i += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (err) {
      if (i >= attempts || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 20 * i));
    }
  }
}
