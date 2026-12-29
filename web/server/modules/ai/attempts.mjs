/**
 * Durable daily reservation and settlement log for AI requests.
 *
 * Every automatic request reserves a slot in SQLite inside one `BEGIN IMMEDIATE` transaction before any provider
 * call runs, and settles once afterward. Failed, unknown, and crashed attempts are never deleted or refunded.
 */
import crypto from 'node:crypto';

import { FAILURE_REASONS } from './errors.mjs';
import { isAutomatic } from './jobs.mjs';
import { dayOf as defaultDayOf } from './limits.mjs';

export const AI_ATTEMPTS_TABLE =
  'CREATE TABLE IF NOT EXISTS ai_attempts (id TEXT PRIMARY KEY, day TEXT NOT NULL, at INTEGER NOT NULL, automatic INTEGER NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL) WITHOUT ROWID; CREATE INDEX IF NOT EXISTS ai_attempts_by_day ON ai_attempts (day, automatic); CREATE TABLE IF NOT EXISTS ai_attempt_days (day TEXT PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID;';

export const SHARES = Object.freeze(['fresh', 'catchUp']);
const VALID_OUTCOMES = new Set(['answered', 'failed', 'unknown']);
const normalizeShare = (share) => (share === 'catchUp' ? 'catchUp' : 'fresh');

/**
 * Pools that a request is counted in. `subscription` is the person's daily automatic request total (High = 144), which
 * protects a subscription CLI or a cloud generative model. Automatic sorting by a decision-only cloud sorter (Jev) is
 * counted in `decision`, with its own daily item ceiling. Automatic sorting by a model on this computer (or GLiNER) is
 * counted in `local`, without a limit. Rows of the other pools never count towards the subscription total.
 */
export const POOLS = Object.freeze(['subscription', 'decision', 'local']);
/**
 * Sorting requests of the first backlog after setup that are kept out of the daily total (see first-day.mjs): rows of
 * the `backlog` pool, counted over every day so that a backlog that crosses midnight keeps one ceiling. Only a fault
 * could need more; past it, sorting counts in the daily total again.
 */
export const FIRST_BACKLOG_CEILING = 400;
/** Items per sorting request, to know how many requests what waits needs (pack.mjs and mail/sorting.mjs). */
const FEED_ITEMS_PER_REQUEST = 8;
const MAIL_ITEMS_PER_REQUEST = 6;
/** Jev answers one item per request, so its ceiling counts requests and items alike. */
export const JEV_DAILY_ITEM_CEILING = 3000;
/** Concurrent requests for a decision-only cloud sorter. */
export const DECISION_CONCURRENCY = 4;
/** Sorting requests to the Claude Code or Codex CLI that may run at once, Feed and Mail together. See lanes.mjs. */
export const CLI_CONCURRENCY = 3;
/** After a rate-limit or overload answer, a CLI sorts one request at a time for this long. */
export const LANE_BACKOFF_MS = 10 * 60_000;
/** Fair turns between Feed and Mail sorting: how far one may get ahead while the other waits, inside this window. */
const FAIR_LEAD = 4;
const FAIR_WINDOW_MS = 10 * 60_000;
const FAIR_ACTIVE_MS = 2 * 60_000;
const SORTING_JOBS = new Set(['read', 'mail']);
const SUBSCRIPTION_ONLY = "COALESCE(json_extract(data, '$.pool'), 'subscription') = 'subscription'";

/**
 * Which pool an automatic request belongs to. Only automatic sorting jobs (`read`, `mail`) leave the subscription pool;
 * reviews (`experience`), the Brief and everything that a person asks for stay where they were.
 * @param {{ isLocal?: boolean, decision?: boolean, account?: string } | null | undefined} provider
 * @param {{ job?: string, role?: string, origin?: string }} [meta]
 */
export function poolOf(provider, { job, role, origin } = {}) {
  // Background labelling on this computer costs nothing either. Elsewhere it counts in the subscription total.
  if (['feedLabels', 'itemSummary', 'itemLonger', 'sourceWeek'].includes(job) && provider?.isLocal && isAutomatic(origin)) return 'local';
  if (!provider || !SORTING_JOBS.has(job) || role === 'experience' || !isAutomatic(origin)) return 'subscription';
  if (provider.isLocal || (provider.decision && provider.account === 'gliner')) return 'local';
  if (provider.decision) return 'decision';
  return 'subscription';
}

/** The daily ceiling of a pool, or null when it has none. */
export const ceilingOf = (pool) => (pool === 'decision' ? JEV_DAILY_ITEM_CEILING : null);

/** Slots that automatic sorting leaves for scheduled Brief editions in the subscription pool. */
export const briefReserveOf = (limit) => (typeof limit === 'number' ? Math.min(6, Math.floor(limit / 24)) : 0);

