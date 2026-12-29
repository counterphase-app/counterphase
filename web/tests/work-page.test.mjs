/** Today and Projects in the Brief: ticking, moving, proposals, a server that is away, and how it looks. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import { groupOf } from '../server/modules/work/days.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { browserTimeZone } from '../src/places/brief/page.js';
import { hidePart, movePart, partsOf } from '../src/places/brief/parts.js';
import { leftFrom, projectsOf } from '../src/places/work/model.js';
import { workSlice } from '../src/places/work/state.js';
import { renderProjects, renderTasksWidget, renderToday } from '../src/places/work/views.js';
import { hasUnsavedText } from '../src/shared/drafts.js';
import { NO_BROWSER } from './browser.mjs';
import { until } from './server-mail-helpers.mjs';
import { openNewPage, openNewServer } from './new-server-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const SHOTS = process.env.COUNTERPHASE_SHOTS;
const NOW = Date.now();
const head = () => '';
const stateWith = (work, more = {}) => ({ section: 'feed', work: { unsent: {}, open: ['week', 'later'], isAdding: false, error: '' }, server: { work: { today: '2026-12-14', tasks: [], projects: [], hasTasks: true, ...work }, ...more } });
const task = (more) => ({ id: 'work-1', title: 'Water the plants', state: 'todo', group: 'today', when: { span: 'today', day: '2026-12-14' }, from: 'Claude Code', agent: 'a1', heardAt: NOW, createdAt: NOW, ...more });

test('words of an agent are only ever text', () => {
  const evil = '"><img src=x onerror=alert(1)>';
  const all = Object.fromEntries(['title', 'project', 'from', 'thread', 'now', 'next', 'needs'].map((name) => [name, evil]));
  const groups = ['today', 'left', 'proposed', 'week', 'later'].map((group, at) => task({ ...all, id: `work-${at}`, group, isWaiting: true }));
  const state = stateWith({ tasks: groups, projects: [{ ...all, id: 'p', state: 'running' }, { id: 'q', title: 'Q', state: 'finished', doneBy: 'agent', from: evil }], list: { lost: [{ id: 'l', title: evil }] } });
  for (const html of [renderToday(state, head), renderProjects(state, head), renderTasksWidget(state)]) {
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /&lt;img/);
  }
});

test('without tasks there is nothing, and what is known about a task is said', () => {
  assert.equal(renderToday(stateWith({ hasTasks: false }), head), '');
  assert.equal(renderProjects(stateWith({}), head), '');
  const html = (more) => renderToday(stateWith({ tasks: [task(more)] }), ({ note }) => note);
  assert.match(html({ state: 'done', doneBy: 'agent' }), /1 of 1 done[\s\S]*Claude Code says done/);
  assert.doesNotMatch(html({ state: 'done', doneBy: 'person' }), /says done/);
  assert.match(html({ isWaiting: true }), /Waiting for Claude Code/);
  assert.match(html({ isWaiting: true, link: 'https://site.example/' }), /waiting for update/);
  assert.match(html({ notToldAt: 1 }), /Claude Code was not told/);
  assert.match(html({ group: 'left', when: { span: 'today', day: '2026-12-13' } }), /Left from yesterday/);
  assert.deepEqual(['2026-12-13', '2026-12-11', '2026-12-01'].map((day) => leftFrom(day, '2026-12-14')), ['yesterday', 'Friday', '1 December']);
});

test('each group shows twenty, and says how many more there are', () => {
  const many = ['today', 'left', 'week'].flatMap((group) => Array.from({ length: 300 }, (_, n) => task({ id: `${group}-${n}`, group, title: `${group} ${n}` })));
  const state = stateWith({ tasks: many });
  const rows = () => renderToday(state, head).match(/<li class="work-row/g).length;
  assert.equal(rows(), 60);
  assert.equal(renderToday(state, head).match(/>280 more</g).length, 3);
  state.work.open.push('all-today');
  assert.equal(rows(), 340);
});

test('a tick that could not be given to one line of the list is said', () => {
  const html = renderToday(stateWith({ list: { lost: [{ id: 'work-9', title: 'Call back' }, { id: 'work-8', title: '' }] } }), head);
  assert.match(html, /Which “Call back” did you change\?[\s\S]*Do it again[\s\S]*Which task in your list/);
  assert.match(html, /data-action="forget-lost" data-id="work-9"/);
});

test('“Today” keeps the day on which it was pressed, also when it arrives after midnight', async () => {
  const sent = [];
  let isAway = true;
  const state = { server: { work: { today: '2026-12-14', zone: browserTimeZone(), tasks: [task({ group: 'later' })] } }, undoStack: [] };
  const core = { state, own: { activeAdapter: { callFeature: async (path, body) => { if (isAway) throw new Error('away'); sent.push(body); return {}; } } }, notify() {}, showServerProblem() {}, setToast() {}, actions: { syncServer: async () => {} } };
  const slice = workSlice(core);
  await slice.planTask('work-1', 'today');
  assert.equal(hasUnsavedText({ querySelector: () => null }, state), true, 'Closing the page warns.');
  isAway = false;
  state.server = { work: { ...state.server.work, today: '2026-12-15' } };
  core.applyWork(state.server.work);
  await until(() => !Object.keys(state.work.unsent).length);
  assert.deepEqual(sent, [{ id: 'work-1', when: 'today', day: '2026-12-14' }]);
  assert.equal(groupOf({ span: 'today', day: sent[0].day }, '2026-12-15'), 'left');
  assert.equal(hasUnsavedText({ querySelector: () => null }, state), false);
});

test('projects of agents and of folders are one list, with what waits for the person first and a quiet one marked', () => {
  const step = (state, title) => ({ state, title });
  const state = stateWith({ projects: [{ id: 'a', title: 'Garden', state: 'running', agent: 'a1', heardAt: NOW - 5 * 86_400_000 }, { id: 'b', title: 'Attic', state: 'waiting', agent: 'a1', heardAt: NOW - 1000 }] }, { progress: { on: true, projects: [{ id: 'f', title: 'Book stall', updated: NOW, steps: [step('now', 'Winter hours'), step('todo', 'Check on phones')], needs: [{ title: 'Which form?' }] }, { id: 'g', title: 'Over', finished: true, steps: [] }] } });
  assert.deepEqual(projectsOf(state, NOW).map(({ title, next }) => [title, next]), [['Book stall', 'Check on phones'], ['Attic', undefined], ['Garden', undefined]]);
  assert.match(renderProjects(state, ({ note }) => note), /2 wait for you[\s\S]*Last heard 5 days ago/);
});

test('each part can be moved and hidden, and a part of a newer version finds its place', () => {
  const state = (parts) => ({ server: { brief: { choices: { parts } } } });
  const ids = (parts) => partsOf(state(parts)).map(({ id }) => id);
  assert.deepEqual(ids(null), ['needs', 'pinned', 'tasks', 'today', 'reminders', 'projects', 'picks', 'deliveries', 'journal', 'social', 'trending']);
  assert.deepEqual(ids({ order: ['picks', 'needs', 'newer'], hidden: [] }), ['picks', 'deliveries', 'journal', 'social', 'trending', 'needs', 'pinned', 'tasks', 'today', 'reminders', 'projects']);
  assert.deepEqual(movePart(state(null), 'projects', 'tasks').order.slice(0, 4), ['needs', 'pinned', 'projects', 'tasks']);
  const oldDefault = { order: ['needs', 'deliveries', 'tasks', 'projects', 'reminders', 'journal', 'pinned', 'today', 'picks'], hidden: ['picks'] };
  assert.deepEqual(ids(oldDefault), ids(null));
  assert.equal(partsOf(state(oldDefault)).find(({ id }) => id === 'picks').isHidden, true);
  assert.deepEqual(hidePart(state(oldDefault), 'picks', false).hidden, []);
});

async function connectAgent(app, program = 'Claude Code', { isApproved = true } = {}) {
  const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
  const key = crypto.randomBytes(32).toString('base64url');
  await fetch(app.origin + CONTROL_AGENT_PATH, { method: 'POST', headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ program, place: '~/.claude' }) });
  const { id } = (await app.person(SERVER_API.items)).body.modules.agents.list.find(({ state }) => state === 'waiting');
  if (isApproved) await app.person('/api/work/settings', { isOn: true, agent: id });
  return { id, send: async (body) => (await app.agent('/api/work/update', body, { [AGENT_HEADER]: key })).body, list: async () => (await app.agent('/api/work/list', undefined, { [AGENT_HEADER]: key })).body };
}
const yesterday = new Date(NOW - 86_400_000 - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const LONG = 'Ask the very patient people of the botanical society whether the unpronounceable Amorphophallustitanumgreenhouseapplication can wait until spring';

test('the Brief on a laptop and a phone: tick, undo, move, keep, plan, add and hide, with the keyboard', { skip: NO_BROWSER }, async (t) => {
  const folder = await tempDir(t);
  await fs.writeFile(path.join(folder, 'STATUS.md'), '# Book stall website\n\nGoal: Spring list online by March.\n\n## Steps\n\n- now: Winter opening hours\n- todo: Check on three phones\n');
  const app = await openNewServer(t);
  const page = await openNewPage(t, app);
  await page.until(() => !document.querySelector('#part-tasks') && !document.querySelector('#part-projects'));
  const claude = await connectAgent(app);
  await app.person('/api/progress/add', { folder });
  const { body: { modules } } = await app.person('/api/choices/modules');
  await app.person('/api/choices/modules', { modules: modules.map(({ ready: _ready, ...one }) => (one.id === 'progress' ? { ...one, on: true } : one)) });
  const DONE = 'Checked and complete.';
  await claude.send({
    tasks: [
      { id: 'plants', title: 'Water the plants', doneLooksLike: DONE, when: 'today', place: 1, project: 'Garden' }, { id: 'map', title: 'Draw the map for the walk', doneLooksLike: DONE, when: 'today', place: 2, state: 'doing', due: '2026-12-31' },
      { id: 'long', title: LONG, doneLooksLike: DONE, when: 'today', place: 3, thread: 'Greenhouse plans' }, { id: 'photos', title: 'Make the photos smaller', doneLooksLike: DONE, when: 'today', state: 'done' }, { id: 'gate', title: 'Oil the gate', doneLooksLike: DONE, when: 'today', day: yesterday },
      { id: 'library', title: 'Bring the books back', doneLooksLike: DONE, state: 'proposed' }, { id: 'shed', title: 'Paint the shed', doneLooksLike: DONE, when: 'week' }, { id: 'bench', title: 'Find a bench', doneLooksLike: DONE },
    ],
    projects: [{ id: 'garden', title: 'Garden', doneLooksLike: DONE, now: 'The beds are dug', next: 'Buy seeds' }, { id: 'walk', title: 'Village walk', doneLooksLike: DONE, state: 'waiting', now: 'Two routes are ready', needs: 'Choose the long or the short route' }, { id: 'cards', title: 'Postcards', doneLooksLike: DONE, state: 'paused', next: 'Print a test' }],
  });
  await page.until(() => document.querySelectorAll('[aria-labelledby="part-projects"] .work-row').length === 4);
  const shot = async (name) => {
    if (!SHOTS) return;
    // After the colours have changed.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await page.picture(path.join(SHOTS, `${name}.png`));
  };
  for (const [width, height, isDark] of [[1440, 1300, false], [1440, 1300, true], [390, 844, false], [390, 844, true]]) {
    await page.resize(width, height);
    await page.media({ 'prefers-color-scheme': isDark ? 'dark' : 'light' });
    assert.ok(await page.run(() => document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll('.work-row *')].every((one) => one.getBoundingClientRect().right <= window.innerWidth + 1)), `${width} is too wide`);
    for (const part of width === 390 ? ['tasks', 'projects'] : ['tasks']) {
      await page.run((id) => document.getElementById(`part-${id}`).closest('section').scrollIntoView({ block: 'start' }), part);
      await shot(`brief-${width}-${isDark ? 'dark' : 'light'}-${part}`);
    }
  }
  await page.resize(1440, 1300);
  await page.media({ 'prefers-color-scheme': 'light' });
  const titles = () => page.run(() => [...document.querySelectorAll('.work-box [role="checkbox"]')].map((one) => one.getAttribute('aria-label')));
  const note = (text) => page.until((wanted) => document.querySelector('[aria-labelledby="part-tasks"] .part-note')?.textContent === wanted, text);
  await note('1 of 4 done');

  // With the keyboard, and the focus stays on it.
  await page.run(() => document.querySelector('[role="checkbox"][aria-label="Water the plants"]').focus());
  await page.press(' ');
  await note('2 of 4 done');
  assert.equal(await page.run(() => document.activeElement?.getAttribute('aria-label')), 'Water the plants');
  assert.equal((await claude.list()).changes[0].value, 'done');
  // Done waits for nobody, and the name is said once.
  await page.until(() => document.querySelector('.work-row.is-done'));
  const doneRow = await page.run(() => document.querySelector('.work-row.is-done').textContent);
  assert.doesNotMatch(doneRow, /Waiting for/);
  assert.equal(doneRow.split('Claude Code').length - 1, 1, doneRow);
  await page.run(() => document.activeElement.blur());
  await page.until(() => document.querySelector('[data-action="undo"]'));
  await page.click('[data-action="undo"]');
  await note('1 of 4 done');

  const choose = async (label, entry) => {
    await page.run((name) => document.querySelector(`[aria-label="${name}"]`).focus(), label);
    await page.press('Enter');
    await page.until(() => document.querySelector('.pop'));
    await page.run((name) => [...document.querySelectorAll('.pop button')].find((one) => one.textContent.trim().startsWith(name)).click(), entry);
  };
  await choose('More for Draw the map for the walk', 'Move up');
  await page.until(() => document.querySelectorAll('.work-box [role="checkbox"]')[1]?.getAttribute('aria-label').startsWith('Draw'));
  await choose('More for Draw the map for the walk', 'Not today');
  await note('1 of 3 done');
  assert.ok(!(await titles()).includes('Draw the map for the walk'));

  await page.click('[aria-label="Today: Oil the gate"]');
  await note('1 of 4 done');
  await page.click('[aria-label="Keep: Bring the books back"]');
  await page.until(() => !document.querySelector('[aria-label="Keep: Bring the books back"]'));
  await page.click('#work-fold-later');
  await page.until(() => document.querySelector('[role="checkbox"][aria-label="Bring the books back"]'));

  await page.run(() => { const field = document.getElementById('add-task-title'); field.focus(); field.value = 'Sweep <b>the</b> path'; });
  await page.press('Enter');
  await page.until(() => document.querySelector('[role="checkbox"][aria-label="Sweep <b>the</b> path"]') && !document.getElementById('add-task-title').value);
  await note('1 of 5 done');

  await choose('Move or hide Projects', 'Move up');
  await page.until(() => document.querySelector('#part-projects').compareDocumentPosition(document.querySelector('#part-tasks')) & 4);
  await choose('Move or hide Projects', 'Hide');
  await page.until(() => !document.querySelector('#part-projects'));
  await page.goTo(`${app.origin}/settings#brief.parts`);
  await page.until(() => document.querySelector('#brief-part-projects') && !document.querySelector('#brief-part-projects').checked);
  await page.click('#brief-part-projects');
  await page.until(() => document.querySelector('#brief-part-projects').checked);
  await page.goTo(`${app.origin}/mail`);
  await page.until(() => document.querySelector('.work-widget .work-tick'));
  await shot('widget');

  // Removing the agent asks what happens to what it sent.
  await page.goTo(`${app.origin}/settings#privacy.connected`);
  await page.until(() => document.querySelector('[data-action="remove-agent"]'));
  await page.click('[data-action="remove-agent"]');
  await page.until(() => /sent 11 tasks and projects/.test(document.querySelector('.pop')?.textContent));
  await shot('remove-agent');
  await page.run(() => document.querySelectorAll('.pop button')[0].click());
  await page.until(() => document.querySelector('.agent-list .is-off'));
  assert.equal((await app.person(SERVER_API.items)).body.modules.work.projects.length, 3);
  assert.deepEqual(page.problems, []);
});

/** A new person, who just started and is asked what the Brief may have. */
async function openFirstBrief(t) {
  const dataDir = await tempDir(t);
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'modules', 'start.json'), '{"asksAccounts":true}');
  const app = await openNewServer(t, { dataDir });
  const modules = async () => (await app.person(SERVER_API.items)).body.modules;
  return { app, dataDir, modules };
}

