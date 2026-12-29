/** Regression tests for Windows and WSL terminal setup fixes (items 2 through 6). */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { howToRun, INSTALLER_WORDS } from '../../packaging/plugin/installer.mjs';
import { launcherText, removeProgramEntries } from '../../packaging/plugin/lib/installation.mjs';
import { createService, run as runService, WSL_SERVICE_NOTE } from '../server/commands/service.mjs';
import { REPO_ONLY_SKIP, REPO_ROOT } from './repo-checkout.mjs';
import { createCredentialStore } from '../server/credentials.mjs';

const PLUGIN = path.join(REPO_ROOT, 'packaging', 'plugin');
const PS1_SCRIPT = path.join(PLUGIN, 'counterphase.ps1');
const INSTALL_PS1 = path.join(PLUGIN, 'install.ps1');
const exists = (file) => fs.access(file).then(() => true, () => false);

test('item 2: removeProgramEntries deletes and verifies removal synchronously, handles locked Windows node.exe honestly, and fails if control files remain', { skip: REPO_ONLY_SKIP }, async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-win-uninstall-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));

  async function seedInstall(dir) {
    await fs.mkdir(path.join(dir, 'bin'), { recursive: true });
    await fs.mkdir(path.join(dir, 'versions', '9.0.0', 'runtime', 'bin'), { recursive: true });
    await fs.mkdir(path.join(dir, 'versions', '9.0.0', 'web'), { recursive: true });
    await fs.mkdir(path.join(dir, 'logs'), { recursive: true });
    await fs.writeFile(path.join(dir, 'install.json'), '{"format":"counterphase-install-1"}\n');
    await fs.writeFile(path.join(dir, 'current'), '9.0.0\n');
    await fs.writeFile(path.join(dir, 'previous'), '8.0.0\n');
    await fs.writeFile(path.join(dir, 'bin', 'counterphase.cmd'), '@echo off\r\n');
    await fs.writeFile(path.join(dir, 'versions', '9.0.0', 'runtime', 'bin', 'node.exe'), 'MZ');
    await fs.writeFile(path.join(dir, 'versions', '9.0.0', 'web', 'counterphase.mjs'), '// app');
  }

  // A. External node.exe: removes everything synchronously and returns remainingRoot: null.
  const rootA = path.join(temp, 'prog-a');
  await seedInstall(rootA);
  const resA = await removeProgramEntries({ root: rootA, platform: 'win32-x64', execPath: path.join(temp, 'external-node.exe') });
  assert.equal(resA.remainingRoot, null);
  assert.deepEqual(await fs.readdir(rootA), [], 'all entries inside program folder are removed synchronously');

  // B. Running node.exe inside root with simulated EBUSY lock on node.exe:
  // control files (bin, current, previous, install.json) and unlocked files ARE removed; remainingRoot is reported honestly.
  const rootB = path.join(temp, 'prog-b');
  await seedInstall(rootB);
  const lockedExe = path.join(rootB, 'versions', '9.0.0', 'runtime', 'bin', 'node.exe');
  const stubRm = async (target, opts) => {
    const resolved = path.resolve(target);
    if (resolved === lockedExe || lockedExe.startsWith(resolved + path.sep)) {
      const err = new Error('resource busy');
      err.code = 'EBUSY';
      throw err;
    }
    return fs.rm(target, opts);
  };
  const resB = await removeProgramEntries({ root: rootB, platform: 'win32-x64', rm: stubRm, execPath: lockedExe });
  assert.equal(resB.remainingRoot, rootB);
  for (const gone of ['bin', 'current', 'previous', 'install.json', 'logs']) {
    assert.equal(await exists(path.join(rootB, gone)), false, `${gone} must be removed even when node.exe is locked`);
  }
  assert.equal(await exists(path.join(rootB, 'versions', '9.0.0', 'web', 'counterphase.mjs')), false, 'unlocked files in versions are removed');
  assert.equal(await exists(lockedExe), true, 'only the simulated locked executable remains');

  // C. If a control file refuses to delete, removeProgramEntries MUST fail (never claim success).
  const rootC = path.join(temp, 'prog-c');
  await seedInstall(rootC);
  await assert.rejects(
    removeProgramEntries({
      root: rootC,
      platform: 'win32-x64',
      rm: async (target, opts) => { if (path.basename(target) !== 'current') return fs.rm(target, opts); },
      execPath: path.join(temp, 'external-node.exe'),
    }),
    { code: 'uninstall_incomplete' },
  );

  // D. CMD launcher and counterphase.ps1 clean up synchronously after node.exe exits; no detached PowerShell helper remains.
  const cmd = launcherText('win32-x64');
  assert.match(cmd, /COUNTERPHASE_UNINSTALL_PARENT=1/);
  assert.match(cmd, /if not exist "%root%\\current" if not exist "%root%\\install\.json"/);
  assert.match(cmd, /rmdir \/s \/q "%root%"/);
  const installSrc = await fs.readFile(path.join(PLUGIN, 'lib', 'installation.mjs'), 'utf8');
  assert.doesNotMatch(installSrc, /removeAfterExit/, 'broken detached PowerShell helper is removed');
  const ps1Src = await fs.readFile(PS1_SCRIPT, 'utf8');
  assert.match(ps1Src, /COUNTERPHASE_UNINSTALL_PARENT = '1'/);
  assert.match(ps1Src, /Complete-UninstallCleanup \$root/);
});

