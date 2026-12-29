/**
 * An episode's sound as 16 kHz, one channel, in a WAV file. No decoder comes with Counterphase: a Mac has `afconvert`,
 * elsewhere it is `ffmpeg`. The file is from a publisher, so its format is read from its first bytes and the decoder is
 * told that one, and on a Mac it runs without network and writes only in the working folder.
 */
import { spawn } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CounterphaseError } from '../../errors.mjs';

const AFCONVERT = '/usr/bin/afconvert';
const SANDBOX = '/usr/bin/sandbox-exec';
/** Also when the server runs as a service with a short PATH. */
const USUAL = ['/usr/local/bin', '/usr/bin', '/opt/homebrew/bin'];
const LOOK_EVERY_MS = 250;
/** By our name of the format, the name that ffmpeg gives it. */
const DEMUXERS = { mp3: 'mp3', m4a: 'mov', aac: 'aac', ogg: 'ogg', flac: 'flac', wav: 'wav' };

const unreadable = () => new CounterphaseError('The sound of this episode could not be read.', 'bad_response');

/** @param {Buffer} head   The first bytes, at least 16 @returns {keyof typeof DEMUXERS | null} */
export function formatOf(head) {
  const text = (from, to) => head.toString('latin1', from, to);
  if (text(4, 8) === 'ftyp') return 'm4a';
  if (text(0, 4) === 'OggS') return 'ogg';
  if (text(0, 4) === 'fLaC') return 'flac';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WAVE') return 'wav';
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0) return 'aac';
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0 && (head[1] & 0x06)) return 'mp3';
  return null;
}

/** The format of a file, also behind the tag that many MP3 files start with. @param {string} file */
export async function formatOfFile(file) {
  const handle = await fs.open(file, 'r');
  try {
    const head = Buffer.alloc(16);
    await handle.read(head, 0, 16, 0);
    if (head.toString('latin1', 0, 3) !== 'ID3') return formatOf(head);
    const length = 10 + head.subarray(6, 10).reduce((sum, byte) => sum * 128 + (byte & 0x7f), 0);
    const next = Buffer.alloc(16);
    await handle.read(next, 0, 16, length);
    return formatOf(next) || 'mp3';
  } finally {
    await handle.close();
  }
}

/** @returns {Promise<{ name: 'afconvert' | 'ffmpeg', path: string } | null>} */
export async function findDecoder({ platform = process.platform, env = process.env, can = (file) => fs.access(file, constants.X_OK).then(() => true, () => false) } = {}) {
  if (platform === 'darwin' && await can(AFCONVERT)) return { name: 'afconvert', path: AFCONVERT };
  for (const dir of [...String(env.PATH || '').split(path.delimiter).filter((one) => path.isAbsolute(one)), ...USUAL]) {
    const file = path.join(dir, 'ffmpeg');
    if (await can(file)) return { name: 'ffmpeg', path: file };
  }
  return null;
}

/** What to run. @param {{ name: string, path: string }} decoder */
export function commandOf(decoder, { input, format, output, seconds, work }) {
  if (decoder.name === 'ffmpeg') {
    return [decoder.path, '-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-f', DEMUXERS[format], '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-t', String(seconds), '-f', 'wav', '-y', output];
  }
  const command = [decoder.path, '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', input, output];
  if (!existsSync(SANDBOX) || /["\\]/.test(work)) return command;
  return [SANDBOX, '-p', `(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath "${work}") (literal "/dev/null"))`, ...command];
}

/**
 * @param {{ name: string, path: string }} decoder
 * @param {{ input: string, format: string, output: string, seconds: number, signal: AbortSignal }} what   `seconds` is the longest that is read
 */
export async function decodeAudio(decoder, { input, format, output, seconds, signal }) {
  signal.throwIfAborted();
  const work = await fs.realpath(path.dirname(output));
  const [program, ...args] = commandOf(decoder, { input: path.join(work, path.basename(input)), format, output: path.join(work, path.basename(output)), seconds: seconds + 1, work });
  const child = spawn(program, args, { stdio: 'ignore', windowsHide: true, env: { PATH: process.env.PATH, TMPDIR: work }, cwd: work });
  try {
    os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW);
  } catch {
    // It then runs like anything else.
  }
  const limit = (seconds + 1) * 32_000 + 64 * 1024;
  let isTooLong = false;
  const stop = () => child.kill('SIGKILL');
  signal.addEventListener('abort', stop);
  const look = setInterval(() => void fs.stat(output).then(({ size }) => {
    if (size <= limit) return;
    isTooLong = true;
    stop();
  }, () => {}), LOOK_EVERY_MS);
  try {
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    }).catch(() => -1);
    signal.throwIfAborted();
    if (isTooLong || await fs.stat(output).then(({ size }) => size > limit, () => false)) throw new CounterphaseError('This episode is too long to transcribe.', 'too_large');
    if (code !== 0) throw unreadable();
  } finally {
    clearInterval(look);
    signal.removeEventListener('abort', stop);
  }
}

/** Where the sound is in a WAV file. @param {import('node:fs/promises').FileHandle} handle */
export async function soundIn(handle) {
  const { size } = await handle.stat();
  const head = Buffer.alloc(8);
  for (let at = 12; at + 8 <= size;) {
    await handle.read(head, 0, 8, at);
    const length = head.readUInt32LE(4);
    if (head.toString('latin1', 0, 4) === 'data') return { start: at + 8, samples: Math.floor(Math.min(length || size, size - at - 8) / 2) };
    at += 8 + length + (length & 1);
  }
  throw unreadable();
}