/** The next local midnight after `at`. */
export function nextMidnight(at) {
  const date = new Date(at);
  date.setHours(24, 0, 0, 0);
  return date.getTime();
}

function parseData(raw) {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function attemptData({ job, role, origin, share, pool, as }) {
  const data = {};
  if (as) data.as = as;
  if (pool && pool !== 'subscription') data.pool = pool;
  if (job !== undefined) data.job = job;
  if (role !== undefined) data.role = role;
  if (origin !== undefined) data.origin = origin;
  if (share !== undefined) data.share = normalizeShare(share);
  return data;
}

/**
 * Opens prepared statements over the `ai_attempts` table.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {<T>(work: () => T) => T} inOne   Runs `work` inside one `BEGIN IMMEDIATE` transaction.
 */
export function openAttempts(db, inOne) {
  const sql = {
    findById: db.prepare('SELECT id, day, at, automatic, state, data FROM ai_attempts WHERE id = ?'),
    countExtra: db.prepare(`SELECT COUNT(*) AS n FROM ai_attempts WHERE day = ? AND automatic = 1 AND json_extract(data, '$.role') = 'experience' AND ${SUBSCRIPTION_ONLY}`),
    countAuto: db.prepare(`SELECT COUNT(*) AS count FROM ai_attempts WHERE day = ? AND automatic = 1 AND ${SUBSCRIPTION_ONLY}`),
    countPool: db.prepare("SELECT COUNT(*) AS n FROM ai_attempts WHERE day = ? AND automatic = 1 AND json_extract(data, '$.pool') = ?"),
    countBacklog: db.prepare("SELECT COUNT(*) AS n FROM ai_attempts WHERE automatic = 1 AND json_extract(data, '$.pool') = 'backlog'"),
    countJobsSince: db.prepare(`SELECT json_extract(data, '$.job') AS job, COUNT(*) AS n FROM ai_attempts WHERE day = ? AND at >= ? AND automatic = 1 AND ${SUBSCRIPTION_ONLY} GROUP BY job`),
    countShares: db.prepare(
      `SELECT
        COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN json_extract(data, '$.share') = 'catchUp' THEN 1 ELSE 0 END), 0) AS catchUp,
        COALESCE(SUM(CASE WHEN json_extract(data, '$.share') = 'catchUp' THEN 0 ELSE 1 END), 0) AS fresh
      FROM ai_attempts
      WHERE day = ? AND automatic = 1 AND ${SUBSCRIPTION_ONLY}`,
    ),
    usedOn: db.prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN automatic = 1 THEN 1 ELSE 0 END), 0) AS automatic,
        COALESCE(SUM(CASE WHEN automatic = 0 THEN 1 ELSE 0 END), 0) AS direct
      FROM ai_attempts
      WHERE day = ? AND ${SUBSCRIPTION_ONLY}`,
    ),
    usedByShare: db.prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN automatic = 1 THEN 1 ELSE 0 END), 0) AS automatic,
        COALESCE(SUM(CASE WHEN automatic = 1 AND json_extract(data, '$.share') = 'catchUp' THEN 1 ELSE 0 END), 0) AS catchUp,
        COALESCE(SUM(CASE WHEN automatic = 1 AND (json_extract(data, '$.share') IS NULL OR json_extract(data, '$.share') != 'catchUp') THEN 1 ELSE 0 END), 0) AS fresh,
        COALESCE(SUM(CASE WHEN automatic = 0 THEN 1 ELSE 0 END), 0) AS direct
      FROM ai_attempts
      WHERE day = ? AND ${SUBSCRIPTION_ONLY}`,
    ),
    findDay: db.prepare('SELECT data FROM ai_attempt_days WHERE day = ?'),
    insertDay: db.prepare('INSERT OR IGNORE INTO ai_attempt_days (day, data) VALUES (?, ?)'),
    insert: db.prepare(
      "INSERT INTO ai_attempts (id, day, at, automatic, state, data) VALUES (?, ?, ?, ?, 'reserved', ?)",
    ),
    settle: db.prepare(
      "UPDATE ai_attempts SET state = ?, data = ? WHERE id = ? AND state = 'reserved'",
    ),
    note: db.prepare('UPDATE ai_attempts SET data = ? WHERE id = ?'),
    failuresSince: db.prepare(`SELECT json_extract(data, '$.job') AS job, json_extract(data, '$.reason') AS reason, COUNT(*) AS n FROM ai_attempts
      WHERE at >= ? AND (state IN ('failed', 'unknown') OR json_extract(data, '$.reason') IS NOT NULL) GROUP BY 1, 2`),
    totalsSince: db.prepare("SELECT json_extract(data, '$.job') AS job, COUNT(*) AS n FROM ai_attempts WHERE at >= ? GROUP BY 1"),
    prune: db.prepare('DELETE FROM ai_attempts WHERE day < ?'),
    pruneDays: db.prepare('DELETE FROM ai_attempt_days WHERE day < ?'),
  };

  function countAutomatic(day) {
    return Number(sql.countAuto.get(day)?.count ?? 0);
  }

  function readShareCounts(day) {
    const row = sql.countShares.get(day);
    return {
      total: Number(row?.total ?? 0),
      fresh: Number(row?.fresh ?? 0),
      catchUp: Number(row?.catchUp ?? 0),
    };
  }

  function catchUpPlacesOn(day) {
    const row = sql.findDay.get(day);
    if (!row) return null;
    const parsed = parseData(row.data);
    return Number.isInteger(parsed.catchUpPlaces) && parsed.catchUpPlaces >= 0 ? parsed.catchUpPlaces : null;
  }

  function ensureCatchUpPlaces(day, limit, totalUsed) {
    const stored = catchUpPlacesOn(day);
    if (stored !== null) return stored;
    const remaining = Math.max(0, limit - totalUsed);
    const places = Math.ceil(remaining / 4);
    sql.insertDay.run(day, JSON.stringify({ catchUpPlaces: places }));
    return catchUpPlacesOn(day) ?? places;
  }

  /**
   * Atomically reserves a slot for an AI request.
   * @param {{ id: string, day: string, at: number, limit: number | null, automatic: boolean, job?: string, role?: string, origin?: string, share?: 'fresh' | 'catchUp', hasBacklog?: boolean }} entry
   */
  function reserve({ id, day, at, limit, released = limit, experienceLimit = 0, automatic, job, role, origin, share, as, hasBacklog = false, pool = 'subscription', poolLimit = null, sortingReserve = 0 }) {
    return inOne(() => {
      const existing = sql.findById.get(id);
      if (existing) {
        return { ok: true, used: countAutomatic(existing.day), repeated: true };
      }
      const isAuto = Boolean(automatic);
      if (isAuto && pool !== 'subscription') {
        // The first backlog has one ceiling over every day it takes.
        const used = Number((pool === 'backlog' ? sql.countBacklog.get() : sql.countPool.get(day, pool))?.n ?? 0);
        if (typeof poolLimit === 'number' && used >= poolLimit) return { ok: false, used, reason: 'limit', pool };
        sql.insert.run(id, day, at, 1, JSON.stringify(attemptData({ job, role, origin, pool, as })));
        return { ok: true, used: used + 1, pool };
      }
      const counts = readShareCounts(day);
      if (isAuto && role === 'experience' && experienceLimit !== null && sql.countExtra.get(day).n >= experienceLimit) {
        return { ok: false, used: counts.total, reason: 'limit' };
      }
      const resolvedShare = normalizeShare(share);
      if (isAuto && typeof limit === 'number') {
        if (counts.total >= limit) {
          return { ok: false, used: counts.total, reason: 'limit' };
        }
        // Automatic sorting leaves a few places for scheduled Brief editions.
        if ((SORTING_JOBS.has(job) || job === 'itemSummary' || job === 'itemLonger' || job === 'sourceWeek') && sortingReserve > 0 && counts.total >= limit - sortingReserve) {
          return { ok: false, used: counts.total, reason: 'limit', reserve: true };
        }
        // Scheduled editions have a fixed delivery time. Mail can borrow a small
        // part of the next release so a fast Feed import cannot starve the inbox.
        const mailHeadroom = job === 'mail' ? Math.min(8, Math.floor(limit / 12), Math.max(0, limit - released - 1)) : 0;
        const scheduled = job === 'brief' && origin === 'automatic';
        if (!scheduled && counts.total >= released + mailHeadroom) {
          return { ok: false, used: counts.total, reason: 'pace' };
        }
        const backlogActive = Boolean(hasBacklog) || resolvedShare === 'catchUp';
        if (backlogActive) {
          const storedCatchUp = ensureCatchUpPlaces(day, limit, counts.total);
          const catchUpLimit = Math.min(storedCatchUp, limit);
          if (resolvedShare === 'catchUp') {
            if (counts.catchUp >= catchUpLimit) {
              return { ok: false, used: counts.total, reason: 'limit' };
            }
          } else {
            const freshLimit = Math.max(0, limit - catchUpLimit);
            if (counts.fresh >= freshLimit) {
              if (!scheduled || counts.catchUp >= catchUpLimit) return { ok: false, used: counts.total, reason: 'limit' };
              // Charge the borrowed slot to the same pool that released it.
              share = 'catchUp';
            }
          }
        }
      }
      const payload = JSON.stringify(attemptData({ job, role, origin, share, as }));
      sql.insert.run(id, day, at, isAuto ? 1 : 0, payload);
      return { ok: true, used: isAuto ? counts.total + 1 : counts.total };
    });
  }

  /**
   * Settles a reserved attempt once, recording outcome plus optional tokens and cost without altering `day`.
   * @param {string} id
   * @param {{ outcome?: string, tokens?: unknown, cost?: unknown, reason?: string }} [result]   `reason`: one of FAILURE_REASONS
   */
  function settle(id, { outcome, tokens, cost, reason } = {}) {
    const nextState = VALID_OUTCOMES.has(outcome) ? outcome : 'unknown';
    return inOne(() => {
      const row = sql.findById.get(id);
      if (!row || row.state !== 'reserved') return false;
      const merged = parseData(row.data);
      if (tokens !== undefined) merged.tokens = tokens;
      if (cost !== undefined) merged.cost = cost;
      if (nextState !== 'answered' && FAILURE_REASONS.includes(reason)) merged.reason = reason;
      const { changes } = sql.settle.run(nextState, JSON.stringify(merged), id);
      return changes > 0;
    });
  }

  /**
   * The model answered, but the answer did not pass Counterphase's own check. The request keeps its outcome `answered`,
   * because it was used and paid for.
   * @param {string} id
   */
  function noteRejected(id) {
    return inOne(() => {
      const row = sql.findById.get(id);
      if (row?.state !== 'answered') return false;
      return sql.note.run(JSON.stringify({ ...parseData(row.data), reason: 'rejected' }), id).changes > 0;
    });
  }

  /**
   * Per job since `since`: how many requests, and how many failed for each reason. `unrecorded` is of before reasons were kept.
   * @param {number} since
   * @returns {{ job: string, total: number, reasons: Record<string, number> }[]}
   */
  function failuresSince(since) {
    const jobs = new Map(sql.totalsSince.all(since).map(({ job, n }) => [job ?? '', { job: job ?? '', total: Number(n), reasons: {} }]));
    for (const { job, reason, n } of sql.failuresSince.all(since)) {
      const { reasons } = jobs.get(job ?? '');
      const code = FAILURE_REASONS.includes(reason) ? reason : 'unrecorded';
      reasons[code] = (reasons[code] || 0) + Number(n);
    }
    return [...jobs.values()].sort((a, b) => a.job.localeCompare(b.job));
  }

  /**
   * Returns `{ automatic, direct }` counts for the given local day (`YYYY-MM-DD`).
   * @param {string} day
   */
  function usedOn(day) {
    const row = sql.usedOn.get(day);
    return {
      automatic: Number(row?.automatic ?? 0),
      direct: Number(row?.direct ?? 0),
    };
  }

  /**
   * Returns `{ automatic, fresh, catchUp, direct }` counts for the given local day (`YYYY-MM-DD`).
   * @param {string} day
   */
  function usedByShare(day) {
    const row = sql.usedByShare.get(day);
    return {
      automatic: Number(row?.automatic ?? 0),
      fresh: Number(row?.fresh ?? 0),
      catchUp: Number(row?.catchUp ?? 0),
      direct: Number(row?.direct ?? 0),
    };
  }

  /**
   * Read-only view of share capacity for a day without mutating stored rows.
   * @param {{ day: string, limit: number | null, hasBacklog?: boolean }} options
   */
  function shareStatus({ day, limit, hasBacklog = false }) {
    const counts = readShareCounts(day);
    if (limit === null) {
      return {
        ...counts,
        catchUpPlaces: null,
        freshRemaining: Infinity,
        catchUpRemaining: Infinity,
      };
    }
    const totalRemaining = Math.max(0, limit - counts.total);
    const storedCatchUp = catchUpPlacesOn(day);
    const effectiveCatchUp = storedCatchUp !== null
      ? Math.min(storedCatchUp, limit)
      : Math.min(Math.ceil(totalRemaining / 4), limit);
    const catchUpRemaining = Math.max(0, Math.min(totalRemaining, effectiveCatchUp - counts.catchUp));
    const freshLimit = hasBacklog ? Math.max(0, limit - effectiveCatchUp) : limit;
    const freshRemaining = Math.max(0, Math.min(totalRemaining, freshLimit - counts.fresh));
    return {
      ...counts,
      catchUpPlaces: storedCatchUp ?? effectiveCatchUp,
      freshRemaining,
      catchUpRemaining,
    };
  }

  /**
   * Deletes attempts from days strictly earlier than `beforeDay`.
   * @param {string} beforeDay
   */
  /** Automatic Intelligence reviews on a day. */
  function experienceUsedOn(day) {
    return Number(sql.countExtra.get(day)?.n ?? 0);
  }

  /** Automatic requests of one pool on a day. */
  function poolUsedOn(day, pool) {
    return Number(sql.countPool.get(day, pool)?.n ?? 0);
  }

  /** Sorting requests of the first backlog kept out of the daily total, over every day. */
  function backlogUsed() {
    return Number(sql.countBacklog.get()?.n ?? 0);
  }

  /** Subscription-pool requests per job since `since` on `day`. */
  function jobsSince(day, since) {
    return Object.fromEntries(sql.countJobsSince.all(day, since).map(({ job, n }) => [job ?? '', Number(n)]));
  }

  function prune(beforeDay) {
    return inOne(() => {
      sql.pruneDays.run(beforeDay);
      return Number(sql.prune.run(beforeDay)?.changes ?? 0);
    });
  }

  return { reserve, settle, noteRejected, failuresSince, usedOn, usedByShare, catchUpPlacesOn, shareStatus, poolUsedOn, jobsSince, experienceUsedOn, backlogUsed, prune };
}

