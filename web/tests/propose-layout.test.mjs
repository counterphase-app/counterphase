import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import {
  launchProposalServer,
  openLocalUrl,
  parseCliArgs,
  readProposalInput,
} from '../propose-layout.mjs';
import {
  assertLoopbackHost,
  buildStagedProposalModule,
  createStaticServer,
  LOOPBACK_HOST,
  STAGED_PROPOSAL_PATH,
} from '../serve.mjs';
import { createDemoAdapter } from '../src/adapter/demoAdapter.js';
import { createSnapshotAdapter } from '../src/adapter/snapshotAdapter.js';
import { parseCounterphaseSnapshot } from '../src/adapter/snapshotImport.js';
import {
  CustomizationConfigError,
  DEFAULT_SECTION_IDS,
  MAX_CONFIG_BYTES,
  parseCustomizationConfig,
  serializeCustomizationConfig,
} from '../src/state/customization.js';
import {
  createStore,
  DEMO_SECTIONS_STORAGE_KEY,
  STAGED_PROPOSAL_SESSION_KEY,
} from '../src/state/store.js';
import { renderAppHtml } from '../src/ui/render.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(WEB_ROOT, 'propose-layout.mjs');
const EXAMPLE_CONFIG_PATH = path.join(WEB_ROOT, 'customization', 'example.json');
const STAGED_STUB_PATH = path.join(WEB_ROOT, 'src', 'state', 'stagedProposal.js');

const SYNTHETIC_PROPOSAL = Object.freeze({
  format: 'counterphase-web-config-1',
  version: 1,
  title: 'Morning reading calm',
  summary: 'Put Reading and Today up front in Graphite with design and coastal topics.',
  sections: ['reading', 'today', 'saved'],
  theme: 'graphite',
  interests: ['design', 'harbour'],
});

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

function createSpyStorage() {
  const map = new Map();
  let reads = 0;
  let writes = 0;
  return {
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    getItem(k) {
      reads += 1;
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      writes += 1;
      map.set(k, String(v));
    },
    removeItem(k) {
      writes += 1;
      map.delete(k);
    },
  };
}

