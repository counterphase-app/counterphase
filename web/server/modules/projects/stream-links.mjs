/**
 * 3b · Bind threads to project streams.
 *
 * `streamLinks({threads, rows, bindings, viewer})` reduces approved 3a thread
 * metadata onto 2c-visible project streams through trusted bindings. It is
 * pure, synchronous, performs no I/O, never mutates its inputs and never
 * follows, opens, rewrites or reads the content of anything.
 *
 * Contract (3b):
 * - `threads` is the 3a final page (`createMetadata().step()`), already
 *   deduplicated by key. Each entry carries `key`, `parentKey`,
 *   `environmentId`, `t3ProjectId` and `threadId`.
 * - `rows` is the already-validated, viewer-filtered 2c visible set. This
 *   module only reads `kind`, `id`, `projectId` and `parentId` of stream rows;
 *   it never reads titles, roles, branches or T3 containers as match evidence.
 * - `bindings` are trusted entries `{key, projectId, streamId, via, allowOpen,
 *   shared}`. `via` is one of `correction`, `dismiss`, `assignment`, `owner`.
 * - `viewer` is the server-context viewer. Only a local person with current
 *   thread access may read links or unmatched keys.
 *
 * Binding precedence (strongest first), matching the spec:
 *   1. saved correction / dismissal   (`via: 'correction' | 'dismiss'`)
 *   2. explicit assignment            (`via: 'assignment'`)
 *   3. unique canonical owner binding (`via: 'owner'`)
 *
 * A denied or invalid stronger match never falls through to a weaker tier.
 * Dismissals and shared conversations (`shared: true`) yield neither a link
 * nor an unmatched key. Ambiguous public keys stay unmatched.
 *
 * Viewer contract: "local person" is `kind === 'person'` in the server context;
 * "current thread access" is expressed as `viewer.threadAccess === 'current'`.
 * Agents, Brief, unknown viewers and revoked/stale thread access all return
 * `{ links: [], unmatched: [] }` before any input is read.
 */

import { buildT3ThreadLink } from '../sessions/attention.mjs';

const VIA = new Set(['correction', 'dismiss', 'assignment', 'owner']);

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Control chars, space, DEL, slash, backslash and percent are never allowed in an approved id. */
// eslint-disable-next-line no-control-regex
const UNSAFE_ID = /[\s\u0000-\u0020\u007f-\u009f/\\%]/;

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasDangerousOwnKey(object) {
  for (const key of Object.getOwnPropertyNames(object)) {
    if (DANGEROUS_KEYS.has(key)) return true;
  }
  return false;
}

function empty() {
  return { links: [], unmatched: [] };
}

/**
 * Only a local person with current thread access may read links or unmatched
 * keys. Every other viewer (agent, Brief, unknown) and revoked/stale/missing
 * thread access is denied before `threads`, `rows` or `bindings` are read.
 */
function canReadThreads(viewer) {
  if (!isObjectLike(viewer) || hasDangerousOwnKey(viewer)) return false;
  const kind = viewer.kind !== undefined ? viewer.kind : viewer.type;
  if (kind !== 'person') return false;
  return viewer.threadAccess === 'current';
}

/**
 * An approved thread/environment id is a single, non-empty segment with no
 * slash, backslash, percent, whitespace or dot segment (`.` or `..`).
 * `buildT3ThreadLink` adds the remaining checks (`?`, `#`, unsafe scalars and
 * length) on top.
 */
function safeApprovedId(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value === '.' || value === '..') return false;
  return !UNSAFE_ID.test(value);
}

function buildHref(thread, allowOpen) {
  if (allowOpen !== true) return null;
  if (!safeApprovedId(thread.environmentId) || !safeApprovedId(thread.threadId)) return null;
  return buildT3ThreadLink(thread.environmentId, thread.threadId);
}

function targetId(projectId, streamId) {
  return `${projectId}\u0000${streamId}`;
}

/**
 * Resolve one tier of bindings to a single target. Shared conversations yield
 * nothing; conflicting non-shared targets are ambiguous.
 */
function resolveTargets(list) {
  const nonShared = list.filter((binding) => binding.shared !== true);
  if (nonShared.length === 0) return { outcome: 'shared' };

  const targets = new Set(nonShared.map((binding) => targetId(binding.projectId, binding.streamId)));
  if (targets.size !== 1) return { outcome: 'ambiguous' };

  const one = nonShared[0];
  return {
    outcome: 'link',
    projectId: one.projectId,
    streamId: one.streamId,
    allowOpen: nonShared.every(binding => binding.allowOpen === true),
  };
}

