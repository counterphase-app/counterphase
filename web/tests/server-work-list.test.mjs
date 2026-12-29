/** The Markdown list of the person: read and never written, with closed sections, and ticks that its agent takes over. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { collectExport } from '../server/commands/export.mjs';
import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import { createWorkModule } from '../server/modules/work/index.mjs';
import { readList } from '../server/modules/work/markdown-list.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const DAY = new Date().toLocaleDateString('sv-SE', { timeZone: 'UTC' });
const LIST = `# My list

## Work
- [ ] Secret plan for the bridge. With details \`today:${DAY}#1\` \`due:2026-12-18\`

## Garden
- [ ] **Water the plants** [Garden]: the ones at the back \`today:${DAY}#2\`
- [ ] Order seeds \`today:${DAY}#3\`
- [ ] Find a bench
- [x] Sweep the path \`today:${DAY}\`
`;

test('the reader imports nothing, and reads tokens, sections and nothing else', async () => {
  const source = await fs.readFile(new URL('../server/modules/work/markdown-list.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\bimport\b.*from|import\(|require\(/);
  const { sections, tasks } = readList(LIST);
  assert.deepEqual(sections, [{ name: 'My list', isClosed: false }, { name: 'Work', isClosed: true }, { name: 'Garden', isClosed: false }].filter(({ name }) => sections.some((one) => one.name === name)));
  assert.deepEqual(tasks.map(({ title, state, today, due, project }) => [title, state, today?.place, due, project]), [
    ['Private task', 'todo', 1, null, ''], ['Water the plants', 'todo', 2, null, 'Garden'], ['Order seeds', 'todo', 3, null, ''], ['Find a bench', 'todo', undefined, null, ''], ['Sweep the path', 'done', undefined, null, ''],
  ]);
  const odd = readList(`\`\`\`\n- [ ] In a fence \`today:${DAY}\`\n\`\`\`\n<!-- - [ ] hidden \`today:${DAY}\` -->\r\n- [ ] Bad day \`today:2026-02-31\`\r\n### Health, weekly\n- [X] Third level \`week:${DAY}\``).tasks;
  assert.deepEqual(odd.map(({ title, today, state }) => [title, today, state]), [['Bad day', null, 'todo'], ['Private task', null, 'done']]);
});

async function open(t) {
  const clock = { ahead: 0 };
  const module = createWorkModule({ pollMs: 20, tickMs: 20 });
  const app = await openReaders(t, { accounts: [], modules: [agents, keep, { ...module, start: (ctx) => module.start({ ...ctx, now: () => ctx.now() + clock.ahead }) }] });
  // A short folder: the agent's start lines are clipped at 220 characters (work/say.mjs), and a line names the
  // list's full path. Under a long TMPDIR, as in the handover gate, the path ran past the clip and the test failed.
  const folder = await fs.realpath(await fs.mkdtemp('/tmp/cp-work-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'tasks.md');
  await fs.writeFile(file, LIST);
  const state = async () => (await app.person(SERVER_API.items)).body.modules.work;
  const act = (what, body) => app.person(`/api/work/${what}`, body);
  const task = async (title) => (await state()).tasks.find((one) => one.title === title);
  async function add(program) {
    const key = crypto.randomBytes(32).toString('base64url');
    const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
    await fetch(app.origin + CONTROL_AGENT_PATH, { method: 'POST', headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ program, place: `~/${program}` }) });
    const { id } = (await app.person(SERVER_API.items)).body.modules.agents.list.find((one) => one.program === program);
    await act('settings', { isOn: true, agent: id });
    const ask = async (pathname, body) => (await app.agent(pathname, body, { [AGENT_HEADER]: key })).body;
    return { id, send: (body) => ask('/api/work/update', body), list: () => ask('/api/work/list'), start: () => ask('/api/work/start') };
  }
  /** Writes the list, and waits until it was read. */
  async function rewrite(text) {
    await fs.writeFile(file, `${text}\n- [ ] Mark ${(marks += 1)} \`week:${DAY}\`\n`);
    await until(() => task(`Mark ${marks}`));
  }
  let marks = 0;
  return { ...app, file, clock, state, act, task, add, rewrite };
}

