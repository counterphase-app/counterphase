/**
 * 3f · Reconcile reports, metadata, hooks and logs.
 *
 * `reconcile({ rows, receipts, threads, links, hooks, logs, sessions })` is a
 * pure, synchronous reduction of already-filtered local person facts into one
 * entry per visible project stream. It performs no I/O, never mutates its
 * inputs, never follows or opens anything, and never invents a project or
 * stream from activity. It is the last pure step before 3g wires the sources
 * together, so it intentionally takes the *output records* of 3b and 3c
 * (links and receipts) as inputs instead of calling those modules.
 *
 * Input contract (all facts are current local person facts):
 * - `rows`      — the complete 2c-visible record set (validateRecords output).
 *                 Only stream rows (kind/id/projectId) and task rows
 *                 (kind/id/projectId/streamId) are read; business fields,
 *                 evidence and counts stay in `rows` alone.
 * - `receipts`  — 3c acknowledgements, filtered to currently permitted
 *                 changes: `{ key, projectId, stored: [{id, revision}] }`.
 *                 `key` is the report key (sourceId('report', …)). The
 *                 agent-mcp-update echo is a different shape and is ignored.
 * - `threads`   — 3a final page entries: `{ key, status, settledAt, … }`.
 *                 Only `key`, `status` and `settledAt` are read here.
 * - `links`     — 3b output records: `{ key, projectId, streamId,
 *                 parentStreamId, href }`. Only key/projectId/streamId are
 *                 read; a link joins a thread only when both the thread and
 *                 the visible stream (with matching project) exist.
 * - `hooks`     — 3d facts `{ sessionKey, key, at, kind }`.
 * - `logs`      — 3e facts `{ sessionKey, at, kind }`.
 * - `sessions`  — trusted session resolution and the run designations:
 *     {
 *       runIds:      Iterable<string>,   trusted single-run stream IDs
 *       saved:       Iterable<{ sessionKey, projectId, streamId }>,
 *       threaded:    Iterable<{ sessionKey, threadKey }>,
 *       repos:       Iterable<{ sessionKey, commonDir, subpath }>,
 *       repoStreams: Iterable<{ commonDir, subpath, projectId, streamId }>,
 *     }
 *
 * Session precedence (highest first), matching the spec:
 *   1. saved mapping,
 *   2. explicit linked thread (sessionKey → threadKey → 3b link),
 *   3. unique repository plus subpath (sessionKey's {commonDir, subpath}
 *      resolves through the trusted `repoStreams` table).
 * A conflict (several different targets) or an ambiguous common directory
 * yields only an unmatched session key. A resolved target must name a visible
 * stream in the matching project or the session key is unmatched.
 *
 * Run state:
 * - A thread is live when its status is in the Swift live set
 *   {"queued","preparing","starting","running","waiting"}.
 * - `liveRun` is true when any linked thread is live. A current live status
 *   wins over a stale `settledAt` (settle-then-restart stays live).
 * - `closedRun` is set only for a designated single-run stream
 *   (`sessions.runIds`) with exactly one linked thread, a known non-live,
 *   non-unknown status and an explicit numeric `settledAt`. Closure never
 *   propagates to an adviser or project, and hooks/logs never set it.
 *
 * Hints:
 * - For each resolved session prefer its newest hook (ties broken by the
 *   E/book event rank), otherwise its newest log. A stream's hint is the
 *   latest such hint across its sessions (ties broken by sessionKey) and is
 *   returned as `{kind, at}` only. Hints never change lastActivityAt and never
 *   override T3 metadata or reports.
 *
 * Output: `{ streams, unmatched }` where each stream entry is
 * `{ projectId, streamId, reportKeys, threadKeys, sessionKeys, liveRun,
 *   closedRun, hint }` (sorted by streamId), and `unmatched` holds the
 *   unmatched session keys (sorted). Every key list is a sorted, de-duplicated
 *   array.
 */

// Mirrors T3StateReader.live in
// Packages/ToplineKit/Sources/CounterphaseUI/Agents/AgentReaders.swift.
const LIVE_STATUS = new Set(['queued', 'preparing', 'starting', 'running', 'waiting']);

// Mirrors the module-private EVENT_RANK in agent-events/book.mjs, used only to
// break ties between several hooks of one session sharing a timestamp.
const EVENT_RANK = Object.freeze({
  session_start: 1,
  turn_start: 2,
  notification: 3,
  permission_request: 3,
  subagent_stop: 4,
  turn_end: 5,
  stop: 5,
  session_end: 6,
});

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Reads a possibly-null iterable into a fresh array. Arrays pass through;
 * Sets and other iterables are copied; anything else (and a throwing
 * iterator) yields [].
 */
