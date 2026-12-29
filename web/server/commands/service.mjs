/**
 * Start Counterphase at login, per user and without administrator rights: a launchd agent on macOS,
 * a systemd user unit on Linux. Off until the user runs `service install`.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { isWsl } from '../../live-reader.mjs';
import { commandFor } from '../command-words.mjs';
import { CLOSED_OFF, CounterphaseError } from '../errors.mjs';
import { findInstallRoot, readRunningServer, stopRunningServer, waitForRunningServer } from './running-server.mjs';

export const usage = 'counterphase service <what>     install, uninstall or status: start with this computer';
export const WSL_SERVICE_NOTE = 'Start at login is not offered on WSL. WSL usually stops a little while\nafter you close its last window, and Counterphase stops with it. To\nstart it again, open WSL and run:';

const DEFAULT_LABEL = 'app.counterphase.server';
/** Tests use their own label, so they can never touch a real installation. */
const LABEL_ENV = 'COUNTERPHASE_SERVICE_LABEL';

/**
 * @param {{
 *   root: string, dataDir: string, platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, home?: string, uid?: number,
 *   run?: (file: string, args: string[]) => Promise<{ ok: boolean, stdout: string }>,
 * }} options  `root` is the installation folder, not a version inside it
 */
export function createService({ root, dataDir, platform = process.platform, env = process.env, home = os.homedir(), uid = process.getuid?.(), run = runTool, readOsRelease }) {
  const label = env[LABEL_ENV] || DEFAULT_LABEL;
  if (!/^[A-Za-z0-9.-]{1,100}$/.test(label)) throw new CounterphaseError('The service label is not valid.', 'usage');
  if (isWsl({ platform, env, readOsRelease })) return null;
  const details = { label, launcher: path.join(root, 'bin', 'counterphase'), dataDir, logFile: path.join(root, 'logs', 'server.log'), searchPath: absoluteSearchPath(env.PATH) };
  if (platform === 'darwin') return launchdService({ details, domain: `gui/${uid}`, home, run });
  if (platform === 'linux') return systemdService({ details, home, env, run });
  return null;
}

function launchdService({ details, domain, home, run }) {
  const file = path.join(home, 'Library', 'LaunchAgents', `${details.label}.plist`);
  const target = `${domain}/${details.label}`;
  const launchctl = (...args) => run('/bin/launchctl', args);
  const isLoaded = async () => (await launchctl('print', target)).ok;

  async function pause() {
    if (!(await isLoaded())) return;
    await launchctl('bootout', target);
    for (let i = 0; i < 100 && (await isLoaded()); i += 1) await delay(200);
    if (await isLoaded()) throw new CounterphaseError('The background server could not be stopped.', 'service_failed');
  }
  async function resume() {
    await prepareLog(details.logFile);
    // launchd can need a moment after the previous copy was removed.
    for (let i = 0; i < 5; i += 1) {
      if ((await launchctl('bootstrap', domain, file)).ok || (await isLoaded())) return;
      await delay(400);
    }
    throw new CounterphaseError(`macOS did not accept the background server. Log in to the desktop of this Mac and try again.\n${CLOSED_OFF}`, 'service_failed');
  }
  return {
    file,
    pause,
    resume,
    isInstalled: () => exists(file),
    isLoaded,
    write: () => writePrivate(file, launchdPlist(details)),
    async remove() {
      await pause();
      await fs.rm(file, { force: true });
    },
  };
}

function systemdService({ details, home, env, run }) {
  const configHome = env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : path.join(home, '.config');
  const unit = `${details.label}.service`;
  const file = path.join(configHome, 'systemd', 'user', unit);
  const systemctl = (...args) => run('systemctl', ['--user', ...args]);
  const must = async (...args) => {
    if (!(await systemctl(...args)).ok) throw new CounterphaseError('systemd did not accept the background server. Check that "systemctl --user status" works for your user.', 'service_failed');
  };
  return {
    file,
    pause: async () => { await systemctl('stop', unit); },
    async resume() {
      await prepareLog(details.logFile);
      await must('daemon-reload');
      await must('enable', unit);
      await must('start', unit);
    },
    isInstalled: () => exists(file),
    isLoaded: async () => (await systemctl('is-active', unit)).ok,
    write: () => writePrivate(file, systemdUnit(details)),
    async remove() {
      await systemctl('disable', '--now', unit);
      await fs.rm(file, { force: true });
      await systemctl('daemon-reload');
    },
  };
}

/**
 * Standard output holds the one-time link, so it is thrown away. A normal stop is not restarted, a crash is.
 */
export function launchdPlist({ label, launcher, dataDir, logFile, searchPath }) {
  const xml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const string = (text) => `<string>${xml(text)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${string(label)}
  <key>ProgramArguments</key>
  <array>${string(launcher)}<string>serve</string><string>--no-open</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>COUNTERPHASE_DATA_DIR</key>${string(dataDir)}<key>PATH</key>${string(searchPath)}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key>${string(logFile)}
</dict>
</plist>
`;
}

