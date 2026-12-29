import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { discover, inScope } from '../server/modules/projects/workspace.mjs';

const sha = (p) => createHash('sha256').update(p).digest('hex');

function dir(tree, path, children = [], extra = {}) {
  tree.set(path, { kind: 'dir', scope: 'public', children, ...extra });
}

function file(tree, path, scope = 'public') {
  tree.set(path, { kind: 'file', scope });
}

function alias(tree, path, target, scope = 'public') {
  tree.set(path, { kind: 'alias', scope, target });
}

test('inScope requires equality or slash boundary and rejects malformed canonical paths', () => {
  assert.equal(inScope('/a', ['/a']), true);
  assert.equal(inScope('/a/b/c', ['/a']), true);
  assert.equal(inScope('/a', ['/']), true);
  assert.equal(inScope('/a2', ['/a']), false);
  assert.equal(inScope('/ab', ['/a']), false);
  assert.equal(inScope('/a', []), false);
  assert.equal(inScope('a/b', ['/a']), false);
  assert.equal(inScope('/a/../b', ['/a']), false);
  assert.equal(inScope('/a/./b', ['/a']), false);
  assert.equal(inScope('/a\\b', ['/a']), false);
  assert.equal(inScope('/a\0b', ['/a']), false);
  assert.equal(inScope('/a/', ['/a']), false);
});

test('entry with no status, two aliases to separately granted ops/projects, nested README parent -> Git child -> STATUS grandchild', () => {
  const tree = new Map();
  dir(tree, '/', []);
  dir(tree, '/home', ['u']);
  dir(tree, '/home/u', ['entry', 'ops']);

  dir(tree, '/home/u/entry', ['aliasOps1', 'aliasOps2']);
  alias(tree, '/home/u/entry/aliasOps1', '/home/u/ops/projects');
  alias(tree, '/home/u/entry/aliasOps2', '/home/u/ops/projects');

  dir(tree, '/home/u/ops', ['projects']);
  dir(tree, '/home/u/ops/projects', ['parent']);
  dir(tree, '/home/u/ops/projects/parent', ['README.md', 'child']);
  file(tree, '/home/u/ops/projects/parent/README.md');
  dir(tree, '/home/u/ops/projects/parent/child', ['.git', 'grandchild']);
  dir(tree, '/home/u/ops/projects/parent/child/.git');
  dir(tree, '/home/u/ops/projects/parent/child/grandchild', ['STATUS.md']);
  file(tree, '/home/u/ops/projects/parent/child/grandchild/STATUS.md');

  const grant = {
    roots: ['/home/u/entry', '/home/u/ops/projects'],
    projectContainers: [],
    revision: 1,
  };
  const parentId = sha('/home/u/ops/projects/parent');
  const childId = sha('/home/u/ops/projects/parent/child');
  const grandId = sha('/home/u/ops/projects/parent/child/grandchild');

  const page1 = discover(tree, grant, { limit: 1 });
  assert.equal(page1.ok, true);
  assert.deepEqual(page1.entries, [{ id: parentId, kind: 'candidate', reason: 'readme' }]);
  assert.equal(page1.next, parentId);
  assert.equal(page1.truncated, false);
  assert.equal(page1.excluded, 0);

  const page2 = discover(tree, grant, { limit: 1, after: parentId });
  assert.equal(page2.ok, true);
  assert.deepEqual(page2.entries, [{ id: childId, kind: 'project', reason: 'git' }]);
  assert.equal(page2.next, childId);
  assert.equal(page2.excluded, 0);

  const page3 = discover(tree, grant, { limit: 1, after: childId });
  assert.equal(page3.ok, true);
  assert.deepEqual(page3.entries, [{ id: grandId, kind: 'project', reason: 'status' }]);
  assert.equal(page3.next, null);
  assert.equal(page3.excluded, 0);

  assert.deepEqual(
    discover(tree, grant, { limit: 1, after: 'not-an-id' }),
    { ok: false, code: 'cursor' },
  );
  assert.deepEqual(
    discover(tree, grant, { limit: 1, after: '/home/u/entry' }),
    { ok: false, code: 'cursor' },
  );

  // Remove the second grant: get none from ops.
  const withoutOps = {
    roots: ['/home/u/entry'],
    projectContainers: [],
    revision: 2,
  };
  const narrowed = discover(tree, withoutOps);
  assert.equal(narrowed.ok, true);
  assert.deepEqual(narrowed.entries, []);
  assert.equal(narrowed.excluded, 1);
  const serialized = JSON.stringify(narrowed);
  assert.equal(serialized.includes('/home/u/ops'), false);
});

test('self, mutual and ancestor aliases terminate; outside and Work targets return no target or label', () => {
  const tree = new Map();
  dir(tree, '/', []);
  dir(tree, '/a', ['aliasSelf', 'm1', 'm2', 'child', 'aliasOutside', 'indexDir', 'aliasWork']);
  alias(tree, '/a/aliasSelf', '/a');
  alias(tree, '/a/m1', '/a/m2');
  alias(tree, '/a/m2', '/a/m1');
  dir(tree, '/a/child', ['up']);
  alias(tree, '/a/child/up', '/a');
  alias(tree, '/a/aliasOutside', '/a2');
  dir(tree, '/a/indexDir', [], { indexTargets: ['/a2'] });
  alias(tree, '/a/aliasWork', '/home/u/Work');

  dir(tree, '/a2', ['STATUS.md']);
  file(tree, '/a2/STATUS.md');
  dir(tree, '/home', ['u']);
  dir(tree, '/home/u', ['Work']);
  dir(tree, '/home/u/Work', ['STATUS.md']);
  file(tree, '/home/u/Work/STATUS.md');

  const result = discover(tree, { roots: ['/a'], projectContainers: [], revision: 1 });
  assert.equal(result.ok, true);
  assert.deepEqual(result.entries, []);
  // /a2 (deduped across alias + index hint) and /home/u/Work
  assert.equal(result.excluded, 2);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes('/a2'), false);
  assert.equal(serialized.includes('Work'), false);
});

