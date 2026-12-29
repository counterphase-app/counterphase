/** Update check server module, banner rendering, Settings row, session-start hook, and route guards. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';

import { MANIFEST_FORMAT, MANIFEST_NAME, openManifest, SIGNATURE_NAME, signManifest } from '../../packaging/plugin/lib/release.mjs';
import agents from '../server/modules/agents/index.mjs';
import { createUpdatesModule } from '../server/modules/updates/index.mjs';
import { createServerClient } from '../server/mcp/client.mjs';
import { collectStartLines } from '../server/commands/session-start.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { renderTopBarUpdateNotice, renderUpdateBanner } from '../src/frame/banners.js';
import { updatesSlice } from '../src/frame/updates.js';
import { CUSTOM_CONTROLS } from '../src/places/settings/customControls.js';
import { renderStart } from '../src/places/start/views.js';
import { RELEASE_STAGE, UPDATE_COMMAND, UPDATE_WORDS } from '../src/shared/updates.js';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** Local fake release server on 127.0.0.1 with an Ed25519 key pair. Never contacts any real server. */
async function startFakeReleaseServer(t, initial) {
  const dir = await tempDir(t);
  const keys = crypto.generateKeyPairSync('ed25519');
  const keyFile = path.join(dir, 'release.pub');
  await fs.writeFile(keyFile, keys.publicKey.export({ type: 'spki', format: 'pem' }));

  let state = { ...initial };
  let requests = 0;

  const server = http.createServer((req, res) => {
    requests += 1;
    if (state.offline) {
      res.destroy();
      return;
    }
    if (state.status) {
      res.writeHead(state.status).end();
      return;
    }
    const manifest = {
      format: MANIFEST_FORMAT,
      version: state.version,
      node: '24.24.0',
      platforms: {},
      ...(state.notes ? { notes: state.notes } : {}),
      ...(state.notesUrl ? { notesUrl: state.notesUrl } : {}),
    };
    const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    if (req.url === `/${MANIFEST_NAME}`) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(bytes);
      return;
    }
    if (req.url === `/${SIGNATURE_NAME}`) {
      const sig = state.badSignature
        ? Buffer.alloc(64, 7).toString('base64')
        : signManifest(bytes, keys.privateKey);
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`${sig}\n`);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());

  return {
    sourceUrl: `http://127.0.0.1:${port}/`,
    keyFile,
    get requests() {
      return requests;
    },
    resetRequests() {
      requests = 0;
    },
    set(patch) {
      state = { ...state, ...patch };
    },
  };
}