test('item 3: Windows installer messages use counterphase.ps1 / counterphase.cmd and never counterphase.sh', { skip: REPO_ONLY_SKIP }, async () => {
  const winInstall = { launcher: 'C:\\Users\\cp-test\\AppData\\Local\\Counterphase Program\\bin\\counterphase.cmd' };
  const macInstall = { launcher: '/Users/cp-test/Library/Application Support/Counterphase Program/bin/counterphase' };

  const winNonTtyOpen = howToRun(winInstall, 'open', { isTty: false, platform: 'win32' });
  const winNonTtyRollback = howToRun(winInstall, 'rollback', { isTty: false, platform: 'win32' });
  const winTtyOpen = howToRun(winInstall, 'open', { isTty: true, platform: 'win32' });

  assert.equal(winNonTtyOpen, 'powershell -NoProfile -ExecutionPolicy Bypass -File counterphase.ps1 open');
  assert.equal(winNonTtyRollback, 'powershell -NoProfile -ExecutionPolicy Bypass -File counterphase.ps1 rollback');
  assert.equal(winTtyOpen, `"${winInstall.launcher}" open`);
  assert.doesNotMatch(winNonTtyOpen, /counterphase\.sh/);
  assert.doesNotMatch(winNonTtyRollback, /counterphase\.sh/);

  for (const message of [
    INSTALLER_WORDS.installedQuiet('9.0.0', winNonTtyOpen, false),
    INSTALLER_WORDS.updatedQuiet('9.1.0', winNonTtyRollback),
    INSTALLER_WORDS.openAgain(winNonTtyOpen),
    INSTALLER_WORDS.statusOpen(winNonTtyOpen),
    INSTALLER_WORDS.uninstalledRemaining('C:\\Users\\cp-test\\AppData\\Local\\Counterphase Program'),
  ]) {
    assert.doesNotMatch(message, /counterphase\.sh/);
    for (const line of message.split('\n')) {
      if (/^\s*(?:\/|[A-Za-z]:\\|"|https?:\/\/|sh |ssh |powershell )/.test(line)) continue;
      assert.ok(line.length <= 72, `prose line > 72 chars (${line.length}): ${line}`);
    }
  }

  // Unix still uses counterphase.sh when non-TTY.
  assert.equal(howToRun(macInstall, 'open', { isTty: false, platform: 'darwin' }), 'counterphase.sh open');

  // words.conf NotInstalledYetWin uses a runnable PowerShell command.
  const words = await fs.readFile(path.join(PLUGIN, 'words.conf'), 'utf8');
  assert.match(words, /^NotInstalledYetWin=.*powershell -NoProfile -ExecutionPolicy Bypass -File counterphase\.ps1 plan$/m);
});

test('item 4 & 5: install.ps1 prefers counterphase.ps1 in repo layout, and counterphase.ps1 checks reachability and verifies Ed25519 before reading manifest', { skip: REPO_ONLY_SKIP }, async () => {
  const installPs1 = await fs.readFile(INSTALL_PS1, 'utf8');
  const idxPkg = installPs1.indexOf("Join-Path $Marketplace 'packaging\\plugin\\counterphase.ps1'");
  const idxHere = installPs1.indexOf("Join-Path $PSScriptRoot 'counterphase.ps1'");
  const idxMjs = installPs1.indexOf("Join-Path $Marketplace 'web\\counterphase.mjs'");
  assert.ok(idxPkg > 0 && idxHere > 0 && idxMjs > 0);
  assert.ok(idxPkg < idxMjs && idxHere < idxMjs, 'install.ps1 must prefer counterphase.ps1 over node web\\counterphase.mjs in repo layout');

  const ps1 = await fs.readFile(PS1_SCRIPT, 'utf8');
  assert.doesNotMatch(ps1, /about (45|60|90|105|135) MB/, 'no fixed MB estimates in counterphase.ps1');
  assert.match(ps1, /Invoke-SafeFetch \(\$releaseBase \+ 'manifest\.json'\)/);
  assert.match(ps1, /Invoke-SafeFetch \(\$releaseBase \+ 'manifest\.json\.sig'\)/);
  assert.match(ps1, /Test-OpensslEd25519/);
  assert.match(ps1, /Test-OpensslKeyVerify/);
  assert.match(ps1, /\$WORDS\.SizeCheckedAfterNode/);
  const sigCheckPos = ps1.indexOf('if (-not $sigOk)');
  const parsePos = ps1.indexOf('ConvertFrom-Json');
  assert.ok(sigCheckPos > 0 && parsePos > sigCheckPos, 'manifest.json is never parsed before signature verification succeeds');
  assert.match(ps1, /NODE_SIZE_win32_x64/);
});

test('item 4 & 5 on Windows: install.ps1 registers counterphase.ps1 in repo layout and counterphase.ps1 plan fails when release address is down', { skip: REPO_ONLY_SKIP || process.platform !== 'win32' }, async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-win-ps1-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

  // Item 4: repo layout -> codex mcp add registers counterphase.ps1, NOT node web\counterphase.mjs.
  const log = path.join(temp, 'codex.log');
  await fs.writeFile(path.join(temp, 'codex.cmd'), [
    '@echo off', 'echo %*>>"%CP_LOG%"',
    'if "%1 %2"=="mcp get" (', "  echo Error: No MCP server named 'counterphase' found. 1>&2", '  exit /b 1', ')',
    'exit /b 0',
  ].join('\r\n'));
  const reg = spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', INSTALL_PS1, '-Target', 'codex', '-Marketplace', REPO_ROOT, '-NoLaunch'], {
    encoding: 'utf8',
    env: { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATH: temp, HOME: temp, USERPROFILE: temp, TEMP: temp, TMP: temp, PATHEXT: '.CMD;.EXE', CP_LOG: log },
  });
  assert.equal(reg.status, 0, reg.stdout + reg.stderr);
  const calls = await fs.readFile(log, 'utf8');
  assert.match(calls, /mcp add counterphase -- powershell\.exe .*counterphase\.ps1 mcp/);
  assert.doesNotMatch(calls, /web\\counterphase\.mjs/);

  // Item 5: unreachable release stops plan with plain sentence (no Node on PATH).
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const closedPort = srv.address().port;
  await new Promise((r) => srv.close(r));
  const dummyKey = path.join(temp, 'test.pub');
  await fs.writeFile(dummyKey, '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n-----END PUBLIC KEY-----\n');
  const down = spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1_SCRIPT, 'plan', '--test-source', `http://127.0.0.1:${closedPort}/`, '--test-key', dummyKey], {
    encoding: 'utf8',
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.SystemRoot + '\\System32', HOME: temp, USERPROFILE: temp, LOCALAPPDATA: path.join(temp, 'Local'), COUNTERPHASE_INSTALL_DIR: path.join(temp, 'Program'), PROCESSOR_ARCHITECTURE: 'AMD64' },
  });
  assert.equal(down.status, 1);
  assert.match(down.stderr.replace(/\s+/g, ' '), /Counterphase couldn't reach the download address/);
});

