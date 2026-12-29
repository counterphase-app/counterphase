#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { defaultInstallDir, installedRoot, openInstallation } from './lib/installation.mjs';
import { belowFloorMessage, compareVersions, currentPlatform, fetchManifest, pickArchive, ReleaseError, resolveReleaseSource, verifyUnpacked, withLiteralLine, wrap72 } from './lib/release.mjs';

const describeField = (label, value) => (`  ${label}${value}`.length <= 72 ? `  ${label}${value}` : `  ${label.trimEnd()}:\n    ${value}`);

/** Counterphase saves nothing on Linux without `secret-tool`, and its command would not run there. */
const hasSecretTool = (platform) => platform !== 'linux' || (process.env.PATH || '').split(path.delimiter).some((dir) => path.isAbsolute(dir) && existsSync(path.join(dir, 'secret-tool')));

/** Linux inside Windows: without a desktop keyring, Counterphase saves passwords in Windows Credential Manager. */
function onWsl(platform) {
  if (platform !== 'linux') return false;
  if (process.env.WSL_DISTRO_NAME) return true;
  try {
    return /microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8'));
  } catch {
    return false;
  }
}

function remainingSecretsNote(platform, afterDelete, isWsl = onWsl(platform)) {
  const verb = afterDelete ? 'remain in' : 'are still in';
  if (isWsl) {
    const keyring = hasSecretTool(platform) ? '\nIf you set up a desktop keyring in WSL, they can be there instead:\n  secret-tool clear service app.counterphase.server' : '';
    return wrap72(`Saved mail/calendar passwords, sign-ins, and API keys (AI, X, Todoist) ${verb} Windows Credential Manager. To remove them, open Credential Manager in Windows, choose Windows Credentials, and remove the entries that start with “Counterphase/”.${keyring}`);
  }
  if (platform === 'win32') {
    return wrap72('Windows does not store Counterphase passwords or API keys yet, so no credential store entries remain.');
  }
  const where = platform === 'darwin'
    ? 'macOS Keychain under app.counterphase.server. Remove them in Keychain Access (search "app.counterphase.server").'
    : 'your desktop keyring under app.counterphase.server. Remove them in Passwords and Keys, or run:\n  secret-tool clear service app.counterphase.server';
  return wrap72(`Saved mail/calendar passwords, sign-ins, and API keys (AI, X, Todoist) ${verb} ${where}`);
}

