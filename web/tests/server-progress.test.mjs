/**
 * Server tests for the progress module:
 * - Off until chosen in Modules
 * - Privacy door: private by default until person opens to agent; agents cannot mutate
 * - Adding/removing folders, live updates within 2 seconds via /api/progress/wait
 * - Broken/half-written/missing file keeps last good state live
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { exportData } from '../server/commands/export.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { openBackups } from '../server/modules/keep/backups.mjs';
import { putInPlace } from '../server/modules/keep/restore.mjs';
import { createProgressModule } from '../server/modules/progress/index.mjs';
import { openReaders } from './server-readers-helpers.mjs';

async function makeProject(t, name, content) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `cp-prog-${name}-`));
  t.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}));
  await fs.writeFile(path.join(root, 'STATUS.md'), content);
  return root;
}

async function switchProgressOn(app, on = true) {
  const { body: { modules } } = await app.person('/api/choices/modules');
  const next = modules.map((m) => (m.id === 'progress' ? { ...m, on } : m));
  const res = await app.person('/api/choices/modules', { modules: next });
  assert.equal(res.status, 200);
}

test('progress module is off by default, private from agents until opened, and refuses agent writes', async (t) => {
  const folder = await makeProject(t, 'secret', '# Secret Project\n\n## Needs you\n- Decide roof colour | blocks: Order\n\n## Steps\n- now: Sketch plans | by: Builder\n');
  const app = await openReaders(t, { modules: [createProgressModule({ pollMs: 150, waitTimeoutMs: 2000 })] });

  // Off by default
  const mods = (await app.person('/api/choices/modules')).body.modules;
  assert.equal(mods.find((m) => m.id === 'progress').on, false);

  // Agent cannot add, remove, share or refresh
  for (const [route, body] of [
    ['/api/progress/add', { folder }],
    ['/api/progress/remove', { id: 'proj-1' }],
    ['/api/progress/share', { enabled: true }],
    ['/api/progress/refresh', {}],
  ]) {
    const res = await app.agent(route, body);
    assert.equal(res.status, 403, `${route} must reject agents`);
  }

  // Person switches progress on and adds folder
  await switchProgressOn(app, true);
  const added = await app.person('/api/progress/add', { folder });
  assert.equal(added.status, 200);
  assert.equal(added.body.projects.length, 1);
  assert.equal(added.body.projects[0].title, 'Secret Project');
  assert.equal(added.body.shareWithAgent, false);
  assert.ok(added.body.prompt.includes('STATUS.md'));

  // Agent gets nothing while shareWithAgent is false
  const agentClosed = await app.agent('/api/progress/list');
  assert.equal(agentClosed.status, 200);
  assert.equal(agentClosed.body.shared, false);
  assert.deepEqual(agentClosed.body.projects, []);
  assert.ok(!agentClosed.text.includes('Secret Project'));
  assert.ok(!agentClosed.text.includes(folder));

  // Snapshot for agent also hides progress
  const agentSnap = await app.agent('/api/items');
  assert.ok(!agentSnap.text.includes('Secret Project'));

  // Person opens projects to agent
  const opened = await app.person('/api/progress/share', { enabled: true });
  assert.equal(opened.status, 200);
  assert.equal(opened.body.shareWithAgent, true);

  // Agent now sees project data (without local filesystem folder path)
  const agentOpen = await app.agent('/api/progress/list');
  assert.equal(agentOpen.status, 200);
  assert.equal(agentOpen.body.shared, true);
  assert.equal(agentOpen.body.projects.length, 1);
  assert.equal(agentOpen.body.projects[0].title, 'Secret Project');
  assert.equal(agentOpen.body.projects[0].folder, undefined);

  // Switching progress module off hides projects from agent again
  await switchProgressOn(app, false);
  const agentOff = await app.agent('/api/progress/list');
  assert.equal(agentOff.body.projects.length, 0);
  assert.ok(!agentOff.text.includes('Secret Project'));
});

test('live changes show within two seconds via /api/progress/wait and broken files keep last good state', async (t) => {
  const folder = await makeProject(t, 'live', '# Live Garden\n\n## Steps\n- now: Dig trench | by: Sam\n');
  const app = await openReaders(t, { modules: [createProgressModule({ pollMs: 150, waitTimeoutMs: 3000 })] });
  await switchProgressOn(app, true);
  const added = await app.person('/api/progress/add', { folder });
  const seq0 = added.body.seq;

  // Start waiting for next change, then modify STATUS.md
  const startedAt = Date.now();
  const waitPromise = app.person(`/api/progress/wait?after=${seq0}`);
  await new Promise((r) => setTimeout(r, 80));
  await fs.writeFile(path.join(folder, 'STATUS.md'), '# Live Garden\n\n## Steps\n- tested: Dig trench | proof: 80cm deep\n- now: Pour concrete | by: Sam\n');

  const waited = await waitPromise;
  const elapsed = Date.now() - startedAt;
  assert.equal(waited.status, 200);
  assert.ok(waited.body.seq > seq0, 'seq advanced on file change');
  assert.ok(elapsed < 2000, `change detected in ${elapsed}ms, expected < 2000ms`);

  const listed = (await app.person('/api/progress/list')).body;
  assert.equal(listed.projects[0].steps.length, 2);
  assert.equal(listed.projects[0].steps[0].state, 'tested');
  assert.equal(listed.projects[0].issue, null);

  // Now corrupt the file (empty): should keep last good state and report issue within 2s
  const seq1 = waited.body.seq;
  const waitBroken = app.person(`/api/progress/wait?after=${seq1}`);
  await new Promise((r) => setTimeout(r, 80));
  await fs.writeFile(path.join(folder, 'STATUS.md'), '');

  const waitedBroken = await waitBroken;
  assert.ok(waitedBroken.body.seq > seq1);
  const afterBroken = (await app.person('/api/progress/list')).body;
  assert.equal(afterBroken.projects[0].title, 'Live Garden');
  assert.equal(afterBroken.projects[0].steps.length, 2, 'kept last good steps');
  assert.ok(afterBroken.projects[0].issue, 'reports the issue');
  assert.match(afterBroken.projects[0].issue.message, /last good state/);

  // Remove folder
  const removed = await app.person('/api/progress/remove', { id: added.body.id });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.projects.length, 0);
});

test('export includes progress settings and restore keeps strictest privacy for Projects', async (t) => {
  const folder = await makeProject(t, 'backup', '# Backup Project\n\n## Steps\n- todo: First step\n');
  const app = await openReaders(t, { modules: [createProgressModule({ pollMs: 500, waitTimeoutMs: 2000 })] });
  await switchProgressOn(app, true);
  await app.person('/api/progress/add', { folder });
  await app.person('/api/progress/share', { enabled: true });

  // Export includes progress folders and shareWithAgent
  const outDir = path.join(app.dataDir, 'export-out');
  await exportData({ dataDir: app.dataDir, folder: outDir });
  const exported = JSON.parse(await fs.readFile(path.join(outDir, 'counterphase.json'), 'utf8'));
  assert.equal(exported.progress.folders.length, 1);
  assert.equal(exported.progress.shareWithAgent, true);
  const choseMd = await fs.readFile(path.join(outDir, 'What you chose.md'), 'utf8');
  assert.match(choseMd, /## Project folders/);

  // Stop the server before testing backup/restore in a clean store (no background daily backup racing on .part).
  await app.close();
  const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-prog-restore-'));
  t.after(() => fs.rm(backupDir, { recursive: true, force: true }).catch(() => {}));
  const store = await openFeedStore({ dataDir: backupDir });
  await fs.mkdir(path.join(backupDir, 'modules'), { recursive: true });
  const progressFile = path.join(backupDir, 'modules', 'progress.json');
  await fs.writeFile(progressFile, JSON.stringify({ folders: [{ id: 'p1', folder }], shareWithAgent: true }));

  const backups = await openBackups({ dataDir: backupDir, store });
  await backups.daily();
  const [backup] = await backups.list();
  await store.close();

  await fs.writeFile(progressFile, JSON.stringify({ folders: [{ id: 'p1', folder }], shareWithAgent: false }));

  // Restore the backup: strictest privacy wins (shareWithAgent stays false)
  await putInPlace({ dataDir: backupDir, backup, at: Date.now() });
  const restored = JSON.parse(await fs.readFile(progressFile, 'utf8'));
  assert.equal(restored.folders.length, 1);
  assert.equal(restored.shareWithAgent, false, 'restore must not re-open Projects to agents');
});
