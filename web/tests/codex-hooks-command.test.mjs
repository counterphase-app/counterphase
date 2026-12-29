/**
 * Isolated tests for the `counterphase codex-hooks on|off` command — the explicit opt-in (and
 * withdrawal) caller for `installCodexHooks` / `removeCodexHooks` — and for the Codex SessionStart
 * hook shape (`session-start --agent codex` waiting answers alongside `agent-event --source codex`).
 *
 * Regression coverage:
 * - Lookalike commands from other tools (`echo session-start ...`, `agent-event --source codex-monitor`,
 *   a different launcher with Counterphase's flags) are never removed; only the exact Counterphase
 *   launcher + flags + `2>/dev/null || true` tail are.
 * - Malformed JSON or structures are refused before any write, naming the file and how to recover.
 * - Unrelated top-level fields and user hooks are preserved, and a config that originally had no
 *   `hooks` key does not end up with an empty one after withdrawal.
 * - The launcher command must be safely quotable; quoted paths with spaces survive a full round-trip.
 * - Symlinked target directories are refused.
 *
 * Synthetic only: temp HOME, temp CODEX_HOME and temp COUNTERPHASE_DATA_DIR. Never touches the real
 * `~/.codex`, real accounts, the network or git.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildCodexHooks,
  CODEX_HOOK_EVENTS,
  counterphaseCommandForms,
  installCodexHooks,
  removeCodexHooks,
} from '../server/commands/codex-hooks.mjs';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(WEB_ROOT, 'counterphase.mjs');

async function tempDir(t, prefix = 'cp-codex-hooks-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

/** Spawns the real CLI with a synthetic, ambient-free environment (no inherited CODEX_* / CLAUDE_* / launcher). */
function runCodexHooks(args, env) {
  return spawnSync(process.execPath, [SCRIPT, 'codex-hooks', ...args], {
    env: {
      PATH: `${path.dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
      HOME: env.HOME,
      ...(env.CODEX_HOME ? { CODEX_HOME: env.CODEX_HOME } : {}),
      COUNTERPHASE_DATA_DIR: env.DATA_DIR,
      ...(env.COUNTERPHASE_LAUNCHER ? { COUNTERPHASE_LAUNCHER: env.COUNTERPHASE_LAUNCHER } : {}),
    },
    encoding: 'utf8',
  });
}

function cliEnv(home, codexHome, extra = {}) {
  return { HOME: home, CODEX_HOME: codexHome, DATA_DIR: path.join(home, 'data'), ...extra };
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, 'utf8'));
}

test('buildCodexHooks: SessionStart runs session-start --agent codex then agent-event; Stop and PermissionRequest stay metadata-only', () => {
  const { hooks } = buildCodexHooks({ command: 'node "counterphase.mjs"' });
  assert.deepEqual(Object.keys(hooks), ['SessionStart', 'Stop', 'PermissionRequest']);
  assert.equal(hooks.SessionStart[0].hooks.length, 2);
  assert.deepEqual(hooks.SessionStart[0].hooks[0], {
    type: 'command',
    command: 'node "counterphase.mjs" session-start --agent codex 2>/dev/null || true',
    timeout: 5,
  });
  assert.deepEqual(hooks.SessionStart[0].hooks[1].command, 'node "counterphase.mjs" agent-event --source codex --event session_start 2>/dev/null || true');
  assert.equal(hooks.Stop[0].hooks.length, 1);
  assert.equal(hooks.PermissionRequest[0].hooks.length, 1);
  assert.deepEqual(CODEX_HOOK_EVENTS.map(([name]) => name), ['SessionStart', 'Stop', 'PermissionRequest']);
});

test('buildCodexHooks refuses launchers it cannot quote safely', () => {
  for (const command of ['', '   ', 'node /unquoted', 'node "a" && echo hi', '"bad"launcher"', 'sh "a\\"', 'node "a\nb"']) {
    assert.throws(() => buildCodexHooks({ command }), /single[- ]line|quote the launcher command safely/, `command: ${JSON.stringify(command)}`);
  }
  // Quoted paths with spaces, and node/sh forms, are fine.
  assert.equal(
    buildCodexHooks({ command: '"Counterphase Apps/counterphase"' }).hooks.Stop[0].hooks[0].command,
    '"Counterphase Apps/counterphase" agent-event --source codex --event stop 2>/dev/null || true',
  );
  assert.throws(() => buildCodexHooks({ command: 'exec "counterphase"' }), /quote the launcher command safely/);
});

test('counterphaseCommandForms matches only the exact launcher, flags and tail; lookalikes are excluded', () => {
  const forms = counterphaseCommandForms({ command: 'node "counterphase.mjs"' });
  assert.ok(forms.has('node "counterphase.mjs" session-start --agent codex 2>/dev/null || true'));
  assert.ok(forms.has('node "counterphase.mjs" session-start 2>/dev/null || true'), 'earlier Counterphase form withdraws too');
  assert.ok(forms.has('node "counterphase.mjs" agent-event --source codex --event stop 2>/dev/null || true'));
  assert.ok(forms.has('node "${PLUGIN_ROOT}/counterphase.mjs" session-start --agent codex 2>/dev/null || true'), 'web template form');
  assert.ok(forms.has('sh "${PLUGIN_ROOT}/counterphase.sh" agent-event --source codex --event permission_request 2>/dev/null || true'), 'packaged template form');

  for (const lookalike of [
    'echo session-start 2>/dev/null || true',
    'my-agent-event --source codex-monitor --event stop 2>/dev/null || true',
    'other-launcher agent-event --source codex --event stop 2>/dev/null || true',
    'agent-event --source codex --event stop 2>/dev/null || true',
    'somecli session-start 2>/dev/null || true',
    'node "counterphase.mjs" agent-event --source codex --event whatever 2>/dev/null || true',
    'node "counterphase.mjs" session-start extra 2>/dev/null || true',
    'node "counterphase.mjs" session-start --agent codex 2>/dev/null || false',
  ]) {
    assert.equal(forms.has(lookalike), false, `must not own: ${lookalike}`);
  }
});

test('codex-hooks on writes the three events and preserves user hooks and config.toml in a temp CODEX_HOME', async (t) => {
  const home = await tempDir(t);
  const codexHome = path.join(home, '.codex');
  await fs.mkdir(codexHome, { recursive: true });
  const userConfigToml = 'model = "synth-model"\napproval_policy = "untrusted"\n';
  await fs.writeFile(path.join(codexHome, 'config.toml'), userConfigToml);
  const userHooks = {
    hooks: {
      PostToolUse: [{ hooks: [{ type: 'command', command: 'echo user-post', timeout: 5 }] }],
    },
  };
  await fs.writeFile(path.join(codexHome, 'hooks.json'), JSON.stringify(userHooks));

  const res = runCodexHooks(['on'], cliEnv(home, codexHome));
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Counterphase Codex hooks are on in/);

  const merged = await readJson(path.join(codexHome, 'hooks.json'));
  assert.equal(await fs.readFile(path.join(codexHome, 'config.toml'), 'utf8'), userConfigToml, 'config.toml never touched on');
  assert.deepEqual(Object.keys(merged.hooks), ['PostToolUse', 'SessionStart', 'Stop', 'PermissionRequest']);
  assert.equal(merged.hooks.PostToolUse.length, 1, 'unrelated user hook preserved');
  assert.equal(merged.hooks.SessionStart[0].hooks.length, 2);
  assert.match(merged.hooks.SessionStart[0].hooks[0].command, / session-start --agent codex 2>\/dev\/null \|\| true$/);
  assert.match(merged.hooks.SessionStart[0].hooks[1].command, / agent-event --source codex --event session_start 2>\/dev\/null \|\| true$/);
  assert.equal(merged.hooks.Stop[0].hooks.length, 1);
  assert.equal(merged.hooks.PermissionRequest[0].hooks.length, 1);

  // Consent stays untouched by withdrawal too.
  const off = runCodexHooks(['off'], cliEnv(home, codexHome));
  assert.equal(off.status, 0, off.stderr);
  assert.equal(await fs.readFile(path.join(codexHome, 'config.toml'), 'utf8'), userConfigToml, 'config.toml never touched on off');
  assert.deepEqual(await readJson(path.join(codexHome, 'hooks.json')), userHooks, 'off restores the user hooks exactly');
});

test('codex-hooks on is idempotent and off withdraws only Counterphase hooks', async (t) => {
  const home = await tempDir(t);
  const codexHome = path.join(home, '.codex');
  await fs.mkdir(codexHome, { recursive: true });
  const userHooks = {
    hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command: 'echo user-hook', timeout: 5 }] }],
    },
  };
  await fs.writeFile(path.join(codexHome, 'hooks.json'), JSON.stringify(userHooks));

  assert.equal(runCodexHooks(['on'], cliEnv(home, codexHome)).status, 0);
  assert.equal(runCodexHooks(['on'], cliEnv(home, codexHome)).status, 0, 'second on must not fail');

  const merged = await readJson(path.join(codexHome, 'hooks.json'));
  assert.equal(merged.hooks.SessionStart.length, 2, 'user hook + exactly one Counterphase entry after two installs');
  assert.equal(
    merged.hooks.SessionStart[1].hooks.filter((h) => /session-start/.test(h.command)).length,
    1,
    'session-start must not be duplicated on re-install',
  );

  const off = runCodexHooks(['off'], cliEnv(home, codexHome));
  assert.equal(off.status, 0, off.stderr);
  assert.match(off.stdout, /Counterphase Codex hooks are off in/);
  assert.deepEqual(
    await readJson(path.join(codexHome, 'hooks.json')),
    userHooks,
    'off restores the user hooks exactly',
  );
});

test('off never deletes lookalike commands: echo session-start, --source codex-monitor and other launchers', async (t) => {
  const home = await tempDir(t);
  const codexHome = path.join(home, '.codex');
  await fs.mkdir(codexHome, { recursive: true });
  const lookalikes = {
    hooks: {
      SessionStart: [
        { hooks: [{ type: 'command', command: 'echo session-start 2>/dev/null || true', timeout: 5 }] },
        { hooks: [{ type: 'command', command: 'my-agent-event --source codex-monitor --event stop 2>/dev/null || true', timeout: 5 }] },
        { hooks: [{ type: 'command', command: 'other-launcher agent-event --source codex --event stop 2>/dev/null || true', timeout: 5 }] },
        { hooks: [{ type: 'command', command: 'somecli session-start 2>/dev/null || true', timeout: 5 }] },
      ],
      Stop: [
        { type: 'command', command: 'agent-event --source codex --event stop 2>/dev/null || true', timeout: 5 },
      ],
      PostToolUse: [{ hooks: [{ type: 'command', command: 'echo hi', timeout: 5 }] }],
    },
  };
  await fs.writeFile(path.join(codexHome, 'hooks.json'), JSON.stringify(lookalikes));

  assert.equal(runCodexHooks(['on'], cliEnv(home, codexHome)).status, 0);
  const merged = await readJson(path.join(codexHome, 'hooks.json'));
  assert.equal(merged.hooks.SessionStart.length, 5, 'lookalikes kept alongside the one Counterphase entry');

  const off = runCodexHooks(['off'], cliEnv(home, codexHome));
  assert.equal(off.status, 0, off.stderr);
  assert.deepEqual(await readJson(path.join(codexHome, 'hooks.json')), lookalikes, 'off restores the lookalikes exactly');
});

test('off removes only hooks written for the exact launcher; a different launcher removes nothing', async (t) => {
  const home = await tempDir(t);
  const codexHome = path.join(home, '.codex');
  await fs.mkdir(codexHome, { recursive: true });

  assert.equal(runCodexHooks(['on'], cliEnv(home, codexHome)).status, 0);
  const installed = await readJson(path.join(codexHome, 'hooks.json'));
  assert.equal(installed.hooks.SessionStart.length, 1);

  // Withdraw through a different (still valid) launcher: exact matching leaves the entries alone.
  const otherLauncher = path.join(home, 'Counterphase Program', 'bin', 'counterphase');
  const wrongOff = runCodexHooks(['off'], cliEnv(home, codexHome, { COUNTERPHASE_LAUNCHER: otherLauncher }));
  assert.equal(wrongOff.status, 0, wrongOff.stderr);
  assert.match(wrongOff.stdout, /were not on in/);
  assert.deepEqual(await readJson(path.join(codexHome, 'hooks.json')), installed, 'different launcher must not remove entries');

  const rightOff = runCodexHooks(['off'], cliEnv(home, codexHome));
  assert.match(rightOff.stdout, /Codex hooks are off in/);
  await assert.rejects(() => fs.access(path.join(codexHome, 'hooks.json')), /ENOENT/, 'only Counterphase hooks existed, so the file is removed');
});

test('launcher paths with spaces stay quoted through a full on/off round-trip', async (t) => {
  const home = await tempDir(t);
  const codexHome = path.join(home, '.codex');
  await fs.mkdir(codexHome, { recursive: true });
  const launcher = path.join(home, 'Counterphase Apps', 'counterphase');
  const env = cliEnv(home, codexHome, { COUNTERPHASE_LAUNCHER: launcher });

  assert.equal(runCodexHooks(['on'], env).status, 0);
  const merged = await readJson(path.join(codexHome, 'hooks.json'));
  assert.equal(
    merged.hooks.SessionStart[0].hooks[0].command,
    `"${launcher}" session-start --agent codex 2>/dev/null || true`,
    'the launcher path must stay inside its quotes',
  );

  assert.equal(runCodexHooks(['off'], env).status, 0);
  await assert.rejects(() => fs.access(path.join(codexHome, 'hooks.json')), /ENOENT/, 'only Counterphase hooks existed, so the file is removed');
});

test('an unsafe launcher is refused with a usage error and writes nothing', async (t) => {
  const home = await tempDir(t);
  const codexHome = path.join(home, '.codex');
  await fs.mkdir(codexHome, { recursive: true });
  const res = runCodexHooks(['on'], cliEnv(home, codexHome, { COUNTERPHASE_LAUNCHER: 'counterphase" && touch pwned' }));
  assert.equal(res.status, 2, res.stderr);
  assert.match(res.stderr, /could not quote the launcher command safely/);
  assert.equal(await fs.readdir(codexHome).then((names) => names.length), 0, 'nothing may be written');
});

test('malformed JSON is refused before any write, with the file path and a recovery hint', async (t) => {
  const home = await tempDir(t);
  const codexHome = path.join(home, '.codex');
  await fs.mkdir(codexHome, { recursive: true });
  const hooksPath = path.join(codexHome, 'hooks.json');
  const broken = '{not json\n';
  await fs.writeFile(hooksPath, broken);

  const on = runCodexHooks(['on'], cliEnv(home, codexHome));
  assert.equal(on.status, 1, on.stderr);
  assert.match(on.stderr, /not valid JSON/);
  assert.ok(on.stderr.includes(hooksPath), `stderr must name the path: ${on.stderr}`);
  assert.match(on.stderr, /Move or rename/);
  assert.equal(await fs.readFile(hooksPath, 'utf8'), broken, 'file untouched after refusal');

  const off = runCodexHooks(['off'], cliEnv(home, codexHome));
  assert.equal(off.status, 1, off.stderr);
  assert.match(off.stderr, /not valid JSON/);
  assert.ok(off.stderr.includes(hooksPath));
  assert.equal(await fs.readFile(hooksPath, 'utf8'), broken, 'file untouched after refusal');
});

test('malformed structures are refused before any write, with the file path and a recovery hint', async (t) => {
  const home = await tempDir(t);
  const codexHome = path.join(home, '.codex');
  await fs.mkdir(codexHome, { recursive: true });
  const hooksPath = path.join(codexHome, 'hooks.json');

  const cases = [
    ['[{"hooks":{}}]', /must hold a JSON object, not an array/],
    ['{"hooks":[{"SessionStart":[]}]}', /the "hooks" field .* must be a JSON object/],
    ['{"hooks":{"SessionStart":"not-an-array"}}', /"SessionStart" .* must be a JSON array/],
  ];
  for (const [text, expected] of cases) {
    await fs.writeFile(hooksPath, text);
    for (const action of ['on', 'off']) {
      const res = runCodexHooks([action], cliEnv(home, codexHome));
      assert.equal(res.status, 1, `${action} must refuse: ${text} -> ${res.stderr}`);
      assert.match(res.stderr, expected);
      assert.ok(res.stderr.includes(hooksPath), `stderr must name the path: ${res.stderr}`);
      assert.match(res.stderr, /Move or rename/);
      assert.equal(await fs.readFile(hooksPath, 'utf8'), text, `file untouched after ${action} refusal`);
    }
  }
});

test('withdrawal preserves top-level fields and nested hooks, and never leaves an empty hooks key where none existed', async (t) => {
  const home = await tempDir(t);
  const codexHome = path.join(home, '.codex');
  await fs.mkdir(codexHome, { recursive: true });
  const hooksPath = path.join(codexHome, 'hooks.json');

  // 1. Top-level fields only (no hooks key): after on/off there must be no empty hooks key.
  const topOnly = { model: 'synth-model', source: 'user' };
  await fs.writeFile(hooksPath, JSON.stringify(topOnly));
  assert.equal(runCodexHooks(['on'], cliEnv(home, codexHome)).status, 0);
  assert.equal(runCodexHooks(['off'], cliEnv(home, codexHome)).status, 0);
  assert.deepEqual(await readJson(hooksPath), topOnly, 'top-level fields preserved, no empty hooks key');

  // 2. Top-level fields plus an unrelated nested user hook event.
  const withUser = {
    model: 'synth-model',
    hooks: {
      PostToolUse: [{ hooks: [{ type: 'command', command: 'echo hi', timeout: 5 }] }],
    },
  };
  await fs.writeFile(hooksPath, JSON.stringify(withUser));
  assert.equal(runCodexHooks(['on'], cliEnv(home, codexHome)).status, 0);
  assert.equal(runCodexHooks(['off'], cliEnv(home, codexHome)).status, 0);
  assert.deepEqual(await readJson(hooksPath), withUser, 'nested user hooks preserved');

  // 3. No empty hooks key is ever left behind after withdrawal.
  const emptyHooks = { model: 'synth-model', hooks: {} };
  await fs.writeFile(hooksPath, JSON.stringify(emptyHooks));
  assert.equal(runCodexHooks(['on'], cliEnv(home, codexHome)).status, 0);
  assert.equal(runCodexHooks(['off'], cliEnv(home, codexHome)).status, 0);
  assert.deepEqual(await readJson(hooksPath), { model: 'synth-model' }, 'no empty hooks key after withdrawal');

  // 4. Only Counterphase hooks and nothing else: the file itself goes away.
  await fs.unlink(hooksPath);
  assert.equal(runCodexHooks(['on'], cliEnv(home, codexHome)).status, 0);
  assert.equal(runCodexHooks(['off'], cliEnv(home, codexHome)).status, 0);
  await assert.rejects(() => fs.access(hooksPath), /ENOENT/, 'file removed when nothing of the person remains');
});

test('off with hooks never installed changes nothing and creates no files', async (t) => {
  const home = await tempDir(t);
  const codexHome = path.join(home, '.codex');
  await fs.mkdir(codexHome, { recursive: true });
  await fs.writeFile(path.join(codexHome, 'config.toml'), 'model = "x"\n');

  const off = runCodexHooks(['off'], cliEnv(home, codexHome));
  assert.equal(off.status, 0, off.stderr);
  assert.match(off.stdout, /were not on in/);
  assert.deepEqual(await fs.readdir(codexHome), ['config.toml'], 'no hooks.json or stray files appear');
});

test('hooks from a previous Counterphase version (session-start without --agent codex) withdraw cleanly', async (t) => {
  const codexHome = await tempDir(t);
  const command = `node "${SCRIPT}"`;
  await installCodexHooks({ command, codexHome });
  const hooksPath = path.join(codexHome, 'hooks.json');

  const merged = await readJson(hooksPath);
  merged.hooks.SessionStart[0].hooks[0].command = `${command} session-start 2>/dev/null || true`;
  await fs.writeFile(hooksPath, `${JSON.stringify(merged, null, 2)}\n`);

  const removed = await removeCodexHooks({ command, codexHome });
  assert.equal(removed.changed, true);
  await assert.rejects(() => fs.access(hooksPath), /ENOENT/, 'only Counterphase hooks existed, so the file is removed');
});

test('symlinked target directories are refused and nothing is written through them', async (t) => {
  const home = await tempDir(t);

  // The codex home itself is a symlink.
  const realDir = await tempDir(t);
  const codexLink = path.join(home, '.codex-link');
  await fs.symlink(realDir, codexLink);
  const res = runCodexHooks(['on'], cliEnv(home, codexLink));
  assert.equal(res.status, 1, res.stderr);
  assert.match(res.stderr, /Refusing to modify symlink/);
  assert.equal(await fs.readdir(realDir).then((names) => names.length), 0, 'nothing written through the symlink');

  // The `.codex` directory under HOME is a symlink.
  const home2 = await tempDir(t);
  const outside = await tempDir(t);
  await fs.symlink(outside, path.join(home2, '.codex'));
  const res2 = runCodexHooks(['on'], { HOME: home2, DATA_DIR: path.join(home2, 'data') });
  assert.equal(res2.status, 1, res2.stderr);
  assert.match(res2.stderr, /Refusing to modify symlink/);
  assert.equal(await fs.readdir(outside).then((names) => names.length), 0, 'nothing written through the .codex symlink');
});

test('codex-hooks with an unknown action exits with the usage error', async (t) => {
  const home = await tempDir(t);
  const codexHome = path.join(home, '.codex');
  const res = runCodexHooks(['maybe'], cliEnv(home, codexHome));
  assert.equal(res.status, 2);
  assert.match(res.stderr, /counterphase codex-hooks on or off/);
});

test('empty user matcher groups survive withdrawal and installation', async (t) => {
  const codexHome = await tempDir(t);
  const options = { codexHome, command: 'node "counterphase.mjs"' };
  const file = path.join(codexHome, 'hooks.json');
  const config = { hooks: { Stop: [{ matcher: 'user-defined', hooks: [] }] } };
  await fs.writeFile(file, JSON.stringify(config));
  assert.equal((await removeCodexHooks(options)).changed, false);
  await installCodexHooks(options);
  await removeCodexHooks(options);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), config);
});