export function systemdUnit({ launcher, dataDir, logFile, searchPath }) {
  const specifiers = (text) => text.replace(/%/g, '%%');
  const quote = (text) => `"${specifiers(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  return `[Unit]
Description=Counterphase

[Service]
ExecStart=${quote(launcher).replace(/\$/g, '$$$$')} serve --no-open
Environment=${quote(`COUNTERPHASE_DATA_DIR=${dataDir}`)} ${quote(`PATH=${searchPath}`)}
Restart=on-failure
RestartSec=30
UMask=0077
StandardOutput=null
StandardError=append:${specifiers(logFile)}

[Install]
WantedBy=default.target
`;
}

export async function run({ argv, dataDir, platform = process.platform, env = process.env, home = os.homedir(), runToolFn = runTool, readOsRelease, root: explicitRoot }) {
  const [action] = argv;
  if (argv.length !== 1 || !['install', 'uninstall', 'status'].includes(action)) {
    throw new CounterphaseError('Use one of: counterphase service install, uninstall or status.', 'usage');
  }
  const root = explicitRoot ?? await findInstallRoot(import.meta.url);
  const onWsl = isWsl({ platform, env, readOsRelease });
  const note = `${WSL_SERVICE_NOTE}\n  ${commandFor('open', { env, platform })}`;
  // Before the question of an installed copy: installing would not bring start at login here.
  if (onWsl && action === 'install') throw new CounterphaseError(note, 'unsupported');
  if (!root) {
    // A plugin or checkout folder can move or disappear, and would leave a broken entry behind.
    if (action !== 'install') return console.log('Counterphase does not start with this computer. This copy runs only while you keep it open.');
    throw new CounterphaseError('Starting with the computer needs an installed Counterphase. This copy runs from a plugin or source folder.', 'not_installed');
  }
  if (onWsl) {
    if (action === 'uninstall') {
      // Remove any leftover unit written by an earlier build so WSL stops shutting the distro down early.
      const label = env[LABEL_ENV] || DEFAULT_LABEL;
      if (/^[A-Za-z0-9.-]{1,100}$/.test(label)) {
        const legacy = systemdService({
          details: { label, launcher: path.join(root, 'bin', 'counterphase'), dataDir, logFile: path.join(root, 'logs', 'server.log'), searchPath: absoluteSearchPath(env.PATH) },
          home, env, run: runToolFn,
        });
        if (await legacy.isInstalled()) await legacy.remove().catch(() => {});
      }
      console.log(note);
      return;
    }
    const running = await readRunningServer(dataDir);
    console.log(note);
    console.log(running ? `It is running now at http://127.0.0.1:${running.port}/` : 'It is not running now.');
    return;
  }
  const service = createService({ root, dataDir, platform, env, home, run: runToolFn, readOsRelease });
  if (!service) throw new CounterphaseError('Starting with the computer is not available on this system yet.', 'unsupported');

  if (action === 'status') {
    const installed = await service.isInstalled();
    const running = await readRunningServer(dataDir);
    console.log(installed ? 'Counterphase starts when you log in.' : 'Counterphase does not start with this computer.');
    console.log(running ? `It is running now at http://127.0.0.1:${running.port}/` : 'It is not running now.');
    return;
  }
  if (action === 'uninstall') {
    const was = await service.isInstalled();
    await service.remove();
    console.log(was ? 'Counterphase no longer starts with this computer, and the background server has stopped. Your data is kept.' : 'Counterphase was not set to start with this computer.');
    return;
  }

  await service.pause();
  if (await stopRunningServer(dataDir)) console.log('Counterphase stopped the open server. Starting it in the background…');
  await service.write();
  try {
    await service.resume();
    await waitForRunningServer(dataDir);
  } catch (err) {
    await service.remove().catch(() => {});
    throw err;
  }
  const linger = platform === 'linux' ? '\nIt stops when you log out unless lingering is on. To turn it on:  loginctl enable-linger' : '';
  console.log(`Counterphase now runs in the background and starts when you log in.${linger}
Open it with:  "${path.join(root, 'bin', 'counterphase')}" open
Turn it off with:  "${path.join(root, 'bin', 'counterphase')}" service uninstall`);
}

function absoluteSearchPath(value) {
  const dirs = String(value || '').split(':').filter((dir) => path.isAbsolute(dir) && !/[\p{Cc}]/u.test(dir));
  return [...new Set([...dirs, '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(':');
}

async function writePrivate(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text, { mode: 0o600 });
}

export const SERVER_LOG_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Rotate the server log once it reaches `maxBytes`, keeping at most one old file (`<file>.old`).
 * When `inPlace` is true (live running service with an open stderr descriptor), copies to `.old`
 * and truncates the active file so launchd/systemd keeps writing into `server.log`.
 * @param {string} file @param {{ maxBytes?: number, inPlace?: boolean }} [options]
 * @returns {Promise<boolean>} True when the log was rotated
 */
export async function rotateServerLog(file, { maxBytes = SERVER_LOG_MAX_BYTES, inPlace = false } = {}) {
  const { size } = await fs.stat(file).catch(() => ({ size: 0 }));
  if (size < maxBytes) return false;
  const oldFile = `${file}.old`;
  if (!inPlace) {
    await fs.rename(file, oldFile);
    return true;
  }
  const part = `${oldFile}.part`;
  await fs.rm(part, { force: true }).catch(() => {});
  try {
    await fs.copyFile(file, part);
    await fs.chmod(part, 0o600).catch(() => {});
    await fs.rename(part, oldFile);
    await fs.truncate(file, 0);
    return true;
  } finally {
    await fs.rm(part, { force: true }).catch(() => {});
  }
}

async function prepareLog(file) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await rotateServerLog(file);
}

const exists = (file) => fs.access(file).then(() => true, () => false);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function runTool(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 60_000 }, (err, stdout) => resolve({ ok: !err, stdout: String(stdout) }));
  });
}
