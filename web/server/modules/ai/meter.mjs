/**
 * What is left of every AI, and what Counterphase used of it itself.
 *
 * What is left comes only from the AI's own program or service. When it does not say, it is unknown here too. Our own
 * use is counted for each day, AI and use, and kept for two months.
 */
import { subscriptionPausePercentOf } from '../../../src/shared/subscriptionUsage.js';
import { AiError } from './errors.mjs';
import { isAutomatic } from './jobs.mjs';
import { dayOf } from './limits.mjs';
import { costOf } from './prices.mjs';

/** @typedef {{ name: 'session' | 'week' | 'credit', used?: number, left?: number, resetsAt?: number }} Window   `used` is a share of 1,
 *   `left` is in US dollars */

const DAY_KEY = /^usage-\d{4}-\d{2}-\d{2}$/;
const KEEP_DAYS = 62;
const HOUR_MS = 3_600_000;
const FRESH_MS = 10 * 60_000;
/** Share of the monthly API budget available for automatic requests. */
const MONTHLY_BACKGROUND_SHARE = 0.9;
export const WARN_SHARE = 0.8;
/** The longest answer that is asked for, so that a call can be counted before it is made. */
export const MAX_ANSWER_TOKENS = 8000;
const CHARS_PER_TOKEN = 3;
/** One question of the usual length with the longest answer. When that does not fit any more, the amount is used. */
const USUAL_CALL = /** @type {[number, number]} */ ([6000, MAX_ANSWER_TOKENS]);

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
export const pickDays = (state) => Object.fromEntries(Object.entries(state).filter(([key, value]) => DAY_KEY.test(key) && isRecord(value)));
export const LIFETIME_KEY = 'usage-lifetime';

const emptyCounter = () => ({ calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, reported: 0, unreported: 0, cost: 0 });

const copyCounter = (raw) => ({
  calls: Math.max(0, Number(raw?.calls) || 0),
  inputTokens: Math.max(0, Number(raw?.inputTokens) || 0),
  outputTokens: Math.max(0, Number(raw?.outputTokens) || 0),
  totalTokens: Math.max(0, Number(raw?.totalTokens) || 0),
  reported: Math.max(0, Number(raw?.reported) || 0),
  unreported: Math.max(0, Number(raw?.unreported) || 0),
  cost: Math.max(0, Number(raw?.cost) || 0),
});

function copyCounterMap(raw) {
  if (!isRecord(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isRecord(v)) out[k] = copyCounter(v);
  }
  return out;
}

/** Restore a saved lifetime counter, or backfill from whatever `usage-YYYY-MM-DD` records remain in an existing profile. */
export function restoreLifetime(raw, days) {
  if (isRecord(raw) && typeof raw.since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.since)) {
    return {
      since: raw.since,
      ...copyCounter(raw),
      byRole: copyCounterMap(raw.byRole),
      byAccount: copyCounterMap(raw.byAccount),
    };
  }
  if (!isRecord(days)) return null;
  const keys = Object.keys(days).filter((k) => DAY_KEY.test(k)).sort();
  if (!keys.length) return null;
  let since = null;
  const total = emptyCounter();
  const byRole = {};
  const byAccount = {};
  const addTo = (target, delta) => {
    target.calls += delta.calls || 0;
    target.inputTokens += delta.inputTokens || 0;
    target.outputTokens += delta.outputTokens || 0;
    target.totalTokens += delta.totalTokens || 0;
    target.reported += delta.reported || 0;
    target.unreported += delta.unreported || 0;
    target.cost += delta.cost || 0;
  };
  for (const key of keys) {
    const accounts = days[key];
    if (!isRecord(accounts)) continue;
    for (const [account, uses] of Object.entries(accounts)) {
      if (!isRecord(uses)) continue;
      for (const entry of Object.values(uses)) {
        if (!isRecord(entry) || !(entry.calls > 0)) continue;
        if (!since) since = key.slice(6);
        const unreported = entry.unreported ?? entry.estimated ?? 0;
        const inputTokens = entry.in || 0;
        const outputTokens = entry.out || 0;
        const totalTokens = inputTokens + outputTokens + (entry.totalOnly || 0);
        const delta = {
          calls: entry.calls || 0,
          inputTokens,
          outputTokens,
          totalTokens,
          reported: Math.max(0, (entry.calls || 0) - unreported),
          unreported,
          cost: entry.cost || 0,
        };
        addTo(total, delta);
        addTo((byAccount[account] ||= emptyCounter()), delta);
        for (const [role, bucket] of Object.entries(entry.by?.role || {})) {
          if (!isRecord(bucket)) continue;
          addTo((byRole[role] ||= emptyCounter()), {
            calls: bucket.calls || 0,
            inputTokens: bucket.inputTokens || 0,
            outputTokens: bucket.outputTokens || 0,
            totalTokens: bucket.totalTokens || 0,
            reported: bucket.reported || 0,
            unreported: bucket.unreported || 0,
            cost: bucket.cost || 0,
          });
        }
      }
    }
  }
  if (!since || total.calls === 0) return null;
  return { since, ...total, byRole, byAccount };
}

