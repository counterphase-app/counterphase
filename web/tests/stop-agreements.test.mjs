/**
 * Stop hook for missed agreements at session end:
 * - After a session with real activity, Claude Code Stop hook asks ONCE with MISSED_AGREEMENTS_PROMPT.
 * - Never loops (respects `stop_hook_active: true`).
 * - At most once per session (persists `agreementsAsked: true` even if `stop_hook_active` is false later).
 * - Nothing done -> no ask.
 * - Anything the agent sends via `update_work` after the Stop prompt arrives strictly as `proposed`, never confirmed.
 * - Work off / "Only when I ask" / Codex -> no ask.
 * - Both `web/hooks/hooks.json` and `packaging/plugin/hooks/hooks.json` wire `session-stop` cleanly.
 *
 * Synthetic data only — uses temp folders, temp COUNTERPHASE_DATA_DIR, temp HOME.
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
import { createServerClient } from '../server/mcp/client.mjs';
import { evaluateAgreementsStop, MISSED_AGREEMENTS_PROMPT } from '../server/commands/session-stop.mjs';
import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import agentEvents from '../server/modules/agent-events/index.mjs';
import agents from '../server/modules/agents/index.mjs';
import { createProgressModule } from '../server/modules/progress/index.mjs';
import work from '../server/modules/work/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const execFileAsync = promisify(execFile);
const WEB = fileURLToPath(new URL('../', import.meta.url));
const WEB_ROOT = WEB.slice(0, -1);
const PLUGIN_DIR = fileURLToPath(new URL('../../packaging/plugin', import.meta.url));
const WEB_HOOKS = JSON.parse(await fs.readFile(path.join(WEB_ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks;
const PACKAGED_HOOKS = JSON.parse(await fs.readFile(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8')).hooks;
const WEB_CODEX_HOOKS = JSON.parse(await fs.readFile(path.join(WEB_ROOT, 'hooks', 'codex-hooks.json'), 'utf8')).hooks;

async function runHook(command, { dataDir, home, cwd, stdinObj, env = {}, pluginRoot = WEB_ROOT }) {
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
  return { out, err, code };
}

async function setupServer(t, { workScope = 'new_chats' } = {}) {
  const app = await openReaders(t, {
    accounts: [],
    modules: [agents, work, agentEvents, createProgressModule({ pollMs: 500, waitTimeoutMs: 2000 })],
  });
  const home = await tempDir(t);
  await app.person('/api/work/settings', { scope: workScope });

  const who = whoIsThis({ named: 'claude', env: {}, home });
  const key = await ownKey({ dataDir: app.dataDir, who });
  const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
  await fetch(app.origin + CONTROL_AGENT_PATH, {
    method: 'POST',
    headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' },
    body: JSON.stringify(who),
  });
  const { id } = (await app.person(SERVER_API.items)).body.modules.agents.list.find((one) => one.program === who.program);
  await app.person('/api/agents/approve', { id });

  return { ...app, home, who };
}

async function makeWorkspace(t, { initGit = false } = {}) {
  const dir = await tempDir(t);
  const filePath = path.join(dir, 'notes.txt');
  await fs.writeFile(filePath, 'initial\n');
  if (initGit) {
    const gitEnv = { ...process.env, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
    await execFileAsync('git', ['-C', dir, 'init', '-q', '-b', 'main'], { env: gitEnv });
    await execFileAsync('git', ['-C', dir, 'config', 'user.email', 'synth@example.test'], { env: gitEnv });
    await execFileAsync('git', ['-C', dir, 'config', 'user.name', 'Synth'], { env: gitEnv });
    await execFileAsync('git', ['-C', dir, 'add', '.'], { env: gitEnv });
    await execFileAsync('git', ['-C', dir, 'commit', '-q', '-m', 'init'], { env: gitEnv });
  }
  const past = new Date(Date.now() - 60_000);
  await fs.utimes(filePath, past, past);
  return { dir, filePath };
}

test('hooks.json ships session-stop in both web and packaging (Claude Code); Codex stays metadata-only', () => {
  assert.equal(WEB_HOOKS.Stop[0].hooks.length, 2);
  assert.match(WEB_HOOKS.Stop[0].hooks[0].command, /agent-event --event stop/);
  assert.match(WEB_HOOKS.Stop[0].hooks[1].command, /session-stop/);
  assert.equal(PACKAGED_HOOKS.Stop[0].hooks.length, 2);
  assert.match(PACKAGED_HOOKS.Stop[0].hooks[0].command, /agent-event --event stop/);
  assert.match(PACKAGED_HOOKS.Stop[0].hooks[1].command, /session-stop/);
  assert.equal(WEB_CODEX_HOOKS.Stop[0].hooks.length, 1, 'Codex Stop hook remains non-blocking metadata-only');
});

test('Stop hook: nothing done -> no ask; real activity -> asks once; stop_hook_active -> no loop; second stop -> no ask; updates arrive proposed only', async (t) => {
  const app = await setupServer(t, { workScope: 'new_chats' });
  const { dir, filePath } = await makeWorkspace(t, { initGit: true });

  const startCmd = WEB_HOOKS.SessionStart[0].hooks[0].command;
  const stopCmd = WEB_HOOKS.Stop[0].hooks[1].command;
  const sid = 'agreements-sess-1';

  // 1. Start session (records baseline)
  const startRes = await runHook(startCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: dir,
    stdinObj: { hook_event_name: 'SessionStart', source: 'startup', session_id: sid, cwd: dir },
  });
  assert.equal(startRes.code, 0);

  // 2. Nothing done -> Stop hook stays completely silent (no ask)
  const idleStop = await runHook(stopCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: dir,
    stdinObj: { hook_event_name: 'Stop', session_id: sid, turn_id: 't-0', cwd: dir, stop_hook_active: false },
  });
  assert.deepEqual([idleStop.code, idleStop.out, idleStop.err], [0, '', ''], 'nothing done -> no ask');

  // 3. Real activity (edit a file in the session workspace) -> Stop hook asks ONCE!
  await new Promise((r) => setTimeout(r, 25));
  await fs.writeFile(filePath, 'updated work during session\n');

  const activeStop = await runHook(stopCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: dir,
    stdinObj: { hook_event_name: 'Stop', session_id: sid, turn_id: 't-1', cwd: dir, stop_hook_active: false },
  });
  assert.equal(activeStop.code, 0);
  assert.equal(activeStop.err, '');
  const parsed = JSON.parse(activeStop.out.trim());
  assert.deepEqual(parsed, { decision: 'block', reason: MISSED_AGREEMENTS_PROMPT });

  // 4. Agent responds via update_work: even if it omits `state` or sends `todo`/`running`,
  //    server forces every newly sent task/project to arrive as `proposed`, NEVER confirmed!
  const client = createServerClient({ dataDir: app.dataDir, startCommand: '', whoIsIt: () => app.who });
  const updateRes = await client.updateWork({
    tasks: [
      { id: 't-explicit', title: 'Send workshop quote by Friday', doneLooksLike: 'Quote emailed to client.', state: 'proposed' },
      { id: 't-forgot-state', title: 'Book timber delivery for Tuesday', doneLooksLike: 'Delivery slot confirmed.' },
      { id: 't-tried-todo', title: 'Follow up with plumber', doneLooksLike: 'Date agreed.', state: 'todo' },
    ],
    projects: [
      { id: 'p-tried-running', title: 'Garden bench build', doneLooksLike: 'Bench oiled and placed.', state: 'running' },
    ],
  });
  assert.equal(updateRes.refused.length, 0);
  const workStatus = (await app.person(SERVER_API.items)).body.modules.work;
  for (const title of ['Send workshop quote by Friday', 'Book timber delivery for Tuesday', 'Follow up with plumber']) {
    const task = workStatus.tasks.find((one) => one.title === title);
    assert.ok(task, `task stored: ${title}`);
    assert.equal(task.state, 'proposed', `${title} must arrive as proposed, never confirmed`);
    assert.equal(task.group, 'proposed');
  }
  const proj = workStatus.projects.find((one) => one.title === 'Garden bench build');
  assert.ok(proj);
  assert.equal(proj.state, 'proposed', 'project sent during Stop hook must arrive as proposed');

  // 5. Re-entry with stop_hook_active: true -> silent (never loops!)
  const loopGuard = await runHook(stopCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: dir,
    stdinObj: { hook_event_name: 'Stop', session_id: sid, turn_id: 't-2', cwd: dir, stop_hook_active: true },
  });
  assert.deepEqual([loopGuard.code, loopGuard.out, loopGuard.err], [0, '', ''], 'stop_hook_active=true must never loop');

  // 6. Another edit + another Stop with stop_hook_active: false in the SAME session -> STILL silent (at most once per session!)
  await new Promise((r) => setTimeout(r, 25));
  await fs.writeFile(filePath, 'second edit later in same session\n');
  const secondStop = await runHook(stopCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: dir,
    stdinObj: { hook_event_name: 'Stop', session_id: sid, turn_id: 't-3', cwd: dir, stop_hook_active: false },
  });
  assert.deepEqual([secondStop.code, secondStop.out, secondStop.err], [0, '', ''], 'at most once per session');

  // 7. A fresh SessionStart clears the stop-proposed window so normal mid-session updates can be `todo` again
  await runHook(startCmd, {
    dataDir: app.dataDir,
    home: app.home,
    cwd: dir,
    stdinObj: { hook_event_name: 'SessionStart', source: 'startup', session_id: 'agreements-sess-2', cwd: dir },
  });
  await client.updateWork({
    tasks: [{ id: 't-normal', title: 'Direct asked task in next session', doneLooksLike: 'Done.', state: 'todo' }],
  });
  const nextStatus = (await app.person(SERVER_API.items)).body.modules.work;
  const normalTask = nextStatus.tasks.find((one) => one.title === 'Direct asked task in next session');
  assert.equal(normalTask.state, 'todo', 'new session restores normal update_work behaviour');
});

test('Stop hook stays silent when work is switched off, when scope is when_asked, or when invoked as Codex', async (t) => {
  const { dir, filePath } = await makeWorkspace(t);
  const startCmd = WEB_HOOKS.SessionStart[0].hooks[0].command;
  const stopCmd = WEB_HOOKS.Stop[0].hooks[1].command;

  for (const scope of ['off', 'when_asked']) {
    const app = await setupServer(t, { workScope: scope });
    const sid = `sess-${scope}`;
    await runHook(startCmd, {
      dataDir: app.dataDir,
      home: app.home,
      cwd: dir,
      stdinObj: { hook_event_name: 'SessionStart', source: 'startup', session_id: sid, cwd: dir },
    });
    await new Promise((r) => setTimeout(r, 25));
    await fs.writeFile(filePath, `changed for ${scope}\n`);
    const res = await runHook(stopCmd, {
      dataDir: app.dataDir,
      home: app.home,
      cwd: dir,
      stdinObj: { hook_event_name: 'Stop', session_id: sid, cwd: dir, stop_hook_active: false },
    });
    assert.deepEqual([res.code, res.out, res.err], [0, '', ''], `must stay silent when scope=${scope}`);
  }

  // Codex environment (PLUGIN_ROOT) -> stays silent even when work is on
  const codexApp = await setupServer(t, { workScope: 'new_chats' });
  await new Promise((r) => setTimeout(r, 25));
  await fs.writeFile(filePath, 'changed for codex\n');
  const codexRes = await runHook(stopCmd, {
    dataDir: codexApp.dataDir,
    home: codexApp.home,
    cwd: dir,
    env: { PLUGIN_ROOT: WEB_ROOT },
    stdinObj: { hook_event_name: 'Stop', session_id: 'sess-codex', cwd: dir, stop_hook_active: false },
  });
  assert.deepEqual([codexRes.code, codexRes.out, codexRes.err], [0, '', ''], 'Codex stays silent');
});

test('evaluateAgreementsStop unit: respects stopHookActive, once-per-session, and activity event', async (t) => {
  const dataDir = await tempDir(t);
  const { dir } = await makeWorkspace(t);

  // No baseline and no activity event -> null
  assert.equal(await evaluateAgreementsStop({ projectFolder: dir, dataDir, sessionId: 'u1', stopHookActive: false }), null);

  // stopHookActive true -> null even with activity event
  assert.equal(await evaluateAgreementsStop({ projectFolder: dir, dataDir, sessionId: 'u1', stopHookActive: true, hasActivityEvent: true }), null);

  // Activity event -> asks once
  const first = await evaluateAgreementsStop({ projectFolder: dir, dataDir, sessionId: 'u1', stopHookActive: false, hasActivityEvent: true });
  assert.deepEqual(first, { decision: 'block', reason: MISSED_AGREEMENTS_PROMPT });

  // Second call for same session -> null
  assert.equal(await evaluateAgreementsStop({ projectFolder: dir, dataDir, sessionId: 'u1', stopHookActive: false, hasActivityEvent: true }), null);
});
