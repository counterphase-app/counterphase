import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { deleteOwnFiles, run as deleteData } from '../server/commands/delete-data.mjs';
import { SECRET_NAMES } from '../server/modules/social-actions/names.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';

test('delete-data removes port.json, hook-sessions, overrides-history.json, and algorithm/rules/people jsonc while leaving foreign files untouched', async (t) => {
  const scratchRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-delete-data-'));
  t.after(() => fs.rm(scratchRoot, { recursive: true, force: true }));
  const fakeHome = path.join(scratchRoot, 'home');
  const dataDir = path.join(scratchRoot, 'data');
  await fs.mkdir(fakeHome, { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(dataDir, 'hook-sessions'), { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(dataDir, 'my-notes'), { recursive: true, mode: 0o700 });

  // Counterphase-owned files (including the previously missed ones + atomic/unreadable sidecars).
  const ownedFiles = [
    'counterphase.db',
    'counterphase.db-wal',
    'counterphase.backup.db',
    'config.json',
    'port.json',
    'port.json.1234.a1b2c3d4.tmp',
    'overrides-history.json',
    'overrides-history.json.unreadable-1700000000000',
    'algorithm.jsonc',
    'rules.jsonc',
    'people.jsonc',
    'rules.jsonc.9999.deadbeef.tmp',
    'hook-sessions/session-1.json',
    'modules/mail.json',
  ];
  for (const rel of ownedFiles) {
    await fs.writeFile(path.join(dataDir, rel), '{}', 'utf8');
  }

  // Foreign files the person might have in a custom data folder must never be deleted.
  const foreignFiles = [
    'personal-notes.txt',
    'port.json.user-backup',
    'algorithm.jsonc.keep',
    'other.jsonc',
    'my-notes/todo.md',
  ];
  for (const rel of foreignFiles) {
    await fs.writeFile(path.join(dataDir, rel), 'keep me', 'utf8');
  }

  const prevHome = process.env.HOME;
  process.env.HOME = fakeHome;
  try {
    const printed = [];
    await deleteData({
      argv: [],
      dataDir,
      isTerminal: true,
      credentials: fakeCredentials(),
      terminal: {
        print: (msg) => printed.push(msg),
        ask: async () => 'delete everything',
      },
    });
    assert.ok(printed.some((line) => line.includes('Counterphase data deleted.')));
  } finally {
    process.env.HOME = prevHome;
  }

  for (const rel of ownedFiles) {
    await assert.rejects(fs.stat(path.join(dataDir, rel)), { code: 'ENOENT' }, `expected owned file removed: ${rel}`);
  }
  await assert.rejects(fs.stat(path.join(dataDir, 'hook-sessions')), { code: 'ENOENT' }, 'hook-sessions dir removed');

  for (const rel of foreignFiles) {
    const content = await fs.readFile(path.join(dataDir, rel), 'utf8');
    assert.equal(content, 'keep me', `expected foreign file preserved: ${rel}`);
  }

  // When only Counterphase-owned files exist (no foreign files), deleteOwnFiles removes the empty folder too.
  const cleanDir = path.join(scratchRoot, 'clean-data');
  await fs.mkdir(path.join(cleanDir, 'hook-sessions'), { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(cleanDir, 'port.json'), '{"port":4123}');
  await fs.writeFile(path.join(cleanDir, 'overrides-history.json'), '{}');
  await fs.writeFile(path.join(cleanDir, 'algorithm.jsonc'), '{}');
  await fs.writeFile(path.join(cleanDir, 'rules.jsonc'), '{}');
  await fs.writeFile(path.join(cleanDir, 'people.jsonc'), '{}');
  await fs.writeFile(path.join(cleanDir, 'hook-sessions', 's1.json'), '{}');
  await deleteOwnFiles(cleanDir);
  await assert.rejects(fs.stat(cleanDir), { code: 'ENOENT' }, 'empty data folder removed after deleting all Counterphase files');
});

test('delete-data also removes the passwords of lists that were set aside, and says when one cannot be read', async (t) => {
  const run = async (files) => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-delete-aside-'));
    t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
    await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true, mode: 0o700 });
    for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(dataDir, 'modules', name), text);
    const credentials = fakeCredentials();
    for (const name of ['account-aaaaaaaaaaaa', 'signin-bbbbbbbbbbbb', 'signin-bbbbbbbbbbbb-2', SECRET_NAMES.mastodon]) await credentials.set(name, 'invented');
    const printed = [];
    await deleteData({ argv: [], dataDir, isTerminal: true, credentials, terminal: { print: (line) => printed.push(line), ask: async () => 'delete everything' } });
    return { left: [...credentials.secrets.keys()], said: printed.at(-1) };
  };
  const whole = {
    'mail.json.unreadable-1700000000000': JSON.stringify({ accounts: [{ id: 'aaaaaaaaaaaa' }] }),
    'calendar.json.unreadable-1700000000000-1': JSON.stringify({ accounts: [{ grant: { key: 'bbbbbbbbbbbb' } }] }),
    'social-actions.json': 'not a document',
  };
  const all = await run(whole);
  assert.deepEqual(all.left, []);
  assert.doesNotMatch(all.said, /may still be/);
  for (const name of ['mail.json', 'calendar.json.unreadable-1700000000002']) {
    const some = await run({ ...whole, [name]: '{"accounts": [{"id": "cccc' });
    assert.match(some.said, /may still be in your password store/, name);
  }
});
