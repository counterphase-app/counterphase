/** `counterphase delete-data`: start over, or leave nothing behind. Only a person at a real terminal can do it. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { isWsl } from '../../live-reader.mjs';
import { commandFor } from '../command-words.mjs';
import { createCredentialStore, EXTRA_KEYS, PROVIDERS, SERVICE } from '../credentials.mjs';
import { CounterphaseError } from '../errors.mjs';
import { SECRET_NAMES, SETTINGS_FILE as SOCIAL_FILE } from '../modules/social-actions/names.mjs';
import { createTerminal } from '../setup-terminal.mjs';
import { DATA_DIR_ENV, resolveDataDir } from '../storage.mjs';
import { findInstallRoot, readRunningServer } from './running-server.mjs';
import { createService } from './service.mjs';

export const usage = 'counterphase delete-data       Delete everything Counterphase has saved, including passwords';
/** Only names that Counterphase makes. The folder can be one the person chose, with other things in it. */
const SIDECAR = String.raw`(?:\.(?:unreadable-\d+(?:-\d+)?|\d+\.[0-9a-f]+\.tmp|part))?`;
const OWN = new RegExp(`^(?:counterphase(?:\\.backup)?\\.db.*|(?:items|state|config|remembered|running|port|overrides-history)\\.json${SIDECAR}|(?:algorithm|rules|people)\\.jsonc${SIDECAR}|modules|backups|pictures|site-icons|articles|speech|transcripts|transcribe-work|attachments|hook-sessions)$`);
const HEX12_RE = /^[0-9a-f]{12}$/;
const SIGNIN_MAX_PARTS = 4;

/** @param {{ argv: string[], dataDir: string, platform?: NodeJS.Platform, terminal?: ReturnType<typeof createTerminal>, credentials?: ReturnType<typeof createCredentialStore>, isTerminal?: boolean }} options */
export async function run({
  argv, dataDir, platform = process.platform, terminal = createTerminal(), credentials = createCredentialStore({ dataDir }), isTerminal = Boolean(process.stdin.isTTY && process.stdout.isTTY),
}) {
  if (argv.length) {
    if (!['-h', '--help'].includes(argv[0])) throw new CounterphaseError(`This command takes no options.\n\nUsage:\n  ${usage}`, 'usage');
    return terminal.print(`Usage:\n  ${usage}`);
  }
  if (!isTerminal) throw new CounterphaseError('This needs a person at a real terminal window.', 'needs_terminal');
  const root = await findInstallRoot(import.meta.url);
  if (root && (await createService({ root, dataDir })?.isInstalled())) {
    throw new CounterphaseError(`Counterphase starts with this computer. Turn that off first with: ${commandFor('service uninstall')}`, 'running');
  }
  if (await readRunningServer(dataDir)) throw new CounterphaseError(`Counterphase is running. Stop it first with: ${commandFor('stop')}`, 'running');

  const removesApiKeys = ownsKeys(dataDir) || isScopedStore(credentials);
  terminal.print(`This deletes everything Counterphase has saved in ${dataDir}:
your items, notes, choices, sources, setup, what it learnt, your visits, its copies, the connection to your iPhone,
your agents, and the mail and calendar passwords, sign-ins${removesApiKeys ? ', and API keys (AI, X, Todoist)' : ''} in your password store. It cannot be undone.${isWsl({ platform }) ? `
Here the password store is Windows Credential Manager, or a desktop keyring if you set one up.` : ''}
Exports and system backups${platform === 'darwin' ? ' such as Time Machine' : ''} are yours to remove.
To keep a copy, stop here and use: ${commandFor('export <new folder>')}`);
  if ((await terminal.ask('Type delete everything to continue: ')).trim().toLowerCase() !== 'delete everything') return terminal.print('Nothing was changed.');
  const { mayRemain } = await forgetPasswords({ dataDir, credentials });
  await deleteOwnFiles(dataDir);
  return terminal.print(`Counterphase data deleted.${mayRemain ? `
Some account passwords or sign-ins may still be in your password store: a file that listed your
accounts could not be read. Look there for entries of “${credentials.service || SERVICE}” and remove them.` : ''}${isWsl({ platform }) ? `
To check Windows: open Credential Manager there, choose Windows Credentials, and look for names
that start with “Counterphase/”. Remove any that are left from this WSL system.` : ''}`);
}

