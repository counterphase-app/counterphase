/**
 * Per-user install folder: install.json marks it ours; versions/<v>/ holds side-by-side copies;
 * current/previous name two of them (not links: Windows may not create them); bin/ starts the current
 * version with its own Node; logs/ holds background server messages. User data lives elsewhere and is
 * never removed unless asked.
 */
import { spawn, spawnSync } from 'node:child_process';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createGunzip, createGzip } from 'node:zlib';

import { compareVersions, downloadArchive, isVersion, ReleaseError, runtimePath, unpackArchive, verifyUnpacked, withLiteralLine, wrap72 } from './release.mjs';

export const INSTALL_DIR_ENV = 'COUNTERPHASE_INSTALL_DIR';
const MARKER = 'install.json';
const BACKUPS = 'backups';
const KEPT_BACKUPS = 2;
const SELF_CHECK_MS = 60_000;

export function defaultInstallDir({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (env[INSTALL_DIR_ENV]) return path.resolve(env[INSTALL_DIR_ENV]);
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Counterphase Program');
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Counterphase Program');
  const xdg = env.XDG_DATA_HOME;
  return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(home, '.local', 'share'), 'counterphase-program');
}

const SH_LAUNCHER = `#!/bin/sh
self=$0
while [ -L "$self" ]; do
  link=$(readlink "$self")
  case $link in /*) self=$link ;; *) self=$(dirname -- "$self")/$link ;; esac
done
root=$(CDPATH= cd -- "$(dirname -- "$self")/.." && pwd -P) || exit 1
read -r version < "$root/current" || exit 1
app=$root/versions/$version
unset NODE_OPTIONS NODE_PATH
export COUNTERPHASE_LAUNCHER="$root/bin/counterphase"
case \${1-} in
  rollback|uninstall) exec "$app/runtime/bin/node" "$app/packaging/plugin/installer.mjs" "$@" ;;
esac
exec "$app/runtime/bin/node" "$app/web/counterphase.mjs" "$@"
`;

// cmd reads a block in brackets at once, so the file may be replaced or removed while it runs.
const CMD_LAUNCHER = `@echo off
setlocal DisableDelayedExpansion
set "root=%~dp0.."
set "version="
set /p version=<"%root%\\current"
if not defined version exit /b 1
set "app=%root%\\versions\\%version%"
set "NODE_OPTIONS="
set "NODE_PATH="
set "COUNTERPHASE_LAUNCHER=%~f0"
set "script=%app%\\web\\counterphase.mjs"
if /i "%~1"=="rollback" set "script=%app%\\packaging\\plugin\\installer.mjs"
if /i "%~1"=="uninstall" set "script=%app%\\packaging\\plugin\\installer.mjs"
if /i "%~1"=="uninstall" set "COUNTERPHASE_UNINSTALL_PARENT=1"
("%app%\\runtime\\bin\\node.exe" "%script%" %*
set "rc=%ERRORLEVEL%"
if /i "%~1"=="uninstall" if "%rc%"=="0" if not exist "%root%\\current" if not exist "%root%\\install.json" (
  cd /d "%TEMP%"
  for /l %%i in (1,1,15) do (
    if exist "%root%" rmdir /s /q "%root%" >nul 2>nul
    if not exist "%root%" goto :cp_done
    ping -n 2 127.0.0.1 >nul
  )
)
:cp_done
exit /b %rc%)
`.replace(/\n/g, '\r\n');

export const launcherText = (platform) => (platform.startsWith('win32') ? CMD_LAUNCHER : SH_LAUNCHER);

