/** End-to-end and unit tests for agent-work-setup: privacy, local chooser, Welcome/Start consent, First Brief, MCP scope, and confirmations. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import { createTools as createMcpTools, INSTRUCTIONS as MCP_INSTRUCTIONS } from '../server/mcp/tools.mjs';
import { createTools as createAskTools } from '../server/modules/ask/tools.mjs';
import agents from '../server/modules/agents/index.mjs';
import { createProgressModule } from '../server/modules/progress/index.mjs';
import reminders from '../server/modules/reminders/index.mjs';
import work from '../server/modules/work/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { CLOSED } from '../src/agent/owner.js';
import { renderBrief, renderGettingStarted } from '../src/places/brief/views.js';
import { renderProjectChooser } from '../src/places/progress/views.js';
import { SETTINGS } from '../src/places/settings/table.js';
import { renderStart } from '../src/places/start/views.js';
import { renderToday, renderWorkSettings } from '../src/places/work/views.js';
import { startAsk } from './ask-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { openNew } from './start-helpers.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP_BASE = '/private/tmp/claude-501/s1-1215';

test('PRIVACY: in-page AI has no folder discovery tools, agent gets 403 on /api/progress/discover, and chooser is CLOSED to agents', async (t) => {
  const toolNames = createAskTools().map(({ definition }) => definition.name);
  assert.ok(!toolNames.includes('find_project_folders'), 'find_project_folders removed from Ask tools');
  assert.ok(!toolNames.includes('propose_project_folders'), 'propose_project_folders removed from Ask tools');
  assert.match(CLOSED, /\.project-chooser/, 'local project chooser is closed to page agents');

  await fs.mkdir(TMP_BASE, { recursive: true });
  const fakeHome = await fs.mkdtemp(path.join(TMP_BASE, 'priv-home-'));
  t.after(() => fs.rm(fakeHome, { recursive: true, force: true }));

  const secretFolder = path.join(fakeHome, 'lantern-secret-repo');
  await fs.mkdir(path.join(secretFolder, '.git'), { recursive: true });

  const app = await openReaders(t, { accounts: [], modules: [agents, createProgressModule({ projectsHome: fakeHome })] });
  const asPerson = await app.person('/api/progress/discover');
  assert.equal(asPerson.status, 200);
  assert.equal(asPerson.body.folders.length, 1);
  assert.equal(asPerson.body.folders[0].name, 'lantern-secret-repo');
  assert.equal(asPerson.body.folders[0].hasStatus, false);

  const asAgent = await app.agent('/api/progress/discover');
  assert.equal(asAgent.status, 403, 'agent cannot call /api/progress/discover');

  // Verify in-page AI transcripts receive zero folder names/paths when asked about project folders.
  const askApp = await startAsk(t, {
    script: async ({ tools }) => {
      assert.ok(!tools.includes('find_project_folders'));
      assert.ok(!tools.includes('propose_project_folders'));
      return 'Use Choose project folders on the Brief.';
    },
    modules: [work, createProgressModule({ projectsHome: fakeHome })],
  });
  await askApp.ask('Can you find my project folders?');
  const transcript = askApp.seen.join('\n');
  assert.ok(!transcript.includes('lantern-secret-repo'), 'AI transcript never contains folder name');
  assert.ok(!transcript.includes(fakeHome), 'AI transcript never contains local path');
});

test('local chooser renders nothing pre-ticked, editable paths, STATUS.md missing notice, and Comms labels', () => {
  const html = renderProjectChooser({
    progress: {
      chooser: {
        isOpen: true,
        isLoading: false,
        isAdding: false,
        error: '',
        folders: [
          { name: 'harbour-guide', path: '/tmp/fake/harbour-guide', hasStatus: true, isAdded: false },
          { name: 'meadow-notes', path: '/tmp/fake/meadow-notes', hasStatus: false, isAdded: false },
        ],
      },
    },
  });
  assert.match(html, /Choose project folders/);
  assert.match(html, /Add selected projects/);
  assert.match(html, /Counterphase looks for project folders on this computer\. It reads updates from the folders you add\. If you share Projects and your agent uses a cloud model, the project details it reads are sent to the cloud\./);
  assert.doesNotMatch(html, /type="checkbox"[^>]*checked/, 'nothing is pre-ticked');
  assert.match(html, /name="path-0" value="\/tmp\/fake\/harbour-guide"/);
  assert.match(html, /name="path-1" value="\/tmp\/fake\/meadow-notes"/);
  assert.equal((html.match(/No project status file yet\. You can add one later\./g) || []).length, 1, 'missing STATUS.md shown only for folder without STATUS.md');
  assert.match(html, /data-closed/);
});

test('fresh setup opens on AI while Work Settings keeps its short line', () => {
  const welcome = renderStart({
    start: {
      isOpen: true, isReady: true, isBusy: false, isAgain: false, way: 'steps', step: 'welcome',
      use: { mail: true, calendar: true, articles: true, podcasts: true, video: true, social: true, tasks: true },
      topics: [], chosen: [], named: [], added: [], off: [], followed: [], newest: {}, missed: [], openedBy: null,
      workScope: 'new_chats', workConsentFromChat: false, ai: null,
    },
    server: {}, items: [],
  });
  assert.ok(welcome.includes('Your personal hub for mail, news and media'));
  assert.ok(!welcome.includes('start-work-consent'));
  assert.ok(!welcome.includes('Everything you’re working on with your agent.'));

  const workSetting = SETTINGS.find((one) => one.id === 'brief.work');
  assert.equal(workSetting.note, 'Everything you’re working on with your agent.');
});

test('Start consent checkbox names the actual agent and work step stays in Settings', () => {
  const baseStart = {
    isOpen: true, isReady: true, isBusy: false, isAgain: false, way: 'one', step: 'sources',
    use: { mail: false, calendar: false, articles: false, podcasts: false, video: false, social: false, tasks: true },
    topics: [], chosen: [], named: [], added: [], off: [], followed: [], newest: {}, missed: [],
    workScope: 'new_chats', workConsentFromChat: false,
  };
  const claudeAi = { options: [{ label: 'Claude Code', choice: { type: 'cli', cli: 'claude', model: 'default' } }], chosen: { type: 'cli', cli: 'claude', model: 'default' } };

  // Named opener agent (Codex) -> shows agent access consent checkbox, unchecked by default
  const withCodex = renderStart({ start: { ...baseStart, ai: claudeAi, openedBy: { id: 'a1', name: 'Codex' } }, server: {}, items: [] });
  assert.match(withCodex, /id="start-agent-consent"[^>]*>[^]*Allow Codex to access shared items/);
  assert.doesNotMatch(withCodex, /id="start-agent-consent"[^>]*checked/);

  // Work step was removed from Setup (stays in Settings): no start-work-consent checkbox in Setup
  const oneScreenAlreadyConsented = renderStart({ start: { ...baseStart, way: 'one', ai: claudeAi, openedBy: { id: 'a1', name: 'Claude Code' }, workConsentFromChat: true }, server: {}, items: [] });
  assert.doesNotMatch(oneScreenAlreadyConsented, /id="start-work-consent"/);
  assert.doesNotMatch(oneScreenAlreadyConsented, /id="start-agent-consent"[^>]*checked/);
  assert.match(oneScreenAlreadyConsented, /data-action="start-begin" disabled/);
  assert.match(oneScreenAlreadyConsented, /Task updates require access to shared items and the Counterphase page/);
});

test('Start consent from chat setup saves scope in Settings, Settings renders all 3 Comms scope options + folders, and MCP exposes each scope', async (t) => {
  await fs.mkdir(TMP_BASE, { recursive: true });
  const fakeHome = await fs.mkdtemp(path.join(TMP_BASE, 'scope-home-'));
  t.after(() => fs.rm(fakeHome, { recursive: true, force: true }));
  const projDir = path.join(fakeHome, 'book-draft');
  await fs.mkdir(projDir, { recursive: true });
  await fs.writeFile(path.join(projDir, 'STATUS.md'), '# Book draft\n\n- now: Proof chapter 3\n', 'utf8');

  const app = await openNew(t, { also: [agents, work, createProgressModule({ projectsHome: fakeHome }), reminders] });

  // Chat setup sends workScope: 'when_asked'
  const suggested = await app.suggest({ use: 'tasks', topics: ['gardens'], workScope: 'when_asked' });
  assert.equal(suggested.ok, true);
  assert.equal(suggested.suggestion.workScope, 'when_asked');

  const st = (await app.person('/api/start/state')).body;
  assert.equal(st.workScope, 'when_asked');
  assert.equal(st.workConsentFromChat, true);

  // Start saves scope 'when_asked' to work settings
  assert.equal((await app.person('/api/start/begin', { topics: [], feeds: [], ai: null, use: st.use })).status, 200);
  assert.equal((await app.person('/api/start/finish', {})).status, 200);
  assert.equal((await app.person('/api/progress/add', { folder: projDir })).status, 200);

  const afterStart = (await app.person(SERVER_API.items)).body.modules;
  assert.equal(afterStart.work.isOn, true);
  assert.equal(afterStart.work.scope, 'when_asked');

  // Settings UI renders Comms' 3 options + chosen folder
  const settingsHtml = renderWorkSettings({ server: afterStart, work: { isAdding: false, error: '' } });
  assert.match(settingsHtml, /<option value="new_chats"[^>]*>In new chats<\/option>/);
  assert.match(settingsHtml, /<option value="when_asked" selected>Only when I ask<\/option>/);
  assert.match(settingsHtml, /<option value="off"[^>]*>Turn off<\/option>/);
  assert.ok(settingsHtml.includes(projDir), 'Settings lists chosen project folder');

  // Connect and approve a plugin agent (Codex)
  const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
  const key = crypto.randomBytes(32).toString('base64url');
  await fetch(app.origin + CONTROL_AGENT_PATH, {
    method: 'POST',
    headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ program: 'Codex', place: '~/.codex' }),
  });
  const codexId = (await app.person(SERVER_API.items)).body.modules.agents.list.find((one) => one.program === 'Codex').id;
  await app.person('/api/agents/approve', { id: codexId });

  const mcpTools = createMcpTools({
    client: {
      listWork: async (from = 0) => (await app.agent(`/api/work/list?from=${from}`, undefined, { [AGENT_HEADER]: key })).body,
      updateWork: async (args) => (await app.agent('/api/work/update', args, { [AGENT_HEADER]: key })).body,
    },
  });
  const listWorkTool = mcpTools.find((one) => one.definition.name === 'list_work');

  // 1. Scope: Only when I ask
  const whenAskedBlocks = await listWorkTool.run({}, new AbortController().signal);
  assert.match(whenAskedBlocks[0], /Scope: Only when I ask\. Do not call update_work unless the person asks/);
  const hookWhenAsked = (await app.agent('/api/work/start', undefined, { [AGENT_HEADER]: key })).body;
  assert.match(hookWhenAsked.lines.join('\n'), /Scope: Only when I ask/);

  // 2. Scope: In new chats
  await app.person('/api/work/settings', { scope: 'new_chats' });
  const newChatsBlocks = await listWorkTool.run({}, new AbortController().signal);
  assert.match(newChatsBlocks[0], /Scope: In new chats\./);
  const hookNewChats = (await app.agent('/api/work/start', undefined, { [AGENT_HEADER]: key })).body;
  assert.match(hookNewChats.lines.join('\n'), /Scope: In new chats/);

  // Real update_work from Codex -> server stores agent + timestamp -> Today shows Comms' confirmation line
  const upd = await app.agent('/api/work/update', {
    tasks: [{ id: 'check-proofs', title: 'Check the proofs', doneLooksLike: 'All chapters checked and marked ready.', when: 'today' }],
  }, { [AGENT_HEADER]: key });
  assert.equal(upd.status, 200);
  const snapAfterAdd = (await app.person(SERVER_API.items)).body.modules;
  assert.equal(snapAfterAdd.work.lastAdded.agent, 'Codex');
  assert.equal(snapAfterAdd.work.lastAdded.title, 'Check the proofs');
  assert.ok(Number.isFinite(snapAfterAdd.work.lastAdded.at));

  const todayHtml = renderToday({ work: { unsent: {}, open: [], isAdding: false, error: '' }, server: snapAfterAdd }, () => '');
  assert.match(todayHtml, /Codex added “Check the proofs” at \d\d:\d\d/);

  // Person ticks the task done: a done task waits for nobody (Marc, 16 Dec), and Codex is named once
  const taskId = snapAfterAdd.work.tasks[0].id;
  await app.person('/api/work/change', { id: taskId, state: 'done' });
  const snapAfterEdit = (await app.person(SERVER_API.items)).body.modules;
  const editedHtml = renderToday({ work: { unsent: {}, open: [], isAdding: false, error: '' }, server: snapAfterEdit }, () => '');
  assert.match(editedHtml, /work-row is-done/);
  assert.doesNotMatch(editedHtml, /Waiting for/);

  // 3. Scope: Turn off -> agent gets 409 on list_work and session-start
  await app.person('/api/work/settings', { scope: 'off' });
  const offList = await app.agent('/api/work/list', undefined, { [AGENT_HEADER]: key });
  assert.equal(offList.status, 409);
  const offStart = await app.agent('/api/work/start', undefined, { [AGENT_HEADER]: key });
  assert.equal(offStart.status, 409);
});

test('archived Getting started renders its existing steps outside the core Brief', () => {
  const base = {
    isServerMode: true, section: 'today', place: { id: 'brief' }, query: '', statusFilter: 'active', items: [], visibleItems: [], places: [],
    view: { density: {}, folded: [], whole: [] },
    start: { asksAccounts: false, asks: [] },
    work: { unsent: {}, open: [], isAdding: false, error: '' },
    chosen: { modules: [{ id: 'reminders', on: true }, { id: 'progress', on: true }] },
    reminders: { open: [], done: [], lists: [], suggestions: [] },
    server: {
      work: { today: '2026-12-15', tasks: [], projects: [], isOn: true, hasTasks: false },
      progress: { on: true, projects: [] },
      agents: { list: [] },
      checks: [], brief: { choices: {} }, layout: { versions: [], suggestions: [] },
    },
  };
  assert.doesNotMatch(renderBrief(base), /Getting started|id="brief-setup-tasks"/);
  const allEmpty = renderGettingStarted(base);
  assert.ok(allEmpty.includes('Getting started'));
  assert.ok(allEmpty.includes('0 of 4'));
  assert.ok(allEmpty.includes('Add a task with your agent'));
  assert.ok(allEmpty.includes('Tell your agent what you want to finish today, and it appears in your Brief.'));
  assert.ok(allEmpty.includes('Try it'));
  assert.ok(allEmpty.includes('Add a reminder'));
  assert.ok(allEmpty.includes('Tell your agent. The reminder shows in your Brief when it’s due.'));
  assert.ok(allEmpty.includes('Choose project folders'));
  assert.ok(allEmpty.includes('Follow progress from folders on this computer. Or ask your agent to find your projects.'));
  assert.ok(allEmpty.includes('Choose folders'));
  assert.ok(allEmpty.includes('Shape your Brief'));
  assert.ok(allEmpty.includes('Use More or Less on an item to shape your Brief. You can also tell your agent what you want to see.'));
  assert.ok(allEmpty.includes('Show me'));
  assert.ok(!allEmpty.includes('Counterphase looks for project folders on this computer'));

  // Adding a reminder ticks ONLY the reminder step (removes its button, keeps the title)
  const oneReminder = renderGettingStarted({ ...base, reminders: { ...base.reminders, open: [{ id: 'r1', title: 'Call dentist' }] } });
  assert.ok(oneReminder.includes('1 of 4'));
  assert.ok(!oneReminder.includes('id="brief-add-reminder"'));
  assert.ok(oneReminder.includes('id="brief-setup-tasks"'));
  assert.ok(oneReminder.includes('id="brief-setup-projects"'));
  assert.ok(oneReminder.includes('id="brief-shape-try"'));

  // Following a project folder ticks ONLY the projects step
  const oneFolder = renderGettingStarted({ ...base, server: { ...base.server, progress: { on: true, folders: [{ id: 'f1', folder: '/tmp/proj' }], projects: [] } } });
  assert.ok(oneFolder.includes('1 of 4'));
  assert.ok(!oneFolder.includes('id="brief-setup-projects"'));
  assert.ok(oneFolder.includes('id="brief-setup-tasks"'));
  assert.ok(oneFolder.includes('id="brief-add-reminder"'));
  assert.ok(oneFolder.includes('id="brief-shape-try"'));
});

test('SKILL.md and MCP instructions include the full standing instruction and scope rules', async () => {
  const texts = [
    ['MCP INSTRUCTIONS', MCP_INSTRUCTIONS],
    ['packaging SKILL.md', await fs.readFile(path.join(ROOT, 'packaging/plugin/skills/counterphase/SKILL.md'), 'utf8')],
    ['web SKILL.md', await fs.readFile(path.join(ROOT, 'web/skills/counterphase-web/SKILL.md'), 'utf8')],
  ];
  for (const [name, text] of texts) {
    assert.match(text, /list_work/, `${name}: mentions list_work`);
    assert.match(text, /get_replies/, `${name}: mentions get_replies`);
    assert.match(text, /update_work/, `${name}: mentions update_work`);
    assert.match(text, /proposed/, `${name}: mentions inferred as proposed`);
    assert.match(text, /accepted/i, `${name}: mentions checking Counterphase accepted updates`);
    assert.match(text, /Only when I ask/, `${name}: mentions Only when I ask scope`);
    assert.match(text, /Turn off/, `${name}: mentions Turn off scope`);
    assert.match(text, /remove/i, `${name}: mentions showing how to remove the memory line`);
  }
});