test('newer signed version shows quiet top-bar notice with signed notes, exact install command, and Copy', async (t) => {
  const fake = await startFakeReleaseServer(t, {
    version: '0.2.0',
    notes: 'Faster Mail startup and compressed daily backups.',
    notesUrl: 'https://counterphase.app/releases/0.2.0',
  });
  const installCmd = '"/Users/alex/Library/Application Support/Counterphase Program/bin/counterphase" update';
  const app = await openReaders(t, {
    accounts: [],
    modules: [createUpdatesModule({ currentVersion: '0.1.0', testSource: fake.sourceUrl, testKey: fake.keyFile, command: installCmd, autoStart: false })],
  });

  const check = await app.person('/api/updates/check', {});
  assert.equal(check.status, 200);
  assert.equal(check.body.outcome, 'available');
  assert.equal(check.body.checking, false);
  assert.equal(check.body.applicable, true);
  assert.equal(check.body.availableVersion, '0.2.0');
  assert.equal(check.body.notes, 'Faster Mail startup and compressed daily backups.');
  assert.equal(check.body.notesUrl, 'https://counterphase.app/releases/0.2.0');
  assert.equal(check.body.command, installCmd);
  assert.equal(check.body.showBanner, true);
  assert.ok(Number.isFinite(check.body.lastCheckedAt));

  // Snapshot carries updates for the person, and hides them from agents.
  const personSnap = (await app.person(SERVER_API.items)).body;
  assert.equal(personSnap.modules.updates.showBanner, true);
  assert.equal(personSnap.modules.updates.availableVersion, '0.2.0');
  assert.equal(personSnap.modules.updates.notes, 'Faster Mail startup and compressed daily backups.');
  assert.equal(personSnap.modules.updates.command, installCmd);
  const agentSnap = (await app.agent(SERVER_API.items)).body;
  assert.deepEqual(agentSnap.modules.updates, {});

  // Closed top-bar notice: quiet pill button only.
  const pillHtml = renderTopBarUpdateNotice({ server: { updates: personSnap.modules.updates }, updates: { showCommand: false, copied: false } });
  assert.match(pillHtml, /Update 0\.2\.0/);
  assert.match(pillHtml, /data-action="update-show-command"/);
  assert.ok(!pillHtml.includes('data-action="update-copy"'));

  // One click opens popover with version, What's new text + link, How to update exact command + Copy, and Later.
  const popHtml = renderUpdateBanner({ server: { updates: personSnap.modules.updates }, updates: { showCommand: true, copied: false } });
  assert.match(popHtml, /Counterphase 0\.2\.0 is available/);
  assert.match(popHtml, /What’s new/);
  assert.match(popHtml, /Faster Mail startup and compressed daily backups\./);
  assert.match(popHtml, /How to update/);
  assert.ok(popHtml.includes(installCmd.replaceAll('"', '&quot;')));
  assert.match(popHtml, /data-action="update-copy"/);
  assert.match(popHtml, /data-action="update-later"/);
  assert.match(popHtml, /never updates itself automatically/);

  // Tampering with signed notes fails verification before reading anything.
  const keys = crypto.generateKeyPairSync('ed25519');
  const original = Buffer.from(JSON.stringify({ format: MANIFEST_FORMAT, version: '0.2.0', node: '24.24.0', notes: 'Original', platforms: {} }));
  const sig = signManifest(original, keys.privateKey);
  const tampered = Buffer.from(JSON.stringify({ format: MANIFEST_FORMAT, version: '0.2.0', node: '24.24.0', notes: 'Tampered!', platforms: {} }));
  assert.throws(() => openManifest(tampered, sig, [keys.publicKey]), (err) => err.code === 'bad_signature');

  // Settings -> General row shows version with Early beta mark, Check for updates button, notes, exact command, and last-checked time.
  const aboutHtml = CUSTOM_CONTROLS.about({ server: { updates: personSnap.modules.updates }, updates: { checking: false, copied: false } });
  assert.match(aboutHtml, /Version 0\.1\.0/);
  assert.match(aboutHtml, new RegExp(`<span class="stage-mark">${RELEASE_STAGE}</span>`));
  assert.match(aboutHtml, /Faster Mail startup and compressed daily backups\./);
  assert.ok(aboutHtml.includes(installCmd.replaceAll('"', '&quot;')));
  assert.match(aboutHtml, /Check for updates/);
  assert.match(aboutHtml, /Last checked/);
});

test('same version shows nothing and leaves out What’s new when manifest has no notes', async (t) => {
  const fake = await startFakeReleaseServer(t, { version: '0.1.0' });
  const app = await openReaders(t, {
    accounts: [],
    modules: [createUpdatesModule({ currentVersion: '0.1.0', testSource: fake.sourceUrl, testKey: fake.keyFile, autoStart: false })],
  });

  const check = await app.person('/api/updates/check', {});
  assert.equal(check.status, 200);
  assert.equal(check.body.outcome, 'up_to_date');
  assert.equal(check.body.availableVersion, null);
  assert.equal(check.body.showBanner, false);
  assert.equal(renderUpdateBanner({ server: { updates: check.body }, updates: {} }), '');

  // Newer version without notesUrl omits the What's new link.
  fake.set({ version: '0.2.0' });
  const next = await app.person('/api/updates/check', {});
  assert.equal(next.body.showBanner, true);
  assert.equal(next.body.notesUrl, null);
  const html = renderUpdateBanner({ server: { updates: next.body }, updates: {} });
  assert.ok(!html.includes(UPDATE_WORDS.whatsNew));
});

