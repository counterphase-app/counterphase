/** Stub-only tests for per-dataDir keychain scoping and honest credential cleanup on delete/uninstall. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { INSTALLER_WORDS } from '../../packaging/plugin/installer.mjs';
import { collectAccountCredentialNames, forgetPasswords } from '../server/commands/delete-data.mjs';
import { createCredentialStore, EXTRA_KEYS, PROVIDERS, SERVICE, serviceNameFor } from '../server/credentials.mjs';
import { resolveDataDir } from '../server/storage.mjs';

/** Pure in-memory stub mimicking macOS `security` and Linux `secret-tool` across multiple service names. */
function createFakeOsKeyring() {
  /** @type {Map<string, Map<string, string>>} */
  const byService = new Map();
  const bucket = (svc) => {
    if (!byService.has(svc)) byService.set(svc, new Map());
    return byService.get(svc);
  };
  const run = async (file, args, input = '', options = {}) => {
    if (file === '/usr/bin/security') {
      if (args[0] === '-i') {
        const sMatch = /-s (\S+) -a (\S+) .* -X ([0-9a-f]+)/.exec(input);
        if (!sMatch) return { code: 1, hadOutput: false };
        bucket(sMatch[1]).set(sMatch[2], Buffer.from(sMatch[3], 'hex').toString('utf8'));
        return { code: 0, hadOutput: false };
      }
      const sIdx = args.indexOf('-s');
      const aIdx = args.indexOf('-a');
      const svc = args[sIdx + 1];
      const acct = args[aIdx + 1];
      if (args[0] === 'find-generic-password') {
        const val = byService.get(svc)?.get(acct);
        if (val === undefined) return { code: 44, hadOutput: false, ...(options.capture ? { output: '' } : {}) };
        return { code: 0, hadOutput: true, ...(options.capture ? { output: `${val}\n` } : {}) };
      }
      if (args[0] === 'delete-generic-password') {
        const had = byService.get(svc)?.delete(acct);
        return { code: had ? 0 : 44, hadOutput: false };
      }
    } else {
      // Linux `secret-tool` stub.
      const svcIdx = args.indexOf('service');
      const acctIdx = args.indexOf('account');
      const svc = args[svcIdx + 1];
      const acct = args[acctIdx + 1];
      if (args[0] === 'lookup') {
        const val = byService.get(svc)?.get(acct);
        if (val === undefined) return { code: 1, hadOutput: false, ...(options.capture ? { output: '' } : {}), ...(options.complaint ? { complaint: false } : {}) };
        return { code: 0, hadOutput: true, ...(options.capture ? { output: `${val}\n` } : {}), ...(options.complaint ? { complaint: false } : {}) };
      }
      if (args[0] === 'search') {
        const has = byService.get(svc)?.has(acct) ?? false;
        return { code: has ? 0 : 1, hadOutput: has };
      }
      if (args[0] === 'store') {
        bucket(svc).set(acct, input);
        return { code: 0, hadOutput: false };
      }
      if (args[0] === 'clear') {
        byService.get(svc)?.delete(acct);
        return { code: 0, hadOutput: false };
      }
    }
    return { code: 1, hadOutput: false };
  };
  return { byService, run };
}

test('serviceNameFor keeps app.counterphase.server for the real default folder and hashes any other folder', async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-keychain-scope-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));

  const realHome = path.join(temp, 'real-home');
  const fakeHome = path.join(temp, 'fake-home');
  const customA = path.join(temp, 'data-a');
  const customB = path.join(temp, 'data-b');
  await Promise.all([realHome, fakeHome, customA, customB].map((d) => fs.mkdir(d, { recursive: true })));

  // Real default folder on macOS and Linux keeps the unscoped SERVICE (no migration).
  const macDefault = resolveDataDir({ env: {}, platform: 'darwin', home: realHome });
  const linuxDefault = resolveDataDir({ env: {}, platform: 'linux', home: realHome });
  assert.equal(serviceNameFor({ dataDir: macDefault, env: { HOME: realHome }, platform: 'darwin', realHome }), SERVICE);
  assert.equal(serviceNameFor({ dataDir: linuxDefault, env: { HOME: realHome }, platform: 'linux', realHome }), SERVICE);

  // Explicit COUNTERPHASE_DATA_DIR gets deterministic sha256(realpath).slice(0, 12) suffix.
  const expectedA = `${SERVICE}.${crypto.createHash('sha256').update(customA).digest('hex').slice(0, 12)}`;
  assert.equal(serviceNameFor({ dataDir: customA, env: { HOME: realHome }, platform: 'darwin', realHome }), expectedA);
  assert.equal(serviceNameFor({ env: { HOME: realHome, COUNTERPHASE_DATA_DIR: customA }, platform: 'darwin', realHome }), expectedA);

  // Symlink pointing to customA resolves to the exact same scoped service name.
  if (process.platform !== 'win32') {
    const linkA = path.join(temp, 'link-a');
    await fs.symlink(customA, linkA);
    assert.equal(serviceNameFor({ dataDir: linkA, env: { HOME: realHome }, platform: 'darwin', realHome }), expectedA);
  }

  // Two distinct custom folders get two distinct service names.
  const svcB = serviceNameFor({ dataDir: customB, env: { HOME: realHome }, platform: 'darwin', realHome });
  assert.notEqual(expectedA, svcB);
  assert.match(svcB, /^app\.counterphase\.server\.[0-9a-f]{12}$/);

  // Fake $HOME (without COUNTERPHASE_DATA_DIR) is STILL isolated from realHome's app.counterphase.server.
  const fakeMacSvc = serviceNameFor({ env: { HOME: fakeHome }, platform: 'darwin', realHome });
  assert.notEqual(fakeMacSvc, SERVICE);
  assert.match(fakeMacSvc, /^app\.counterphase\.server\.[0-9a-f]{12}$/);

  const fakeLinuxSvc = serviceNameFor({ env: { HOME: fakeHome, XDG_DATA_HOME: path.join(fakeHome, 'xdg') }, platform: 'linux', realHome });
  assert.notEqual(fakeLinuxSvc, SERVICE);
  assert.match(fakeLinuxSvc, /^app\.counterphase\.server\.[0-9a-f]{12}$/);
});

