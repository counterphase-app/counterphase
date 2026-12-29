import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

export const MANIFEST_NAME = 'manifest.json';
export const SIGNATURE_NAME = 'manifest.json.sig';
export const MANIFEST_FORMAT = 'counterphase-release-1';
export const CONTENTS_NAME = 'release.json';
export const PLATFORMS = Object.freeze(['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64']);
const SIGNING_PREFIX = 'counterphase release manifest v1\n';
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_ARCHIVE_BYTES = 300 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024;
const CONF_FILE = fileURLToPath(new URL('../release.conf', import.meta.url));

/** Wraps prose lines to at most `width` characters without ever splitting or truncating a literal path, URL or command line. */
export function wrap72(text, width = 72) {
  return String(text).split('\n').map((line) => {
    if (line.length <= width) return line;
    if (/^\s*(?:\/|[A-Za-z]:\\|"|https?:\/\/|sh |ssh |powershell )/.test(line)) return line;
    const indent = line.match(/^( +)/)?.[1] || '';
    const words = line.slice(indent.length).split(' ');
    const out = [];
    let current = indent;
    for (const word of words) {
      if (current === indent) current = indent + word;
      else if (current.length + 1 + word.length <= width) current += ` ${word}`;
      else {
        out.push(current);
        current = indent + word;
      }
    }
    if (current !== indent || out.length === 0) out.push(current);
    return out.join('\n');
  }).join('\n');
}

/** Keeps a path/command on the same line when short, or on its own unbroken indented line when long. */
export function withLiteralLine(lead, value, tail = '') {
  const inline = tail ? `${lead} ${value} ${tail}` : `${lead} ${value}`;
  if (inline.length <= 72 && !value.includes('\n')) return inline;
  const head = wrap72(lead.endsWith(':') ? lead : `${lead}:`);
  return tail ? `${head}\n  ${value}\n${wrap72(tail)}` : `${head}\n  ${value}`;
}

/** Safe to show; `code` is stable for tests. */
export class ReleaseError extends Error {
  constructor(message, code) {
    super(wrap72(message));
    this.name = 'ReleaseError';
    this.code = code;
  }
}

export async function readReleaseConf(file = CONF_FILE) {
  const conf = {};
  for (const line of (await fs.readFile(file, 'utf8')).split('\n')) {
    const match = line.match(/^([A-Za-z0-9_]+)=(.*)$/);
    if (match) conf[match[1]] = match[2].trim();
  }
  return conf;
}

/** The official address and keys, or a test source on this computer with its own key, so it cannot redirect a real install. */
export async function resolveReleaseSource({ testSource, testKey, confFile } = {}) {
  const conf = await readReleaseConf(confFile);
  if (conf.MIN_VERSION && !isVersion(conf.MIN_VERSION)) {
    throw new ReleaseError('Counterphase couldn’t read the plugin’s release settings. Reinstall the plugin.', 'bad_min_version');
  }
  const minVersion = conf.MIN_VERSION || null;
  if (testSource || testKey) {
    const url = testSource && URL.canParse(testSource) ? new URL(testSource) : null;
    if (!url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !testKey) {
      throw new ReleaseError('A test source needs an address that starts with http://127.0.0.1 and a public key file.', 'bad_test_source');
    }
    const key = crypto.createPublicKey(await fs.readFile(testKey, 'utf8'));
    return { baseUrl: withSlash(url.href), keys: [key], isTest: true, minVersion };
  }
  if (!conf.RELEASE_URL || !conf.RELEASE_PUBLIC_KEYS) {
    throw new ReleaseError('Counterphase has no official download address yet, so nothing was downloaded or installed.', 'no_official_address');
  }
  if (!URL.canParse(conf.RELEASE_URL) || new URL(conf.RELEASE_URL).protocol !== 'https:') {
    throw new ReleaseError('The official download address must use https.', 'bad_official_address');
  }
  const keys = conf.RELEASE_PUBLIC_KEYS.split(',').map((text) => crypto.createPublicKey({ key: Buffer.from(text.trim(), 'base64'), format: 'der', type: 'spki' }));
  return { baseUrl: withSlash(conf.RELEASE_URL), keys, isTest: false, minVersion };
}

const withSlash = (url) => (url.endsWith('/') ? url : `${url}/`);

export function signManifest(bytes, privateKey) {
  return crypto.sign(null, Buffer.concat([Buffer.from(SIGNING_PREFIX), bytes]), privateKey).toString('base64');
}

export const belowFloorMessage = (offered, floor) => wrap72(`This download offers Counterphase ${offered}, but this plugin only accepts ${floor} or newer. Nothing was changed. If this keeps happening, report it on GitHub.`);

/** Nothing in the manifest is read before its signature is checked. */
export function openManifest(bytes, signature, keys, { minVersion } = {}) {
  const signed = Buffer.concat([Buffer.from(SIGNING_PREFIX), bytes]);
  const raw = Buffer.from(String(signature).trim(), 'base64');
  const isSigned = raw.length === 64 && keys.some((key) => key.asymmetricKeyType === 'ed25519' && crypto.verify(null, signed, key, raw));
  if (!isSigned) throw new ReleaseError('The release is not signed by Counterphase. Nothing was installed.', 'bad_signature');
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (manifest.format !== MANIFEST_FORMAT || !isVersion(manifest.version) || !manifest.platforms) {
    throw new ReleaseError('This release needs a newer installer. Update the Counterphase plugin first.', 'unknown_format');
  }
  if (manifest.notes !== undefined && typeof manifest.notes !== 'string') {
    throw new ReleaseError('This release description is not valid. Nothing was installed.', 'unknown_format');
  }
  if (manifest.notesUrl !== undefined && typeof manifest.notesUrl !== 'string') {
    throw new ReleaseError('This release description is not valid. Nothing was installed.', 'unknown_format');
  }
  if (minVersion && compareVersions(manifest.version, minVersion) < 0) {
    throw new ReleaseError(belowFloorMessage(manifest.version, minVersion), 'below_floor');
  }
  return manifest;
}

export const isVersion = (text) => typeof text === 'string' && /^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(text);

export function compareVersions(a, b) {
  const [left, right] = [a, b].map((text) => text.split('.').map(Number));
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

export function currentPlatform() {
  let { arch } = process;
  if (process.platform === 'darwin' && arch === 'x64') {
    // An Intel Node can run on an Apple chip. Install the native build there.
    try {
      if (execFileSync('/usr/sbin/sysctl', ['-in', 'hw.optional.arm64'], { encoding: 'utf8' }).trim() === '1') arch = 'arm64';
    } catch {}
  }
  if (process.platform === 'linux' && !process.report.getReport().header.glibcVersionRuntime) {
    throw new ReleaseError('This Linux system has no glibc, which the included Node runtime needs.', 'wrong_platform');
  }
  return `${process.platform}-${arch}`;
}

export const runtimePath = (platform) => `runtime/bin/node${platform.startsWith('win32') ? '.exe' : ''}`;

export function pickArchive(manifest, platform) {
  const entry = Object.hasOwn(manifest.platforms, platform) ? manifest.platforms[platform] : null;
  if (!entry) throw new ReleaseError(`There is no Counterphase release for this computer (${platform}).`, 'wrong_platform');
  const isValid = /^[a-z0-9][a-z0-9._-]{0,100}\.tar\.gz$/.test(entry.name) && /^[0-9a-f]{64}$/.test(entry.sha256)
    && Number.isSafeInteger(entry.size) && entry.size > 0 && entry.size <= MAX_ARCHIVE_BYTES;
  if (!isValid) throw new ReleaseError('The release description is not valid. Nothing was installed.', 'unknown_format');
  return entry;
}

async function request(source, name, timeoutMs) {
  let response;
  try {
    response = await fetch(new URL(name, source.baseUrl), { signal: AbortSignal.timeout(timeoutMs), redirect: source.isTest ? 'error' : 'follow' });
  } catch {
    throw new ReleaseError('Counterphase couldn’t reach the download address. Check your connection and try again.', 'unreachable');
  }
  if (!source.isTest && new URL(response.url).protocol !== 'https:') throw new ReleaseError('The download left https and was stopped.', 'unreachable');
  if (!response.ok || !response.body) throw new ReleaseError(`The download address answered with an error (${response.status}).`, 'unreachable');
  return response;
}

async function fetchSmall(source, name, timeoutMs = 30_000) {
  const chunks = [];
  let total = 0;
  for await (const chunk of (await request(source, name, timeoutMs)).body) {
    total += chunk.length;
    if (total > MAX_MANIFEST_BYTES) throw new ReleaseError('The release description is too large.', 'unknown_format');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function fetchManifest(source, { timeoutMs = 30_000, minVersion } = {}) {
  const [bytes, signature] = await Promise.all([fetchSmall(source, MANIFEST_NAME, timeoutMs), fetchSmall(source, SIGNATURE_NAME, timeoutMs)]);
  return openManifest(bytes, signature.toString('utf8'), source.keys, { minVersion });
}

/** Writes `target` only when size and hash match. */
export async function downloadArchive(source, entry, target) {
  const partial = `${target}.partial`;
  const hash = crypto.createHash('sha256');
  let total = 0;
  try {
    const handle = await fs.open(partial, 'w', 0o600);
    try {
      for await (const chunk of (await request(source, entry.name, 20 * 60_000)).body) {
        total += chunk.length;
        if (total > entry.size) break;
        hash.update(chunk);
        await handle.writeFile(chunk);
      }
      await handle.sync();
    } catch (err) {
      if (err instanceof ReleaseError) throw err;
      if (err.code === 'ENOSPC') throw new ReleaseError('There is not enough free disk space.', 'disk_full');
      throw new ReleaseError('The download stopped early. Nothing was installed. Try again.', 'incomplete');
    } finally {
      await handle.close();
    }
    if (total < entry.size) throw new ReleaseError('The download is incomplete. Nothing was installed. Try again.', 'incomplete');
    if (total > entry.size || hash.digest('hex') !== entry.sha256) {
      throw new ReleaseError('The download does not match the signed release. Nothing was installed.', 'bad_hash');
    }
    await fs.rename(partial, target);
  } finally {
    await fs.rm(partial, { force: true });
  }
}

/** Reads build-release.mjs archives: plain files and folders only; links and anything else are refused. */
export async function unpackArchive(archive, targetDir) {
  let tar;
  try {
    tar = gunzipSync(await fs.readFile(archive), { maxOutputLength: MAX_UNPACKED_BYTES });
  } catch {
    throw new ReleaseError('The downloaded archive is damaged.', 'bad_archive');
  }
  const refuse = () => new ReleaseError('The downloaded archive has unexpected contents.', 'bad_archive');
  const text = (from, length) => tar.toString('utf8', from, from + length).replace(/\0.*$/s, '');
  let offset = 0;
  while (offset + 512 <= tar.length && tar[offset] !== 0) {
    const name = text(offset, 100);
    const size = Number.parseInt(text(offset + 124, 12), 8);
    const mode = Number.parseInt(text(offset + 100, 8), 8);
    if (text(offset + 156, 1) !== '0' || !isSafeName(name) || !(size >= 0) || offset + 512 + size > tar.length) throw refuse();
    const file = path.join(targetDir, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, tar.subarray(offset + 512, offset + 512 + size), { flag: 'wx', mode: mode & 0o100 ? 0o755 : 0o644 });
    offset += 512 + Math.ceil(size / 512) * 512;
  }
}

export const isSafeName = (name) => /^[\w@.-]+(\/[\w@.-]+)*$/.test(name) && !name.split('/').some((part) => part === '.' || part === '..');

/** Compares an unpacked version with its own file list, or throws. */
export async function verifyUnpacked(dir, { version, platform } = {}) {
  const damaged = () => new ReleaseError('A Counterphase version on this computer is incomplete or was changed.', 'damaged');
  let contents;
  try {
    contents = JSON.parse(await fs.readFile(path.join(dir, CONTENTS_NAME), 'utf8'));
  } catch {
    throw damaged();
  }
  if (platform && contents.platform !== platform) throw new ReleaseError('This release is for another kind of computer. Nothing was installed.', 'wrong_platform');
  if (version && contents.version !== version) throw damaged();
  const files = Object.entries(contents.files || {});
  if (!files.length) throw damaged();
  for (const [name, sha256] of files) {
    if (!isSafeName(name)) throw damaged();
    const bytes = await fs.readFile(path.join(dir, name)).catch(() => null);
    if (!bytes || crypto.createHash('sha256').update(bytes).digest('hex') !== sha256) throw damaged();
  }
  return contents;
}