const REMOVE = Object.freeze({ recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
async function rename(from, to) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fs.rename(from, to);
    } catch (err) {
      if (attempt >= 10 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}

export function openInstallation({ root, platform, log = () => {} }) {
  const versionDir = (version) => path.join(root, 'versions', version);
  const launcher = path.join(root, 'bin', platform.startsWith('win32') ? 'counterphase.cmd' : 'counterphase');

  async function named(name) {
    const version = (await fs.readFile(path.join(root, name), 'utf8').catch(() => '')).trim();
    return isVersion(version) ? version : null;
  }

  async function point(name, version) {
    const temporary = path.join(root, `.${name}-${process.pid}`);
    await fs.writeFile(temporary, `${version}\n`);
    await rename(temporary, path.join(root, name));
  }

  async function prepareFolder() {
    const entries = await fs.readdir(root).catch(() => []);
    if (entries.length && !entries.includes(MARKER)) {
      throw new ReleaseError(withLiteralLine('This folder already has other files in it', root, 'Nothing was installed.'), 'folder_in_use');
    }
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(root, MARKER), '{"format":"counterphase-install-1"}\n');
  }

  async function writeLauncher() {
    await fs.mkdir(path.dirname(launcher), { recursive: true });
    const text = launcherText(platform);
    if ((await fs.readFile(launcher, 'utf8').catch(() => '')) === text) return;
    const temporary = `${launcher}.${process.pid}`;
    await fs.writeFile(temporary, text, { mode: 0o755 });
    await rename(temporary, launcher);
  }

  async function withLock(work) {
    const file = path.join(root, '.lock');
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.writeFile(file, String(process.pid), { flag: 'wx' });
        break;
      } catch (err) {
        if (err.code !== 'EEXIST') throw new ReleaseError(`The installation folder cannot be written (${err.code}).`, 'folder_unavailable');
        const owner = Number(await fs.readFile(file, 'utf8').catch(() => ''));
        if (attempt > 0 || (owner && isAlive(owner))) throw new ReleaseError('Another Counterphase installation or update is busy. Try again in a moment.', 'busy');
        await fs.rm(file, { force: true });
      }
    }
    try {
      return await work();
    } finally {
      await fs.rm(file, { force: true });
    }
  }

  async function addVersion({ source, manifest, entry }) {
    const { version } = manifest;
    const target = versionDir(version);
    const work = path.join(root, 'incoming');
    await fs.rm(work, REMOVE);
    if (await fs.access(target).then(() => true, () => false)) {
      if (await verifyUnpacked(target, { version, platform }).then(() => true, () => false)) return;
      await fs.rm(target, REMOVE);
    }
    await fs.mkdir(work, { recursive: true, mode: 0o700 });
    try {
      const archive = path.join(work, 'release.tar.gz');
      const unpacked = path.join(work, 'unpacked');
      log(`Downloading Counterphase ${version}…`);
      await downloadArchive(source, entry, archive);
      await fs.mkdir(unpacked);
      await unpackArchive(archive, unpacked);
      await verifyUnpacked(unpacked, { version, platform });
      log(wrap72('The signature and all files are correct. Trying the new version…'));
      await selfCheck(unpacked, platform, path.join(work, 'empty-data'));
      await fs.mkdir(path.dirname(target), { recursive: true });
      await rename(unpacked, target);
    } finally {
      await fs.rm(work, REMOVE);
    }
  }

  async function openCurrent(name = 'current') {
    const version = await named(name);
    if (!version) throw new ReleaseError('Counterphase is not installed.', 'not_installed');
    const server = path.join(versionDir(version), 'web', 'server');
    const load = (file) => import(pathToFileURL(path.join(server, file)).href);
    const [storage, running, service] = await Promise.all([load('storage.mjs'), load('commands/running-server.mjs'), load('commands/service.mjs')]);
    const dataDir = storage.resolveDataDir();
    // Older versions do not have it.
    const forgetPasswords = async () => (await load('commands/delete-data.mjs').catch(() => null))?.forgetPasswords({ dataDir });
    // Not known counts as yes: rather a note too many than a password that nobody hears of.
    const hasSecrets = async () => (await (await load('commands/delete-data.mjs')).hasSavedSecrets?.({ dataDir })) ?? true;
    /** As on the page: what was deleted or made private stays that way. */
    const bringBack = async (folder, target) => {
      const goBack = await load('commands/go-back.mjs');
      if (!(await goBack.bringBack({ dataDir, folder, versionDir: versionDir(target) }))) await restoreData(dataDir, folder);
    };
    return { dataDir, forgetPasswords, hasSecrets: () => hasSecrets().catch(() => true), bringBack, readServer: () => running.readRunningServer(dataDir), stopServer: () => running.stopRunningServer(dataDir), waitForServer: () => running.waitForRunningServer(dataDir), service: service.createService({ root, dataDir }) };
  }

  async function startVersion(targetVersion, dataDir, port) {
    const dir = versionDir(targetVersion);
    const env = { ...process.env, COUNTERPHASE_DATA_DIR: dataDir, COUNTERPHASE_LAUNCHER: launcher };
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    const args = [path.join(dir, 'web', 'counterphase.mjs'), 'serve', '--no-open'];
    if (!env.COUNTERPHASE_PORT && Number.isInteger(port) && port > 0) args.push('--port', String(port));
    const child = spawn(path.join(dir, runtimePath(platform)), args, {
      env, cwd: os.tmpdir(), stdio: 'ignore', detached: true, windowsHide: true,
    });
    const early = new Promise((_resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`exited ${code}`)));
    });
    early.catch(() => {});
    const { waitForServer } = await openCurrent();
    await Promise.race([waitForServer(), early]);
    child.removeAllListeners();
    child.unref();
  }

  /** Switches to another version; if it cannot read the data or start, the old version and data come back. */
  async function switchTo(version, { restoreDataFrom } = {}) {
    const from = await named('current');
    const before = await named('previous');
    const { dataDir, bringBack, readServer, stopServer, waitForServer, service } = await openCurrent();
    const inBackground = Boolean(await service?.isInstalled());
    const previousPort = inBackground ? null : (await readServer())?.port ?? null;
    // A detached child inherits the SSH audit session, without the desktop Keychain.
    // A registered LaunchAgent already restarts in the GUI domain.
    if (platform.startsWith('darwin-') && previousPort !== null && (process.env.SSH_CONNECTION || process.env.SSH_CLIENT || process.env.SSH_TTY)) {
      throw new ReleaseError('Run this command in Terminal on the Mac so Counterphase can use the login Keychain. The current server is still running.', 'mac_login_required');
    }
    if (inBackground) await service.pause();
    let stopped;
    let backup;
    const putBack = async () => {
      if (backup) await restoreData(dataDir, backup);
      if (inBackground) await service.resume();
    };
    try {
      stopped = await stopServer();
      backup = await backUpData(dataDir, `before-${version}`, { keep: restoreDataFrom });
      if (restoreDataFrom) await bringBack(restoreDataFrom, version);
      const unreadable = await listUnreadable(dataDir);
      await selfCheck(versionDir(version), platform, dataDir);
      // A version that cannot read a file moves it aside and starts empty. That must not look like success.
      if ((await listUnreadable(dataDir)).length > unreadable.length) {
        throw new ReleaseError(`Counterphase ${version} cannot read ${restoreDataFrom ? 'your data' : 'your current data'}.`, 'data_unreadable');
      }
    } catch (err) {
      await putBack();
      throw new ReleaseError(`${err.message} Counterphase ${from} stays in use and your data is unchanged.`, err.code || 'not_healthy');
    }
    await point('previous', from);
    await point('current', version);
    if (inBackground) {
      try {
        await service.resume();
        await waitForServer();
      } catch {
        await service.pause().catch(() => {});
        await point('current', from);
        if (before) await point('previous', before);
        else await fs.rm(path.join(root, 'previous'), { force: true });
        await putBack();
        throw new ReleaseError(`Counterphase ${version} did not start in the background. Counterphase ${from} is back in use and your data is unchanged.`, 'not_healthy');
      }
    } else if (stopped) {
      try {
        await startVersion(version, dataDir, previousPort);
      } catch {
        await stopServer().catch(() => {});
        await point('current', from);
        if (before) await point('previous', before);
        else await fs.rm(path.join(root, 'previous'), { force: true });
        await putBack();
        await startVersion(from, dataDir, previousPort).catch(() => {});
        throw new ReleaseError(`Counterphase ${version} did not start. Counterphase ${from} is back in use and your data is unchanged.`, 'not_healthy');
      }
    }
    return { stopped: false, restarted: Boolean(stopped && !inBackground), inBackground };
  }

  return {
    root,
    launcher,
    versionDir,
    named,
    isInstalled: async () => Boolean(await named('current')),

    async install(release) {
      await prepareFolder();
      try {
        await withLock(async () => {
          await addVersion(release);
          await writeLauncher();
          await point('current', release.manifest.version);
        });
      } catch (err) {
        if (err.code !== 'busy' && !(await named('current'))) await fs.rm(path.join(root, MARKER), { force: true });
        await fs.rmdir(root).catch(() => {});
        throw err;
      }
    },

    async update(release) {
      const { version } = release.manifest;
      return withLock(async () => {
        const current = await named('current');
        if (compareVersions(version, current) <= 0) throw new ReleaseError(`Counterphase ${current} is already installed, and ${version} is not newer. Nothing was changed.`, 'downgrade');
        await addVersion(release);
        const result = await switchTo(version);
        await writeLauncher();
        for (const name of await fs.readdir(path.join(root, 'versions'))) {
          if (isVersion(name) && name !== version && name !== current) await fs.rm(versionDir(name), REMOVE);
        }
        return result;
      });
    },

    async rollback({ restoreData: withData = false } = {}) {
      return withLock(async () => {
        const current = await named('current');
        const previous = await named('previous');
        if (!previous) throw new ReleaseError('There is no earlier version on this computer to go back to.', 'no_previous');
        await verifyUnpacked(versionDir(previous), { version: previous, platform });
        let restoreDataFrom;
        if (withData) {
          const { dataDir } = await openCurrent();
          restoreDataFrom = (await listBackups(dataDir)).filter((name) => name.endsWith(`-before-${current}`)).at(-1);
          if (!restoreDataFrom) throw new ReleaseError(`There is no copy of your data from before ${current}.`, 'no_backup');
          restoreDataFrom = path.join(dataDir, BACKUPS, restoreDataFrom);
        }
        return { version: previous, ...(await switchTo(previous, { restoreDataFrom })) };
      });
    },

    async uninstall({ deleteData = false } = {}) {
      // A damaged version can still be removed with the help of the one before it.
      const { dataDir, stopServer, service, forgetPasswords, hasSecrets } = await openCurrent().catch(() => openCurrent('previous')).catch(() => {
        throw new ReleaseError(withLiteralLine('This installation is too damaged to stop safely. Restart the computer, then remove this folder by hand', root), 'damaged');
      });
      const usualDataDir = path.resolve(dataDir) === path.resolve(defaultDataDir());
      if (deleteData && !usualDataDir) {
        throw new ReleaseError(withLiteralLine('Your data is in a folder you chose yourself', dataDir, 'Remove that folder by hand. Nothing was changed.'), 'custom_data_folder');
      }
      if (deleteData && await fs.lstat(dataDir).then(() => true, () => false)) {
        await assertSafeDataDir(dataDir, root);
      }
      // Asked while the program that can tell is still there.
      const secretsKept = deleteData ? false : await hasSecrets();
      let remainingRoot = null;
      await withLock(async () => {
        await service?.remove();
        await stopServer();
        if (deleteData) {
          await forgetPasswords().catch((err) => {
            if (err?.name !== 'CounterphaseError') throw err;
            throw new ReleaseError(wrap72(`${err.message} Your data was not deleted. To remove only the program, run uninstall without --delete-data.`), err.code);
          });
        }
        const outcome = await removeProgramEntries({ root, platform });
        remainingRoot = outcome.remainingRoot;
      });
      await fs.rmdir(root).catch(() => {});
      if (await fs.lstat(root).then(() => true, () => false)) {
        remainingRoot = process.env.COUNTERPHASE_UNINSTALL_PARENT === '1' ? null : root;
      } else {
        remainingRoot = null;
      }
      if (deleteData && await fs.lstat(dataDir).then(() => true, () => false)) {
        await assertSafeDataDir(dataDir, root);
        await fs.rm(dataDir, REMOVE);
      }
      return { dataDir, dataDeleted: deleteData, remainingRoot, secretsKept };
    },

    async keptData() {
      const has = (dir) => fs.lstat(dir).then((stat) => stat.isDirectory() && !stat.isSymbolicLink(), () => false);
      const usual = defaultDataDir();
      const resolved = resolveDataDir();
      if (resolved !== path.resolve(usual)) {
        return { dataDir: resolved, isCustom: true, exists: await has(resolved) };
      }
      return { dataDir: usual, isCustom: false, exists: await has(usual) };
    },

    async deleteKeptData() {
      const { dataDir, isCustom, exists: hasData } = await this.keptData();
      if (isCustom) {
        throw new ReleaseError(withLiteralLine('Your data is in a folder you chose yourself', dataDir, 'Remove that folder by hand. Nothing was changed.'), 'custom_data_folder');
      }
      if (!hasData) throw new ReleaseError('Counterphase is not installed.', 'not_installed');
      await assertSafeDataDir(dataDir, root);
      await fs.rm(dataDir, REMOVE);
      return { dataDir, dataDeleted: true };
    },
  };
}

