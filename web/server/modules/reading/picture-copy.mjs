/**
 * Smaller copies with `sips`, which is part of macOS. Elsewhere there are none and the page gets the picture as it came.
 * The picture is from outside, so the program runs without a network, can't read the person's files, and can only write
 * in its own empty folder and to the passing files that it makes itself.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const SIPS = '/usr/bin/sips';
const SANDBOX = '/usr/bin/sandbox-exec';
const TIMEOUT_MS = 12_000;

const quoted = (text) => `"${text.replace(/["\\]/g, '\\$&')}"`;
const profile = (dir) => `(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath ${quoted(dir)}) (regex #"^/private/var/folders/[^/]+/[^/]+/T/[.]?[0-9A-F]+-[0-9A-F]+-[0-9A-F]+-[0-9A-F]+-[0-9A-F]+(-[A-Za-z0-9]+)?$") (literal "/dev/null"))(deny file-read* (subpath ${quoted(os.homedir())}))`;

let isThere = null;
export function canCopy() {
  isThere ??= process.platform === 'darwin' ? Promise.all([fs.access(SIPS), fs.access(SANDBOX)]).then(() => true, () => false) : Promise.resolve(false);
  return isThere;
}

/**
 * @param {Buffer} bytes
 * @param {{ extension: string, hasAlpha: boolean }} file
 * @param {number} width
 * @returns {Promise<Buffer | null>}   JPEG, or PNG for a picture that one can see through
 */
export async function copyAtWidth(bytes, { extension, hasAlpha }, width) {
  if (!(await canCopy())) return null;
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-picture-')));
  try {
    const from = path.join(dir, `in.${extension}`);
    const to = path.join(dir, hasAlpha ? 'out.png' : 'out.jpg');
    await fs.writeFile(from, bytes, { mode: 0o600 });
    const format = hasAlpha ? ['-s', 'format', 'png'] : ['-s', 'format', 'jpeg', '-s', 'formatOptions', '78'];
    await new Promise((resolve, reject) => {
      execFile(SANDBOX, ['-p', profile(dir), SIPS, ...format, '--resampleWidth', String(width), from, '--out', to], { timeout: TIMEOUT_MS, killSignal: 'SIGKILL', env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir } }, (err) => (err ? reject(err) : resolve(undefined)));
    });
    return await fs.readFile(to);
  } catch {
    return null;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