test('bad signature shows nothing and logs a warning', async (t) => {
  const fake = await startFakeReleaseServer(t, { version: '0.9.0', badSignature: true });
  const app = await openReaders(t, {
    accounts: [],
    modules: [createUpdatesModule({ currentVersion: '0.1.0', testSource: fake.sourceUrl, testKey: fake.keyFile, autoStart: false })],
  });

  const check = await app.person('/api/updates/check', {});
  assert.equal(check.status, 200);
  assert.equal(check.body.outcome, 'bad_signature');
  assert.equal(check.body.availableVersion, null);
  assert.equal(check.body.showBanner, false);
  assert.ok(app.warnings.includes(UPDATE_WORDS.badSignatureWarning), `Expected warning to be logged, got: ${JSON.stringify(app.warnings)}`);
});

test('offline or unreachable release server stays quiet and shows nothing', async (t) => {
  const fake = await startFakeReleaseServer(t, { version: '0.2.0', offline: true });
  const app = await openReaders(t, {
    accounts: [],
    modules: [createUpdatesModule({ currentVersion: '0.1.0', testSource: fake.sourceUrl, testKey: fake.keyFile, timeoutMs: 1000, autoStart: false })],
  });

  const check = await app.person('/api/updates/check', {});
  assert.equal(check.status, 200);
  assert.equal(check.body.outcome, 'offline');
  assert.equal(check.body.availableVersion, null);
  assert.equal(check.body.showBanner, false);
  assert.deepEqual(app.warnings, []);
});

