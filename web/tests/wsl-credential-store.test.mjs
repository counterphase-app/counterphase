import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { forgetPasswords, hasSavedSecrets } from '../server/commands/delete-data.mjs';
import { createCredentialStore } from '../server/credentials.mjs';
import { CREDENTIAL_SCRIPT, createWindowsStore, findWindowsDrive, POWERSHELL_ARGS, runPowershell } from '../server/wsl-credentials.mjs';
import { INSTALLER_WORDS } from '../../packaging/plugin/installer.mjs';

// Invented values only. Nothing here reaches a real credential store.
const KEY = 'invented-key-0123456789';
const PASSWORD = JSON.stringify({ user: 'someone@example.com', password: 'invented password' });
const base64 = (text) => Buffer.from(text).toString('base64');

async function tempDir(t, name) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `counterphase-${name}-`));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A program in the place of powershell.exe, on a made-up drive C:. It keeps entries in a file and notes how it was called. */
async function fakeWindows(t) {
  const drive = await tempDir(t, 'drive-c');
  const folder = path.join(drive, 'Windows/System32/WindowsPowerShell/v1.0');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'powershell.exe'), `#!${process.execPath}
const fs = require('fs');
const at = (name) => require('path').join(__dirname, name);
const input = fs.readFileSync(0, 'utf8');
fs.appendFileSync(at('calls.jsonl'), JSON.stringify({ argv: process.argv.slice(2), input, env: process.env, cwd: process.cwd() }) + '\\n');
const [what, ...lines] = input.split('\\n').filter(Boolean);
const fields = lines.map((line) => Buffer.from(line, 'base64').toString());
const store = fs.existsSync(at('store.json')) ? JSON.parse(fs.readFileSync(at('store.json'))) : {};
const say = (text) => process.stdout.write('counterphase:' + text + '\\r\\n');
if (what === 'has') { for (const target of fields) say(target in store ? 'yes' : 'no'); say('ok'); }
if (what === 'read') say(fields[0] in store ? 'value ' + Buffer.from(store[fields[0]]).toString('base64') : 'none');
if (what === 'write') { store[fields[0]] = fields[3]; say('ok'); }
if (what === 'delete') { delete store[fields[0]]; say('ok'); }
if (what === 'test') say('value ' + Buffer.from(fields[3]).toString('base64'));
fs.writeFileSync(at('store.json'), JSON.stringify(store));
`, { mode: 0o755 });
  const readJson = async (name, otherwise) => fs.readFile(path.join(folder, name), 'utf8').catch(() => otherwise);
  return {
    mounts: `rootfs / lxfs rw 0 0\nC:\\134 ${drive} 9p rw,aname=drvfs;path=C:\\134 0 0\n`,
    calls: async () => (await readJson('calls.jsonl', '')).split('\n').filter(Boolean).map((line) => JSON.parse(line)),
    entries: async () => JSON.parse(await readJson('store.json', '{}')),
  };
}

async function setup(t) {
  const windows = await fakeWindows(t);
  const home = await tempDir(t, 'home');
  const dataDir = path.join(home, 'data');
  const env = { HOME: home, PATH: '/nowhere', WSL_DISTRO_NAME: 'Test' };
  const store = createCredentialStore({ dataDir, platform: 'linux', env, windows: { readMounts: () => windows.mounts } });
  return { windows, home, dataDir, env, store };
}

test('WSL without a keyring: saved through PowerShell, with the secret on stdin and nowhere else', async (t) => {
  const { windows, dataDir, store } = await setup(t);

  assert.deepEqual(await store.availability(), { available: true, where: 'Windows Credential Manager' });
  // Nothing was saved yet, so Windows is not asked about entries, and no file is made.
  assert.equal(await store.has('anthropic'), false);
  assert.equal(await store.get('anthropic'), null);
  assert.equal((await windows.calls()).length, 1);
  await assert.rejects(fs.stat(path.join(dataDir, 'modules')));

  await store.set('anthropic', KEY);
  await store.set('account-0123456789ab', PASSWORD);
  assert.equal(await store.get('anthropic'), KEY);
  assert.equal(await store.get('account-0123456789ab'), PASSWORD);

  const id = (await fs.readFile(path.join(dataDir, 'modules', 'windows-store.key'), 'utf8')).trim();
  assert.match(id, /^[0-9a-f]{12}$/);
  assert.equal((await fs.stat(path.join(dataDir, 'modules', 'windows-store.key'))).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(await windows.entries()).sort(), [`Counterphase/${store.service}/${id}/account-0123456789ab`, `Counterphase/${store.service}/${id}/anthropic`]);

  const before = (await windows.calls()).length;
  assert.deepEqual(await Promise.all(['anthropic', 'openai', 'jev', 'account-0123456789ab'].map((name) => store.has(name))), [true, false, false, true]);
  assert.equal((await windows.calls()).length, before + 1, 'questions that arrive together share one start');

  await store.remove('anthropic');
  assert.equal(await store.has('anthropic'), false);

  for (const call of await windows.calls()) {
    assert.deepEqual(call.argv, POWERSHELL_ARGS);
    for (const secret of [KEY, PASSWORD, 'invented password']) {
      for (const form of [secret, base64(secret)]) {
        assert.ok(!JSON.stringify(call.argv).includes(form), 'no secret in the arguments');
        assert.ok(!JSON.stringify(call.env).includes(form), 'no secret in the environment');
      }
    }
    assert.ok(call.cwd.endsWith('/Windows/System32'));
  }
  assert.ok((await windows.calls()).some((call) => call.input.split('\n').includes(base64(KEY))), 'the key goes over stdin');
});