/** @param {import('./index.mjs').Desk} desk */
export function createMeter(desk) {
  const { data, now, abort } = desk;

  const monthly = () => desk.config.aiBudget?.monthly || 0;
  const month = () => `usage-${dayOf(now()).slice(0, 7)}`;
  const nextMonth = () => {
    const time = new Date(now());
    return new Date(time.getFullYear(), time.getMonth() + 1, 1).getTime();
  };

  /** @param {string} prefix   `usage-2026-12` or `usage-2026-12-14`. Everything of one AI, or of one use */
  function total(prefix, { account, use } = {}) {
    const sum = { calls: 0, tokens: 0, cost: 0, estimated: 0 };
    for (const [key, accounts] of Object.entries(data.days)) {
      if (!key.startsWith(prefix)) continue;
      for (const [ofAccount, uses] of Object.entries(accounts)) {
        if (account && ofAccount !== account) continue;
        for (const [ofUse, entry] of Object.entries(uses)) {
          if (use && ofUse !== use) continue;
          sum.calls += entry.calls;
          sum.tokens += (entry.in || 0) + (entry.out || 0) + (entry.totalOnly || 0);
          sum.cost += entry.cost;
          sum.estimated += entry.estimated;
        }
      }
    }
    return sum;
  }
  const spent = () => total(month()).cost;

  /**
   * The same totals as `total`, plus how much was really reported, in tokens and by each way a call is described.
   * Legacy entries that predate `unreported` fall back to `estimated`.
   */
  function report(prefix, { account, use } = {}) {
    const sum = {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      reported: 0,
      unreported: 0,
      cost: 0,
      byOrigin: {},
      byRole: {},
      byJob: {},
      byProvider: {},
      byModel: {},
      bySubscriptionModel: {},
    };
    for (const [key, accounts] of Object.entries(data.days)) {
      if (!key.startsWith(prefix)) continue;
      for (const [ofAccount, uses] of Object.entries(accounts)) {
        if (account && ofAccount !== account) continue;
        for (const [ofUse, entry] of Object.entries(uses)) {
          if (use && ofUse !== use) continue;
          const unreported = entry.unreported ?? entry.estimated ?? 0;
          const input = entry.in || 0;
          const output = entry.out || 0;
          sum.calls += entry.calls || 0;
          sum.inputTokens += input;
          sum.outputTokens += output;
          sum.totalTokens += input + output + (entry.totalOnly || 0);
          sum.reported += Math.max(0, (entry.calls || 0) - unreported);
          sum.unreported += unreported;
          sum.cost += entry.cost || 0;
          for (const [kind, target] of [['origin', sum.byOrigin], ['role', sum.byRole], ['job', sum.byJob], ['provider', sum.byProvider], ['model', sum.byModel], ['subscriptionModel', sum.bySubscriptionModel]]) {
            for (const [ofKind, bucket] of Object.entries(entry.by?.[kind] || {})) {
              const to = (target[ofKind] ||= emptyBucket());
              to.calls += bucket.calls || 0;
              to.inputTokens += bucket.inputTokens || 0;
              to.outputTokens += bucket.outputTokens || 0;
              to.totalTokens += bucket.totalTokens || 0;
              to.reported += bucket.reported || 0;
              to.unreported += bucket.unreported || 0;
              to.cost += bucket.cost || 0;
              to.estimatedCost += bucket.estimatedCost || 0;
            }
          }
        }
      }
    }
    return sum;
  }

  /** @returns {import('./limits.mjs').Pause | null} */
  function overBudget(ai, { isAsked = false } = {}) {
    if (!ai.isBilled || !monthly()) return null;
    if (!ai.price) return { until: null, message: `Counterphase does not know what ${ai.model} costs, so it can't keep to your monthly amount. Enter its price in Settings.` };
    const next = ai.price ? costOf(USUAL_CALL, ai.price) : 0;
    if (spent() + next < monthly() * (isAsked ? 1 : MONTHLY_BACKGROUND_SHARE)) return null;
    return { until: nextMonth(), message: isAsked ? 'Your monthly amount is used.' : 'Most of your monthly amount is used. The rest is kept for what you ask.' };
  }

  /** @returns {import('./limits.mjs').Pause | null} */
  const checkedWindows = new Set();
  const checkedAt = new Map();
  const inFlight = new Map();

  function heldBy(ai) {
    if (!checkedWindows.has(ai.account)) return null;
    const { at, list } = data.windows[ai.account] || {};
    const percent = subscriptionPausePercentOf(data.subscriptionPausePercent);
    const share = ai.isBilled ? MONTHLY_BACKGROUND_SHARE : percent / 100;
    const hit = (list || [])
      .map((w) => ({ ...w, end: w.resetsAt || at + HOUR_MS }))
      .filter(({ used, end }) => used >= share && end > now());
    if (!hit.length) return null;
    const until = Math.max(...hit.map(({ end }) => end));
    const binding = hit.reduce((best, cur) => {
      if ((cur.used >= 1) !== (best.used >= 1)) return cur.used >= 1 ? cur : best;
      return cur.end > best.end ? cur : best;
    });
    const name = { claude: 'Claude', codex: 'Codex' }[ai.account] || ai.label;
    const usedPercent = Math.min(100, Math.round((binding.used || share) * 100));
    const exhausted = usedPercent >= 100;
    const isCustomLimit = Boolean(data.subscriptionPauseChosen);
    const windowName = binding.name || null;
    const period = windowName === 'week' ? 'this week’s allowance' : windowName === 'session' ? 'this session’s allowance' : 'your allowance';
    const usagePause = {
      provider: name,
      window: windowName,
      usedPercent,
      limitPercent: ai.isBilled ? Math.round(MONTHLY_BACKGROUND_SHARE * 100) : percent,
      isCustomLimit,
      isBilled: Boolean(ai.isBilled),
      exhausted,
    };
    const message = ai.isBilled
      ? `Most of your ${name} allowance is used, so background work rests.`
      : exhausted
        ? `Your ${name} subscription has no allowance left${windowName === 'week' ? ' for this week' : windowName === 'session' ? ' for this session' : ''}. Background work is paused.`
        : isCustomLimit
          ? `Your ${name} subscription has used ${usedPercent}% of ${period}, ${usedPercent > percent ? `past the ${percent}% limit you set` : `reaching the ${percent}% limit you set`}. Background work is paused.`
          : `Your ${name} subscription has used ${usedPercent}% of ${period}, and Counterphase stops ${usedPercent === percent ? 'there' : `at ${percent}%`} by default so it never uses it all. Background work is paused.`;
    return { until, message, reason: 'usage_pause', usagePause };
  }

  const emptyBucket = () => ({ calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, reported: 0, unreported: 0, cost: 0, estimatedCost: 0 });

  /** A breakdown bucket lives on the entry, so `total()` never sees it and never counts it twice. */
  function bucketOf(entry, kind, key) {
    const by = (entry.by ||= { origin: {}, role: {}, job: {}, provider: {}, model: {} });
    const buckets = (by[kind] ||= {});
    return (buckets[key] ||= emptyBucket());
  }

  function bump(bucket, delta = {}) {
    bucket.calls = Math.max(0, bucket.calls + (delta.calls || 0));
    bucket.inputTokens += delta.inputTokens || 0;
    bucket.outputTokens += delta.outputTokens || 0;
    bucket.totalTokens += delta.totalTokens || 0;
    bucket.reported += delta.reported || 0;
    bucket.unreported = Math.max(0, bucket.unreported + (delta.unreported || 0));
    bucket.cost = Math.max(0, bucket.cost + (delta.cost || 0));
    bucket.estimatedCost = Math.max(0, bucket.estimatedCost + (delta.estimatedCost || 0));
  }

  function ensureLifetime(day) {
    if (!data.lifetimeUsage || !data.lifetimeUsage.since) {
      data.lifetimeUsage = { since: day, ...emptyCounter(), byRole: {}, byAccount: {} };
    }
    return data.lifetimeUsage;
  }

  function bumpLifetime(counter, delta = {}) {
    counter.calls = Math.max(0, counter.calls + (delta.calls || 0));
    counter.inputTokens = Math.max(0, counter.inputTokens + (delta.inputTokens || 0));
    counter.outputTokens = Math.max(0, counter.outputTokens + (delta.outputTokens || 0));
    counter.totalTokens = Math.max(0, counter.totalTokens + (delta.totalTokens || 0));
    counter.reported = Math.max(0, counter.reported + (delta.reported || 0));
    counter.unreported = Math.max(0, counter.unreported + (delta.unreported || 0));
    counter.cost = Math.max(0, counter.cost + (delta.cost || 0));
  }

  /** Running lifetime total that survives pruning of old day records and attempt rows. */
  function lifetime() {
    const cur = data.lifetimeUsage;
    if (!cur?.since) return { since: null, ...emptyCounter(), byRole: {}, byAccount: {} };
    return {
      since: cur.since,
      ...copyCounter(cur),
      byRole: copyCounterMap(cur.byRole),
      byAccount: copyCounterMap(cur.byAccount),
    };
  }

  /** Counts a call before it is made, so that a crash can't hide it. @returns what to call with the answer, or with what went wrong */
  async function begin(ai, use, chars, meta) {
    const estimate = ai.price ? costOf([Math.ceil(chars / CHARS_PER_TOKEN), MAX_ANSWER_TOKENS], ai.price) : 0;
    if (ai.isBilled && monthly() && !ai.price) {
      throw new AiError('attention', 'Enter a model price to use it with a monthly spending limit.', { reason: 'credit' });
    }
    if (ai.isBilled && monthly() && (spent() >= monthly() || spent() + estimate > monthly())) {
      throw new AiError('limit', 'Your monthly amount does not cover another question.', { until: nextMonth(), reason: 'credit' });
    }
    const todayIso = dayOf(now());
    const uses = ((data.days[`usage-${todayIso}`] ||= {})[ai.account] ||= {});
    const entry = (uses[use] ||= { calls: 0, in: 0, out: 0, cost: 0, estimated: 0 });
    entry.calls += 1;
    entry.unreported = (entry.unreported ?? entry.estimated ?? 0) + 1;
    if (isAutomatic(meta?.origin)) entry.automatic = (entry.automatic || 0) + 1;
    else entry.direct = (entry.direct || 0) + 1;
    entry.cost += estimate;
    entry.estimated += 1;

    const origin = meta?.origin || 'unknown';
    const role = meta?.role || 'unknown';
    // A request can be counted under a name of its own, as the fresh Brief edition is (`ledgerAs`).
    const job = meta?.ledgerAs || meta?.job || use;
    for (const [kind, key] of [['origin', origin], ['role', role], ['job', job], ['provider', ai.account]]) {
      bump(bucketOf(entry, kind, key), { calls: 1, unreported: 1, cost: estimate, estimatedCost: estimate });
    }
    const life = ensureLifetime(todayIso);
    bumpLifetime(life, { calls: 1, unreported: 1 });
    bumpLifetime((life.byRole[role] ||= emptyCounter()), { calls: 1, unreported: 1 });
    bumpLifetime((life.byAccount[ai.account] ||= emptyCounter()), { calls: 1, unreported: 1 });
    if (ai.isBilled) await desk.saved.save();

    return (answer, err) => {
      const windows = answer?.windows || err?.windows;
      if (windows) keepWindows(ai, windows);
      const wasFree = err && !['unusable', 'stopped'].includes(err.kind);
      const isCostKnown = Boolean(answer?.tokens || answer?.cost !== undefined || answer?.usage?.cost !== undefined);
      const isTokensReported = Boolean(answer?.usage ? answer.usage.reported : answer?.tokens);

      if (wasFree) entry.calls -= 1;
      if (wasFree || isCostKnown) {
        entry.estimated -= 1;
        entry.cost -= estimate;
      }

      let input = 0;
      let output = 0;
      let totalOnly = 0;
      const pair = answer?.usage?.tokens || answer?.tokens;
      if (isTokensReported) {
        entry.unreported -= 1;
        if (pair) {
          input = pair[0] || 0;
          output = pair[1] || 0;
          entry.in += input;
          entry.out += output;
        } else if (answer?.usage?.totalTokens !== undefined) {
          totalOnly = answer.usage.totalTokens || 0;
          entry.totalOnly = (entry.totalOnly || 0) + totalOnly;
        }
      }
      if (wasFree) entry.unreported -= 1;

      const actualCost = isCostKnown
        ? (answer?.cost ?? answer?.usage?.cost ?? (ai.price && pair ? costOf(pair, ai.price) : 0))
        : 0;
      if (isCostKnown) entry.cost += actualCost;

      entry.calls = Math.max(0, entry.calls);
      entry.estimated = Math.max(0, entry.estimated);
      entry.unreported = Math.max(0, entry.unreported);
      entry.cost = Math.max(0, entry.cost);

      const inputDelta = pair ? input : 0;
      const outputDelta = pair ? output : 0;
      const totalDelta = pair ? input + output : totalOnly;
      const settleCost = wasFree ? -estimate : isCostKnown ? actualCost - estimate : 0;
      const settleEstimatedCost = (wasFree || isCostKnown) ? -estimate : 0;
      const settleCalls = wasFree ? -1 : 0;
      const settleUnreported = wasFree ? -1 : (isTokensReported ? -1 : 0);
      const settleReported = (!wasFree && isTokensReported) ? 1 : 0;

      for (const [kind, key] of [['origin', origin], ['role', role], ['job', job], ['provider', ai.account]]) {
        bump(bucketOf(entry, kind, key), {
          calls: settleCalls,
          unreported: settleUnreported,
          reported: settleReported,
          inputTokens: inputDelta,
          outputTokens: outputDelta,
          totalTokens: totalDelta,
          cost: settleCost,
          estimatedCost: settleEstimatedCost,
        });
      }
      const lifeDelta = {
        calls: settleCalls,
        unreported: settleUnreported,
        reported: settleReported,
        inputTokens: inputDelta,
        outputTokens: outputDelta,
        totalTokens: totalDelta,
        cost: !wasFree && isCostKnown ? actualCost : 0,
      };
      bumpLifetime(life, lifeDelta);
      bumpLifetime((life.byRole[role] ||= emptyCounter()), lifeDelta);
      bumpLifetime((life.byAccount[ai.account] ||= emptyCounter()), lifeDelta);

      if (!wasFree) {
        if (['claude', 'codex'].includes(ai.account) && typeof answer?.model === 'string' && isTokensReported && pair) {
          bump(bucketOf(entry, 'subscriptionModel', `${ai.account}:${answer.model}`), { inputTokens: input, outputTokens: output });
        }
        const actualModel = answer?.model || ai.model || 'unknown';
        bump(bucketOf(entry, 'model', actualModel), {
          calls: 1,
          unreported: isTokensReported ? 0 : 1,
          reported: isTokensReported ? 1 : 0,
          inputTokens: inputDelta,
          outputTokens: outputDelta,
          totalTokens: totalDelta,
          cost: isCostKnown ? actualCost : estimate,
          estimatedCost: isCostKnown ? 0 : estimate,
        });
      }

      prune();
      desk.saved.saveSoon();
    };
  }

  function prune() {
    const oldest = `usage-${dayOf(now() - KEEP_DAYS * 24 * HOUR_MS)}`;
    for (const key of Object.keys(data.days)) if (key < oldest) delete data.days[key];
  }

  function keepWindows(ai, list) {
    const kept = (checkedWindows.has(ai.account) ? data.windows[ai.account]?.list || [] : []).filter(({ name, resetsAt }) => resetsAt > now() && !list.some((one) => one.name === name));
    checkedWindows.add(ai.account);
    checkedAt.set(ai.account, now());
    data.windows[ai.account] = { at: now(), triedAt: now(), list: [...list, ...kept] };
  }

  /** Asks an AI what is left, at most every ten minutes, or every hour while it is held. It costs nothing. */
  async function refresh(ai, { isOpen = false } = {}) {
    if (!ai?.readLimits) return;
    const pending = inFlight.get(ai.account);
    if (pending) return pending;
    const triedAt = checkedAt.get(ai.account) ?? -Infinity;
    if (now() - triedAt < (!isOpen && heldBy(ai) ? HOUR_MS : FRESH_MS)) return;
    const work = (async () => {
      checkedAt.set(ai.account, now());
      const list = await ai.readLimits({ signal: abort.signal }).catch(() => null);
      if (list) keepWindows(ai, list);
      desk.saved.saveSoon();
      if (list) desk.store.touch();
    })();
    inFlight.set(ai.account, work);
    try {
      await work;
    } finally {
      if (inFlight.get(ai.account) === work) inFlight.delete(ai.account);
    }
  }

  return { total, report, lifetime, prune, spent, monthly, month, nextMonth, overBudget, heldBy, begin, refresh };
}
