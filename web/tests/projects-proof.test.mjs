import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createProof, readFixtureStatus } from '../server/modules/projects/proof.mjs';
import { MAX_BYTES, STATUS_FILE } from '../server/modules/progress/reader.mjs';

const NOW = 1_700_000_000_000;

function twoProjectTree() {
  const tree = new Map();
  tree.set('/', { kind: 'dir', scope: 'public', children: ['ops'] });
  tree.set('/ops', { kind: 'dir', scope: 'public', children: ['projects'] });
  tree.set('/ops/projects', { kind: 'dir', scope: 'public', children: ['one', 'two'] });
  tree.set('/ops/projects/one', { kind: 'dir', scope: 'public', children: ['STATUS.md'] });
  tree.set('/ops/projects/one/STATUS.md', { kind: 'file', scope: 'public' });
  tree.set('/ops/projects/two', { kind: 'dir', scope: 'public', children: ['STATUS.md'] });
  tree.set('/ops/projects/two/STATUS.md', { kind: 'file', scope: 'public' });
  return tree;
}

function aliasTree() {
  const tree = new Map();
  tree.set('/', { kind: 'dir', scope: 'public', children: ['ops'] });
  tree.set('/ops', { kind: 'dir', scope: 'public', children: ['projects'] });
  tree.set('/ops/projects', { kind: 'dir', scope: 'public', children: ['alias-a', 'alias-b', 'real'] });
  tree.set('/ops/projects/alias-a', { kind: 'alias', scope: 'public', target: '/ops/projects/real' });
  tree.set('/ops/projects/alias-b', { kind: 'alias', scope: 'public', target: '/ops/projects/real' });
  tree.set('/ops/projects/real', { kind: 'dir', scope: 'public', children: ['STATUS.md'] });
  tree.set('/ops/projects/real/STATUS.md', { kind: 'file', scope: 'public' });
  return tree;
}

function tempBase() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cp-proof-')));
}

function expectFor(dir) {
  const dirStat = fs.lstatSync(dir);
  const leaf = path.join(dir, STATUS_FILE);
  const leafStat = fs.lstatSync(leaf);
  return {
    dir,
    dirDev: dirStat.dev,
    dirIno: dirStat.ino,
    leafDev: leafStat.dev,
    leafIno: leafStat.ino,
    scope: 'public',
  };
}

function snapshot(dir) {
  const leaf = path.join(dir, STATUS_FILE);
  const st = fs.lstatSync(leaf);
  return {
    bytes: fs.readFileSync(leaf),
    mtimeMs: st.mtimeMs,
    names: fs.readdirSync(dir).slice().sort(),
  };
}

test('page one token is single-use; reconfiguration discards it and never reuses the old scanner', () => {
  const proof = createProof({ tree: twoProjectTree(), now: () => NOW });

  proof.configure('workspace', { hostId: 'host-1', roots: ['/ops/projects'], limit: 1 });
  const first = proof.page('workspace', null);
  assert.equal(first.entries.length, 1);
  assert.equal(first.entries[0].kind, 'project');
  assert.ok(typeof first.token === 'string' && first.token.length > 0, 'page one issues a token');
  assert.deepEqual(first.coverage.gaps, []);
  const token = first.token;

  // Reconfigure to an invalid root: the old token and old results are discarded.
  proof.configure('workspace', { hostId: 'host-1', roots: ['/missing-root'], limit: 1 });

  const replay = proof.page('workspace', token);
  assert.deepEqual(replay.entries, []);
  assert.equal(replay.token, null);
  assert.equal(replay.coverage.error, 'invalid');
  assert.equal(replay.coverage.state, 'unavailable');

  const fresh = proof.page('workspace', null);
  assert.deepEqual(fresh.entries, []);
  assert.equal(fresh.token, null);
  assert.equal(fresh.coverage.error, 'scope');
  assert.equal(fresh.coverage.state, 'unavailable');
});

