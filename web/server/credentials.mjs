/**
 * API keys and account sign-in details in the operating system's credential store, with no dependencies.
 *
 * A secret only ever travels over a child process's stdin, never in its arguments or environment.
 * Where that is not possible, saving is unavailable. There is no plaintext fallback.
 * In WSL without a desktop keyring, the store is Windows Credential Manager, see wsl-credentials.mjs.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isWsl } from '../live-reader.mjs';
import { findExecutable } from './ai-detect.mjs';
import { CounterphaseError } from './errors.mjs';
import { DATA_DIR_ENV, resolveDataDir } from './storage.mjs';
import { createWindowsStore } from './wsl-credentials.mjs';

export const PROVIDERS = Object.freeze({
  anthropic: { label: 'Anthropic' },
  openai: { label: 'OpenAI' },
  google: { label: 'Google Gemini' },
  openrouter: { label: 'OpenRouter' },
  // Any address that speaks the OpenAI format. The value starts with that address, so that its key goes nowhere else.
  custom: { label: 'Own address' },
});
/** Keys for features outside the general AI provider list. */
export const EXTRA_KEYS = Object.freeze({
  jev: { label: 'TypeSafe Jev' },
  xai: { label: 'xAI (X through Grok)' },
  todoist: { label: 'Todoist (https://api.todoist.com)' },
});
/** Those that a name is enough for. An own address needs the page, where the person sees where the key goes. */
export const KEY_PROVIDERS = Object.freeze(Object.keys(PROVIDERS).filter((id) => id !== 'custom'));
export const SERVICE = 'app.counterphase.server';
const NO_KEYRING = 'Passwords and keys can’t be kept safely here, because Counterphase did not find a desktop keyring with the command “secret-tool”. On Debian or Ubuntu, install the package “libsecret-tools” and run a keyring such as GNOME Keyring.';
const noStoreOnWsl = (why) => `Passwords and keys can’t be kept safely here, because Counterphase found no desktop keyring and could not use Windows Credential Manager. ${why}`;
const SECURITY = '/usr/bin/security';
/** `security` exits with this code when there is no such entry. */
const MAC_NOT_FOUND = 44;
/** One mail account or calendar. The value is text that its feature understands. */
const ACCOUNT_RE = /^account-[0-9a-f]{12}$/;
/**
 * What lets Counterphase sign in again to one Google or Microsoft account, see sign-in/keeper.mjs. A long one is kept in up to four
 * parts, because one entry holds at most 1500 characters.
 */
const SIGN_IN_RE = /^signin-[0-9a-f]{12}(-[2-4])?$/;
const isAccountName = (name) => ACCOUNT_RE.test(name) || SIGN_IN_RE.test(name);