/**
 * Resolve one thread key through the three binding tiers. Bindings with an
 * unknown `via` are ignored (treated as absent).
 */
function resolveKey(bindings) {
  const corrections = [];
  const dismissals = [];
  const assignments = [];
  const owners = [];
  for (const binding of bindings) {
    if (binding.via === 'correction') corrections.push(binding);
    else if (binding.via === 'dismiss') dismissals.push(binding);
    else if (binding.via === 'assignment') assignments.push(binding);
    else if (binding.via === 'owner') owners.push(binding);
  }

  // Saved corrections and dismissals are resolved first.
  if (dismissals.length > 0) return { outcome: 'dismissed' };
  if (corrections.length > 0) return resolveTargets(corrections);
  // Explicit assignment.
  if (assignments.length > 0) return resolveTargets(assignments);
  // Unique canonical owner binding.
  if (owners.length > 0) return resolveTargets(owners);
  return { outcome: 'none' };
}

/**
 * The parent stream of a link is the bound stream's existing `parentId`,
 * kept only when that parent is a visible stream in the same product project
 * and the thread's own bound parent (if any) agrees with it. The graph is
 * never rewritten.
 */
function resolveParent(thread, stream, streamIndex, resolved) {
  const parentId = stream.parentId;
  if (parentId === null || parentId === undefined) return null;

  const parent = streamIndex.get(parentId);
  if (!parent || parent.kind !== 'stream' || parent.projectId !== stream.projectId) return null;

  const boundParent = resolved.get(thread.parentKey);
  if (boundParent?.outcome !== 'link' || boundParent.projectId !== stream.projectId ||
      boundParent.streamId !== parentId) return null;
  return parentId;
}

/**
 * @param {{ threads?: unknown, rows?: unknown, bindings?: unknown, viewer?: unknown }} input
 * @returns {{ links: Array<{key:string,projectId:string,streamId:string,parentStreamId:string|null,href:string|null}>, unmatched: string[] }}
 */
export function streamLinks(input) {
  if (!canReadThreads(input?.viewer)) return empty();
  const { threads, rows, bindings } = input;

  const threadList = Array.isArray(threads) ? threads : [];
  const rowList = Array.isArray(rows) ? rows : [];
  const bindingList = Array.isArray(bindings) ? bindings : [];

  // Approved threads, deduplicated by key (3a already guarantees unique keys).
  const threadsByKey = new Map();
  for (const thread of threadList) {
    if (!isObjectLike(thread) || typeof thread.key !== 'string' || thread.key.length === 0) continue;
    if (!threadsByKey.has(thread.key)) threadsByKey.set(thread.key, thread);
  }

  // Visible streams only; titles, roles and other content are never read.
  const streamIndex = new Map();
  for (const row of rowList) {
    if (!isObjectLike(row) || row.kind !== 'stream' || typeof row.id !== 'string' || row.id.length === 0) continue;
    if (!streamIndex.has(row.id)) streamIndex.set(row.id, row);
  }

  // Trusted bindings grouped by thread key.
  const bindingsByKey = new Map();
  for (const binding of bindingList) {
    if (!isObjectLike(binding) || hasDangerousOwnKey(binding)) continue;
    if (typeof binding.key !== 'string' || binding.key.length === 0) continue;
    if (!VIA.has(binding.via)) continue;
    if (!bindingsByKey.has(binding.key)) bindingsByKey.set(binding.key, []);
    bindingsByKey.get(binding.key).push(binding);
  }

  // Resolve every approved key once, so parent agreement can see the outcome.
  const resolved = new Map();
  for (const key of threadsByKey.keys()) {
    resolved.set(key, resolveKey(bindingsByKey.get(key) || []));
  }

  const links = [];
  const unmatched = [];
  for (const [key, thread] of threadsByKey) {
    const outcome = resolved.get(key);

    if (outcome.outcome === 'dismissed' || outcome.outcome === 'shared') continue;
    if (outcome.outcome !== 'link') {
      unmatched.push(key);
      continue;
    }

    const stream = streamIndex.get(outcome.streamId);
    if (!stream || stream.projectId !== outcome.projectId) {
      // A denied or invalid stronger match cannot fall through to a weaker tier.
      unmatched.push(key);
      continue;
    }

    links.push({
      key,
      projectId: stream.projectId,
      streamId: stream.id,
      parentStreamId: resolveParent(thread, stream, streamIndex, resolved),
      href: buildHref(thread, outcome.allowOpen),
    });
  }

  links.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  unmatched.sort();
  return { links, unmatched };
}
