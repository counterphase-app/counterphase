/** P3 C: Tasks, projects and reminders are visible in the menu and Brief after setup when chosen, with quiet one-line actions when empty. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import agents from '../server/modules/agents/index.mjs';
import progress from '../server/modules/progress/index.mjs';
import reminders from '../server/modules/reminders/index.mjs';
import work from '../server/modules/work/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { chosenSections, placesFrom } from '../src/frame/placeList.js';
import { renderBrief } from '../src/places/brief/views.js';
import { renderProjects, renderToday } from '../src/places/work/views.js';
import { openNew } from './start-helpers.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ALL_SECTIONS = ['today', 'mail', 'reading', 'video', 'social', 'podcast', 'event', 'saved', 'note', 'progress'];

test('fresh setup with tasks chosen turns on Projects in the menu, without and with an agent', async (t) => {
  const app = await openNew(t, { also: [agents, work, progress, reminders] });
  const use = { mail: true, calendar: true, articles: true, podcasts: true, video: true, social: true, tasks: true };
  assert.equal((await app.person('/api/start/begin', { topics: [], feeds: [], ai: null, use, agent: '' })).status, 200);
  assert.equal((await app.person('/api/start/finish', {})).status, 200);
  const { body: { modules } } = await app.person('/api/choices/modules');
  assert.equal(modules.find((m) => m.id === 'progress')?.on, true);
  assert.equal(modules.find((m) => m.id === 'reminders')?.on, true);

  const sections = chosenSections({ visibleSectionIds: ALL_SECTIONS, chosen: { modules }, items: [], ready: true }, true);
  const places = placesFrom(sections, { modules });
  assert.ok(places.some((p) => p.id === 'progress' && p.label === 'Projects'), 'Projects appears in the menu');
  assert.ok(places.some((p) => p.id === 'calendar' && p.label === 'Calendar'), 'Calendar appears in the menu');
});

test('fresh setup with tasks unchecked keeps Projects off and out of the menu', async (t) => {
  const app = await openNew(t, { also: [agents, work, progress, reminders] });
  const use = { mail: true, calendar: true, articles: true, podcasts: true, video: true, social: true, tasks: false };
  assert.equal((await app.person('/api/start/begin', { topics: [], feeds: [], ai: null, use, agent: '' })).status, 200);
  assert.equal((await app.person('/api/start/finish', {})).status, 200);
  const { body: { modules } } = await app.person('/api/choices/modules');
  assert.equal(modules.find((m) => m.id === 'progress')?.on, false);

  const sections = chosenSections({ visibleSectionIds: ALL_SECTIONS, chosen: { modules }, items: [], ready: true }, true);
  const places = placesFrom(sections, { modules });
  assert.ok(!places.some((p) => p.id === 'progress'), 'Projects stays out of the menu when unchecked');
});

test('Brief offers setup actions for empty Tasks, Projects and Reminders and respects dismissed steps', () => {
  const head = ({ note }) => `<h2>HEAD${note ? ` ${note}` : ''}</h2>`;
  const offState = {
    isServerMode: true, section: 'today', place: { id: 'brief' }, query: '', statusFilter: 'active', items: [], visibleItems: [], places: [],
    view: { density: {}, folded: [], whole: [] },
    start: { asksAccounts: false, asks: [] },
    work: { unsent: {}, open: [], isAdding: false, error: '' },
    chosen: { modules: [{ id: 'reminders', on: false }, { id: 'progress', on: false }] },
    reminders: { open: [], done: [], lists: [], suggestions: [] },
    server: { work: { today: '2026-12-14', tasks: [], projects: [], isOn: false, hasTasks: false }, progress: { on: false, projects: [] }, checks: [], brief: { choices: {} }, layout: { versions: [], suggestions: [] } },
  };
  assert.equal(renderToday(offState, head), '');
  assert.equal(renderProjects(offState, head), '');

  const onState = {
    ...offState,
    chosen: { modules: [{ id: 'reminders', on: true }, { id: 'progress', on: true }] },
    server: { ...offState.server, work: { ...offState.server.work, isOn: true }, progress: { on: true, folders: [], projects: [] }, agents: { list: [] } },
  };
  const briefHtml = renderBrief(onState);
  assert.match(briefHtml, /Getting started/);
  assert.match(briefHtml, /0 of 4/);
  assert.match(briefHtml, /data-action="brief-setup-tasks"[^>]*><span class="gs-action-label">Try it</);
  assert.match(briefHtml, /data-action="brief-add-reminder"[^>]*><span class="gs-action-label">Try it</);
  assert.match(briefHtml, /data-action="brief-setup-projects"[^>]*><span class="gs-action-label">Choose folders</);
  assert.match(briefHtml, /data-action="brief-shape-try"[^>]*><span class="gs-action-label">Show me</);
  const dismissedHtml = renderBrief({ ...onState, gettingStarted: { dismissed: ['task', 'reminder', 'projects'] } });
  assert.doesNotMatch(dismissedHtml, /data-action="brief-(?:setup-tasks|setup-projects|add-reminder)"/);
  assert.match(dismissedHtml, /data-action="brief-shape-try"/);
  assert.doesNotMatch(briefHtml, /Counterphase looks for project folders on this computer/);
  // One sunk panel, not separate cards
  assert.equal((briefHtml.match(/class="brief-getting-started"/g) || []).length, 1);

  // The setup panels follow the Brief content, with Getting started first.
  const article = { id: 'a1', kind: 'reading', title: 'An article', sourceLabel: 'Museum Weekly', timestampLabel: '10m ago', status: 'active', date: Date.now() };
  const firstState = {
    ...onState,
    felt: {},
    start: { asksAccounts: true, asks: ['mail', 'calendar'], mail: { accounts: 0 }, calendar: { accounts: 0 } },
    items: [article],
    visibleItems: [article],
  };
  const firstHtml = renderBrief(firstState);
  assert.match(firstHtml, /class="page-end"[\s\S]*class="brief-setup"[\s\S]*class="brief-getting-started"[\s\S]*class="first-brief"/);

  // Each step ticks independently from real state and removes its action button without moving order.
  const withAgentTask = { ...onState, server: { ...onState.server, work: { ...onState.server.work, hasTasks: true, hasAgentTask: true, tasks: [{ id: 't1', title: 'Water plants', agent: 'ask', from: 'Ask', state: 'todo', when: { span: 'today', day: '2026-12-14' } }] } } };
  const withTaskHtml = renderBrief(withAgentTask);
  assert.match(withTaskHtml, /1 of 4/);
  assert.doesNotMatch(withTaskHtml, /id="brief-setup-tasks"/);
  assert.match(withTaskHtml, /id="brief-setup-projects"/);
  assert.match(withTaskHtml, /id="brief-add-reminder"/);

  const withProject = { ...onState, server: { ...onState.server, progress: { on: true, folders: [{ id: 'p1', folder: '/tmp/garden' }], projects: [{ id: 'p1', title: 'Garden', state: 'active' }] } } };
  const withProjectHtml = renderBrief(withProject);
  assert.match(withProjectHtml, /1 of 4/);
  assert.match(withProjectHtml, /id="brief-setup-tasks"/);
  assert.doesNotMatch(withProjectHtml, /id="brief-setup-projects"/);
  assert.match(withProjectHtml, /id="brief-add-reminder"/);

  // Upcoming reminder (not in Needs you) renders cleanly; due reminder already in Needs you does not duplicate.
  const withUpcoming = {
    ...onState,
    reminders: { ...onState.reminders, open: [{ id: 'r1', title: 'Book train ticket', due: 'Tomorrow' }] },
  };
  const upcomingHtml = renderBrief(withUpcoming);
  assert.match(upcomingHtml, /Book train ticket/);
  assert.doesNotMatch(upcomingHtml, /id="brief-add-reminder"/);
  assert.match(upcomingHtml, /id="brief-setup-tasks"/);
  assert.match(upcomingHtml, /id="brief-setup-projects"/);

  // Once all 4 steps are already done on a fresh open (stayThisVisit false), Getting started is gone.
  const allFilled = {
    ...withUpcoming,
    felt: { a1: 'more' },
    server: {
      ...withUpcoming.server,
      work: withAgentTask.server.work,
      progress: withProject.server.progress,
    },
  };
  assert.doesNotMatch(renderBrief(allFilled), /brief-getting-started/);

  const alreadyInNeeds = {
    ...withUpcoming,
    server: { ...withUpcoming.server, needs: [{ id: 'reminder:r1', kind: 'reminder', title: 'Book train ticket', detail: 'Due now' }] },
  };
  assert.doesNotMatch(renderBrief(alreadyInNeeds), /id="part-reminders"/);

  // When more than 6 upcoming reminders exist, Brief Reminders shows 5 and a "N more" row that expands in place.
  const manyReminders = {
    ...withUpcoming,
    reminders: { open: Array.from({ length: 7 }, (_, i) => ({ id: `r${i + 1}`, title: `Reminder ${i + 1}`, due: 'Tomorrow' })) },
  };
  const cappedRemHtml = renderBrief(manyReminders);
  assert.match(cappedRemHtml, /Reminder 5/);
  assert.doesNotMatch(cappedRemHtml, /Reminder 6/);
  assert.match(cappedRemHtml, /data-action="show-whole" data-id="brief:reminders">2 more<\/button>/);
  const expandedRemHtml = renderBrief({ ...manyReminders, view: { ...manyReminders.view, whole: ['brief:reminders'] } });
  assert.match(expandedRemHtml, /Reminder 7/);
  assert.doesNotMatch(expandedRemHtml, /data-id="brief:reminders"/);
});

test('plugin instructions cover tasks, projects and reminders without asking again', async () => {
  for (const rel of ['packaging/plugin/skills/counterphase/SKILL.md', 'web/skills/counterphase-web/SKILL.md']) {
    const text = await fs.readFile(path.join(ROOT, rel), 'utf8');
    assert.match(text, /list_work/, `${rel} mentions list_work`);
    assert.match(text, /update_work/, `${rel} mentions update_work`);
    assert.match(text, /list_reminders/, `${rel} mentions list_reminders`);
    assert.match(text, /suggest_event/, `${rel} mentions suggest_event`);
    assert.match(text, /without being asked again/i, `${rel} mentions keeping up to date without asking again`);
  }
});