function readIterable(value) {
  if (value == null) return [];
  if (Array.isArray(value)) return value;
  if (typeof value[Symbol.iterator] !== 'function') return [];
  try {
    return Array.from(value);
  } catch {
    return [];
  }
}

function rankOf(kind) {
  return EVENT_RANK[kind] ?? 0;
}

function sortedArray(set) {
  return [...set].sort();
}

function compareByStreamId(a, b) {
  if (a.streamId !== b.streamId) return a.streamId < b.streamId ? -1 : 1;
  return a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0;
}

/**
 * @param {{ rows?: unknown, receipts?: unknown, threads?: unknown, links?: unknown,
 *           hooks?: unknown, logs?: unknown, sessions?: unknown }} input
 * @returns {{ streams: Array<{projectId:string,streamId:string,reportKeys:string[],
 *            threadKeys:string[],sessionKeys:string[],liveRun:boolean,closedRun:boolean,
 *            hint:{kind:string,at:number}|null}>, unmatched: string[] }}
 */
export function reconcile({ rows, receipts, threads, links, hooks, logs, sessions } = {}) {
  const rowList = readIterable(rows);

  // Visible streams (keyed by globally-unique id) and the id → row index used
  // to resolve receipt targets. Only the exact fields needed are read, so
  // business fields, evidence and counts can never leak into the result.
  const streamIndex = new Map();
  const rowById = new Map();
  for (const row of rowList) {
    if (!isObjectLike(row) || !isNonEmptyString(row.id)) continue;
    if (!rowById.has(row.id)) rowById.set(row.id, row);
    if (row.kind === 'stream' && isNonEmptyString(row.projectId) && !streamIndex.has(row.id)) {
      streamIndex.set(row.id, row);
    }
  }

  const streamEntries = new Map();
  for (const [streamId, row] of streamIndex) {
    streamEntries.set(streamId, {
      projectId: row.projectId,
      reportKeys: new Set(),
      threadKeys: new Set(),
      sessionKeys: new Set(),
      liveRun: false,
      closedRun: false,
      hint: null,
    });
  }

  // Approved threads, deduplicated by key (3a already guarantees unique keys).
  const threadIndex = new Map();
  for (const thread of readIterable(threads)) {
    if (!isObjectLike(thread) || !isNonEmptyString(thread.key)) continue;
    if (!threadIndex.has(thread.key)) threadIndex.set(thread.key, thread);
  }

  // 3b links, keyed by thread key for both the thread join and the
  // "explicit linked thread" session resolution.
  const linkByKey = new Map();
  for (const link of readIterable(links)) {
    if (!isObjectLike(link) || !isNonEmptyString(link.key)) continue;
    if (!isNonEmptyString(link.projectId) || !isNonEmptyString(link.streamId)) continue;
    if (!linkByKey.has(link.key)) {
      linkByKey.set(link.key, { projectId: link.projectId, streamId: link.streamId });
    }
  }

  // Join 3a by 3b key: a thread contributes to a stream only when a current
  // link names that thread and the link targets a visible stream in the
  // matching project. Stale links (missing thread or stream) are dropped.
  for (const [key, link] of linkByKey) {
    if (!threadIndex.has(key)) continue;
    const entry = streamEntries.get(link.streamId);
    if (!entry || entry.projectId !== link.projectId) continue;
    entry.threadKeys.add(key);
  }

  // Receipts → reportKeys, associating each receipt once via its visible
  // stored stream IDs or stored tasks' streamId in the same project.
  for (const receipt of readIterable(receipts)) {
    if (!isObjectLike(receipt)) continue;
    const key = receipt.key;
    const projectId = receipt.projectId;
    const stored = receipt.stored;
    if (!isNonEmptyString(key) || !isNonEmptyString(projectId) || !Array.isArray(stored)) continue;

    const targets = new Set();
    for (const entryRef of stored) {
      if (!isObjectLike(entryRef) || !isNonEmptyString(entryRef.id)) continue;
      const row = rowById.get(entryRef.id);
      if (!row || row.projectId !== projectId) continue;
      if (row.kind === 'stream') {
        targets.add(row.id);
      } else if (row.kind === 'task' && isNonEmptyString(row.streamId)) {
        targets.add(row.streamId);
      }
    }
    for (const streamId of targets) {
      const entry = streamEntries.get(streamId);
      if (entry && entry.projectId === projectId) entry.reportKeys.add(key);
    }
  }

  // Session resolution (precedence: saved, then threaded, then repo).
  const sessionsInput = isObjectLike(sessions) ? sessions : {};
  const runIds = new Set(readIterable(sessionsInput.runIds).filter(isNonEmptyString));

  const savedByKey = new Map();
  for (const item of readIterable(sessionsInput.saved)) {
    if (!isObjectLike(item) || !isNonEmptyString(item.sessionKey)) continue;
    if (!isNonEmptyString(item.projectId) || !isNonEmptyString(item.streamId)) continue;
    if (!savedByKey.has(item.sessionKey)) savedByKey.set(item.sessionKey, []);
    savedByKey.get(item.sessionKey).push({ projectId: item.projectId, streamId: item.streamId });
  }

  const threadedByKey = new Map();
  for (const item of readIterable(sessionsInput.threaded)) {
    if (!isObjectLike(item) || !isNonEmptyString(item.sessionKey)) continue;
    if (!isNonEmptyString(item.threadKey)) continue;
    if (!threadedByKey.has(item.sessionKey)) threadedByKey.set(item.sessionKey, []);
    threadedByKey.get(item.sessionKey).push(item.threadKey);
  }

  const reposByKey = new Map();
  for (const item of readIterable(sessionsInput.repos)) {
    if (!isObjectLike(item) || !isNonEmptyString(item.sessionKey)) continue;
    if (!isNonEmptyString(item.commonDir) || typeof item.subpath !== 'string') continue;
    if (!reposByKey.has(item.sessionKey)) reposByKey.set(item.sessionKey, []);
    reposByKey.get(item.sessionKey).push({ commonDir: item.commonDir, subpath: item.subpath });
  }

  const repoStreamsByKey = new Map();
  for (const item of readIterable(sessionsInput.repoStreams)) {
    if (!isObjectLike(item) || !isNonEmptyString(item.commonDir)) continue;
    if (typeof item.subpath !== 'string') continue;
    if (!isNonEmptyString(item.projectId) || !isNonEmptyString(item.streamId)) continue;
    const key = `${item.commonDir}\u0000${item.subpath}`;
    if (!repoStreamsByKey.has(key)) repoStreamsByKey.set(key, []);
    repoStreamsByKey.get(key).push({ projectId: item.projectId, streamId: item.streamId });
  }

  const targetOf = (projectId, streamId) => `${projectId}\u0000${streamId}`;

  function uniqueTargets(pairs) {
    const set = new Set();
    for (const pair of pairs) set.add(targetOf(pair.projectId, pair.streamId));
    return set;
  }

  const unmatched = new Set();

  const allSessionKeys = new Set([
    ...savedByKey.keys(),
    ...threadedByKey.keys(),
    ...reposByKey.keys(),
  ]);

  for (const sessionKey of allSessionKeys) {
    let target = null;

    if (savedByKey.has(sessionKey)) {
      const resolved = uniqueTargets(savedByKey.get(sessionKey));
      if (resolved.size === 1) {
        const [projectId, streamId] = [...resolved][0].split('\u0000');
        target = { projectId, streamId };
      }
    } else if (threadedByKey.has(sessionKey)) {
      const resolved = new Set();
      for (const threadKey of threadedByKey.get(sessionKey)) {
        const link = linkByKey.get(threadKey);
        if (link) resolved.add(targetOf(link.projectId, link.streamId));
      }
      if (resolved.size === 1) {
        const [projectId, streamId] = [...resolved][0].split('\u0000');
        target = { projectId, streamId };
      }
    } else if (reposByKey.has(sessionKey)) {
      const resolved = new Set();
      for (const { commonDir, subpath } of reposByKey.get(sessionKey)) {
        const matches = repoStreamsByKey.get(`${commonDir}\u0000${subpath}`) || [];
        for (const match of matches) resolved.add(targetOf(match.projectId, match.streamId));
      }
      if (resolved.size === 1) {
        const [projectId, streamId] = [...resolved][0].split('\u0000');
        target = { projectId, streamId };
      }
    }

    if (!target) {
      unmatched.add(sessionKey);
      continue;
    }

    const entry = streamEntries.get(target.streamId);
    if (!entry || entry.projectId !== target.projectId) {
      unmatched.add(sessionKey);
      continue;
    }

    entry.sessionKeys.add(sessionKey);
  }

  // Hints: group hook and log facts per session, then choose one hint per
  // resolved session (newest hook, tie by E/book rank, else newest log).
  const hooksBySession = new Map();
  for (const hook of readIterable(hooks)) {
    if (!isObjectLike(hook) || !isNonEmptyString(hook.sessionKey)) continue;
    if (!isNonEmptyString(hook.kind) || !isFiniteNumber(hook.at)) continue;
    const dedupeKey = isNonEmptyString(hook.key) ? hook.key : null;
    if (!hooksBySession.has(hook.sessionKey)) hooksBySession.set(hook.sessionKey, new Map());
    const byKey = hooksBySession.get(hook.sessionKey);
    if (dedupeKey) {
      const prior = byKey.get(dedupeKey);
      if (!prior || hook.at < prior.at) byKey.set(dedupeKey, { at: hook.at, kind: hook.kind, key: dedupeKey });
    } else {
      byKey.set(`\u0000${hook.at}\u0000${hook.kind}`, { at: hook.at, kind: hook.kind, key: '' });
    }
  }

  const logsBySession = new Map();
  for (const log of readIterable(logs)) {
    if (!isObjectLike(log) || !isNonEmptyString(log.sessionKey)) continue;
    if (!isNonEmptyString(log.kind) || !isFiniteNumber(log.at)) continue;
    if (!logsBySession.has(log.sessionKey)) logsBySession.set(log.sessionKey, []);
    logsBySession.get(log.sessionKey).push({ at: log.at, kind: log.kind });
  }

  function newestHook(sessionKey) {
    const byKey = hooksBySession.get(sessionKey);
    if (!byKey || byKey.size === 0) return null;
    let best = null;
    for (const hook of byKey.values()) {
      if (
        best === null
        || hook.at > best.at
        || (hook.at === best.at && rankOf(hook.kind) > rankOf(best.kind))
        || (hook.at === best.at && rankOf(hook.kind) === rankOf(best.kind) && hook.key > best.key)
      ) {
        best = hook;
      }
    }
    return { kind: best.kind, at: best.at };
  }

  function newestLog(sessionKey) {
    const list = logsBySession.get(sessionKey);
    if (!list || list.length === 0) return null;
    let best = list[0];
    for (const log of list) {
      if (log.at > best.at || (log.at === best.at && log.kind > best.kind)) best = log;
    }
    return { kind: best.kind, at: best.at };
  }

  // Per-stream hint: latest hint across the stream's sessions, tie by sessionKey.
  for (const [streamId, entry] of streamEntries) {
    let bestSessionKey = null;
    let bestHint = null;
    for (const sessionKey of entry.sessionKeys) {
      const hint = newestHook(sessionKey) || newestLog(sessionKey);
      if (!hint) continue;
      if (
        bestHint === null
        || hint.at > bestHint.at
        || (hint.at === bestHint.at && sessionKey < bestSessionKey)
      ) {
        bestHint = hint;
        bestSessionKey = sessionKey;
      }
    }
    entry.hint = bestHint;
  }

  // Run state. Hooks and logs never influence this.
  for (const [streamId, entry] of streamEntries) {
    const linked = [];
    for (const key of entry.threadKeys) {
      const thread = threadIndex.get(key);
      if (thread) linked.push(thread);
    }

    entry.liveRun = linked.some((thread) => typeof thread.status === 'string' && LIVE_STATUS.has(thread.status));

    if (runIds.has(streamId) && linked.length === 1) {
      const thread = linked[0];
      const settled = isFiniteNumber(thread.settledAt);
      const knownNonLive = typeof thread.status === 'string'
        && thread.status !== 'unknown'
        && !LIVE_STATUS.has(thread.status);
      entry.closedRun = settled && knownNonLive;
    }
  }

  const streamsOut = [];
  for (const [streamId, entry] of streamEntries) {
    streamsOut.push({
      projectId: entry.projectId,
      streamId,
      reportKeys: sortedArray(entry.reportKeys),
      threadKeys: sortedArray(entry.threadKeys),
      sessionKeys: sortedArray(entry.sessionKeys),
      liveRun: entry.liveRun,
      closedRun: entry.closedRun,
      hint: entry.hint,
    });
  }
  streamsOut.sort(compareByStreamId);

  return { streams: streamsOut, unmatched: sortedArray(unmatched) };
}
