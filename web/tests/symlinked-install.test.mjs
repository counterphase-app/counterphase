// Regression: installed plugins can live behind a symlink (for example macOS /tmp → /private/tmp).
// The CLIs used to compare the raw argv path with the real module path and exit 0 silently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeSymlinkedRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-symlink-'));
  const link = path.join(dir, 'counterphase-web');
  fs.symlinkSync(WEB_ROOT, link, 'dir');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return link;
}

function run(script, args, { input = '', env = {}, until, timeoutMs = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: os.tmpdir(),
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let stopped = false;
    let killTimer = null;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`timed out: stdout=${stdout} stderr=${stderr}`));
    }, timeoutMs);
    child.stdout.on('data', (c) => {
      stdout += c;
      if (!stopped && until && until.test(stdout)) {
        stopped = true;
        clearTimeout(timer);
        child.kill('SIGTERM');
        killTimer = setTimeout(() => child.kill('SIGKILL'), 15_000);
      }
    });
    child.stderr.on('data', (c) => (stderr += c));
    child.on('error', reject);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve({ code, signal, stdout, stderr });
    });
    child.stdin.end(input);
  });
}

test('propose-layout runs from a symlinked install path', async (t) => {
  const root = makeSymlinkedRoot(t);
  const bad = await run(path.join(root, 'propose-layout.mjs'), ['--stdin', '--port', '0', '--no-open'], {
    input: '{not json',
  });
  assert.equal(bad.code, 1, 'invalid input must fail loudly, not exit 0 silently');
  assert.notEqual(bad.stderr.trim(), '');

  const ok = await run(path.join(root, 'propose-layout.mjs'), ['--stdin', '--port', '0', '--no-open'], {
    input: JSON.stringify({ format: 'counterphase-web-config-1', version: 1, theme: 'mocha' }),
    until: /URL: http:\/\/127\.0\.0\.1:\d+\//,
  });
  assert.match(ok.stdout, /URL: http:\/\/127\.0\.0\.1:\d+\//);
});

test('counterphase runs from a symlinked install path', async (t) => {
  const root = makeSymlinkedRoot(t);
  const res = await run(path.join(root, 'counterphase.mjs'), ['serve', '--port', '0', '--no-open'], {
    env: { COUNTERPHASE_DATA_DIR: path.join(path.dirname(root), 'data') },
    until: /works once: http:\/\/127\.0\.0\.1:\d+\/#cap=/,
  });
  assert.match(res.stdout, /running at http:\/\/127\.0\.0\.1:\d+\//);
});

test('serve runs from a symlinked install path', async (t) => {
  const root = makeSymlinkedRoot(t);
  const res = await run(path.join(root, 'serve.mjs'), [], {
    env: { PORT: '0' },
    until: /running at http:\/\/127\.0\.0\.1:\d+\//,
  });
  assert.match(res.stdout, /running at http:\/\/127\.0\.0\.1:\d+\//);
});

test('live-reader runs from a symlinked install path', async (t) => {
  const root = makeSymlinkedRoot(t);
  const res = await run(path.join(root, 'live-reader.mjs'), ['--no-open'], {
    input: JSON.stringify({ format: 'wrong', port: 50000, token: 'SyntheticTokenNeverLogged' }),
  });
  assert.equal(res.code, 1, 'invalid connection details must fail loudly, not exit 0 silently');
  assert.equal(`${res.stdout}${res.stderr}`.includes('SyntheticTokenNeverLogged'), false);
});
