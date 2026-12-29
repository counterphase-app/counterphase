/** Tests for Getting started: buttons, fallback without AI, local project chooser (never AI), and first task flow. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createProgressModule } from '../server/modules/progress/index.mjs';
import reminders from '../server/modules/reminders/index.mjs';
import work from '../server/modules/work/index.mjs';
import { FORMS, PRESS } from '../src/agent/table.js';
import { briefActions, FIRST_TASK_PROMPT } from '../src/places/brief/actions.js';
import { startAsk } from './ask-helpers.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';

async function projectHome(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-start-projects-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  return home;
}

async function openGettingStarted(page) {
  await page.click('details[data-key="brief-setup"] > summary');
}

test('new Getting started buttons and local chooser form are person-level in agent/table.js', () => {
  assert.equal(PRESS['brief-setup-tasks'], 'person');
  assert.equal(PRESS['brief-setup-projects'], 'person');
  assert.equal(PRESS['brief-connect-agent'], 'person');
  assert.equal(PRESS['open-project-chooser'], 'person');
  assert.equal(PRESS['close-project-chooser'], 'person');
  assert.equal(FORMS['project-chooser-form'], 'person');
});

test('Getting started buttons open Ask with draft example for tasks and open local chooser for projects', () => {
  const calls = [];
  const store = {
    getState: () => ({ ask: { draft: '' }, server: { ask: { total: 0 }, ai: { state: 'ready' } } }),
    openPanel: (...args) => calls.push(['openPanel', args]),
    openAsk: (...args) => calls.push(['openAsk', args]),
    openProjectChooser: (...args) => calls.push(['openProjectChooser', args]),
    copyWorkPrompt: (...args) => calls.push(['copyWorkPrompt', args]),
  };

  briefActions['brief-setup-tasks']({ store });
  assert.deepEqual(calls, [
    ['openPanel', ['ask']],
    ['openAsk', [undefined, { isNew: true, draft: FIRST_TASK_PROMPT, exampleLabel: true }]],
  ]);

  calls.length = 0;
  briefActions['brief-setup-projects']({ store });
  assert.deepEqual(calls, [
    ['openProjectChooser', []],
  ]);

  calls.length = 0;
  briefActions['brief-connect-agent']({ store });
  assert.deepEqual(calls, [
    ['copyWorkPrompt', []],
  ]);
});

test('Getting started buttons fall back honestly when no in-page AI is set up', () => {
  const calls = [];
  const store = {
    getState: () => ({ server: { ask: { total: 0 }, ai: { state: 'none' } } }),
    openAsk: (...args) => calls.push(['openAsk', args]),
    openProjectChooser: (...args) => calls.push(['openProjectChooser', args]),
    copyWorkPrompt: (...args) => calls.push(['copyWorkPrompt', args]),
  };

  briefActions['brief-setup-tasks']({ store });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'copyWorkPrompt');
  assert.match(calls[0][1][0], /No AI is set up in Counterphase yet/);

  calls.length = 0;
  briefActions['brief-setup-projects']({ store });
  assert.deepEqual(calls, [['openProjectChooser', []]]);
});

test('page flow: Choose project folders opens local chooser (AI gets nothing, nothing pre-ticked, STATUS.md missing shown)', { skip: NO_BROWSER }, async (t) => {
  const fakeHome = await projectHome(t);

  const alphaDir = path.join(fakeHome, 'alpha-app');
  const betaDir = path.join(fakeHome, 'beta-tool');
  await fs.mkdir(alphaDir, { recursive: true });
  await fs.mkdir(path.join(betaDir, '.git'), { recursive: true });
  await fs.writeFile(path.join(alphaDir, 'STATUS.md'), '# Alpha App\n\n- now: Build setup flow\n', 'utf8');

  let aiCalls = 0;
  async function script() {
    aiCalls += 1;
    return 'Should not be called for local chooser.';
  }

  const app = await startAsk(t, {
    script,
    modules: [work, createProgressModule({ projectsHome: fakeHome }), reminders],
  });
  await app.call('work/settings', { isOn: true });
  const { modules: mods } = await app.call('choices/modules');
  await app.call('choices/modules', {
    modules: mods.map(({ ready: _ready, ...one }) => (['progress', 'reminders'].includes(one.id) ? { ...one, on: true } : one)),
  });

  const browser = await openBrowser();
  t.after(() => browser.close());
  const before = `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`;
  const page = await browser.page(`${app.origin}/`, { before, width: 1440, height: 900 });

  await openGettingStarted(page);
  await page.until(() => document.querySelector('#brief-setup-projects'));
  assert.ok(await page.run(() => Boolean(document.querySelector('#brief-setup-tasks'))));
  assert.ok(await page.run(() => Boolean(document.querySelector('#brief-add-reminder'))));
  assert.ok(await page.run(() => Boolean(document.querySelector('#brief-shape-try'))));

  await page.click('#brief-setup-projects');
  await page.until(() => document.querySelector('#project-chooser-form .pr-chooser-row'));

  // Nothing pre-ticked, missing STATUS.md is shown, and no AI was called at all.
  const chooserState = await page.run(() => {
    const boxes = [...document.querySelectorAll('#project-chooser-form input[name="pick"]')];
    const missing = [...document.querySelectorAll('#project-chooser-form .pr-chooser-missing')].map((el) => el.textContent);
    const submitLabel = document.querySelector('#project-chooser-form button[type="submit"]')?.textContent?.trim();
    return { total: boxes.length, checked: boxes.filter((b) => b.checked).length, missing, submitLabel };
  });
  assert.equal(chooserState.total, 2);
  assert.equal(chooserState.checked, 0);
  assert.equal(chooserState.missing.length, 1);
  assert.equal(chooserState.missing[0], 'No project status file yet. You can add one later.');
  assert.equal(chooserState.submitLabel, 'Add selected projects');
  assert.equal(aiCalls, 0);
  assert.deepEqual(app.seen, []);

  // Nothing has been added yet before the person ticks and submits.
  assert.equal((await app.call('progress/list')).projects.length, 0);

  // Choose the folder without a status file and submit.
  await page.click('#project-chooser-form .pr-chooser-row:has(.pr-chooser-missing) input[name="pick"]');
  await page.click('#project-chooser-form button[type="submit"]');
  await page.until(() => !document.querySelector('#project-chooser-form'));

  const afterAdd = await app.call('progress/list');
  assert.equal(afterAdd.projects.length, 1);
  assert.equal(afterAdd.projects[0].folder, await fs.realpath(betaDir));
  // Never created STATUS.md silently in betaDir.
  await assert.rejects(() => fs.access(path.join(betaDir, 'STATUS.md')));
  assert.equal(aiCalls, 0);
  assert.deepEqual(page.problems, []);
});

test('page flow: Add today’s first task opens chat with visible prompt and adds task via update_work', { skip: NO_BROWSER }, async (t) => {
  async function script({ text, use }) {
    if (text.includes('Finish the draft')) {
      await use('list_work', {});
      await use('update_work', {
        tasks: [{ id: 'finish-draft', title: 'Finish the draft', doneLooksLike: 'Draft reviewed and ready to send.', state: 'todo', when: 'today' }],
      });
      return 'Added to today.';
    }
    return 'Ready.';
  }

  const fakeHome = await projectHome(t);
  const app = await startAsk(t, { script, modules: [work, createProgressModule({ projectsHome: fakeHome }), reminders] });
  await app.call('work/settings', { isOn: true });
  const { modules: mods } = await app.call('choices/modules');
  await app.call('choices/modules', {
    modules: mods.map(({ ready: _ready, ...one }) => (['progress', 'reminders'].includes(one.id) ? { ...one, on: true } : one)),
  });

  const browser = await openBrowser();
  t.after(() => browser.close());
  const before = `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`;
  const page = await browser.page(`${app.origin}/`, { before, width: 1440, height: 900 });

  await openGettingStarted(page);
  await page.until(() => document.querySelector('#brief-setup-tasks'));
  await page.click('#brief-setup-tasks');
  await page.until((expected) => document.querySelector('#ask-input')?.value === expected, FIRST_TASK_PROMPT);
  assert.ok(await page.run(() => Boolean(document.querySelector('.ask-example-label'))));

  await page.click('#ask-input');
  await page.type(' Finish the draft');
  await page.press('Enter');
  await page.until(() => document.body.textContent.includes('Finish the draft'));
  await page.until(() => document.querySelector('.gs-row[data-step="task"][data-done="true"] .gs-result')?.textContent.includes('Finish the draft'));
  assert.equal((await app.call('items')).modules.work.lastAdded.title, 'Finish the draft');
  assert.deepEqual(page.problems, []);
});