export const INSTALLER_WORDS = Object.freeze({
  usage: `Usage:
  plan         Show what would be downloaded and where it goes.
               Changes nothing
  install      Download, check and install Counterphase for your user
  update       Install a newer version. With --check, only look
  rollback     Switch to the other kept version. With --restore-data,
               also bring back your data from then
  uninstall    Remove Counterphase and keep your data. With
               --delete-data, remove your data too
  status       Show what is installed

Options:
  --yes               You have agreed. Without it, uninstall prints
                      what would happen and exits; other commands ask
                      in the terminal
  -v, --verbose       Show full details and progress`,
  uninstallUsage: (cmd) => `Usage:
  ${cmd} [--delete-data] [--yes]

Removes Counterphase and keeps your data.
  --delete-data  Remove your data too
  --yes          Do it. Without this, it only says what would happen`,
  rollbackUsage: (cmd) => `Usage:
  ${cmd} [--restore-data] [--yes]

Switches to the other kept version.
  --restore-data  Also bring back your data from then
  --yes           You have agreed, so it does not ask`,
  unsupportedOption: (usage) => `Unsupported option.\n\n${usage}`,
  sandboxWrite: wrap72('The installer may not write there.\nIf an agent ran this in a closed-off area (sandbox), it has to run it outside that area. You can also run it yourself in a terminal window.'),
  unexpected: (code) => wrap72(`The installer stopped unexpectedly (${code}).`),
  forUser: (computer, size, isTest) => wrap72(`For the user: Counterphase is in beta. The download for this ${computer} is ${size}.${isTest ? ' This is a test release.' : ''}`),
  upToDate: (version) => wrap72(`Counterphase ${version} is installed and up to date.`),
  updateReady: 'An update is ready. Nothing was changed yet.',
  updateSummary: (current, next, size, isTest) => wrap72(`Update Counterphase ${current} to ${next} (${size}${isTest ? ', test release' : ''}).`),
  installSummary: (version, size, isTest) => wrap72(`Install Counterphase ${version} (${size}${isTest ? ', test release' : ''}).`),
  notInstalledPlan: 'Counterphase is not installed yet, and nothing was changed.',
  onlyForWhoAsks: 'Only for who asks:',
  describe: ({ current, version, isTest, size, host, node, root, removeCmd }) => [
    wrap72(`${current ? `Update Counterphase ${current} to` : 'Install Counterphase'} ${version}${isTest ? ' (TEST RELEASE from this computer)' : ''}`),
    wrap72(`  Download   ${size} from ${host}, signature checked`),
    wrap72(`  Contains   the Counterphase server and its own Node ${node} runtime`),
    describeField('Goes to    ', root),
    wrap72(`  ${current ? 'Your data is copied first, and the version you have now is kept.' : 'No administrator rights, nothing outside that folder, no start at login.'}`),
    describeField('To remove  ', removeCmd),
  ].join('\n'),
  installQuestion: 'Install it?',
  installedQuiet: (version, openCmd, isTty) => withLiteralLine(`Counterphase ${version} is installed. ${isTty ? 'Open it with:' : 'Next:'}`, openCmd),
  installedVerbose: (version, openCmd, suggestCmd, isTty) => `Counterphase ${version} is installed.\n${isTty ? 'Open it with:' : 'Next, for setting up in the browser:'}\n  ${openCmd}${isTty ? '' : `\nFor setting up with you, after your questions:\n  ${suggestCmd}`}`,
  notInstalledYet: 'Counterphase is not installed yet.',
  downgrade: (offered, current) => wrap72(`The download address offers ${offered}, which is older than your ${current}. Nothing was changed.`),
  belowFloor: belowFloorMessage,
  damaged: wrap72('This installation is damaged. Uninstall Counterphase and install it again. Your data is kept.'),
  alreadyUpToDate: (version) => wrap72(`Counterphase ${version} is up to date.`),
  updateQuestion: wrap72('Update now? Counterphase stops for a moment and your data is copied first.'),
  updatedQuiet: (version, rollbackCmd) => withLiteralLine(`Counterphase ${version} is in use. Roll back with:`, rollbackCmd),
  updatedVerbose: (version, current, rollbackCmd) => `${wrap72(`Counterphase ${version} is in use. Version ${current} is kept, so you can go back with:`)}\n  ${rollbackCmd}`,
  notInstalled: 'Counterphase is not installed.',
  noPrevious: 'There is no earlier version on this computer to go back to.',
  rollbackWithData: (current) => ` Your data from before ${current} comes back too, except what you deleted or made private since. The data you have now is set aside.`,
  rollbackKeepData: ' Your current data is used.',
  rollbackQuestion: (current, previous, data) => wrap72(`Go from Counterphase ${current} back to ${previous}?${data}`),
  rollbackForwardQuestion: (current, previous, data) => wrap72(`Switch from Counterphase ${current} forward to ${previous} again?${data}`),
  rolledBack: (version) => `Counterphase ${version} is in use again.`,
  rolledBackDataNote: wrap72('This version may omit notes and settings saved after the update. Counterphase keeps the newer data. Older versions that do not recognise agents by name may give access to agents you removed or muted.'),
  inBackgroundAgain: 'It runs in the background again.',
  runningAgain: 'Counterphase is running again.',
  openAgain: (cmd) => withLiteralLine('Open it again with:', cmd),
  customDataFolder: (dataDir) => withLiteralLine('Your data is in a folder you chose yourself', dataDir, 'Remove that folder by hand. Nothing was changed.'),
  alreadyRemovedDeleteQuestion: (dataDir) => withLiteralLine('Counterphase is already removed. Delete all remaining data in', dataDir, 'This cannot be undone.'),
  askUserFirst: wrap72('Nothing was changed. Ask the user first. After they agree, run the same command with --yes.'),
  howToRemove: wrap72('Nothing was changed. To remove Counterphase, run this again with --yes.'),
  howToDelete: wrap72('Nothing was changed. To delete your data, run this again with --yes.'),
  alreadyRemovedDeleted: (dataDir, platform = process.platform, hasStore = true, isWsl = onWsl(platform)) => `${withLiteralLine('Counterphase was already removed. Your data is deleted:', dataDir)}${hasStore || isWsl ? `\n${remainingSecretsNote(platform, true, isWsl)}` : ''}`,
  uninstallDeleteData: 'This also permanently deletes your Counterphase data, including saved items and notes. Saved mail passwords and API keys may remain in your system’s password store.',
  uninstallDeleteDataWsl: 'This also permanently deletes your Counterphase data, including saved items and notes, and removes what Counterphase saved in Windows Credential Manager. If something is left there, its name starts with “Counterphase/”.',
  uninstallKeepData: 'Your data is kept.',
  uninstallQuestion: (root, data) => withLiteralLine('Remove Counterphase from', root, data),
  uninstalledDeleted: 'Counterphase is removed. Your data is deleted.',
  uninstalledKept: (dataDir, platform = process.platform, hasSecrets = true, isWsl = onWsl(platform)) => `${withLiteralLine('Counterphase is removed. Your data is still in', dataDir, 'To delete it later, remove that folder.')}${hasSecrets ? `\n${remainingSecretsNote(platform, false, isWsl)}` : ''}`,
  uninstalledRemaining: (root) => withLiteralLine('One running runtime file remains in', root, 'Delete that folder after this command finishes.'),
  statusQuiet: (version) => `Counterphase ${version} is installed.`,
  statusVerbose: (version, root) => withLiteralLine(`Counterphase ${version} is installed in`, root),
  statusPrevious: (version, isForward = false) => (isForward ? `Version ${version} is kept to switch forward to.` : `Version ${version} is kept to go back to.`),
  statusOpen: (cmd) => withLiteralLine('Open it with:', cmd),
  nothingChanged: 'Nothing was changed.',
  stopped: 'Stopped. Nothing was changed.',
});

