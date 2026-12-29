/**
 * Tests for safe STATUS.md reading and parsing:
 * - FORMAT.md compatibility
 * - Symlink refusal, size limit, binary/UTF-8, every broken form
 * - Last-good-state preservation and recovery
 * - Read-only folder (never writes, runs nothing)
 * - Two processes writing one file 200 times concurrently
 * - 30 invented projects
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { isDate, LIMIT, parseStatus, STATES } from '../server/modules/progress/format.mjs';
import { MAX_BYTES, readProject, resolveFolder, STATUS_FILE } from '../server/modules/progress/reader.mjs';

const VALID_STATUS = `# Garden office

A quiet place to work by spring.

Owner: Builder
Due: 2027-03-31
Threads: thread-1, thread-2

<!-- Internal note -->

## Needs you
- Choose the window colour | blocks: Order windows | due: 2027-01-10 | how: Reply "oak" or "white" to Builder | on: 2026-12-01

## Steps
- confirmed: Pick the spot | proof: You approved the sketch | on: 2026-11-02
- tested: Check the ground | proof: Two holes dug, dry at 80 cm
- done: Draw the plan
- now: Compare three suppliers | by: Builder
- waiting: Order windows | for: The window colour | due: 2027-01-15
- todo: Lay the floor
`;

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-progress-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));
  return dir;
}

test('parseStatus reads the full FORMAT.md structure and keeps hostile text plain', () => {
  const parsed = parseStatus(VALID_STATUS.replace(/\n/g, '\r\n'));
  assert.equal(parsed.title, 'Garden office');
  assert.equal(parsed.goal, 'A quiet place to work by spring.');
  assert.equal(parsed.owner, 'Builder');
  assert.equal(parsed.due, '2027-03-31');
  assert.deepEqual(parsed.threads, ['thread-1', 'thread-2']);
  assert.equal(parsed.problems.length, 0);
  assert.equal(parsed.needs.length, 1);
  assert.equal(parsed.needs[0].blocks, 'Order windows');
  assert.equal(parsed.needs[0].due, '2027-01-10');
  assert.equal(parsed.needs[0].on, '2026-12-01');
  assert.deepEqual(parsed.steps.map((s) => s.state), ['confirmed', 'tested', 'done', 'now', 'waiting', 'todo']);
  assert.equal(parsed.steps[0].proof, 'You approved the sketch');
  assert.equal(parsed.steps[3].by, 'Builder');
  assert.equal(parsed.steps[4].for, 'The window colour');

  const hostile = '# <img src=x onerror=alert(1)>\n\n## Steps\n- now: <script>evil()</script> | by: <b>Agent</b>\n';
  const parsedHostile = parseStatus(hostile);
  assert.equal(parsedHostile.title, '<img src=x onerror=alert(1)>');
  assert.equal(parsedHostile.steps[0].title, '<script>evil()</script>');
  assert.equal(parsedHostile.problems.length, 0);
});

test('parseStatus reports every broken line form without dropping lines silently', () => {
  assert.equal(isDate('2026-02-30'), false);
  assert.equal(isDate('2026-12-31'), true);

  const broken = [
    '# Broken sample',
    'Due: 2026-02-30',
    '## Unknown section',
    '- ignored inside unknown',
    '## Needs you',
    'missing dash',
    '- | blocks: no title',
    '- Bad extra | notafield',
    '- Bad date | due: 2026-13-45',
    '## Steps',
    '- bogus: Unknown state',
    '- waiting: Missing for',
    '- tested: Missing proof',
    '- confirmed: Also missing proof',
    `- todo: ${'x'.repeat(LIMIT.line + 5)}`,
  ].join('\n');

  const parsed = parseStatus(broken);
  assert.equal(parsed.title, 'Broken sample');
  assert.equal(parsed.due, '');
  assert.ok(parsed.problems.length >= 10, `expected >= 10 problems, got ${parsed.problems.length}`);
  assert.ok(parsed.problems.some((p) => p.reason.includes('2026-12-31')));
  assert.ok(parsed.problems.some((p) => p.reason.includes('Needs you')));
  assert.ok(parsed.problems.some((p) => p.reason.includes('- ')));
  assert.ok(parsed.problems.some((p) => p.reason.includes(STATES.join(', '))));
  assert.ok(parsed.problems.some((p) => p.reason.includes('for:')));
  assert.ok(parsed.problems.some((p) => p.reason.includes('proof:')));
  assert.ok(parsed.problems.some((p) => p.reason.includes('too long')));

  // Unclosed comment
  const unclosed = '# Half\n<!-- comment never closes\n## Steps\n- todo: A\n';
  const parsedUnclosed = parseStatus(unclosed);
  assert.equal(parsedUnclosed.unclosedComment, true);
  assert.ok(parsedUnclosed.problems.some((p) => p.reason.includes('comment')));

  // Limits on steps and needs
  const many = [
    '# Many',
    '## Needs you',
    ...Array.from({ length: LIMIT.needs + 2 }, (_, i) => `- Need ${i}`),
    '## Steps',
    ...Array.from({ length: LIMIT.steps + 2 }, (_, i) => `- todo: Step ${i}`),
  ].join('\n');
  const parsedMany = parseStatus(many);
  assert.equal(parsedMany.needs.length, LIMIT.needs);
  assert.equal(parsedMany.steps.length, LIMIT.steps);
  assert.ok(parsedMany.problems.some((p) => p.reason.includes('Too many requests')));
  assert.ok(parsedMany.problems.some((p) => p.reason.includes('Too many steps')));
});

test('readProject refuses symlinks, huge files, directories, binary and invalid UTF-8, and keeps last good state', async (t) => {
  const root = await makeTempDir(t);
  const projectDir = path.join(root, 'alpha');
  const outsideFile = path.join(root, 'secret.txt');
  await fs.mkdir(projectDir);
  await fs.writeFile(outsideFile, '# Secret outside\n## Steps\n- todo: Should never be read\n');
  const statusPath = path.join(projectDir, STATUS_FILE);

  // 1. Missing before any good state
  const missingFirst = await readProject({ id: 'p1', folder: projectDir });
  assert.equal(missingFirst.project.hasGood, false);
  assert.equal(missingFirst.project.issue.kind, 'missing');

  // 2. Write valid file -> good state
  await fs.writeFile(statusPath, VALID_STATUS);
  const good = await readProject({ id: 'p1', folder: projectDir });
  assert.equal(good.project.hasGood, true);
  assert.equal(good.project.title, 'Garden office');
  assert.equal(good.project.issue, null);
  assert.equal(good.project.steps.length, 6);

  // 3. Empty (half-written) -> keeps last good state and says so
  await fs.writeFile(statusPath, '');
  const empty = await readProject({ id: 'p1', folder: projectDir, previous: good.project, entryTimes: good.entryTimes });
  assert.equal(empty.project.title, 'Garden office');
  assert.equal(empty.project.steps.length, 6);
  assert.equal(empty.project.issue.kind, 'half_written');
  assert.match(empty.project.issue.message, /last good state/);

  // 4. Unclosed comment (half-written) -> keeps last good state
  await fs.writeFile(statusPath, '# Garden office\n<!-- cut off');
  const half = await readProject({ id: 'p1', folder: projectDir, previous: good.project, entryTimes: good.entryTimes });
  assert.equal(half.project.steps.length, 6);
  assert.equal(half.project.issue.kind, 'half_written');

  // 5. No title (broken) -> keeps last good state
  await fs.writeFile(statusPath, 'random broken text without heading');
  const noTitle = await readProject({ id: 'p1', folder: projectDir, previous: good.project, entryTimes: good.entryTimes });
  assert.equal(noTitle.project.title, 'Garden office');
  assert.equal(noTitle.project.issue.kind, 'broken');

  // 6. Huge file (> MAX_BYTES) -> keeps last good state
  await fs.writeFile(statusPath, `# Big\n${'a'.repeat(MAX_BYTES + 100)}`);
  const huge = await readProject({ id: 'p1', folder: projectDir, previous: good.project, entryTimes: good.entryTimes });
  assert.equal(huge.project.title, 'Garden office');
  assert.equal(huge.project.issue.kind, 'huge');

  // 7. Binary / NUL bytes -> keeps last good state
  await fs.writeFile(statusPath, Buffer.from([0x23, 0x20, 0x41, 0x00, 0x42]));
  const bin = await readProject({ id: 'p1', folder: projectDir, previous: good.project, entryTimes: good.entryTimes });
  assert.equal(bin.project.title, 'Garden office');
  assert.equal(bin.project.issue.kind, 'broken');

  // 8. Invalid UTF-8 -> keeps last good state
  await fs.writeFile(statusPath, Buffer.from([0xff, 0xfe, 0x80]));
  const badUtf8 = await readProject({ id: 'p1', folder: projectDir, previous: good.project, entryTimes: good.entryTimes });
  assert.equal(badUtf8.project.title, 'Garden office');
  assert.equal(badUtf8.project.issue.kind, 'broken');

  // 9. Symlink pointing outside chosen folder -> refused, never reads outsideFile, keeps last good state
  await fs.rm(statusPath);
  await fs.symlink(outsideFile, statusPath);
  const symOutside = await readProject({ id: 'p1', folder: projectDir, previous: good.project, entryTimes: good.entryTimes });
  assert.equal(symOutside.project.title, 'Garden office');
  assert.notEqual(symOutside.project.title, 'Secret outside');
  assert.equal(symOutside.project.issue.kind, 'symlink');

  // 10. Symlink pointing inside chosen folder -> also refused (only STATUS.md itself)
  const insideOther = path.join(projectDir, 'other.md');
  await fs.writeFile(insideOther, '# Other\n## Steps\n- todo: X\n');
  await fs.rm(statusPath);
  await fs.symlink(insideOther, statusPath);
  const symInside = await readProject({ id: 'p1', folder: projectDir, previous: good.project, entryTimes: good.entryTimes });
  assert.equal(symInside.project.issue.kind, 'symlink');

  // 11. Directory named STATUS.md -> refused
  await fs.rm(statusPath);
  await fs.mkdir(statusPath);
  const dirStatus = await readProject({ id: 'p1', folder: projectDir, previous: good.project, entryTimes: good.entryTimes });
  assert.equal(dirStatus.project.issue.kind, 'not_file');

  // 12. Missing after good state -> keeps last good state
  await fs.rm(statusPath, { recursive: true });
  const gone = await readProject({ id: 'p1', folder: projectDir, previous: good.project, entryTimes: good.entryTimes });
  assert.equal(gone.project.title, 'Garden office');
  assert.equal(gone.project.issue.kind, 'missing');

  // 13. Recovers cleanly when valid file returns
  await fs.writeFile(statusPath, '# Garden office\n\n## Steps\n- confirmed: All done | proof: Checked\n');
  const recovered = await readProject({ id: 'p1', folder: projectDir, previous: gone.project, entryTimes: gone.entryTimes });
  assert.equal(recovered.project.issue, null);
  assert.equal(recovered.project.finished, true);
  assert.equal(recovered.project.steps.length, 1);
});

test('readProject never writes to the chosen folder (works on read-only 0o500 folder)', async (t) => {
  const root = await makeTempDir(t);
  const roDir = path.join(root, 'readonly-project');
  await fs.mkdir(roDir);
  await fs.writeFile(path.join(roDir, STATUS_FILE), VALID_STATUS, { mode: 0o400 });
  await fs.chmod(roDir, 0o500);
  t.after(async () => {
    await fs.chmod(roDir, 0o700).catch(() => {});
  });

  const resolved = await resolveFolder(roDir);
  assert.equal(resolved.ok, true);
  const res = await readProject({ id: 'ro', folder: roDir });
  assert.equal(res.project.hasGood, true);
  assert.equal(res.project.title, 'Garden office');
  assert.deepEqual(await fs.readdir(roDir), [STATUS_FILE]);
});

test('two processes writing one STATUS.md 200 times concurrently never crash reading and keep last good state', async (t) => {
  const root = await makeTempDir(t);
  const projectDir = path.join(root, 'race');
  await fs.mkdir(projectDir);
  const statusPath = path.join(projectDir, STATUS_FILE);
  await fs.writeFile(statusPath, '# Race project\n\n## Steps\n- now: Initial step | by: Init\n');

  const writerCode = `
    const fs = require('node:fs');
    const [file, name, count] = process.argv.slice(1);
    for (let i = 1; i <= Number(count); i++) {
      const text = '# Race project\\n\\n## Steps\\n- tested: Step ' + name + '-' + i + ' | proof: ok\\n- now: Active ' + name + '-' + i + ' | by: ' + name + '\\n';
      if (i % 4 === 0) {
        // Direct in-place write (can expose truncation/overlap to concurrent readers)
        fs.writeFileSync(file, text);
      } else {
        const tmp = file + '.' + name + '.' + process.pid + '.tmp';
        fs.writeFileSync(tmp, text);
        fs.renameSync(tmp, file);
      }
    }
  `;

  const startWriter = (name) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', writerCode, statusPath, name, '200'], { stdio: 'ignore' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`writer ${name} exited ${code}`))));
  });

  let state = await readProject({ id: 'race', folder: projectDir });
  assert.equal(state.project.hasGood, true);

  let reads = 0;
  let running = true;
  const writers = Promise.all([startWriter('AgentA'), startWriter('AgentB')]).finally(() => { running = false; });

  while (running) {
    state = await readProject({ id: 'race', folder: projectDir, previous: state.project, entryTimes: state.entryTimes });
    reads += 1;
    assert.equal(state.project.title, 'Race project');
    assert.ok(state.project.steps.length >= 1, 'never loses steps during concurrent writes');
  }
  await writers;

  // Final read after both writers finish
  const final = await readProject({ id: 'race', folder: projectDir, previous: state.project, entryTimes: state.entryTimes });
  assert.equal(final.project.hasGood, true);
  assert.equal(final.project.issue, null);
  assert.equal(final.project.title, 'Race project');
  assert.equal(final.project.steps.length, 2);
  assert.ok(reads > 0, 'performed concurrent reads');
});

test('30 invented projects are read cleanly and accurately', async (t) => {
  const root = await makeTempDir(t);
  const folders = [];
  for (let i = 1; i <= 30; i += 1) {
    const dir = path.join(root, `project-${String(i).padStart(2, '0')}`);
    await fs.mkdir(dir);
    const state = i % 5 === 0 ? 'waiting' : i % 3 === 0 ? 'tested' : 'now';
    const extra = state === 'waiting' ? ' | for: Delivery' : state === 'tested' ? ' | proof: 12 tests pass' : ' | by: Builder';
    await fs.writeFile(path.join(dir, STATUS_FILE), `# Invented Project ${i}\n\nGoal for project ${i}.\n\n## Steps\n- ${state}: Main step ${i}${extra}\n`);
    folders.push({ id: `p-${i}`, folder: dir });
  }

  const started = Date.now();
  const results = await Promise.all(folders.map((entry) => readProject(entry)));
  const elapsed = Date.now() - started;

  assert.equal(results.length, 30);
  assert.ok(results.every((r) => r.project.hasGood && r.project.issue === null));
  assert.equal(results[0].project.title, 'Invented Project 1');
  assert.equal(results[29].project.title, 'Invented Project 30');
  assert.ok(elapsed < 2000, `expected 30 projects in <2s, took ${elapsed}ms`);
});

test('a file that stays broken looks the same at every check', async (t) => {
  const folder = await makeTempDir(t);
  let at = Date.UTC(2026, 11, 14);
  const look = (previous) => readProject({ id: 'p', folder, previous, now: () => { at += 1000; return at; } }).then(({ project }) => project);
  const first = await look(null);
  assert.equal(first.issue.kind, 'missing');
  assert.deepEqual(await look(first), first);
});