/**
 * The default data folder owns the unscoped `app.counterphase.server` namespace; any other folder gets its own
 * scoped service name (`app.counterphase.server.<12-hex>`). Real OS home counts here, not `$HOME`.
 */
function ownsKeys(dataDir) {
  const env = { ...process.env, [DATA_DIR_ENV]: '' };
  return path.resolve(dataDir) === resolveDataDir({ env, home: os.userInfo().homedir });
}

const isScopedStore = (credentials) => typeof credentials?.service === 'string' && credentials.service !== SERVICE;

/** Collects all `account-<id>` and `signin-<key>` credential names belonging to accounts in `dataDir`. */
export async function collectAccountCredentialNames(dataDir) {
  return (await readAccountNames(dataDir)).names;
}

/**
 * The names, from the lists of accounts and from the copies of them that were set aside as unreadable.
 * `isWhole` is false when one of these cannot be read, so there may be more.
 */
async function readAccountNames(dataDir) {
  const names = new Set();
  let isWhole = true;
  const dir = path.join(dataDir, 'modules');
  const found = await fs.readdir(dir).catch((err) => {
    if (err.code !== 'ENOENT') isWhole = false;
    return [];
  });
  const isListOf = (file) => (name) => name === file || name.startsWith(`${file}.unreadable-`);
  const read = (name) => fs.readFile(path.join(dir, name), 'utf8').then(JSON.parse);
  for (const name of found.filter((one) => isListOf('mail.json')(one) || isListOf('calendar.json')(one))) {
    const accounts = await read(name).then((value) => value.accounts ?? [], () => null);
    if (!Array.isArray(accounts)) {
      isWhole = false;
      continue;
    }
    for (const account of accounts) {
      if (HEX12_RE.test(account?.id)) names.add(`account-${account.id}`);
      const grantKey = account?.grant?.key;
      if (HEX12_RE.test(grantKey)) {
        names.add(`signin-${grantKey}`);
        for (let part = 2; part <= SIGNIN_MAX_PARTS; part += 1) names.add(`signin-${grantKey}-${part}`);
      }
    }
  }
  // The sign-ins with which the person likes, boosts and replies. Their names are fixed, so all of them go when the file cannot say.
  for (const name of found.filter(isListOf(SOCIAL_FILE))) {
    const social = await read(name).catch(() => null);
    for (const [network, secret] of Object.entries(SECRET_NAMES)) if (!social || social[network]) names.add(secret);
  }
  return { names: [...names], isWhole };
}

/** Whether the password store holds anything of this data folder, so that nobody is told it does when it does not. */
export async function hasSavedSecrets({ dataDir, credentials = createCredentialStore({ dataDir }) }) {
  const { names, isWhole } = await readAccountNames(dataDir);
  if (names.length || !isWhole) return true;
  if (!ownsKeys(dataDir) && !isScopedStore(credentials)) return false;
  return (await Promise.all([...Object.keys(PROVIDERS), ...Object.keys(EXTRA_KEYS)].map((name) => credentials.has(name)))).some(Boolean);
}

/**
 * First the passwords: without the list of accounts nobody could find them again. `mayRemain` says that a list could not
 * be read, so some may still be there.
 */
export async function forgetPasswords({ dataDir, credentials = createCredentialStore({ dataDir }) }) {
  const apiKeys = (ownsKeys(dataDir) || isScopedStore(credentials))
    ? [...Object.keys(PROVIDERS), ...Object.keys(EXTRA_KEYS)]
    : [];
  const { names: accountNames, isWhole } = await readAccountNames(dataDir);
  const names = [...apiKeys, ...accountNames];
  // Asked all at once, which a store that takes a moment to start can answer in one go. Nothing goes until every answer is in.
  const saved = await Promise.all(names.map((name) => credentials.has(name)));
  for (const [i, name] of names.entries()) if (saved[i]) await credentials.remove(name);
  return { mayRemain: !isWhole };
}

/** @param {string} dataDir @param {{ isRunning?: boolean }} [options]   The server that runs keeps the file that says so */
export async function deleteOwnFiles(dataDir, { isRunning = false } = {}) {
  for (const name of await fs.readdir(dataDir).catch(() => [])) {
    if (OWN.test(name) && !(isRunning && name === 'running.json')) await fs.rm(path.join(dataDir, name), { recursive: true, force: true });
  }
  if (!isRunning) await fs.rmdir(dataDir).catch(() => {});
}
