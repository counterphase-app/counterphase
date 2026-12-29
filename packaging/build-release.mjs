#!/usr/bin/env node
/**
 * Makes one archive per platform plus a signed manifest:
 *   node packaging/build-release.mjs --key <private key file> --out <folder> [--platform darwin-arm64]... [--version 1.2.3]
 * Nothing is uploaded.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

import { CONTENTS_NAME, isSafeName, isVersion, MANIFEST_FORMAT, MANIFEST_NAME, PLATFORMS, readReleaseConf, runtimePath, SIGNATURE_NAME, signManifest } from './plugin/lib/release.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The installer travels with the server, so an installed copy can update itself. */
const SOURCES = ['web', 'packaging/plugin/release.conf', 'packaging/plugin/installer.mjs', 'packaging/plugin/lib'];
const LEFT_OUT = /^web\/(tests|skills|\.[a-z]+-plugin)\//;

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function withMinVersion(text, version) {
  return /^MIN_VERSION=.*$/m.test(text)
    ? text.replace(/^MIN_VERSION=.*$/m, `MIN_VERSION=${version}`)
    : `${text.trimEnd()}\nMIN_VERSION=${version}\n`;
}

const MAX_NOTES_CHARS = 400;

function cleanNotes(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim().slice(0, MAX_NOTES_CHARS);
}

/**
 * @param {{
 *   outDir: string, privateKey: crypto.KeyObject, version: string, platforms?: string[],
 *   getRuntime?: (platform: string) => Promise<{ node: Buffer, license: Buffer }>, overrides?: Record<string, string>,
 *   notes?: string, notesUrl?: string,
 * }} options  `overrides` replaces file contents, for tests of a broken release
 */
export async function buildRelease({ outDir, privateKey, version, platforms = [...PLATFORMS], getRuntime, overrides = {}, notes, notesUrl }) {
  if (!isVersion(version)) throw new Error('The version must look like 1.2.3.');
  const conf = await readReleaseConf();
  await fs.mkdir(outDir, { recursive: true });
  const tracked = execFileSync('git', ['-C', REPO_ROOT, 'ls-files', '-z', '--', ...SOURCES], { encoding: 'utf8' })
    .split('\0').filter((name) => name && !LEFT_OUT.test(name));
  const shared = new Map([['LICENSE', await fs.readFile(path.join(REPO_ROOT, 'LICENSE'))]]);
  for (const name of tracked) {
    if (name in overrides) shared.set(name, Buffer.from(overrides[name]));
    else if (name === 'packaging/plugin/release.conf') shared.set(name, Buffer.from(withMinVersion(await fs.readFile(path.join(REPO_ROOT, name), 'utf8'), version)));
    else shared.set(name, await fs.readFile(path.join(REPO_ROOT, name)));
  }

  const shortNotes = cleanNotes(notes);
  const cleanUrl = typeof notesUrl === 'string' && URL.canParse(notesUrl.trim()) ? notesUrl.trim() : '';
  const manifest = {
    format: MANIFEST_FORMAT,
    version,
    node: conf.NODE_VERSION,
    ...(shortNotes ? { notes: shortNotes } : {}),
    ...(cleanUrl ? { notesUrl: cleanUrl } : {}),
    platforms: {},
  };
  for (const platform of platforms) {
    if (!PLATFORMS.includes(platform)) throw new Error(`Unknown platform: ${platform}`);
    const runtime = await (getRuntime || ((name) => officialRuntime(name, conf)))(platform);
    const files = new Map([...shared, ['runtime/LICENSE', runtime.license], [runtimePath(platform), runtime.node]]);
    const names = [...files.keys()].sort();
    const contents = { version, platform, node: conf.NODE_VERSION, files: Object.fromEntries(names.map((name) => [name, sha256(files.get(name))])) };
    files.set(CONTENTS_NAME, Buffer.from(`${JSON.stringify(contents, null, 1)}\n`));
    const archive = gzipSync(writeTar([CONTENTS_NAME, ...names].map((name) => ({ name, bytes: files.get(name), executable: name === runtimePath(platform) }))), { level: 9 });
    const name = `counterphase-server-${version}-${platform}.tar.gz`;
    await fs.writeFile(path.join(outDir, name), archive);
    manifest.platforms[platform] = { name, size: archive.length, sha256: sha256(archive) };
  }
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  await fs.writeFile(path.join(outDir, MANIFEST_NAME), bytes);
  await fs.writeFile(path.join(outDir, SIGNATURE_NAME), `${signManifest(bytes, privateKey)}\n`);
  return manifest;
}

