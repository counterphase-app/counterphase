/** Unit tests for findProjectFolders: depth cap, skips, symlink/hidden/key refusal, cap 40, no contents. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { findProjectFolders, MAX_RESULTS } from '../server/modules/progress/find-folders.mjs';

const TMP_BASE = '/private/tmp/claude-501/g1-1215';

async function makeTempRoot(t, prefix) {
  await fs.mkdir(TMP_BASE, { recursive: true });
  const dir = await fs.mkdtemp(path.join(TMP_BASE, `${prefix}-`));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function touch(filePath, content = '', mtimeSec) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
  if (mtimeSec !== undefined) {
    await fs.utimes(filePath, mtimeSec, mtimeSec);
    await fs.utimes(path.dirname(filePath), mtimeSec, mtimeSec);
  }
}

test('findProjectFolders finds STATUS.md, .git, and README.md+.git up to depth 3 and skips disallowed folders', async (t) => {
  const sandbox = await makeTempRoot(t, 'find-basic');
  const home = path.join(sandbox, 'home');
  const outside = path.join(sandbox, 'outside-project');
  await fs.mkdir(home, { recursive: true });

  // Valid depth 1: STATUS.md
  await touch(path.join(home, 'garden', 'STATUS.md'), '# Garden\nSECRET-STATUS-BODY\n', 1700000100);
  // Valid depth 2: .git folder
  await fs.mkdir(path.join(home, 'code', 'river', '.git'), { recursive: true });
  await fs.utimes(path.join(home, 'code', 'river', '.git'), 1700000200, 1700000200);
  await fs.utimes(path.join(home, 'code', 'river'), 1700000200, 1700000200);
  // Valid depth 3: README.md + .git file (worktree)
  await touch(path.join(home, 'a', 'b', 'harbour', 'README.md'), '# Harbour\nSECRET-README-BODY\n', 1700000300);
  await touch(path.join(home, 'a', 'b', 'harbour', '.git'), 'gitdir: ../main/.git/worktrees/harbour\n', 1700000300);

  // Too deep (depth 4): must NOT appear
  await touch(path.join(home, 'a', 'b', 'c', 'too-deep', 'STATUS.md'), '# Too deep\n');
  // README.md without .git: must NOT appear
  await touch(path.join(home, 'notes', 'README.md'), '# Just notes\n');
  // Hidden folder: must NOT appear
  await touch(path.join(home, '.secret-proj', 'STATUS.md'), '# Hidden\n');
  await touch(path.join(home, 'code', '.hidden-child', 'STATUS.md'), '# Hidden child\n');
  // ~/Library: must NOT appear
  await touch(path.join(home, 'Library', 'app-proj', 'STATUS.md'), '# Library\n');
  // node_modules: must NOT appear
  await touch(path.join(home, 'code', 'node_modules', 'pkg', 'STATUS.md'), '# Node modules\n');
  // Key-like folder name: must NOT appear
  await touch(path.join(home, 'credentials', 'STATUS.md'), '# Creds\n');
  // Symlinked STATUS.md: must NOT qualify
  await touch(path.join(home, 'real-status.md'), '# Real\n');
  await fs.mkdir(path.join(home, 'symlink-status'), { recursive: true });
  await fs.symlink(path.join(home, 'real-status.md'), path.join(home, 'symlink-status', 'STATUS.md'));
  // Symlink pointing outside home: must NOT appear
  await touch(path.join(outside, 'STATUS.md'), '# Outside\n');
  await fs.symlink(outside, path.join(home, 'escape-link'));
  // Symlink pointing to hidden folder inside home: must NOT appear
  await fs.symlink(path.join(home, '.secret-proj'), path.join(home, 'hidden-link'));

  const found = await findProjectFolders(home);
  const names = found.map((one) => one.name);
  assert.deepEqual(names, ['harbour', 'river', 'garden']);

  // Only { name, path, hasStatus }, never file contents
  for (const entry of found) {
    assert.deepEqual(Object.keys(entry).sort(), ['hasStatus', 'name', 'path']);
    assert.ok(path.isAbsolute(entry.path));
    assert.equal(typeof entry.hasStatus, 'boolean');
  }
  assert.equal(found.find((one) => one.name === 'garden')?.hasStatus, true);
  assert.equal(found.find((one) => one.name === 'river')?.hasStatus, false);
  assert.equal(found.find((one) => one.name === 'harbour')?.hasStatus, false);
  const serialized = JSON.stringify(found);
  assert.ok(!serialized.includes('SECRET-STATUS-BODY'));
  assert.ok(!serialized.includes('SECRET-README-BODY'));
});

test('findProjectFolders caps results at 40, newest-modified first', async (t) => {
  const sandbox = await makeTempRoot(t, 'find-cap');
  const home = path.join(sandbox, 'home');
  await fs.mkdir(path.join(home, 'work'), { recursive: true });

  const baseSec = 1700000000;
  for (let i = 1; i <= 50; i += 1) {
    const dir = path.join(home, 'work', `proj-${String(i).padStart(2, '0')}`);
    await touch(path.join(dir, 'STATUS.md'), `# Project ${i}\n`, baseSec + i * 10);
  }

  const found = await findProjectFolders(home);
  assert.equal(found.length, MAX_RESULTS);
  assert.equal(found[0].name, 'proj-50');
  assert.equal(found[MAX_RESULTS - 1].name, 'proj-11');
});