const OPTIONS = {
  yes: { type: 'boolean' },
  verbose: { type: 'boolean', short: 'v' },
  check: { type: 'boolean' },
  'restore-data': { type: 'boolean' },
  'delete-data': { type: 'boolean' },
  'test-source': { type: 'string' },
  'test-key': { type: 'string' },
  help: { type: 'boolean', short: 'h' },
};

export async function runInstaller(argv) {
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS });
    const [command] = positionals;
    // Leave at once: after a failure, the wait for the server would otherwise keep this process open.
    if (command === 'self-check') process.exit(await selfCheck().catch(() => 1));
    // The launcher of an installed copy sends `uninstall` and `rollback` here, so each explains itself.
    if (values.help && positionals.length === 1 && ['uninstall', 'rollback'].includes(command)) {
      const installation = openInstallation({ root: (await installedRoot(import.meta.url)) || defaultInstallDir(), platform: currentPlatform() });
      console.log(INSTALLER_WORDS[`${command}Usage`](howToRun(installation, command)));
      return 0;
    }
    if (values.help || positionals.length !== 1 || !Object.hasOwn(COMMANDS, command)) {
      console.log(INSTALLER_WORDS.usage);
      return values.help ? 0 : 2;
    }
    const platform = currentPlatform();
    const root = (await installedRoot(import.meta.url)) || defaultInstallDir();
    const installation = openInstallation({ root, platform, log: values.verbose ? (text) => console.log(text) : () => {} });
    return (await COMMANDS[command]({ installation, platform, values })) ?? 0;
  } catch (err) {
    // Ctrl+C at a question, so before anything was done.
    if (err?.name === 'Stopped') {
      console.error(`\n${INSTALLER_WORDS.stopped}`);
      return 130;
    }
    if (err instanceof ReleaseError || err?.name === 'CounterphaseError') console.error(err.message);
    else if (String(err?.code).startsWith('ERR_PARSE_ARGS')) console.error(INSTALLER_WORDS.unsupportedOption(INSTALLER_WORDS.usage));
    else if (['EPERM', 'EACCES', 'EROFS'].includes(err?.code)) console.error(INSTALLER_WORDS.sandboxWrite);
    else console.error(INSTALLER_WORDS.unexpected(err?.code || err?.name || 'error'));
    return 1;
  }
}

const COMMANDS = { 'setup-check': setupCheck, plan, install, update, rollback, uninstall, status };