/** Single data-folder resolver shared across install/uninstall checks; matches web/server/storage.mjs. */
export function resolveDataDir({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (env.COUNTERPHASE_DATA_DIR) return path.resolve(env.COUNTERPHASE_DATA_DIR);
  return path.resolve(defaultDataDir({ env, platform, home }));
}

/** Same folder as web/server/storage.mjs; only that one may be deleted by the Node installer. */
function defaultDataDir({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Counterphase Server');
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Counterphase Server');
  const xdg = env.XDG_DATA_HOME;
  return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(home, '.local', 'share'), 'counterphase-server');
}

async function realPathOrAncestor(target) {
  let cur = path.resolve(target);
  const tail = [];
  while (true) {
    try {
      const real = await fs.realpath(cur);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(target);
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

function isSameOrParent(candidate, target) {
  const rel = path.relative(candidate, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Refuses deleting symlinks, /, $HOME, any parent of the program folder, or a symlinked counterphase.db. */
export async function assertSafeDataDir(dataDir, programRoot, { requireDb = false, home = os.homedir() } = {}) {
  const refused = () => new ReleaseError('That data folder cannot be deleted automatically. Remove it by hand. Nothing was changed.', 'unsafe_data_dir');
  const stat = await fs.lstat(dataDir).catch(() => null);
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) throw refused();
  const realDir = await fs.realpath(dataDir);
  if (realDir === path.parse(realDir).root) throw refused();
  const realHome = await realPathOrAncestor(home);
  if (isSameOrParent(realDir, realHome)) throw refused();
  if (programRoot) {
    const realRoot = await realPathOrAncestor(programRoot);
    if (isSameOrParent(realDir, realRoot)) throw refused();
  }
  const dbStat = await fs.lstat(path.join(dataDir, 'counterphase.db')).catch(() => null);
  if (dbStat && (dbStat.isSymbolicLink() || !dbStat.isFile())) throw refused();
  if (requireDb && !dbStat) throw refused();
}

const LOCKED_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY']);

/**
 * Synchronously removes all program entries inside `root` and verifies that `bin`, `current`, `previous`
 * and `install.json` are actually gone before returning. On Windows, if the running `node.exe` itself
 * lives under `root\\versions`, everything except that locked executable is removed now; the wrapper
 * (`counterphase.ps1` / `counterphase.cmd`) deletes the remaining folder right after `node.exe` exits.
 */
export async function removeProgramEntries({
  root,
  platform,
  rm = fs.rm,
  lstat = fs.lstat,
  readdir = fs.readdir,
  execPath = process.execPath,
}) {
  const controlNames = ['bin', 'current', 'previous', 'incoming', 'logs', MARKER];
  for (const name of controlNames) await rm(path.join(root, name), REMOVE);
  for (const name of ['bin', 'current', 'previous', MARKER]) {
    if (await lstat(path.join(root, name)).then(() => true, () => false)) {
      throw new ReleaseError('Counterphase could not be removed completely. Close any running Counterphase process and try again.', 'uninstall_incomplete');
    }
  }
  const versionsDir = path.join(root, 'versions');
  const isWin = platform.startsWith('win32');
  const runningInsideRoot = isWin && isSameOrParent(path.resolve(root), path.resolve(execPath));
  let lockedLeftover = false;

  const removeTreeBestEffort = async (target) => {
    try {
      await rm(target, REMOVE);
    } catch (err) {
      if (!runningInsideRoot || !LOCKED_CODES.has(err?.code)) throw err;
      const stat = await lstat(target).catch(() => null);
      if (!stat) return;
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        lockedLeftover = true;
        return;
      }
      for (const entry of await readdir(target).catch(() => [])) {
        await removeTreeBestEffort(path.join(target, entry));
      }
      try {
        await rm(target, { recursive: true, force: true });
      } catch (inner) {
        if (!LOCKED_CODES.has(inner?.code)) throw inner;
        lockedLeftover = true;
      }
    }
  };

  await removeTreeBestEffort(versionsDir);
  if (!runningInsideRoot && await lstat(versionsDir).then(() => true, () => false)) {
    throw new ReleaseError('Counterphase could not be removed completely. Close any running Counterphase process and try again.', 'uninstall_incomplete');
  }
  return { remainingRoot: lockedLeftover ? root : null };
}

async function selfCheck(dir, platform, dataDir) {
  const isWindows = platform.startsWith('win32');
  const env = { ...process.env, COUNTERPHASE_DATA_DIR: dataDir };
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  // Its own process group, so that a version that hangs is stopped together with anything it started.
  const child = spawn(path.join(dir, runtimePath(platform)), [path.join(dir, 'packaging', 'plugin', 'installer.mjs'), 'self-check'], { env, cwd: os.tmpdir(), stdio: 'ignore', detached: !isWindows, windowsHide: true });
  const endGroup = () => {
    if (isWindows) {
      if (child.exitCode === null) spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
      return;
    }
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {}
  };
  const interrupted = () => {
    endGroup();
    process.exit(130);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, interrupted);
  const timer = setTimeout(endGroup, SELF_CHECK_MS);
  const ok = await new Promise((resolve) => {
    child.once('error', () => resolve(false));
    child.once('exit', (code) => resolve(code === 0));
  });
  clearTimeout(timer);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(signal, interrupted);
  if (child.pid) endGroup();
  if (!ok) throw new ReleaseError('The new version did not pass its start check.', 'not_healthy');
}

const isOwnData = (name) => ![BACKUPS, 'running.json', 'speech', 'transcripts', 'transcribe-work', 'counterphase.backup.db'].includes(name);
/** What gives access is never copied. It stays where it is, also when older data comes back. */
const givesAccess = (name) => name === 'remembered.json' || /^modules[\\/][^\\/]+\.key$/.test(name);

async function gzipDb(src, dst) {
  const part = `${dst}.part`;
  await fs.rm(part, { force: true }).catch(() => {});
  try {
    await pipeline(createReadStream(src), createGzip({ level: 6 }), createWriteStream(part, { mode: 0o600 }));
    await fs.chmod(part, 0o600);
    await rename(part, dst);
  } finally {
    await fs.rm(part, { force: true }).catch(() => {});
  }
}

async function gunzipDb(src, dst) {
  const part = `${dst}.part`;
  await fs.rm(part, { force: true }).catch(() => {});
  try {
    await pipeline(createReadStream(src), createGunzip(), createWriteStream(part, { mode: 0o600 }));
    await fs.chmod(part, 0o600);
    await rename(part, dst);
  } finally {
    await fs.rm(part, { force: true }).catch(() => {});
  }
}

async function copyData(from, to) {
  await fs.mkdir(to, { recursive: true, mode: 0o700 });
  const isCopied = (file) => !givesAccess(path.relative(from, file));
  for (const name of (await fs.readdir(from)).filter((one) => isOwnData(one) && !givesAccess(one))) {
    await fs.cp(path.join(from, name), path.join(to, name), { recursive: true, filter: isCopied, mode: constants.COPYFILE_FICLONE, preserveTimestamps: true, verbatimSymlinks: true });
  }
}

async function listBackups(dataDir) {
  return (await fs.readdir(path.join(dataDir, BACKUPS)).catch(() => [])).filter((name) => /^\d+-before-/.test(name)).sort();
}

async function backUpData(dataDir, label, { keep } = {}) {
  if (!(await fs.readdir(dataDir).catch(() => [])).some(isOwnData)) return null;
  const folder = path.join(dataDir, BACKUPS, `${Date.now()}-${label}`);
  await copyData(dataDir, folder);
  const dbPath = path.join(folder, 'counterphase.db');
  const walSize = (await fs.stat(`${dbPath}-wal`).catch(() => null))?.size || 0;
  if (!walSize && (await fs.stat(dbPath).catch(() => null))?.size) {
    await gzipDb(dbPath, `${dbPath}.gz`);
    await fs.rm(dbPath, { force: true });
  }
  const keepName = keep ? path.basename(keep) : '';
  const all = (await listBackups(dataDir)).filter((name) => name !== keepName);
  for (const name of all.slice(0, -KEPT_BACKUPS)) await fs.rm(path.join(dataDir, BACKUPS, name), REMOVE);
  return folder;
}

async function restoreData(dataDir, folder) {
  const aside = path.join(dataDir, BACKUPS, `${Date.now()}-replaced`);
  await fs.mkdir(aside, { recursive: true, mode: 0o700 });
  for (const name of (await fs.readdir(dataDir)).filter((one) => isOwnData(one) && !givesAccess(one))) await rename(path.join(dataDir, name), path.join(aside, name));
  await copyData(folder, dataDir);
  const gzDb = path.join(dataDir, 'counterphase.db.gz');
  if ((await fs.stat(gzDb).catch(() => null))?.size) {
    await gunzipDb(gzDb, path.join(dataDir, 'counterphase.db'));
    await fs.rm(gzDb, { force: true });
  }
  for (const name of (await fs.readdir(path.join(aside, 'modules')).catch(() => [])).map((one) => path.join('modules', one)).filter(givesAccess)) {
    await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true, mode: 0o700 });
    await rename(path.join(aside, name), path.join(dataDir, name));
  }
}

async function listUnreadable(dataDir) {
  const names = await fs.readdir(dataDir, { recursive: true }).catch(() => []);
  return names.filter((name) => !name.startsWith(BACKUPS + path.sep) && name.includes('.unreadable-'));
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** <root> when run from an installed version, else null. `moduleUrl` is installer.mjs. */
export async function installedRoot(moduleUrl) {
  const versions = path.resolve(path.dirname(await fs.realpath(fileURLToPath(moduleUrl))), '../../..');
  const root = path.dirname(versions);
  return path.basename(versions) === 'versions' && (await fs.access(path.join(root, MARKER)).then(() => true, () => false)) ? root : null;
}