test('item 6: WSL does not offer start at login, explains session lifetime plainly, and cleans any legacy unit on uninstall', { skip: REPO_ONLY_SKIP }, async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-wsl-service-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'Program');
  const dataDir = path.join(temp, 'Data');
  const home = path.join(temp, 'home');
  await fs.mkdir(home, { recursive: true });

  // Native Linux still gets a systemd service.
  const nativeLinux = createService({
    root, dataDir, platform: 'linux', env: { PATH: '/usr/bin' }, home,
    readOsRelease: () => '6.8.0-generic',
  });
  assert.ok(nativeLinux && nativeLinux.file.endsWith('.service'), 'native Linux still supports start at login');

  // WSL (via WSL_DISTRO_NAME or Microsoft kernel osrelease) returns null from createService.
  assert.equal(createService({
    root, dataDir, platform: 'linux', env: { PATH: '/usr/bin', WSL_DISTRO_NAME: 'Ubuntu-24.04' }, home,
    readOsRelease: () => '6.8.0-generic',
  }), null);
  assert.equal(createService({
    root, dataDir, platform: 'linux', env: { PATH: '/usr/bin' }, home,
    readOsRelease: () => '6.6.87.2-microsoft-standard-WSL2',
  }), null);

  // `service install` on WSL refuses with a plain session-lifetime message.
  await assert.rejects(
    runService({
      argv: ['install'], dataDir, root, platform: 'linux', home,
      env: { PATH: '/usr/bin', WSL_DISTRO_NAME: 'Ubuntu-24.04' },
      readOsRelease: () => '6.6.87.2-microsoft-standard-WSL2',
    }),
    (err) => err.code === 'unsupported' && err.message.startsWith(`${WSL_SERVICE_NOTE}\n  `) && err.message.endsWith(' open'),
  );
  for (const line of WSL_SERVICE_NOTE.split('\n')) {
    assert.ok(line.length <= 72, `WSL_SERVICE_NOTE line > 72 chars (${line.length}): ${line}`);
  }

  // A copy run from the source folder gets the same answer, not advice to install.
  await assert.rejects(
    runService({ argv: ['install'], dataDir, root: '', platform: 'linux', home, env: { PATH: '/usr/bin', WSL_DISTRO_NAME: 'Ubuntu-24.04' } }),
    (err) => err.code === 'unsupported' && err.message.startsWith(WSL_SERVICE_NOTE),
  );

  // `service status` on WSL prints WSL_SERVICE_NOTE and running status.
  const out = [];
  const origLog = console.log;
  console.log = (...a) => out.push(a.join(' '));
  try {
    await runService({
      argv: ['status'], dataDir, root, platform: 'linux', home,
      env: { PATH: '/usr/bin', WSL_DISTRO_NAME: 'Ubuntu-24.04' },
      readOsRelease: () => '6.6.87.2-microsoft-standard-WSL2',
    });
  } finally {
    console.log = origLog;
  }
  assert.match(out[0], / open$/);
  assert.ok(out[0].startsWith(WSL_SERVICE_NOTE));
  assert.equal(out[1], 'It is not running now.');

  // `service uninstall` on WSL cleans up a leftover unit written by an earlier build.
  const legacyFile = path.join(home, '.config', 'systemd', 'user', 'app.counterphase.test.wsl.service');
  await fs.mkdir(path.dirname(legacyFile), { recursive: true });
  await fs.writeFile(legacyFile, '[Unit]\nDescription=Counterphase\n');
  const calls = [];
  const out2 = [];
  console.log = (...a) => out2.push(a.join(' '));
  try {
    await runService({
      argv: ['uninstall'], dataDir, root, platform: 'linux', home,
      env: { PATH: '/usr/bin', WSL_DISTRO_NAME: 'Ubuntu-24.04', COUNTERPHASE_SERVICE_LABEL: 'app.counterphase.test.wsl' },
      readOsRelease: () => '6.6.87.2-microsoft-standard-WSL2',
      runToolFn: async (file, args) => { calls.push([file, ...args]); return { ok: true, stdout: '' }; },
    });
  } finally {
    console.log = origLog;
  }
  assert.equal(await exists(legacyFile), false, 'legacy WSL systemd unit is removed on uninstall');
  assert.ok(calls.some(([, , cmd]) => cmd === 'disable'), 'systemctl --user disable --now was invoked');
  assert.ok(out2[0].startsWith(WSL_SERVICE_NOTE));
});

test('WSL: without a keyring or Windows Credential Manager, the reason says why', async () => {
  const reason = async (env) => (await createCredentialStore({ service: 'cp-test', platform: 'linux', env: { PATH: '/nowhere', ...env }, windows: { readMounts: () => '' } }).availability()).reason;
  const wsl = await reason({ WSL_DISTRO_NAME: 'Ubuntu' });
  assert.match(wsl, /found no desktop keyring and could not use Windows Credential Manager\./);
  assert.doesNotMatch(wsl, /sudo|apt/, 'no steps that have not been tried');
  if (process.platform !== 'linux') assert.match(await reason({}), /libsecret-tools/);
});