test('The PowerShell text is one constant, and nothing in PowerShell itself handles what comes over stdin', () => {
  assert.equal(Buffer.from(POWERSHELL_ARGS.at(-1), 'base64').toString('utf16le'), CREDENTIAL_SCRIPT);
  assert.deepEqual(POWERSHELL_ARGS.slice(0, -1), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand']);
  const [before, after] = CREDENTIAL_SCRIPT.split(/@'\n[\s\S]*?\n'@\n/);
  assert.equal(before, "$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\ntry {\nMicrosoft.PowerShell.Utility\\Add-Type -TypeDefinition ");
  assert.equal(after, "[CounterphaseCredentials]::Run([Console]::In, [Console]::Out)\n} catch {\n[Console]::Out.WriteLine('counterphase:failed ' + $_.Exception.GetBaseException().GetType().Name)\n}\n");
  assert.doesNotMatch(CREDENTIAL_SCRIPT, /\$input/i, 'PowerShell would read stdin itself');
  // The command line that Windows allows.
  assert.ok(POWERSHELL_ARGS.join(' ').length < 32_000);
});

test('Drive C: is found in what the kernel says, never guessed', () => {
  assert.equal(findWindowsDrive('C:\\134 /mnt/c 9p rw,aname=drvfs;path=C:\\134;uid=1000 0 0'), '/mnt/c');
  assert.equal(findWindowsDrive('C:\\134 /windows/c drvfs rw 0 0'), '/windows/c', 'the root that /etc/wsl.conf chose');
  assert.equal(findWindowsDrive('drvfsa /mnt/c virtiofs rw 0 0'), '/mnt/c');
  assert.equal(findWindowsDrive('/dev/sdb /mnt/c ext4 rw 0 0'), null, 'an ordinary folder there is not Windows');
  assert.equal(findWindowsDrive('D:\\134 /mnt/d 9p rw,aname=drvfs;path=D:\\134 0 0'), null);
  assert.equal(findWindowsDrive(''), null);
});

test('A PowerShell that hangs is killed, and the store says so', async () => {
  const started = Date.now();
  const result = await runPowershell(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], 'read\n', { env: {}, timeoutMs: 300 });
  assert.equal(result.isLate, true);
  assert.ok(Date.now() - started < 5000);

  const store = createWindowsStore({
    serviceName: 'app.counterphase.server.late', dataDir: '/nowhere', env: {}, readMounts: () => 'C:\\134 /mnt/c 9p rw 0 0', isFile: () => true,
    run: (file, args, input, options) => runPowershell(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], input, { ...options, env: {}, cwd: undefined }), timeoutMs: 200,
  });
  assert.deepEqual(await store.check(), { ok: false, why: 'Windows PowerShell did not answer in time.' });
});

