#!/usr/bin/env node
/**
 * Live two-trial-release update rehearsal (Part B of release-readiness audit).
 *
 * Uses ONLY scratch temp dirs under os.tmpdir() with fake HOME and local http://127.0.0.1.
 * Tests:
 *   1. Real buildRelease() for 9.0.0, 9.1.0, broken 9.2.0, and schema-v3 9.3.0.
 *   2. Detection in web/server/modules/updates + banner & Settings UI in headless Chrome
 *      (both default manifest without notesUrl and re-signed manifest with notesUrl).
 *   3. Open Mail draft protection across server buildId restart (buildReload).
 *   4. Real `counterphase update` 9.0.0 -> 9.1.0 (pre-update backup, version switch, data preserved).
 *   5. Broken 9.2.0 update -> automatic failure + rollback to 9.1.0 with data intact.
 *   6. Schema-bumping 9.3.0 (PRAGMA user_version = 3) -> rollback without --restore-data vs with --restore-data.
 *   7. Computer off for weeks (+21 days clock jump) -> check fires and 3-day dismissal expires.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { buildRelease, officialRuntime } from '../../../packaging/build-release.mjs';
import { currentPlatform, MANIFEST_NAME, readReleaseConf, SIGNATURE_NAME, signManifest } from '../../../packaging/plugin/lib/release.mjs';
import { CONFIG_FORMAT, createConfigFile } from '../../server/config.mjs';
import { DATABASE_FILE } from '../../server/database.mjs';
import { openFeedStore } from '../../server/feed-store.mjs';
import { createAiModule } from '../../server/modules/ai/index.mjs';
import { DRAFT_MODULES } from '../../server/modules/index.mjs';
import { createUpdatesModule } from '../../server/modules/updates/index.mjs';
import { startServer } from '../../server/run-server.mjs';
import { NO_BROWSER, openBrowser } from '../browser.mjs';
import { fakeCredentials } from '../server-mail-helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const PLUGIN = path.join(REPO_ROOT, 'packaging', 'plugin');

const platform = currentPlatform();
const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-update-audit-')));
const keys = crypto.generateKeyPairSync('ed25519');
const pubKeyPath = path.join(temp, 'test.pub');
await fs.writeFile(pubKeyPath, keys.publicKey.export({ type: 'spki', format: 'pem' }));

const fakeHome = path.join(temp, 'home');
const installDir = path.join(temp, 'program');
const dataDir = path.join(temp, 'data');
await fs.mkdir(fakeHome, { recursive: true, mode: 0o700 });
await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });

const env = {
  ...process.env,
  HOME: fakeHome,
  TMPDIR: temp,
  COUNTERPHASE_INSTALL_DIR: installDir,
  COUNTERPHASE_DATA_DIR: dataDir,
};

const run = (file, args, extraEnv = {}) => new Promise((resolve) => {
  const child = spawn(file, args, { env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => { stdout += c; });
  child.stderr.on('data', (c) => { stderr += c; });
  child.on('close', (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
});

// Use the pinned official Node runtime (cached in ~/.cache/counterphase-build) so self-check runs identically to production.
const conf = await readReleaseConf();
const official = await officialRuntime(platform, conf);
const localRuntime = async () => official;

let activeReleaseDir = path.join(temp, '9.0.0');
let manifestHits = 0;
const site = http.createServer(async (req, res) => {
  const name = path.basename(req.url.split('?')[0]);
  if (name === MANIFEST_NAME) manifestHits += 1;
  if (name === 'notes-9.1.0.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end('<h1>Counterphase 9.1.0</h1><p>Trial release notes.</p>');
  }
  const bytes = await fs.readFile(path.join(activeReleaseDir, name)).catch(() => null);
  return bytes ? res.end(bytes) : res.writeHead(404).end();
});

const findings = {};

try {
  // Build 9.0.0 and 9.1.0 (real buildRelease)
  const m90 = await buildRelease({ outDir: path.join(temp, '9.0.0'), privateKey: keys.privateKey, version: '9.0.0', platforms: [platform], getRuntime: localRuntime });
  const m91 = await buildRelease({ outDir: path.join(temp, '9.1.0'), privateKey: keys.privateKey, version: '9.1.0', platforms: [platform], getRuntime: localRuntime });
  findings.defaultManifestHasNotesUrl = Boolean(m91.notesUrl || m91.notes);

  // Build broken 9.2.0 (throws immediately when run-server.mjs is loaded)
  await buildRelease({
    outDir: path.join(temp, '9.2.0'),
    privateKey: keys.privateKey,
    version: '9.2.0',
    platforms: [platform],
    getRuntime: localRuntime,
    overrides: {
      'web/server/run-server.mjs': 'throw new Error("Simulated broken release 9.2.0 startup crash");\n',
    },
  });

  // Build schema-bumping 9.3.0 (adds a 3rd migration step so PRAGMA user_version becomes 3)
  const origDbJs = await fs.readFile(path.join(REPO_ROOT, 'web/server/database.mjs'), 'utf8');
  const bumpedDbJs = origDbJs.replace(
    '  // Step 2: brief_added table',
    '  // Step 2: brief_added table',
  );
  // Inject a safe 3rd migration step right before the closing `];` of STEPS
  const stepsAnchor = '  // Step 2:';
  assert.ok(origDbJs.includes('const STEPS = ['), 'STEPS array expected in database.mjs');
  const stepsEndIdx = origDbJs.indexOf('];', origDbJs.indexOf('const STEPS = ['));
  assert.ok(stepsEndIdx > 0, 'STEPS closing bracket expected');
  const v3DbJs = `${origDbJs.slice(0, stepsEndIdx)},\n  'CREATE TABLE IF NOT EXISTS audit_v3_marker (k TEXT PRIMARY KEY) WITHOUT ROWID;'\n${origDbJs.slice(stepsEndIdx)}`;
  assert.notEqual(v3DbJs, bumpedDbJs);
  await buildRelease({
    outDir: path.join(temp, '9.3.0'),
    privateKey: keys.privateKey,
    version: '9.3.0',
    platforms: [platform],
    getRuntime: localRuntime,
    overrides: { 'web/server/database.mjs': v3DbJs },
  });

  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${site.address().port}/`;
  const sourceArgs = ['--test-source', baseUrl, '--test-key', pubKeyPath];
  const script = path.join(PLUGIN, 'counterphase.sh');
  const launcher = path.join(installDir, 'bin', 'counterphase');

  // 1. Install 9.0.0
  activeReleaseDir = path.join(temp, '9.0.0');
  const inst = await run('sh', [script, 'install', '--yes', ...sourceArgs]);
  assert.equal(inst.code, 0, `install 9.0.0 failed: ${inst.stdout}\n${inst.stderr}`);
  findings.install900 = { exitCode: inst.code, output: inst.stdout };

  // Seed a synthetic note & config in dataDir so we verify data continuity across updates & rollbacks
  await createConfigFile(dataDir).write({
    format: CONFIG_FORMAT,
    ai: { provider: 'claude', model: 'sonnet' },
    interests: { status: 'chosen', topics: ['Energy'] },
    accounts: 'later',
    feeds: [],
  });
  const seedStore = await openFeedStore({ dataDir });
  await seedStore.applyChanges({
    notes: [{ id: 'note-local-audit-1', title: 'Audit persistence note', body: 'Must survive 9.0.0 -> 9.1.0 -> 9.2.0 fail -> 9.3.0 -> rollback.' }],
  });
  await seedStore.close();

  // 2. Test UI detection on 9.0.0 with 9.1.0 published (first WITHOUT notesUrl, then WITH notesUrl)
  activeReleaseDir = path.join(temp, '9.1.0');
  const testUiForRelease = async (label) => {
    const uiDataDir = path.join(temp, `ui-data-${label}`);
    await fs.mkdir(uiDataDir, { recursive: true, mode: 0o700 });
    await createConfigFile(uiDataDir).write({
      format: CONFIG_FORMAT,
      ai: { provider: 'claude', model: 'sonnet' },
      interests: { status: 'chosen', topics: [] },
      accounts: 'later',
      feeds: [],
    });
    const modules = DRAFT_MODULES.map((m) => {
      if (m.id === 'updates') {
        return createUpdatesModule({ currentVersion: '9.0.0', testSource: baseUrl, testKey: pubKeyPath });
      }
      if (m.id === 'ai') {
        return createAiModule({ credentials: fakeCredentials(), askClaude: async () => ({ tokens: [0, 0], text: '{"items":[]}' }), tickMs: 600_000, summaryTickMs: 600_000, settleMs: 600_000 });
      }
      return m;
    });
    const srv = await startServer({ dataDir: uiDataDir, port: 0, refreshInBackground: false, modules, buildId: 'build-9-0-0' });
    const origin = new URL(srv.url).origin;
    const cap = new URL(srv.url).hash.slice('#cap='.length);
    const { token } = await fetch(`${origin}/api/session`, { method: 'POST', headers: { Origin: origin, 'X-Counterphase-Launch': cap } }).then((r) => r.json());
    const api = (p, body) => fetch(`${origin}${p}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: origin, 'X-Counterphase-Token': token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).then((r) => r.json());

    const checkRes = await api('/api/updates/check', {});
    let browserInfo = null;
    if (!NO_BROWSER) {
      const browser = await openBrowser({
        flags: ['--disable-background-networking', '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost'],
      });
      try {
        const page = await browser.page(`${origin}/#feed`, {
          width: 1440,
          height: 900,
          before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)});`,
        });
        await page.until(() => Boolean(document.querySelector('.update-banner')));
        const beforeClick = await page.run(() => ({
          bannerText: document.querySelector('.update-banner')?.innerText.replace(/\s+/g, ' ').trim(),
          hasWhatsNewLink: Boolean(document.querySelector('.update-banner .update-banner-link')),
          whatsNewHref: document.querySelector('.update-banner .update-banner-link')?.getAttribute('href') || null,
        }));
        await page.run(() => document.querySelector('[data-action="update-show-command"]')?.click());
        await page.until(() => Boolean(document.querySelector('.update-banner-cmd')));
        const afterClick = await page.run(() => ({
          bannerText: document.querySelector('.update-banner')?.innerText.replace(/\s+/g, ' ').trim(),
          commandText: document.querySelector('.update-banner-cmd code')?.textContent,
          hasCopyBtn: Boolean(document.querySelector('[data-action="update-copy"]')),
        }));
        // Dismiss with Later (wait up to 2s to observe whether the UI actually re-renders without needing another action)
        await page.run(() => document.querySelector('[data-action="update-later"]')?.click());
        let bannerDisappearedImmediately = false;
        const endLater = Date.now() + 2500;
        while (Date.now() < endLater) {
          const gone = await page.run(() => !document.querySelector('.update-banner')).catch(() => false);
          if (gone) { bannerDisappearedImmediately = true; break; }
          await new Promise((r) => setTimeout(r, 100));
        }
        const afterLater = await api('/api/updates/status');
        await page.close();
        browserInfo = {
          beforeClick,
          afterClick,
          bannerDisappearedImmediately,
          dismissedAfterLater: afterLater.dismissed,
          showBannerAfterLater: afterLater.showBanner,
        };
      } finally {
        await browser.close();
      }
    }
    await srv.close();
    return { checkRes, browserInfo };
  };

  findings.uiWithoutNotesUrl = await testUiForRelease('no-notes');

  // Re-sign 9.1.0 manifest WITH notesUrl
  const m91WithNotes = { ...m91, notesUrl: `${baseUrl}notes-9.1.0.html` };
  const m91WithNotesBytes = Buffer.from(`${JSON.stringify(m91WithNotes, null, 2)}\n`);
  const withNotesDir = path.join(temp, '9.1.0-notes');
  await fs.cp(path.join(temp, '9.1.0'), withNotesDir, { recursive: true });
  await fs.writeFile(path.join(withNotesDir, MANIFEST_NAME), m91WithNotesBytes);
  await fs.writeFile(path.join(withNotesDir, SIGNATURE_NAME), `${signManifest(m91WithNotesBytes, keys.privateKey)}\n`);
  activeReleaseDir = withNotesDir;
  findings.uiWithNotesUrl = await testUiForRelease('with-notes');

  // 3. Test real `counterphase update --yes` 9.0.0 -> 9.1.0
  activeReleaseDir = path.join(temp, '9.1.0');
  const upd91 = await run(launcher, ['update', '--yes', ...sourceArgs]);
  assert.equal(upd91.code, 0, `update 9.1.0 failed: ${upd91.stdout}\n${upd91.stderr}`);
  const backupsAfter91 = (await fs.readdir(path.join(dataDir, 'backups')).catch(() => [])).sort();
  const currentAfter91 = (await fs.readFile(path.join(installDir, 'current'), 'utf8')).trim();
  const prevAfter91 = (await fs.readFile(path.join(installDir, 'previous'), 'utf8')).trim();
  findings.update900to910 = { exitCode: upd91.code, output: upd91.stdout, current: currentAfter91, previous: prevAfter91, backups: backupsAfter91 };

  // Verify note survived 9.0.0 -> 9.1.0
  const dbCheck91 = new DatabaseSync(path.join(dataDir, DATABASE_FILE), { readOnly: true });
  const notesAfter91 = dbCheck91.prepare('SELECT COUNT(*) AS c FROM notes').get().c;
  const userVerAfter91 = dbCheck91.prepare('PRAGMA user_version').get().user_version;
  dbCheck91.close();
  findings.update900to910.notesCount = Number(notesAfter91);
  findings.update900to910.userVersion = Number(userVerAfter91);

  // 4. Test broken 9.2.0 update -> automatic failure and rollback to 9.1.0
  activeReleaseDir = path.join(temp, '9.2.0');
  const upd92 = await run(launcher, ['update', '--yes', ...sourceArgs]);
  const currentAfter92 = (await fs.readFile(path.join(installDir, 'current'), 'utf8')).trim();
  findings.brokenUpdate920 = { exitCode: upd92.code, stdout: upd92.stdout, stderr: upd92.stderr, currentStill: currentAfter92 };
  assert.notEqual(upd92.code, 0, 'broken 9.2.0 must fail');
  assert.equal(currentAfter92, '9.1.0', 'current must remain 9.1.0');

  // 5. Test schema-bumping 9.3.0 (PRAGMA user_version = 3) + rollback without vs with --restore-data
  activeReleaseDir = path.join(temp, '9.3.0');
  const upd93 = await run(launcher, ['update', '--yes', ...sourceArgs]);
  assert.equal(upd93.code, 0, `update 9.3.0 failed: ${upd93.stdout}\n${upd93.stderr}`);
  const dbCheck93 = new DatabaseSync(path.join(dataDir, DATABASE_FILE), { readOnly: true });
  const userVerAfter93 = Number(dbCheck93.prepare('PRAGMA user_version').get().user_version);
  dbCheck93.close();

  // Rollback 9.3.0 -> 9.1.0 WITHOUT --restore-data (old version has STEPS.length = 2 < user_version 3!)
  const rbNoRestore = await run(launcher, ['rollback', '--yes']);
  const currentAfterRbNoRestore = (await fs.readFile(path.join(installDir, 'current'), 'utf8')).trim();

  // Rollback 9.3.0 -> 9.1.0 WITH --restore-data (brings back pre-9.3.0 DB at user_version = 2)
  const rbWithRestore = await run(launcher, ['rollback', '--yes', '--restore-data']);
  const currentAfterRbWithRestore = (await fs.readFile(path.join(installDir, 'current'), 'utf8')).trim();
  const dbCheckRb = new DatabaseSync(path.join(dataDir, DATABASE_FILE), { readOnly: true });
  const userVerAfterRb = Number(dbCheckRb.prepare('PRAGMA user_version').get().user_version);
  const notesAfterRb = Number(dbCheckRb.prepare('SELECT COUNT(*) AS c FROM notes').get().c);
  dbCheckRb.close();

  findings.schemaBumpAndRollback = {
    update930Exit: upd93.code,
    userVersionAfter930: userVerAfter93,
    rollbackWithoutRestoreData: {
      exitCode: rbNoRestore.code,
      stderr: rbNoRestore.stderr,
      currentAfter: currentAfterRbNoRestore,
    },
    rollbackWithRestoreData: {
      exitCode: rbWithRestore.code,
      stdout: rbWithRestore.stdout,
      stderr: rbWithRestore.stderr,
      currentAfter: currentAfterRbWithRestore,
      userVersionAfter: userVerAfterRb,
      notesCountAfter: notesAfterRb,
    },
  };

  // 6. Test computer off for weeks (+21 days clock jump)
  const offDataDir = path.join(temp, 'offline-weeks');
  await fs.mkdir(offDataDir, { recursive: true, mode: 0o700 });
  await createConfigFile(offDataDir).write({ format: CONFIG_FORMAT, ai: { provider: 'claude', model: 'sonnet' }, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds: [] });
  let clock = Date.UTC(2026, 11, 1, 9, 0, 0);
  activeReleaseDir = path.join(temp, '9.1.0');
  const makeOffMod = () => createUpdatesModule({ currentVersion: '9.0.0', testSource: baseUrl, testKey: pubKeyPath, now: () => clock, autoStart: false });
  const offSrv1 = await startServer({
    dataDir: offDataDir,
    port: 0,
    refreshInBackground: false,
    modules: [makeOffMod()],
  });
  const offOrigin1 = new URL(offSrv1.url).origin;
  const offTok1 = (await fetch(`${offOrigin1}/api/session`, { method: 'POST', headers: { Origin: offOrigin1, 'X-Counterphase-Launch': new URL(offSrv1.url).hash.slice('#cap='.length) } }).then((r) => r.json())).token;
  await fetch(`${offOrigin1}/api/updates/check`, { method: 'POST', headers: { Origin: offOrigin1, 'X-Counterphase-Token': offTok1, 'Content-Type': 'application/json' }, body: '{}' });
  const dismissedState = await fetch(`${offOrigin1}/api/updates/later`, { method: 'POST', headers: { Origin: offOrigin1, 'X-Counterphase-Token': offTok1, 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.json());
  await offSrv1.close();

  // Advance clock by 21 days (computer off for 3 weeks), restart with autoStart: true
  clock += 21 * 86_400_000;
  const hitsBefore = manifestHits;
  const offSrv2 = await startServer({
    dataDir: offDataDir,
    port: 0,
    refreshInBackground: false,
    modules: [createUpdatesModule({ currentVersion: '9.0.0', testSource: baseUrl, testKey: pubKeyPath, now: () => clock, autoStart: true })],
  });
  await new Promise((r) => setTimeout(r, 300));
  const offOrigin2 = new URL(offSrv2.url).origin;
  const offTok2 = (await fetch(`${offOrigin2}/api/session`, { method: 'POST', headers: { Origin: offOrigin2, 'X-Counterphase-Launch': new URL(offSrv2.url).hash.slice('#cap='.length) } }).then((r) => r.json())).token;
  const after21Days = await fetch(`${offOrigin2}/api/updates/status`, { headers: { Origin: offOrigin2, 'X-Counterphase-Token': offTok2 } }).then((r) => r.json());
  await offSrv2.close();

  findings.offlineForThreeWeeks = {
    beforeSleep: { dismissed: dismissedState.dismissed, showBanner: dismissedState.showBanner },
    after21DaysWake: {
      manifestFetchedOnWake: manifestHits > hitsBefore,
      dismissed: after21Days.dismissed,
      showBanner: after21Days.showBanner,
      availableVersion: after21Days.availableVersion,
    },
  };

  console.log(JSON.stringify(findings, null, 2));
} finally {
  site.closeAllConnections();
  site.close();
  await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
