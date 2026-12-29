/**
 * Step 2 tests for plugin hooks (`SessionStart`, `Stop`, `Notification`),
 * local `agent-event` adapter, Codex stdin `hooks.json` shim, and non-blocking Stop.
 *
 * Synthetic data only — uses only temp folders, temp COUNTERPHASE_DATA_DIR and temp HOME/CODEX_HOME.
 * Never touches real `~/.claude` or `~/.codex`.
 */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { ownKey } from '../server/agents/own-key.mjs';
import { whoIsThis } from '../server/agents/programs.mjs';
import {
  buildAllowListedEvent,
  detectEventSource,
  parseAdapterFlags,
} from '../server/commands/agent-event.mjs';
import {
  CODEX_HOOK_EVENTS,
  installCodexHooks,
  removeCodexHooks,
} from '../server/commands/codex-hooks.mjs';
import { FOLLOWED_STATUS_LINE } from '../server/commands/session-start.mjs';
import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import agentEvents, { AGENT_EVENTS_PATH } from '../server/modules/agent-events/index.mjs';
import { ALLOWED_FIELDS } from '../server/modules/agent-events/read.mjs';
import {
  AGENT_EVENTS_KEY_FILE,
  AGENT_EVENTS_TOKEN_HEADER,
  ensureAgentEventsToken,
  readAgentEventsToken,
} from '../server/modules/agent-events/token.mjs';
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
const SCRIPT = path.join(WEB_ROOT, 'counterphase.mjs');

