/** Fake-home data-loss regression tests for counterphase.sh, counterphase.ps1 and lib/installation.mjs. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { assertSafeDataDir, resolveDataDir } from '../../packaging/plugin/lib/installation.mjs';
import { REPO_ONLY_SKIP, REPO_ROOT } from './repo-checkout.mjs';

const PLUGIN = path.join(REPO_ROOT, 'packaging', 'plugin');
const SH_SCRIPT = path.join(PLUGIN, 'counterphase.sh');
const PS1_SCRIPT = path.join(PLUGIN, 'counterphase.ps1');
const skipUnix = REPO_ONLY_SKIP || (process.platform === 'win32' ? 'macOS and Linux only' : false);
const exists = (file) => fs.access(file).then(() => true, () => false);

async function makeNoNodeBin(dir, { fakeUname } = {}) {
  await fs.mkdir(dir, { recursive: true });
  for (const name of ['sed', 'uname', 'dirname', 'cat', 'rm']) {
    if (name === 'uname' && fakeUname) continue;
    for (const folder of ['/usr/bin', '/bin']) {
      if (await exists(path.join(folder, name))) {
        await fs.symlink(path.join(folder, name), path.join(dir, name));
        break;
      }
    }
  }
  if (fakeUname) {
    await fs.writeFile(path.join(dir, 'uname'), `#!/bin/sh\necho "${fakeUname}"\n`, { mode: 0o755 });
  }
}

function runSh(args, env) {
  return new Promise((resolve) => {
    const child = spawn('/bin/sh', [SH_SCRIPT, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', (chunk) => { text += chunk; });
    child.stderr.on('data', (chunk) => { text += chunk; });
    child.once('close', (code) => resolve({ code, text }));
  });
}

test('data-loss guard (counterphase.sh): COUNTERPHASE_DATA_DIR protects default folder byte-for-byte and honours XDG_DATA_HOME and safety checks', { skip: skipUnix }, async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-dataloss-sh-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

  const home = path.join(temp, 'home');
  const bin = path.join(temp, 'bin');
  await fs.mkdir(home, { recursive: true });
  await makeNoNodeBin(bin);

  const defaultData = process.platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support', 'Counterphase Server')
    : path.join(home, '.local', 'share', 'counterphase-server');
  const decoyBytes = Buffer.from('DECOY-DEFAULT-DB-0123456789abcdef\n');
  await fs.mkdir(defaultData, { recursive: true });
  await fs.writeFile(path.join(defaultData, 'counterphase.db'), decoyBytes);

  const namedData = path.join(home, 'chosen-data');
  await fs.mkdir(namedData, { recursive: true });
  await fs.writeFile(path.join(namedData, 'counterphase.db'), 'named-db');

  const programDir = path.join(home, 'Program');
  const baseEnv = { PATH: bin, HOME: home, TMPDIR: temp, COUNTERPHASE_INSTALL_DIR: programDir };

  // 1. COUNTERPHASE_DATA_DIR set, without --yes: asks about named folder; BOTH folders untouched.
  const dryNamed = await runSh(['uninstall', '--delete-data'], { ...baseEnv, COUNTERPHASE_DATA_DIR: namedData });
  assert.equal(dryNamed.code, 3);
  assert.ok(dryNamed.text.includes(namedData));
  assert.equal(await exists(namedData), true);
  assert.deepEqual(await fs.readFile(path.join(defaultData, 'counterphase.db')), decoyBytes);

  // 2. COUNTERPHASE_DATA_DIR set, with --yes: ONLY named folder goes; default folder survives byte-for-byte.
  const delNamed = await runSh(['uninstall', '--delete-data', '--yes'], { ...baseEnv, COUNTERPHASE_DATA_DIR: namedData });
  assert.equal(delNamed.code, 0, delNamed.text);
  assert.equal(await exists(namedData), false, 'named COUNTERPHASE_DATA_DIR is deleted');
  assert.deepEqual(await fs.readFile(path.join(defaultData, 'counterphase.db')), decoyBytes, 'default decoy database survives byte for byte');

  // 3. Dangerous COUNTERPHASE_DATA_DIR targets ($HOME, /, parent of program folder) are ALWAYS refused even with counterphase.db.
  await fs.writeFile(path.join(home, 'counterphase.db'), 'home-decoy');
  const tryHome = await runSh(['uninstall', '--delete-data', '--yes'], { ...baseEnv, COUNTERPHASE_DATA_DIR: home });
  assert.equal(tryHome.code, 3);
  assert.equal(await exists(path.join(home, 'counterphase.db')), true, '$HOME must never be deleted');

  const parentOfProgram = path.join(home, 'nested');
  const nestedProgram = path.join(parentOfProgram, 'Program');
  await fs.mkdir(parentOfProgram, { recursive: true });
  await fs.writeFile(path.join(parentOfProgram, 'counterphase.db'), 'parent-decoy');
  const tryParent = await runSh(['uninstall', '--delete-data', '--yes'], {
    ...baseEnv,
    COUNTERPHASE_INSTALL_DIR: nestedProgram,
    COUNTERPHASE_DATA_DIR: parentOfProgram,
  });
  assert.equal(tryParent.code, 3);
  assert.equal(await exists(path.join(parentOfProgram, 'counterphase.db')), true, 'parent of program folder must never be deleted');

  const tryRoot = await runSh(['uninstall', '--delete-data', '--yes'], { ...baseEnv, COUNTERPHASE_DATA_DIR: '/' });
  assert.equal(tryRoot.code, 3);

  // 4. Linux XDG_DATA_HOME is honoured when COUNTERPHASE_DATA_DIR is unset; ~/.local/share/counterphase-server decoy survives.
  const binLinux = path.join(temp, 'bin-linux');
  await makeNoNodeBin(binLinux, { fakeUname: 'Linux' });
  const linuxDefault = path.join(home, '.local', 'share', 'counterphase-server');
  const xdgBase = path.join(home, 'xdg-data');
  const xdgData = path.join(xdgBase, 'counterphase-server');
  await fs.mkdir(linuxDefault, { recursive: true });
  await fs.writeFile(path.join(linuxDefault, 'counterphase.db'), decoyBytes);
  await fs.mkdir(xdgData, { recursive: true });
  await fs.writeFile(path.join(xdgData, 'counterphase.db'), 'xdg-db');

  const delXdg = await runSh(['uninstall', '--delete-data', '--yes'], {
    PATH: binLinux, HOME: home, TMPDIR: temp, COUNTERPHASE_INSTALL_DIR: programDir, XDG_DATA_HOME: xdgBase,
  });
  assert.equal(delXdg.code, 0, delXdg.text);
  assert.equal(await exists(xdgData), false, 'XDG_DATA_HOME/counterphase-server is deleted');
  assert.deepEqual(await fs.readFile(path.join(linuxDefault, 'counterphase.db')), decoyBytes, '~/.local/share decoy survives byte for byte');

  // 5. COUNTERPHASE_DATA_DIR unset: default folder survives without --delete-data --yes, and goes ONLY with --delete-data --yes.
  const noFlag = await runSh(['uninstall', '--yes'], baseEnv);
  assert.equal(noFlag.code, 3);
  assert.deepEqual(await fs.readFile(path.join(defaultData, 'counterphase.db')), decoyBytes);

  const noYes = await runSh(['uninstall', '--delete-data'], baseEnv);
  assert.equal(noYes.code, 3);
  assert.deepEqual(await fs.readFile(path.join(defaultData, 'counterphase.db')), decoyBytes);

  const delDefault = await runSh(['uninstall', '--delete-data', '--yes'], baseEnv);
  assert.equal(delDefault.code, 0, delDefault.text);
  assert.equal(await exists(defaultData), false, 'default folder deleted only with --delete-data --yes');
});

test('data-loss guard (lib/installation.mjs): resolveDataDir and assertSafeDataDir honour COUNTERPHASE_DATA_DIR, XDG_DATA_HOME and safety checks', { skip: REPO_ONLY_SKIP }, async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-dataloss-mjs-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));

  const home = path.join(temp, 'home');
  const program = path.join(home, 'app', 'Program');
  const safeData = path.join(home, 'safe-data');
  await fs.mkdir(safeData, { recursive: true });
  await fs.writeFile(path.join(safeData, 'counterphase.db'), 'db');

  assert.equal(resolveDataDir({ env: { COUNTERPHASE_DATA_DIR: safeData }, platform: 'darwin', home }), safeData);
  assert.equal(resolveDataDir({ env: { COUNTERPHASE_DATA_DIR: safeData }, platform: 'win32', home }), safeData);
  assert.equal(resolveDataDir({ env: { XDG_DATA_HOME: path.join(home, 'xdg') }, platform: 'linux', home }), path.join(home, 'xdg', 'counterphase-server'));
  assert.equal(resolveDataDir({ env: {}, platform: 'linux', home }), path.join(home, '.local', 'share', 'counterphase-server'));
  assert.equal(resolveDataDir({ env: {}, platform: 'darwin', home }), path.join(home, 'Library', 'Application Support', 'Counterphase Server'));

  // Safe directory passes.
  await assertSafeDataDir(safeData, program, { requireDb: true, home });

  // Refuses /, $HOME, parent of program, symlink dir, symlink counterphase.db, missing db when required.
  await assert.rejects(assertSafeDataDir(path.parse(temp).root, program, { home }), { code: 'unsafe_data_dir' });
  await assert.rejects(assertSafeDataDir(home, program, { home }), { code: 'unsafe_data_dir' });
  await assert.rejects(assertSafeDataDir(path.join(home, 'app'), program, { home }), { code: 'unsafe_data_dir' });

  if (process.platform !== 'win32') {
    const linkDir = path.join(home, 'link-dir');
    await fs.symlink(safeData, linkDir);
    await assert.rejects(assertSafeDataDir(linkDir, program, { home }), { code: 'unsafe_data_dir' });

    const dirWithLinkDb = path.join(home, 'dir-link-db');
    await fs.mkdir(dirWithLinkDb, { recursive: true });
    await fs.symlink(path.join(safeData, 'counterphase.db'), path.join(dirWithLinkDb, 'counterphase.db'));
    await assert.rejects(assertSafeDataDir(dirWithLinkDb, program, { home }), { code: 'unsafe_data_dir' });
  }

  const noDbDir = path.join(home, 'no-db');
  await fs.mkdir(noDbDir, { recursive: true });
  await assert.rejects(assertSafeDataDir(noDbDir, program, { requireDb: true, home }), { code: 'unsafe_data_dir' });
});

test('data-loss guard (counterphase.ps1): single Resolve-DataDir and Test-SafeDataDir honour COUNTERPHASE_DATA_DIR and refuse symlinks, roots, home and program parents', { skip: REPO_ONLY_SKIP }, async () => {
  const ps1 = await fs.readFile(PS1_SCRIPT, 'utf8');
  assert.match(ps1, /function Resolve-DataDir\b/);
  assert.match(ps1, /if \(\$env:COUNTERPHASE_DATA_DIR\)/);
  assert.match(ps1, /function Test-SafeDataDir\b/);
  assert.match(ps1, /ReparsePoint/);
  assert.match(ps1, /counterphase\.db/);
  assert.match(ps1, /GetPathRoot/);
  assert.match(ps1, /\$HOME,\s*\$env:USERPROFILE,\s*\$env:LOCALAPPDATA,\s*\$programRoot/);
  assert.match(ps1, /\$dataDir = Resolve-DataDir\s+if \(Test-SafeDataDir \$dataDir \$root\)/);
});

test('data-loss guard (counterphase.ps1 on Windows): COUNTERPHASE_DATA_DIR protects default folder byte-for-byte in a fake HOME', { skip: REPO_ONLY_SKIP || process.platform !== 'win32' }, async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-dataloss-ps1-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const localApp = path.join(temp, 'LocalAppData');
  const defaultData = path.join(localApp, 'Counterphase Server');
  const namedData = path.join(temp, 'chosen-data');
  const decoyBytes = Buffer.from('WIN-DECOY-DEFAULT-DB\n');
  await fs.mkdir(defaultData, { recursive: true });
  await fs.writeFile(path.join(defaultData, 'counterphase.db'), decoyBytes);
  await fs.mkdir(namedData, { recursive: true });
  await fs.writeFile(path.join(namedData, 'counterphase.db'), 'named');
  const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const runPs = (extra, args) => new Promise((resolve) => {
    const child = spawn(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1_SCRIPT, ...args], {
      env: { SystemRoot: process.env.SystemRoot, PATH: process.env.SystemRoot + '\\System32', HOME: temp, USERPROFILE: temp, LOCALAPPDATA: localApp, COUNTERPHASE_INSTALL_DIR: path.join(temp, 'Program'), ...extra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let text = '';
    child.stdout.on('data', (d) => { text += d; });
    child.stderr.on('data', (d) => { text += d; });
    child.once('close', (code) => resolve({ code, text }));
  });
  const resNamed = await runPs({ COUNTERPHASE_DATA_DIR: namedData }, ['uninstall', '--delete-data', '--yes']);
  assert.equal(resNamed.code, 0, resNamed.text);
  assert.equal(await exists(namedData), false);
  assert.deepEqual(await fs.readFile(path.join(defaultData, 'counterphase.db')), decoyBytes);

  const resDefault = await runPs({}, ['uninstall', '--delete-data', '--yes']);
  assert.equal(resDefault.code, 0, resDefault.text);
  assert.equal(await exists(defaultData), false);
});
