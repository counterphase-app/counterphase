/**
 * An agent's own copy of its key: one file for each installation, readable only by the person. The agent's program never
 * sees it. Only `counterphase mcp` and `counterphase tool` read it, and send it to the server of this computer.
 *
 * It is in `modules/` and ends in `.key`, because no version copies, restores or exports such a file, and “delete
 * everything” takes it along.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { keyFileOf } from './programs.mjs';

const FORMAT = 'counterphase-agent-key-1';
export const KEY_RE = /^[\w-]{43}$/;

async function read(file) {
  const value = JSON.parse(await fs.readFile(file, 'utf8'));
  if (value?.format !== FORMAT || !KEY_RE.test(value.key)) throw new SyntaxError('No key');
  // A copy made by hand can have other rights.
  if (process.platform !== 'win32' && (await fs.stat(file)).mode & 0o077) await fs.chmod(file, 0o600);
  return value.key;
}

/** The file is whole from the first moment, and of two that start at once the first one counts. */
async function make(file) {
  const part = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    await fs.writeFile(part, `${JSON.stringify({ format: FORMAT, key: crypto.randomBytes(32).toString('base64url') })}\n`, { flag: 'wx', mode: 0o600 });
    await fs.link(part, file);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  } finally {
    await fs.rm(part, { force: true });
  }
}

/**
 * @param {{ dataDir: string, who: { program: string, place: string } }} options
 * @returns {Promise<string | null>} Null when this program may not write here. It then goes on as an agent without a name
 */
export async function ownKey({ dataDir, who }) {
  const file = path.join(dataDir, 'modules', keyFileOf(who));
  try {
    try {
      return await read(file);
    } catch (err) {
      if (err instanceof SyntaxError) await fs.rm(file, { force: true });
      else if (err.code !== 'ENOENT') throw err;
    }
    await make(file);
    return await read(file);
  } catch {
    return null;
  }
}

/** For a key that turned out to be of another agent. */
export const dropKey = ({ dataDir, who }) => fs.rm(path.join(dataDir, 'modules', keyFileOf(who)), { force: true }).catch(() => {});
