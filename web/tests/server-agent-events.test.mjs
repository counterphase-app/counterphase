/**
 * Step 1 tests for POST /api/agent-events (synthetic data only — no real names or paths):
 * - loopback-only and local token auth (token stored in modules/agent-events.key 0600, never logged/leaked)
 * - strict allow-list and forbidden-field rejection (400), with full dataDir + log grep proof
 * - dedupe by source+session+turn+event and out-of-order monotonic guard
 * - two git worktrees grouping to one project (git common dir), keeping folder and branch
 * - MCP-only agent updates/questions (update_work / send_message), never from hook payloads
 * - per-source last-contact diagnostics (data only)
 * - private records unreachable from cloud-facing agent tools and exports/backups
 */
import assert from 'node:assert/strict';
import { execFile as execFileCb } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { whoIsThis } from '../server/agents/programs.mjs';
import { collectExport } from '../server/commands/export.mjs';
import { isLoopbackAddress } from '../server/live-server.mjs';
import { createServerClient } from '../server/mcp/client.mjs';
import agentEvents, { AGENT_EVENTS_PATH, createAgentEventsModule } from '../server/modules/agent-events/index.mjs';
import {
  AGENT_EVENTS_KEY_FILE,
  AGENT_EVENTS_TOKEN_HEADER,
  readAgentEventsToken,
} from '../server/modules/agent-events/token.mjs';
import agents from '../server/modules/agents/index.mjs';
import { createKeepModule } from '../server/modules/keep/index.mjs';
import messages from '../server/modules/messages/index.mjs';
import work from '../server/modules/work/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';
import { connect } from './server-tell-agent-helpers.mjs';

const execFile = promisify(execFileCb);

async function git(cwd, args) {
  await execFile('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Synth Tester',
      GIT_AUTHOR_EMAIL: 'synth@example.test',
      GIT_COMMITTER_NAME: 'Synth Tester',
      GIT_COMMITTER_EMAIL: 'synth@example.test',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  });
}

/** Recursively reads all files under `dir` as raw strings for secret/forbidden-canary scanning. */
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

/** Sends a raw HTTP request (preserving Host, Origin and Sec-Fetch-* headers untouched). */
function rawPost(port, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: AGENT_EVENTS_PATH,
        method: 'POST',
        headers: {
          Host: `127.0.0.1:${port}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, text, body: text.startsWith('{') ? JSON.parse(text) : null }));
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

/** Sends a raw POST (no Origin header by default, matching a local hook process). */
async function postEvent(origin, body, headers = {}) {
  const response = await fetch(`${origin}${AGENT_EVENTS_PATH}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, text, body: text.startsWith('{') ? JSON.parse(text) : null };
}

async function openApp(t, { now, extraModules = [] } = {}) {
  const logs = [];
  for (const name of ['log', 'info', 'warn', 'error']) {
    t.mock.method(console, name, (...parts) => logs.push(parts.join(' ')));
  }
  const mod = now ? createAgentEventsModule({ now }) : agentEvents;
  const app = await openReaders(t, {
    accounts: [],
    modules: [agents, mod, work, messages, ...extraModules],
  });
  const token = await readAgentEventsToken(app.dataDir);
  assert.ok(token && token.length === 43, 'local agent-events token was created');
  const snapshot = async () => (await app.person(SERVER_API.items)).body.modules['agent-events'];
  return { ...app, token, logs, snapshot };
}