function rawHttpRequest({ port, reqPath, method = 'GET', headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function parseStagedModulePayload(moduleSource) {
  const match = moduleSource.match(/^export const STAGED_PROPOSAL = Object\.freeze\((\{[\s\S]*\})\);\s*$/);
  assert.ok(match, `Unexpected staged module format: ${moduleSource}`);
  return JSON.parse(match[1]);
}

function runCliSubprocess(args, { stdinText = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: WEB_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
    if (stdinText !== null) {
      child.stdin.end(stdinText);
    } else {
      child.stdin.end();
    }
  });
}

test('CLI arg parser enforces strict options, rejects non-loopback host flags, and validates ports', () => {
  assert.deepEqual(parseCliArgs(['--file', 'example.json', '--port', '0', '--no-open']), {
    filePath: 'example.json',
    useStdin: false,
    port: 0,
    openBrowser: false,
    help: false,
  });

  assert.deepEqual(parseCliArgs(['--stdin', '-p', '4179']), {
    filePath: null,
    useStdin: true,
    port: 4179,
    openBrowser: true,
    help: false,
  });

  assert.deepEqual(parseCliArgs(['-'], { envPort: '4180' }), {
    filePath: null,
    useStdin: true,
    port: 4180,
    openBrowser: true,
    help: false,
  });

  assert.throws(() => parseCliArgs(['--file', 'a.json', '--stdin']), /not both/i);
  assert.throws(() => parseCliArgs(['--host', '0.0.0.0']), /Unknown argument/i);
  assert.throws(() => parseCliArgs(['--port', '70000']), /Invalid port/i);
  assert.throws(() => parseCliArgs(['--port', 'abc']), /Invalid port/i);
  assert.throws(() => parseCliArgs(['--file']), /requires an explicit JSON file path/i);
});

test('loopback enforcement refuses public hosts and openLocalUrl refuses non-loopback or query-bearing URLs', async () => {
  assert.equal(assertLoopbackHost('127.0.0.1'), '127.0.0.1');
  assert.equal(assertLoopbackHost('localhost'), 'localhost');
  assert.equal(assertLoopbackHost('::1'), '::1');
  assert.equal(assertLoopbackHost('[::1]'), '::1');

  assert.throws(() => assertLoopbackHost('0.0.0.0'), /non-loopback/i);
  assert.throws(() => assertLoopbackHost('::'), /non-loopback/i);
  assert.throws(() => assertLoopbackHost('192.168.1.20'), /non-loopback/i);
  assert.throws(() => assertLoopbackHost('example.org'), /non-loopback/i);

  assert.throws(() => openLocalUrl('https://example.org/'), /non-loopback/i);
  assert.throws(() => openLocalUrl('http://127.0.0.1:4173/?secret=1'), /non-loopback/i);

  // Verify openLocalUrl invokes platform opener with no shell
  const spawned = [];
  const fakeSpawn = (cmd, args, opts) => {
    spawned.push({ cmd, args, opts });
    const emitter = new EventEmitter();
    emitter.unref = () => {};
    queueMicrotask(() => emitter.emit('spawn'));
    return emitter;
  };
  const opened = await openLocalUrl('http://127.0.0.1:4173/', {
    platform: 'darwin',
    spawnFn: fakeSpawn,
  });
  assert.equal(opened.ok, true);
  assert.deepEqual(spawned[0].cmd, 'open');
  assert.deepEqual(spawned[0].args, ['http://127.0.0.1:4173/']);
  assert.equal(spawned[0].opts.shell, undefined);
});

test('readProposalInput reads explicit synthetic JSON files and stdin while enforcing MAX_CONFIG_BYTES', async () => {
  const fromFile = await readProposalInput({ filePath: EXAMPLE_CONFIG_PATH });
  assert.equal(fromFile.sourceLabel, 'example.json');
  assert.equal(parseCustomizationConfig(fromFile.rawText).theme, 'mocha');

  const stdinJson = JSON.stringify(SYNTHETIC_PROPOSAL);
  const fakeStdin = Readable.from([Buffer.from(stdinJson, 'utf8')]);
  fakeStdin.isTTY = false;
  const fromStdin = await readProposalInput({ useStdin: true, stdin: fakeStdin });
  assert.equal(fromStdin.sourceLabel, 'stdin');
  assert.equal(parseCustomizationConfig(fromStdin.rawText).theme, 'graphite');

  // Oversized stdin stream rejected before buffering arbitrary memory
  const hugeStdin = Readable.from([Buffer.alloc(MAX_CONFIG_BYTES + 64, 'a')]);
  hugeStdin.isTTY = false;
  await assert.rejects(
    () => readProposalInput({ useStdin: true, stdin: hugeStdin }),
    (err) => err instanceof CustomizationConfigError && err.code === 'config_too_large',
  );

  // Oversized file rejected before reading into memory
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-web-proposal-'));
  try {
    const bigFile = path.join(tmpDir, 'oversized.json');
    await fs.writeFile(bigFile, 'x'.repeat(MAX_CONFIG_BYTES + 64), 'utf8');
    await assert.rejects(
      () => readProposalInput({ filePath: bigFile }),
      (err) => err instanceof CustomizationConfigError && err.code === 'config_too_large',
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('static server serves only allowlisted web assets, blocks arbitrary files/traversal/Host rebinding, and preserves plain demo + offline CSP', async () => {
  const indexHtmlBefore = await fs.readFile(path.join(WEB_ROOT, 'index.html'), 'utf8');
  assert.match(indexHtmlBefore, /connect-src 'none'/);
  assert.match(indexHtmlBefore, /script-src 'self'/);

  const stubOnDiskBefore = await fs.readFile(STAGED_STUB_PATH, 'utf8');
  assert.match(stubOnDiskBefore, /export const STAGED_PROPOSAL = null;/);

  // Plain demo server without a staged proposal
  const plainServer = createStaticServer(WEB_ROOT);
  await new Promise((resolve) => plainServer.listen(0, LOOPBACK_HOST, resolve));
  const { port } = plainServer.address();
  try {
    const indexRes = await rawHttpRequest({ port, reqPath: '/' });
    assert.equal(indexRes.status, 200);
    assert.equal(indexRes.body, indexHtmlBefore);
    assert.equal(indexRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(indexRes.headers['cross-origin-resource-policy'], 'same-origin');

    const stubRes = await rawHttpRequest({ port, reqPath: STAGED_PROPOSAL_PATH });
    assert.equal(stubRes.status, 200);
    assert.match(stubRes.body, /export const STAGED_PROPOSAL = null;/);

    // Non-web assets and server/CLI/test files MUST NOT be served
    for (const blockedPath of [
      '/serve.mjs',
      '/propose-layout.mjs',
      '/README.md',
      '/tests/client.test.mjs',
      '/tests/propose-layout.test.mjs',
      '/customization/unknown.json',
    ]) {
      const res = await rawHttpRequest({ port, reqPath: blockedPath });
      assert.equal(res.status, 404, `Expected 404 for ${blockedPath}`);
    }

    // Traversal, encoded traversal, dotfiles, and non-GET methods are refused
    for (const forbiddenPath of [
      '/../PROJECT.md',
      '/%2e%2e/PROJECT.md',
      '/src/../serve.mjs',
      '/src/..%2fserve.mjs',
      '/.env',
    ]) {
      const res = await rawHttpRequest({ port, reqPath: forbiddenPath });
      assert.ok(res.status === 403 || res.status === 404, `Expected 403/404 for ${forbiddenPath}, got ${res.status}`);
    }

    const postRes = await rawHttpRequest({ port, reqPath: '/', method: 'POST' });
    assert.equal(postRes.status, 405);

    // Non-loopback Host header (DNS rebinding) rejected
    const rebindRes = await rawHttpRequest({
      port,
      reqPath: '/',
      headers: { Host: 'evil.example.org' },
    });
    assert.equal(rebindRes.status, 403);
  } finally {
    await new Promise((resolve) => plainServer.close(resolve));
  }

  // Symlink inside web/src pointing outside rootDir MUST be rejected with 403
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-web-symlink-'));
  const fakeRoot = path.join(tmpBase, 'web');
  const outsideSecret = path.join(tmpBase, 'outside-secret.js');
  try {
    await fs.mkdir(path.join(fakeRoot, 'src'), { recursive: true });
    await fs.writeFile(outsideSecret, 'export const secret = "must-not-serve";\n', 'utf8');
    await fs.symlink(outsideSecret, path.join(fakeRoot, 'src', 'escape.js'));

    const symServer = createStaticServer(fakeRoot);
    await new Promise((resolve) => symServer.listen(0, LOOPBACK_HOST, resolve));
    try {
      const symRes = await rawHttpRequest({
        port: symServer.address().port,
        reqPath: '/src/escape.js',
      });
      assert.equal(symRes.status, 403);
      assert.doesNotMatch(symRes.body, /must-not-serve/);
    } finally {
      await new Promise((resolve) => symServer.close(resolve));
    }
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('launchProposalServer keeps validated proposal strictly in memory, emits clean loopback URL, never exposes source file over HTTP, and escapes script payloads', async () => {
  const stubOnDiskBefore = await fs.readFile(STAGED_STUB_PATH, 'utf8');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-web-proposal-'));
  const privateProposalPath = path.join(tmpDir, 'synthetic-reading.json');
  const xssProposal = {
    ...SYNTHETIC_PROPOSAL,
    title: 'Calm </script><script>alert(1)</script>',
    summary: 'Line <img src=x onerror=alert(1)>',
  };
  await fs.writeFile(privateProposalPath, JSON.stringify(xssProposal, null, 2), 'utf8');

  const input = await readProposalInput({ filePath: privateProposalPath });
  const running = await launchProposalServer({
    rawText: input.rawText,
    sourceLabel: input.sourceLabel,
    port: 0,
    rootDir: WEB_ROOT,
  });

  try {
    // URL is strictly loopback with zero personal data or query/hash content
    assert.match(running.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.equal(running.url.includes('?'), false);
    assert.equal(running.url.includes('#'), false);
    assert.equal(running.url.includes(tmpDir), false);

    // Disk file was NEVER modified
    const stubOnDiskAfter = await fs.readFile(STAGED_STUB_PATH, 'utf8');
    assert.equal(stubOnDiskAfter, stubOnDiskBefore);

    // Normal offline CSP in index.html is unchanged
    const indexRes = await rawHttpRequest({ port: running.port, reqPath: '/' });
    assert.equal(indexRes.status, 200);
    assert.match(indexRes.body, /connect-src 'none'/);
    assert.match(indexRes.body, /script-src 'self'/);

    // Staged proposal module is served in memory with Cache-Control: no-store and safe escaping
    const propRes = await rawHttpRequest({ port: running.port, reqPath: STAGED_PROPOSAL_PATH });
    assert.equal(propRes.status, 200);
    assert.equal(propRes.headers['cache-control'], 'no-store');
    assert.doesNotMatch(propRes.body, /<\/script>/i);
    assert.equal(propRes.body.includes(tmpDir), false);

    const payload = parseStagedModulePayload(propRes.body);
    assert.equal(payload.fileName, 'synthetic-reading.json');
    assert.ok(payload.id && payload.id.length >= 16);
    const reparsed = parseCustomizationConfig(payload.rawJson);
    assert.deepEqual(reparsed.sections, ['reading', 'today', 'saved']);
    assert.equal(reparsed.theme, 'graphite');
    assert.deepEqual(reparsed.interests, ['design', 'harbour']);

    // Cross-site requests to staged proposal module are blocked
    const crossSiteRes = await rawHttpRequest({
      port: running.port,
      reqPath: STAGED_PROPOSAL_PATH,
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(crossSiteRes.status, 403);

    // Top-level cross-site navigation to '/' still works when user clicks a local link
    const navRes = await rawHttpRequest({
      port: running.port,
      reqPath: '/',
      headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' },
    });
    assert.equal(navRes.status, 200);

    // Source proposal file itself is NEVER accessible via HTTP
    const directFileRes = await rawHttpRequest({
      port: running.port,
      reqPath: '/synthetic-reading.json',
    });
    assert.equal(directFileRes.status, 404);
  } finally {
    await running.close();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('staged proposal opens existing review diff with Apply/Cancel, never auto-applies, supports Cancel/Apply/Undo, and preserves snapshot isolation', async () => {
  const itemStorage = createMemoryStorage();
  const themeStorage = createSpyStorage();
  const interestStorage = createSpyStorage();
  const customizationStorage = createSpyStorage();
  const proposalSessionStorage = createSpyStorage();

  const staged = buildStagedProposalModule({
    rawJson: serializeCustomizationConfig(parseCustomizationConfig(JSON.stringify(SYNTHETIC_PROPOSAL))),
    fileName: 'stdin',
  });
  const payload = parseStagedModulePayload(staged.moduleSource);

  const store = createStore(createDemoAdapter({ storage: itemStorage }), {
    themeStorage,
    interestStorage,
    customizationStorage,
    proposalSessionStorage,
  });
  await store.init();

  // Opening the local URL with a staged proposal opens the review modal WITHOUT applying anything
  const opened = store.openStagedProposal(payload);
  assert.equal(opened.ok, true);
  assert.equal(opened.diff.hasChanges, true);

  let state = store.getState();
  assert.equal(state.customizationOpen, true);
  assert.equal(state.customizationReview?.fromProposal, true);
  assert.equal(state.customizationReview?.fileName, 'stdin');
  assert.deepEqual(state.visibleSectionIds, [...DEFAULT_SECTION_IDS]);
  assert.equal(state.theme, 'computer');
  assert.deepEqual(state.interests, []);
  assert.equal(themeStorage.writes, 0);
  assert.equal(interestStorage.writes, 0);
  assert.equal(customizationStorage.writes, 0);

  // Rendered review modal opens directly on clear diff + Apply/Cancel with JSON collapsed under Advanced
  const reviewHtml = renderAppHtml(state);
  assert.match(reviewHtml, /Review layout proposal/);
  assert.match(reviewHtml, /Morning reading calm/);
  assert.match(reviewHtml, /Local proposal/);
  assert.match(reviewHtml, /Same as this device → Harbour/);
  assert.match(reviewHtml, /data-action="apply-customization"/);
  assert.match(reviewHtml, /data-action="clear-customization-review"/);
  assert.match(reviewHtml, /<details id="customization-advanced" class="customization-advanced"\s*>/);
  assert.doesNotMatch(reviewHtml, /<details id="customization-advanced" class="customization-advanced" open>/);
  assert.ok(
    reviewHtml.indexOf('customization-review') < reviewHtml.indexOf('customization-advanced'),
    'Proposal diff must render before collapsed Advanced JSON',
  );

  // Clicking Cancel closes the modal and leaves demo settings & localStorage completely untouched
  store.clearCustomizationReview();
  state = store.getState();
  assert.equal(state.customizationOpen, false);
  assert.equal(state.customizationReview, null);
  assert.deepEqual(state.visibleSectionIds, [...DEFAULT_SECTION_IDS]);
  assert.equal(state.theme, 'computer');
  assert.deepEqual(state.interests, []);
  assert.equal(customizationStorage.writes, 0);
  assert.equal(themeStorage.writes, 0);
  assert.equal(interestStorage.writes, 0);

  // Reloading in the same tab session does not re-pop the already-cancelled proposal
  const reopenedSameSession = store.openStagedProposal(payload);
  assert.equal(reopenedSameSession.ok, false);
  assert.equal(reopenedSameSession.reason, 'already_handled');
  assert.equal(store.getState().customizationOpen, false);
  assert.ok(proposalSessionStorage.getItem(STAGED_PROPOSAL_SESSION_KEY)?.includes(payload.id));

  // In a fresh tab session, clicking Apply applies the diff, persists locally, and supports Undo
  const freshSession = createMemoryStorage();
  const store2 = createStore(createDemoAdapter({ storage: itemStorage }), {
    themeStorage,
    interestStorage,
    customizationStorage,
    proposalSessionStorage: freshSession,
  });
  await store2.init();
  assert.equal(store2.openStagedProposal(payload).ok, true);
  assert.equal(store2.applyCustomization().ok, true);

  state = store2.getState();
  assert.equal(state.customizationOpen, false);
  assert.deepEqual(state.visibleSectionIds, ['reading', 'today', 'saved']);
  assert.equal(state.theme, 'graphite');
  assert.deepEqual(state.interests, ['design', 'harbour']);
  assert.ok(customizationStorage.getItem(DEMO_SECTIONS_STORAGE_KEY));

  // Same tab reload after Apply does not re-pop the handled proposal
  assert.equal(store2.openStagedProposal(payload).reason, 'already_handled');

  // Undo restores defaults cleanly
  assert.equal(store2.undoCustomization(), true);
  assert.deepEqual(store2.getState().visibleSectionIds, [...DEFAULT_SECTION_IDS]);
  assert.equal(store2.getState().theme, 'computer');
  assert.deepEqual(store2.getState().interests, []);

  // Snapshot isolation: snapshot mode refuses staged proposals and touches zero storage
  const snapSessionSpy = createSpyStorage();
  const snapThemeSpy = createSpyStorage();
  const snapCustomSpy = createSpyStorage();
  const parsedSnap = parseCounterphaseSnapshot(
    JSON.stringify({
      format: 'counterphase-snapshot-1',
      schema: 1,
      exportedAt: 1796370000000,
      source: 'Synthetic Mac',
      brief: { composed: 1796370000000, device: 'mac-1', greeting: 'Good morning, Alex', mail: [] },
    }),
    { fileName: 'synthetic-snap.json' },
  );
  const snapStore = createStore(createSnapshotAdapter(parsedSnap), {
    themeStorage: snapThemeSpy,
    interestStorage: createSpyStorage(),
    customizationStorage: snapCustomSpy,
    proposalSessionStorage: snapSessionSpy,
  });
  await snapStore.init();

  const snapAttempt = snapStore.openStagedProposal(payload);
  assert.equal(snapAttempt.ok, false);
  assert.equal(snapAttempt.reason, 'read_only');
  assert.equal(snapStore.getState().customizationOpen, false);
  assert.equal(snapThemeSpy.writes, 0);
  assert.equal(snapCustomSpy.writes, 0);
  assert.equal(snapSessionSpy.writes, 0);
  assert.equal(snapSessionSpy.reads, 0);
});

test('CLI subprocess rejects invalid proposals before starting and serves valid stdin/file proposals cleanly until SIGTERM', async () => {
  // Invalid payload via stdin exits non-zero immediately
  const badRes = await runCliSubprocess(['--stdin', '--port', '0', '--no-open'], {
    stdinText: JSON.stringify({
      format: 'counterphase-web-config-1',
      version: 1,
      theme: 'mocha',
      customCss: 'body { display: none; }',
    }),
  });
  assert.equal(badRes.code, 1);
  assert.match(badRes.stderr, /Disallowed field/i);

  // Missing file exits non-zero
  const missingRes = await runCliSubprocess(['--file', 'does-not-exist.json', '--port', '0', '--no-open']);
  assert.equal(missingRes.code, 1);
  assert.match(missingRes.stderr, /Could not find proposal file/i);

  // Valid piped stdin launches loopback server, prints clean URL, serves in-memory proposal, and exits cleanly on SIGTERM
  const child = spawn(process.execPath, [CLI_PATH, '--stdin', '--port', '0', '--no-open'], {
    cwd: WEB_ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  try {
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for CLI URL. stdout=${stdout} stderr=${stderr}`)), 5000);
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
        const match = stdout.match(/URL:\s+(http:\/\/127\.0\.0\.1:\d+\/)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`CLI exited early with code ${code}: ${stderr}`));
      });
      child.stdin.end(JSON.stringify(SYNTHETIC_PROPOSAL));
    });

    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const propRes = await fetch(`${url.slice(0, -1)}${STAGED_PROPOSAL_PATH}`);
    assert.equal(propRes.status, 200);
    const body = await propRes.text();
    const payload = parseStagedModulePayload(body);
    assert.equal(payload.fileName, 'stdin');
    assert.equal(parseCustomizationConfig(payload.rawJson).title, 'Morning reading calm');
  } finally {
    const exitPromise = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await exitPromise;
  }

  // Valid explicit --file launches loopback server, prints clean URL, and serves example.json in memory
  const fileChild = spawn(
    process.execPath,
    [CLI_PATH, '--file', EXAMPLE_CONFIG_PATH, '--port', '0', '--no-open'],
    { cwd: WEB_ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let fileStdout = '';
  let fileStderr = '';
  try {
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for --file CLI URL. stdout=${fileStdout} stderr=${fileStderr}`)), 5000);
      fileChild.stdout.on('data', (chunk) => {
        fileStdout += chunk.toString('utf8');
        const match = fileStdout.match(/URL:\s+(http:\/\/127\.0\.0\.1:\d+\/)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      fileChild.stderr.on('data', (chunk) => {
        fileStderr += chunk.toString('utf8');
      });
      fileChild.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`--file CLI exited early with code ${code}: ${fileStderr}`));
      });
    });

    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const propRes = await fetch(`${url.slice(0, -1)}${STAGED_PROPOSAL_PATH}`);
    assert.equal(propRes.status, 200);
    const payload = parseStagedModulePayload(await propRes.text());
    assert.equal(payload.fileName, 'example.json');
    assert.equal(parseCustomizationConfig(payload.rawJson).theme, 'mocha');
  } finally {
    const exitPromise = new Promise((resolve) => fileChild.once('exit', resolve));
    fileChild.kill('SIGTERM');
    await exitPromise;
  }
});

test('Codex and Antigravity expose the same self-contained browser skill and valid example', async () => {
  const read = relative => fs.readFile(path.join(WEB_ROOT, relative), 'utf8');
  const codex = JSON.parse(await read('.codex-plugin/plugin.json'));
  const agy = JSON.parse(await read('.antigravity-plugin/plugin.json'));
  assert.equal(codex.name, 'counterphase-web');
  assert.equal(agy.name, codex.name);
  assert.equal(agy.version, codex.version);
  assert.equal(await read(agy.logo), await read(codex.interface.logo));
  const skill = await read(path.join(codex.skills, codex.name, 'SKILL.md'));
  assert.ok(skill.startsWith('---\nname: counterphase-web\n'));
  const example = skill.match(/node propose-layout\.mjs --stdin <<'JSON'\n(.+)\nJSON/);
  assert.ok(example);
  assert.deepEqual(parseCustomizationConfig(example[1]).sections, ['today', 'reading', 'mail']);
});
