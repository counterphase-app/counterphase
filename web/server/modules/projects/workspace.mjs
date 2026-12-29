import { createHash } from 'node:crypto';

const MAX_REF = 4000;
const MAX_DEPTH = 12;
const MIN_PAGE = 1;
const MAX_PAGE = 50;

const DENIED_SEGMENTS = new Set([
  'work',
  'private',
  'credentials',
  'secrets',
  'library',
  'node_modules',
  'build',
  'dist',
]);

const REASON_PRIORITY = {
  status: 0,
  git: 1,
  readme: 2,
  container: 3,
  index: 4,
};

const REASON_KIND = {
  status: 'project',
  git: 'project',
  readme: 'candidate',
  container: 'candidate',
  index: 'candidate',
};

/**
 * A canonical absolute POSIX path starts with '/', has no trailing slash (except '/'),
 * no empty segments, no '.' or '..' segments, no backslashes and no NUL bytes.
 * @param {unknown} path
 * @returns {boolean}
 */
function isCanonical(path) {
  if (typeof path !== 'string') return false;
  if (path.length === 0) return false;
  if (path.includes('\0') || path.includes('\\')) return false;
  if (!path.startsWith('/')) return false;
  if (path === '/') return true;
  if (path.endsWith('/')) return false;
  const segments = path.split('/');
  for (let i = 1; i < segments.length; i += 1) {
    const segment = segments[i];
    if (segment === '' || segment === '.' || segment === '..') return false;
  }
  return true;
}

/**
 * True when any path segment is hidden or a denied name, case-insensitively.
 * The root '/' has no segments and is never excluded.
 * @param {string} path
 * @returns {boolean}
 */
function hasExcludedSegment(path) {
  if (path === '/') return false;
  const segments = path.split('/');
  for (let i = 1; i < segments.length; i += 1) {
    const segment = segments[i];
    if (segment.startsWith('.')) return true;
    if (DENIED_SEGMENTS.has(segment.toLowerCase())) return true;
  }
  return false;
}

/**
 * @param {string} path
 * @returns {string | null}
 */
function parentOf(path) {
  if (path === '/') return null;
  const index = path.lastIndexOf('/');
  if (index === 0) return '/';
  return path.slice(0, index);
}

/**
 * A node is public only when it and every ancestor node present in the tree
 * have scope 'public'. Missing nodes or missing scopes fail closed.
 * @param {Map<string, object>} tree
 * @param {string} path
 * @returns {boolean}
 */
function isPublicNode(tree, path) {
  let current = path;
  while (true) {
    const node = tree.get(current);
    if (!node || node.scope !== 'public') return false;
    if (current === '/') return true;
    current = parentOf(current);
  }
}

function segmentCount(path) {
  if (path === '/') return 0;
  return path.split('/').length - 1;
}

/**
 * Depth of `path` relative to the deepest matching root.
 * @param {string} path
 * @param {string[]} roots
 * @returns {number}
 */
function depthOf(path, roots) {
  let best = Number.POSITIVE_INFINITY;
  for (const root of roots) {
    if (path === root) return 0;
    if (root === '/') {
      const d = segmentCount(path);
      if (d < best) best = d;
    } else if (path.startsWith(`${root}/`)) {
      const d = segmentCount(path) - segmentCount(root);
      if (d < best) best = d;
    }
  }
  return best;
}

/**
 * Canonical string containment with slash boundary.
 * Rejects dot segments, NUL, backslashes, relative or non-normal paths.
 * @param {string} path
 * @param {string[]} roots
 * @returns {boolean}
 */
export function inScope(path, roots) {
  if (!isCanonical(path)) {
    return false;
  }
  if (!Array.isArray(roots) || roots.length === 0) {
    return false;
  }
  for (const root of roots) {
    if (!isCanonical(root)) {
      return false;
    }
  }
  return roots.some((root) => (
    root === '/' ? true : path === root || path.startsWith(`${root}/`)
  ));
}

function isMalformedBasename(name) {
  if (typeof name !== 'string') return true;
  if (name.length === 0 || name === '.' || name === '..') return true;
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) return true;
  return false;
}