test('auth: token stored with 0600, required on POST, never logged or leaked in errors/exports/backups', async (t) => {
  const app = await openApp(t, { extraModules: [createKeepModule({ credentials: fakeCredentials() })] });
  const keyPath = path.join(app.dataDir, AGENT_EVENTS_KEY_FILE);
  const stat = await fs.stat(keyPath);
  if (process.platform !== 'win32') {
    assert.equal(stat.mode & 0o777, 0o600, 'token file must be mode 0600');
  }

  const validPayload = {
    source: 'claude',
    sessionId: 'synth-sess-auth-1',
    turnId: 'turn-1',
    event: 'session_start',
    cwd: '/tmp/synth-auth-proj',
    at: 1_700_000_001_000,
  };

  // Missing token -> 401
  const noAuth = await postEvent(app.origin, validPayload);
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.text.includes(app.token), false);

  // Wrong token -> 401
  const wrongToken = 'wrong-token-0123456789abcdef0123456789abcde';
  const badAuth = await postEvent(app.origin, validPayload, { [AGENT_EVENTS_TOKEN_HEADER]: wrongToken });
  assert.equal(badAuth.status, 401);
  assert.equal(badAuth.text.includes(app.token), false);
  assert.equal(badAuth.text.includes(wrongToken), false);

  // Browser/MCP session token without local events token -> 401 (without Origin) or 403 (with Origin)
  const progAuth = await postEvent(app.origin, validPayload, { [SERVER_API.tokenHeader]: app.token });
  assert.equal(progAuth.status, 401);
  const agentRouteCall = await app.agent(AGENT_EVENTS_PATH, validPayload);
  assert.equal(agentRouteCall.status, 403);

  // GET -> 405
  const getRes = await fetch(`${app.origin}${AGENT_EVENTS_PATH}`, {
    method: 'GET',
    headers: { [AGENT_EVENTS_TOKEN_HEADER]: app.token },
  });
  assert.equal(getRes.status, 405);

  // Valid token via X-Counterphase-Events-Token -> 200
  const okDirect = await postEvent(app.origin, validPayload, { [AGENT_EVENTS_TOKEN_HEADER]: app.token });
  assert.equal(okDirect.status, 200);
  assert.deepEqual(okDirect.body, { ok: true, accepted: true });
  assert.equal(okDirect.text.includes(app.token), false);

  // Valid token via Authorization: Bearer -> 200
  const okBearer = await postEvent(
    app.origin,
    { ...validPayload, turnId: 'turn-2', event: 'stop', at: 1_700_000_002_000 },
    { Authorization: `Bearer ${app.token}` },
  );
  assert.equal(okBearer.status, 200);
  assert.deepEqual(okBearer.body, { ok: true, accepted: true });

  // Token never appears in person snapshot, agent snapshot, logs, export, or daily backup.
  const personSnapText = (await app.person(SERVER_API.items)).text;
  const agentSnapText = (await app.agent(SERVER_API.items)).text;
  assert.equal(personSnapText.includes(app.token), false);
  assert.equal(agentSnapText.includes(app.token), false);

  const exported = JSON.stringify(await collectExport({ dataDir: app.dataDir }));
  assert.equal(exported.includes(app.token), false);
  assert.equal(exported.includes('synth-sess-auth-1'), false, 'private agent_events table is excluded from export');

  await app.person('/api/keep/backups/settings', { on: false });
  await app.person('/api/keep/backups/settings', { on: true });
  const backupHits = await scanDirForStrings(path.join(app.dataDir, 'backups'), [app.token]);
  assert.deepEqual(backupHits, [], 'token must never be copied into backups');

  const allLogs = [...app.logs, ...app.warnings].join('\n');
  assert.equal(allLogs.includes(app.token), false, 'token must never be logged');
  assert.equal(allLogs.includes(wrongToken), false, 'wrong token must never be logged');
});