test('a tick waits for the chosen agent, which changes the file itself', async (t) => {
  const app = await open(t);
  const [claude, codex] = [await app.add('Claude Code'), await app.add('Codex')];
  assert.equal((await app.act('file', { path: 'tasks.md' })).status, 400);
  assert.equal((await app.act('file', { path: path.join(path.dirname(app.file), 'none.md') })).status, 400);
  assert.equal((await app.act('file', { path: app.file })).status, 200);
  const { tasks, list } = await app.state();
  assert.deepEqual(tasks.filter(({ group }) => group === 'today').map(({ title, from, state }) => [title, from, state]).sort(), [['Order seeds', 'Your list', 'todo'], ['Private task', 'Your list', 'todo'], ['Sweep the path', 'Your list', 'done'], ['Water the plants', 'Your list', 'todo']]);
  assert.doesNotMatch(JSON.stringify(await app.state()), /Secret|bridge|2026-12-18|at the back/, 'Private words never leave the file.');
  assert.equal(list.path, app.file);

  const { id } = await app.task('Water the plants');
  const refused = await app.act('change', { id, state: 'done' });
  assert.deepEqual([refused.status, /Choose first which agent/.test(refused.body.message)], [409, true]);
  await app.act('settings', { listAgent: claude.id });
  const { body: { undo } } = await app.act('change', { id, state: 'done' });
  const ticked = await app.task('Water the plants');
  assert.deepEqual([ticked.state, ticked.isWaiting, ticked.keptBy], ['done', true, 'Claude Code']);
  assert.equal(await fs.readFile(app.file, 'utf8'), LIST, 'Counterphase does not write in it.');
  assert.deepEqual((await codex.list()).changes, []);
  const [change] = (await claude.list()).changes;
  assert.deepEqual([change.title, change.field, change.value, change.list, change.line], ['Water the plants', 'state', 'done', app.file, 7]);
  assert.match((await claude.start()).lines.join('\n'), /in line 7 of .*tasks\.md/);
  assert.match((await claude.send({ tasks: [{ id, revision: change.revision, title: 'Other' }] })).refused[0].why, /Markdown list/);
  assert.match((await claude.send({ remove: [{ id, revision: change.revision }] })).notes[0], /There is no/);

  // Other words above it move the line. The file says it too, and after the confirmation nothing waits.
  await fs.writeFile(app.file, `Hello\n${LIST.replace('- [ ] **Water', '- [x] **Water')}`);
  await until(async () => (await claude.list()).changes[0]?.line === 8);
  assert.deepEqual((await claude.send({ confirm: [change.n] })).confirmed, [change.n]);
  const after = await app.task('Water the plants');
  assert.deepEqual([after.state, after.isWaiting], ['done', false]);
  // Undo is a new change for the agent, because the list has it already.
  assert.equal((await app.act('undo', { id: undo })).status, 200);
  assert.deepEqual((await claude.list()).changes.map(({ value }) => value), ['todo']);
  // A hand in the file counts again as soon as nothing waits.
  await claude.send({ confirm: [(await claude.list()).changes[0].n] });
  await fs.writeFile(app.file, LIST.replace('- [ ] **Water', '- [x] **Water').replace('at the back', 'at the back `due:2026-12-30`'));
  await until(async () => (await app.task('Water the plants')).state === 'done');
});

