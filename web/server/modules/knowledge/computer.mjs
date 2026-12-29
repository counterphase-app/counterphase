/**
 * Which computer the server runs on, so that the notes folder is kept for each computer: a copied profile carries paths
 * that are not there. The id is a short hash of the system's own machine id, so it names no person, and it stays on this
 * computer: it is only ever a key in the profile's own file, never sent and never shown.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

async function machineId(platform) {
  if (platform === 'darwin') {
    const { stdout } = await run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { timeout: 5000 });
    return /"IOPlatformUUID" = "([^"]+)"/.exec(stdout)?.[1] || '';
  }
  for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
    const text = await fs.readFile(file, 'utf8').catch(() => '');
    if (text.trim()) return text.trim();
  }
  return '';
}

/** Where a system has no machine id: a random one, kept outside the profile so that a copy of the profile leaves it here. */
async function keptId(home) {
  const file = path.join(home, '.config', 'counterphase', 'computer-id');
  const read = async () => (await fs.readFile(file, 'utf8').catch(() => '')).trim();
  const found = await read();
  if (found) return found;
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.writeFile(file, `${crypto.randomUUID()}\n`, { flag: 'wx', mode: 0o600 }).catch(() => {});
  return read();
}

export async function readComputerId({ platform = process.platform, home = os.homedir() } = {}) {
  const raw = (await machineId(platform).catch(() => '')) || (await keptId(home));
  return crypto.createHash('sha256').update(`counterphase-notes-folder:${raw}`).digest('hex').slice(0, 16);
}

let known = null;
export const computerId = () => (known ||= readComputerId().catch((err) => {
  known = null;
  throw err;
}));