test('the first Brief asks about tasks, and one yes lets the agent in and switches it on', { skip: NO_BROWSER }, async (t) => {
  const { app, modules } = await openFirstBrief(t);
  const claude = await connectAgent(app, 'Claude Code', { isApproved: false });
  await connectAgent(app, 'Codex', { isApproved: false });
  const page = await openNewPage(t, app);
  await page.until(() => document.querySelector('#work-yes'));
  for (const [width, isDark] of [[1440, false], [390, true]]) {
    await page.resize(width, 900);
    await page.media({ 'prefers-color-scheme': isDark ? 'dark' : 'light' });
    assert.ok(await page.run(() => document.documentElement.scrollWidth <= window.innerWidth));
    if (SHOTS) { await new Promise((resolve) => setTimeout(resolve, 500)); await page.picture(path.join(SHOTS, `first-${width}.png`)); }
  }
  await page.run(() => document.querySelector('#work-yes').focus());
  await page.press('Enter');
  await page.until(() => document.querySelectorAll('.pop button').length === 2);
  await page.run(() => [...document.querySelectorAll('.pop button')].find((one) => one.textContent.includes('Claude Code')).click());
  await page.until(() => /Switched on/.test(document.querySelector('[data-key="first-work"]')?.textContent));
  const { agents, work } = await modules();
  assert.deepEqual([work.isOn, agents.list.map(({ name, state }) => [name, state]).sort()], [true, [['Claude Code', 'approved'], ['Codex', 'waiting']]]);
  assert.equal((await claude.send({ tasks: [{ id: 'plants', title: 'Water the plants', doneLooksLike: 'Pots watered.', when: 'today' }] })).stored.length, 1);
  // It shows at once, also in a page that was open all the time.
  const sentAt = Date.now();
  await page.until(() => document.querySelector('[role="checkbox"][aria-label="Water the plants"]'));
  await claude.send({ tasks: [{ id: 'oars', title: 'Buy new oars', doneLooksLike: 'Oars ordered.', when: 'today' }] });
  await page.until(() => document.querySelector('[role="checkbox"][aria-label="Buy new oars"]'));
  assert.ok(Date.now() - sentAt < 4000, `${Date.now() - sentAt} ms`);
  // And off again in Settings.
  await page.goTo(`${app.origin}/settings#brief.work`);
  await page.until(() => document.querySelector('#work-scope')?.value === 'new_chats');
  await page.run(() => {
    const select = document.querySelector('#work-scope');
    select.value = 'off';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.until(() => document.querySelector('#work-scope')?.value === 'off');
  await until(async () => !(await modules()).work.isOn);
  assert.match((await claude.send({ tasks: [{ id: 'b', title: 'B', doneLooksLike: 'Done.' }] })).message, /did not switch on/);
  assert.deepEqual(page.problems, []);
});

test('“Not now” leaves no trace, and is not asked again', { skip: NO_BROWSER }, async (t) => {
  const { app, dataDir, modules } = await openFirstBrief(t);
  await connectAgent(app, 'Claude Code', { isApproved: false });
  const page = await openNewPage(t, app);
  await page.until(() => document.querySelector('#work-yes'));
  const before = await modules();
  await page.click('[data-action="first-read"]');
  await page.until(() => !document.querySelector('.first-brief'));
  await until(async () => !(await modules()).start.asksAccounts);
  const after = await modules();
  assert.deepEqual([after.start.asksAccounts, after.work, after.agents.list.map(({ state }) => state)], [false, before.work, ['waiting']]);
  const saved = await fs.readFile(path.join(dataDir, 'modules', 'work.json'), 'utf8').catch(() => '{}');
  assert.doesNotMatch(saved, /"isOn":true/);
  assert.equal(await fs.readFile(path.join(dataDir, 'modules', 'start.json'), 'utf8').then((text) => JSON.parse(text).asksAccounts), false);
  await page.goTo(`${app.origin}/`);
  await page.until(() => document.querySelector('.greet'));
  assert.equal(await page.run(() => document.querySelector('#work-yes')), null);
  await page.goTo(`${app.origin}/settings#brief.work`);
  await page.until(() => document.querySelector('#work-scope')?.value === 'off');
});

test('a Markdown list is chosen in Settings, and a tick in it waits for an update', { skip: NO_BROWSER }, async (t) => {
  const app = await openNewServer(t, { dataDir: await tempDir(t) });
  await connectAgent(app);
  const file = path.join(await tempDir(t), 'tasks.md');
  const { today } = (await app.person(SERVER_API.items)).body.modules.work;
  await fs.writeFile(file, `## Garden\n- [ ] Order seeds \`today:${today}#1\`\n## Work\n- [ ] Plan the bridge \`today:${today}#2\`\n`);
  const page = await openNewPage(t, app, '/settings#brief.work');
  await page.until(() => document.querySelector('#work-file-path'));
  await page.run((value) => { const field = document.querySelector('#work-file-path'); field.focus(); field.value = value; }, file);
  await page.press('Enter');
  await page.until(() => document.querySelector('#work-list-agent')?.options.length === 2 && document.querySelectorAll('[data-action="close-section"]').length === 2);
  await page.run(() => { const field = document.querySelector('#work-list-agent'); field.selectedIndex = 1; field.dispatchEvent(new Event('change', { bubbles: true })); });
  await until(async () => (await app.person(SERVER_API.items)).body.modules.work.list.agent);
  if (SHOTS) { await page.run(() => document.querySelector('#work-list-agent').scrollIntoView({ block: 'center' })); await page.picture(path.join(SHOTS, 'list-settings.png')); }
  await page.goTo(`${app.origin}/`);
  await page.until(() => document.querySelector('[role="checkbox"][aria-label="Order seeds"]'));
  assert.doesNotMatch(await page.run(() => document.body.innerText), /bridge/);
  await page.click('[role="checkbox"][aria-label="Order seeds"]');
  await page.until(() => document.querySelector('.work-row.is-done'));
  assert.doesNotMatch(await page.run(() => document.querySelector('.work-row.is-done').textContent), /waiting for/i);
  if (SHOTS) await page.picture(path.join(SHOTS, 'list-brief.png'));
  // The same words twice, so nobody can tell any more which one was meant.
  const twice = `## Garden\n- [ ] Call back \`today:${today}#1\`\n- [ ] Call back \`today:${today}#2\`\n##Letters\n- [ ] Plan the bridge \`today:${today}#2\`\n`;
  await fs.writeFile(file, twice);
  const work = async () => (await app.person(SERVER_API.items)).body.modules.work;
  await until(async () => (await work()).tasks.length === 3);
  await page.goTo(`${app.origin}/`);
  await page.until(() => document.querySelectorAll('[role="checkbox"][aria-label="Call back"]').length === 2);
  await page.click('[role="checkbox"][aria-label="Call back"]');
  await until(async () => (await work()).tasks.some(({ state }) => state === 'done'));
  await fs.writeFile(file, twice.replace(`- [ ] Call back \`today:${today}#1\`\n`, ''));
  await until(async () => (await work()).list.lost.length);
  await page.goTo(`${app.origin}/`);
  await page.until(() => document.querySelector('[data-action="forget-lost"]'));
  assert.equal(await page.run(() => document.querySelector('.work-row.is-done')), null);
  if (SHOTS) await page.picture(path.join(SHOTS, 'lost.png'));
  await page.click('[data-action="forget-lost"]');
  await page.until(() => !document.querySelector('[data-action="forget-lost"]'));
  await page.goTo(`${app.origin}/settings#brief.work`);
  await page.until(() => /One task is private too/.test(document.body.innerText));
  assert.deepEqual(page.problems, []);
});

test('a tick while the server restarts says so, and is saved as soon as it answers', { skip: NO_BROWSER }, async (t) => {
  const dataDir = await tempDir(t);
  const app = await openNewServer(t, { dataDir });
  await app.person('/api/work/add', { title: 'Water the plants' });
  const page = await openNewPage(t, app);
  await page.until(() => document.querySelector('.work-tick'));
  await page.run(async ([header, token]) => {
    const { rememberBrowser } = await import('/src/adapter/rememberedBrowser.js');
    await rememberBrowser({ call: async (url, body) => (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', [header]: token }, body: JSON.stringify(body) })).json() });
  }, [SERVER_API.tokenHeader, app.token]);
  await app.close();
  await page.click('.work-tick');
  await page.until(() => /Not saved yet/.test(document.querySelector('.work-box')?.textContent) && document.querySelector('.work-tick').getAttribute('aria-checked') === 'true');
  if (SHOTS) await page.picture(path.join(SHOTS, 'away.png'));
  const warns = () => page.run(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  assert.equal(await warns(), true, 'It asks before the tab closes.');
  const again = await openNewServer(t, { dataDir, port: app.port });
  await page.until(() => !/Not saved yet/.test(document.querySelector('.work-box')?.textContent));
  assert.equal((await again.person(SERVER_API.items)).body.modules.work.tasks[0].state, 'done');
  assert.equal(await warns(), false);
});