test('6-hour throttle limits automatic checks and off switch disables them', async (t) => {
  const fake = await startFakeReleaseServer(t, { version: '0.2.0' });
  let clock = 1_765_800_000_000;
  const dataDir = await tempDir(t);

  // First start: checks automatically.
  const first = await openReaders(t, {
    dataDir,
    accounts: [],
    modules: [createUpdatesModule({ currentVersion: '0.1.0', testSource: fake.sourceUrl, testKey: fake.keyFile, now: () => clock })],
  });
  let firstStatus;
  for (let i = 0; i < 500; i += 1) {
    firstStatus = (await first.person('/api/updates/status')).body;
    if (firstStatus.availableVersion === '0.2.0') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(fake.requests >= 2, 'Expected initial check at startup');
  assert.equal(firstStatus.availableVersion, '0.2.0');
  await first.close();

  // Restart 2 hours later: throttled (no network request).
  fake.resetRequests();
  clock += 2 * HOUR_MS;
  const second = await openReaders(t, {
    dataDir,
    accounts: [],
    modules: [createUpdatesModule({ currentVersion: '0.1.0', testSource: fake.sourceUrl, testKey: fake.keyFile, now: () => clock })],
  });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(fake.requests, 0, 'Automatic check within 6 hours must be throttled');

  // Switch off automatic checks and advance 8 hours: still no automatic check on restart.
  const off = await second.person('/api/updates/settings', { enabled: false, intervalHours: 12 });
  assert.equal(off.status, 200);
  assert.equal(off.body.enabled, false);
  assert.equal(off.body.intervalHours, 12);
  await second.close();

  clock += 8 * HOUR_MS;
  const third = await openReaders(t, {
    dataDir,
    accounts: [],
    modules: [createUpdatesModule({ currentVersion: '0.1.0', testSource: fake.sourceUrl, testKey: fake.keyFile, now: () => clock })],
  });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(fake.requests, 0, 'Off switch must stop automatic checks');

  // Re-enable and restart after interval: automatic check runs again.
  await third.person('/api/updates/settings', { enabled: true, intervalHours: 6 });
  await third.close();
  clock += 6 * HOUR_MS;
  const fourth = await openReaders(t, {
    dataDir,
    accounts: [],
    modules: [createUpdatesModule({ currentVersion: '0.1.0', testSource: fake.sourceUrl, testKey: fake.keyFile, now: () => clock })],
  });
  for (let i = 0; i < 60 && fake.requests < 2; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.ok(fake.requests >= 2, 'Automatic check should run once interval has elapsed');
  await fourth.close();
});

test('Later hides notice until a newer version arrives', async (t) => {
  const fake = await startFakeReleaseServer(t, { version: '0.2.0' });
  let clock = 1_765_800_000_000;
  const app = await openReaders(t, {
    accounts: [],
    modules: [createUpdatesModule({ currentVersion: '0.1.0', testSource: fake.sourceUrl, testKey: fake.keyFile, now: () => clock, autoStart: false })],
  });

  await app.person('/api/updates/check', {});
  assert.equal((await app.person('/api/updates/status')).body.showBanner, true);

  // Press Later -> hidden immediately and stays hidden even weeks later for the same version.
  const later = await app.person('/api/updates/later', {});
  assert.equal(later.status, 200);
  assert.equal(later.body.dismissed, true);
  assert.equal(later.body.showBanner, false);

  clock += 30 * DAY_MS;
  assert.equal((await app.person('/api/updates/status')).body.showBanner, false);

  // When a newer version (0.3.0) arrives -> shown immediately.
  fake.set({ version: '0.3.0' });
  const newer = await app.person('/api/updates/check', {});
  assert.equal(newer.body.availableVersion, '0.3.0');
  assert.equal(newer.body.dismissed, false);
  assert.equal(newer.body.showBanner, true);
});

test('plugin or source copy reports not applicable and never contacts any server', async (t) => {
  const fake = await startFakeReleaseServer(t, { version: '0.9.0' });
  const app = await openReaders(t, {
    accounts: [],
    modules: [createUpdatesModule({ currentVersion: null, testSource: fake.sourceUrl, testKey: fake.keyFile })],
  });

  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fake.requests, 0);

  const status = await app.person('/api/updates/status');
  assert.equal(status.status, 200);
  assert.equal(status.body.applicable, false);
  assert.equal(status.body.showBanner, false);

  const check = await app.person('/api/updates/check', {});
  assert.equal(check.status, 200);
  assert.equal(check.body.applicable, false);
  assert.equal(check.body.outcome, 'not_applicable');
  assert.equal(fake.requests, 0);

  const aboutHtml = CUSTOM_CONTROLS.about({ server: { updates: status.body }, updates: {} });
  assert.match(aboutHtml, /Updates are managed outside Counterphase/);
  assert.ok(!aboutHtml.includes('data-action="update-check"'));
});

test('person-only update routes are guarded against agents', async (t) => {
  const fake = await startFakeReleaseServer(t, { version: '0.2.0' });
  const app = await openReaders(t, {
    accounts: [],
    modules: [createUpdatesModule({ currentVersion: '0.1.0', testSource: fake.sourceUrl, testKey: fake.keyFile, autoStart: false })],
  });

  for (const [pathname, body] of [
    ['/api/updates/status', undefined],
    ['/api/updates/check', {}],
    ['/api/updates/later', {}],
    ['/api/updates/settings', { enabled: false }],
  ]) {
    const res = await app.agent(pathname, body);
    assert.equal(res.status, 403, `Expected 403 for agent on ${pathname}, got ${res.status}`);
  }
});

test('session-start mentions a new version once for an approved agent and then stays quiet', async (t) => {
  const fake = await startFakeReleaseServer(t, { version: '0.2.0' });
  const app = await openReaders(t, {
    accounts: [],
    modules: [agents, createUpdatesModule({ currentVersion: '0.1.0', testSource: fake.sourceUrl, testKey: fake.keyFile, autoStart: false })],
  });
  await app.person('/api/updates/check', {});

  const env = { ...process.env, COUNTERPHASE_DATA_DIR: app.dataDir, CLAUDE_PLUGIN_ROOT: '/tmp/plugin', CLAUDE_CONFIG_DIR: `${app.dataDir}/claude-cfg` };
  const { whoIsThis } = await import('../server/agents/programs.mjs');
  const who = whoIsThis({ named: 'claude', env });
  const client = createServerClient({ dataDir: app.dataDir, startCommand: '', whoIsIt: () => who });
  await client.introduce();
  const agentId = (await app.person(SERVER_API.items)).body.modules.agents.list[0].id;
  await app.person('/api/agents/approve', { id: agentId });

  const first = await collectStartLines({
    getMessages: async () => [],
    getWork: async () => [],
    getUpdates: () => client.startOfUpdates(),
    deadlineMs: 1000,
  });
  assert.equal(first.length, 1);
  assert.match(first[0], /0\.2\.0 is available/);
  assert.match(first[0], /counterphase update/);

  // Second call for the same version returns nothing.
  const second = await collectStartLines({
    getMessages: async () => [],
    getWork: async () => [],
    getUpdates: () => client.startOfUpdates(),
    deadlineMs: 1000,
  });
  assert.deepEqual(second, []);
});

test('updatesSlice works with boolean core.isServer and notifies after sync', async () => {
  const calls = [];
  let notified = 0;
  let applied = 0;
  const fakeSnapshot = { modules: { updates: { showBanner: false, dismissed: true, enabled: false } } };
  const core = {
    isServer: true,
    state: { server: { updates: { showBanner: true, dismissed: false, enabled: true } } },
    own: {
      activeAdapter: {
        callFeature: async (pathname, body) => {
          calls.push({ pathname, body });
          return { ok: true };
        },
        sync: async (opts) => {
          calls.push({ sync: opts });
          return fakeSnapshot;
        },
      },
    },
    applyServerSnapshot(snap) {
      applied += 1;
      core.state.server.updates = snap.modules.updates;
    },
    notify() {
      notified += 1;
    },
    setToast() {},
  };

  const actions = updatesSlice(core);

  // Check for updates
  const checkRes = await actions.checkForUpdates();
  assert.deepEqual(checkRes, { ok: true });
  assert.equal(core.state.updates.checking, false);
  assert.equal(calls[0].pathname, '/api/updates/check');
  assert.equal(applied, 1);
  assert.ok(notified >= 3, 'checkForUpdates should notify on start, snapshot apply, and finish');

  // Dismiss Later must not throw and must notify after snapshot apply
  const beforeLaterNotifies = notified;
  const laterRes = await actions.dismissUpdateLater();
  assert.deepEqual(laterRes, { ok: true });
  assert.equal(calls.find((c) => c.pathname === '/api/updates/later')?.pathname, '/api/updates/later');
  assert.equal(core.state.server.updates.showBanner, false);
  assert.ok(notified >= beforeLaterNotifies + 2, 'dismissUpdateLater must notify after snapshot apply');

  // Settings change must not throw and must notify after snapshot apply
  const beforeSettingsNotifies = notified;
  const settingsRes = await actions.setUpdateSettings({ enabled: false });
  assert.deepEqual(settingsRes, { ok: true });
  assert.deepEqual(calls.find((c) => c.pathname === '/api/updates/settings')?.body, { enabled: false });
  assert.equal(notified, beforeSettingsNotifies + 1, 'setUpdateSettings must notify after snapshot apply');

  // Non-server mode returns null without calling adapter
  const demoCore = { ...core, isServer: false, state: {} };
  const demoActions = updatesSlice(demoCore);
  assert.equal(await demoActions.checkForUpdates(), null);
  assert.equal(await demoActions.dismissUpdateLater(), null);
  assert.equal(await demoActions.setUpdateSettings({ enabled: true }), null);
});

test('Early beta mark comes from one constant and appears in Settings About and Setup screen 1', () => {
  assert.equal(RELEASE_STAGE, 'Early beta');
  const aboutHtml = CUSTOM_CONTROLS.about({ server: { version: '0.1.0', updates: { applicable: false } }, updates: {} });
  assert.match(aboutHtml, /Version 0\.1\.0/);
  assert.match(aboutHtml, /<span class="stage-mark">Early beta<\/span>/);

  const screen1Html = renderStart({
    isServerMode: true,
    server: {},
    start: { isOpen: true, isReady: true, way: 'steps', step: 'welcome', hasLookedForAi: true, ai: null, topics: [], added: [] },
  });
  assert.match(screen1Html, /<span class="start-stage-mark">Early beta<\/span>/);

  const screen2Html = renderStart({
    isServerMode: true,
    server: {},
    start: { isOpen: true, isReady: true, way: 'steps', step: 'sources', hasLookedForAi: true, ai: null, topics: [], added: [] },
  });
  assert.ok(!screen2Html.includes('start-stage-mark'), 'Setup screen 2 should stay uncluttered without the stage mark');
});
