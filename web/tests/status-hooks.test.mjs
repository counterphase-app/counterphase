/**
 * Tests for STATUS.md SessionStart line and Claude Code Stop hook.
 * Uses only temporary project folders, temp COUNTERPHASE_DATA_DIR and temp HOME.
 */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { ownKey } from '../server/agents/own-key.mjs';
import { whoIsThis } from '../server/agents/programs.mjs';
import { FOLLOWED_STATUS_LINE } from '../server/commands/session-start.mjs';
import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import { createProgressModule } from '../server/modules/progress/index.mjs';
import work from '../server/modules/work/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const execFileAsync = promisify(execFile);
const WEB = fileURLToPath(new URL('../', import.meta.url));
const PLUGIN_DIR = fileURLToPath(new URL('../../packaging/plugin', import.meta.url));
const HOOKS = JSON.parse(await fs.readFile(path.join(WEB, 'hooks', 'hooks.json'), 'utf8')).hooks;
const PACKAGED_HOOKS = JSON.parse(await fs.readFile(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8')).hooks;

async function runHookCommand(command, { dataDir, home, cwd, stdinObj, env = {}, pluginRoot = WEB.slice(0, -1) }) {
  const from = performance.now();
  const child = spawn('/bin/sh', ['-c', command], {
    cwd,
    env: {
      PATH: `${path.dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
      HOME: home,
      COUNTERPHASE_DATA_DIR: dataDir,
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.end(stdinObj ? JSON.stringify(stdinObj) : '');
  let [out, err] = ['', ''];
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const code = await new Promise((resolve) => child.once('close', resolve));
  return { out, err, code, ms: Math.round(performance.now() - from) };
}

async function openApp(t) {
  const app = await openReaders(t, {
    accounts: [],
    modules: [agents, work, createProgressModule({ pollMs: 500, waitTimeoutMs: 2000 })],
  });
  const home = await tempDir(t);

  // Switch progress module on
  const { body: { modules } } = await app.person('/api/choices/modules');
  await app.person('/api/choices/modules', {
    modules: modules.map((m) => (m.id === 'progress' ? { ...m, on: true } : m)),
  });

  async function approveAgent(program) {
    const who = whoIsThis({ named: program, env: {}, home });
    const key = await ownKey({ dataDir: app.dataDir, who });
    const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
    await fetch(app.origin + CONTROL_AGENT_PATH, {
      method: 'POST',
      headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' },
      body: JSON.stringify(who),
    });
    const { id } = (await app.person(SERVER_API.items)).body.modules.agents.list.find((one) => one.program === who.program);
    await app.person('/api/agents/approve', { id });
    return { id, key };
  }

  return { ...app, home, approveAgent };
}

async function makeProjectFolder(t, { statusAgeSec = 120, initGit = false } = {}) {
  const dir = await tempDir(t);
  const statusPath = path.join(dir, 'STATUS.md');
  const codePath = path.join(dir, 'app.js');
  await fs.writeFile(statusPath, '# Demo Project\n\n## Done looks like\nTests pass.\n\n## Steps\n- now: Build it\n');
  await fs.writeFile(codePath, 'export const v = 1;\n');
  if (initGit) {
    const gitEnv = {
      ...process.env,
      HOME: dir,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
    };
    await execFileAsync('git', ['-C', dir, 'init', '-q'], { env: gitEnv });
    await execFileAsync('git', ['-C', dir, 'config', 'user.email', 'test@example.com'], { env: gitEnv });
    await execFileAsync('git', ['-C', dir, 'config', 'user.name', 'Test'], { env: gitEnv });
    await execFileAsync('git', ['-C', dir, 'add', '.'], { env: gitEnv });
    await execFileAsync('git', ['-C', dir, 'commit', '-q', '-m', 'init'], { env: gitEnv });
  }
  const past = new Date(Date.now() - statusAgeSec * 1000);
  await fs.utimes(statusPath, past, past);
  await fs.utimes(codePath, past, past);
  return { dir, statusPath, codePath };
}

test('SessionStart prints the STATUS.md reminder line in a followed folder for both Claude and Codex, and stays silent elsewhere', async (t) => {
  const app = await openApp(t);
  await app.approveAgent('claude');
  await app.approveAgent('codex');
  const { dir } = await makeProjectFolder(t);
  const other = await tempDir(t);
  await app.person('/api/progress/add', { folder: dir });

  const startCmd = HOOKS.SessionStart[0].hooks[0].command;

  // Claude in followed folder
  const claudeIn = await runHookCommand(startCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: dir,
    stdinObj: { hook_event_name: 'SessionStart', source: 'startup', session_id: 's-claude-1', cwd: dir },
  });
  assert.equal(claudeIn.code, 0);
  assert.ok(claudeIn.out.includes(FOLLOWED_STATUS_LINE), `expected line in:\n${claudeIn.out}`);

  // Codex in followed folder (sets PLUGIN_ROOT)
  const codexIn = await runHookCommand(startCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: dir,
    env: { PLUGIN_ROOT: WEB.slice(0, -1) },
    stdinObj: { hook_event_name: 'SessionStart', source: 'startup', session_id: 's-codex-1', cwd: dir },
  });
  assert.equal(codexIn.code, 0);
  assert.ok(codexIn.out.includes(FOLLOWED_STATUS_LINE), `expected line for Codex in:\n${codexIn.out}`);

  // Unfollowed folder: silent
  const claudeOut = await runHookCommand(startCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: other,
    stdinObj: { hook_event_name: 'SessionStart', source: 'startup', session_id: 's-claude-2', cwd: other },
  });
  assert.deepEqual([claudeOut.code, claudeOut.out], [0, '']);
});

test('Stop hook no longer blocks when files changed during session and STATUS.md is older, while STATUS.md stays readable', async (t) => {
  const app = await openApp(t);
  await app.approveAgent('claude');
  const { dir, codePath } = await makeProjectFolder(t, { statusAgeSec: 120 });
  await app.person('/api/progress/add', { folder: dir });

  const startCmd = HOOKS.SessionStart[0].hooks[0].command;
  const stopCmd = HOOKS.Stop[0].hooks[0].command;
  const sid = 'stop-session-1';

  // 1. Start session
  await runHookCommand(startCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: dir,
    stdinObj: { hook_event_name: 'SessionStart', session_id: sid, cwd: dir },
  });

  // 2. No files changed yet -> Stop hook stays silent
  const noChange = await runHookCommand(stopCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: dir,
    stdinObj: { hook_event_name: 'Stop', session_id: sid, cwd: dir, stop_hook_active: false },
  });
  assert.deepEqual([noChange.code, noChange.out, noChange.err], [0, '', '']);

  // 3. Edit a project file after session start, leaving STATUS.md older -> Stop still never blocks
  await new Promise((r) => setTimeout(r, 30));
  await fs.writeFile(codePath, 'export const v = 2;\n');

  const firstStop = await runHookCommand(stopCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: dir,
    stdinObj: { hook_event_name: 'Stop', session_id: sid, cwd: dir, stop_hook_active: false },
  });
  assert.deepEqual([firstStop.code, firstStop.out, firstStop.err], [0, '', '']);

  // 4. STATUS.md stays readable as an optional fallback in progress
  const progress = (await app.person('/api/progress/list')).body;
  assert.equal(progress.projects.length, 1);
  assert.equal(progress.projects[0].title, 'Demo Project');
  assert.equal(progress.projects[0].doneLooksLike, 'Tests pass.');
});

test('Stop hook stays silent on git changes and in unfollowed folders', async (t) => {
  const app = await openApp(t);
  await app.approveAgent('claude');
  const { dir, codePath } = await makeProjectFolder(t, { statusAgeSec: 120, initGit: true });
  const unfollowed = await makeProjectFolder(t, { statusAgeSec: 120 });
  await app.person('/api/progress/add', { folder: dir });

  const startCmd = HOOKS.SessionStart[0].hooks[0].command;
  const stopCmd = HOOKS.Stop[0].hooks[0].command;
  const sid = 'stop-git-1';

  await runHookCommand(startCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: dir,
    stdinObj: { hook_event_name: 'SessionStart', session_id: sid, cwd: dir },
  });

  // Delete a tracked file -> Stop hook still does not block on STATUS.md
  await fs.unlink(codePath);

  const afterDelete = await runHookCommand(stopCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: dir,
    stdinObj: { hook_event_name: 'Stop', session_id: sid, cwd: dir, stop_hook_active: false },
  });
  assert.deepEqual([afterDelete.code, afterDelete.out, afterDelete.err], [0, '', '']);

  // Unfollowed folder with fresh edits stays completely silent
  await fs.writeFile(unfollowed.codePath, 'export const v = 99;\n');
  const otherStop = await runHookCommand(stopCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: unfollowed.dir,
    stdinObj: { hook_event_name: 'Stop', session_id: 'other-1', cwd: unfollowed.dir, stop_hook_active: false },
  });
  assert.deepEqual([otherStop.code, otherStop.out, otherStop.err], [0, '', '']);
});

test('Stop hook stays silent when Counterphase is down or not installed (including via counterphase.sh)', async (t) => {
  const emptyDataDir = await tempDir(t);
  const home = await tempDir(t);
  const installDir = await tempDir(t);
  const { dir, codePath } = await makeProjectFolder(t, { statusAgeSec: 120 });
  await fs.writeFile(codePath, 'export const v = 2;\n');

  // Direct web hook with no running Counterphase server
  const stopCmd = HOOKS.Stop[0].hooks[0].command;
  const down = await runHookCommand(stopCmd, {
    dataDir: emptyDataDir,
    home,
    cwd: dir,
    stdinObj: { hook_event_name: 'Stop', session_id: 'down-1', cwd: dir, stop_hook_active: false },
  });
  assert.deepEqual([down.code, down.out, down.err], [0, '', '']);

  // Packaged counterphase.sh hook when Counterphase is not installed in temp COUNTERPHASE_INSTALL_DIR
  const packagedStopCmd = PACKAGED_HOOKS.Stop[0].hooks[0].command;
  const uninstalled = await runHookCommand(packagedStopCmd, {
    dataDir: emptyDataDir,
    home,
    cwd: dir,
    pluginRoot: PLUGIN_DIR,
    env: { COUNTERPHASE_INSTALL_DIR: installDir },
    stdinObj: { hook_event_name: 'Stop', session_id: 'down-2', cwd: dir, stop_hook_active: false },
  });
  assert.deepEqual([uninstalled.code, uninstalled.out, uninstalled.err], [0, '', '']);
});
