/**
 * P2 ("Done looks like" / picture of success) end-to-end and unit tests.
 * Synthetic data only. Verifies:
 * - Zero Counterphase imports in shared Life Hub formats (progress/format.mjs, work/markdown-list.mjs)
 * - MCP/server enforcement: creating a project or task without doneLooksLike is refused with a helpful error
 * - Change tracking: agent changes show "Changed by {agent} at {time} · was “{previous}”" / "Changed at {time} · was “{previous}”",
 *   person edits show "Edited by you at {time}"
 * - Latest update sits beside "Done looks like"
 * - Person editing or pressing "Not the goal" (with or without a note) tells the agent via work changes AND agent-messages
 * - Verbatim Comms words, XSS escaping, agent/table.js levels, owner.js CLOSED, and all 3 SKILL.md files
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import { createTools as createMcpTools, INSTRUCTIONS as MCP_INSTRUCTIONS } from '../server/mcp/tools.mjs';
import agents from '../server/modules/agents/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import messages from '../server/modules/messages/index.mjs';
import { parseStatus } from '../server/modules/progress/format.mjs';
import { createProgressModule } from '../server/modules/progress/index.mjs';
import { readProject, STATUS_FILE } from '../server/modules/progress/reader.mjs';
import work from '../server/modules/work/index.mjs';
import { readList } from '../server/modules/work/markdown-list.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { CLOSED } from '../src/agent/owner.js';
import { FORMS, PRESS } from '../src/agent/table.js';
import { renderProgressSection } from '../src/places/progress/views.js';
import { renderProjects, renderToday } from '../src/places/work/views.js';
import {
  agentMessageOnEdit,
  agentMessageOnNotTheGoal,
  DONE_LOOKS_LIKE_LABEL,
  formatDoneLooksLikeChange,
  LATEST_UPDATE_LABEL,
  NOT_THE_GOAL_LABEL,
  NOT_THE_GOAL_TITLE,
} from '../src/shared/doneLooksLike.js';
import { openReaders } from './server-readers-helpers.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-p2-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));
  return dir;
}

async function openApp(t, extraModules = []) {
  const app = await openReaders(t, { accounts: [], modules: [agents, keep, work, messages, ...extraModules] });
  await app.person('/api/work/settings', { isOn: true });

  async function addAgent(program = 'Claude Code') {
    const key = crypto.randomBytes(32).toString('base64url');
    const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
    await fetch(app.origin + CONTROL_AGENT_PATH, {
      method: 'POST',
      headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ program, place: `~/${program.toLowerCase().replace(/\s+/g, '-')}` }),
    });
    const { id, name } = (await app.person(SERVER_API.items)).body.modules.agents.list.find((one) => one.program === program);
    await app.person('/api/agents/approve', { id });
    const ask = (pathname, body) => app.agent(pathname, body, { [AGENT_HEADER]: key });
    return {
      id,
      name,
      key,
      ask,
      updateWork: (body) => ask('/api/work/update', body),
      listWork: () => ask('/api/work/list'),
      workStart: () => ask('/api/work/start'),
      getReplies: () => ask('/api/messages/replies'),
      msgStart: () => ask('/api/messages/start'),
      sendMessage: (body) => ask('/api/messages/send', body),
    };
  }

  return { ...app, addAgent };
}

test('shared Life Hub formats (progress/format.mjs and work/markdown-list.mjs) keep zero imports', async () => {
  for (const rel of ['web/server/modules/progress/format.mjs', 'web/server/modules/work/markdown-list.mjs']) {
    const source = await fs.readFile(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(source, /\bimport\b.*from|import\(|require\(/, `${rel} must have zero imports`);
  }
});

test('STATUS.md parser and reader support Done looks like, track changes, and derive Latest update', async (t) => {
  const dir = await makeTempDir(t);
  const statusPath = path.join(dir, STATUS_FILE);

  const v1 = [
    '# Lantern Shed',
    '',
    'Owner: Claude Code',
    'Latest update: Timber frames delivered and stacked.',
    '',
    '## Done looks like',
    'Roof weatherproofed with cedar shingles.',
    'Door latch closes cleanly without sticking.',
    '',
    '## Steps',
    '- now: Measure ridge beam | by: Claude Code',
    '- todo: Cut rafters',
  ].join('\n');
  await fs.writeFile(statusPath, v1);

  const parsed = parseStatus(v1);
  assert.equal(parsed.doneLooksLike, 'Roof weatherproofed with cedar shingles.\nDoor latch closes cleanly without sticking.');
  assert.equal(parsed.latestUpdate, 'Timber frames delivered and stacked.');
  assert.equal(parsed.problems.length, 0);

  const r1 = await readProject({ id: 'p-shed', folder: dir });
  assert.equal(r1.project.doneLooksLike, parsed.doneLooksLike);
  assert.equal(r1.project.doneLooksLikeChange, null);
  assert.equal(r1.project.latestUpdate, 'Timber frames delivered and stacked.');

  // Update Done looks like in STATUS.md -> previous text is recorded
  const v2 = v1.replace('Door latch closes cleanly without sticking.', 'Door latch closes cleanly and gutter drains to water butt.');
  await fs.writeFile(statusPath, v2);
  const r2 = await readProject({ id: 'p-shed', folder: dir, previous: r1.project, entryTimes: r1.entryTimes });
  assert.equal(r2.project.doneLooksLikeChange.by, 'agent');
  assert.equal(r2.project.doneLooksLikeChange.agent, 'Claude Code');
  assert.equal(r2.project.doneLooksLikeChange.previous, parsed.doneLooksLike);

  // Over 3 lines is reported as a problem
  const tooMany = '# Shed\n## Done looks like\nLine 1\nLine 2\nLine 3\nLine 4\n## Steps\n- todo: Step\n';
  const parsedTooMany = parseStatus(tooMany);
  assert.ok(parsedTooMany.problems.some((p) => p.reason.includes('1 to 3 short lines')));
  assert.equal(parsedTooMany.doneLooksLike.split('\n').length, 3);

  // Markdown task list parses Done looks like on open sections and keeps closed sections private
  const md = [
    '## Work',
    '- [ ] Secret board deck `today:2026-12-15#1`',
    '  Done looks like: Confidential figures signed off',
    '## Garden',
    '- [ ] Repair greenhouse pane `today:2026-12-15#2`',
    '  Done looks like: Broken glass replaced and sealed',
  ].join('\n');
  const list = readList(md);
  assert.equal(list.tasks[0].doneLooksLike, undefined, 'private section must not expose Done looks like');
  assert.equal(list.tasks[1].doneLooksLike, 'Broken glass replaced and sealed');
});

test('MCP and server refuse creating a new project or task without doneLooksLike, with a helpful error', async (t) => {
  const app = await openApp(t);
  const claude = await app.addAgent('Claude Code');

  // Older agent omits doneLooksLike on new task
  const noTaskGoal = await claude.updateWork({ tasks: [{ id: 't1', title: 'Write release notes', when: 'today' }] });
  assert.equal(noTaskGoal.status, 400);
  assert.match(noTaskGoal.body.message, /doneLooksLike/);
  assert.match(noTaskGoal.body.message, /1 to 3 short lines/);

  // Older agent omits doneLooksLike on new project
  const noProjGoal = await claude.updateWork({ projects: [{ id: 'p1', title: 'Greenhouse', now: 'Planning' }] });
  assert.equal(noProjGoal.status, 400);
  assert.match(noProjGoal.body.message, /doneLooksLike/);

  // > 3 lines refused
  const fourLines = await claude.updateWork({ tasks: [{ id: 't2', title: 'Four lines', doneLooksLike: 'One\nTwo\nThree\nFour' }] });
  assert.equal(fourLines.status, 400);
  assert.match(fourLines.body.message, /at most 3 lines/);

  // Empty doneLooksLike refused
  const emptyGoal = await claude.updateWork({ tasks: [{ id: 't3', title: 'Empty', doneLooksLike: '   \n  ' }] });
  assert.equal(emptyGoal.status, 400);
  assert.match(emptyGoal.body.message, /must not be empty/);

  // Creating via MCP tool with valid doneLooksLike + latestUpdate succeeds; updating existing without re-sending doneLooksLike succeeds
  const tools = createMcpTools({
    client: {
      listWork: async () => (await claude.listWork()).body,
      updateWork: async (args) => {
        const res = await claude.updateWork(args);
        if (res.status !== 200) throw Object.assign(new Error(res.body.message), { code: res.body.code });
        return res.body;
      },
    },
  });
  const updateTool = tools.find((one) => one.definition.name === 'update_work');
  assert.ok(updateTool.definition.inputSchema.properties.tasks.items.properties.doneLooksLike);
  assert.ok(updateTool.definition.inputSchema.properties.projects.items.properties.doneLooksLike);

  await assert.rejects(
    () => updateTool.run({ tasks: [{ id: 'old-agent', title: 'No goal' }] }),
    /doneLooksLike/,
  );

  const created = await updateTool.run({
    tasks: [{ id: 'notes', title: 'Write release notes', doneLooksLike: 'Plain one-page summary.\nApproved by Sam.', latestUpdate: 'Drafted section one.', when: 'today' }],
    projects: [{ id: 'orchard', title: 'Orchard map', doneLooksLike: 'Interactive map with every tree labelled.', latestUpdate: 'Measured north row.', next: 'Label south row' }],
  });
  assert.match(created[0], /Stored: orchard \(revision 1\), notes \(revision 1\)/);

  // Updating state alone on existing entry works without re-sending doneLooksLike
  const updated = await claude.updateWork({ tasks: [{ id: 'notes', revision: 1, state: 'doing', latestUpdate: 'Halfway through section two.' }] });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.stored[0].revision, 2);
});

test('agent update records previous Done looks like; person edit and Not the goal notify agent via work changes and agent-messages', async (t) => {
  const app = await openApp(t);
  const claude = await app.addAgent('Claude Code');

  await claude.updateWork({
    tasks: [{ id: 'notes', title: 'Write release notes', doneLooksLike: 'One-page draft ready.', latestUpdate: 'Started outline.', when: 'today' }],
    projects: [{ id: 'orchard', title: 'Orchard map', doneLooksLike: 'Hand-drawn sketch of the orchard.', latestUpdate: 'Surveyed north fence.' }],
  });

  // Agent updates doneLooksLike -> change line records agent name + previous text
  await claude.updateWork({
    projects: [{ id: 'orchard', revision: 1, doneLooksLike: 'Printed waterproof map with every apple tree labelled.' }],
  });
  let snap = (await app.person(SERVER_API.items)).body.modules.work;
  const orchard = snap.projects.find((p) => p.title === 'Orchard map');
  assert.equal(orchard.doneLooksLikeChange.by, 'agent');
  assert.equal(orchard.doneLooksLikeChange.agent, 'Claude Code');
  assert.equal(orchard.doneLooksLikeChange.previous, 'Hand-drawn sketch of the orchard.');

  // Person edits task Done when -> agent told via work changes AND messages replies
  const notesTask = snap.tasks.find((one) => one.title === 'Write release notes');
  const tooLongPerson = await app.person('/api/work/change', { id: notesTask.id, doneLooksLike: 'x'.repeat(601) });
  assert.equal(tooLongPerson.status, 400);
  assert.equal(tooLongPerson.body.message, '“Done when” can be up to 600 characters.');
  const editText = 'Two short paragraphs for the team newsletter.';
  const editRes = await app.person('/api/work/change', { id: notesTask.id, doneLooksLike: editText });
  assert.equal(editRes.status, 200);

  snap = (await app.person(SERVER_API.items)).body.modules.work;
  const editedTask = snap.tasks.find((one) => one.id === notesTask.id);
  assert.equal(editedTask.doneLooksLike, editText);
  assert.equal(editedTask.doneLooksLikeChange.by, 'person');

  const workList = (await claude.listWork()).body;
  const expectedEditMsg = agentMessageOnEdit(editText);
  assert.equal(expectedEditMsg, 'The person changed “Done when” to: “Two short paragraphs for the team newsletter.”. Follow this as the goal, and don’t change it back without asking.');
  assert.equal(workList.changes[0].field, 'doneLooksLike');
  assert.equal(workList.changes[0].message, expectedEditMsg);

  const repliesAfterEdit = (await claude.getReplies()).body.replies;
  assert.equal(repliesAfterEdit.length, 1);
  assert.equal(repliesAfterEdit[0].answer, expectedEditMsg);
  await claude.sendMessage({ confirm: [repliesAfterEdit[0].n] });

  // Person presses "Not the goal" without a note on project
  const flagNoNote = await app.person('/api/work/not-the-goal', { id: orchard.id });
  assert.equal(flagNoNote.status, 200);
  const expectedNoNoteMsg = agentMessageOnNotTheGoal('');
  assert.equal(expectedNoNoteMsg, 'The person marked “Done when” as not the goal. Pause and ask what done should look like before continuing.');
  const repliesNoNote = (await claude.getReplies()).body.replies;
  assert.equal(repliesNoNote[0].answer, expectedNoNoteMsg);

  // Agent cannot overwrite doneLooksLike before confirming the goalFlag change
  const blocked = await claude.updateWork({ projects: [{ id: 'orchard', revision: 3, doneLooksLike: 'Different text' }] });
  assert.match(blocked.body.refused[0].why, /Confirm/);

  // Person presses "Not the goal" with a note
  const flagWithNote = await app.person('/api/work/not-the-goal', { id: orchard.id, note: 'Keep it digital only, no printing.' });
  assert.equal(flagWithNote.status, 200);
  const expectedWithNoteMsg = agentMessageOnNotTheGoal('Keep it digital only, no printing.');
  assert.equal(expectedWithNoteMsg, 'The person marked “Done when” as not the goal: “Keep it digital only, no printing.”. Confirm what done should look like before continuing.');
  const repliesWithNote = (await claude.getReplies()).body.replies;
  assert.equal(repliesWithNote[0].answer, expectedWithNoteMsg);
  const msgStartLines = (await claude.msgStart()).body.lines.join('\n');
  assert.ok(msgStartLines.includes(expectedWithNoteMsg));

  // Confirm and update -> flag clears cleanly
  const changeNums = (await claude.listWork()).body.changes.map((c) => c.n);
  await claude.updateWork({ confirm: changeNums, projects: [{ id: 'orchard', revision: 4, doneLooksLike: 'Shareable digital map of every apple tree.' }] });
  snap = (await app.person(SERVER_API.items)).body.modules.work;
  const fixedOrchard = snap.projects.find((p) => p.title === 'Orchard map');
  assert.equal(fixedOrchard.goalFlag, undefined);
  assert.equal(fixedOrchard.doneLooksLike, 'Shareable digital map of every apple tree.');
});

test('STATUS.md folder project: person edit and Not the goal never write to disk and still notify agent via agent-messages', async (t) => {
  const folder = await makeTempDir(t);
  const statusPath = path.join(folder, STATUS_FILE);
  const original = '# Cedar Bench\n\nOwner: Codex\nLatest update: Sanded seat slats.\n\n## Done looks like\nBench oiled and placed by the pond.\n\n## Steps\n- now: Sand seat slats | by: Codex\n';
  await fs.writeFile(statusPath, original);

  const app = await openApp(t, [createProgressModule({ pollMs: 200, waitTimeoutMs: 2000 })]);
  const codex = await app.addAgent('Codex');
  const { body: { modules } } = await app.person('/api/choices/modules');
  await app.person('/api/choices/modules', { modules: modules.map((m) => (m.id === 'progress' ? { ...m, on: true } : m)) });
  const added = await app.person('/api/progress/add', { folder });
  const projId = added.body.id;

  // Agents cannot call person-only progress goal routes
  assert.equal((await codex.ask('/api/progress/done-looks-like', { id: projId, doneLooksLike: 'Hijack' })).status, 403);
  assert.equal((await codex.ask('/api/progress/not-the-goal', { id: projId })).status, 403);

  // Person edits Done when -> file untouched, UI shows person edit, Codex notified via agent-messages
  const tooLongProg = await app.person('/api/progress/done-looks-like', { id: projId, doneLooksLike: 'x'.repeat(601) });
  assert.equal(tooLongProg.status, 400);
  assert.equal(tooLongProg.body.message, '“Done when” can be up to 600 characters.');
  const edited = await app.person('/api/progress/done-looks-like', { id: projId, doneLooksLike: 'Bench oiled and placed under the apple tree.' });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.projects[0].doneLooksLike, 'Bench oiled and placed under the apple tree.');
  assert.equal(edited.body.projects[0].doneLooksLikeChange.by, 'person');
  assert.equal(await fs.readFile(statusPath, 'utf8'), original, 'STATUS.md must never be written by Counterphase');

  const replies1 = (await codex.getReplies()).body.replies;
  assert.equal(replies1.length, 1);
  assert.equal(replies1[0].answer, agentMessageOnEdit('Bench oiled and placed under the apple tree.'));

  // Person presses Not the goal with a note -> Codex notified via agent-messages
  const flagged = await app.person('/api/progress/not-the-goal', { id: projId, note: 'Use teak oil instead of varnish.' });
  assert.equal(flagged.status, 200);
  assert.equal(flagged.body.projects[0].goalFlag.note, 'Use teak oil instead of varnish.');
  const replies2 = (await codex.getReplies()).body.replies;
  assert.equal(replies2[0].answer, agentMessageOnNotTheGoal('Use teak oil instead of varnish.'));
});

test('UI renders Comms verbatim copy, all three change-line forms, empty state, tooltip/aria-label, and escapes XSS', () => {
  assert.equal(formatDoneLooksLikeChange({ by: 'agent', agent: 'Claude Code', time: '15:02', previous: 'Old goal' }), 'Changed by Claude Code at 15:02 · was “Old goal”');
  assert.equal(formatDoneLooksLikeChange({ by: 'agent', agent: '', time: '15:02', previous: 'Old goal' }), 'Changed at 15:02 · was “Old goal”');
  assert.equal(formatDoneLooksLikeChange({ by: 'person', time: '15:05' }), 'Edited by you at 15:05');

  const at = Date.UTC(2026, 11, 15, 15, 2);
  const state = {
    section: 'today',
    work: { unsent: {}, open: [], isAdding: false, error: '', goalEditor: null },
    progress: { view: 'rows', openIds: ['p-folder'], showHelp: false, showFolders: false, busy: false, error: null, expandedLists: {}, goalEditor: null },
    server: {
      work: {
        today: '2026-12-15',
        hasTasks: true,
        tasks: [
          {
            id: 't-with-goal',
            title: 'Draft spring timetable',
            state: 'doing',
            group: 'today',
            when: { span: 'today', day: '2026-12-15' },
            agent: 'a1',
            from: 'Claude Code',
            doneLooksLike: 'All ferry times verified.\nPublished as a single printable page.',
            doneLooksLikeChange: { by: 'agent', agent: 'Claude Code', previous: 'Draft ferry times in notes.', at },
            latestUpdate: 'Checked winter crossings; verifying weekend times.',
            latestUpdateAt: at,
          },
          {
            id: 't-empty-goal',
            title: 'Legacy agent task',
            state: 'todo',
            group: 'today',
            when: { span: 'today', day: '2026-12-15' },
            agent: 'a1',
            from: 'Codex',
            doneLooksLike: '',
          },
          {
            id: 't-xss',
            title: 'Hostile',
            state: 'todo',
            group: 'today',
            when: { span: 'today', day: '2026-12-15' },
            agent: 'a1',
            from: '"><img src=x onerror=alert(1)>',
            doneLooksLike: '<script>alert(1)</script>',
            doneLooksLikeChange: { by: 'agent', agent: '<b>Bad</b>', previous: '<img src=x>', at },
            latestUpdate: '<svg onload=alert(1)>',
            goalFlag: { at, note: '<script>evil()</script>' },
          },
        ],
        projects: [
          {
            id: 'p-agent',
            title: 'Harbour Guide',
            state: 'running',
            agent: 'a1',
            from: 'Claude Code',
            doneLooksLike: 'Guide printed and tested on phone.',
            doneLooksLikeChange: { by: 'person', at },
            latestUpdate: 'Updated tide table for January.',
            latestUpdateAt: at,
            heardAt: at,
          },
        ],
      },
      progress: {
        on: true,
        checkedAt: at,
        projects: [
          {
            id: 'p-folder',
            folder: '/invented/root/book-stall',
            title: 'Book Stall',
            goal: 'Spring list online by March.',
            doneLooksLike: 'Spring list live with working order form.',
            doneLooksLikeChange: { by: 'agent', agent: '', previous: 'Static page only.', at },
            latestUpdate: 'Tested checkout on mobile.',
            latestUpdateAt: at,
            owner: 'Builder',
            due: '',
            updated: at,
            finished: false,
            stale: false,
            issue: null,
            needs: [],
            steps: [{ line: 10, state: 'now', title: 'Test checkout', by: 'Builder', for: '', due: '', proof: '', on: '', changed: at }],
            problems: [],
          },
        ],
      },
    },
  };

  const todayHtml = renderToday(state, () => '');
  assert.ok(todayHtml.includes(DONE_LOOKS_LIKE_LABEL));
  assert.ok(todayHtml.includes(LATEST_UPDATE_LABEL));
  assert.ok(!todayHtml.includes('Your agent hasn’t'));
  assert.match(todayHtml, /data-key="work-t-empty-goal"(?!.*dll-panel)[\s\S]*?<\/li>/);
  assert.ok(todayHtml.includes(`>${NOT_THE_GOAL_LABEL}<`));
  assert.ok(todayHtml.includes(`aria-label="${NOT_THE_GOAL_TITLE}"`));
  assert.ok(todayHtml.includes(`title="${NOT_THE_GOAL_TITLE}"`));
  assert.match(todayHtml, /Changed by Claude Code at \d\d:\d\d · was “Draft ferry times in notes\.”/);
  assert.ok(todayHtml.includes('>Edit<'));
  assert.doesNotMatch(todayHtml, /<script>|<img |<svg onload/);

  const projectsHtml = renderProjects(state, () => '');
  assert.match(projectsHtml, /Edited by you at \d\d:\d\d/);
  assert.match(projectsHtml, /Changed at \d\d:\d\d · was “Static page only\.”/);
  // Uniform order on folder project in Brief: title -> panel -> meta line
  assert.match(projectsHtml, /Book Stall[\s\S]*?class="dll-panel[\s\S]*?<span class="day-sub">Builder/);

  const progressHtml = renderProgressSection(state);
  assert.ok(progressHtml.includes(DONE_LOOKS_LIKE_LABEL));
  assert.ok(progressHtml.includes(LATEST_UPDATE_LABEL));
  assert.match(progressHtml, /Changed at \d\d:\d\d · was “Static page only\.”/);
  // Goal labelled and positioned above the Done looks like panel
  assert.match(progressHtml, /<p class="pr-goal"><span class="pr-goal-label">Goal<\/span>Spring list online by March\.<\/p>[\s\S]*?class="dll-panel/);
  // Footer shows folder name only, with full path in tooltip
  assert.match(progressHtml, /title="\/invented\/root\/book-stall\/STATUS\.md">From STATUS\.md in book-stall<\/span>/);
  assert.doesNotMatch(progressHtml, />From \/invented\/root\/book-stall\/STATUS\.md</);
});

test('agent/table.js keeps P2 actions and forms person-only and owner.js closes .dll-form', () => {
  for (const action of ['work-dll-edit', 'work-dll-flag', 'work-dll-cancel', 'progress-dll-edit', 'progress-dll-flag', 'progress-dll-cancel']) {
    assert.equal(PRESS[action], 'person', `${action} must be person-only`);
  }
  for (const form of ['work-dll-edit-form', 'work-dll-flag-form', 'progress-dll-edit-form', 'progress-dll-flag-form']) {
    assert.equal(FORMS[form], 'person', `${form} must be person-only`);
  }
  assert.match(CLOSED, /\.dll-form/);
});

test('all three SKILL.md files and MCP INSTRUCTIONS require doneLooksLike', async () => {
  const files = [
    ['web/skills/counterphase-web/SKILL.md', await fs.readFile(path.join(ROOT, 'web/skills/counterphase-web/SKILL.md'), 'utf8')],
    ['packaging/plugin/skills/counterphase/SKILL.md', await fs.readFile(path.join(ROOT, 'packaging/plugin/skills/counterphase/SKILL.md'), 'utf8')],
    ['legacy/mac-app/skills/counterphase/SKILL.md', await fs.readFile(path.join(ROOT, 'legacy/mac-app/skills/counterphase/SKILL.md'), 'utf8')],
    ['MCP INSTRUCTIONS', MCP_INSTRUCTIONS],
  ];
  for (const [name, text] of files) {
    assert.match(text, /doneLooksLike/, `${name} must require doneLooksLike`);
    assert.match(text, /Done when/, `${name} must name Done when`);
    assert.match(text, /refused/i, `${name} must state creation without it is refused`);
  }
});
