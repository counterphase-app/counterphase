// Builds small signed test releases, serves them from this computer and runs the real installer on them.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { readRunningServer, stopRunningServer } from '../server/commands/running-server.mjs';
import { createService, launchdPlist, systemdUnit } from '../server/commands/service.mjs';
import { REPO_ONLY_SKIP, REPO_ROOT } from './repo-checkout.mjs';

const PACKAGING = path.join(REPO_ROOT, 'packaging');
let unconfiguredPlugin;
const skip = REPO_ONLY_SKIP || (process.platform === 'win32' ? 'macOS and Linux only' : false);
const options = { skip };
const HOST_PLATFORM = `${process.platform}-${process.arch}`;
const BROKEN_SERVER = "console.error('broken on purpose'); process.exit(1);\n";

let temp;
let keys;
let site;
let lib;
/** @type {Record<string, string>} */
const releases = {};
/** @type {string} */
let served;
let spoil = null;

const load = (...parts) => import(pathToFileURL(path.join(PACKAGING, ...parts)).href);

before(async () => {
  if (skip) return;
  temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-packaging-')));
  // Exercise the missing-address path without contacting the public release channel.
  unconfiguredPlugin = path.join(temp, 'unconfigured');
  await fs.cp(path.join(PACKAGING, 'plugin'), unconfiguredPlugin, { recursive: true });
  const config = path.join(unconfiguredPlugin, 'release.conf');
  await fs.writeFile(config, (await fs.readFile(config, 'utf8')).replace(/^RELEASE_URL=.*$/m, 'RELEASE_URL='));
  lib = await load('plugin', 'lib', 'release.mjs');
  const { buildRelease } = await load('build-release.mjs');
  keys = crypto.generateKeyPairSync('ed25519');
  await fs.writeFile(path.join(temp, 'test.pub'), keys.publicKey.export({ type: 'spki', format: 'pem' }));
  // Stands in for the real runtime, so the tests need no network.
  const node = Buffer.from(`#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
  const build = async (name, version, extra = {}) => {
    releases[name] = path.join(temp, `release-${name}`);
    await buildRelease({ outDir: releases[name], privateKey: keys.privateKey, version, platforms: [HOST_PLATFORM], getRuntime: async () => ({ node, license: Buffer.from('test') }), ...extra });
  };
  const floor = (await fs.readFile(path.join(PACKAGING, 'VERSION'), 'utf8')).trim();
  await build('0.0.1', '0.0.1');
  await build('0.0.2', '0.0.2');
  await build('at-floor', floor);
  await build('1.0.0', '1.0.0');
  await build('1.1.0', '1.1.0');
  await build('1.2.0', '1.2.0');
  await build('broken', '1.3.0', { overrides: { 'web/counterphase.mjs': BROKEN_SERVER } });
  const storage = await fs.readFile(path.join(REPO_ROOT, 'web', 'server', 'storage.mjs'), 'utf8');
  await build('unreadable', '1.4.0', { overrides: { 'web/server/storage.mjs': storage.replace("typeof value === 'object' && this.validate(value)", 'false') } });
  await build('other-platform', '1.5.0', { platforms: ['linux-x64', 'darwin-x64', 'darwin-arm64', 'linux-arm64'].filter((name) => name !== HOST_PLATFORM).slice(0, 1) });
  site = http.createServer(async (req, res) => {
    const name = path.basename(req.url);
    const bytes = await fs.readFile(path.join(served, name)).catch(() => null);
    if (!bytes) return res.writeHead(404).end();
    if (spoil?.(name, bytes, res)) return undefined;
    return res.end(bytes);
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
});

after(async () => {
  if (skip) return;
  site.closeAllConnections();
  site.close();
  await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

/** A home folder of its own for each test: nothing can reach the real user's files. */
async function makeHome(t, plugin = path.join(PACKAGING, 'plugin')) {
  const home = await fs.mkdtemp(path.join(temp, 'home-'));
  const env = {
    PATH: '/usr/bin:/bin', HOME: home, TMPDIR: os.tmpdir(),
    COUNTERPHASE_INSTALL_DIR: path.join(home, 'Program files'),
    COUNTERPHASE_DATA_DIR: path.join(home, 'My data'),
    COUNTERPHASE_SERVICE_LABEL: `app.counterphase.test.${crypto.randomUUID()}`,
  };
  const root = env.COUNTERPHASE_INSTALL_DIR;
  t.after(() => stopRunningServer(env.COUNTERPHASE_DATA_DIR, { timeoutMs: 3000 }).catch(() => {}));
  const launcher = path.join(root, 'bin', 'counterphase');
  const source = ['--test-source', `http://127.0.0.1:${site.address().port}/`, '--test-key', path.join(temp, 'test.pub')];
  const call = (file, args) => new Promise((resolve) => {
    const child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', (chunk) => (text += chunk));
    child.stderr.on('data', (chunk) => (text += chunk));
    child.on('close', (code) => resolve({ code, text }));
  });
  const serve = async () => {
    const child = spawn(launcher, ['serve', '--no-open', '--port', '0'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    t.after(() => child.kill('SIGKILL'));
    const ended = new Promise((resolve) => child.once('exit', resolve));
    await new Promise((resolve, reject) => {
      child.stdout.on('data', (chunk) => String(chunk).includes('works once') && resolve());
      child.once('exit', () => reject(new Error('The server did not start.')));
    });
    return { ended };
  };
  return {
    env, root, launcher, data: env.COUNTERPHASE_DATA_DIR, source, serve,
    plugin: (...args) => call('/bin/sh', [path.join(plugin, 'skills', 'counterphase-setup', 'counterphase.sh'), ...args]),
    installer: (...args) => call(process.execPath, [path.join(plugin, 'installer.mjs'), ...args]),
    command: (...args) => call(launcher, args),
    version: (name) => fs.readFile(path.join(root, name), 'utf8').then((text) => text.trim(), () => null),
  };
}

async function installed(t, name = '1.0.0') {
  const home = await makeHome(t);
  served = releases[name];
  const result = await home.installer('install', '--yes', ...home.source);
  assert.equal(result.code, 0, result.text);
  return home;
}

const exists = (file) => fs.access(file).then(() => true, () => false);
const setUp = (home) => fs.mkdir(home.data, { recursive: true }).then(() => fs.writeFile(path.join(home.data, 'state.json'), JSON.stringify({ kept: 'my notes' })));

test('plugin: setup-plan selects the signed browser release without installing anything', options, async t => {
  const home = await makeHome(t);
  home.env.PATH = path.dirname(process.execPath) + path.delimiter + home.env.PATH;
  served = releases['1.0.0'];
  const plan = await home.plugin('setup-plan', ...home.source);
  assert.equal(plan.code, 0, plan.text);
  assert.match(plan.text, /The download for this/);
  assert.deepEqual(plan, await home.plugin('plan', ...home.source));
  assert.equal(await exists(home.root), false);
  const empty = await makeHome(t, unconfiguredPlugin);
  const missing = await empty.plugin('setup-plan');
  assert.equal(missing.code, 1);
  assert.match(missing.text, /no official download address yet/);
  assert.equal(await exists(empty.root), false);
});

test('packaging: without an official address nothing is downloaded or installed', options, async (t) => {
  const home = await makeHome(t, unconfiguredPlugin);
  for (const command of ['plan', 'install']) {
    const result = await home.installer(command, '--yes');
    assert.equal(result.code, 1);
    assert.match(result.text, /no official download address yet/);
  }
  assert.equal(await exists(home.root), false);
  // A test source cannot point to a website.
  const result = await home.installer('install', '--yes', '--test-source', 'https://example.com/', '--test-key', path.join(temp, 'test.pub'));
  assert.equal(result.code, 1);
  assert.match(result.text, /127\.0\.0\.1/);
  await assert.rejects(home.installer('plan', ...home.source.slice(0, 2)).then(({ code, text }) => { if (code) throw new Error(text); }), /public key file/);
});

test('packaging: install says what it does and waits for agreement', options, async (t) => {
  const home = await makeHome(t);
  served = releases['1.0.0'];
  for (const command of ['plan', 'install']) {
    const quiet = await home.installer(command, ...home.source);
    assert.equal(quiet.code, command === 'plan' ? 0 : 3);
    assert.ok(quiet.text.trimEnd().split('\n').length <= 4, `quiet ${command} stays concise: ${quiet.text}`);
    if (command === 'plan') assert.match(quiet.text.replace(/\s+/g, ' ').trim(), /^Counterphase is not installed yet, and nothing was changed\. For the user: Counterphase is in beta\. The download for this \w+ is [\w ]+\. This is a test release\.$/);
    const verbose = await home.installer(command, '--verbose', ...home.source);
    assert.equal(verbose.code, command === 'plan' ? 0 : 3);
    assert.match(verbose.text, /TEST RELEASE/);
    if (command === 'plan') assert.match(verbose.text.split('Only for who asks')[0].replace(/\s+/g, ' ').trim(), /^Counterphase is not installed yet, and nothing was changed\. For the user: Counterphase is in beta\. The download for this \w+ is [\w ]+\. This is a test release\.$/);
    assert.ok(verbose.text.includes(home.root));
    assert.equal(await exists(home.root), false);
  }
});

test('packaging: install, start, update, roll back and uninstall keep the user data', options, async (t) => {
  const home = await installed(t);
  assert.equal(await home.version('current'), '1.0.0');
  assert.equal(await exists(home.data), false, 'the start check must not touch the user data');
  assert.equal(JSON.parse((await home.command('suggest')).text).ok, true);
  assert.ok((await home.command('--help')).text.includes(`Run it as: "${home.launcher}"`));

  const server = await home.serve();
  await home.command('suggest');
  await fs.mkdir(path.join(home.data, 'modules'), { recursive: true });
  await fs.writeFile(path.join(home.data, 'modules', 'mine.json'), '{"a":1}');
  // What gives access is not in a copy, and stays when older data comes back.
  await fs.writeFile(path.join(home.data, 'modules', 'phone.key'), 'key');
  await fs.writeFile(path.join(home.data, 'remembered.json'), '{"format":"counterphase-remembered-1","browsers":[]}');
  served = releases['1.1.0'];
  assert.match((await home.command('update', '--check', ...home.source)).text, /Update Counterphase 1\.0\.0 to 1\.1\.0/);
  const refused = await home.command('update', ...home.source);
  assert.equal(refused.code, 3);
  assert.equal(await home.version('current'), '1.0.0');

  const beforeUpdate = await readRunningServer(home.data);
  assert.ok(beforeUpdate?.pid, 'old server has a running pid');
  const update = await home.command('update', '--yes', ...home.source);
  assert.equal(update.code, 0, update.text);
  assert.equal(await server.ended, 0, 'the old server stops cleanly');
  assert.deepEqual([await home.version('current'), await home.version('previous')], ['1.1.0', '1.0.0']);
  assert.equal(await fs.readFile(path.join(home.data, 'modules', 'mine.json'), 'utf8'), '{"a":1}');
  const afterUpdate = await readRunningServer(home.data);
  assert.ok(afterUpdate?.pid && afterUpdate.pid !== beforeUpdate.pid, 'a running server is restarted on the new version after update');
  assert.match(update.text, /Counterphase is running again\./);
  await stopRunningServer(home.data, { timeoutMs: 3000 });
  assert.match((await home.command('update', '--yes', ...home.source)).text, /up to date/);

  served = releases['1.0.0'];
  const older = await home.command('update', '--yes', ...home.source);
  assert.equal(older.code, 1);
  assert.match(older.text, /older than your/);

  await fs.writeFile(path.join(home.data, 'modules', 'mine.json'), '{"a":2}');
  const back = await home.command('rollback', '--yes', '--restore-data');
  assert.equal(back.code, 0, back.text);
  assert.deepEqual([await home.version('current'), await home.version('previous')], ['1.0.0', '1.1.0']);
  assert.equal(await fs.readFile(path.join(home.data, 'modules', 'mine.json'), 'utf8'), '{"a":1}');

  const copied = await fs.readdir(path.join(home.data, 'backups'), { recursive: true });
  assert.ok(copied.some((name) => name.endsWith('mine.json')));
  assert.deepEqual(copied.filter((name) => /phone\.key|remembered\.json/.test(name)), []);
  assert.equal(await fs.readFile(path.join(home.data, 'modules', 'phone.key'), 'utf8'), 'key');
  assert.ok(await exists(path.join(home.data, 'remembered.json')));

  served = releases['1.2.0'];
  assert.equal((await home.command('update', '--yes', ...home.source)).code, 0);
  assert.deepEqual((await fs.readdir(path.join(home.root, 'versions'))).sort(), ['1.0.0', '1.2.0']);

  await home.serve();
  const removed = await home.command('uninstall', '--yes');
  assert.equal(removed.code, 0, removed.text);
  assert.equal(await exists(home.root), false);
  assert.equal(await fs.readFile(path.join(home.data, 'modules', 'mine.json'), 'utf8'), '{"a":1}');
});

test('packaging: older data that comes back opens nothing that was made private or deleted since', options, async (t) => {
  const home = await installed(t);
  const edit = async (work) => {
    const store = await openFeedStore({ dataDir: home.data });
    const answer = await work(store);
    await store.close();
    return answer;
  };
  const entry = (name) => ({ externalId: name, kind: 'social', sourceLabel: 'Ada', title: name, body: `Text of ${name}`, excerpt: name, url: `https://social.example/${name}`, publishedAt: Date.now() });
  await edit(async (store) => {
    await store.upsertItems('social:ada', [entry('open'), entry('secret')]);
    await store.applyChanges({ notes: [{ id: 'note-local-kept', title: 'Kept', body: 'a' }, { id: 'note-local-gone', title: 'Gone', body: 'b' }] }, { by: 'person' });
  });
  served = releases['1.1.0'];
  assert.equal((await home.command('update', '--yes', ...home.source)).code, 0);
  const secret = await edit(async (store) => {
    const { id } = store.search('secret')[0];
    await store.choose([['mark', id, { private: true }]]);
    await store.applyChanges({ deletedNotes: ['note-local-gone'], notes: [{ id: 'note-local-new', title: 'New', body: 'c' }] }, { by: 'person' });
    return id;
  });
  const back = await home.command('rollback', '--yes', '--restore-data');
  assert.equal(back.code, 0, back.text);
  assert.equal(await home.version('current'), '1.0.0');
  await edit((store) => {
    const doors = openDoors(store);
    assert.ok(doors.person.getItem(secret));
    assert.equal(doors.agents.getItem(secret), null);
    assert.deepEqual(['kept', 'gone', 'new'].map((name) => store.hasItem(`note-local-${name}`)), [true, false, false]);
  });
});

test('packaging: when the earlier version knows nothing of private items, older data stays away', options, async (t) => {
  const home = await installed(t);
  await (await openFeedStore({ dataDir: home.data })).close();
  served = releases['1.1.0'];
  assert.equal((await home.command('update', '--yes', ...home.source)).code, 0);
  const [copy] = await fs.readdir(path.join(home.data, 'backups'));
  // As from before there was a database, and so before anything could be private.
  await fs.rm(path.join(home.data, 'backups', copy, 'counterphase.db.gz'));
  const refused = await home.command('rollback', '--yes', '--restore-data');
  assert.equal(refused.code, 1);
  assert.match(refused.text.replace(/\s+/g, ' '), /something that you made private since could be open again.*your data is unchanged/);
  assert.equal(await home.version('current'), '1.1.0');
  assert.equal((await home.command('rollback', '--yes')).code, 0);
});

test('packaging: data is deleted only on request, and only from the usual folder', options, async (t) => {
  const home = await installed(t);
  await setUp(home);
  const refused = await home.command('uninstall', '--delete-data', '--yes');
  assert.equal(refused.code, 1);
  assert.match(refused.text, /by hand/);
  assert.ok(await exists(home.launcher));
  home.env.COUNTERPHASE_DATA_DIR = process.platform === 'darwin'
    ? path.join(home.env.HOME, 'Library', 'Application Support', 'Counterphase Server')
    : path.join(home.env.HOME, '.local', 'share', 'counterphase-server');
  await fs.mkdir(home.env.COUNTERPHASE_DATA_DIR, { recursive: true });
  assert.equal((await home.command('uninstall', '--delete-data', '--yes')).code, 0);
  assert.equal(await exists(home.env.COUNTERPHASE_DATA_DIR), false);
  assert.ok(await exists(home.data));
});

test('packaging: uninstall --yes --delete-data after an earlier uninstall --yes deletes the kept data', options, async (t) => {
  const home = await installed(t);
  const usual = process.platform === 'darwin'
    ? path.join(home.env.HOME, 'Library', 'Application Support', 'Counterphase Server')
    : path.join(home.env.HOME, '.local', 'share', 'counterphase-server');
  home.env.COUNTERPHASE_DATA_DIR = usual;
  await fs.mkdir(usual, { recursive: true });
  await fs.writeFile(path.join(usual, 'kept.txt'), 'mine');

  // First uninstall keeps data.
  assert.equal((await home.command('uninstall', '--yes')).code, 0);
  assert.equal(await exists(home.root), false);
  assert.ok(await exists(usual));

  // Second uninstall with --delete-data without --yes prints what would happen and keeps data.
  const dry = await home.installer('uninstall', '--delete-data');
  assert.equal(dry.code, 3);
  assert.match(dry.text, /Counterphase is already removed/);
  assert.ok(await exists(usual));

  // With --yes --delete-data, deletes the kept data and says so.
  const wiped = await home.installer('uninstall', '--yes', '--delete-data');
  assert.equal(wiped.code, 0, wiped.text);
  assert.match(wiped.text, /Your data is deleted:/);
  assert.ok(wiped.text.includes(usual));
  assert.equal(await exists(usual), false);

  // Once both app and data are gone, reports not installed.
  const again = await home.installer('uninstall', '--yes', '--delete-data');
  assert.equal(again.code, 1);
  assert.match(again.text, /Counterphase is not installed/);
});

test('packaging: uninstall without --yes prints what would happen and exits 3 without prompting even on a TTY', options, async (t) => {
  const home = await installed(t);
  const { runInstaller } = await import('../../packaging/plugin/installer.mjs');
  const prevInstall = process.env.COUNTERPHASE_INSTALL_DIR;
  const prevTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const lines = [];
  const origLog = console.log;
  process.env.COUNTERPHASE_INSTALL_DIR = home.root;
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  console.log = (...args) => lines.push(args.join(' '));
  try {
    const code = await runInstaller(['uninstall']);
    assert.equal(code, 3);
    const out = lines.join('\n');
    assert.match(out, /Remove Counterphase from/);
    assert.match(out, /Your data is kept\./);
    assert.match(out, /Nothing was changed\./);
    assert.doesNotMatch(out, /\[y\/N\]/);
    assert.ok(await exists(home.root), 'nothing was removed');
  } finally {
    console.log = origLog;
    if (prevTty) Object.defineProperty(process.stdin, 'isTTY', prevTty);
    else delete process.stdin.isTTY;
    if (prevInstall === undefined) delete process.env.COUNTERPHASE_INSTALL_DIR;
    else process.env.COUNTERPHASE_INSTALL_DIR = prevInstall;
  }
});

test('packaging: a version that does not start or cannot read the data never replaces a working one', options, async (t) => {
  const home = await installed(t);
  await home.command('suggest');
  await fs.mkdir(home.data, { recursive: true });
  await fs.writeFile(path.join(home.data, 'config.json'), await validConfig());
  const config = await fs.readFile(path.join(home.data, 'config.json'), 'utf8');

  served = releases.broken;
  const broken = await home.command('update', '--yes', ...home.source);
  assert.equal(broken.code, 1);
  assert.match(broken.text, /start check/);
  served = releases.unreadable;
  const unreadable = await home.command('update', '--yes', ...home.source);
  assert.equal(unreadable.code, 1);
  assert.match(unreadable.text.replace(/\s+/g, ' '), /cannot read your current data.*1\.0\.0 stays in use/);

  assert.equal(await home.version('current'), '1.0.0');
  assert.equal(await home.version('previous'), null);
  assert.equal(await fs.readFile(path.join(home.data, 'config.json'), 'utf8'), config);
  await home.serve();
});

test('packaging: refuses a wrong signature, hash, platform or partial download', options, async (t) => {
  const isArchive = (name) => name.endsWith('.tar.gz');
  const cases = {
    'not signed': (name, bytes, res) => name === 'manifest.json' && res.end(Buffer.from(bytes.toString().replace('1.1.0', '1.1.9'))),
    'does not match': (name, bytes, res) => isArchive(name) && res.end(Buffer.concat([bytes.subarray(0, -1), Buffer.from([bytes.at(-1) ^ 1])])),
    'is incomplete': (name, bytes, res) => isArchive(name) && res.end(bytes.subarray(0, bytes.length / 2)),
    'stopped early': (name, bytes, res) => isArchive(name) && (res.writeHead(200, { 'Content-Length': bytes.length }), res.write(bytes.subarray(0, 1000)), setTimeout(() => res.destroy(), 50)),
    'does not match the signed release': (name, bytes, res) => isArchive(name) && res.end(Buffer.concat([bytes, Buffer.from('more')])),
    'answered with an error': (name, bytes, res) => name === 'manifest.json.sig' && res.writeHead(500).end(),
  };
  const home = await installed(t);
  t.after(() => { spoil = null; });
  for (const [message, change] of Object.entries(cases)) {
    for (const target of [home, await makeHome(t)]) {
      served = releases['1.1.0'];
      spoil = (...args) => Boolean(change(...args));
      const result = await target.installer('install', '--yes', ...target.source);
      assert.equal(result.code, 1, message);
      assert.ok(result.text.includes(message), `${message}: ${result.text}`);
      assert.equal(await target.version('current'), target === home ? '1.0.0' : null);
      assert.equal(await exists(path.join(target.root, 'incoming')), false);
    }
  }
  spoil = null;
  served = releases['other-platform'];
  assert.match((await home.command('update', '--yes', ...home.source)).text, /no Counterphase release for this computer/);

  const other = crypto.generateKeyPairSync('ed25519');
  await fs.writeFile(path.join(temp, 'other.pub'), other.publicKey.export({ type: 'spki', format: 'pem' }));
  served = releases['1.1.0'];
  assert.match((await home.command('update', '--yes', ...home.source.slice(0, 3), path.join(temp, 'other.pub'))).text, /not signed/);
});

test('packaging: an archive for another platform under the right name is refused', options, async (t) => {
  const home = await makeHome(t);
  served = path.join(temp, 'release-mislabelled');
  await fs.mkdir(served);
  const manifest = JSON.parse(await fs.readFile(path.join(releases['other-platform'], 'manifest.json'), 'utf8'));
  const [entry] = Object.values(manifest.platforms);
  await fs.copyFile(path.join(releases['other-platform'], entry.name), path.join(served, entry.name));
  const bytes = Buffer.from(JSON.stringify({ ...manifest, platforms: { [HOST_PLATFORM]: entry } }));
  await fs.writeFile(path.join(served, 'manifest.json'), bytes);
  await fs.writeFile(path.join(served, 'manifest.json.sig'), lib.signManifest(bytes, keys.privateKey));
  const result = await home.installer('install', '--yes', ...home.source);
  assert.equal(result.code, 1);
  assert.match(result.text, /another kind of computer/);
  assert.equal(await exists(home.root), false);
});

test('packaging: the installer leaves a folder with other files alone', options, async (t) => {
  const home = await makeHome(t);
  await fs.mkdir(home.root);
  await fs.writeFile(path.join(home.root, 'thesis.txt'), 'mine');
  served = releases['1.0.0'];
  const result = await home.installer('install', '--yes', ...home.source);
  assert.equal(result.code, 1);
  assert.match(result.text, /already has other files/);
  assert.deepEqual(await fs.readdir(home.root), ['thesis.txt']);
});

test('packaging: archives cannot write outside their folder', options, async () => {
  const { writeTar } = await load('build-release.mjs');
  const { gzipSync } = await import('node:zlib');
  const good = writeTar([{ name: 'a/b.txt', bytes: Buffer.from('hello') }]);
  const unpack = async (tar) => {
    const dir = await fs.mkdtemp(path.join(temp, 'unpack-'));
    await fs.writeFile(path.join(dir, 'x.tar.gz'), gzipSync(tar));
    await lib.unpackArchive(path.join(dir, 'x.tar.gz'), path.join(dir, 'out'));
    return fs.readFile(path.join(dir, 'out', 'a', 'b.txt'), 'utf8');
  };
  assert.equal(await unpack(good), 'hello');
  const changed = (offset, text) => { const copy = Buffer.from(good); copy.write(text, offset); return copy; };
  for (const tar of [changed(0, '../../x'), changed(0, '/etc/xx'), changed(156, '2'), changed(124, '77777777777')]) {
    await assert.rejects(unpack(tar), { code: 'bad_archive' });
  }
  for (const name of ['../x', '/x', 'a/../b', 'a//b', '.', 'a b']) assert.equal(lib.isSafeName(name), false, name);
});

test('packaging: version order and archive lists are strict', options, () => {
  assert.ok(lib.compareVersions('1.10.0', '1.9.9') > 0);
  assert.equal(lib.compareVersions('1.2.3', '1.2.3'), 0);
  for (const text of ['1.2', '01.2.3', '1.2.3-beta', '1.2.3/..', null]) assert.equal(lib.isVersion(text), false);
  const entry = { name: '../x.tar.gz', size: 5, sha256: 'a'.repeat(64) };
  assert.throws(() => lib.pickArchive({ platforms: { p: entry } }, 'p'), { code: 'unknown_format' });
  assert.throws(() => lib.pickArchive({ platforms: {} }, 'toString'), { code: 'wrong_platform' });
});

test('service: not offered from a plugin or source folder', options, async (t) => {
  const home = await makeHome(t);
  const script = path.join(REPO_ROOT, 'web', 'counterphase.mjs');
  const run = (...args) => {
    try {
      return execFileSync(process.execPath, [script, ...args], { env: home.env, encoding: 'utf8', stdio: 'pipe' });
    } catch (err) {
      return err.stderr;
    }
  };
  assert.match(run('service', 'install'), /needs an installed Counterphase/);
  assert.match(run('service', 'status'), /does not start with this computer/);
  assert.match(run('update'), /updated there/);
  assert.match(run('--help'), /counterphase service.*\n[^]*counterphase update/);
});

test('service: launchd file escapes paths, hides the one-time link and passes plutil', options, async () => {
  const plist = launchdPlist({ label: 'app.counterphase.test', launcher: '/a & <b>/counterphase', dataDir: '/data "x"', logFile: '/log', searchPath: '/usr/bin' });
  assert.match(plist, /\/a &amp; &lt;b&gt;\/counterphase/);
  assert.match(plist, /StandardOutPath<\/key><string>\/dev\/null/);
  if (process.platform !== 'darwin') return;
  const file = path.join(temp, 'x.plist');
  await fs.writeFile(file, plist);
  const read = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }));
  assert.deepEqual(read.ProgramArguments, ['/a & <b>/counterphase', 'serve', '--no-open']);
  assert.equal(read.EnvironmentVariables.COUNTERPHASE_DATA_DIR, '/data "x"');
});

test('service: systemd unit quotes paths, and install and remove use only the user manager', options, async () => {
  const unit = systemdUnit({ launcher: '/a b/50%/$x/counterphase', dataDir: '/data "x"', logFile: '/log', searchPath: '/usr/bin' });
  assert.match(unit, /^ExecStart="\/a b\/50%%\/\$\$x\/counterphase" serve --no-open$/m);
  assert.match(unit, /"COUNTERPHASE_DATA_DIR=\/data \\"x\\""/);
  assert.match(unit, /^StandardOutput=null$/m);

  const home = await fs.mkdtemp(path.join(temp, 'systemd-'));
  const calls = [];
  const service = createService({
    root: path.join(home, 'root'), dataDir: path.join(home, 'data'), platform: 'linux', env: { PATH: '/usr/bin:relative' }, home,
    run: async (file, args) => { calls.push([file, ...args]); return { ok: true, stdout: '' }; },
  });
  await service.write();
  assert.equal(service.file, path.join(home, '.config', 'systemd', 'user', 'app.counterphase.server.service'));
  assert.doesNotMatch(await fs.readFile(service.file, 'utf8'), /relative/);
  await service.resume();
  await service.remove();
  assert.equal(await exists(service.file), false);
  assert.ok(calls.length > 3 && calls.every(([file, scope]) => file === 'systemctl' && scope === '--user'));
});

async function validConfig() {
  const { createConfigFile } = await import('../server/config.mjs');
  const dir = await fs.mkdtemp(path.join(temp, 'config-'));
  const file = createConfigFile(dir);
  const value = await file.read();
  return JSON.stringify(value);
}

test('plugin: holds an installer and no server, and its manifests agree', options, async () => {
  const plugin = path.join(PACKAGING, 'plugin');
  const json = async (folder) => JSON.parse(await fs.readFile(path.join(plugin, folder, 'plugin.json'), 'utf8'));
  const [claude, codex, agy] = await Promise.all(['.claude-plugin', '.codex-plugin', '.antigravity-plugin'].map(json));
  const version = (await fs.readFile(path.join(PACKAGING, 'VERSION'), 'utf8')).trim();
  const gemini = JSON.parse(await fs.readFile(path.join(plugin, 'gemini-extension.json'), 'utf8'));
  const mcpConfig = JSON.parse(await fs.readFile(path.join(plugin, 'mcp_config.json'), 'utf8'));
  assert.equal(codex.mcpServers, './mcp_config.json', 'Codex manifest registers native MCP via mcp_config.json');
  assert.deepEqual(mcpConfig.mcpServers.counterphase, { command: 'sh', args: ['./counterphase.sh', 'mcp'], cwd: '.' });
  assert.deepEqual(gemini.mcpServers.counterphase.args, ['${extensionPath}/counterphase.sh', 'mcp', '--agent', 'Gemini CLI']);
  assert.equal(await exists(path.join(plugin, 'hooks')), false, 'packaged plugin ships without hooks for the beta');
  for (const manifest of [claude, codex, agy, gemini]) assert.deepEqual([manifest.name, manifest.version, manifest.description], ['counterphase', version, claude.description]);
  const kit = await fs.readFile(path.join(PACKAGING, 'build-kit.sh'), 'utf8');
  assert.match(kit, /git archive HEAD:packaging plugin/);
  assert.equal((await lib.readReleaseConf()).MIN_VERSION, version, 'release.conf MIN_VERSION matches packaging/VERSION');
  const files = execFileSync('git', ['-C', plugin, 'ls-files'], { encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(files.filter((name) => name.endsWith('.mjs')).sort(), ['installer.mjs', 'lib/installation.mjs', 'lib/release.mjs']);
  let total = 0;
  for (const name of files) total += (await fs.stat(path.join(plugin, name))).size;
  for (const manifest of [claude, JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'web', '.claude-plugin', 'plugin.json'), 'utf8'))]) {
    assert.deepEqual(manifest.mcpServers.counterphase.args.slice(1), ['mcp']);
  }
  // Allow space for the native lifecycle script, no-Node release verification (sh + ps1) and documentation.
  assert.ok(total < 175_000, `The plugin is ${total} bytes`);
  const skill = await fs.readFile(path.join(plugin, 'skills', claude.name, 'SKILL.md'), 'utf8');
  const setupSkill = await fs.readFile(path.join(plugin, 'skills', 'counterphase-setup', 'SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: counterphase\n/);
  assert.match(setupSkill, /^---\nname: counterphase-setup\n/);
  assert.match(setupSkill, /“Set up Counterphase” uses the browser by default/);
  assert.match(setupSkill, /counterphase\.sh setup-check/);
  assert.match(setupSkill, /Never mention this skill, "the setup skill"/);
  assert.doesNotMatch(skill.split('## Existing native Mac installations')[0], /native-(install|open|status)/);
  const [plan, after] = setupSkill.split('Wait for explicit agreement before running');
  assert.match(plan, /counterphase\.sh setup-check[^]*real size[^]*Not now/);
  assert.doesNotMatch(plan, /install --yes|suggest <<|\b41 MB\b/);
  assert.match(after, /counterphase\.sh install --yes[^]*agent-setup discover[^]*Ask which categories[^]*agent-setup prepare <categories> --confirmed/);
  assert.match(after, /--without-host-ai[^]*--allow-host-ai[^]*explicit yes/);
  assert.match(after, /agent-setup wait[^]*first_brief/);
  assert.match(setupSkill, /Never ask for, accept or repeat a password/);
  const readme = await fs.readFile(path.join(plugin, 'README.md'), 'utf8');
  const install = readme.slice(readme.indexOf('## Install'), readme.indexOf('## For developers'));
  for (const [, block] of install.matchAll(/```\n([^]*?)```/g)) assert.equal(block.trim().split('\n').length, 1, 'one command at a time');
  assert.doesNotMatch(readme, /reload-plugins/);
  assert.match((await fs.readFile(path.join(plugin, 'skills', claude.name, 'counterphase.sh'), 'utf8')), /\.\.\/\.\.\/counterphase\.sh" "\$@"/);
  assert.match((await fs.readFile(path.join(plugin, 'skills', 'counterphase-setup', 'counterphase.sh'), 'utf8')), /\.\.\/\.\.\/counterphase\.sh" "\$@"/);
  // The test options are not for agents.
  assert.doesNotMatch(skill, /--test-/);
  assert.doesNotMatch(setupSkill, /--test-/);
});

test('plugin: session-start helper shows one line once in Claude Code when called directly, and stays silent in Codex', options, async (t) => {
  const home = await makeHome(t);
  const script = path.join(PACKAGING, 'plugin', 'counterphase.sh');
  const data = path.join(home.env.HOME, 'plugin data');
  const start = (more = {}) => spawnSync('/bin/sh', [script, 'session-start'], { env: { ...home.env, CLAUDE_PLUGIN_ROOT: path.join(PACKAGING, 'plugin'), CLAUDE_PLUGIN_DATA: data, ...more }, encoding: 'utf8', input: '{}' }).stdout;
  assert.equal(start({ CLAUDE_PLUGIN_DATA: '' }), '', 'without a place to remember it');
  assert.equal(start({ PLUGIN_ROOT: '/x' }), '', 'not in Codex');
  assert.deepEqual(JSON.parse(start()), { systemMessage: 'To get started, type: Set up Counterphase.' });
  assert.equal(start(), '', 'never again');
  // Installed before the first start of a conversation: there is nothing to say any more, also not after it is removed.
  await fs.rm(data, { recursive: true });
  const bin = path.join(home.root, 'bin');
  await fs.mkdir(bin, { recursive: true });
  await fs.writeFile(path.join(bin, 'counterphase'), '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(start(), '');
  await fs.rm(home.root, { recursive: true });
  assert.equal(start(), '');
});

test('plugin: without Node the script refuses a wrong runtime and cleans up', options, async (t) => {
  const home = await makeHome(t);
  const script = path.join(unconfiguredPlugin, 'counterphase.sh');
  // A Linux computer may have Node in /usr/bin. These tools are all the script needs.
  const bin = path.join(home.env.HOME, 'bin');
  await fs.mkdir(bin);
  for (const name of ['awk', 'sed', 'uname', 'dirname', 'mktemp', 'curl', 'cat', 'rm', 'tar', 'gzip', 'shasum', 'sha256sum']) {
    for (const dir of ['/usr/bin', '/bin']) {
      if (await exists(path.join(dir, name))) {
        await fs.symlink(path.join(dir, name), path.join(bin, name));
        break;
      }
    }
  }
  const env = { ...home.env, PATH: bin, TMPDIR: await fs.mkdtemp(path.join(temp, 'sh-')) };
  const run = (...args) => new Promise((resolve) => {
    const child = spawn('/bin/sh', [script, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (text += chunk));
    child.on('close', (code) => resolve({ code, text }));
  });
  assert.match((await run('install', '--yes')).text, /no official download address yet/);
  assert.match((await run('serve')).text, /not installed yet/);
  assert.match((await run('open')).text, /not installed yet/);
  // An agent starts the tools with its session, also before there are any.
  const asked = spawnSync('/bin/sh', [path.join(PACKAGING, 'plugin', 'skills', 'counterphase', 'counterphase.sh'), 'mcp'], {
    env, encoding: 'utf8', input: [{ id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'x', version: '1' } } }, { method: 'notifications/initialized' }, { id: 'a-1', method: 'tools/list' }, { id: 2, method: 'tools/call', params: { name: 'x' } }].map((one) => `${JSON.stringify({ jsonrpc: '2.0', ...one })}\n`).join(''),
  });
  const answers = asked.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(answers.map(({ id }) => id), [0, 'a-1', 2]);
  assert.equal(answers[0].result.protocolVersion, '2025-06-18');
  assert.match(answers[0].result.instructions, /not installed yet/);
  assert.deepEqual([answers[1].result, Boolean(answers[2].error)], [{ tools: [] }, true]);
  assert.deepEqual([(await run('status')).code, (await run('open')).code], [0, 1]);
  for (const url of ['http://127.0.0.1:1@example.com/', 'https://example.com/']) {
    assert.match((await run('install', '--yes', '--test-source', url)).text, /must look like/);
  }
  served = releases['1.0.0'];
  const plan = await run('plan', ...home.source);
  assert.equal(plan.code, 0, plan.text);
  assert.equal(plan.text.trimEnd().split('\n').length, 3, 'quiet plan without Node is 3 wrapped lines');
  const planVerbose = await run('plan', '--verbose', ...home.source);
  assert.equal(planVerbose.code, 0, planVerbose.text);
  assert.match(planVerbose.text.replace(/\s+/g, ' '), /has none that is new enough/);
  assert.equal((await run('install', ...home.source)).code, 3);
  t.after(() => { spoil = null; });
  spoil = (name, bytes, res) => Boolean(res.end('not node'));
  served = path.join(temp, 'release-fake-node');
  await fs.mkdir(served);
  const conf = await lib.readReleaseConf();
  await fs.writeFile(path.join(served, `node-v${conf.NODE_VERSION}-${HOST_PLATFORM}.tar.gz`), 'x');
  const result = await run('install', '--yes', ...home.source);
  assert.equal(result.code, 1);
  assert.match(result.text, /does not match its published checksum/);
  assert.deepEqual(await fs.readdir(env.TMPDIR), []);
  assert.equal(await exists(home.root), false);
});

test('plugin: without Node, uninstall --delete-data safely deletes only a real default data folder with counterphase.db', options, async (t) => {
  const home = await makeHome(t);
  const script = path.join(PACKAGING, 'plugin', 'counterphase.sh');
  const bin = path.join(home.env.HOME, 'bin');
  await fs.mkdir(bin);
  for (const name of ['sed', 'uname', 'dirname', 'cat', 'rm']) {
    for (const dir of ['/usr/bin', '/bin']) {
      if (await exists(path.join(dir, name))) {
        await fs.symlink(path.join(dir, name), path.join(bin, name));
        break;
      }
    }
  }
  const usual = process.platform === 'darwin'
    ? path.join(home.env.HOME, 'Library', 'Application Support', 'Counterphase Server')
    : path.join(home.env.HOME, '.local', 'share', 'counterphase-server');
  const custom = path.join(home.env.HOME, 'Custom data');
  await fs.mkdir(custom, { recursive: true });
  await fs.writeFile(path.join(custom, 'counterphase.db'), 'custom');
  const baseEnv = { PATH: bin, HOME: home.env.HOME, TMPDIR: os.tmpdir() };
  const runWith = (extra, ...args) => new Promise((resolve) => {
    const child = spawn('/bin/sh', [script, ...args], { env: { ...baseEnv, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (text += chunk));
    child.on('close', (code) => resolve({ code, text }));
  });
  const run = (...args) => runWith({}, ...args);

  // 1. Default folder without the marker is refused and left alone.
  await fs.mkdir(usual, { recursive: true });
  await fs.writeFile(path.join(usual, 'notes.txt'), 'keep');
  const noMarker = await run('uninstall', '--yes', '--delete-data');
  assert.equal(noMarker.code, 3);
  assert.match(noMarker.text, /Counterphase is not installed\./);
  assert.equal(await exists(path.join(usual, 'notes.txt')), true);

  // 2. Default folder with a symlinked marker is refused and left alone.
  await fs.symlink(path.join(custom, 'counterphase.db'), path.join(usual, 'counterphase.db'));
  const symlinkMarker = await run('uninstall', '--yes', '--delete-data');
  assert.equal(symlinkMarker.code, 3);
  assert.equal(await exists(path.join(usual, 'notes.txt')), true);
  await fs.rm(usual, { recursive: true });

  // 3. Default folder that is itself a symlink (even to a folder with counterphase.db) is refused and left alone.
  const target = path.join(home.env.HOME, 'Elsewhere');
  await fs.mkdir(target, { recursive: true });
  await fs.writeFile(path.join(target, 'counterphase.db'), 'real');
  await fs.symlink(target, usual);
  const symlinkDir = await run('uninstall', '--yes', '--delete-data');
  assert.equal(symlinkDir.code, 3);
  assert.match(symlinkDir.text, /Counterphase is not installed\./);
  assert.equal((await fs.lstat(usual)).isSymbolicLink(), true);
  assert.equal(await exists(path.join(target, 'counterphase.db')), true);
  await fs.unlink(usual);

  // 4. With COUNTERPHASE_DATA_DIR set, the default folder with a decoy database survives byte for byte and only the named folder goes.
  await fs.mkdir(usual, { recursive: true });
  await fs.writeFile(path.join(usual, 'counterphase.db'), 'decoy-default-bytes');
  const customWiped = await runWith({ COUNTERPHASE_DATA_DIR: custom }, 'uninstall', '--yes', '--delete-data');
  assert.equal(customWiped.code, 0, customWiped.text);
  assert.equal(await exists(custom), false, 'named COUNTERPHASE_DATA_DIR is deleted');
  assert.equal(await fs.readFile(path.join(usual, 'counterphase.db'), 'utf8'), 'decoy-default-bytes', 'default folder survives byte for byte');

  // 5. Real default folder with counterphase.db (COUNTERPHASE_DATA_DIR unset): without --yes exits 3 and keeps it; with --yes deletes it.
  const dry = await run('uninstall', '--delete-data');
  assert.equal(dry.code, 3);
  assert.equal(dry.text, `Counterphase is already removed. Delete all remaining data in:\n  ${usual}\nThis cannot be undone.\nNothing was changed. Ask the user first. After they agree, run the\nsame command with --yes.\n`);
  assert.equal(await exists(usual), true);

  const wiped = await run('uninstall', '--yes', '--delete-data');
  assert.equal(wiped.code, 0, wiped.text);
  const expectedSecretsTail = process.platform === 'darwin'
    ? 'Saved mail/calendar passwords, sign-ins, and API keys (AI, X, Todoist)\nremain in macOS Keychain under app.counterphase.server.\nRemove them in Keychain Access (search "app.counterphase.server").\n'
    : 'Saved mail/calendar passwords, sign-ins, and API keys (AI, X, Todoist)\nremain in your desktop keyring under app.counterphase.server.\nRemove them in Passwords and Keys, or run:\n  secret-tool clear service app.counterphase.server\n';
  assert.equal(wiped.text, `Counterphase was already removed. Your data is deleted:\n  ${usual}\n${expectedSecretsTail}`);
  assert.equal(await exists(usual), false);

  // 6. Running again after deletion reports not installed.
  const again = await run('uninstall', '--yes', '--delete-data');
  assert.equal(again.code, 3);
  assert.match(again.text, /Counterphase is not installed\./);
});

test('packaging: Windows gets a runtime with .exe and a launcher for cmd', options, async () => {
  const { defaultInstallDir, launcherText } = await load('plugin', 'lib', 'installation.mjs');
  const { buildRelease } = await load('build-release.mjs');
  assert.match(defaultInstallDir({ env: { LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }, platform: 'win32', home: 'C:\\Users\\x' }), /AppData\\Local.Counterphase Program$/);
  const text = launcherText('win32-x64');
  assert.doesNotMatch(text, /[^\r]\n/);
  assert.match(text, /set \/p version=<"%root%\\current"/);
  assert.match(text, /"%app%\\runtime\\bin\\node\.exe" "%script%" %\*/);
  const outDir = path.join(temp, 'release-windows');
  const manifest = await buildRelease({ outDir, privateKey: keys.privateKey, version: '1.0.0', platforms: ['win32-x64'], getRuntime: async () => ({ node: Buffer.from('MZ'), license: Buffer.from('x') }) });
  const dir = path.join(temp, 'unpacked-windows');
  await lib.unpackArchive(path.join(outDir, manifest.platforms['win32-x64'].name), dir);
  const { files } = await lib.verifyUnpacked(dir, { version: '1.0.0', platform: 'win32-x64' });
  assert.ok(files['runtime/bin/node.exe'] && files['packaging/plugin/installer.mjs'] && files['web/server/commands/mcp.mjs']);
  assert.ok(!Object.keys(files).some((name) => /tests|skills|-plugin\//.test(name)));
  assert.equal((await lib.readReleaseConf(path.join(dir, 'packaging', 'plugin', 'release.conf'))).MIN_VERSION, '1.0.0');
});

test('packaging: version floor refuses old signed manifests on plan, install and update, checks signature first, and leaves rollback alone', options, async (t) => {
  const floor = (await fs.readFile(path.join(PACKAGING, 'VERSION'), 'utf8')).trim();
  const { openInstallation } = await load('plugin', 'lib', 'installation.mjs');

  // Unit checks: signature is verified before the version floor is read.
  const oldBytes = await fs.readFile(path.join(releases['0.0.1'], 'manifest.json'));
  const oldSig = await fs.readFile(path.join(releases['0.0.1'], 'manifest.json.sig'), 'utf8');
  const floorBytes = await fs.readFile(path.join(releases['at-floor'], 'manifest.json'));
  const floorSig = await fs.readFile(path.join(releases['at-floor'], 'manifest.json.sig'), 'utf8');
  const newerBytes = await fs.readFile(path.join(releases['1.0.0'], 'manifest.json'));
  const newerSig = await fs.readFile(path.join(releases['1.0.0'], 'manifest.json.sig'), 'utf8');
  assert.throws(() => lib.openManifest(oldBytes, 'AAAA', [keys.publicKey], { minVersion: floor }), { code: 'bad_signature' });
  assert.throws(() => lib.openManifest(oldBytes, oldSig, [keys.publicKey], { minVersion: floor }), { code: 'below_floor' });
  assert.equal(lib.openManifest(floorBytes, floorSig, [keys.publicKey], { minVersion: floor }).version, floor);
  assert.equal(lib.openManifest(newerBytes, newerSig, [keys.publicKey], { minVersion: floor }).version, '1.0.0');

  // Invalid MIN_VERSION in release.conf is refused.
  const badConf = path.join(temp, 'bad-min-version.conf');
  await fs.writeFile(badConf, 'MIN_VERSION=not-a-version\n');
  await assert.rejects(lib.resolveReleaseSource({ testSource: `http://127.0.0.1:${site.address().port}/`, testKey: path.join(temp, 'test.pub'), confFile: badConf }), { code: 'bad_min_version' });

  // First install & plan: old signed manifest refused, bad signature still refused first.
  const fresh = await makeHome(t);
  t.after(() => { spoil = null; });
  served = releases['0.0.1'];
  for (const cmd of [['plan'], ['install', '--yes']]) {
    const res = await fresh.installer(...cmd, ...fresh.source);
    assert.equal(res.code, 1, cmd.join(' '));
    assert.match(res.text.replace(/\s+/g, ' '), /but this plugin only accepts .* or newer\. Nothing was changed\./);
    assert.equal(await exists(fresh.root), false);
  }
  spoil = (name, bytes, res) => name === 'manifest.json.sig' && Boolean(res.end('AAAA'));
  for (const cmd of [['plan'], ['install', '--yes']]) {
    const res = await fresh.installer(...cmd, ...fresh.source);
    assert.equal(res.code, 1, `bad sig ${cmd.join(' ')}`);
    assert.match(res.text, /not signed by Counterphase/);
  }
  spoil = null;

  // Equal to floor is accepted on plan and first install.
  served = releases['at-floor'];
  assert.equal((await fresh.installer('plan', ...fresh.source)).code, 0);
  const atFloorInstall = await fresh.installer('install', '--yes', ...fresh.source);
  assert.equal(atFloorInstall.code, 0, atFloorInstall.text);
  assert.equal(await fresh.version('current'), floor);

  // Update from a version older than the floor: an intermediate old release (0.0.2) is refused,
  // equal to floor (at-floor) is accepted, and rollback back to 0.0.1 is unaffected.
  const home = await makeHome(t);
  const oldSource = { baseUrl: `http://127.0.0.1:${site.address().port}/`, keys: [keys.publicKey], isTest: true };
  served = releases['0.0.1'];
  const oldManifest = await lib.fetchManifest(oldSource);
  await openInstallation({ root: home.root, platform: HOST_PLATFORM }).install({ source: oldSource, manifest: oldManifest, entry: lib.pickArchive(oldManifest, HOST_PLATFORM) });
  assert.equal(await home.version('current'), '0.0.1');

  served = releases['0.0.2'];
  const planOld = await home.installer('plan', ...home.source);
  assert.equal(planOld.code, 1);
  assert.match(planOld.text.replace(/\s+/g, ' '), /but this plugin only accepts .* or newer\. Nothing was changed\./);
  const updateOld = await home.installer('update', '--yes', ...home.source);
  assert.equal(updateOld.code, 1);
  assert.match(updateOld.text.replace(/\s+/g, ' '), /but this plugin only accepts .* or newer\. Nothing was changed\./);
  assert.equal(await home.version('current'), '0.0.1');

  spoil = (name, bytes, res) => name === 'manifest.json.sig' && Boolean(res.end('AAAA'));
  const updateBadSig = await home.installer('update', '--yes', ...home.source);
  assert.equal(updateBadSig.code, 1);
  assert.match(updateBadSig.text, /not signed by Counterphase/);
  spoil = null;

  // Initialise data on 0.0.1 so the update backs up the database and module file before moving to the floor version.
  await (await openFeedStore({ dataDir: home.data })).close();
  await fs.mkdir(path.join(home.data, 'modules'), { recursive: true });
  await fs.writeFile(path.join(home.data, 'modules', 'mine.json'), '{"v":"0.0.1"}');

  served = releases['at-floor'];
  const updateFloor = await home.installer('update', '--yes', ...home.source);
  assert.equal(updateFloor.code, 0, updateFloor.text);
  assert.deepEqual([await home.version('current'), await home.version('previous')], [floor, '0.0.1']);

  // Change data on the newer version, then roll back through counterphase.sh with --restore-data:
  // the floor never applies to rollback, and the backup from the below-floor previous version still works.
  await fs.writeFile(path.join(home.data, 'modules', 'mine.json'), '{"v":"at-floor"}');
  const script = path.join(PACKAGING, 'plugin', 'counterphase.sh');
  const pluginSh = (...args) => new Promise((resolve) => {
    const child = spawn('/bin/sh', [script, ...args], { env: home.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', (chunk) => (text += chunk));
    child.stderr.on('data', (chunk) => (text += chunk));
    child.on('close', (code) => resolve({ code, text }));
  });
  const back = await pluginSh('rollback', '--yes', '--restore-data');
  assert.equal(back.code, 0, back.text);
  assert.deepEqual([await home.version('current'), await home.version('previous')], ['0.0.1', floor]);
  assert.equal(await fs.readFile(path.join(home.data, 'modules', 'mine.json'), 'utf8'), '{"v":"0.0.1"}');

  // After rollback, the next normal update to a version at or above the floor still works,
  // stops a running server, writes a before-<version> backup and keeps previous.
  served = releases['at-floor'];
  const updateAgainAtFloor = await pluginSh('update', '--yes', ...home.source);
  assert.equal(updateAgainAtFloor.code, 0, updateAgainAtFloor.text);
  assert.deepEqual([await home.version('current'), await home.version('previous')], [floor, '0.0.1']);
  const running = await home.serve();
  served = releases['1.0.0'];
  const updateAboveFloor = await pluginSh('update', '--yes', ...home.source);
  assert.equal(updateAboveFloor.code, 0, updateAboveFloor.text);
  assert.equal(await running.ended, 0, 'counterphase.sh update stops the running server');
  assert.deepEqual([await home.version('current'), await home.version('previous')], ['1.0.0', floor]);
  assert.ok((await fs.readdir(path.join(home.data, 'backups'))).some((name) => name.endsWith('-before-1.0.0')));
});