test('WSL: why Windows Credential Manager cannot be used is said truthfully', async (t) => {
  const mounts = 'C:\\134 /mnt/c 9p rw 0 0';
  const why = async (name, output, extra = {}) => (await createWindowsStore({
    serviceName: name, dataDir: '/nowhere', env: {}, readMounts: () => mounts, isFile: () => true, run: async () => ({ code: 0, output }), ...extra,
  }).check()).why;
  assert.equal(await why('a', '', { readMounts: () => '' }), 'Windows drive C: is not available inside this WSL system.');
  assert.equal(await why('b', '', { isFile: () => false }), 'Windows PowerShell was not found on drive C:.');
  assert.equal(await why('c', ''), 'Windows PowerShell gave no answer. Check that WSL interop is on, and that no company rule limits PowerShell.');
  assert.equal(await why('d', 'counterphase:failed PSNotSupportedException\n'), 'Windows PowerShell could not use Credential Manager (PSNotSupportedException). A company rule may block it.');
  assert.equal(await why('d2', 'counterphase:failed NoInput\n'), 'Windows PowerShell did not receive the request.');
  assert.equal(await why('e', 'counterphase:error 1312\n'), 'Windows Credential Manager refused the request (Windows error 1312).');
  assert.equal(await why('f', 'counterphase:value AAAA\n'), 'Windows Credential Manager did not give back what was saved in it.');

  // The socket of a closed terminal: asked once more without it.
  const asked = [];
  const store = createWindowsStore({
    serviceName: 'g', dataDir: '/nowhere', env: { WSL_INTEROP: '/run/WSL/1_interop' }, readMounts: () => mounts, isFile: () => true,
    run: async (file, args, input, { env }) => {
      asked.push(env.WSL_INTEROP);
      return { code: 1, output: env.WSL_INTEROP ? '' : `counterphase:value ${input.split('\n')[4]}\n` };
    },
  });
  assert.deepEqual(await store.check(), { ok: true });
  assert.deepEqual(asked, ['/run/WSL/1_interop', undefined]);

  // The whole reason, as a person reads it.
  const home = await tempDir(t, 'home');
  const none = createCredentialStore({ dataDir: path.join(home, 'data'), platform: 'linux', env: { HOME: home, PATH: '/nowhere', WSL_DISTRO_NAME: 'Test' }, windows: { readMounts: () => '' } });
  assert.deepEqual(await none.availability(), {
    available: false,
    reason: 'Passwords and keys can’t be kept safely here, because Counterphase found no desktop keyring and could not use Windows Credential Manager. Windows drive C: is not available inside this WSL system.',
  });
  await assert.rejects(none.set('anthropic', KEY), (err) => err.code === 'key_store_failed' && !err.message.includes(KEY));
});

test('delete-data removes the Windows entries, and stops rather than leave them behind unsaid', async (t) => {
  const { windows, dataDir, env, store } = await setup(t);
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'modules', 'mail.json'), JSON.stringify({ accounts: [{ id: '0123456789ab' }] }));
  await store.set('account-0123456789ab', PASSWORD);
  await store.set('openai', KEY);
  assert.equal(await hasSavedSecrets({ dataDir, credentials: store }), true);

  const cut = createCredentialStore({ dataDir, platform: 'linux', env, windows: { readMounts: () => '' } });
  await assert.rejects(forgetPasswords({ dataDir, credentials: cut }), /Windows Credential Manager could not be read\. Windows drive C:/);
  assert.equal(Object.keys(await windows.entries()).length, 2);
  assert.ok((await fs.readdir(path.join(dataDir, 'modules'))).includes('windows-store.key'));

  await forgetPasswords({ dataDir, credentials: store });
  assert.deepEqual(await windows.entries(), {});
});

test('WSL with a working keyring uses the keyring, and still finds what was saved in Windows before', async (t) => {
  const { windows, home, dataDir, env, store } = await setup(t);
  await store.set('openai', KEY);

  const bin = path.join(home, 'bin');
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, 'secret-tool'), '#!/bin/sh\n', { mode: 0o755 });
  const keyring = new Map();
  const run = async (file, args, input = '') => {
    const account = args.at(-1);
    if (args[0] === 'store') keyring.set(account, input);
    if (args[0] === 'clear') keyring.delete(account);
    const output = keyring.get(account);
    return { code: args[0] === 'lookup' && !output ? 1 : 0, hadOutput: keyring.has(account), output, complaint: false };
  };
  const both = createCredentialStore({
    dataDir, platform: 'linux', env: { ...env, PATH: bin, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nowhere' }, run, windows: { readMounts: () => windows.mounts },
  });
  assert.deepEqual(await both.availability(), { available: true, where: 'your desktop keyring (Secret Service)' });
  assert.equal(await both.get('openai'), KEY, 'saved in Windows before the keyring was there');

  await both.set('openai', 'invented-newer-key-42');
  assert.equal(keyring.get('openai'), 'invented-newer-key-42');
  assert.deepEqual(await windows.entries(), {}, 'no old copy stays in Windows');
  assert.equal(await both.get('openai'), 'invented-newer-key-42');
  assert.equal(await both.has('openai'), true);
  await both.remove('openai');
  assert.equal(await both.has('openai'), false);
});

test('WSL: uninstall names Windows Credential Manager and how to remove the entries', () => {
  for (const words of [
    INSTALLER_WORDS.uninstalledKept('/home/someone/data', 'linux', true, true),
    INSTALLER_WORDS.alreadyRemovedDeleted('/home/someone/data', 'linux', false, true),
  ]) {
    assert.match(words.replace(/\s+/g, ' '), /Windows Credential Manager\. To remove them, open Credential Manager in Windows, choose Windows Credentials, and remove the entries that start with “Counterphase\/”\./);
    for (const line of words.split('\n')) assert.ok(line.length <= 72 || line.startsWith('  /'), line);
  }
  assert.match(INSTALLER_WORDS.uninstallDeleteDataWsl, /Windows Credential Manager/);
});