test('a closed section stays closed for agents too, and the person closes more of them', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  await app.act('file', { path: app.file });
  await app.act('settings', { listAgent: claude.id, isShared: true });
  assert.match(JSON.stringify(await claude.list()), /Water the plants/);
  await app.act('settings', { close: 'Garden' });
  const { tasks, list } = await app.state();
  assert.deepEqual([...new Set(tasks.map(({ title }) => title))], ['Private task']);
  assert.ok(list.sections.every(({ name, isClosed }) => isClosed || name === 'My list'));
  await app.act('change', { id: tasks[0].id, state: 'done' });
  const seen = JSON.stringify([await claude.list(), await claude.start()]);
  assert.match(seen, /Private task/);
  assert.doesNotMatch(seen, /Secret|bridge|Water|seeds/);
  await app.act('settings', { open: 'Garden' });
  assert.ok(await app.task('Order seeds'));
  assert.equal((await app.act('move', { id: (await app.task('Order seeds')).id, direction: 'up' })).status, 200);
  assert.equal((await app.act('remove', { id: (await app.task('Order seeds')).id })).status, 400);
});

test('a list that is gone says so, and one that is no longer read leaves nothing behind', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  await app.act('file', { path: app.file });
  await app.act('settings', { listAgent: claude.id });
  await app.act('change', { id: (await app.task('Order seeds')).id, state: 'done' });
  await fs.rename(app.file, `${app.file}.away`);
  await until(async () => (await app.state()).list.problem);
  assert.equal((await app.task('Order seeds')).state, 'done', 'What was known stays.');
  await app.person('/api/agents/remove', { id: claude.id });
  assert.equal((await app.state()).list.agent, '');
  await app.act('file', { path: '' });
  const { tasks, list } = await app.state();
  assert.deepEqual([tasks, list], [[], undefined]);
});

const SECRET = 'Harbour';
/** A closed “Work” in every way that people write a heading. The task below it must keep its words. */
const HEADINGS = ['## Work', 'Work\n====', 'Work\n----', '   ## Work', '## 2. Work', '## 2) Work', '## 🏢 Work', '## **Work**', '## Work ##', '##Work', '2. Work\n----', '## `Work`', '## <b>Work</b>', '## W​ork', '##\tWork', '## Work: now', '**Work**', '<h2>Work</h2>', '> ## Work', '- ## Work', '## &#87;ork', '## _Work_ 💼', ' ## Work', '## Work ', '### III. Work'];

test('a closed heading is understood however it is written, and in doubt what follows is closed', () => {
  for (const heading of HEADINGS) {
    for (const end of ['\n', '\r\n']) {
      const { tasks } = readList(`# My list\n\n${heading}\n\n- [ ] ${SECRET} plan \`today:${DAY}\`\n\n# Garden\n- [ ] Order seeds \`today:${DAY}\`\n`.replaceAll('\n', end));
      assert.deepEqual(tasks.map(({ title }) => title), ['Private task', 'Order seeds'], JSON.stringify(heading));
    }
  }
  const signs = (closed) => readList(`## 🏥\n- [ ] ${SECRET}\n## 🌱\n- [ ] Seeds`, { closed }).tasks.map(({ title }) => title);
  assert.deepEqual([signs(['🏥']), signs([])], [['Private task', 'Seeds'], [SECRET, 'Seeds']], 'One without letters can be closed too.');
  // Nobody knows what this is, so it closes up to the next clear heading.
  const { tasks, unclear } = readList(`## Garden\n##Letters\n- [ ] ${SECRET}\n## Attic\n- [ ] Sweep`);
  assert.deepEqual([tasks.map(({ title }) => title), unclear], [['Private task', 'Sweep'], 1]);
});