function isDeniedBasename(name) {
  if (name.startsWith('.')) return true;
  return DENIED_SEGMENTS.has(name.toLowerCase());
}

/**
 * Iterate an Array or Iterable incrementally without copying, respecting the shared ref budget.
 * Calls `onItem(value)` for each item while refs < MAX_REF.
 * Returns `{ refs, hitCap }`.
 */
function iterateBounded(collection, refs, onItem) {
  if (!collection) return { refs, hitCap: false };
  if (Array.isArray(collection)) {
    for (let i = 0; i < collection.length; i += 1) {
      if (refs >= MAX_REF) {
        return { refs, hitCap: true };
      }
      const value = collection[i];
      refs += 1;
      onItem(value);
    }
    return { refs, hitCap: false };
  }
  if (typeof collection[Symbol.iterator] === 'function') {
    const it = collection[Symbol.iterator]();
    while (true) {
      if (refs >= MAX_REF) {
        return { refs, hitCap: true };
      }
      const step = it.next();
      if (step.done) break;
      refs += 1;
      onItem(step.value);
    }
    return { refs, hitCap: false };
  }
  return { refs, hitCap: false };
}

/**
 * Immutable, synchronous nested discovery over a synthetic Map tree.
 * @param {Map<string, object>} tree
 * @param {object} grant
 * @param {{after?: string | null, limit?: number}} [options]
 */