test('non-loopback: rejects remote sockets, spoofed Host, Origin, Sec-Fetch-* and proxy forwarding headers', async (t) => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  for (const bad of ['192.168.1.50', '10.0.0.2', '198.51.100.7', '2001:db8::1', '::ffff:10.0.0.5', '', undefined]) {
    assert.equal(isLoopbackAddress(bad), false, `expected non-loopback: ${String(bad)}`);
  }

  const app = await openApp(t);
  const payload = {
    source: 'codex',
    sessionId: 'synth-sess-loopback',
    turnId: 't1',
    event: 'stop',
    cwd: '/tmp/synth-loopback-proj',
    at: 1_700_000_010_000,
  };

  // Browser Origin header -> 403
  const withOrigin = await rawPost(app.port, payload, {
    [AGENT_EVENTS_TOKEN_HEADER]: app.token,
    Origin: app.origin,
  });
  assert.equal(withOrigin.status, 403);

  // Sec-Fetch-Site / Sec-Fetch-Mode (sent on the wire via raw http.request) -> 403
  const withFetchSite = await rawPost(app.port, payload, {
    [AGENT_EVENTS_TOKEN_HEADER]: app.token,
    'Sec-Fetch-Site': 'same-origin',
  });
  assert.equal(withFetchSite.status, 403);

  const withFetchMode = await rawPost(app.port, payload, {
    [AGENT_EVENTS_TOKEN_HEADER]: app.token,
    'Sec-Fetch-Mode': 'no-cors',
  });
  assert.equal(withFetchMode.status, 403);

  const withNavigateMode = await rawPost(app.port, payload, {
    [AGENT_EVENTS_TOKEN_HEADER]: app.token,
    'Sec-Fetch-Mode': 'navigate',
  });
  assert.equal(withNavigateMode.status, 403);

  // Proxy forwarding headers -> 403
  for (const [header, value] of [
    ['X-Forwarded-For', '198.51.100.25'],
    ['Forwarded', 'for=198.51.100.25'],
    ['X-Real-IP', '198.51.100.25'],
  ]) {
    const res = await rawPost(app.port, payload, {
      [AGENT_EVENTS_TOKEN_HEADER]: app.token,
      [header]: value,
    });
    assert.equal(res.status, 403, `expected 403 for ${header}`);
  }

  // Non-loopback Host header -> 403
  const spoofedHost = await rawPost(app.port, payload, {
    Host: `192.168.1.99:${app.port}`,
    [AGENT_EVENTS_TOKEN_HEADER]: app.token,
  });
  assert.equal(spoofedHost.status, 403);

  // Direct non-loopback socket peer (even with valid Host and valid token) -> 403
  const { createLiveServer } = await import('../server/live-server.mjs');
  const { openDoors } = await import('../server/door.mjs');
  const { openFeedStore } = await import('../server/feed-store.mjs');
  const { startModules } = await import('../server/module-host.mjs');
  const isolatedDir = await tempDir(t);
  const store = await openFeedStore({ dataDir: isolatedDir });
  t.after(() => store.close());
  const doors = openDoors(store);
  const modules = await startModules([agentEvents], {
    dataDir: isolatedDir,
    store,
    doors,
    readConfig: async () => ({ feeds: [] }),
    getFeeds: async () => [],
    fetchFn: async () => { throw new Error('no network'); },
    now: Date.now,
    onWarning: () => {},
  });
  t.after(() => modules.stop());
  const live = createLiveServer({
    store,
    doors,
    refresher: { isRefreshing: () => false, refresh: async () => {} },
    getFeeds: async () => [],
    modules,
  });
  const port = await live.listen(0);
  t.after(() => live.close());
  const isolatedToken = await readAgentEventsToken(isolatedDir);

  for (const remoteAddress of ['198.51.100.7', '2001:db8::42', '::ffff:10.0.0.5']) {
    const fakeReq = Object.assign(new EventEmitter(), {
      method: 'POST',
      url: AGENT_EVENTS_PATH,
      headers: {
        host: `127.0.0.1:${port}`,
        'content-type': 'application/json',
        [AGENT_EVENTS_TOKEN_HEADER.toLowerCase()]: isolatedToken,
      },
      socket: { remoteAddress },
    });
    let status = 0;
    let bodyText = '';
    const fakeRes = Object.assign(new EventEmitter(), {
      headersSent: false,
      writeHead(code) {
        status = code;
        this.headersSent = true;
      },
      end(chunk = '') {
        bodyText += String(chunk);
        this.emit('finish');
      },
      destroy() {},
    });
    live.server.emit('request', fakeReq, fakeRes);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(status, 403, `expected 403 for remoteAddress=${remoteAddress}, got ${status} (${bodyText})`);
  }

  // Nothing was stored from any rejected non-loopback request.
  assert.deepEqual((await app.snapshot()).sessions, []);
});