test('scoped credential stores isolate macOS and Linux keyrings across default and custom data folders, including Todoist', async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-keychain-iso-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));

  const realHome = path.join(temp, 'real-home');
  const customA = path.join(temp, 'data-a');
  const customB = path.join(temp, 'data-b');
  await Promise.all([realHome, customA, customB].map((d) => fs.mkdir(d, { recursive: true })));

  // Fake `secret-tool` path for Linux availability lookup (never executed because `run` is stubbed).
  const fakeBin = path.join(temp, 'bin');
  await fs.mkdir(fakeBin, { recursive: true });
  await fs.writeFile(path.join(fakeBin, 'secret-tool'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  for (const [platform, envExtra] of [
    ['darwin', {}],
    ['linux', { PATH: fakeBin, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/fake-bus' }],
  ]) {
    const keyring = createFakeOsKeyring();
    const defaultDir = resolveDataDir({ env: {}, platform, home: realHome });
    const baseOpts = { platform, realHome, run: keyring.run, env: { HOME: realHome, ...envExtra } };

    const realStore = createCredentialStore({ ...baseOpts, dataDir: defaultDir });
    const storeA = createCredentialStore({ ...baseOpts, dataDir: customA });
    const storeB = createCredentialStore({ ...baseOpts, dataDir: customB });

    assert.equal(realStore.service, SERVICE);
    assert.notEqual(storeA.service, SERVICE);
    assert.notEqual(storeB.service, SERVICE);
    assert.notEqual(storeA.service, storeB.service);

    // Seed real installation with AI, X, Todoist, mail, and OAuth secrets.
    await realStore.set('openai', 'real-openai-key-1234');
    await realStore.set('todoist', 'real-todoist-key-1234');
    await realStore.set('account-0123456789ab', '{"password":"real-mail-pw"}');
    await realStore.set('signin-abcdef012345', '1|real-refresh-token');

    // Second copy in customA sees NONE of realStore's entries.
    assert.equal(await storeA.has('openai'), false);
    assert.equal(await storeA.get('openai'), null);
    assert.equal(await storeA.has('todoist'), false);
    assert.equal(await storeA.get('todoist'), null);
    assert.equal(await storeA.get('account-0123456789ab'), null);
    assert.equal(await storeA.get('signin-abcdef012345'), null);

    // Writing or deleting in customA never touches realStore or customB.
    await storeA.set('openai', 'test-openai-key-9999');
    await storeA.set('todoist', 'test-todoist-key-9999');
    await storeB.set('todoist', 'other-todoist-key-7777');
    await storeA.remove('openai');
    await storeA.remove('todoist');
    await storeA.remove('signin-abcdef012345');

    assert.equal(await realStore.get('openai'), 'real-openai-key-1234', `${platform}: real openai untouched`);
    assert.equal(await realStore.get('todoist'), 'real-todoist-key-1234', `${platform}: real todoist untouched`);
    assert.equal(await realStore.get('account-0123456789ab'), '{"password":"real-mail-pw"}', `${platform}: real mail untouched`);
    assert.equal(await realStore.get('signin-abcdef012345'), '1|real-refresh-token', `${platform}: real signin untouched`);
    assert.equal(await storeB.get('todoist'), 'other-todoist-key-7777', `${platform}: sibling custom folder untouched`);
  }
});

test('forgetPasswords removes mail, calendar, signin-* (all parts) and all API keys including Todoist only for that data folder', async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-forget-honest-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));

  const realHome = path.join(temp, 'real-home');
  const folderA = path.join(temp, 'folder-a');
  const folderB = path.join(temp, 'folder-b');
  await fs.mkdir(path.join(folderA, 'modules'), { recursive: true });
  await fs.mkdir(path.join(folderB, 'modules'), { recursive: true });

  // folderA has mail account + OAuth calendar account in mail.json AND a standalone calendar.json account.
  await fs.writeFile(path.join(folderA, 'modules', 'mail.json'), JSON.stringify({
    format: 'counterphase-mail-1',
    accounts: [
      { id: 'aaaaaaaaaaaa', type: 'mail', label: 'Work', grant: { provider: 'google', key: '111111111111', address: 'a@example.com' } },
      { id: 'bbbbbbbbbbbb', type: 'calendar', label: 'Shared Cal' },
    ],
  }));
  await fs.writeFile(path.join(folderA, 'modules', 'calendar.json'), JSON.stringify({
    accounts: [
      { id: 'cccccccccccc', type: 'calendar', label: 'Extra Cal', grant: { provider: 'microsoft', key: '222222222222', address: 'b@example.com' } },
    ],
  }));

  const collected = await collectAccountCredentialNames(folderA);
  assert.deepEqual(collected.sort(), [
    'account-aaaaaaaaaaaa',
    'account-bbbbbbbbbbbb',
    'account-cccccccccccc',
    'signin-111111111111',
    'signin-111111111111-2',
    'signin-111111111111-3',
    'signin-111111111111-4',
    'signin-222222222222',
    'signin-222222222222-2',
    'signin-222222222222-3',
    'signin-222222222222-4',
  ]);

  const keyring = createFakeOsKeyring();
  const realDefault = resolveDataDir({ env: {}, platform: 'darwin', home: realHome });
  const realStore = createCredentialStore({ dataDir: realDefault, platform: 'darwin', env: { HOME: realHome }, realHome, run: keyring.run });
  const storeA = createCredentialStore({ dataDir: folderA, platform: 'darwin', env: { HOME: realHome }, realHome, run: keyring.run });
  const storeB = createCredentialStore({ dataDir: folderB, platform: 'darwin', env: { HOME: realHome }, realHome, run: keyring.run });

  // Populate real install, folderA, and folderB with overlapping entry names (including Todoist + multi-part signin).
  for (const store of [realStore, storeA, storeB]) {
    for (const key of [...Object.keys(PROVIDERS), ...Object.keys(EXTRA_KEYS)]) {
      await store.set(key, `${store.service}-${key}-secret`);
    }
    await store.set('account-aaaaaaaaaaaa', '{"p":"mail-pw"}');
    await store.set('account-bbbbbbbbbbbb', '{"p":"cal-pw"}');
    await store.set('account-cccccccccccc', '{"p":"cal2-pw"}');
    await store.set('signin-111111111111', '2|part1');
    await store.set('signin-111111111111-2', 'part2');
    await store.set('signin-222222222222', '1|ms-token');
  }
  assert.ok(Object.hasOwn(EXTRA_KEYS, 'todoist'), 'Todoist key is included in EXTRA_KEYS');

  // Deleting folderA's passwords removes EVERY entry folderA owns (mail, calendar, signin-*, all API keys + Todoist).
  await forgetPasswords({ dataDir: folderA, credentials: storeA });
  assert.equal(keyring.byService.get(storeA.service)?.size ?? 0, 0, 'all credentials owned by folderA are removed');

  // Neither the real default folder nor folderB lost a single entry.
  assert.equal(await realStore.get('todoist'), `${SERVICE}-todoist-secret`);
  assert.equal(await realStore.get('openai'), `${SERVICE}-openai-secret`);
  assert.equal(await realStore.get('account-aaaaaaaaaaaa'), '{"p":"mail-pw"}');
  assert.equal(await realStore.get('account-cccccccccccc'), '{"p":"cal2-pw"}');
  assert.equal(await realStore.get('signin-111111111111'), '2|part1');
  assert.equal(await realStore.get('signin-111111111111-2'), 'part2');
  assert.equal(await storeB.get('todoist'), `${storeB.service}-todoist-secret`);
  assert.equal(await storeB.get('signin-222222222222'), '1|ms-token');
});

test('uninstall / already-removed messages name exact remaining credentials and removal command/place within 72 chars', () => {
  const dir = '/Users/example/Library/Application Support/Counterphase Server';
  for (const [platform, expectPlace] of [
    ['darwin', /Keychain Access \(search "app\.counterphase\.server"\)/],
    ['linux', /secret-tool clear service app\.counterphase\.server/],
    ['win32', /Windows does not store Counterphase passwords or API keys yet/],
  ]) {
    for (const msg of [
      INSTALLER_WORDS.alreadyRemovedDeleted(dir, platform),
      INSTALLER_WORDS.uninstalledKept(dir, platform),
    ]) {
      assert.match(msg.replace(/\s+/g, ' '), expectPlace);
      if (platform !== 'win32') {
        assert.match(msg.replace(/\s+/g, ' '), /mail\/calendar passwords, sign-ins, and API keys \(AI, X, Todoist\)/);
      }
      for (const line of msg.split('\n')) {
        if (/^\s*(?:\/|[A-Za-z]:\\|"|https?:\/\/|sh |ssh |powershell )/.test(line)) continue;
        assert.ok(line.length <= 72, `${platform}: line > 72 chars (${line.length}): ${line}`);
      }
    }
  }
});
