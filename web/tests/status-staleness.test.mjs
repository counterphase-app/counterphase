/**
 * Tests for Counterphase project staleness detection and one-per-period agent message.
 * Uses only temporary folders and temp HOME.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ownKey } from '../server/agents/own-key.mjs';
import { whoIsThis } from '../server/agents/programs.mjs';
import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import messages from '../server/modules/messages/index.mjs';
import { createProgressModule } from '../server/modules/progress/index.mjs';
import { ACTIVITY_STALE_MS } from '../server/modules/progress/reader.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { renderProgressSection } from '../src/places/progress/views.js';
import { createStore } from '../src/state/store.js';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

async function makeProject(t, { statusAgeMs, codeAgeMs }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-stale-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));
  const statusPath = path.join(dir, 'STATUS.md');
  const codePath = path.join(dir, 'index.js');
  await fs.writeFile(statusPath, '# Stale Test\n\nGoal.\n\n## Done looks like\nClean build.\n\n## Steps\n- now: Refactor\n');
  await fs.writeFile(codePath, 'export const n = 1;\n');
  const now = Date.now();
  const sDate = new Date(now - statusAgeMs);
  const cDate = new Date(now - codeAgeMs);
  await fs.utimes(statusPath, sDate, sDate);
  await fs.utimes(codePath, cDate, cDate);
  return { dir, statusPath, codePath };
}

async function openWithMessages(t, options = {}) {
  const app = await openReaders(t, {
    accounts: [],
    modules: [
      agents,
      messages,
      createProgressModule({ pollMs: 500, activityPollMs: 100, waitTimeoutMs: 2000, ...options }),
    ],
  });
  const home = await tempDir(t);
  const { body: { modules } } = await app.person('/api/choices/modules');
  await app.person('/api/choices/modules', {
    modules: modules.map((m) => (m.id === 'progress' ? { ...m, on: true } : m)),
  });

  async function connectApprovedAgent(program = 'claude') {
    const who = whoIsThis({ named: program, env: {}, home });
    const key = await ownKey({ dataDir: app.dataDir, who });
    const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
    await fetch(app.origin + CONTROL_AGENT_PATH, {
      method: 'POST',
      headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' },
      body: JSON.stringify(who),
    });
    const { id } = (await app.person(SERVER_API.items)).body.modules.agents.list.find((one) => one.program === who.program);
    await app.person('/api/agents/approve', { id });
    return {
      id,
      key,
      ask: (pathname, body) => app.agent(pathname, body, { [AGENT_HEADER]: key }),
    };
  }

  return { ...app, home, connectApprovedAgent };
}

test('default threshold is 2 hours, flags staleness on newer file activity, and sends one agent message per stale period', async (t) => {
  assert.equal(ACTIVITY_STALE_MS, 2 * 60 * 60 * 1000);

  const app = await openWithMessages(t);
  const agent = await app.connectApprovedAgent('claude');

  // 1. Fresh project (code 30m newer than STATUS.md -> under 2h threshold): not out of date, no message
  const fresh = await makeProject(t, { statusAgeMs: 40 * 60_000, codeAgeMs: 10 * 60_000 });
  const addedFresh = await app.person('/api/progress/add', { folder: fresh.dir });
  assert.equal(addedFresh.status, 200);
  assert.equal(addedFresh.body.projects[0].statusOutOfDate, false);
  assert.deepEqual((await agent.ask('/api/messages/replies')).body.replies, []);

  // 2. Stale project (STATUS.md 3 hours old, code changed 5 minutes ago -> > 2h threshold)
  const stale = await makeProject(t, { statusAgeMs: 3 * 60 * 60_000, codeAgeMs: 5 * 60_000 });
  const realStaleDir = await fs.realpath(stale.dir);
  const addedStale = await app.person('/api/progress/add', { folder: stale.dir });
  assert.equal(addedStale.status, 200);
  const proj = addedStale.body.projects.find((p) => p.folder === realStaleDir);
  assert.equal(proj.statusOutOfDate, true);

  // Agent receives exactly ONE message through the existing agent-messages path with verbatim Comms copy
  const replies1 = (await agent.ask('/api/messages/replies')).body.replies;
  assert.equal(replies1.length, 1);
  assert.ok(replies1[0].answer.includes(`STATUS.md in ${realStaleDir} was last updated `));
  assert.ok(replies1[0].answer.includes('and may be out of date. Check the project and update STATUS.md, including “Done when” if the goal changed.'));
  const firstReplyN = replies1[0].n;

  // Confirm the reply and refresh several times during the SAME stale period -> must NOT send another message
  await agent.ask('/api/messages/send', { confirm: [firstReplyN] });
  await app.person('/api/progress/refresh', {});
  await app.person('/api/progress/refresh', {});
  const replies2 = (await agent.ask('/api/messages/replies')).body.replies;
  assert.equal(replies2.length, 0, 'must send at most once per stale period');

  // 3. Agent updates STATUS.md -> clears staleness
  await fs.writeFile(stale.statusPath, '# Stale Test\n\nLatest update: Caught up.\n\n## Done looks like\nClean build.\n\n## Steps\n- tested: Refactor | proof: tests pass\n');
  const afterUpdate = await app.person('/api/progress/refresh', {});
  const updatedProj = afterUpdate.body.projects.find((p) => p.folder === realStaleDir);
  assert.equal(updatedProj.statusOutOfDate, false);

  // 4. New stale period (> 2h newer file activity after the new STATUS.md) -> sends ONE new message
  const olderStatus = new Date(Date.now() - 4 * 60 * 60_000);
  const newerCode = new Date(Date.now() - 2 * 60_000);
  await fs.utimes(stale.statusPath, olderStatus, olderStatus);
  await fs.writeFile(stale.codePath, 'export const n = 2;\n');
  await fs.utimes(stale.codePath, newerCode, newerCode);
  await app.person('/api/progress/refresh', {});

  const replies3 = (await agent.ask('/api/messages/replies')).body.replies;
  assert.equal(replies3.length, 1);
  assert.ok(replies3[0].n > firstReplyN);
});

test('staleness flags project quietly in UI even when no agent is connected', async (t) => {
  const app = await openWithMessages(t);
  const stale = await makeProject(t, { statusAgeMs: 4 * 60 * 60_000, codeAgeMs: 60_000 });
  const added = await app.person('/api/progress/add', { folder: stale.dir });
  assert.equal(added.body.projects[0].statusOutOfDate, true);

  // Render UI and verify quiet dim staleness meta with clock icon and no red pill
  const snap = {
    info: { mode: 'server', label: 'Server', readOnly: false, canImportSnapshot: false, capabilities: {} },
    greeting: 'Hello',
    briefDateLabel: '',
    atAGlance: '',
    refreshing: false,
    ai: null,
    mail: null,
    layout: null,
    phone: null,
    checks: [],
    chosen: { modules: [{ id: 'progress', on: true }] },
    items: [],
    progress: added.body,
  };
  const adapter = {
    getInfo: () => snap.info,
    async saveItems() {},
    async load() { return snap; },
    async reset() { return snap; },
    async sync() { return snap; },
    hasUnsavedChanges: () => false,
    async callFeature() { return { ok: true }; },
  };
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  const html = renderProgressSection(store.getState());
  assert.match(html, /class="pr-updated pr-updated-stale"/);
  assert.match(html, /Updated 4 hours ago · may be out of date/);
  assert.doesNotMatch(html, /class="pr-updated is-late"/);
});