/**
 * Wraps `openAttempts` with the current usage level, clock, day boundary, share split, and safe error handling.
 *
 * Automatic sorting by a decision-only cloud sorter or a local model is counted in its own pool (see `poolOf`), so it
 * never spends the subscription total. During `firstDay()` the paced release does not apply: the whole daily total is
 * available, so the first backlog is sorted at once.
 *
 * While `firstBacklog()` is true (the first backlog after setup, see first-day.mjs), automatic Feed and Mail sorting in
 * the subscription pool is counted in the `backlog` pool instead of the daily total, up to `FIRST_BACKLOG_CEILING`
 * requests. Never with the usage level Off. Intelligence reviews, the Brief and labelling still count as before.
 *
 * Order of spending under a daily total: sorting first, then scheduled editions (a reserve on the first day, and no
 * pacing), then Intelligence reviews and the Brief's other requests, which leave what sorting needs for what waits now
 * plus the editions' reserve; labelling last (feed-labels.mjs).
 * @param {{
 *   attempts: ReturnType<typeof openAttempts>,
 *   level: (provider?: { isLocal?: boolean, decision?: boolean, account?: string }) => { preset?: string, limit?: number | null },
 *   now?: () => number,
 *   dayOf?: (at: number) => string,
 *   newId?: () => string,
 *   hasBacklog?: () => boolean,
 *   firstDay?: () => boolean,
 *   waitingFor?: (job: 'read' | 'mail') => number,
 *   firstBacklog?: () => boolean,
 *   sorterFor?: (job: 'read' | 'mail') => any,
 * }} options
 */
