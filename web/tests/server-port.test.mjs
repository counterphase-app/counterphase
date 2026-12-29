/** Tests for automatic free-port selection, persistence in port.json, and reuse across restarts, open links and MCP. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { NOT_APPROVED } from '../server/agents/current.mjs';
import { stopRunningServer } from '../server/commands/running-server.mjs';
import { PORT_FILE, readSavedPort } from '../server/port-store.mjs';
import { startServer } from '../server/run-server.mjs';
import { approveByLink } from './approved-agent.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const CLI = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));

/** Hold a loopback TCP port open so Counterphase sees EADDRINUSE. */
async function occupyPort(t, port = 0) {
  const blocker = net.createServer();
  await new Promise((resolve, reject) => {
    blocker.once('error', reject);
    blocker.listen(port, '127.0.0.1', resolve);
  });
  const close = () => new Promise((resolve) => blocker.close(() => resolve()));
  let closed = false;
  const release = async () => {
    if (closed) return;
    closed = true;
    await close();
  };
  t.after(release);
  return { port: blocker.address().port, release };
}

test('port taken: startServer picks a free port, saves it, says so in one line, and reuses it after restart', async (t) => {
  const dataDir = await tempDir(t);
  const blocker = await occupyPort(t);
  const warnings = [];

  const first = await startServer({
    dataDir,
    defaultPort: blocker.port,
    refreshInBackground: false,
    onWarning: (msg) => warnings.push(msg),
    modules: [],
  });
  t.after(async () => { await first.close().catch(() => {}); });

  assert.equal(first.alreadyRunning, false);
  assert.notEqual(first.port, blocker.port);
  assert.equal(first.switchedFromPort, blocker.port);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].split('\n').length, 1);
  assert.match(warnings[0], new RegExp(`Port ${blocker.port} is in use, so Counterphase is at http://127\\.0\\.0\\.1:${first.port}/ from now on\\.`));
  assert.equal(await readSavedPort(dataDir), first.port);
  assert.equal(new URL(first.url).port, String(first.port));

  const chosen = first.port;
  await first.close();

  // Restart while the default port is STILL taken: reuses the saved port quietly.
  warnings.length = 0;
  const second = await startServer({
    dataDir,
    defaultPort: blocker.port,
    refreshInBackground: false,
    onWarning: (msg) => warnings.push(msg),
    modules: [],
  });
  t.after(async () => { await second.close().catch(() => {}); });
  assert.equal(second.port, chosen);
  assert.equal(second.switchedFromPort, undefined);
  assert.deepEqual(warnings, []);
  await second.close();

  // Even after the original default port is freed, restart STILL reuses the saved port.
  await blocker.release();
  const third = await startServer({
    dataDir,
    defaultPort: blocker.port,
    refreshInBackground: false,
    onWarning: (msg) => warnings.push(msg),
    modules: [],
  });
  t.after(async () => { await third.close().catch(() => {}); });
  assert.equal(third.port, chosen);
  assert.equal(third.switchedFromPort, undefined);
  assert.deepEqual(warnings, []);
  await third.close();
});

test('saved port also taken: picks a new free port, updates port.json, and reuses the new port', async (t) => {
  const dataDir = await tempDir(t);
  const blocker1 = await occupyPort(t);
  const first = await startServer({ dataDir, defaultPort: blocker1.port, refreshInBackground: false, modules: [] });
  const firstChosen = first.port;
  await first.close();

  // Now occupy the previously saved port too.
  const blocker2 = await occupyPort(t, firstChosen);
  const warnings = [];
  const second = await startServer({
    dataDir,
    defaultPort: blocker1.port,
    refreshInBackground: false,
    onWarning: (msg) => warnings.push(msg),
    modules: [],
  });
  t.after(async () => { await second.close().catch(() => {}); });

  assert.notEqual(second.port, blocker1.port);
  assert.notEqual(second.port, firstChosen);
  assert.equal(await readSavedPort(dataDir), second.port);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], new RegExp(`Port ${firstChosen} is in use, so Counterphase is at http://127\\.0\\.0\\.1:${second.port}/`));
  await second.close();
  await blocker2.release();
});

test('COUNTERPHASE_PORT=0 and explicit --port leave port.json untouched', async (t) => {
  const dataDir = await tempDir(t);
  const ephemeral = await startServer({ dataDir, defaultPort: 0, refreshInBackground: false, modules: [] });
  await ephemeral.close();
  assert.equal(await readSavedPort(dataDir), null);

  const explicit = await startServer({ dataDir, port: 0, defaultPort: 4187, refreshInBackground: false, modules: [] });
  await explicit.close();
  assert.equal(await readSavedPort(dataDir), null);
  await assert.rejects(() => fs.access(path.join(dataDir, PORT_FILE)));
});