function canonicalPath(target) {
  let cur = path.resolve(target);
  const tail = [];
  while (true) {
    try {
      const real = fs.realpathSync(cur);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(target);
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * Default real-home data folder keeps `app.counterphase.server` (no migration for existing installs).
 * Any other data folder (custom COUNTERPHASE_DATA_DIR, fake $HOME, or alternate XDG_DATA_HOME) gets
 * an isolated service name `app.counterphase.server.<12-hex>` derived from sha256(realpath).
 */
export function serviceNameFor({ dataDir, env = process.env, platform = process.platform, realHome = os.userInfo().homedir } = {}) {
  const defaultEnv = { ...env, [DATA_DIR_ENV]: '' };
  if (env.HOME && path.resolve(env.HOME) !== path.resolve(realHome)) {
    delete defaultEnv.XDG_DATA_HOME;
  }
  const defaultDir = canonicalPath(resolveDataDir({ env: defaultEnv, platform, home: realHome }));
  const effectiveHome = env.HOME || os.homedir();
  const effectiveDir = canonicalPath(dataDir ? path.resolve(dataDir) : resolveDataDir({ env, platform, home: effectiveHome }));
  if (effectiveDir === defaultDir) return SERVICE;
  const hash = crypto.createHash('sha256').update(effectiveDir).digest('hex').slice(0, 12);
  return `${SERVICE}.${hash}`;
}

/**
 * @param {{ dataDir?: string, service?: string, platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, realHome?: string, keychain?: string, run?: typeof runCommand, windows?: object }} [options]
 *   `keychain` points tests at a temporary keychain file, and `windows` puts a stand-in in the place of PowerShell.
 */
export function createCredentialStore({ dataDir, service, platform = process.platform, env = process.env, realHome = os.userInfo().homedir, keychain, run = runCommand, windows } = {}) {
  const serviceName = service || serviceNameFor({ dataDir, env, platform, realHome });
  const keychainArgs = keychain ? [keychain] : [];
  const account = (provider) => {
    if (!Object.hasOwn(PROVIDERS, provider) && !Object.hasOwn(EXTRA_KEYS, provider) && !isAccountName(provider)) throw new CounterphaseError('Unknown API provider.', 'invalid_provider');
    return provider;
  };
  const labelOf = (provider) => (Object.hasOwn(PROVIDERS, provider)
    ? `Counterphase ${PROVIDERS[provider].label} key`
    : Object.hasOwn(EXTRA_KEYS, provider)
      ? `Counterphase ${EXTRA_KEYS[provider].label} key`
      : 'Counterphase account');

  if (platform === 'darwin') {
    return {
      service: serviceName,
      availability: async () => ({ available: true, where: 'the macOS Keychain' }),
      async has(provider) {
        const result = await run(SECURITY, ['find-generic-password', '-s', serviceName, '-a', account(provider), ...keychainArgs]);
        return result.code === 0;
      },
      async set(provider, secret) {
        const hex = Buffer.from(assertSecret(secret, provider), 'utf8').toString('hex');
        // `security -i` reads commands from stdin. Passing -w as a normal argument would show the key in `ps`.
        const command = ['add-generic-password', '-U', '-s', serviceName, '-a', account(provider), '-l',
          `"${labelOf(provider)}"`, '-X', hex, ...(keychain ? [`"${keychain}"`] : [])].join(' ');
        await run(SECURITY, ['-i'], `${command}\n`);
        // Interactive mode exits 0 even when a command fails, so compare what was stored.
        const stored = await run(
          SECURITY, ['find-generic-password', '-w', '-s', serviceName, '-a', provider, ...keychainArgs], '', { capture: true },
        );
        if (stored.output?.trim() !== secret) throw storeFailed();
      },
      /** The stored value, or null when there is none. */
      async get(provider) {
        const result = await run(
          SECURITY, ['find-generic-password', '-w', '-s', serviceName, '-a', account(provider), ...keychainArgs], '', { capture: true },
        );
        if (result.code === MAC_NOT_FOUND) return null;
        if (result.code !== 0 || !result.output) throw readFailed();
        return result.output.trim();
      },
      async remove(provider) {
        const result = await run(SECURITY, ['delete-generic-password', '-s', serviceName, '-a', account(provider), ...keychainArgs]);
        if (result.code !== 0 && result.code !== MAC_NOT_FOUND) throw removeFailed();
      },
    };
  }

  if (platform === 'linux') {
    const tool = () => findExecutable('secret-tool', { env, platform });
    const keyring = {
      service: serviceName,
      async availability() {
        const file = await tool();
        // The command and the bus can be there without a keyring behind them. Looking for something that nobody saved asks nothing of the person.
        const isThere = file && env.DBUS_SESSION_BUS_ADDRESS && !(await run(file, ['lookup', 'service', serviceName, 'account', 'nothing'], '', { complaint: true })).complaint;
        return isThere
          ? { available: true, where: 'your desktop keyring (Secret Service)' }
          : { available: false, reason: NO_KEYRING };
      },
      async has(provider) {
        const file = await tool();
        if (!file) return false;
        const result = await run(file, ['search', 'service', serviceName, 'account', account(provider)]);
        return result.code === 0 && result.hadOutput;
      },
      async set(provider, secret) {
        const value = assertSecret(secret, account(provider));
        const file = await tool();
        if (!file) throw storeFailed();
        const result = await run(file, ['store', `--label=${labelOf(provider)}`, 'service', serviceName,
          'account', provider], value);
        if (result.code !== 0) throw storeFailed();
      },
      async get(provider) {
        const name = account(provider);
        const file = await tool();
        if (!file) throw readFailed();
        // The tool reports "not found" and a locked keyring in the same way.
        const result = await run(file, ['lookup', 'service', serviceName, 'account', name], '', { capture: true });
        return result.code === 0 && result.output ? result.output.trim() : null;
      },
      async remove(provider) {
        const name = account(provider);
        const file = await tool();
        if (!file) throw removeFailed();
        await run(file, ['clear', 'service', serviceName, 'account', name]);
        if (await this.has(name)) throw removeFailed();
      },
    };
    if (!isWsl({ platform, env })) return keyring;
    const store = createWindowsStore({ serviceName, env, dataDir: dataDir || resolveDataDir({ env, platform, home: env.HOME || os.homedir() }), ...windows });
    return withWindowsStore(keyring, store, { account, labelOf, hasTool: async () => Boolean(await tool()) });
  }

  const reason = 'Passwords and keys can’t be kept safely on this system yet.';
  return {
    service: serviceName,
    availability: async () => ({ available: false, reason }),
    has: async () => false,
    set: async () => {
      throw new CounterphaseError(reason, 'keys_unavailable');
    },
    get: async () => null,
    remove: async () => {},
  };
}

/**
 * WSL: a desktop keyring where there is a working one, else Windows Credential Manager. Which one works can change from one
 * start to the next, so reading and removing cover both. Windows is read first: a save to the keyring removes the Windows
 * entry, so whatever is still there is the newer one. Windows is not asked until something has been saved in it.
 */
function withWindowsStore(keyring, store, { account, labelOf, hasTool }) {
  const inKeyring = async () => (await keyring.availability()).available;
  /** The Windows answer, else the keyring's. A failure of Windows is not an answer of "nothing". */
  async function either(fromWindows, fromKeyring, isAnswer) {
    let failure;
    try {
      const found = await fromWindows();
      if (isAnswer(found)) return found;
    } catch (err) {
      failure = err;
    }
    const found = await fromKeyring();
    if (failure && !isAnswer(found)) throw failure;
    return found;
  }
  return {
    service: keyring.service,
    async availability() {
      const own = await keyring.availability();
      if (own.available) return own;
      const { ok, why } = await store.check();
      return ok ? { available: true, where: 'Windows Credential Manager' } : { available: false, reason: noStoreOnWsl(why) };
    },
    async has(provider) {
      const name = account(provider);
      return either(() => store.has(name), () => keyring.has(name), Boolean);
    },
    async set(provider, secret) {
      const name = account(provider);
      const value = assertSecret(secret, name);
      if (!(await inKeyring())) return store.set(name, value, labelOf(name));
      await keyring.set(name, value);
      return store.remove(name);
    },
    async get(provider) {
      const name = account(provider);
      return either(() => store.get(name), async () => ((await hasTool()) ? keyring.get(name) : null), (value) => value !== null);
    },
    async remove(provider) {
      const name = account(provider);
      if (await hasTool()) await keyring.remove(name);
      await store.remove(name);
    },
  };
}

function readFailed() {
  return new CounterphaseError('The credential store could not be read. Unlock it and try again.', 'key_read_failed');
}

function removeFailed() {
  return new CounterphaseError('The entry could not be removed from the credential store. Unlock it and try again.', 'key_remove_failed');
}

function storeFailed() {
  return new CounterphaseError('This could not be saved in the credential store. Nothing was written elsewhere.', 'key_store_failed');
}

function assertSecret(secret, name) {
  if (isAccountName(name)) {
    // `security -i` reads at most 4096 characters per line, and the value takes two for each one.
    if (typeof secret !== 'string' || !/^[\x20-\x7e]{2,1500}$/.test(secret) || secret !== secret.trim()) {
      throw new CounterphaseError('Those sign-in details are too long to save. Nothing was saved.', 'invalid_key');
    }
    return secret;
  }
  if (typeof secret !== 'string' || !/^[\x21-\x7e]{8,500}$/.test(secret)) {
    throw new CounterphaseError('That does not look like an API key. Nothing was saved.', 'invalid_key');
  }
  return secret;
}

/** Output is dropped unless asked for, because some tools print the secret beside the match. `complaint` asks only whether the tool complained. */
export function runCommand(file, args, input = '', { capture = false, complaint = false } = {}) {
  return new Promise((resolve) => {
    let hadOutput = false;
    let output = '';
    let hasComplained = false;
    const child = spawn(file, args, { stdio: ['pipe', 'pipe', complaint ? 'pipe' : 'ignore'], timeout: 30_000, windowsHide: true });
    child.stderr?.on('data', () => { hasComplained = true; });
    child.stdout.on('data', (chunk) => {
      hadOutput = true;
      if (capture) output += chunk;
    });
    child.on('error', () => resolve({ code: -1, hadOutput, ...(complaint ? { complaint: true } : {}) }));
    child.on('close', (code) => resolve({ code: code ?? -1, hadOutput, ...(capture ? { output } : {}), ...(complaint ? { complaint: hasComplained || code === null } : {}) }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}