test('excluded roots fail before enumeration; mixed, hidden, generated and linked markers yield zero rows', () => {
  const tree = new Map();
  dir(tree, '/', []);
  dir(tree, '/home', ['u']);
  dir(tree, '/home/u', ['mixed', '.credentials', 'node_modules', 'linked', 'Work', 'private']);

  dir(tree, '/home/u/mixed', ['x'], { scope: 'mixed' });
  dir(tree, '/home/u/mixed/x', ['STATUS.md']);
  file(tree, '/home/u/mixed/x/STATUS.md');

  dir(tree, '/home/u/.credentials', ['STATUS.md']);
  file(tree, '/home/u/.credentials/STATUS.md');

  dir(tree, '/home/u/node_modules', ['STATUS.md']);
  file(tree, '/home/u/node_modules/STATUS.md');

  dir(tree, '/home/u/linked', ['STATUS.md']);
  alias(tree, '/home/u/linked/STATUS.md', '/home/u/other');
  dir(tree, '/home/u/other', []);

  dir(tree, '/home/u/Work', ['STATUS.md']);
  file(tree, '/home/u/Work/STATUS.md');
  dir(tree, '/home/u/private', ['sub']);
  dir(tree, '/home/u/private/sub', ['STATUS.md']);
  file(tree, '/home/u/private/sub/STATUS.md');

  const result = discover(tree, { roots: ['/home/u'], projectContainers: [], revision: 1 });
  assert.equal(result.ok, true);
  assert.deepEqual(result.entries, []);
  // mixed, .credentials, node_modules, Work, private
  assert.equal(result.excluded, 5);

  assert.deepEqual(
    discover(tree, { roots: ['/home/u/Work'], projectContainers: [], revision: 1 }),
    { ok: false, code: 'scope' },
  );
  assert.deepEqual(
    discover(tree, { roots: ['/home/u/private/sub'], projectContainers: [], revision: 1 }),
    { ok: false, code: 'scope' },
  );
});

test('exclusions are counted once per scan on page one only', () => {
  const tree = new Map();
  dir(tree, '/', []);
  dir(tree, '/root', ['p1', 'p2', 'Work']);
  dir(tree, '/root/p1', ['STATUS.md']);
  file(tree, '/root/p1/STATUS.md');
  dir(tree, '/root/p2', ['README.md']);
  file(tree, '/root/p2/README.md');
  dir(tree, '/root/Work', []);

  const grant = { roots: ['/root'], projectContainers: [], revision: 1 };
  const p1 = discover(tree, grant, { limit: 1 });
  assert.equal(p1.ok, true);
  assert.equal(p1.excluded, 1);
  assert.equal(p1.entries[0].kind, 'project');
  assert.equal(p1.entries[0].reason, 'status');

  const p2 = discover(tree, grant, { limit: 1, after: p1.next });
  assert.equal(p2.ok, true);
  assert.equal(p2.excluded, 0);
  assert.equal(p2.entries[0].kind, 'candidate');
  assert.equal(p2.entries[0].reason, 'readme');
  assert.equal(p2.next, null);
});

test('reference budget stops before an overread trap (array and lazy iterable) and replays identically', () => {
  const tree = new Map();
  dir(tree, '/', []);

  const children = new Array(4001);
  for (let i = 0; i < 4001; i += 1) children[i] = `c${i}`;
  Object.defineProperty(children, 4000, {
    enumerable: true,
    configurable: true,
    get() {
      throw new Error('overread beyond budget');
    },
  });
  dir(tree, '/big', children);

  const grant = { roots: ['/big'], projectContainers: [], revision: 1 };

  const first = discover(tree, grant);
  assert.equal(first.ok, true);
  assert.deepEqual(first.entries, []);
  assert.equal(first.truncated, true);
  assert.equal(first.excluded, 0);

  const second = discover(tree, grant);
  assert.deepEqual(second, first);

  assert.equal(tree.get('/big').children, children);
  assert.equal(children.length, 4001);
  assert.throws(() => children[4000], /overread/);

  // Also test lazy iterable generator with trap at item 4001
  const lazyTree = new Map();
  dir(lazyTree, '/', []);
  const lazyChildren = {
    [Symbol.iterator]() {
      let i = 0;
      return {
        next() {
          if (i >= 4000) throw new Error('lazy overread beyond budget');
          const value = `c${i}`;
          i += 1;
          return { value, done: false };
        },
      };
    },
  };
  dir(lazyTree, '/lazy', lazyChildren);
  const lazyRes = discover(lazyTree, { roots: ['/lazy'], projectContainers: [], revision: 1 });
  assert.equal(lazyRes.ok, true);
  assert.equal(lazyRes.truncated, true);
});