test('non-standard default port (e.g. trial port) is saved so later restarts without COUNTERPHASE_PORT reuse it', async (t) => {
  const dataDir = await tempDir(t);
  // Find a free port to act as a trial default (like 4287).
  const probe = await occupyPort(t);
  const trialPort = probe.port;
  await probe.release();

  const first = await startServer({ dataDir, defaultPort: trialPort, refreshInBackground: false, modules: [] });
  t.after(async () => { await first.close().catch(() => {}); });
  assert.equal(first.port, trialPort);
  assert.equal(await readSavedPort(dataDir), trialPort);
  await first.close();

  // Restart with standard defaultPort (4187): reuses the saved trialPort.
  const second = await startServer({ dataDir, defaultPort: 4187, refreshInBackground: false, modules: [] });
  t.after(async () => { await second.close().catch(() => {}); });
  assert.equal(second.port, trialPort);
  await second.close();
});

test('open, tool and MCP all use the saved port when default port is taken and after restart', { skip: process.platform === 'win32' && 'uses process signals' }, async (t) => {
  const dataDir = await tempDir(t);
  const blocker = await occupyPort(t);
  const env = { ...process.env, COUNTERPHASE_DATA_DIR: dataDir, COUNTERPHASE_PORT: String(blocker.port) };

  const runCli = (args, input = '') => new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.stdin.end(input);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });

  const killIfRunning = async () => {
    try {
      await stopRunningServer(dataDir, { timeoutMs: 5000 });
    } catch {
      try {
        const { pid } = JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8'));
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
  };
  try {
    // 1. First open: default port is blocked -> picks free port, saves it, prints 1-line notice and link on new port.
    const firstOpen = await runCli(['open', '--no-open']);
    assert.equal(firstOpen.code, 0, firstOpen.stderr);
    const savedPort = await readSavedPort(dataDir);
    assert.ok(savedPort && savedPort !== blocker.port, `expected saved port != ${blocker.port}, got ${savedPort}`);
    assert.match(firstOpen.stdout, new RegExp(`^Port ${blocker.port} is in use, so Counterphase is at http://127\\.0\\.0\\.1:${savedPort}/ from now on\\.\n`, 'm'));
    const firstLink = /http:\/\/127\.0\.0\.1:(\d+)\/#cap=[\w-]+/.exec(firstOpen.stdout);
    assert.ok(firstLink, firstOpen.stdout);
    assert.equal(Number(firstLink[1]), savedPort);

    // 2. tool and MCP connect to the saved port automatically via running.json.
    const asAgent = ['--agent', 'Test agent'];
    const refused = await runCli(['tool', 'feed_overview', ...asAgent]);
    assert.deepEqual([refused.code, `${refused.stdout}${refused.stderr}`.trim()], [1, NOT_APPROVED]);
    await approveByLink(firstLink[0]);

    const toolBefore = await runCli(['tool', 'feed_overview', ...asAgent]);
    assert.equal(toolBefore.code, 0, toolBefore.stderr);
    assert.match(toolBefore.stdout, /Active items:/);

    const mcpInput = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'test', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'feed_overview', arguments: {} } },
    ].map((msg) => `${JSON.stringify(msg)}\n`).join('');
    const mcpBefore = spawnSync(process.execPath, [CLI, 'mcp', ...asAgent], { env, input: mcpInput, encoding: 'utf8' });
    assert.equal(mcpBefore.status, 0, mcpBefore.stderr);
    const mcpReplies = mcpBefore.stdout.trim().split('\n').map((line) => JSON.parse(line));
    assert.match(mcpReplies[1].result.content[0].text, /Active items:/);

    // 3. Stop the server completely, then restart with open --no-open -> reuses savedPort without warning.
    const stopped = await stopRunningServer(dataDir);
    assert.equal(stopped, true);

    const secondOpen = await runCli(['open', '--no-open']);
    assert.equal(secondOpen.code, 0, secondOpen.stderr);
    assert.doesNotMatch(secondOpen.stdout, /is in use/);
    const secondLink = /http:\/\/127\.0\.0\.1:(\d+)\/#cap=[\w-]+/.exec(secondOpen.stdout);
    assert.ok(secondLink, secondOpen.stdout);
    assert.equal(Number(secondLink[1]), savedPort, 'restarted server reuses saved port in open link');

    const mcpAfter = spawnSync(process.execPath, [CLI, 'mcp', ...asAgent], { env, input: mcpInput, encoding: 'utf8' });
    assert.equal(mcpAfter.status, 0, mcpAfter.stderr);
    const mcpRepliesAfter = mcpAfter.stdout.trim().split('\n').map((line) => JSON.parse(line));
    assert.match(mcpRepliesAfter[1].result.content[0].text, /Active items:/);
  } finally {
    await killIfRunning();
  }
});