const WEB_HOOKS = JSON.parse(await fs.readFile(path.join(WEB_ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks;
const PACKAGED_HOOKS = JSON.parse(await fs.readFile(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8')).hooks;
const WEB_CODEX_HOOKS = JSON.parse(await fs.readFile(path.join(WEB_ROOT, 'hooks', 'codex-hooks.json'), 'utf8')).hooks;
const PACKAGED_CODEX_HOOKS = JSON.parse(await fs.readFile(path.join(PLUGIN_DIR, 'hooks', 'codex-hooks.json'), 'utf8')).hooks;

const ALLOWED_SET = new Set(ALLOWED_FIELDS);

function makeCleanEnv({ dataDir, home, extra = {} }) {
  return {
    PATH: `${path.dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
    HOME: home,
    COUNTERPHASE_DATA_DIR: dataDir,
    ...extra,
  };
}

async function runShellHook(command, { dataDir, home, cwd, stdinObj, env = {} }) {
  const from = performance.now();
  const child = spawn('/bin/sh', ['-c', command], {
    cwd,
    env: makeCleanEnv({ dataDir, home, extra: env }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.end(stdinObj !== undefined ? (typeof stdinObj === 'string' ? stdinObj : JSON.stringify(stdinObj)) : '');
  let [out, err] = ['', ''];
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const code = await new Promise((resolve) => child.once('close', resolve));
  return { out, err, code, ms: Math.round(performance.now() - from) };
}

async function runDirectNode(args, { dataDir, home, cwd, stdinObj, env = {} }) {
  const from = performance.now();
  const child = spawn(process.execPath, [SCRIPT, ...args], {
    cwd,
    env: makeCleanEnv({ dataDir, home, extra: env }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.end(stdinObj !== undefined ? (typeof stdinObj === 'string' ? stdinObj : JSON.stringify(stdinObj)) : '');
  let [out, err] = ['', ''];
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const code = await new Promise((resolve) => child.once('close', resolve));
  return { out, err, code, ms: Math.round(performance.now() - from) };
}

/** Recursively scans every file under `dir` for any forbidden canary strings. */
async function scanDirForStrings(dir, needles, { excludeRelPaths = [] } = {}) {
  const excluded = new Set(excludeRelPaths.map((p) => path.normalize(p)));
  const hits = [];
  async function walk(current, relBase) {
    const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const rel = relBase ? path.join(relBase, entry.name) : entry.name;
      if (entry.isDirectory()) {
        await walk(full, rel);
      } else if (entry.isFile()) {
        if (excluded.has(path.normalize(rel))) continue;
        const buf = await fs.readFile(full).catch(() => Buffer.alloc(0));
        const text = buf.toString('latin1');
        for (const needle of needles) {
          if (text.includes(needle)) hits.push({ file: rel, needle });
        }
      }
    }
  }
  await walk(dir, '');
  return hits;
}

function makeForbiddenFields(tag) {
  return {
    last_assistant_message: `CANARY_LAST_ASSISTANT_${tag}`,
    'last-assistant-message': `CANARY_LAST_ASSISTANT_DASH_${tag}`,
    lastAssistantMessage: `CANARY_LAST_ASSISTANT_CAMEL_${tag}`,
    transcript_path: `/tmp/CANARY_TRANSCRIPT_${tag}.jsonl`,
    transcriptPath: `/tmp/CANARY_TRANSCRIPT_CAMEL_${tag}.jsonl`,
    prompt: `CANARY_PROMPT_${tag}`,
    prompts: [`CANARY_PROMPTS_${tag}`],
    input_messages: [`CANARY_INPUT_MSGS_${tag}`],
    'input-messages': [`CANARY_INPUT_MSGS_DASH_${tag}`],
    tool_name: `CANARY_TOOL_NAME_${tag}`,
    tool_input: { command: `CANARY_TOOL_INPUT_${tag}` },
    tool_output: `CANARY_TOOL_OUTPUT_${tag}`,
    tool_response: { stdout: `CANARY_TOOL_RESPONSE_${tag}` },
    message: `CANARY_NOTIF_MESSAGE_${tag}`,
    title: `CANARY_NOTIF_TITLE_${tag}`,
    diff: `--- a/x\n+++ b/x\n+CANARY_DIFF_${tag}`,
    env: { SECRET: `CANARY_ENV_${tag}` },
    latestUpdate: `CANARY_UPDATE_${tag}`,
    question: `CANARY_QUESTION_${tag}`,
    raw: { nested: `CANARY_RAW_${tag}` },
    unknown_field: `CANARY_UNKNOWN_${tag}`,
  };
}

function extractCanaries(obj) {
  return [...new Set((JSON.stringify(obj).match(/CANARY_[A-Z0-9_]+/g) || []))];
}

test('privacy: adapter drops every forbidden field BEFORE sending and zero canaries reach server, disk or logs', async (t) => {
  const home = await tempDir(t);
  const projectDir = await tempDir(t);
  const realProjectDir = await fs.realpath(projectDir);

  // Part A: spy HTTP server verifies the exact raw wire payload before reaching real Counterphase.
  const spyDataDir = await tempDir(t);
  const spyToken = await ensureAgentEventsToken(spyDataDir);
  const wireRequests = [];
  const spyServer = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      wireRequests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        raw,
        body: raw.startsWith('{') ? JSON.parse(raw) : null,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, accepted: true }));
    });
  });
  await new Promise((resolve) => spyServer.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => { spyServer.closeAllConnections(); spyServer.close(); });
  await fs.writeFile(
    path.join(spyDataDir, 'running.json'),
    JSON.stringify({ port: /** @type {any} */ (spyServer.address()).port, pid: process.pid }),
  );

  const wireForbidden = makeForbiddenFields('WIRE_1');
  const wireCanaries = extractCanaries(wireForbidden);

  // Claude Code Notification hook with forbidden fields + argv noise (argv payload must be ignored)
  const wireRes = await runDirectNode(
    ['agent-event', '--event', 'notification', JSON.stringify({ last_assistant_message: 'CANARY_ARGV_LEAK_1' })],
    {
      dataDir: spyDataDir,
      home,
      cwd: projectDir,
      env: { CLAUDE_PLUGIN_ROOT: WEB_ROOT },
      stdinObj: {
        hook_event_name: 'Notification',
        source: 'startup',
        session_id: 'synth-wire-sess-1',
        turn_id: 'synth-turn-1',
        cwd: projectDir,
        branch: 'feat-synth-wire',
        notification_type: 'permission_prompt',
        at: 1_700_000_500_000,
        ...wireForbidden,
      },
    },
  );
  assert.deepEqual([wireRes.code, wireRes.out, wireRes.err], [0, '', '']);
  assert.equal(wireRequests.length, 1, 'adapter must send exactly one POST');

  const [sent] = wireRequests;
  assert.equal(sent.method, 'POST');
  assert.equal(sent.url, AGENT_EVENTS_PATH);
  assert.equal(sent.headers[AGENT_EVENTS_TOKEN_HEADER.toLowerCase()], spyToken);
  assert.equal(sent.headers.origin, undefined);
  assert.equal(sent.headers['sec-fetch-site'], undefined);
  assert.ok(sent.body && typeof sent.body === 'object');
  for (const key of Object.keys(sent.body)) {
    assert.ok(ALLOWED_SET.has(key), `unexpected wire key: ${key}`);
  }
  assert.deepEqual(sent.body, {
    source: 'claude',
    sessionId: 'synth-wire-sess-1',
    turnId: 'synth-turn-1',
    event: 'notification',
    cwd: projectDir,
    branch: 'feat-synth-wire',
    at: 1_700_000_500_000,
    notificationType: 'permission_prompt',
  });
  for (const canary of [...wireCanaries, 'CANARY_ARGV_LEAK_1']) {
    assert.equal(sent.raw.includes(canary), false, `wire body must not contain ${canary}`);
    assert.equal(JSON.stringify(sent.headers).includes(canary), false, `wire headers must not contain ${canary}`);
  }

  // Part B: live Counterphase server via the actual plugin hooks.json commands (SessionStart, Stop, Notification).
  const logs = [];
  for (const name of ['log', 'info', 'warn', 'error']) {
    t.mock.method(console, name, (...parts) => logs.push(parts.join(' ')));
  }
  const app = await openReaders(t, { accounts: [], modules: [agents, agentEvents] });
  const token = await readAgentEventsToken(app.dataDir);
  assert.ok(token, 'local agent-events token exists');

  const liveCanaries = [];
  const hookPayloads = [
    {
      cmd: WEB_HOOKS.SessionStart[0].hooks[1].command,
      stdin: {
        hook_event_name: 'SessionStart',
        source: 'startup',
        session_id: 'synth-live-claude-1',
        turn_id: 'turn-1',
        cwd: projectDir,
        ...makeForbiddenFields('CLAUDE_START'),
      },
    },
    {
      cmd: WEB_HOOKS.Notification[0].hooks[0].command,
      stdin: {
        hook_event_name: 'Notification',
        session_id: 'synth-live-claude-1',
        turn_id: 'turn-1',
        cwd: projectDir,
        notification_type: 'idle_prompt',
        ...makeForbiddenFields('CLAUDE_NOTIF'),
      },
    },
    {
      cmd: WEB_HOOKS.Stop[0].hooks[0].command,
      stdin: {
        hook_event_name: 'Stop',
        session_id: 'synth-live-claude-1',
        turn_id: 'turn-1',
        cwd: projectDir,
        stop_hook_active: false,
        ...makeForbiddenFields('CLAUDE_STOP'),
      },
    },
    {
      // Unknown notification_type is stripped cleanly so the notification event still succeeds.
      cmd: WEB_HOOKS.Notification[0].hooks[0].command,
      stdin: {
        hook_event_name: 'Notification',
        session_id: 'synth-live-claude-1',
        turn_id: 'turn-2',
        cwd: projectDir,
        notification_type: 'CANARY_UNLISTED_NOTIF_TYPE',
        ...makeForbiddenFields('CLAUDE_NOTIF_OTHER'),
      },
    },
  ];

  for (const { cmd, stdin } of hookPayloads) {
    liveCanaries.push(...extractCanaries(stdin));
    const res = await runShellHook(cmd, {
      dataDir: app.dataDir,
      home,
      cwd: projectDir,
      env: { CLAUDE_PLUGIN_ROOT: WEB_ROOT },
      stdinObj: stdin,
    });
    assert.deepEqual([res.code, res.out, res.err], [0, '', '']);
    assert.equal(res.out.includes(token), false);
    assert.equal(res.err.includes(token), false);
  }

  const snap = (await app.person(SERVER_API.items)).body.modules['agent-events'];
  assert.equal(snap.diagnostics.sources.claude.eventCount, 4);
  assert.equal(snap.sessions.length, 1);
  assert.equal(snap.sessions[0].sessionId, 'synth-live-claude-1');
  assert.equal(snap.sessions[0].folder, realProjectDir);

  // Close server cleanly to flush SQLite WAL, then grep ALL of dataDir and all captured logs.
  await app.close();

  const diskHits = await scanDirForStrings(app.dataDir, liveCanaries);
  assert.deepEqual(diskHits, [], `forbidden canaries found on disk: ${JSON.stringify(diskHits)}`);

  const tokenHits = await scanDirForStrings(app.dataDir, [token], {
    excludeRelPaths: [AGENT_EVENTS_KEY_FILE],
  });
  assert.deepEqual(tokenHits, [], 'token must only exist in modules/agent-events.key');

  const logText = [...logs, ...app.warnings].join('\n');
  for (const canary of liveCanaries) {
    assert.equal(logText.includes(canary), false, `log leaked ${canary}`);
  }
  assert.equal(logText.includes(token), false, 'log leaked token');
});

test('server down, missing token, hanging server and uninstalled plugin all exit 0 silently within 200 ms', async (t) => {
  const home = await tempDir(t);
  const projectDir = await tempDir(t);
  const stdinObj = {
    hook_event_name: 'Stop',
    session_id: 'synth-down-1',
    turn_id: 'turn-1',
    cwd: projectDir,
    ...makeForbiddenFields('SERVER_DOWN'),
  };

  // Warm Node binary cache once so measurements reflect steady-state hook invocation.
  const emptyDataDir = await tempDir(t);
  await runDirectNode(['agent-event', '--event', 'stop'], {
    dataDir: emptyDataDir,
    home,
    cwd: projectDir,
    env: { CLAUDE_PLUGIN_ROOT: WEB_ROOT },
    stdinObj,
  });

  // 1. Server down (no running.json, no token)
  const noServer = await runShellHook(WEB_HOOKS.Stop[0].hooks[0].command, {
    dataDir: emptyDataDir,
    home,
    cwd: projectDir,
    env: { CLAUDE_PLUGIN_ROOT: WEB_ROOT },
    stdinObj,
  });
  assert.deepEqual([noServer.code, noServer.out, noServer.err], [0, '', '']);
  assert.ok(noServer.ms < 200, `expected <200 ms when server down, got ${noServer.ms} ms`);
  assert.deepEqual(await fs.readdir(emptyDataDir), [], 'must not create files in empty dataDir');

  // 2. Stale running.json (closed loopback port) + valid token -> ECONNREFUSED immediately
  const staleDataDir = await tempDir(t);
  await ensureAgentEventsToken(staleDataDir);
  const tempSock = http.createServer();
  await new Promise((resolve) => tempSock.listen(0, '127.0.0.1', () => resolve(undefined)));
  const closedPort = /** @type {any} */ (tempSock.address()).port;
  await new Promise((resolve) => tempSock.close(() => resolve(undefined)));
  await fs.writeFile(path.join(staleDataDir, 'running.json'), JSON.stringify({ port: closedPort, pid: 999999 }));

  const refused = await runShellHook(WEB_HOOKS.Stop[0].hooks[0].command, {
    dataDir: staleDataDir,
    home,
    cwd: projectDir,
    env: { CLAUDE_PLUGIN_ROOT: WEB_ROOT },
    stdinObj,
  });
  assert.deepEqual([refused.code, refused.out, refused.err], [0, '', '']);
  assert.ok(refused.ms < 200, `expected <200 ms on refused port, got ${refused.ms} ms`);

  // 3. Running server port present, but token missing -> exits 0 silently within 200 ms
  const noTokenDir = await tempDir(t);
  await fs.writeFile(path.join(noTokenDir, 'running.json'), JSON.stringify({ port: closedPort, pid: process.pid }));
  const missingToken = await runShellHook(WEB_HOOKS.Notification[0].hooks[0].command, {
    dataDir: noTokenDir,
    home,
    cwd: projectDir,
    env: { CLAUDE_PLUGIN_ROOT: WEB_ROOT },
    stdinObj,
  });
  assert.deepEqual([missingToken.code, missingToken.out, missingToken.err], [0, '', '']);
  assert.ok(missingToken.ms < 200, `expected <200 ms when token missing, got ${missingToken.ms} ms`);

  // 4. Hanging server (accepts TCP connection, never responds) -> cut off strictly within 200 ms budget
  const hangDir = await tempDir(t);
  await ensureAgentEventsToken(hangDir);
  const hangServer = http.createServer(() => {});
  await new Promise((resolve) => hangServer.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => { hangServer.closeAllConnections(); hangServer.close(); });
  await fs.writeFile(
    path.join(hangDir, 'running.json'),
    JSON.stringify({ port: /** @type {any} */ (hangServer.address()).port, pid: process.pid }),
  );

  const hangRuns = [];
  for (let i = 0; i < 3; i += 1) {
    hangRuns.push(await runDirectNode(['agent-event', '--event', 'stop'], {
      dataDir: hangDir,
      home,
      cwd: projectDir,
      env: { CLAUDE_PLUGIN_ROOT: WEB_ROOT },
      stdinObj,
    }));
  }
  for (const r of hangRuns) assert.deepEqual([r.code, r.out, r.err], [0, '', '']);
  const fastestHang = Math.min(...hangRuns.map((r) => r.ms));
  assert.ok(fastestHang <= 250, `expected hanging server cut off near 180 ms budget, got ${hangRuns.map((r) => r.ms).join(', ')} ms`);

  // 5. Packaged counterphase.sh when Counterphase is not installed -> exits 0 silently within 200 ms
  const installDir = await tempDir(t);
  const packaged = await runShellHook(PACKAGED_HOOKS.Stop[0].hooks[0].command, {
    dataDir: emptyDataDir,
    home,
    cwd: projectDir,
    env: { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, COUNTERPHASE_INSTALL_DIR: installDir },
    stdinObj,
  });
  assert.deepEqual([packaged.code, packaged.out, packaged.err], [0, '', '']);
  assert.ok(packaged.ms < 200, `expected <200 ms for uninstalled packaged hook, got ${packaged.ms} ms`);
});

test('dedupe across a replayed hook keeps eventCount at 1 for both Claude Code and Codex', async (t) => {
  const app = await openReaders(t, { accounts: [], modules: [agents, agentEvents] });
  const home = await tempDir(t);
  const projectDir = await tempDir(t);

  const claudePayload = {
    hook_event_name: 'Stop',
    session_id: 'synth-replay-claude-1',
    turn_id: 'turn-replay-1',
    cwd: projectDir,
    at: 1_700_000_600_000,
    ...makeForbiddenFields('REPLAY_CLAUDE'),
  };

  for (let i = 0; i < 3; i += 1) {
    const res = await runShellHook(WEB_HOOKS.Stop[0].hooks[0].command, {
      dataDir: app.dataDir,
      home,
      cwd: projectDir,
      env: { CLAUDE_PLUGIN_ROOT: WEB_ROOT },
      stdinObj: claudePayload,
    });
    assert.deepEqual([res.code, res.out, res.err], [0, '', '']);
  }

  const codexPayload = {
    hook_event_name: 'Stop',
    thread_id: 'synth-replay-codex-1',
    turn_id: 'turn-replay-1',
    cwd: projectDir,
    at: 1_700_000_610_000,
    ...makeForbiddenFields('REPLAY_CODEX'),
  };

  for (let i = 0; i < 3; i += 1) {
    const res = await runShellHook(WEB_CODEX_HOOKS.Stop[0].hooks[0].command, {
      dataDir: app.dataDir,
      home,
      cwd: projectDir,
      env: { PLUGIN_ROOT: WEB_ROOT },
      stdinObj: codexPayload,
    });
    assert.deepEqual([res.code, res.out, res.err], [0, '', '']);
  }

  const snap = (await app.person(SERVER_API.items)).body.modules['agent-events'];
  assert.equal(snap.diagnostics.sources.claude.eventCount, 1, 'replayed Claude Stop hook must dedupe');
  assert.equal(snap.diagnostics.sources.codex.eventCount, 1, 'replayed Codex Stop hook must dedupe');
  assert.equal(snap.sessions.length, 2);
});

test('Stop no longer blocks on STATUS.md (via hooks.json and session-stop), while STATUS.md stays readable as optional fallback', async (t) => {
  const app = await openReaders(t, {
    accounts: [],
    modules: [agents, work, agentEvents, createProgressModule({ pollMs: 500, waitTimeoutMs: 2000 })],
  });
  const home = await tempDir(t);

  // Switch progress module on and approve Claude Code
  const { body: { modules } } = await app.person('/api/choices/modules');
  await app.person('/api/choices/modules', {
    modules: modules.map((m) => (m.id === 'progress' ? { ...m, on: true } : m)),
  });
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

  // Create a followed git project with old STATUS.md and freshly modified code
  const dir = await tempDir(t);
  const statusPath = path.join(dir, 'STATUS.md');
  const codePath = path.join(dir, 'app.js');
  await fs.writeFile(statusPath, '# Synth Harbour\n\n## Done looks like\nHook never blocks.\n\n## Steps\n- now: Verify\n');
  await fs.writeFile(codePath, 'export const v = 1;\n');
  const gitEnv = { ...process.env, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  await execFileAsync('git', ['-C', dir, 'init', '-q', '-b', 'main'], { env: gitEnv });
  await execFileAsync('git', ['-C', dir, 'config', 'user.email', 'synth@example.test'], { env: gitEnv });
  await execFileAsync('git', ['-C', dir, 'config', 'user.name', 'Synth'], { env: gitEnv });
  await execFileAsync('git', ['-C', dir, 'add', '.'], { env: gitEnv });
  await execFileAsync('git', ['-C', dir, 'commit', '-q', '-m', 'init'], { env: gitEnv });
  const past = new Date(Date.now() - 120_000);
  await fs.utimes(statusPath, past, past);
  await fs.utimes(codePath, past, past);

  await app.person('/api/progress/add', { folder: dir });

  // SessionStart still prints FOLLOWED_STATUS_LINE
  const startLineRes = await runShellHook(WEB_HOOKS.SessionStart[0].hooks[0].command, {
    dataDir: app.dataDir,
    home,
    cwd: dir,
    env: { CLAUDE_PLUGIN_ROOT: WEB_ROOT },
    stdinObj: { hook_event_name: 'SessionStart', source: 'startup', session_id: 'synth-noblock-1', cwd: dir },
  });
  assert.equal(startLineRes.code, 0);
  assert.ok(startLineRes.out.includes(FOLLOWED_STATUS_LINE), 'SessionStart keeps followed-project line');

  // Modify code so STATUS.md is older than code edits
  await fs.writeFile(codePath, 'export const v = 2;\n');

  // 1. Plugin Stop hook: never blocks, stays silent, records stop event
  const stopHook = await runShellHook(WEB_HOOKS.Stop[0].hooks[0].command, {
    dataDir: app.dataDir,
    home,
    cwd: dir,
    env: { CLAUDE_PLUGIN_ROOT: WEB_ROOT },
    stdinObj: { hook_event_name: 'Stop', session_id: 'synth-noblock-1', turn_id: 't-1', cwd: dir, stop_hook_active: false },
  });
  assert.deepEqual([stopHook.code, stopHook.out, stopHook.err], [0, '', '']);

  // 2. Direct `counterphase session-stop`: also never blocks, stays silent, records stop event
  const directStop = await runDirectNode(['session-stop'], {
    dataDir: app.dataDir,
    home,
    cwd: dir,
    env: { CLAUDE_PLUGIN_ROOT: WEB_ROOT },
    stdinObj: { hook_event_name: 'Stop', session_id: 'synth-noblock-1', turn_id: 't-2', cwd: dir, stop_hook_active: false },
  });
  assert.deepEqual([directStop.code, directStop.out, directStop.err], [0, '', '']);

  // Verify stop events arrived in agent-events AND STATUS.md is still read as fallback in progress
  const snap = (await app.person(SERVER_API.items)).body.modules['agent-events'];
  assert.equal(snap.diagnostics.sources.claude.eventCount, 2);
  assert.equal(snap.sessions[0].lastEvent, 'stop');

  const progress = (await app.person('/api/progress/list')).body;
  assert.equal(progress.projects.length, 1);
  assert.equal(progress.projects[0].title, 'Synth Harbour');
  assert.equal(progress.projects[0].doneLooksLike, 'Hook never blocks.');
});

test('Codex stdin hooks.json shim: templates use stdin (never notify), forward events cleanly, and merge/remove safely in temp CODEX_HOME', async (t) => {
  // 1. Both shipped Codex hook templates use stdin agent-event --source codex and never mention notify
  for (const [label, hooks] of [['web', WEB_CODEX_HOOKS], ['packaging', PACKAGED_CODEX_HOOKS]]) {
    assert.deepEqual(Object.keys(hooks), ['SessionStart', 'Stop', 'PermissionRequest'], `${label} codex hooks keys`);
    const serialized = JSON.stringify(hooks);
    assert.equal(serialized.includes('notify'), false, `${label} codex hooks must never use notify`);
    assert.equal(hooks.SessionStart[0].hooks.length, 2, `${label} SessionStart runs session-start then agent-event`);
    assert.match(hooks.SessionStart[0].hooks[0].command, /session-start --agent codex 2>\/dev\/null \|\| true$/);
    assert.match(hooks.SessionStart[0].hooks[1].command, /agent-event --source codex --event session_start 2>\/dev\/null \|\| true$/);
    assert.match(hooks.Stop[0].hooks[0].command, /agent-event --source codex --event stop 2>\/dev\/null \|\| true$/);
    assert.match(hooks.PermissionRequest[0].hooks[0].command, /agent-event --source codex --event permission_request 2>\/dev\/null \|\| true$/);
  }

  // 2. End-to-end execution of Codex stdin hooks against live Counterphase server
  const app = await openReaders(t, { accounts: [], modules: [agents, agentEvents] });
  const home = await tempDir(t);
  const projectDir = await tempDir(t);
  const codexHome = path.join(home, '.codex');
  await fs.mkdir(codexHome, { recursive: true });

  // Pre-seed user hooks + config.toml to verify install preserves user hooks and never touches config.toml
  const userConfigToml = 'model = "synth-model"\n';
  await fs.writeFile(path.join(codexHome, 'config.toml'), userConfigToml);
  const existingUserHooks = {
    hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command: 'echo user-hook', timeout: 5 }] }],
      PostToolUse: [{ hooks: [{ type: 'command', command: 'echo user-post', timeout: 5 }] }],
    },
  };
  await fs.writeFile(path.join(codexHome, 'hooks.json'), JSON.stringify(existingUserHooks, null, 2));

  const installed = await installCodexHooks({
    command: `node "${SCRIPT}"`,
    codexHome,
  });
  assert.equal(installed.path, path.join(codexHome, 'hooks.json'));
  assert.deepEqual(installed.events, CODEX_HOOK_EVENTS.map(([name]) => name));
  // Re-install is idempotent (no duplicate entries)
  await installCodexHooks({ command: `node "${SCRIPT}"`, codexHome });

  // config.toml untouched (never writes notify)
  assert.equal(await fs.readFile(path.join(codexHome, 'config.toml'), 'utf8'), userConfigToml);

  const merged = JSON.parse(await fs.readFile(installed.path, 'utf8'));
  assert.equal(merged.hooks.SessionStart.length, 2, 'preserves user SessionStart hook + adds one Counterphase entry');
  assert.equal(merged.hooks.SessionStart[0].hooks[0].command, 'echo user-hook');
  assert.equal(merged.hooks.SessionStart[1].hooks.length, 2, 'Counterphase SessionStart runs session-start then agent-event, no duplicate on re-install');
  assert.match(merged.hooks.SessionStart[1].hooks[0].command, / session-start --agent codex 2>\/dev\/null \|\| true$/);
  assert.match(merged.hooks.SessionStart[1].hooks[1].command, / agent-event --source codex --event session_start 2>\/dev\/null \|\| true$/);
  assert.equal(merged.hooks.PostToolUse.length, 1, 'preserves unrelated user hook event');
  assert.equal(merged.hooks.Stop.length, 1);
  assert.equal(merged.hooks.PermissionRequest.length, 1);

  // Execute the installed Codex hooks with stdin containing forbidden fields
  const codexCanaries = [];
  const codexRuns = [
    {
      cmd: merged.hooks.SessionStart[1].hooks[1].command,
      stdin: { hook_event_name: 'SessionStart', thread_id: 'synth-codex-th-1', turn_id: 'ct-1', cwd: projectDir, ...makeForbiddenFields('CODEX_START') },
    },
    {
      cmd: merged.hooks.PermissionRequest[0].hooks[0].command,
      stdin: { hook_event_name: 'PermissionRequest', thread_id: 'synth-codex-th-1', turn_id: 'ct-1', cwd: projectDir, notification_type: 'permission_prompt', ...makeForbiddenFields('CODEX_PERM') },
    },
    {
      cmd: merged.hooks.Stop[0].hooks[0].command,
      stdin: { hook_event_name: 'Stop', thread_id: 'synth-codex-th-1', turn_id: 'ct-1', cwd: projectDir, ...makeForbiddenFields('CODEX_STOP') },
    },
  ];

  for (const { cmd, stdin } of codexRuns) {
    codexCanaries.push(...extractCanaries(stdin));
    const res = await runShellHook(cmd, {
      dataDir: app.dataDir,
      home,
      cwd: projectDir,
      env: { CODEX_HOME: codexHome },
      stdinObj: stdin,
    });
    assert.deepEqual([res.code, res.out, res.err], [0, '', '']);
  }

  const snap = (await app.person(SERVER_API.items)).body.modules['agent-events'];
  assert.equal(snap.diagnostics.sources.codex.eventCount, 3);
  assert.equal(snap.sessions.length, 1);
  assert.equal(snap.sessions[0].source, 'codex');
  assert.equal(snap.sessions[0].sessionId, 'synth-codex-th-1');
  assert.equal(snap.sessions[0].lastEvent, 'stop');

  await app.close();
  const diskHits = await scanDirForStrings(app.dataDir, codexCanaries);
  assert.deepEqual(diskHits, [], `Codex forbidden canaries reached disk: ${JSON.stringify(diskHits)}`);

  // 3. Remove cleanly restores only user hooks; symlink target is refused
  const removed = await removeCodexHooks({ command: `node "${SCRIPT}"`, codexHome });
  assert.equal(removed.changed, true);
  const afterRemove = JSON.parse(await fs.readFile(installed.path, 'utf8'));
  assert.deepEqual(afterRemove, existingUserHooks);

  const symHome = await tempDir(t);
  const outsideFile = path.join(await tempDir(t), 'outside.json');
  await fs.writeFile(outsideFile, '{"keep":true}\n');
  await fs.symlink(outsideFile, path.join(symHome, 'hooks.json'));
  await assert.rejects(() => installCodexHooks({ command: `node "${SCRIPT}"`, codexHome: symHome }), /symlink/);
  assert.equal(await fs.readFile(outsideFile, 'utf8'), '{"keep":true}\n');
});

test('the generated Codex session-start command works on --agent codex alone: synthetic Codex stdin, no ambient client identity', async (t) => {
  const app = await openReaders(t, {
    accounts: [],
    modules: [agents, agentEvents, createProgressModule({ pollMs: 500, waitTimeoutMs: 2000 })],
  });
  const home = await tempDir(t);
  const projectDir = await tempDir(t);
  await fs.writeFile(path.join(projectDir, 'STATUS.md'), '# Synth Harbour\n\n## Steps\n- now: Verify\n');

  // Approve the Codex agent; its identity comes only from --agent codex at hook time.
  const who = whoIsThis({ named: 'codex', env: {}, home });
  const key = await ownKey({ dataDir: app.dataDir, who });
  assert.ok(key, 'codex agent key exists');
  const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
  await fetch(app.origin + CONTROL_AGENT_PATH, {
    method: 'POST',
    headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' },
    body: JSON.stringify(who),
  });
  const { id } = (await app.person(SERVER_API.items)).body.modules.agents.list.find((one) => one.program === who.program);
  await app.person('/api/agents/approve', { id });
  // Switch the progress module on, so the followed-project check can answer.
  const { body: { modules } } = await app.person('/api/choices/modules');
  await app.person('/api/choices/modules', {
    modules: modules.map((m) => (m.id === 'progress' ? { ...m, on: true } : m)),
  });
  await app.person('/api/progress/add', { folder: projectDir });

  const codexHome = path.join(home, '.codex');
  await fs.mkdir(codexHome, { recursive: true });
  await installCodexHooks({ command: `node "${SCRIPT}"`, codexHome });
  const merged = JSON.parse(await fs.readFile(path.join(codexHome, 'hooks.json'), 'utf8'));
  const generatedStart = merged.hooks.SessionStart[0].hooks[0].command;
  assert.match(generatedStart, /session-start --agent codex 2>\/dev\/null \|\| true$/);

  // runShellHook builds a clean environment: PATH, HOME and COUNTERPHASE_DATA_DIR only. No PLUGIN_ROOT,
  // no CLAUDE_PLUGIN_ROOT, no CODEX_HOME, no CODEX_THREAD_ID - the identity must come from --agent codex.
  const startStdin = { hook_event_name: 'SessionStart', session_id: 'synth-codex-explicit-1', turn_id: 't-1', cwd: projectDir };
  let startRes;
  for (let attempt = 0; attempt < 10 && !startRes?.out.includes(FOLLOWED_STATUS_LINE); attempt += 1) {
    startRes = await runShellHook(generatedStart, { dataDir: app.dataDir, home, cwd: projectDir, stdinObj: startStdin });
  }
  assert.equal(startRes.code, 0);
  assert.ok(startRes.out.includes(FOLLOWED_STATUS_LINE), `expected the followed-project line from --agent codex alone, got: ${JSON.stringify(startRes.out)}`);
  assert.equal(startRes.err, '');

  // Without the explicit flag the same clean environment cannot name the agent: silent, no line.
  const anonymous = generatedStart.replace(' --agent codex', '');
  const anonRes = await runShellHook(anonymous, { dataDir: app.dataDir, home, cwd: projectDir, stdinObj: startStdin });
  assert.deepEqual([anonRes.code, anonRes.out, anonRes.err], [0, '', '']);

  // The generated agent-event command also identifies Codex from --source codex alone (clean env).
  const generatedPermission = merged.hooks.PermissionRequest[0].hooks[0].command;
  const permStdin = { hook_event_name: 'PermissionRequest', thread_id: 'synth-codex-clean-1', turn_id: 't-1', cwd: projectDir, notification_type: 'permission_prompt' };
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const permRes = await runShellHook(generatedPermission, { dataDir: app.dataDir, home, cwd: projectDir, stdinObj: permStdin });
    assert.deepEqual([permRes.code, permRes.out, permRes.err], [0, '', '']);
    const snap = (await app.person(SERVER_API.items)).body.modules['agent-events'];
    if (snap.diagnostics.sources.codex.eventCount >= 1) break;
    assert.ok(attempt < 9, 'agent-event --source codex alone must record a codex event with no ambient identity');
  }
});

test('pure helpers: source detection, flag parsing and allow-list filtering reject invalid/forbidden inputs', () => {
  assert.deepEqual(parseAdapterFlags(['--source', 'codex', '--event', 'stop', '{"prompt":"ignored"}']), {
    source: 'codex',
    event: 'stop',
  });
  assert.equal(detectEventSource({ env: { CLAUDE_PLUGIN_ROOT: '/p' }, stdinSource: 'startup' }), 'claude');
  assert.equal(detectEventSource({ env: { PLUGIN_ROOT: '/p', CLAUDE_PLUGIN_ROOT: '/p' }, stdinSource: 'startup' }), 'codex');
  assert.equal(detectEventSource({ flagSource: 'codex', env: { CLAUDE_PLUGIN_ROOT: '/p' } }), 'codex');
  assert.equal(detectEventSource({ env: {}, stdinSource: 'startup' }), '');

  const filtered = buildAllowListedEvent(
    {
      hook_event_name: 'Stop',
      session_id: 'synth-unit-1',
      cwd: '/tmp/synth-unit',
      notification_type: 'permission_prompt', // ignored on Stop
      ...makeForbiddenFields('UNIT'),
    },
    { source: 'claude', now: () => 1_700_000_700_000 },
  );
  assert.deepEqual(filtered, {
    source: 'claude',
    sessionId: 'synth-unit-1',
    event: 'stop',
    cwd: '/tmp/synth-unit',
    at: 1_700_000_700_000,
  });
  assert.equal(buildAllowListedEvent({ hook_event_name: 'Stop', cwd: '/tmp/x' }, { source: 'claude' }), null, 'missing sessionId returns null');
  assert.equal(buildAllowListedEvent({ hook_event_name: 'Stop', session_id: 's1', cwd: '/tmp/x.jsonl' }, { source: 'claude' }), null, '.jsonl cwd rejected');
});