export function discover(tree, grant, options = {}) {
  if (!(tree instanceof Map)) {
    return { ok: false, code: 'scope' };
  }

  if (grant === null || typeof grant !== 'object' || Array.isArray(grant)) {
    return { ok: false, code: 'scope' };
  }
  const roots = grant.roots;
  if (!Array.isArray(roots) || roots.length === 0) {
    return { ok: false, code: 'scope' };
  }
  for (const root of roots) {
    if (!isCanonical(root) || hasExcludedSegment(root)) {
      return { ok: false, code: 'scope' };
    }
    const rootNode = tree.get(root);
    if (!rootNode || rootNode.kind !== 'dir' || !isPublicNode(tree, root)) {
      return { ok: false, code: 'scope' };
    }
  }

  let containers = grant.projectContainers;
  if (containers === undefined) containers = [];
  if (!Array.isArray(containers)) {
    return { ok: false, code: 'scope' };
  }
  const containerSet = new Set();
  for (const container of containers) {
    if (!isCanonical(container) || hasExcludedSegment(container)) {
      return { ok: false, code: 'scope' };
    }
    containerSet.add(container);
  }

  const limit = options.limit === undefined ? 20 : options.limit;
  if (!Number.isInteger(limit) || limit < MIN_PAGE || limit > MAX_PAGE) {
    return { ok: false, code: 'scope' };
  }
  const after = options.after === undefined ? null : options.after;
  if (after !== null && typeof after !== 'string') {
    return { ok: false, code: 'cursor' };
  }

  let refs = 0;
  let hardCap = false;
  let depthCut = false;
  const visited = new Set();
  const exclusions = new Set();
  const entries = [];
  const entryIndex = new Map();

  const idFor = (path) => createHash('sha256').update(path).digest('hex');

  const addEntry = (path, reason) => {
    const priority = REASON_PRIORITY[reason];
    const kind = REASON_KIND[reason];
    const existingIndex = entryIndex.get(path);
    if (existingIndex !== undefined) {
      const existing = entries[existingIndex];
      if (priority < REASON_PRIORITY[existing.reason]) {
        existing.reason = reason;
        existing.kind = kind;
      }
      return;
    }
    entryIndex.set(path, entries.length);
    entries.push({ path, id: idFor(path), kind, reason });
  };

  const queue = roots.map((root) => ({ path: root, depth: 0 }));
  let head = 0;

  while (head < queue.length) {
    const item = queue[head];
    head += 1;
    const { path: current, depth } = item;

    if (visited.has(current)) continue;
    visited.add(current);

    if (hasExcludedSegment(current) || !inScope(current, roots) || !isPublicNode(tree, current)) {
      exclusions.add(current);
      continue;
    }

    const node = tree.get(current);
    if (!node || node.kind !== 'dir') continue;

    let hasStatus = false;
    let hasGit = false;
    let hasReadme = false;

    if (depth < MAX_DEPTH) {
      const childStep = iterateBounded(node.children, refs, (name) => {
        if (isMalformedBasename(name)) {
          exclusions.add(`${current}/<malformed>`);
          return;
        }

        const childPath = current === '/' ? `/${name}` : `${current}/${name}`;

        if (name === '.git') {
          const gitNode = tree.get(childPath);
          if (gitNode && (gitNode.kind === 'dir' || gitNode.kind === 'file') && gitNode.scope === 'public') {
            hasGit = true;
          }
          return;
        }

        if (isDeniedBasename(name)) {
          exclusions.add(childPath);
          return;
        }

        const childNode = tree.get(childPath);
        if (!childNode) return;

        if (name === 'STATUS.md' && childNode.kind === 'file' && childNode.scope === 'public') {
          hasStatus = true;
        }
        if (name === 'README.md' && childNode.kind === 'file' && childNode.scope === 'public') {
          hasReadme = true;
        }

        if (childNode.kind === 'alias') {
          if (!isPublicNode(tree, childPath)) {
            exclusions.add(childPath);
            return;
          }

          const target = childNode.target;
          if (typeof target !== 'string' || !isCanonical(target)) {
            exclusions.add(childPath);
            return;
          }
          if (hasExcludedSegment(target) || !inScope(target, roots)) {
            exclusions.add(target);
            return;
          }
          const targetNode = tree.get(target);
          if (!targetNode || targetNode.kind !== 'dir') return;
          if (!isPublicNode(tree, target)) {
            exclusions.add(target);
            return;
          }
          const targetDepth = depthOf(target, roots);
          if (targetDepth <= MAX_DEPTH) {
            queue.push({ path: target, depth: targetDepth });
          } else {
            depthCut = true;
          }
          return;
        }

        if (childNode.kind === 'dir') {
          if (!isPublicNode(tree, childPath)) {
            exclusions.add(childPath);
            return;
          }
          queue.push({ path: childPath, depth: depth + 1 });
        }
      });
      refs = childStep.refs;
      if (childStep.hitCap) hardCap = true;
    } else if (node.children) {
      if (Array.isArray(node.children)) {
        if (node.children.length > 0) depthCut = true;
      } else if (typeof node.children[Symbol.iterator] === 'function') {
        depthCut = true;
      }
    }

    let reason = null;
    if (hasStatus) reason = 'status';
    else if (hasGit) reason = 'git';
    else if (hasReadme) reason = 'readme';
    else if (containerSet.has(parentOf(current))) reason = 'container';
    if (reason !== null) addEntry(current, reason);

    if (node.indexTargets) {
      const hintStep = iterateBounded(node.indexTargets, refs, (hint) => {
        if (typeof hint !== 'string' || !isCanonical(hint)) {
          exclusions.add(`${current}#<malformed-hint>`);
          return;
        }
        if (hasExcludedSegment(hint) || !inScope(hint, roots)) {
          exclusions.add(hint);
          return;
        }
        const hintNode = tree.get(hint);
        if (!hintNode || hintNode.kind !== 'dir') return;
        if (!isPublicNode(tree, hint)) {
          exclusions.add(hint);
          return;
        }
        if (depthOf(hint, roots) > MAX_DEPTH) {
          depthCut = true;
          return;
        }
        addEntry(hint, 'index');
      });
      refs = hintStep.refs;
      if (hintStep.hitCap) hardCap = true;
    }
  }

  let start = -1;
  if (after !== null) {
    start = entries.findIndex((entry) => entry.id === after);
    if (start === -1) return { ok: false, code: 'cursor' };
  }

  const page = entries.slice(start + 1, start + 1 + limit);
  const hasMore = start + 1 + limit < entries.length;
  const next = hasMore ? page[page.length - 1].id : null;

  return {
    ok: true,
    entries: page.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      reason: entry.reason,
    })),
    next,
    excluded: after === null ? exclusions.size : 0,
    truncated: hardCap || depthCut,
  };
}