async function setupCheck(context) {
  const current = await context.installation.named('current');
  if (current) return status(context);
  return plan(context);
}

async function findRelease({ platform, values }) {
  const source = await resolveReleaseSource({ testSource: values['test-source'], testKey: values['test-key'] });
  const manifest = await fetchManifest(source, { minVersion: source.minVersion });
  return { source, manifest, entry: pickArchive(manifest, platform) };
}

const sizeOf = ({ size }) => (size < 1e6 ? 'less than 1 MB' : `${Math.round(size / 1e6)} MB`);

const inShort = ({ source, entry }) => INSTALLER_WORDS.forUser(process.platform === 'darwin' ? 'Mac' : 'computer', sizeOf(entry), source.isTest);

function describe({ installation, release: { source, manifest, entry }, current }) {
  console.log(INSTALLER_WORDS.describe({
    current,
    version: manifest.version,
    isTest: source.isTest,
    size: sizeOf(entry),
    host: new URL(source.baseUrl).host,
    node: manifest.node,
    root: installation.root,
    removeCmd: howToRun(installation, 'uninstall'),
  }));
}

async function plan({ installation, platform, values }) {
  const current = await installation.named('current');
  const release = await findRelease({ platform, values });
  if (current && compareVersions(release.manifest.version, current) <= 0) {
    console.log(INSTALLER_WORDS.upToDate(current));
    return;
  }
  if (current) {
    console.log(INSTALLER_WORDS.updateReady);
    if (values.verbose) describe({ installation, release, current });
    else console.log(INSTALLER_WORDS.updateSummary(current, release.manifest.version, sizeOf(release.entry), release.source.isTest));
    return;
  }
  console.log(`${INSTALLER_WORDS.notInstalledPlan}\n${inShort(release)}`);
  if (values.verbose) {
    console.log(`\n${INSTALLER_WORDS.onlyForWhoAsks}`);
    describe({ installation, release, current });
  }
}

async function install(context) {
  const { installation, values } = context;
  if (await installation.isInstalled()) return update(context);
  const release = await findRelease(context);
  if (values.verbose) describe({ installation, release });
  else if (!values.yes) console.log(INSTALLER_WORDS.installSummary(release.manifest.version, sizeOf(release.entry), release.source.isTest));
  if (!(await agree(INSTALLER_WORDS.installQuestion, values))) return 3;
  await installation.install(release);
  const openCmd = howToRun(installation, 'open');
  if (values.verbose) {
    console.log(INSTALLER_WORDS.installedVerbose(release.manifest.version, openCmd, howToRun(installation, 'suggest'), process.stdin.isTTY));
  } else {
    console.log(INSTALLER_WORDS.installedQuiet(release.manifest.version, openCmd, process.stdin.isTTY));
  }
}

async function update(context) {
  const { installation, platform, values } = context;
  const current = await installation.named('current');
  if (!current) throw new ReleaseError(INSTALLER_WORDS.notInstalledYet, 'not_installed');
  const source = await resolveReleaseSource({ testSource: values['test-source'], testKey: values['test-key'] });
  const manifest = await fetchManifest(source);
  const order = compareVersions(manifest.version, current);
  if (order < 0) throw new ReleaseError(INSTALLER_WORDS.downgrade(manifest.version, current), 'downgrade');
  if (source.minVersion && compareVersions(manifest.version, source.minVersion) < 0) {
    throw new ReleaseError(INSTALLER_WORDS.belowFloor(manifest.version, source.minVersion), 'below_floor');
  }
  const release = { source, manifest, entry: pickArchive(manifest, platform) };
  if (order === 0) {
    const isComplete = await verifyUnpacked(installation.versionDir(current), { version: current, platform }).then(() => true, () => false);
    if (!isComplete) throw new ReleaseError(INSTALLER_WORDS.damaged, 'damaged');
    console.log(INSTALLER_WORDS.alreadyUpToDate(current));
    return 0;
  }
  if (values.verbose) describe({ installation, release, current });
  else if (values.check || !values.yes) console.log(INSTALLER_WORDS.updateSummary(current, release.manifest.version, sizeOf(release.entry), release.source.isTest));
  if (values.check) return 0;
  if (!(await agree(INSTALLER_WORDS.updateQuestion, values))) return 3;
  const result = await installation.update(release);
  const rollbackCmd = howToRun(installation, 'rollback');
  if (values.verbose) console.log(INSTALLER_WORDS.updatedVerbose(release.manifest.version, current, rollbackCmd));
  else console.log(INSTALLER_WORDS.updatedQuiet(release.manifest.version, rollbackCmd));
  await sayHowToOpen(installation, result);
}