/** Plain files only, no dates or user names, so the same input gives the same archive. */
export function writeTar(files) {
  const parts = [];
  for (const { name, bytes, executable } of files) {
    if (!isSafeName(name) || Buffer.byteLength(name) > 99) throw new Error(`File name not supported in a release: ${name}`);
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write(executable ? '0000755\0' : '0000644\0', 100);
    header.write('0000000\0', 108);
    header.write('0000000\0', 116);
    header.write(`${bytes.length.toString(8).padStart(11, '0')}\0`, 124);
    header.write('00000000000\0', 136);
    header.write('        ', 148);
    header.write('0', 156);
    header.write('ustar\x0000', 257, 'latin1');
    const sum = header.reduce((total, byte) => total + byte, 0);
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    parts.push(header, bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

/** Official Node build. Its checksum must match both the pinned value and the list published by Node. */
export async function officialRuntime(platform, conf) {
  if (platform === 'win32-x64') {
    // The licence text is the same for every platform, and the single .exe file does not include it.
    const [node, { license }] = [await fs.readFile(await fetchNode('win-x64/node.exe', platform, conf)), await officialRuntime('linux-x64', conf)];
    return { node, license };
  }
  const folder = `node-v${conf.NODE_VERSION}-${platform}`;
  const archive = await fetchNode(`${folder}.tar.gz`, platform, conf);
  const read = (name) => execFileSync('tar', ['-xzOf', archive, `${folder}/${name}`], { maxBuffer: 512 * 1024 * 1024 });
  return { node: read('bin/node'), license: read('LICENSE') };
}

/** @returns {Promise<string>} path of the checked file in the build cache */
async function fetchNode(name, platform, conf) {
  const version = conf.NODE_VERSION;
  const pinned = conf[`NODE_SHA256_${platform.replace('-', '_')}`];
  const base = `https://nodejs.org/dist/v${version}/`;
  const cacheDir = path.join(process.env.COUNTERPHASE_BUILD_CACHE || path.join(os.homedir(), '.cache', 'counterphase-build'), `node-v${version}`);
  const cached = path.join(cacheDir, name);
  let bytes = await fs.readFile(cached).catch(() => null);
  if (!bytes || sha256(bytes) !== pinned) {
    const published = await (await download(`${base}SHASUMS256.txt`)).text();
    if (!pinned || !published.split('\n').includes(`${pinned}  ${name}`)) throw new Error(`The pinned checksum of ${name} is not the published one.`);
    bytes = Buffer.from(await (await download(base + name)).arrayBuffer());
    if (sha256(bytes) !== pinned) throw new Error(`${name} does not match its published checksum.`);
    await fs.mkdir(path.dirname(cached), { recursive: true });
    await fs.writeFile(cached, bytes);
  }
  return cached;
}

async function download(url) {
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  return response;
}

async function main() {
  const { values } = parseArgs({
    options: { key: { type: 'string' }, out: { type: 'string' }, platform: { type: 'string', multiple: true }, version: { type: 'string' }, notes: { type: 'string' }, 'notes-url': { type: 'string' }, 'allow-changes': { type: 'boolean' }, 'with-node': { type: 'boolean' } },
  });
  if (!values.key || !values.out) throw new Error('Usage: node packaging/build-release.mjs --key <private key file> --out <folder> [--platform <name>]... [--version 1.2.3] [--notes "Short summary"] [--notes-url https://...]');
  const keyFile = await fs.realpath(values.key);
  if (keyFile.startsWith(REPO_ROOT + path.sep)) throw new Error('Keep the private key outside the repository.');
  const changes = execFileSync('git', ['-C', REPO_ROOT, 'status', '--porcelain', '--', 'web', 'packaging'], { encoding: 'utf8' }).trim();
  if (changes && !values['allow-changes']) throw new Error('Commit your changes first, or use --allow-changes for a test release.');
  const manifest = await buildRelease({
    outDir: path.resolve(values.out),
    privateKey: crypto.createPrivateKey(await fs.readFile(keyFile)),
    version: values.version || (await fs.readFile(path.join(REPO_ROOT, 'packaging', 'VERSION'), 'utf8')).trim(),
    platforms: values.platform,
    notes: values.notes,
    notesUrl: values['notes-url'],
  });
  if (values['with-node']) {
    // For test releases: a machine without Node fetches its first Node from the test address too.
    const conf = await readReleaseConf();
    for (const platform of Object.keys(manifest.platforms)) {
      const name = platform === 'win32-x64' ? 'win-x64/node.exe' : `node-v${conf.NODE_VERSION}-${platform}.tar.gz`;
      await fs.copyFile(await fetchNode(name, platform, conf), path.join(values.out, path.basename(name)));
    }
  }
  for (const { name, size } of Object.values(manifest.platforms)) console.log(`${name}  ${(size / 1e6).toFixed(1)} MB`);
  console.log(`Signed manifest for ${manifest.version} with Node ${manifest.node}.`);
}

if (process.argv[1] && await fs.realpath(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
