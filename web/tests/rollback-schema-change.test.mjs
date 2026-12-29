/**
 * Rollback with `--restore-data` across a schema version change (`PRAGMA user_version`).
 * Builds two signed trial releases served from 127.0.0.1 in isolated scratch directories with a fake HOME.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { buildRelease, officialRuntime } from '../../packaging/build-release.mjs';
import { currentPlatform, readReleaseConf } from '../../packaging/plugin/lib/release.mjs';
import { DATABASE_FILE, SCHEMA_VERSION } from '../server/database.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { REPO_ONLY_SKIP, REPO_ROOT } from './repo-checkout.mjs';

const skip = REPO_ONLY_SKIP || (process.platform === 'win32' ? 'macOS and Linux only' : false);
const PLUGIN_SCRIPT = path.join(REPO_ROOT, 'packaging', 'plugin', 'counterphase.sh');

const runCmd = (file, args, env) => new Promise((resolve) => {
  const child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (code) => resolve({ code, stdout, stderr }));
});

const readUserVersion = (dbFile) => {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return Number(db.prepare('PRAGMA user_version').get().user_version);
  } finally {
    db.close();
  }
};

const readTables = (dbFile) => {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => name);
  } finally {
    db.close();
  }
};

const readNoteIds = (dbFile) => {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return db.prepare('SELECT id FROM notes ORDER BY id').all().map(({ id }) => id);
  } finally {
    db.close();
  }
};

test('rollback --restore-data across a schema bump restores the old version with its schema untouched', { skip, timeout: 180_000 }, async (t) => {
  const platform = currentPlatform();
  const conf = await readReleaseConf();
  const runtimeName = `node-v${conf.NODE_VERSION}-${platform}.tar.gz`;
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-rollback-schema-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const keys = crypto.generateKeyPairSync('ed25519');
  const pubFile = path.join(temp, 'release.pub');
  await fs.writeFile(pubFile, keys.publicKey.export({ type: 'spki', format: 'pem' }));

  await officialRuntime(platform, conf);
  const rel910 = path.join(temp, '9.1.0');
  const rel920 = path.join(temp, '9.2.0');

  // Give 9.2.0 a newer schema step (one more than now) that adds a table only the newer version knows.
  const dbSrc = await fs.readFile(path.join(REPO_ROOT, 'web', 'server', 'database.mjs'), 'utf8');
  const marker = 'const STEPS = [';
  const start = dbSrc.indexOf(marker);
  const end = dbSrc.indexOf('];', start);
  assert.ok(start >= 0 && end > start, 'Expected STEPS array in database.mjs');
  const dbSrcV3 = `${dbSrc.slice(0, end)}, 'CREATE TABLE IF NOT EXISTS rollback_test_v3 (id TEXT PRIMARY KEY);'\n${dbSrc.slice(end)}`;

  await buildRelease({ outDir: rel910, privateKey: keys.privateKey, version: '9.1.0', platforms: [platform] });
  await buildRelease({
    outDir: rel920,
    privateKey: keys.privateKey,
    version: '9.2.0',
    platforms: [platform],
    overrides: { 'web/server/database.mjs': dbSrcV3 },
  });

  let servedDir = rel910;
  const cacheDir = path.join(process.env.COUNTERPHASE_BUILD_CACHE || path.join(os.homedir(), '.cache', 'counterphase-build'), `node-v${conf.NODE_VERSION}`);
  const site = http.createServer(async (req, res) => {
    const name = path.basename(req.url || '');
    const file = name === runtimeName ? path.join(cacheDir, name) : path.join(servedDir, name);
    const bytes = await fs.readFile(file).catch(() => null);
    if (!bytes) return res.writeHead(404).end();
    res.writeHead(200).end(bytes);
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => site.close(resolve)));

  const installDir = path.join(temp, 'install');
  const dataDir = path.join(temp, 'data');
  const fakeHome = path.join(temp, 'home');
  await fs.mkdir(fakeHome, { recursive: true, mode: 0o700 });
  const env = {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: fakeHome,
    TMPDIR: temp,
    COUNTERPHASE_INSTALL_DIR: installDir,
    COUNTERPHASE_DATA_DIR: dataDir,
  };
  const sourceArgs = ['--test-source', `http://127.0.0.1:${site.address().port}/`, '--test-key', pubFile];
  const dbFile = path.join(dataDir, DATABASE_FILE);
  const currentVersion = () => fs.readFile(path.join(installDir, 'current'), 'utf8').then((s) => s.trim());

  // 1. Install 9.1.0 (schema v2) and seed user notes.
  const inst = await runCmd('sh', [PLUGIN_SCRIPT, 'install', '--yes', ...sourceArgs], env);
  assert.equal(inst.code, 0, inst.stdout + inst.stderr);
  assert.equal(await currentVersion(), '9.1.0');

  const storeV2 = await openFeedStore({ dataDir });
  try {
    await storeV2.applyChanges({
      notes: [
        { id: 'note-local-keepv2', title: 'Keep across rollback', body: 'Pre-update note content.' },
        { id: 'note-local-delv3', title: 'Deleted after update', body: 'Should stay deleted on rollback.' },
      ],
    });
  } finally {
    await storeV2.close();
  }
  const initialVersion = readUserVersion(dbFile);
  assert.equal(initialVersion, SCHEMA_VERSION);
  assert.deepEqual(readNoteIds(dbFile), ['note-local-delv3', 'note-local-keepv2']);

  // 2. Update to 9.2.0 (schema v3): self-check upgrades the DB by one step.
  servedDir = rel920;
  const upd = await runCmd('sh', [PLUGIN_SCRIPT, 'update', '--yes', ...sourceArgs], env);
  assert.equal(upd.code, 0, upd.stdout + upd.stderr);
  assert.equal(await currentVersion(), '9.2.0');
  assert.equal(readUserVersion(dbFile), SCHEMA_VERSION + 1);
  assert.ok(readTables(dbFile).includes('rollback_test_v3'), 'Expected v3 table after update');

  // Delete one note while on 9.2.0 to prove intentional deletion still holds after rollback --restore-data.
  const v3FeedStoreMod = await import(path.join(installDir, 'versions', '9.2.0', 'web', 'server', 'feed-store.mjs'));
  const storeV3 = await v3FeedStoreMod.openFeedStore({ dataDir });
  try {
    await storeV3.applyChanges({ deletedNotes: ['note-local-delv3'] });
  } finally {
    await storeV3.close();
  }
  assert.deepEqual(readNoteIds(dbFile), ['note-local-keepv2']);

  // 3. Rollback WITHOUT --restore-data must refuse safely (v3 DB cannot open in v2 binary).
  const rbNoRestore = await runCmd('sh', [PLUGIN_SCRIPT, 'rollback', '--yes'], env);
  assert.notEqual(rbNoRestore.code, 0, 'Expected rollback without --restore-data to refuse v3 DB');
  assert.equal(await currentVersion(), '9.2.0');
  assert.equal(readUserVersion(dbFile), SCHEMA_VERSION + 1);

  // 4. Rollback WITH --restore-data must restore the pre-update v2 DB untouched by v3 migrations.
  const rbRestore = await runCmd('sh', [PLUGIN_SCRIPT, 'rollback', '--restore-data', '--yes'], env);
  assert.equal(rbRestore.code, 0, `rollback --restore-data failed:\nstdout: ${rbRestore.stdout}\nstderr: ${rbRestore.stderr}`);
  assert.equal(await currentVersion(), '9.1.0');
  assert.equal(readUserVersion(dbFile), SCHEMA_VERSION, 'Restored DB must stay at the older schema, not be migrated again');
  assert.ok(!readTables(dbFile).includes('rollback_test_v3'), 'v3-only table must not be present in restored v2 DB');
  assert.deepEqual(readNoteIds(dbFile), ['note-local-keepv2'], 'Pre-update note must remain intact and post-update deletion must stay deleted');
});