async function rollback({ installation, values }) {
  const [current, previous] = [await installation.named('current'), await installation.named('previous')];
  if (!current) throw new ReleaseError(INSTALLER_WORDS.notInstalled, 'not_installed');
  if (!previous) throw new ReleaseError(INSTALLER_WORDS.noPrevious, 'no_previous');
  const isForward = compareVersions(previous, current) > 0;
  const data = values['restore-data'] ? INSTALLER_WORDS.rollbackWithData(current) : INSTALLER_WORDS.rollbackKeepData;
  const question = isForward
    ? INSTALLER_WORDS.rollbackForwardQuestion(current, previous, data)
    : INSTALLER_WORDS.rollbackQuestion(current, previous, data);
  if (!(await agree(question, values))) return 3;
  const result = await installation.rollback({ restoreData: values['restore-data'] });
  console.log(INSTALLER_WORDS.rolledBack(result.version));
  if (!values['restore-data'] && !isForward) console.log(INSTALLER_WORDS.rolledBackDataNote);
  await sayHowToOpen(installation, result);
}

/** Agents get the permitted script; people get a command that works anywhere. */
export function howToRun(installation, command, { isTty = process.stdin.isTTY, platform = process.platform } = {}) {
  if (isTty) return `"${installation.launcher}" ${command}`;
  const isWindows = installation.launcher.endsWith('.cmd') || platform === 'win32';
  return isWindows
    ? `powershell -NoProfile -ExecutionPolicy Bypass -File counterphase.ps1 ${command}`
    : `counterphase.sh ${command}`;
}

/** Versions before `open` only have `serve`. */
async function howToOpen(installation) {
  const open = path.join(installation.versionDir(await installation.named('current')), 'web', 'server', 'commands', 'open.mjs');
  return howToRun(installation, await fs.access(open).then(() => 'open', () => 'serve'));
}

async function sayHowToOpen(installation, { stopped, restarted, inBackground }) {
  if (inBackground) console.log(INSTALLER_WORDS.inBackgroundAgain);
  else if (restarted) console.log(INSTALLER_WORDS.runningAgain);
  else if (stopped) console.log(INSTALLER_WORDS.openAgain(await howToOpen(installation)));
}

async function uninstall({ installation, values }) {
  if (!(await installation.isInstalled())) {
    if (values['delete-data']) {
      const kept = await installation.keptData();
      if (kept.isCustom) {
        throw new ReleaseError(INSTALLER_WORDS.customDataFolder(kept.dataDir), 'custom_data_folder');
      }
      if (kept.exists) {
        const question = INSTALLER_WORDS.alreadyRemovedDeleteQuestion(kept.dataDir);
        if (!values.yes) {
          console.log(`${question}\n${process.stdin.isTTY ? INSTALLER_WORDS.howToDelete : INSTALLER_WORDS.askUserFirst}`);
          return 3;
        }
        const { dataDir } = await installation.deleteKeptData();
        console.log(INSTALLER_WORDS.alreadyRemovedDeleted(dataDir, process.platform, hasSecretTool(process.platform)));
        return 0;
      }
    }
    throw new ReleaseError(INSTALLER_WORDS.notInstalled, 'not_installed');
  }
  const deleting = onWsl(process.platform) ? INSTALLER_WORDS.uninstallDeleteDataWsl : INSTALLER_WORDS.uninstallDeleteData;
  const data = values['delete-data'] ? deleting : INSTALLER_WORDS.uninstallKeepData;
  if (!values.yes) {
    // A person reads what to type. An agent, which has no terminal, is told to ask first.
    console.log(`${INSTALLER_WORDS.uninstallQuestion(installation.root, data)}\n${process.stdin.isTTY ? INSTALLER_WORDS.howToRemove : INSTALLER_WORDS.askUserFirst}`);
    return 3;
  }
  const { dataDir, dataDeleted, remainingRoot, secretsKept } = await installation.uninstall({ deleteData: values['delete-data'] });
  console.log(dataDeleted ? INSTALLER_WORDS.uninstalledDeleted : INSTALLER_WORDS.uninstalledKept(dataDir, process.platform, secretsKept));
  if (remainingRoot) console.log(INSTALLER_WORDS.uninstalledRemaining(remainingRoot));
}