test('revoke, source swap and forged queue tokens are rejected before I/O', () => {
  const proof = createProof({ tree: twoProjectTree(), now: () => NOW });

  proof.configure('workspace', { hostId: 'host-1', roots: ['/ops/projects'], limit: 1 });
  const first = proof.page('workspace', null);
  const token = first.token;
  assert.ok(token);

  // Cross-source: a workspace token must never open the t3 source.
  proof.configure('t3', {
    hostId: 'host-1',
    environmentId: 'env-1',
    projectId: 'p-1',
    roots: ['/ops/projects'],
    approvedThreads: new Map(),
    dbPath: '/nonexistent-fixture.sqlite',
    limit: 1,
  });
  const cross = proof.page('t3', token);
  assert.deepEqual(cross.entries, []);
  assert.equal(cross.token, null);
  assert.equal(cross.coverage.error, 'invalid');
  assert.equal(cross.coverage.state, 'reports-only');

  // Forged token on the workspace session.
  const forged = proof.page('workspace', 'forged-queue-token');
  assert.deepEqual(forged.entries, []);
  assert.equal(forged.token, null);
  assert.equal(forged.coverage.error, 'invalid');

  // Revoke clears the session; replaying the still-valid token and a fresh page both fail closed.
  proof.revoke('workspace');
  assert.equal(proof.status('workspace').state, 'unavailable');
  const replayed = proof.page('workspace', token);
  assert.deepEqual(replayed.entries, []);
  assert.equal(replayed.token, null);
  assert.equal(replayed.coverage.error, 'revoked');
  const freshAfterRevoke = proof.page('workspace', null);
  assert.deepEqual(freshAfterRevoke.entries, []);
  assert.equal(freshAfterRevoke.token, null);
  assert.equal(freshAfterRevoke.coverage.error, 'revoked');
});

test('alias trace yields one row, visible fixture gaps, reports-only t3, and hasGoal from a real fixture', async () => {
  const proof = createProof({ tree: aliasTree(), now: () => NOW });
  const gaps = ['missing-map', 'missing-tasks', 'missing-advisers', 'partial-status', 't3-unavailable'];

  proof.configure('workspace', { hostId: 'host-1', roots: ['/ops/projects'], gaps });
  const page = proof.page('workspace', null);

  assert.equal(page.entries.length, 1, 'duplicate aliases collapse to one project row');
  assert.equal(page.entries[0].kind, 'project');
  assert.equal(page.entries[0].reason, 'status');
  for (const gap of gaps) {
    assert.ok(page.coverage.gaps.includes(gap), `${gap} is visible in coverage`);
  }
  assert.equal(page.coverage.state, 'partial');

  // T3 is unavailable in this fixture: failed page leaves the source reports-only.
  proof.configure('t3', {
    hostId: 'host-1',
    environmentId: 'env-1',
    projectId: 'p-1',
    roots: ['/ops/projects'],
    approvedThreads: new Map(),
    dbPath: '/nonexistent-fixture.sqlite',
    gaps: ['t3-unavailable'],
  });
  const t3Page = proof.page('t3', null);
  assert.deepEqual(t3Page.entries, []);
  assert.equal(t3Page.token, null);
  assert.equal(t3Page.coverage.error, 'missing');
  assert.equal(proof.status('t3').state, 'reports-only');
  assert.equal(proof.status('t3').action, 'connect-t3');

  // A real, trusted fixture directory models the partial STATUS.md.
  const base = tempBase();
  const dir = path.join(base, 'project');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, STATUS_FILE), '# Counterphase\nNeeds and steps for the rework.\n');
  const read = await readFixtureStatus(dir, expectFor(dir));
  assert.equal(read.ok, true);
  assert.equal(read.hasGoal, true);
  fs.rmSync(base, { recursive: true, force: true });
});