test('private words are not on the page, with an agent, in the hook, the log, the export or the database', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  await app.act('file', { path: app.file });
  await app.act('settings', { listAgent: claude.id, isShared: true });
  for (const [at, heading] of HEADINGS.entries()) {
    await app.rewrite(`# My list\n\n${heading}\n\n- [ ] ${SECRET} plan ${at} [${SECRET}] \`today:${DAY}#1\`\n\n# Garden\n`);
    const { tasks } = await app.state();
    const mine = tasks.find(({ title }) => title === 'Private task');
    assert.ok(mine, heading);
    await app.act('change', { id: mine.id, state: 'done' });
    const all = [await app.state(), await claude.list(), await claude.start(), (await app.person('/api/keep/changes')).body];
    assert.doesNotMatch(JSON.stringify(all), new RegExp(SECRET), heading);
  }
  // Ticked while the section was open, and closed after that.
  await app.rewrite(`## Garden\n- [ ] ${SECRET} seeds \`today:${DAY}\``);
  await app.act('change', { id: (await app.task(`${SECRET} seeds`)).id, state: 'done' });
  assert.match(JSON.stringify(await claude.list()), new RegExp(SECRET));
  await app.act('settings', { close: 'Garden' });
  assert.doesNotMatch(JSON.stringify([await app.state(), await claude.list(), await claude.start(), (await app.person('/api/keep/changes')).body]), new RegExp(SECRET));
  const { files } = await collectExport({ dataDir: app.dataDir });
  assert.doesNotMatch(JSON.stringify(files.map(({ text }) => String(text))), new RegExp(SECRET));
  await app.close();
  for (const one of await fs.readdir(app.dataDir, { recursive: true, withFileTypes: true })) {
    if (one.isFile()) assert.equal((await fs.readFile(path.join(one.parentPath, one.name))).includes(SECRET), false, one.name);
  }
});

const TWICE = `## Garden\n- [ ] Order seeds \`today:${DAY}\`\n- [ ] Call back \`today:${DAY}#1\`\n- [ ] Find a bench\n- [ ] Call back \`today:${DAY}#2\`\n- [ ] Sweep the path\n`;
test('with the same words twice, a tick belongs to one of them, and to none when that is not certain', async (t) => {
  const app = await open(t);
  const claude = await app.add('Claude Code');
  await app.act('file', { path: app.file });
  await app.act('settings', { listAgent: claude.id });
  const both = async () => (await app.state()).tasks.filter(({ title }) => title === 'Call back').map(({ state, place }) => [place, state]);
  const tick = async (place) => app.act('change', { id: (await app.state()).tasks.find((one) => one.title === 'Call back' && one.place === place).id, state: 'done' });
  await app.rewrite(TWICE);
  await tick(2);
  assert.deepEqual(await both(), [[1, 'todo'], [2, 'done']]);
  // A line above, and then the first of the two goes. It is still the same one.
  await app.rewrite(`- [ ] Water the plants\n${TWICE}`);
  assert.deepEqual(await both(), [[1, 'todo'], [2, 'done']]);
  assert.equal((await claude.list()).changes[0].line, 6);
  await app.rewrite(TWICE.replace(`- [ ] Call back \`today:${DAY}#1\`\n`, ''));
  assert.deepEqual(await both(), [[2, 'done']]);
  // The ticked one goes, and the other must not be ticked for it.
  await app.rewrite(TWICE);
  if ((await both())[1][1] !== 'done') await tick(2);
  await app.rewrite(TWICE.replace(`- [ ] Call back \`today:${DAY}#2\`\n`, ''));
  assert.deepEqual(await both(), [[1, 'todo']]);
  assert.deepEqual((await claude.list()).changes, []);
  const { lost } = (await app.state()).list;
  assert.deepEqual(lost.map(({ title }) => title), ['Call back'], 'The page says it.');
  assert.equal((await app.act('remove', { id: lost[0].id })).status, 200);
  assert.deepEqual((await app.state()).list.lost, []);

  // Two that are the same in everything, with one above them taken away.
  const same = `- [ ] Call back \`today:${DAY}#1\`\n`;
  await app.rewrite(`## Garden\n${same}${same}${same}`);
  const [, second] = (await app.state()).tasks.filter(({ title }) => title === 'Call back');
  await app.act('change', { id: second.id, state: 'done' });
  await app.rewrite(`## Garden\n${same}${same}`);
  assert.deepEqual(await both(), [[1, 'todo'], [1, 'todo']]);
  assert.equal((await app.state()).list.lost.length, 1);
});