async function status({ installation, values }) {
  const [current, previous] = [await installation.named('current'), await installation.named('previous')];
  if (!current) {
    // An answer, not a failure: an agent shows a failed command in red.
    console.log(INSTALLER_WORDS.notInstalled);
    return 0;
  }
  if (!values.verbose) {
    console.log(INSTALLER_WORDS.statusQuiet(current));
    return;
  }
  console.log(INSTALLER_WORDS.statusVerbose(current, installation.root));
  if (previous) console.log(INSTALLER_WORDS.statusPrevious(previous, compareVersions(previous, current) > 0));
  console.log(INSTALLER_WORDS.statusOpen(await howToOpen(installation)));
}

async function agree(question, { yes }) {
  if (yes) return true;
  if (!process.stdin.isTTY) {
    console.log(`${question}\n${INSTALLER_WORDS.askUserFirst}`);
    return false;
  }
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (/^y(es)?$/i.test((await prompt.question(`${question} [y/N] `)).trim())) return true;
  } catch (err) {
    if (err?.code !== 'ABORT_ERR') throw err;
    throw Object.assign(new Error('Stopped.'), { name: 'Stopped' });
  } finally {
    prompt.close();
  }
  console.log(INSTALLER_WORDS.nothingChanged);
  return false;
}

/**
 * Runs inside the judged version: start its server, read the page, stop it, and read the feed from the data folder. Nobody approved
 * this program, so the server has to refuse it the feed. It does not ask as the person: that would count as their visit.
 */
async function selfCheck() {
  const web = new URL('../../web/', import.meta.url);
  const dataDir = process.env.COUNTERPHASE_DATA_DIR;
  if (!dataDir) return 1;
  const { stopRunningServer, waitForRunningServer } = await import(new URL('server/commands/running-server.mjs', web).href);
  const { SERVER_API } = await import(new URL('src/adapter/serverAdapter.js', web).href);
  const { createConfigFile } = await import(new URL('server/config.mjs', web).href);
  const { openDoors } = await import(new URL('server/door.mjs', web).href);
  const { openFeedStore } = await import(new URL('server/feed-store.mjs', web).href);
  // This short-lived probe only checks local HTTP startup and is killed below.
  // Keep the session guard on the updater and every persistent server launch.
  const env = { ...process.env };
  delete env.SSH_CONNECTION;
  delete env.SSH_CLIENT;
  delete env.SSH_TTY;
  const server = spawn(process.execPath, [fileURLToPath(new URL('counterphase.mjs', web)), 'serve', '--no-open', '--port', '0'], { env, stdio: 'ignore', windowsHide: true });
  const ended = new Promise((resolve) => server.once('exit', resolve));
  const early = ended.then(() => { throw new Error('The server stopped early.'); });
  early.catch(() => {});
  try {
    const { pid, port, token } = await Promise.race([waitForRunningServer(dataDir), early]);
    const origin = `http://127.0.0.1:${port}`;
    const page = await fetch(`${origin}/`);
    const answer = await (await fetch(origin + SERVER_API.items, { headers: { [SERVER_API.tokenHeader]: token } })).json();
    if (pid !== server.pid || !page.ok || answer.code !== 'agent_not_approved') return 1;
    await stopRunningServer(dataDir);
    if ((await ended) !== 0) return 1;
    const { feeds } = await createConfigFile(dataDir).read();
    const store = await openFeedStore({ dataDir });
    try {
      return Array.isArray(openDoors(store).agents.listItems(feeds)) ? 0 : 1;
    } finally {
      await store.close();
    }
  } finally {
    server.kill('SIGKILL');
  }
}

if (process.argv[1] && await fs.realpath(process.argv[1]).catch(() => '') === await fs.realpath(fileURLToPath(import.meta.url))) {
  process.exitCode = await runInstaller(process.argv.slice(2));
}
