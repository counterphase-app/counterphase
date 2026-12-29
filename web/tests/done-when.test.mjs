/**
 * Tests for "Done when" rename, hidden empty states, ··· menu Add/Remove actions,
 * backward-compatible STATUS.md parsing, and empty Projects sections.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { AGENT_PROMPT, DONE_LOOKS_LIKE_LABEL as FORMAT_LABEL, parseStatus } from '../server/modules/progress/format.mjs';
import { createProgressModule } from '../server/modules/progress/index.mjs';
import { STATUS_FILE } from '../server/modules/progress/reader.mjs';
import { RULES_BLOCK } from '../server/modules/progress/rules-file.mjs';
import work from '../server/modules/work/index.mjs';
import { progressCardMenuItems } from '../src/places/progress/actions.js';
import { renderProgressSection } from '../src/places/progress/views.js';
import { renderSessionProjectRow, renderSessionsOnProjectsPage } from '../src/places/sessions/views.js';
import { projectMenuItems, taskMenuItems } from '../src/places/work/actions.js';
import { renderToday } from '../src/places/work/views.js';
import {
  DONE_LOOKS_LIKE_ADD_MENU_LABEL,
  DONE_LOOKS_LIKE_LABEL,
  DONE_LOOKS_LIKE_PLACEHOLDER,
  DONE_LOOKS_LIKE_REMOVE_MENU_LABEL,
} from '../src/shared/doneLooksLike.js';
import { renderDoneLooksLike } from '../src/shared/doneLooksLikeView.js';
import { openReaders } from './server-readers-helpers.mjs';

test('STATUS.md parses both ## Done when and ## Done looks like to doneLooksLike, and template writes ## Done when', () => {
  assert.equal(DONE_LOOKS_LIKE_LABEL, 'Done when');
  assert.equal(FORMAT_LABEL, 'Done when');

  const withNew = parseStatus([
    '# Orchard Deck',
    '',
    '## Done when',
    'the deck is sent to Sam',
    '',
    '## Steps',
    '- now: Finish final slide',
  ].join('\n'));
  assert.equal(withNew.doneLooksLike, 'the deck is sent to Sam');
  assert.equal(withNew.problems.length, 0);

  const withOld = parseStatus([
    '# Orchard Deck',
    '',
    '## Done looks like',
    'the deck is sent to Sam',
    '',
    '## Steps',
    '- now: Finish final slide',
  ].join('\n'));
  assert.equal(withOld.doneLooksLike, 'the deck is sent to Sam');
  assert.equal(withOld.problems.length, 0);

  assert.ok(AGENT_PROMPT.includes('## Done when'));
  assert.ok(!AGENT_PROMPT.includes('## Done looks like'));
  assert.ok(RULES_BLOCK.includes('## Done when'));
});

test('rendered Brief task hides Done-when box when empty, renders inline "Done when" + text when set, and shows placeholder when editing', () => {
  const baseState = {
    section: 'today',
    work: { unsent: {}, open: [], isAdding: false, error: '', goalEditor: null },
    server: {
      work: {
        today: '2026-12-16',
        hasTasks: true,
        tasks: [
          {
            id: 't-empty',
            title: 'Send slides',
            state: 'todo',
            group: 'today',
            when: { span: 'today', day: '2026-12-16' },
            agent: 'a1',
            from: 'Claude Code',
            doneLooksLike: '',
          },
        ],
        projects: [],
      },
    },
  };

  const emptyHtml = renderToday(baseState, () => '');
  assert.ok(!emptyHtml.includes('dll-panel'), 'empty task must not render Done-when box');
  assert.ok(!emptyHtml.includes('Your agent hasn’t'), 'empty task must not render empty-state copy');
  assert.ok(!emptyHtml.includes('has-dll'));

  const withTextState = {
    ...baseState,
    server: {
      work: {
        ...baseState.server.work,
        tasks: [{ ...baseState.server.work.tasks[0], doneLooksLike: 'the deck is sent to Sam' }],
      },
    },
  };
  const withTextHtml = renderToday(withTextState, () => '');
  assert.match(withTextHtml, /<p class="dll-text"><span class="dll-label">Done when<\/span> the deck is sent to Sam<\/p>/);

  const editingState = {
    ...baseState,
    work: { ...baseState.work, goalEditor: { id: 't-empty', mode: 'edit', busy: false, error: '' } },
  };
  const editingHtml = renderToday(editingState, () => '');
  assert.ok(editingHtml.includes(`placeholder="${DONE_LOOKS_LIKE_PLACEHOLDER}"`));
  assert.ok(editingHtml.includes('placeholder="the deck is sent to Sam"'));
});

test('P2 panel hides empty Done-when or empty Latest update individually, and renders nothing when both are empty', () => {
  assert.equal(renderDoneLooksLike({ id: 'p1', prefix: 'progress', doneLooksLike: '', latestUpdate: '' }), '');

  const onlyUpdate = renderDoneLooksLike({ id: 'p1', prefix: 'progress', doneLooksLike: '', latestUpdate: 'Drafted outline.' });
  assert.ok(onlyUpdate.includes('Latest update'));
  assert.ok(onlyUpdate.includes('Drafted outline.'));
  assert.ok(!onlyUpdate.includes('dll-goal'));
  assert.ok(!onlyUpdate.includes('Done when'));

  const onlyGoal = renderDoneLooksLike({ id: 'p1', prefix: 'progress', doneLooksLike: 'the deck is sent to Sam', latestUpdate: '' });
  assert.ok(onlyGoal.includes('Done when'));
  assert.ok(onlyGoal.includes('the deck is sent to Sam'));
  assert.ok(!onlyGoal.includes('Latest update'));
  assert.ok(!onlyGoal.includes('dll-update'));
});

test('··· menus show Add “Done when” when empty and Remove “Done when” when set, wired to edit and clear actions', () => {
  const calls = [];
  const store = {
    openWorkGoalEditor: (id, mode) => calls.push(['work-edit', id, mode]),
    saveWorkDoneLooksLike: (id, text) => calls.push(['work-save', id, text]),
    openProgressGoalEditor: (id, mode) => calls.push(['progress-edit', id, mode]),
    saveProgressDoneLooksLike: (id, text) => calls.push(['progress-save', id, text]),
  };
  const emptyTask = { id: 't1', agent: 'a1', title: 'Task', state: 'todo', group: 'today', doneLooksLike: '' };
  const setTask = { ...emptyTask, doneLooksLike: 'the deck is sent to Sam' };
  const state = { isReadOnly: false, work: { unsent: {} }, server: { work: { today: '2026-12-16', tasks: [emptyTask] }, progress: { canRevealFolder: true } } };

  const emptyTaskMenu = taskMenuItems(state, emptyTask, store);
  const addTaskItem = emptyTaskMenu.find((item) => item?.label === DONE_LOOKS_LIKE_ADD_MENU_LABEL);
  assert.equal(addTaskItem?.label, 'Add “Done when”');
  assert.equal(emptyTaskMenu.find((item) => item?.label === DONE_LOOKS_LIKE_REMOVE_MENU_LABEL), undefined);
  addTaskItem.act();
  assert.deepEqual(calls.at(-1), ['work-edit', 't1', 'edit']);

  const setTaskMenu = taskMenuItems(state, setTask, store);
  const removeTaskItem = setTaskMenu.find((item) => item?.label === DONE_LOOKS_LIKE_REMOVE_MENU_LABEL);
  assert.equal(removeTaskItem?.label, 'Remove “Done when”');
  assert.equal(setTaskMenu.find((item) => item?.label === DONE_LOOKS_LIKE_ADD_MENU_LABEL), undefined);
  removeTaskItem.act();
  assert.deepEqual(calls.at(-1), ['work-save', 't1', '']);

  const emptyProj = { id: 'p1', title: 'Lantern', folder: '/invented/lantern', doneLooksLike: '', steps: [{ state: 'now', title: 'Build' }], issue: null };
  const setProj = { ...emptyProj, doneLooksLike: 'the deck is sent to Sam' };

  const emptyProjMenu = progressCardMenuItems(state, emptyProj, store);
  const addProjItem = emptyProjMenu.find((item) => item?.label === 'Add “Done when”');
  assert.ok(addProjItem);
  addProjItem.act();
  assert.deepEqual(calls.at(-1), ['progress-edit', 'p1', 'edit']);

  const setProjMenu = progressCardMenuItems(state, setProj, store);
  const removeProjItem = setProjMenu.find((item) => item?.label === 'Remove “Done when”');
  assert.ok(removeProjItem);
  removeProjItem.act();
  assert.deepEqual(calls.at(-1), ['progress-save', 'p1', '']);

  // Brief agent project menu also toggles Add / Remove
  assert.ok(projectMenuItems(state, { id: 'bp1', title: 'Brief Proj', state: 'running', doneLooksLike: '' }, store).some((i) => i?.label === 'Add “Done when”'));
  assert.ok(projectMenuItems(state, { id: 'bp1', title: 'Brief Proj', state: 'running', doneLooksLike: 'Done' }, store).some((i) => i?.label === 'Remove “Done when”'));
});

test('server accepts empty string on /api/progress/done-looks-like and /api/work/change to clear Done when', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-done-when-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }).catch(() => {}));
  await fs.writeFile(
    path.join(folder, STATUS_FILE),
    ['# Deck', '', '## Done when', 'the deck is sent to Sam', '', '## Steps', '- now: Polish charts', ''].join('\n'),
  );

  const app = await openReaders(t, {
    accounts: [],
    modules: [work, createProgressModule({ pollMs: 200, waitTimeoutMs: 2000 })],
  });
  await app.person('/api/work/settings', { isOn: true });
  const { body: { modules } } = await app.person('/api/choices/modules');
  await app.person('/api/choices/modules', { modules: modules.map((m) => (m.id === 'progress' ? { ...m, on: true } : m)) });

  const added = await app.person('/api/progress/add', { folder });
  const projId = added.body.id;
  assert.equal(added.body.projects[0].doneLooksLike, 'the deck is sent to Sam');

  const clearedProj = await app.person('/api/progress/done-looks-like', { id: projId, doneLooksLike: '' });
  assert.equal(clearedProj.status, 200);
  assert.equal(clearedProj.body.projects[0].doneLooksLike, '');

  const addedTask = await app.person('/api/work/add', { title: 'Send deck', doneLooksLike: 'the deck is sent to Sam' });
  assert.equal(addedTask.status, 200);
  const clearedTask = await app.person('/api/work/change', { id: addedTask.body.id, doneLooksLike: '' });
  assert.equal(clearedTask.status, 200);
  const snap = (await app.person('/api/items')).body.modules.work;
  const task = snap.tasks.find((one) => one.id === addedTask.body.id);
  assert.equal(task.doneLooksLike, undefined);
});