test('strict allow-list: unknown and forbidden fields give 400 and leave zero traces on disk or in logs', async (t) => {
  const app = await openApp(t);
  const scratchFile = path.join(await tempDir(t), 'not-a-directory.txt');
  await fs.writeFile(scratchFile, 'plain text');

  const base = {
    source: 'claude',
    sessionId: 'synth-sess-privacy-1',
    turnId: 'turn-1',
    event: 'stop',
    cwd: '/tmp/synth-privacy-proj',
    at: 1_700_000_020_000,
  };

  const forbiddenCases = [
    ['last_assistant_message', 'CANARY_LAST_ASSISTANT_MSG_991'],
    ['lastAssistantMessage', 'CANARY_LAST_ASSISTANT_CAMEL_992'],
    ['transcript_path', '/tmp/CANARY_TRANSCRIPT_PATH_993.jsonl'],
    ['transcriptPath', '/tmp/CANARY_TRANSCRIPT_CAMEL_994.jsonl'],
    ['prompt', 'CANARY_USER_PROMPT_995'],
    ['prompts', ['CANARY_PROMPTS_ARRAY_996']],
    ['input_messages', ['CANARY_INPUT_MESSAGES_997']],
    ['tool_input', { cmd: 'CANARY_TOOL_INPUT_998' }],
    ['tool_output', 'CANARY_TOOL_OUTPUT_999'],
    ['toolInput', { arg: 'CANARY_TOOL_INPUT_CAMEL_1000' }],
    ['toolOutput', 'CANARY_TOOL_OUTPUT_CAMEL_1001'],
    ['diff', '--- a/file\n+++ b/file\n+CANARY_DIFF_1002'],
    ['diffs', ['CANARY_DIFFS_1003']],
    ['env', { SECRET_KEY: 'CANARY_ENV_SECRET_1004' }],
    ['latestUpdate', 'CANARY_HOOK_UPDATE_1005'],
    ['update', 'CANARY_HOOK_UPDATE_ALT_1006'],
    ['question', 'CANARY_HOOK_QUESTION_1007?'],
    ['message', 'CANARY_HOOK_MESSAGE_1008'],
    ['summary', 'CANARY_HOOK_SUMMARY_1009'],
    ['doneLooksLike', 'CANARY_HOOK_DONE_1010'],
    ['raw', { everything: 'CANARY_RAW_PAYLOAD_1011' }],
    ['unknown_extra_field', 'CANARY_UNKNOWN_FIELD_1012'],
  ];

  const canaries = [];
  for (const [field, value] of forbiddenCases) {
    const canary = typeof value === 'string' ? value : JSON.stringify(value).match(/CANARY_[A-Z0-9_]+/)?.[0];
    if (canary) canaries.push(canary);
    const res = await postEvent(app.origin, { ...base, [field]: value }, { [AGENT_EVENTS_TOKEN_HEADER]: app.token });
    assert.equal(res.status, 400, `expected 400 for forbidden field "${field}", got ${res.status}`);
    assert.equal(res.body?.code, 'invalid_request');
    if (canary) assert.equal(res.text.includes(canary), false, `response must not echo ${canary}`);
    assert.equal(res.body?.message?.includes(field), false, `error message must not echo rejected field name "${field}"`);
  }

  // Invalid values on allowed fields -> 400
  const invalidValues = [
    [],
    { ...base, source: 'unknown-tool' },
    { ...base, event: 'unknown_event' },
    { ...base, sessionId: '../etc/passwd' },
    { ...base, sessionId: 'has spaces' },
    { ...base, turnId: 'bad/turn' },
    { ...base, cwd: 'relative/folder' },
    { ...base, cwd: '/tmp/CANARY_JSONL_CWD_1013.jsonl' },
    { ...base, cwd: scratchFile },
    { ...base, branch: 'bad branch with spaces' },
    { ...base, at: -5 },
    { ...base, at: 'not-a-date' },
    { ...base, notificationType: 'permission_prompt' }, // not allowed on 'stop'
    { ...base, event: 'notification', notificationType: 'arbitrary_text' },
  ];
  canaries.push('CANARY_JSONL_CWD_1013');
  for (const bad of invalidValues) {
    const res = await postEvent(app.origin, bad, { [AGENT_EVENTS_TOKEN_HEADER]: app.token });
    assert.equal(res.status, 400, `expected 400 for invalid payload ${JSON.stringify(bad)}`);
  }

  // Close server cleanly so SQLite WAL flushes, then grep the entire dataDir and all logs.
  await app.close();

  const diskHits = await scanDirForStrings(app.dataDir, canaries);
  assert.deepEqual(diskHits, [], `forbidden data must never touch disk: ${JSON.stringify(diskHits)}`);

  const tokenHitsOutsideKey = await scanDirForStrings(app.dataDir, [app.token], {
    excludeRelPaths: [AGENT_EVENTS_KEY_FILE],
  });
  assert.deepEqual(tokenHitsOutsideKey, [], 'token must only live in modules/agent-events.key');

  const logText = [...app.logs, ...app.warnings].join('\n');
  for (const canary of canaries) {
    assert.equal(logText.includes(canary), false, `log must not contain ${canary}`);
  }
  assert.equal(logText.includes(app.token), false, 'log must not contain token');
});