test('a tick in the list goes to the next agent, stays after a week, and an edit does not open it again', async (t) => {
  const app = await open(t);
  const [claude, codex] = [await app.add('Claude Code'), await app.add('Codex')];
  await app.act('file', { path: app.file });
  await app.act('settings', { listAgent: claude.id });
  const later = new Date(Date.parse(DAY) + 7 * 86_400_000).toISOString().slice(0, 10);
  const list = `## Garden\n- [ ] Order seeds \`today:${later}\``;
  await app.rewrite(list);
  await app.act('change', { id: (await app.task('Order seeds')).id, state: 'done' });
  assert.equal((await claude.list()).changes.length, 1);
  await app.act('settings', { listAgent: codex.id });
  assert.deepEqual([(await claude.list()).changes, (await codex.list()).changes.map(({ title, value }) => [title, value])], [[], [['Order seeds', 'done']]]);
  await app.act('settings', { listAgent: '' });
  await app.person('/api/agents/remove', { id: codex.id });
  await app.act('settings', { listAgent: claude.id });
  assert.equal((await claude.list()).changes.length, 1, 'It waited for somebody.');

  app.clock.ahead = 7 * 86_400_000 + 60_000;
  await until(async () => (await app.task('Order seeds'))?.notToldAt);
  const said = async () => { const { state, isWaiting, keptBy } = await app.task('Order seeds'); return [state, isWaiting, keptBy]; };
  assert.deepEqual(await said(), ['done', false, 'Claude Code']);
  assert.deepEqual((await claude.list()).changes, []);
  await claude.start();
  await app.rewrite(list.replace('Order seeds', 'Order seeds `due:2027-01-31`'));
  assert.deepEqual(await said(), ['done', false, 'Claude Code'], 'An edit of the line leaves the tick.');
  await app.rewrite(list.replace('[ ]', '[x]'));
  assert.equal((await app.task('Order seeds'))?.notToldAt, undefined, 'The list has it.');
});

test('a hostile list takes no time', (t) => {
  const size = 2_000_000;
  const hostile = { spaces: `- [ ] a${' '.repeat(size)}b`, brackets: `- [ ] ${'['.repeat(size)}`, links: `- [ ] ${'[a]('.repeat(size / 4)}`, marks: `- [ ] ${'*_`'.repeat(size / 3)}`, comments: '<!--'.repeat(size / 4), numbers: '1. '.repeat(size / 3), heading: `# ${'# '.repeat(size / 2)}x`, signs: `${'- '.repeat(size / 2)}x`, lines: 'a\n'.repeat(size / 2), blank: `${' \n'.repeat(size / 2)}x`, headings: '## \n'.repeat(size / 4), code: '```\n'.repeat(size / 4) };
  const times = Object.entries(hostile).map(([name, text]) => {
    const from = performance.now();
    readList(text);
    return [name, Math.round(performance.now() - from)];
  });
  t.diagnostic(times.map((one) => one.join(' ')).join(', '));
  for (const [name, ms] of times) assert.ok(ms < 5000, `${name}: ${ms} ms`);
});

test('the server starts before the list is read, also when it never answers', async (t) => {
  // A pipe that nobody writes in.
  const dataDir = await tempDir(t);
  const pipe = path.join(dataDir, 'tasks.md');
  execFileSync('mkfifo', [pipe]);
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'modules', 'work.json'), JSON.stringify({ isOn: true, file: pipe }));
  const started = openReaders(t, { dataDir, accounts: [], modules: [agents, keep, createWorkModule({ pollMs: 20 })] });
  const app = await Promise.race([started, new Promise((resolve) => { setTimeout(resolve, 10_000, null); })]);
  assert.ok(app, 'The server did not start.');
  assert.equal((await app.person(SERVER_API.items)).status, 200);
});
