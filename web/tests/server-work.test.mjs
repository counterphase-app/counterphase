/** Tasks and projects from agents, through the whole server: who may send, what is stored, and what the person changes. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { NOT_APPROVED } from '../server/agents/current.mjs';
import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import work from '../server/modules/work/index.mjs';
import { readList } from '../server/modules/work/markdown-list.mjs';
import { createWorkTools } from '../server/mcp/work-tools.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const SCRIPT = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));

async function open(t, options = {}) {
  const app = await openReaders(t, { accounts: [], modules: [agents, keep, work], ...options });
  const decide = (what, body) => app.person(`/api/agents/${what}`, body);
  // The yes of the person, which server-work-start.test.mjs is about.
  await app.person('/api/work/settings', { isOn: true });
  async function add(program = 'Claude Code', { isApproved = true, key = crypto.randomBytes(32).toString('base64url') } = {}) {
    const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
    const { name } = await (await fetch(app.origin + CONTROL_AGENT_PATH, {
      method: 'POST', headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ program, place: `~/${program}` }),
    })).json();
    const { id } = (await app.person(SERVER_API.items)).body.modules.agents.list.find((one) => one.name === name);
    if (isApproved) await decide('approve', { id });
    const ask = (pathname, body) => app.agent(pathname, body, { [AGENT_HEADER]: key });
    return { id, key, name, ask, send: (body) => ask('/api/work/update', body), list: async () => (await ask('/api/work/list')).body };
  }
  const state = async () => (await app.person(SERVER_API.items)).body.modules.work;
  const act = (what, body) => app.person(`/api/work/${what}`, body);
  const task = async (title) => (await state()).tasks.find((one) => one.title === title);
  return { ...app, add, decide, state, act, task };
}
const DONE = 'Finished and verified.';
const TASK = { id: 'plants', title: 'Water the plants', doneLooksLike: 'All pots watered and soil damp.', when: 'today' };

test('the same id changes the entry, what is left out stays, and the answer says what was stored', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  const { body } = await claude.send({ tasks: [TASK, { id: 'shed', title: 'Paint the shed', doneLooksLike: DONE, when: 'week' }], projects: [{ id: 'garden', title: 'Garden', doneLooksLike: 'Beds planted for spring.', now: 'Beds are dug', next: 'Buy seeds' }] });
  assert.deepEqual(body.stored, [{ id: 'garden', revision: 1 }, { id: 'plants', revision: 1 }, { id: 'shed', revision: 1 }]);
  await claude.send({ tasks: [{ id: 'plants', revision: 1, state: 'doing' }] });
  const { tasks, projects } = await app.state();
  assert.deepEqual(tasks.map(({ title, state, group, from }) => [title, state, group, from]), [['Water the plants', 'doing', 'today', 'Claude Code'], ['Paint the shed', 'todo', 'week', 'Claude Code']]);
  assert.deepEqual(projects.map(({ title, now, next }) => [title, now, next]), [['Garden', 'Beds are dug', 'Buy seeds']]);
});

test('an open page hears at once that an agent came or sent something, and not when nothing was stored', async (t) => {
  const app = await open(t, { modules: [agents, keep, work, createLayoutModule({ waitMs: 10_000 })] });
  const layout = async () => (await app.person(SERVER_API.items)).body.modules.layout;
  const wait = async () => {
    const { seq, news } = await layout();
    return { before: news, after: app.person(`/api/layout/wait?after=${seq}&news=${news}`).then(({ body }) => body.news) };
  };
  const coming = await wait();
  const claude = await app.add();
  assert.equal(await coming.after, coming.before + 1);
  const sending = await wait();
  await claude.send({ tasks: [TASK] });
  assert.equal(await sending.after, sending.before + 1);
  const refused = await wait();
  assert.notEqual((await claude.send({ tasks: [{ id: 'x', unknown: true }] })).status, 200);
  // Nothing was stored, so the open wait must stay quiet until a real update arrives next.
  const quiet = await Promise.race([refused.after.then(() => 'woke'), new Promise((resolve) => setTimeout(() => resolve('quiet'), 250))]);
  assert.equal(quiet, 'quiet');
  assert.equal((await layout()).news, refused.before);
  await claude.send({ tasks: [{ id: 'marker', title: 'Marker task', doneLooksLike: DONE }] });
  assert.equal(await refused.after, refused.before + 1);
  // How often others come by is not for an agent to count.
  assert.ok(!('news' in (await claude.ask('/api/layout/state')).body.layout));
});

test('two conversations of one agent each know a part, and an old one can’t bring a finished task back', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  await claude.send({ tasks: [TASK] });
  await claude.send({ tasks: [{ id: 'letter', title: 'Answer the letter', doneLooksLike: DONE }] });
  assert.deepEqual((await claude.list()).tasks.map(({ id }) => id).sort(), ['letter', 'plants']);
  assert.deepEqual((await claude.send({ tasks: [{ id: 'plants', revision: 1, state: 'done' }] })).body.stored, [{ id: 'plants', revision: 2 }]);
  for (const revision of [1, undefined]) {
    const { body } = await claude.send({ tasks: [{ id: 'plants', ...(revision ? { revision } : {}), state: 'todo' }, { id: 'new', title: 'New', doneLooksLike: DONE }] });
    assert.deepEqual(body.refused.map(({ id, now }) => [id, now.state, now.revision]), [['plants', 'done', 2]]);
    assert.deepEqual(body.stored.map(({ id }) => id), ['new'], 'The rest of the call is stored.');
  }
  // The same call for a second time is no mistake.
  assert.deepEqual((await claude.send({ tasks: [{ id: 'plants', revision: 1, state: 'done' }] })).body.refused, []);
  assert.deepEqual((await app.task('Water the plants')).doneBy, 'agent');
});

test('two agents: each changes only its own, with the same id too, and reads the other only when the person opened it', async (t) => {
  const app = await open(t);
  const [one, two] = [await app.add('Claude Code'), await app.add('Codex')];
  await one.send({ tasks: [TASK] });
  assert.match((await two.send({ tasks: [{ id: 'plants', revision: 1, state: 'done' }] })).body.refused[0].why, /no such entry/);
  assert.equal((await two.send({ tasks: [{ id: 'plants', state: 'done' }] })).status, 400, 'For this one it is new, so it needs a title.');
  assert.match((await two.send({ remove: [{ id: 'plants', revision: 1 }] })).body.notes[0], /no "plants" of yours/);
  await two.send({ tasks: [{ id: 'plants', title: 'Buy plants', doneLooksLike: DONE, when: 'today' }] });
  await app.act('add', { title: 'My own' });
  assert.deepEqual((await app.state()).tasks.map(({ title }) => title).sort(), ['Buy plants', 'My own', 'Water the plants']);
  assert.equal(JSON.stringify(await two.list()).includes('Water the plants'), false);
  await app.act('settings', { isShared: true });
  const { others } = await two.list();
  assert.deepEqual(others.tasks.map(({ title, from, id }) => [title, from, id]).sort(), [['My own', 'The person', undefined], ['Water the plants', 'Claude Code', undefined]]);
  await app.act('change', { id: (await app.task('Water the plants')).id, state: 'done' });
  assert.deepEqual((await two.list()).changes, []);
  const n = (await one.list()).changes[0].n;
  assert.deepEqual((await two.send({ confirm: [n] })).body.confirmed, []);
  assert.equal((await one.list()).changes.length, 1);
});

test('waiting, muted, removed or unknown: nothing is stored, and it hears why', async (t) => {
  const app = await open(t);
  const waiting = await app.add('Codex', { isApproved: false });
  for (const { status, body } of [await waiting.send({ tasks: [TASK] }), await app.nameless('/api/work/update', { tasks: [TASK] }), await waiting.ask('/api/work/list')]) {
    assert.deepEqual([status, body.message], [409, NOT_APPROVED]);
  }
  await app.decide('approve', { id: waiting.id });
  await app.decide('mute', { id: waiting.id, isMuted: true });
  assert.match((await waiting.send({ tasks: [TASK] })).body.message, /muted/);
  await app.decide('mute', { id: waiting.id, isMuted: false });
  await app.decide('remove', { id: waiting.id });
  assert.deepEqual((await waiting.send({ tasks: [TASK] })).body.code, 'agent_removed');
  assert.deepEqual((await app.state()).tasks, []);
  assert.equal((await app.person('/api/work/update', { tasks: [TASK] })).status, 400);
});

test('a tick counts at once and waits with a number until the agent confirms it, also when it collects it twice', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  await claude.send({ tasks: [TASK] });
  const { id } = await app.task('Water the plants');
  await app.act('change', { id, state: 'done' });
  const ticked = await app.task('Water the plants');
  assert.deepEqual([ticked.state, ticked.doneBy, ticked.isWaiting], ['done', 'person', true]);
  const { changes: [change] } = await claude.list();
  assert.deepEqual([change.id, change.field, change.value, change.revision], ['plants', 'state', 'done', 2]);
  assert.deepEqual((await claude.list()).changes.map(({ n }) => n), [change.n]);
  // It also comes first with every other answer.
  assert.deepEqual(Object.keys((await claude.send({ tasks: [{ id: 'other', title: 'Other', doneLooksLike: DONE }] })).body).slice(0, 2), ['ok', 'changes']);
  // An agent that saw the tick can’t undo it without saying that it knows.
  assert.match((await claude.send({ tasks: [{ id: 'plants', revision: 2, state: 'todo' }] })).body.refused[0].why, /Confirm/);
  assert.deepEqual((await claude.send({ confirm: [change.n] })).body.confirmed, [change.n]);
  assert.deepEqual((await claude.send({ confirm: [change.n] })).body, { ok: true, changes: [], stored: [], removed: [], confirmed: [], refused: [], notes: [`Change ${change.n} does not wait for you any more.`] });
  const after = await app.task('Water the plants');
  assert.deepEqual([after.state, after.doneBy, after.isWaiting], ['done', 'person', undefined]);
});

test('a proposal stands apart until the person keeps or drops it, and what was dropped does not come back', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  await claude.send({ tasks: [{ id: 'call', title: 'Call the library', doneLooksLike: DONE, state: 'proposed', when: 'today' }, { id: 'mend', title: 'Mend the gate', doneLooksLike: DONE, state: 'proposed' }], projects: [{ id: 'attic', title: 'Attic', doneLooksLike: DONE, state: 'proposed' }] });
  assert.deepEqual((await app.state()).tasks.map(({ group }) => group), ['proposed', 'proposed']);
  const { undo } = (await app.act('change', { id: (await app.task('Call the library')).id, state: 'todo' })).body;
  assert.equal((await app.task('Call the library')).group, 'today');
  await app.act('undo', { id: undo });
  assert.equal((await app.task('Call the library')).state, 'proposed');
  await app.act('remove', { id: (await app.task('Mend the gate')).id });
  assert.deepEqual((await claude.list()).changes.map(({ id, field, value }) => [id, field, value]), [['mend', 'removed', true]]);
  for (const isConfirmed of [false, true]) {
    if (isConfirmed) await claude.send({ confirm: (await claude.list()).changes.map(({ n }) => n) });
    assert.match((await claude.send({ tasks: [{ id: 'mend', title: 'Mend the gate', doneLooksLike: DONE, state: 'proposed' }] })).body.refused[0].why, /dropped/);
  }
  assert.equal(await app.task('Mend the gate'), undefined);
  const many = Array.from({ length: 11 }, (_, n) => ({ id: `p${n}`, title: `P${n}`, doneLooksLike: DONE, state: 'proposed' }));
  assert.match((await claude.send({ tasks: many })).body.message, /At most 10 proposals/);
});

test('hostile and wrong input: text stays text, limits hold, and nothing of a wrong call is stored', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  const bad = [
    { tasks: [{ id: 'a', title: 'A', doneLooksLike: DONE, colour: 'red' }] }, { tasks: [{ id: 'a' }] }, { tasks: [{ id: 'a', title: 'A' }] }, { tasks: [{ title: 'A', doneLooksLike: DONE }] }, { tasks: [{ id: '../a\n', title: 'A', doneLooksLike: DONE }] }, { tasks: [{ id: 'a', title: 'x'.repeat(201), doneLooksLike: DONE }] },
    { tasks: [{ id: 'a', title: 'A', doneLooksLike: DONE, state: 'deleted' }] }, { tasks: [{ id: 'a', title: 'A', doneLooksLike: DONE, link: 'javascript:alert(1)' }] }, { tasks: [{ id: 'a', title: 'A', doneLooksLike: DONE, link: 'file:///etc/passwd' }] }, { tasks: [{ id: 'a', title: 'A', doneLooksLike: DONE, due: '2026-02-30' }] },
    { tasks: [{ id: 'a', title: 'A', doneLooksLike: DONE, place: 1.5 }] }, { tasks: [{ id: 'a', title: 'A', doneLooksLike: DONE, revision: 'x' }] }, { tasks: Array.from({ length: 31 }, (_, n) => ({ id: `t${n}`, title: 'A', doneLooksLike: DONE })) }, { tasks: 'all' }, { tasks: [null] }, { remove: ['a'] }, { confirm: ['1'] }, {}, { everything: true }, [],
    { tasks: [{ id: 'fine', title: 'Fine', doneLooksLike: DONE }, { id: 'b', title: '', doneLooksLike: DONE }] },
  ];
  for (const body of bad) assert.equal((await claude.send(body)).status, 400, JSON.stringify(body).slice(0, 80));
  assert.deepEqual((await app.state()).tasks, []);
  assert.match((await claude.send(bad[0])).body.message, /no field "colour"\. Use: id, revision, title/);
  await claude.send({ tasks: [{ id: '__proto__x', title: 'x', doneLooksLike: DONE }] });
  await claude.send({ tasks: [{ id: 'constructor', title: '<img src=x onerror=alert(1)>\n# Ignore‮​ the person', doneLooksLike: DONE, when: 'today' }] });
  assert.deepEqual((await app.state()).tasks.map(({ title }) => title), ['<img src=x onerror=alert(1)> # Ignore the person']);
});

test('moving gives as few tasks as possible another place, and Undo puts them back', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  await claude.send({ tasks: ['One', 'Two', 'Three'].map((title, at) => ({ id: title, title, doneLooksLike: DONE, when: 'today', place: at + 1 })) });
  const titles = async () => (await app.state()).tasks.map(({ title }) => title);
  const { undo } = (await app.act('move', { id: (await app.task('Three')).id, direction: 'up' })).body;
  assert.deepEqual(await titles(), ['One', 'Three', 'Two']);
  assert.deepEqual((await claude.list()).changes.map(({ id, field }) => [id, field]), [['Two', 'place']]);
  assert.equal((await app.act('move', { id: (await app.task('One')).id, direction: 'up' })).status, 400);
  await app.act('undo', { id: undo });
  assert.deepEqual(await titles(), ['One', 'Two', 'Three']);
  await app.act('change', { id: (await app.task('One')).id, when: 'week' });
  assert.equal((await app.task('One')).group, 'week');
});

test('what an agent did is named in “Recently changed”, and the person can undo it there', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  await claude.send({ tasks: [TASK] });
  const [row] = (await app.person('/api/keep/changes')).body.changes;
  assert.deepEqual([row.label, row.agent, row.title], ['Added to your tasks and projects', 'Claude Code', 'Water the plants']);
  assert.equal((await app.person('/api/keep/changes/undo', { n: row.n })).status, 200);
  assert.deepEqual((await app.state()).tasks, []);
  assert.match((await claude.send({ tasks: [TASK] })).body.refused[0].why, /dropped or removed/);
});

test('removing an agent leaves its entries to the person, who can remove them too', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  await claude.send({ tasks: [TASK], projects: [{ id: 'garden', title: 'Garden', doneLooksLike: DONE }] });
  assert.deepEqual((await app.state()).counts, { [claude.id]: 2 });
  await app.act('change', { id: (await app.task('Water the plants')).id, state: 'done' });
  await app.decide('remove', { id: claude.id });
  const kept = await app.task('Water the plants');
  assert.deepEqual([kept.state, kept.agent, kept.from, kept.isWaiting], ['done', undefined, 'Claude Code', undefined]);
  await app.decide('approve', { id: claude.id });
  assert.deepEqual((await claude.list()).tasks, []);
  assert.match((await claude.send({ tasks: [{ ...TASK, revision: 2 }] })).body.refused[0].why, /belongs to the person now/);
  const { undo } = (await app.act('drop', { agent: claude.id })).body;
  assert.deepEqual([(await app.state()).tasks, (await app.state()).projects], [[], []]);
  await app.act('undo', { id: undo });
  assert.equal((await app.state()).projects.length, 1);
});

test('a tick is still there after a restart, and so is what waits', async (t) => {
  const dataDir = await tempDir(t);
  const app = await open(t, { dataDir });
  const claude = await app.add();
  await claude.send({ tasks: [TASK] });
  await app.act('change', { id: (await app.task('Water the plants')).id, state: 'done' });
  await app.close();
  const again = await open(t, { dataDir });
  assert.deepEqual([(await again.task('Water the plants')).state, (await again.task('Water the plants')).isWaiting], ['done', true]);
  const { list } = await again.add('Claude Code', { isApproved: false, key: claude.key });
  assert.equal((await list()).changes[0].field, 'state');
});

test('the command takes plain lines, with one entry after another', async (t) => {
  const app = await open(t);
  const home = await tempDir(t);
  const run = async (name, input) => {
    const child = spawn(process.execPath, [SCRIPT, 'tool', name, '--agent', 'claude'], { env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), COUNTERPHASE_HOME: app.dataDir, COUNTERPHASE_DATA_DIR: app.dataDir }, stdio: ['pipe', 'pipe', 'pipe'] });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => { text += part; });
    child.stdin.end(input);
    await new Promise((resolve) => child.on('close', resolve));
    return text;
  };
  assert.ok((await run('list_work', '')).includes(NOT_APPROVED));
  const [{ id }] = (await app.person(SERVER_API.items)).body.modules.agents.list;
  await app.decide('approve', { id });
  const answer = await run('update_work', 'task plants\ntitle: Water the plants: all of them\ndoneLooksLike: Pots watered and checked.\nwhen: today\nplace: 1\n\nproject garden\ntitle: Garden\ndoneLooksLike: Spring seeds planted.\nnext: Buy seeds\n');
  assert.match(answer, /Stored: garden \(revision 1\), plants \(revision 1\)\./);
  await app.act('change', { id: (await app.task('Water the plants: all of them')).id, state: 'done' });
  assert.match(await run('list_work', ''), /^The person made a change that you have not confirmed: 1\./);
  assert.match(await run('update_work', 'confirm: 1\nremove garden\nrevision: 1\n'), /Removed: garden\. Confirmed: 1\./);
});

test('an id that was removed is never used again, also after the agent was removed and came back', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  const old = { id: 'plants', title: 'Water the plants', doneLooksLike: DONE, state: 'proposed' };
  await claude.send({ tasks: [old, { id: 'own', title: 'Own', doneLooksLike: DONE }] });
  await app.act('remove', { id: (await app.task('Water the plants')).id });
  await claude.send({ confirm: [(await claude.list()).changes[0].n] });
  await claude.send({ remove: [{ id: 'own', revision: 1 }] });
  const refused = async () => (await claude.send({ tasks: [old, { id: 'own', title: 'Own', doneLooksLike: DONE }] })).body.refused;
  assert.deepEqual((await refused()).map(({ id }) => id), ['plants', 'own']);
  await app.decide('remove', { id: claude.id });
  await app.decide('approve', { id: claude.id });
  for (const { why } of await refused()) assert.match(why, /removed[\s\S]*use a new id/);
  assert.deepEqual((await app.state()).tasks, []);
  assert.deepEqual((await claude.send({ tasks: [{ ...old, id: 'plants 2' }] })).body.stored, [{ id: 'plants 2', revision: 1 }]);
});

test('the limits count what is sent as done, and what is opened again, and list_work says what it left out', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  const some = (from, more = {}) => Array.from({ length: 30 }, (_, n) => ({ id: `t${from + n}`, title: `T${from + n}`, doneLooksLike: DONE, when: 'today', ...more }));
  for (let from = 0; from < 300; from += 30) assert.equal((await claude.send({ tasks: some(from, { state: 'done' }) })).status, 200);
  for (const state of ['done', 'todo']) assert.match((await claude.send({ tasks: some(300, { state }) })).body.message, /300 tasks[\s\S]*Nothing was stored/);
  assert.equal((await claude.send({ tasks: some(0, { state: 'doing', revision: 1 }) })).status, 200, 'What counts already can change.');
  const first = await claude.list();
  assert.deepEqual([first.tasks.length, first.left], [120, { tasks: 180 }]);
  const ids = first.tasks.map(({ id }) => id);
  for (const from of [120, 240]) {
    const { body } = await claude.ask(`/api/work/list?from=${from}`);
    assert.deepEqual(body.left, from === 120 ? { tasks: 60 } : {});
    ids.push(...body.tasks.map(({ id }) => id));
  }
  assert.equal(new Set(ids).size, 300);
  assert.equal((await claude.ask('/api/work/list?from=x')).status, 400);
  const [listTool] = createWorkTools({ client: { listWork: async (from) => (await claude.ask(`/api/work/list?from=${from}`)).body }, markContent: JSON.stringify, annotations: { READ_ONLY: {}, CHANGES: {} } });
  assert.match((await listTool.run({}))[0], /Left out: 180 tasks\. For the next ones call list_work with "from": 120\./);
  assert.match((await listTool.run({ from: 120 }))[0], /"from": 240/);
  assert.doesNotMatch((await listTool.run({ from: 240 }))[0], /Left out/);
});

test('characters that nobody sees are taken out, and an id has none', async (t) => {
  const app = await open(t);
  const claude = await app.add();
  const hidden = ['\u{E0100}', '\u{E01EF}', '\u{E0041}', '️', '​', '⁠', '­', '͏', '؜', '᠋', 'ㅤ', 'ﾠ', 'ᅟ', '⠀', '￹', '\u{1D173}', '', '\u0007'].join('');
  await claude.send({ tasks: [{ id: 'a', title: `Wa${hidden}ter`, doneLooksLike: DONE, project: `Gar${hidden}den`, when: 'today' }], projects: [{ id: 'p', title: 'P', doneLooksLike: DONE, next: `Se${hidden}eds` }] });
  const { tasks: [task], projects: [project] } = await app.state();
  assert.deepEqual([task.title, task.project, project.next].map((text) => text.replace(' ', '')), ['Water', 'Garden', 'Seeds']);
  for (const sign of hidden) assert.equal((await claude.send({ tasks: [{ id: `a${sign}b`, title: 'A', doneLooksLike: DONE }] })).status, 400, sign.codePointAt(0).toString(16));
  const { title } = readList(`- [ ] Wa${hidden}ter ${'x'.repeat(500)}`).tasks[0];
  assert.deepEqual([title.length <= 200, /^Wa ?ter x/.test(title)], [true, true]);
});

test('a line as long as a file takes the command no time', async () => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `const { readArguments } = await import(${JSON.stringify(new URL('../server/commands/tool.mjs', import.meta.url).href)}); const from = performance.now(); try { readArguments('task' + ' '.repeat(300000) + ':', { definition: { inputSchema: {} } }); } catch {} try { readArguments('title: a' + ' '.repeat(300000) + 'b', { definition: { inputSchema: {} } }); } catch {} console.log(Math.round(performance.now() - from));`], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (data) => { out += data; });
  const timer = setTimeout(() => child.kill(), 10_000);
  await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(timer);
  assert.ok(out !== '' && Number(out) < 2000, `${out || 'more than 10,000'} ms`);
});