test('dedupe by source+session+turn+event and out-of-order events never overwrite newer data', async (t) => {
  let clock = 1_700_000_100_000;
  const app = await openApp(t, { now: () => clock });
  const auth = { [AGENT_EVENTS_TOKEN_HEADER]: app.token };

  // 1. Initial newer event arrives first (t = 50_000)
  const newer = await postEvent(app.origin, {
    source: 'claude',
    sessionId: 'synth-sess-order-1',
    turnId: 'turn-2',
    event: 'stop',
    cwd: '/tmp/synth-order-proj',
    branch: 'feat-newer',
    at: 1_700_000_050_000,
  }, auth);
  assert.equal(newer.status, 200);
  assert.deepEqual(newer.body, { ok: true, accepted: true });

  // 2. Exact duplicate (same source+session+turn+event) -> deduped
  clock += 1000;
  const dup = await postEvent(app.origin, {
    source: 'claude',
    sessionId: 'synth-sess-order-1',
    turnId: 'turn-2',
    event: 'stop',
    cwd: '/tmp/synth-order-proj',
    branch: 'feat-should-ignore',
    at: 1_700_000_099_000,
  }, auth);
  assert.equal(dup.status, 200);
  assert.deepEqual(dup.body, { ok: true, accepted: false, duplicate: true });

  let snap = await app.snapshot();
  assert.equal(snap.diagnostics.sources.claude.eventCount, 1);
  assert.equal(snap.sessions[0].lastEventAt, 1_700_000_050_000);
  assert.equal(snap.sessions[0].branch, 'feat-newer');

  // 3. Late, older event for same session (t = 10_000 < 50_000) -> accepted:false, stale:true; newer fields preserved
  clock += 1000;
  const older = await postEvent(app.origin, {
    source: 'claude',
    sessionId: 'synth-sess-order-1',
    turnId: 'turn-1',
    event: 'session_start',
    cwd: '/tmp/synth-order-proj',
    branch: 'feat-older',
    at: 1_700_000_010_000,
  }, auth);
  assert.equal(older.status, 200);
  assert.deepEqual(older.body, { ok: true, accepted: false, stale: true });

  snap = await app.snapshot();
  assert.equal(snap.sessions.length, 1);
  assert.equal(snap.sessions[0].lastEvent, 'stop');
  assert.equal(snap.sessions[0].lastTurnId, 'turn-2');
  assert.equal(snap.sessions[0].lastEventAt, 1_700_000_050_000);
  assert.equal(snap.sessions[0].branch, 'feat-newer');
  assert.equal(snap.sessions[0].startedAt, 1_700_000_010_000);
  assert.equal(snap.projects[0].lastEvent, 'stop');
  assert.equal(snap.projects[0].lastEventAt, 1_700_000_050_000);
  assert.equal(snap.diagnostics.sources.claude.lastEvent, 'stop');
  assert.equal(snap.diagnostics.sources.claude.lastEventAt, 1_700_000_050_000);
  assert.equal(snap.diagnostics.sources.claude.lastContactAt, clock);

  // 4. Replay of the late older event is now deduped
  const olderReplay = await postEvent(app.origin, {
    source: 'claude',
    sessionId: 'synth-sess-order-1',
    turnId: 'turn-1',
    event: 'session_start',
    cwd: '/tmp/synth-order-proj',
    branch: 'feat-older',
    at: 1_700_000_010_000,
  }, auth);
  assert.deepEqual(olderReplay.body, { ok: true, accepted: false, duplicate: true });

  // 5. Different source with same sessionId+turnId+event is NOT a duplicate, and older timestamp does not regress project
  clock += 1000;
  const otherSource = await postEvent(app.origin, {
    source: 'codex',
    sessionId: 'synth-sess-order-1',
    turnId: 'turn-2',
    event: 'stop',
    cwd: '/tmp/synth-order-proj',
    branch: 'feat-codex',
    at: 1_700_000_030_000,
  }, auth);
  assert.equal(otherSource.status, 200);
  assert.deepEqual(otherSource.body, { ok: true, accepted: true });

  snap = await app.snapshot();
  assert.equal(snap.sessions.length, 2);
  assert.equal(snap.projects.length, 1);
  // Project keeps the newer claude event (50_000), not overwritten by codex's older event (30_000)
  assert.equal(snap.projects[0].lastSource, 'claude');
  assert.equal(snap.projects[0].lastEventAt, 1_700_000_050_000);
  // Per-source last contact tracked independently
  assert.equal(snap.diagnostics.sources.codex.eventCount, 1);
  assert.equal(snap.diagnostics.sources.codex.lastEventAt, 1_700_000_030_000);
  assert.equal(snap.diagnostics.sources.codex.lastContactAt, clock);
  assert.equal(snap.diagnostics.sources.t3.lastContactAt, 0);
});