export function createAllowance({
  attempts,
  level,
  now = Date.now,
  dayOf = defaultDayOf,
  newId = () => crypto.randomUUID(),
  getExperienceLimit = () => 0,
  hasBacklog = () => false,
  pace = false,
  firstDay = () => false,
  waitingFor = () => 0,
  firstBacklog = () => false,
  sorterFor = () => null,
  keepMailReserve = false,
}) {
  let unlimitedRun = { day: '', freshSinceCatchUp: 0 };
  /** When Feed and Mail sorting last asked for a slot, in memory. */
  const lastAsked = { read: 0, mail: 0 };
  let manualUntil = 0;
  let continueDay = null;
  function retry({ today = false } = {}) {
    manualUntil = now() + 60_000;
    if (today) continueDay = dayOf(now());
  }
  const continuing = () => continueDay === dayOf(now());
  const mailReserveOf = (limit) => keepMailReserve && limit > 1 ? Math.min(4, Math.ceil(limit / 24)) : 0;
  const sortingLimit = (provider) => continuing() && currentLimit(provider) > 0 ? null : currentLimit(provider);
  const mailReserveOnly = (provider) => {
    const limit = sortingLimit(provider);
    const used = usedToday();
    return !isExempt(provider, 'mail') && mailReserveOf(limit) > 0 && used >= limit - mailReserveOf(limit) - (firstDay() ? briefReserveOf(limit) : 0) && used < limit - (firstDay() ? briefReserveOf(limit) : 0);
  };

  function currentLimit(provider) {
    const current = level(provider);
    if (current?.limit === null || current?.preset === 'unlimited') return null;
    if (typeof current?.limit === 'number') return current.limit;
    return 0;
  }

  const isPacing = () => pace && !firstDay();

  /** First-backlog sorting requests so far, over every day. */
  function backlogUsed() {
    try {
      return attempts.backlogUsed?.() ?? 0;
    } catch {
      return 0;
    }
  }

  /**
   * Whether automatic sorting of `job` by `provider` is kept out of the daily total now: the first backlog, in the
   * subscription pool, with a daily total that is neither Off nor Unlimited, and below the ceiling.
   */
  function isExempt(provider, job = 'read') {
    if (!SORTING_JOBS.has(job) || poolOf(provider, { job, role: 'sorting', origin: 'automatic' }) !== 'subscription') return false;
    const limit = currentLimit(provider);
    if (limit === null || limit <= 0) return false;
    try {
      if (!firstBacklog()) return false;
    } catch {
      return false;
    }
    return backlogUsed() < FIRST_BACKLOG_CEILING;
  }

  /**
   * Requests of the daily total that sorting needs for what waits now, when it counts there: Feed in requests of 8,
   * Mail of 6. Nothing for a sorter with its own pool or during the first backlog.
   */
  function sortingNeed() {
    let need = 0;
    for (const job of SORTING_JOBS) {
      let sorter = null;
      try { sorter = sorterFor(job); } catch { sorter = null; }
      if (sorter && poolOf(sorter, { job, role: 'sorting', origin: 'automatic' }) !== 'subscription') continue;
      if (isExempt(sorter, job)) continue;
      const waiting = Math.max(0, Number(waitingFor(job)) || 0);
      need += Math.ceil(waiting / (job === 'mail' ? MAIL_ITEMS_PER_REQUEST : FEED_ITEMS_PER_REQUEST));
    }
    return need;
  }

  /** Intelligence reviews and the Brief's requests other than its scheduled editions go after sorting and editions. */
  const goesAfterSorting = ({ job, role, origin }) => role === 'experience' || (job === 'brief' && origin !== 'automatic');

  // Release a quarter immediately, then the rest over the local calendar day.
  // Use wall-clock hours to agree with the ledger's local date across DST.
  function releasedLimit(limit, at) {
    if (limit === null || !isPacing()) return limit;
    const date = new Date(at);
    const elapsedHours = date.getHours() + date.getMinutes() / 60;
    return Math.ceil(limit * (0.25 + 0.75 * elapsedHours / 24));
  }

  /** When the paced release next lets `used + 1` requests through, at most the next midnight. */
  function releaseAt(limit, used, at, headroom = 0) {
    const midnight = nextMidnight(at);
    if (limit === null || !limit) return midnight;
    const start = new Date(at);
    start.setHours(0, 0, 0, 0);
    // ceil(limit * (0.25 + 0.75h/24)) >= used + 1 - headroom  <=>  limit * (0.25 + 0.75h/24) > used - headroom
    const hours = ((used - headroom) / limit - 0.25) * 32;
    const when = start.getTime() + Math.max(0, hours) * 3_600_000 + 60_000;
    return Math.min(midnight, Math.max(at + 60_000, Math.ceil(when / 60_000) * 60_000));
  }

  /**
   * Feed and Mail take fair turns when the subscription total is scarce: while the other job has work and asked within
   * the last two minutes, one job may be at most `FAIR_LEAD` requests ahead of it in the last ten minutes.
   */
  function unfair(job, day, at, remaining) {
    if (!SORTING_JOBS.has(job)) return false;
    const other = job === 'read' ? 'mail' : 'read';
    if (at - lastAsked[other] > FAIR_ACTIVE_MS) return false;
    const waiting = { read: Math.max(0, Number(waitingFor('read')) || 0), mail: Math.max(0, Number(waitingFor('mail')) || 0) };
    if (!waiting[other] || remaining > waiting.read + waiting.mail) return false;
    const recent = attempts.jobsSince?.(day, at - FAIR_WINDOW_MS) || {};
    return (recent[job] || 0) - (recent[other] || 0) >= FAIR_LEAD;
  }

  function reserve(meta = {}, provider) {
    const id = meta.id ?? newId();
    const at = now();
    const day = dayOf(at);
    const automatic = isAutomatic(meta.origin);
    const pool = poolOf(provider, meta);
    if (pool !== 'subscription') {
      try {
        const ceiling = ceilingOf(pool);
        const result = attempts.reserve({ id, day, at, limit: null, automatic, job: meta.job, role: meta.role, origin: meta.origin, as: meta.ledgerAs, pool, poolLimit: ceiling });
        if (!result.ok) return { ok: false, id, used: result.used, limit: ceiling, reason: result.reason, pool, resumesAt: nextMidnight(at) };
        return { ok: true, id, used: result.used, limit: ceiling, pool, ...(result.repeated ? { repeated: true } : {}) };
      } catch {
        return { ok: false, reason: 'storage' };
      }
    }
    const sorting = SORTING_JOBS.has(meta.job) && meta.role !== 'experience';
    const limit = sorting && automatic ? sortingLimit(provider) : currentLimit(provider);
    const share = meta.share;
    const backlog = share === 'catchUp' || (automatic && Boolean(hasBacklog()));
    try {
      if (automatic && sorting) lastAsked[meta.job] = at;
      // The first backlog: sorting is kept out of the daily total, up to the ceiling. Past it, the total applies.
      if (automatic && meta.role !== 'experience' && isExempt(provider, meta.job)) {
        const result = attempts.reserve({ id, day, at, limit: null, automatic, job: meta.job, role: meta.role, origin: meta.origin, as: meta.ledgerAs, pool: 'backlog', poolLimit: FIRST_BACKLOG_CEILING });
        if (result.ok) return { ok: true, id, used: usedToday(), limit, firstBacklog: true, ...(result.repeated ? { repeated: true } : {}) };
      }
      if (automatic && typeof limit === 'number' && !(meta.job === 'mail' && meta.priorityMail)) {
        const used = usedToday();
        const keptForEdition = sorting && firstDay() ? briefReserveOf(limit) : 0;
        if (mailReserveOf(limit) && used >= limit - mailReserveOf(limit) - keptForEdition && used < limit) {
          return { ok: false, id, used, limit, reason: 'limit', resumesAt: nextMidnight(at) };
        }
      }
      // Sorting first: reviews and the Brief's other requests leave what sorting needs now and the editions' reserve.
      if (automatic && typeof limit === 'number' && goesAfterSorting(meta)) {
        const used = attempts.usedOn(day).automatic;
        const keep = Math.min(limit, sortingNeed() + briefReserveOf(limit));
        if (used < limit && used >= limit - keep) return { ok: false, id, used, limit, reason: 'limit', kept: true, resumesAt: nextMidnight(at) };
      }
      if (automatic && typeof limit === 'number' && sorting) {
        const used = attempts.usedOn(day).automatic;
        if (used < limit && at >= manualUntil && unfair(meta.job, day, at, limit - used)) {
          return { ok: false, id, used, limit, reason: 'pace', fair: true, resumesAt: at + 15_000 };
        }
      }
      const released = sorting && at < manualUntil ? limit : releasedLimit(limit, at);
      const result = attempts.reserve({
        id,
        day,
        at,
        limit,
        released,
        automatic,
        job: meta.job,
        as: meta.ledgerAs,
        role: meta.role,
        experienceLimit: getExperienceLimit(provider),
        origin: meta.origin,
        share,
        hasBacklog: backlog && !(sorting && share !== 'catchUp' && at < manualUntil),
        // Without the paced release, sorting could spend the whole total before an edition is due.
        sortingReserve: firstDay() ? briefReserveOf(limit) : 0,
      });
      if (!result.ok) {
        const headroom = meta.job === 'mail' && typeof limit === 'number' ? Math.min(8, Math.floor(limit / 12), Math.max(0, limit - released - 1)) : 0;
        const resumesAt = result.reason === 'pace' ? releaseAt(limit, result.used, at, headroom) : nextMidnight(at);
        return { ok: false, id, used: result.used, limit, reason: result.reason, resumesAt, ...(result.reserve ? { reserve: true } : {}) };
      }
      if (!result.repeated && automatic && limit === null) {
        if (unlimitedRun.day !== day) unlimitedRun = { day, freshSinceCatchUp: 0 };
        if (normalizeShare(share) === 'catchUp') unlimitedRun.freshSinceCatchUp = 0;
        else unlimitedRun.freshSinceCatchUp += 1;
      }
      return result.repeated
        ? { ok: true, id, used: result.used, limit, repeated: true }
        : { ok: true, id, used: result.used, limit };
    } catch {
      return { ok: false, reason: 'storage' };
    }
  }

  function settle(id, result) {
    try {
      return attempts.settle(id, result);
    } catch {
      return false;
    }
  }

  function noteRejected(id) {
    try {
      return id ? attempts.noteRejected?.(id) ?? false : false;
    } catch {
      return false;
    }
  }

  function usedToday() {
    try {
      return attempts.usedOn(dayOf(now())).automatic;
    } catch {
      return 0;
    }
  }

  /** Requests of a separate pool today: `{ used, limit }`, `limit` null without a ceiling. */
  function poolToday(pool) {
    try {
      return { used: attempts.poolUsedOn?.(dayOf(now()), pool) ?? 0, limit: ceilingOf(pool) };
    } catch {
      return { used: 0, limit: ceilingOf(pool) };
    }
  }

  /** Intelligence reviews today: `{ used, limit }`, `limit` null without one. */
  function reviewsToday(provider) {
    const limit = getExperienceLimit(provider);
    try {
      return { used: attempts.experienceUsedOn?.(dayOf(now())) ?? 0, limit: limit ?? null };
    } catch {
      return { used: 0, limit: limit ?? null };
    }
  }

  function sharesToday() {
    try {
      return attempts.usedByShare(dayOf(now()));
    } catch {
      return { automatic: 0, fresh: 0, catchUp: 0, direct: 0 };
    }
  }

  function catchUpPlacesToday() {
    const limit = currentLimit();
    if (limit === null) return null;
    try {
      return attempts.shareStatus({ day: dayOf(now()), limit, hasBacklog: Boolean(hasBacklog()) }).catchUpPlaces;
    } catch {
      return 0;
    }
  }

  const sortingMeta = (job = 'read') => ({ job, role: 'sorting', origin: 'automatic' });

  /** Whether sorting rests to keep some of today's total for later. Never for a separate pool, or on the first day. */
  function isPaced(provider, job = 'read') {
    if (poolOf(provider, sortingMeta(job)) !== 'subscription' || isExempt(provider, job)) return false;
    const limit = SORTING_JOBS.has(job) ? sortingLimit(provider) : currentLimit(provider);
    const used = usedToday();
    if (SORTING_JOBS.has(job) && now() < manualUntil) return false;
    return limit !== null && used < limit && used >= releasedLimit(limit, now());
  }

  /** When paced sorting goes on, or null when it is not paced. */
  function resumesAt(provider, job = 'read') {
    if (!isPaced(provider, job)) return null;
    return releaseAt(SORTING_JOBS.has(job) ? sortingLimit(provider) : currentLimit(provider), usedToday(), now());
  }

  /** Whether sorting stopped at the daily total, or at a pool ceiling. */
  function isSpent(provider, job = 'read') {
    const pool = poolOf(provider, sortingMeta(job));
    if (pool !== 'subscription') {
      const { used, limit } = poolToday(pool);
      return limit !== null && used >= limit;
    }
    if (isExempt(provider, job)) return false;
    const limit = sortingLimit(provider);
    if (limit === null) return false;
    return limit <= 0 || usedToday() >= limit - ((firstDay() ? briefReserveOf(limit) : 0) + (job === 'read' ? mailReserveOf(limit) : 0));
  }

  function canReserve(share = 'fresh', provider) {
    const pool = poolOf(provider, sortingMeta());
    if (pool !== 'subscription') return !isSpent(provider);
    const limit = sortingLimit(provider);
    if (limit === null) return true;
    if (limit <= 0) return false;
    if (isExempt(provider, 'read')) return true;
    try {
      const at = now();
      const status = attempts.shareStatus({ day: dayOf(at), limit, hasBacklog: Boolean(hasBacklog()) });
      if (at >= manualUntil && status.total >= releasedLimit(limit, at)) return false;
      if (status.total >= limit - mailReserveOf(limit) - (firstDay() ? briefReserveOf(limit) : 0)) return false;
      if (at < manualUntil && share === 'fresh') return true;
      return normalizeShare(share) === 'catchUp' ? status.catchUpRemaining > 0 : status.freshRemaining > 0;
    } catch {
      return false;
    }
  }

  /**
   * Requests of today's subscription total that may still go now: within the paced release and, on the first day, the
   * editions' reserve. Infinity without a limit or in another pool.
   */
  function spare(provider) {
    const limit = currentLimit(provider);
    if (limit === null) return Infinity;
    const ceiling = Math.min(releasedLimit(limit, now()), limit - (firstDay() ? briefReserveOf(limit) : 0));
    return Math.max(0, ceiling - usedToday());
  }

  /**
   * Decides which share to dispatch next. Under Unlimited, dispatches three fresh requests for each catch-up request
   * whenever both are waiting. Under finite limits, balances turns within the available shares.
   */
  function nextShare({ hasFresh = false, hasCatchUp = false, provider } = {}) {
    if (!hasFresh && !hasCatchUp) return null;
    if (poolOf(provider, sortingMeta()) !== 'subscription') {
      if (isSpent(provider)) return null;
      return hasFresh ? 'fresh' : 'catchUp';
    }
    const limit = sortingLimit(provider);
    if (limit === null) {
      if (hasFresh && hasCatchUp) {
        const day = dayOf(now());
        const run = unlimitedRun.day === day ? unlimitedRun.freshSinceCatchUp : 0;
        return run >= 3 ? 'catchUp' : 'fresh';
      }
      return hasCatchUp ? 'catchUp' : 'fresh';
    }
    if (limit <= 0) return null;
    const fresh = hasFresh && canReserve('fresh', provider);
    const catchUp = hasCatchUp && canReserve('catchUp', provider);
    if (fresh && catchUp) {
      const used = sharesToday();
      return used.fresh > 3 * used.catchUp ? 'catchUp' : 'fresh';
    }
    if (catchUp) return 'catchUp';
    if (fresh) return 'fresh';
    return null;
  }

  /** The first backlog for a sorting job: `{ used, limit }` while its sorting is kept out of the daily total, else null. */
  function firstBacklogOf(provider, job = 'read') {
    return isExempt(provider, job) ? { used: backlogUsed(), limit: FIRST_BACKLOG_CEILING } : null;
  }

  return { retry, continuing, mailReserveOnly, sortingLimit, reserve, settle, noteRejected, usedToday, poolToday, reviewsToday, sharesToday, catchUpPlacesToday, canReserve, isPaced, isSpent, resumesAt, nextShare, spare, limit: currentLimit, poolOf, isFirstDay: () => Boolean(firstDay()), isExempt, backlogUsed, firstBacklogOf };
}
