/** Tests that setup wrapper commands stay under a tight line budget by default, reveal detail only with --verbose, and SKILL.md files enforce quiet setup. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { stopRunningServer } from '../server/commands/running-server.mjs';
import { REPO_ONLY_SKIP, REPO_ROOT } from './repo-checkout.mjs';

const skip = REPO_ONLY_SKIP || (process.platform === 'win32' ? 'macOS and Linux only' : false);
const options = { skip };
const PACKAGING = path.join(REPO_ROOT, 'packaging');
const WRAPPER = path.join(PACKAGING, 'plugin', 'counterphase.sh');
const HOST_PLATFORM = `${process.platform}-${process.arch}`;

const lineCount = (text) => (text.trim() ? text.trimEnd().split('\n').length : 0);

test('quiet setup: wrapper commands stay within a small line budget and show full details only with --verbose', options, async (t) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-quiet-setup-')));
  const home = path.join(temp, 'home');
  const dataDir = path.join(home, 'Data');
  let site = null;
  t.after(async () => {
    await stopRunningServer(dataDir, { timeoutMs: 5000 }).catch(() => {});
    try {
      const { pid } = JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8'));
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already stopped.
    }
    if (site) {
      site.closeAllConnections();
      site.close();
    }
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  const { buildRelease } = await import(pathToFileURL(path.join(PACKAGING, 'build-release.mjs')).href);
  const keys = crypto.generateKeyPairSync('ed25519');
  const pubKey = path.join(temp, 'test.pub');
  await fs.writeFile(pubKey, keys.publicKey.export({ type: 'spki', format: 'pem' }));
  const relDir = path.join(temp, 'release');
  const fakeNode = Buffer.from(`#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
  await buildRelease({
    outDir: relDir,
    privateKey: keys.privateKey,
    version: '1.0.0',
    platforms: [HOST_PLATFORM],
    getRuntime: async () => ({ node: fakeNode, license: Buffer.from('test') }),
  });

  site = http.createServer(async (req, res) => {
    const bytes = await fs.readFile(path.join(relDir, path.basename(req.url))).catch(() => null);
    return bytes ? res.end(bytes) : res.writeHead(404).end();
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));

  await fs.mkdir(home, { recursive: true });
  const env = {
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: home,
    TMPDIR: temp,
    COUNTERPHASE_INSTALL_DIR: path.join(home, 'Program'),
    COUNTERPHASE_DATA_DIR: dataDir,
    COUNTERPHASE_PORT: '0',
  };
  const source = ['--test-source', `http://127.0.0.1:${site.address().port}/`, '--test-key', pubKey];

  const run = (args, input = '') => new Promise((resolve) => {
    const child = spawn('/bin/sh', [WRAPPER, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.stdin.end(input);
    child.once('close', (code) => resolve({ code, stdout, stderr, text: stdout + stderr }));
  });

  // 1. plan (quiet <= 3 lines at <= 72 chars; --verbose prints full detail)
  const planQuiet = await run(['plan', ...source]);
  assert.equal(planQuiet.code, 0, planQuiet.text);
  assert.ok(lineCount(planQuiet.text) <= 3, `plan should be <= 3 lines, got ${lineCount(planQuiet.text)}:\n${planQuiet.text}`);
  for (const line of planQuiet.text.trimEnd().split('\n')) {
    assert.ok(line.length <= 72, `plan line exceeds 72 chars (${line.length}): ${line}`);
  }
  assert.doesNotMatch(planQuiet.text, /Only for who asks|Goes to/);

  const planVerbose = await run(['plan', '--verbose', ...source]);
  assert.equal(planVerbose.code, 0, planVerbose.text);
  assert.ok(lineCount(planVerbose.text) > lineCount(planQuiet.text));
  assert.match(planVerbose.text, /Only for who asks/);
  assert.match(planVerbose.text, /Goes to/);

  // 2. install --yes (quiet <= 2 lines, no download/signature chatter)
  const installQuiet = await run(['install', '--yes', ...source]);
  assert.equal(installQuiet.code, 0, installQuiet.text);
  assert.ok(lineCount(installQuiet.text) <= 2, `install --yes should be <= 2 lines, got ${lineCount(installQuiet.text)}:\n${installQuiet.text}`);
  assert.doesNotMatch(installQuiet.text, /Downloading|signature and all files|Goes to/);

  // 3. open --no-open (quiet <= 2 lines)
  const openQuiet = await run(['open', '--no-open']);
  assert.equal(openQuiet.code, 0, openQuiet.text);
  assert.ok(lineCount(openQuiet.text) <= 2, `open --no-open should be <= 2 lines, got ${lineCount(openQuiet.text)}:\n${openQuiet.text}`);
  assert.match(openQuiet.stdout, /http:\/\/127\.0\.0\.1:\d+\/#cap=/);
  assert.doesNotMatch(openQuiet.text, /To stop it/);
  const openVerbose = await run(['open', '--no-open', '--verbose']);
  assert.match(openVerbose.stdout, /Counterphase is running at http:\/\/127\.0\.0\.1:\d+\/\. To stop it:\n  .* stop\n/);

  // 4. suggest status (quiet = 1 compact JSON line; --verbose = multi-line JSON)
  const suggestQuiet = await run(['suggest']);
  assert.equal(suggestQuiet.code, 0, suggestQuiet.text);
  assert.equal(lineCount(suggestQuiet.stdout), 1, `suggest should be 1 line, got:\n${suggestQuiet.stdout}`);
  assert.equal(JSON.parse(suggestQuiet.stdout).ok, true);

  const suggestVerbose = await run(['suggest', '--verbose']);
  assert.equal(suggestVerbose.code, 0, suggestVerbose.text);
  assert.ok(lineCount(suggestVerbose.stdout) > 5);
  assert.equal(JSON.parse(suggestVerbose.stdout).ok, true);

  // 5. status (quiet = 1 line; --verbose includes install folder)
  const statusQuiet = await run(['status']);
  assert.equal(statusQuiet.code, 0, statusQuiet.text);
  assert.equal(lineCount(statusQuiet.text), 1, `status should be 1 line, got:\n${statusQuiet.text}`);

  const statusVerbose = await run(['status', '--verbose']);
  assert.equal(statusVerbose.code, 0, statusVerbose.text);
  assert.ok(lineCount(statusVerbose.text) >= 2);
  assert.ok(statusVerbose.text.includes(env.COUNTERPHASE_INSTALL_DIR));

  // Total core setup run (plan + install --yes + open --no-open) stays <= 7 lines (<= 72 chars per prose line).
  const totalCore = lineCount(planQuiet.text) + lineCount(installQuiet.text) + lineCount(openQuiet.text);
  assert.ok(totalCore <= 7, `core setup run should be <= 7 lines, got ${totalCore}`);

  // Also test install --yes --verbose in a fresh home to verify verbose progress prints.
  const home2 = path.join(temp, 'home2');
  await fs.mkdir(home2, { recursive: true });
  const verboseInstall = await new Promise((resolve) => {
    const child = spawn('/bin/sh', [WRAPPER, 'install', '--yes', '--verbose', ...source], {
      env: { ...env, HOME: home2, COUNTERPHASE_INSTALL_DIR: path.join(home2, 'Program'), COUNTERPHASE_DATA_DIR: path.join(home2, 'Data') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let text = '';
    child.stdout.on('data', (d) => { text += d; });
    child.stderr.on('data', (d) => { text += d; });
    child.once('close', (code) => resolve({ code, text }));
  });
  assert.equal(verboseInstall.code, 0, verboseInstall.text);
  assert.match(verboseInstall.text, /Downloading Counterphase 1\.0\.0/);
  assert.ok(lineCount(verboseInstall.text) > 5);
});

test('quiet setup: all three SKILL.md files enforce quiet setup and follow wording rules', { skip: REPO_ONLY_SKIP }, async () => {
  const skillPaths = [
    path.join(REPO_ROOT, 'packaging', 'plugin', 'skills', 'counterphase', 'SKILL.md'),
    path.join(REPO_ROOT, 'legacy', 'mac-app', 'skills', 'counterphase', 'SKILL.md'),
    path.join(REPO_ROOT, 'web', 'skills', 'counterphase-web', 'SKILL.md'),
  ];
  for (const file of skillPaths) {
    const text = await fs.readFile(file, 'utf8');
    assert.match(text, /never search the person's files/i, `${file} should forbid searching files/notes`);
    assert.match(text, /never dump files/i, `${file} should forbid file dumps`);
    assert.doesNotMatch(text, /\bAI agent\b/i, `${file} must not say "AI agent"`);
    assert.doesNotMatch(text, /the company behind your agent/i, `${file} must not say "the company behind your agent"`);
  }
});