test('two git worktrees of one repo group to one project (git common dir), keeping folder and branch', async (t) => {
  const root = await tempDir(t);
  const mainRepo = path.join(root, 'synth-harbour');
  const wtAlpha = path.join(root, 'wt-alpha');
  const wtBeta = path.join(root, 'wt-beta');

  await fs.mkdir(mainRepo, { recursive: true });
  await git(mainRepo, ['init', '-b', 'main']);
  await fs.writeFile(path.join(mainRepo, 'README.md'), '# synth-harbour\n');
  await git(mainRepo, ['add', 'README.md']);
  await git(mainRepo, ['commit', '-m', 'Initial synthetic commit']);
  await git(mainRepo, ['worktree', 'add', wtAlpha, '-b', 'feat-alpha']);
  await git(mainRepo, ['worktree', 'add', wtBeta, '-b', 'feat-beta']);
  const nestedAlpha = path.join(wtAlpha, 'packages', 'core');
  await fs.mkdir(nestedAlpha, { recursive: true });

  const realMain = await fs.realpath(mainRepo);
  const realCommonGit = await fs.realpath(path.join(mainRepo, '.git'));
  const realWtAlpha = await fs.realpath(wtAlpha);
  const realWtBeta = await fs.realpath(wtBeta);

  const app = await openApp(t);
  const auth = { [AGENT_EVENTS_TOKEN_HEADER]: app.token };

  // Event from nested subfolder of worktree A
  const resA = await postEvent(app.origin, {
    source: 'claude',
    sessionId: 'synth-wt-sess-a',
    turnId: 'turn-1',
    event: 'session_start',
    cwd: nestedAlpha,
    at: 1_700_000_200_000,
  }, auth);
  assert.equal(resA.status, 200);
  assert.equal(resA.body.accepted, true);

  // Event from worktree B
  const resB = await postEvent(app.origin, {
    source: 'codex',
    sessionId: 'synth-wt-sess-b',
    turnId: 'turn-1',
    event: 'notification',
    notificationType: 'permission_prompt',
    cwd: wtBeta,
    at: 1_700_000_205_000,
  }, auth);
  assert.equal(resB.status, 200);
  assert.equal(resB.body.accepted, true);

  const snap = await app.snapshot();
  assert.equal(snap.projects.length, 1, 'both worktrees must group into one project');
  const [project] = snap.projects;
  assert.equal(project.root, realMain);
  assert.equal(project.name, 'synth-harbour');
  assert.equal(project.gitCommonDir, realCommonGit);
  assert.equal(project.worktrees.length, 2, 'both worktrees kept separately under the project');

  const byFolder = new Map(project.worktrees.map((wt) => [wt.folder, wt]));
  assert.equal(byFolder.get(realWtAlpha)?.branch, 'feat-alpha');
  assert.equal(byFolder.get(realWtBeta)?.branch, 'feat-beta');

  // Both sessions point to the same projectId while retaining their distinct folder and branch
  assert.equal(snap.sessions.length, 2);
  assert.equal(snap.sessions[0].projectId, project.id);
  assert.equal(snap.sessions[1].projectId, project.id);
  const sessById = new Map(snap.sessions.map((s) => [s.sessionId, s]));
  assert.equal(sessById.get('synth-wt-sess-a').folder, realWtAlpha);
  assert.equal(sessById.get('synth-wt-sess-a').branch, 'feat-alpha');
  assert.equal(sessById.get('synth-wt-sess-b').folder, realWtBeta);
  assert.equal(sessById.get('synth-wt-sess-b').branch, 'feat-beta');
  assert.equal(sessById.get('synth-wt-sess-b').notificationType, 'permission_prompt');
});