test('readFixtureStatus rejects non-public scope, alias ancestors, excluded paths, wrong identity, directory, symlink, socket and hard link', async () => {
  const base = tempBase();
  const dir = path.join(base, 'project');
  fs.mkdirSync(dir);
  const filePath = path.join(dir, STATUS_FILE);
  fs.writeFileSync(filePath, '# Good\nGoal text.\n');
  const expected = expectFor(dir);

  try {
    // Non-public scope fails closed.
    assert.deepEqual(await readFixtureStatus(dir, { ...expected, scope: 'private' }), { ok: false, code: 'scope' });

    // Alias ancestor (symlinked directory) is rejected.
    const linkDir = path.join(base, 'link');
    fs.symlinkSync(dir, linkDir);
    assert.deepEqual(await readFixtureStatus(linkDir, { ...expected, dir: linkDir }), { ok: false, code: 'scope' });

    // Denied segment path is rejected.
    const workDir = path.join(base, 'Work');
    fs.mkdirSync(workDir);
    fs.writeFileSync(path.join(workDir, STATUS_FILE), '# Nope\n');
    assert.deepEqual(await readFixtureStatus(workDir, expectFor(workDir)), { ok: false, code: 'scope' });

    // Wrong directory identity is rejected before open.
    assert.deepEqual(await readFixtureStatus(dir, { ...expected, dirIno: expected.dirIno + 1 }), { ok: false, code: 'changed' });

    // STATUS.md as a directory is a non-regular leaf.
    const dirLeaf = path.join(base, 'dir-leaf');
    fs.mkdirSync(dirLeaf);
    fs.mkdirSync(path.join(dirLeaf, STATUS_FILE));
    assert.deepEqual(await readFixtureStatus(dirLeaf, expectFor(dirLeaf)), { ok: false, code: 'not-file' });

    // STATUS.md as a symlink is rejected before any read.
    const symLeaf = path.join(base, 'sym-leaf');
    fs.mkdirSync(symLeaf);
    fs.writeFileSync(path.join(base, 'outside.md'), '# Outside\n');
    fs.symlinkSync(path.join(base, 'outside.md'), path.join(symLeaf, STATUS_FILE));
    assert.deepEqual(await readFixtureStatus(symLeaf, expectFor(symLeaf)), { ok: false, code: 'symlink' });

    // STATUS.md as a unix socket (a mixed, non-regular file) is rejected.
    const sockLeaf = path.join(base, 'sock-leaf');
    fs.mkdirSync(sockLeaf);
    const sockPath = path.join(sockLeaf, STATUS_FILE);
    const server = net.createServer();
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(sockPath, resolve);
    });
    try {
      assert.deepEqual(await readFixtureStatus(sockLeaf, expectFor(sockLeaf)), { ok: false, code: 'not-file' });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    // Hard-linked STATUS.md is rejected.
    const hardLeaf = path.join(base, 'hard-leaf');
    fs.mkdirSync(hardLeaf);
    fs.writeFileSync(path.join(base, 'original.md'), '# Hard\n');
    fs.linkSync(path.join(base, 'original.md'), path.join(hardLeaf, STATUS_FILE));
    assert.deepEqual(await readFixtureStatus(hardLeaf, expectFor(hardLeaf)), { ok: false, code: 'hard-link' });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('readFixtureStatus enforces byte bounds, growth, NUL, UTF-8, identity swaps and closes handles', async (t) => {
  const base = tempBase();
  const dir = path.join(base, 'project');
  fs.mkdirSync(dir);
  const filePath = path.join(dir, STATUS_FILE);
  const flagsExpected = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
  const originalOpen = fs.promises.open;

  try {
    // Exactly MAX_BYTES valid bytes pass and leave the fixture unchanged.
    const header = '# Counterphase\nGoal: Ship slice 1.\n\n## Notes\n';
    fs.writeFileSync(filePath, `${header}${'a'.repeat(MAX_BYTES - header.length)}`);
    assert.equal(fs.statSync(filePath).size, MAX_BYTES);
    const expected = expectFor(dir);
    const before = snapshot(dir);
    let flagsSeen = 0;
    let bytesRead = 0;
    let closed = 0;
    t.mock.method(fs.promises, 'open', async (p, flags) => {
      flagsSeen = flags;
      const handle = await originalOpen.call(fs.promises, p, flags);
      return {
        stat: () => handle.stat(),
        read: async (buffer, offset, length, position) => {
          const res = await handle.read(buffer, offset, length, position);
          bytesRead += res.bytesRead;
          return res;
        },
        close: async () => {
          closed += 1;
          return handle.close();
        },
      };
    });
    const ok = await readFixtureStatus(dir, expected);
    assert.equal(ok.ok, true);
    assert.equal(ok.hasGoal, true);
    assert.equal(flagsSeen, flagsExpected);
    assert.equal(bytesRead, MAX_BYTES);
    assert.equal(closed, 1);
    assert.deepEqual(snapshot(dir), before, 'successful read leaves fixture unchanged');

    // MAX_BYTES + 1 fails without reading and closes the handle.
    fs.writeFileSync(filePath, `# Goal\n${'a'.repeat(MAX_BYTES - 6)}`);
    assert.equal(fs.statSync(filePath).size, MAX_BYTES + 1);
    const expectedTooBig = expectFor(dir);
    const beforeTooBig = snapshot(dir);
    const tooBig = await readFixtureStatus(dir, expectedTooBig);
    assert.equal(tooBig.ok, false);
    assert.equal(tooBig.code, 'too-large');
    assert.equal(closed, 2);
    assert.deepEqual(snapshot(dir), beforeTooBig, 'too-large failure leaves fixture unchanged');

    // Growth during read is caught by the trailing probe.
    fs.writeFileSync(filePath, '0123456789');
    const expectedGrowth = expectFor(dir);
    let grew = false;
    bytesRead = 0;
    t.mock.method(fs.promises, 'open', async (p, flags) => {
      flagsSeen = flags;
      const handle = await originalOpen.call(fs.promises, p, flags);
      return {
        stat: () => handle.stat(),
        read: async (buffer, offset, length, position) => {
          if (position === 0 && !grew) {
            grew = true;
            fs.appendFileSync(p, 'xx');
          }
          const res = await handle.read(buffer, offset, length, position);
          bytesRead += res.bytesRead;
          return res;
        },
        close: async () => {
          closed += 1;
          return handle.close();
        },
      };
    });
    const growth = await readFixtureStatus(dir, expectedGrowth);
    assert.equal(growth.ok, false);
    assert.equal(growth.code, 'growth');
    assert.ok(bytesRead <= MAX_BYTES + 1, 'never reads past the bound');
    assert.equal(closed, 3);

    // NUL byte is rejected as non-text.
    fs.writeFileSync(filePath, '# Goal\nGoal\x00text.\n');
    assert.deepEqual(await readFixtureStatus(dir, expectFor(dir)), { ok: false, code: 'nul' });

    // Invalid UTF-8 is rejected.
    fs.writeFileSync(filePath, Buffer.from([0x23, 0x20, 0x47, 0x6f, 0x61, 0x6c, 0x0a, 0xff, 0xfe, 0x0a]));
    assert.deepEqual(await readFixtureStatus(dir, expectFor(dir)), { ok: false, code: 'utf8' });

    // Swapping the leaf just before open fails on fstat identity before any read.
    fs.writeFileSync(filePath, '# Real\nGoal text.\n');
    const expectedSwapLeaf = expectFor(dir);
    const decoy = path.join(base, 'decoy.md');
    fs.writeFileSync(decoy, '# Decoy\n');
    let swappedLeaf = false;
    bytesRead = 0;
    t.mock.method(fs.promises, 'open', async (p, flags) => {
      flagsSeen = flags;
      if (p === filePath && !swappedLeaf) {
        swappedLeaf = true;
        fs.renameSync(decoy, filePath);
      }
      const handle = await originalOpen.call(fs.promises, p, flags);
      return {
        stat: () => handle.stat(),
        read: async (buffer, offset, length, position) => {
          const res = await handle.read(buffer, offset, length, position);
          bytesRead += res.bytesRead;
          return res;
        },
        close: async () => {
          closed += 1;
          return handle.close();
        },
      };
    });
    const leafSwap = await readFixtureStatus(dir, expectedSwapLeaf);
    assert.equal(leafSwap.ok, false);
    assert.equal(leafSwap.code, 'changed');
    assert.equal(bytesRead, 0, 'no bytes are read after a leaf swap');

    // Swapping the ancestor directory away after validation fails before any read.
    const dir2 = path.join(base, 'ancestor-project');
    fs.mkdirSync(dir2);
    const file2 = path.join(dir2, STATUS_FILE);
    fs.writeFileSync(file2, '# Ancestor\nGoal text.\n');
    const expectedAncestor = expectFor(dir2);
    const moved = path.join(base, 'moved-away');
    let swappedAncestor = false;
    bytesRead = 0;
    t.mock.method(fs.promises, 'open', async (p, flags) => {
      flagsSeen = flags;
      const handle = await originalOpen.call(fs.promises, p, flags);
      if (p === file2 && !swappedAncestor) {
        swappedAncestor = true;
        fs.renameSync(dir2, moved);
      }
      return {
        stat: () => handle.stat(),
        read: async (buffer, offset, length, position) => {
          const res = await handle.read(buffer, offset, length, position);
          bytesRead += res.bytesRead;
          return res;
        },
        close: async () => {
          closed += 1;
          return handle.close();
        },
      };
    });
    const ancestorSwap = await readFixtureStatus(dir2, expectedAncestor);
    assert.equal(ancestorSwap.ok, false);
    assert.equal(ancestorSwap.code, 'changed');
    assert.equal(bytesRead, 0, 'no bytes are read after an ancestor swap');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
