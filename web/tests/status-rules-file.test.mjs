/**
 * Tests for opt-in CLAUDE.md / AGENTS.md rules block and Design's "Not started" group.
 * Uses only temporary folders; never touches Marc's real home or project folders.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createProgressModule } from '../server/modules/progress/index.mjs';
import { addStatusRule, removeStatusRule, RULES_END, RULES_START } from '../server/modules/progress/rules-file.mjs';
import { PRESS } from '../src/agent/table.js';
import { renderProgressSection } from '../src/places/progress/views.js';
import { createStore } from '../src/state/store.js';
import { openReaders } from './server-readers-helpers.mjs';

async function makeTempFolder(t, prefix = 'cp-rules-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));
  return dir;
}

async function switchProgressOn(app) {
  const { body: { modules } } = await app.person('/api/choices/modules');
  const res = await app.person('/api/choices/modules', {
    modules: modules.map((m) => (m.id === 'progress' ? { ...m, on: true } : m)),
  });
  assert.equal(res.status, 200);
}

test('rules block is never written on folder add, added once on click, idempotent, and cleanly reversible', async (t) => {
  const dir = await makeTempFolder(t);
  const existingClaude = '# My Project Rules\n\nKeep commits small.\n';
  await fs.writeFile(path.join(dir, 'CLAUDE.md'), existingClaude);

  let revealed = '';
  const app = await openReaders(t, {
    modules: [createProgressModule({
      pollMs: 500,
      waitTimeoutMs: 2000,
      canRevealFolder: () => true,
      revealFolder: async (folder) => { revealed = folder; },
    })],
  });
  await switchProgressOn(app);

  // 1. Adding folder writes nothing to CLAUDE.md or AGENTS.md
  const added = await app.person('/api/progress/add', { folder: dir });
  assert.equal(added.status, 200);
  const projectId = added.body.id;
  assert.equal(await fs.readFile(path.join(dir, 'CLAUDE.md'), 'utf8'), existingClaude);
  assert.equal(await fs.access(path.join(dir, 'AGENTS.md')).then(() => true, () => false), false);
  assert.equal(added.body.projects[0].rules.hasRule, false);

  // 2. Agents are refused on /api/progress/rules and /api/progress/open-folder
  assert.equal((await app.agent('/api/progress/rules', { id: projectId, action: 'add' })).status, 403);
  assert.equal((await app.agent('/api/progress/open-folder', { id: projectId })).status, 403);

  // 3. Explicit person click adds marked block to CLAUDE.md (with Done looks like & Latest update)
  const firstAdd = await app.person('/api/progress/rules', { id: projectId, action: 'add' });
  assert.equal(firstAdd.status, 200);
  assert.equal(firstAdd.body.changed, true);
  assert.deepEqual(firstAdd.body.updatedFiles, ['CLAUDE.md']);
  assert.equal(firstAdd.body.projects[0].rules.hasRule, true);
  const afterFirst = await fs.readFile(path.join(dir, 'CLAUDE.md'), 'utf8');
  assert.ok(afterFirst.startsWith(existingClaude.trimEnd()));
  assert.ok(afterFirst.includes(RULES_START));
  assert.ok(afterFirst.includes(RULES_END));
  assert.ok(afterFirst.includes('Done when'));
  assert.ok(afterFirst.includes('Latest update:'));

  // 4. Second click does not edit or duplicate the block
  const secondAdd = await app.person('/api/progress/rules', { id: projectId, action: 'add' });
  assert.equal(secondAdd.status, 200);
  assert.equal(secondAdd.body.changed, false);
  assert.equal(secondAdd.body.alreadyPresent, true);
  const afterSecond = await fs.readFile(path.join(dir, 'CLAUDE.md'), 'utf8');
  assert.equal(afterSecond, afterFirst);
  assert.equal(afterSecond.split(RULES_START).length - 1, 1);

  // 5. Removing restores exact prior file content
  const removed = await app.person('/api/progress/rules', { id: projectId, action: 'remove' });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.changed, true);
  assert.deepEqual(removed.body.removedFiles, ['CLAUDE.md']);
  assert.equal(removed.body.projects[0].rules.hasRule, false);
  assert.equal(await fs.readFile(path.join(dir, 'CLAUDE.md'), 'utf8'), existingClaude);

  // 6. Show folder uses person door and calls revealFolder
  const opened = await app.person('/api/progress/open-folder', { id: projectId });
  assert.equal(opened.status, 200);
  assert.equal(revealed, await fs.realpath(dir));
});

test('rules file defaults to AGENTS.md when empty (covers Codex), removes empty file on undo, and refuses symlinks', async (t) => {
  const dir = await makeTempFolder(t, 'cp-rules-empty-');
  const outside = await makeTempFolder(t, 'cp-rules-outside-');
  const outsideFile = path.join(outside, 'secret.md');
  await fs.writeFile(outsideFile, 'Do not touch\n');

  // Empty folder -> creates AGENTS.md
  const res = await addStatusRule(dir);
  assert.equal(res.ok, true);
  assert.equal(res.changed, true);
  assert.deepEqual(res.updatedFiles, ['AGENTS.md']);
  const text = await fs.readFile(path.join(dir, 'AGENTS.md'), 'utf8');
  assert.ok(text.includes(RULES_START) && text.includes(RULES_END));

  // Reversible: removing leaves no leftover empty AGENTS.md
  const undone = await removeStatusRule(dir);
  assert.equal(undone.ok, true);
  assert.equal(undone.changed, true);
  assert.equal(await fs.access(path.join(dir, 'AGENTS.md')).then(() => true, () => false), false);

  // Symlink is refused and never edited
  await fs.symlink(outsideFile, path.join(dir, 'AGENTS.md'));
  const symRes = await addStatusRule(dir, { file: 'AGENTS.md' });
  assert.equal(symRes.ok, false);
  assert.equal(await fs.readFile(outsideFile, 'utf8'), 'Do not touch\n');
});

test('Not started group separates folders without STATUS.md, shows quiet rules link once, and uses person table level', async () => {
  // Agent table check
  for (const name of ['progress-rules-add', 'progress-rules-remove', 'progress-ask-start', 'progress-card-menu']) {
    assert.equal(PRESS[name], 'person', `${name} must be person-only`);
  }

  const now = Date.now();
  const makeSnap = (hasRule) => ({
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
    progress: {
      on: true,
      canRevealFolder: true,
      checkedAt: now - 10_000,
      prompt: 'Prompt',
      projects: [
        {
          id: 'p-live',
          folder: '/invented/live-app',
          title: 'Live App',
          goal: 'Ship v1',
          owner: 'Builder',
          due: '',
          updated: now - 60_000,
          finished: false,
          stale: false,
          statusOutOfDate: false,
          issue: null,
          needs: [],
          steps: [{ line: 5, state: 'now', title: 'Build UI', by: 'Builder', for: '', due: '', proof: '', on: '', changed: now - 60_000 }],
          problems: [],
          rules: { hasRule: true, activeFiles: ['AGENTS.md'] },
        },
        {
          id: 'p-empty',
          folder: '/invented/new-idea',
          title: 'new-idea',
          goal: '',
          owner: '',
          due: '',
          updated: null,
          finished: false,
          stale: true,
          issue: { kind: 'missing', message: 'No STATUS.md file is in this folder.', at: now },
          needs: [],
          steps: [],
          problems: [{ line: 0, reason: 'No STATUS.md file is in this folder.', text: '' }],
          rules: { hasRule, activeFiles: hasRule ? ['AGENTS.md'] : [] },
        },
      ],
    },
  });

  const adapter = {
    getInfo: () => makeSnap(false).info,
    async saveItems() {},
    async load() { return makeSnap(false); },
    async reset() { return makeSnap(false); },
    async sync() { return makeSnap(false); },
    hasUnsavedChanges: () => false,
    async callFeature() { return { ok: true, ...makeSnap(true).progress }; },
  };
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  const html = renderProgressSection(store.getState());

  // "Going on now" counts only started project (1), not the missing-STATUS folder
  assert.match(html, /Going on now<\/h2><span class="pr-count">1<\/span>/);
  // Empty Waiting and Finished sections are hidden; "Not started" group sits after Going on now
  const goingIdx = html.indexOf('aria-label="Going on now"');
  const notStartedIdx = html.indexOf('aria-label="Not started"');
  assert.ok(goingIdx > 0 && notStartedIdx > goingIdx);
  assert.equal(html.indexOf('aria-label="Waiting"'), -1);
  assert.equal(html.indexOf('aria-label="Finished lately"'), -1);
  // Quiet card content without red error chrome (Comms verbatim copy)
  assert.match(html, /No status yet\. Your agent adds one when work starts here\./);
  assert.match(html, /Start with your agent/);
  assert.match(html, /Ask your agent to record project updates\. .*Add an update rule/);
  assert.doesNotMatch(html, /0 of 0 steps/);
  assert.doesNotMatch(html, /Not read yet/);
  assert.doesNotMatch(html, /Lines in STATUS\.md that need fixing/);
  // One quiet rules offer link under the Not started heading (not on each card)
  assert.equal((html.match(/data-action="progress-rules-add"/g) || []).length, 1);

  // Start prompt matches Comms verbatim copy with curly quotes
  assert.equal(
    store.getProgressPromptFor('p-empty', 'start'),
    'Create a STATUS.md file in /invented/new-idea using the Counterphase format, including a “Done when” section (1 to 3 short lines), current status, and next steps. Keep it up to date as we work.',
  );

  // Once rule is added, the rules offer link hides
  await store.addProgressRules('p-empty');
  const afterHtml = renderProgressSection(store.getState());
  assert.doesNotMatch(afterHtml, /data-action="progress-rules-add"/);
});