test('updates and questions come only from MCP tools (update_work / send_message), and private records stay hidden from agents', async (t) => {
  const app = await openApp(t);
  const auth = { [AGENT_EVENTS_TOKEN_HEADER]: app.token };

  // Record a private project event via hook
  const ev = await postEvent(app.origin, {
    source: 'claude',
    sessionId: 'synth-sess-mcp-1',
    turnId: 'turn-1',
    event: 'session_start',
    cwd: '/tmp/synth-lighthouse-private',
    branch: 'feat-beacon-secret',
    at: 1_700_000_300_000,
  }, auth);
  assert.equal(ev.status, 200);

  // Hook payload cannot set update or question
  const badHookUpdate = await postEvent(app.origin, {
    source: 'claude',
    sessionId: 'synth-sess-mcp-1',
    turnId: 'turn-2',
    event: 'stop',
    cwd: '/tmp/synth-lighthouse-private',
    latestUpdate: 'Should be refused from hook',
  }, auth);
  assert.equal(badHookUpdate.status, 400);

  // Introduce and approve a synthetic Claude Code MCP agent and enable work
  const who = whoIsThis({ named: 'Claude Code', env: {} });
  const mcpClient = createServerClient({ dataDir: app.dataDir, startCommand: 'x', whoIsIt: () => who });
  await mcpClient.introduce();
  const [{ id: agentId }] = (await app.person(SERVER_API.items)).body.modules.agents.list;
  assert.equal((await app.person('/api/agents/approve', { id: agentId })).status, 200);
  assert.equal((await app.person('/api/work/settings', { isOn: true })).status, 200);

  // Agent writes project update via existing MCP update_work tool
  await mcpClient.updateWork({
    projects: [{
      id: 'synth-lighthouse',
      title: 'synth-lighthouse-private',
      doneLooksLike: 'Beacon tests pass and docs stay concise.',
      latestUpdate: 'Finished step one ingest checks.',
      state: 'running',
    }],
  });

  // Agent writes a question via existing MCP send_message tool
  await mcpClient.sendMessage({
    id: 'q-beacon-1',
    kind: 'question',
    title: 'Keep default timeout at 150 ms?',
    text: 'Hook timeout can stay at 150 ms or move to 200 ms.',
    project: 'synth-lighthouse-private',
    answers: ['Keep 150 ms', 'Use 200 ms'],
  });

  let snap = await app.snapshot();
  assert.equal(snap.projects.length, 1);
  assert.equal(snap.projects[0].latestUpdate?.via, 'mcp');
  assert.equal(snap.projects[0].latestUpdate?.tool, 'update_work');
  assert.equal(snap.projects[0].latestUpdate?.latestUpdate, 'Finished step one ingest checks.');
  assert.equal(snap.projects[0].latestUpdate?.doneLooksLike, 'Beacon tests pass and docs stay concise.');
  assert.equal(snap.projects[0].openQuestions?.length, 1);
  assert.equal(snap.projects[0].openQuestions[0].via, 'mcp');
  assert.equal(snap.projects[0].openQuestions[0].tool, 'send_message');
  assert.equal(snap.projects[0].openQuestions[0].title, 'Keep default timeout at 150 ms?');

  // Answering the message clears it from openQuestions
  const msgId = snap.projects[0].openQuestions[0].id;
  assert.equal((await app.person('/api/messages/answer', { id: msgId, answer: 'Keep 150 ms' })).status, 200);
  snap = await app.snapshot();
  assert.equal(snap.projects[0].openQuestions, undefined);

  // Private agent-events records are NOT reachable by another agent or cloud-facing MCP tools
  const agentSnap = await app.agent(SERVER_API.items);
  assert.deepEqual(agentSnap.body.modules['agent-events'], {});
  assert.equal(agentSnap.text.includes('synth-sess-mcp-1'), false);
  assert.equal(agentSnap.text.includes('feat-beacon-secret'), false);
  assert.equal(agentSnap.text.includes('/tmp/synth-lighthouse-private'), false);

  const otherAgent = connect(t, app.dataDir);
  for (const [tool, args] of [
    ['feed_overview', {}],
    ['list_items', { status: 'any' }],
    ['search_items', { query: 'synth-lighthouse-private' }],
    ['list_work', {}],
    ['get_replies', {}],
  ]) {
    const res = await otherAgent.call(tool, args);
    assert.equal(res.text.includes('synth-sess-mcp-1'), false, `${tool} leaked session id`);
    assert.equal(res.text.includes('feat-beacon-secret'), false, `${tool} leaked branch`);
    assert.equal(res.text.includes('/tmp/synth-lighthouse-private'), false, `${tool} leaked cwd`);
  }
});
