/**
 * Local mail learning state (`modules/mail-learning.json`), kept separate from `modules/mail.json` (account book).
 *
 * Stores ONLY:
 * - `learnSince`: per-account timestamp cutoff so skipped 30-day Sent headers or Off/Paused gaps are never backfilled.
 * - `senderFeedback`: explicit More and Less for permitted senders (IDs, sender key, direction and date).
 * - `newsletters`: L4 reading ratio records for permitted newsletters (IDs, sender key, ratios/verdict, date — never text).
 */
import path from 'node:path';

import { algorithm } from '../ai/algorithm.mjs';
import { countMailSignals } from '../ai/learning-stage.mjs';
import { addVisit, judgeVisit } from '../ai/learning.mjs';
import { JsonFile } from '../../storage.mjs';
import { effectiveSenderKey, senderKeyOf } from './classify.mjs';

const FORMAT = 'counterphase-mail-learning-1';
const DAY_MS = 86_400_000;
const HALF_LIFE_DAYS = 30;
const MAX_PER_DAY = 5;
const MAX_RECORDS = 1000;
const MAX_AGE_MS = 180 * DAY_MS;

const round2 = (n) => Math.round(n * 100) / 100;
const calendarDay = (ms) => new Date(ms).toISOString().slice(0, 10);

function empty() {
  return { format: FORMAT, learnSince: {}, newsletters: {}, uncertainSenders: {}, senderHandling: {}, senderFeedback: {} };
}

function normalize(raw) {
  if (!raw || typeof raw !== 'object' || raw.format !== FORMAT) return empty();
  const learnSince = {};
  if (raw.learnSince && typeof raw.learnSince === 'object' && !Array.isArray(raw.learnSince)) {
    for (const [k, v] of Object.entries(raw.learnSince)) {
      if (typeof k === 'string' && k.startsWith('mail:') && Number.isFinite(v)) learnSince[k] = v;
    }
  }
  const newsletters = {};
  if (raw.newsletters && typeof raw.newsletters === 'object' && !Array.isArray(raw.newsletters)) {
    for (const [id, rec] of Object.entries(raw.newsletters)) {
      if (!rec || typeof rec !== 'object') continue;
      if (typeof rec.sender !== 'string' || !rec.sender || !Number.isFinite(rec.at)) continue;
      if (rec.did !== 'read' && rec.did !== 'finished') continue;
      newsletters[id] = {
        sender: rec.sender.toLowerCase(),
        sourceId: typeof rec.sourceId === 'string' ? rec.sourceId : '',
        folder: typeof rec.folder === 'string' ? rec.folder : 'INBOX',
        thread: Array.isArray(rec.thread) ? rec.thread.filter((t) => typeof t === 'string') : [],
        at: rec.at,
        did: rec.did,
        weight: Number.isFinite(rec.weight) ? rec.weight : (rec.did === 'finished' ? 2 : 1.5),
        visit: rec.visit && typeof rec.visit === 'object' ? rec.visit : undefined,
      };
    }
  }
  const uncertainSenders = {};
  if (raw.uncertainSenders && typeof raw.uncertainSenders === 'object' && !Array.isArray(raw.uncertainSenders)) {
    for (const [k, rec] of Object.entries(raw.uncertainSenders)) {
      if (typeof k !== 'string' || !k || !rec || typeof rec !== 'object' || !Number.isFinite(rec.at)) continue;
      uncertainSenders[k.toLowerCase()] = {
        at: rec.at,
        reason: typeof rec.reason === 'string' ? rec.reason : 'agent-disagreed',
      };
    }
  }
  const senderHandling = {};
  if (raw.senderHandling && typeof raw.senderHandling === 'object' && !Array.isArray(raw.senderHandling)) {
    for (const [id, rec] of Object.entries(raw.senderHandling)) {
      if (!rec || typeof rec !== 'object') continue;
      if (typeof rec.sender !== 'string' || !rec.sender || !Number.isFinite(rec.at)) continue;
      if (rec.action !== 'archived' && rec.action !== 'deleted') continue;
      senderHandling[id] = {
        sender: rec.sender.toLowerCase(),
        sourceId: typeof rec.sourceId === 'string' ? rec.sourceId : '',
        folder: typeof rec.folder === 'string' ? rec.folder : 'INBOX',
        thread: Array.isArray(rec.thread) ? rec.thread.filter((t) => typeof t === 'string') : [],
        at: rec.at,
        action: rec.action,
        wasUnread: Boolean(rec.wasUnread),
        confirmed: true,
      };
    }
  }
  const senderFeedback = {};
  for (const [id, rec] of Object.entries(raw.senderFeedback || {})) {
    if (typeof rec?.sender !== 'string' || !rec.sender || !Number.isFinite(rec.at) || !['more', 'less'].includes(rec.wish)) continue;
    senderFeedback[id] = {
      sender: rec.sender.toLowerCase(),
      sourceId: typeof rec.sourceId === 'string' ? rec.sourceId : '',
      folder: typeof rec.folder === 'string' ? rec.folder : 'INBOX',
      thread: Array.isArray(rec.thread) ? rec.thread.filter((entry) => typeof entry === 'string') : [],
      at: rec.at,
      wish: rec.wish,
    };
  }
  return { format: FORMAT, learnSince, newsletters, uncertainSenders, senderHandling, senderFeedback };
}

/**
 * @param {{ dataDir: string, now: () => number, privacy?: any }} options
 */
export async function openMailLearning({ dataDir, now, privacy = null }) {
  const file = new JsonFile(path.join(dataDir, 'modules', 'mail-learning.json'), { now });
  let state = normalize(await file.read());
  let writeQueue = Promise.resolve();

  const persist = () => {
    const snapshot = structuredClone(state);
    writeQueue = writeQueue.then(() => file.write(snapshot)).catch(() => {});
    return writeQueue;
  };

  function pruneOld(at = now()) {
    let changed = false;
    for (const key of ['newsletters', 'senderHandling', 'senderFeedback', 'uncertainSenders']) {
      const before = Object.keys(state[key]).length;
      const entries = Object.entries(state[key]).filter(([, rec]) => at - rec.at <= MAX_AGE_MS);
      if (entries.length > MAX_RECORDS) {
        entries.sort((a, b) => b[1].at - a[1].at);
        entries.length = MAX_RECORDS;
      }
      if (entries.length !== before) {
        state[key] = Object.fromEntries(entries);
        changed = true;
      }
    }
    return changed;
  }

  if (pruneOld()) void persist();

  /**
   * Record an L4 reading visit for a permitted newsletter mail item.
   * Pane opens, glancing, and the seen/read flag alone earn strictly zero.
   */
  function recordNewsletterVisit({ id, sender, sourceId, folder = 'INBOX', thread = [], body = '', report, at = now() }) {
    const senderKey = senderKeyOf(sender);
    if (!id || !senderKey || !sourceId) return { recorded: false, reason: 'invalid' };
    if (privacy) {
      if (typeof privacy.isSourceOpen === 'function' && !privacy.isSourceOpen(sourceId)) {
        return { recorded: false, reason: 'closed_source' };
      }
      if (typeof privacy.isPrivate === 'function' && privacy.isPrivate(id)) {
        return { recorded: false, reason: 'private_item' };
      }
      if (typeof privacy.causeOfMail === 'function' && privacy.causeOfMail({ id, sourceId, sender: senderKey, folder, thread })) {
        return { recorded: false, reason: 'private_mail' };
      }
    }

    const prev = state.newsletters[id];
    const visit = addVisit(prev?.visit, report, { kind: 'reading' });
    const judged = judgeVisit(visit, { kind: 'reading', body });
    if (judged !== 'read' && judged !== 'finished') {
      return { recorded: false, reason: 'below_threshold' };
    }

    const weights = algorithm().evidence;
    const weight = judged === 'finished' ? (weights.finished ?? 2) : (weights.read ?? 1.5);
    // Keep strongest signal per newsletter item
    if (prev && prev.weight > weight) {
      return { recorded: false, reason: 'stronger_recorded' };
    }
    state.newsletters[id] = {
      sender: senderKey,
      sourceId,
      folder,
      thread: Array.isArray(thread) ? thread.filter((t) => typeof t === 'string') : [],
      at: prev?.weight === weight ? prev.at : at,
      did: judged,
      weight,
      visit,
    };
    pruneOld(at);
    void persist();
    return { recorded: true, did: judged, weight };
  }

  /**
   * Compute L4 reading score for a newsletter sender (decayed 30d half-life, max 5/day, strongest per item).
   * Seen/read flag earns zero. Returns 0 when learning is off or no L4 reading exists.
   */
  function readingScoreOf(senderOrAuthor, { at = now(), learningOff = false, excludeId = '' } = {}) {
    if (learningOff) return 0;
    const key = senderKeyOf(senderOrAuthor);
    if (!key) return 0;
    const byDay = new Map();
    for (const [id, rec] of Object.entries(state.newsletters)) {
      if (id === excludeId || rec.sender !== key) continue;
      if (privacy) {
        if (rec.sourceId && typeof privacy.isSourceOpen === 'function' && !privacy.isSourceOpen(rec.sourceId)) continue;
        if (typeof privacy.isPrivate === 'function' && privacy.isPrivate(id)) continue;
        if (typeof privacy.causeOfMail === 'function' && privacy.causeOfMail({ id, sourceId: rec.sourceId, sender: rec.sender, folder: rec.folder, thread: rec.thread })) continue;
      }
      const day = calendarDay(rec.at);
      const list = byDay.get(day) || [];
      list.push(rec);
      byDay.set(day, list);
    }
    let total = 0;
    for (const dayEntries of byDay.values()) {
      const capped = [...dayEntries].sort((a, b) => b.weight - a.weight || b.at - a.at).slice(0, MAX_PER_DAY);
      for (const rec of capped) {
        const ageMs = Math.max(0, at - rec.at);
        const factor = 0.5 ** (ageMs / (HALF_LIFE_DAYS * DAY_MS));
        total += rec.weight * factor;
      }
    }
    return round2(total);
  }

  /**
   * Compact, anonymous read-ratio summary for a newsletter sender to pass to SORT_PROMPT.
   * Never includes names, addresses, IDs, or records from private / No AI items or accounts.
   * Returns null when learning is off or no permitted reading records exist.
   */
  function readRatioSummaryOf(senderOrAuthor, { at = now(), learningOff = false, excludeId = '' } = {}) {
    if (learningOff) return null;
    const key = senderKeyOf(senderOrAuthor);
    if (!key) return null;
    let read = 0;
    let finished = 0;
    let ratioSum = 0;
    let count = 0;
    for (const [id, rec] of Object.entries(state.newsletters)) {
      if (id === excludeId || rec.sender !== key) continue;
      if (at - rec.at > MAX_AGE_MS) continue;
      if (privacy) {
        if (rec.sourceId && typeof privacy.isSourceOpen === 'function' && !privacy.isSourceOpen(rec.sourceId)) continue;
        if (typeof privacy.isPrivate === 'function' && privacy.isPrivate(id)) continue;
        if (typeof privacy.causeOfMail === 'function' && privacy.causeOfMail({ id, sourceId: rec.sourceId, sender: rec.sender, folder: rec.folder, thread: rec.thread })) continue;
      }
      count += 1;
      if (rec.did === 'finished') finished += 1;
      else read += 1;
      const r = Number(rec.visit?.readRatio);
      ratioSum += Number.isFinite(r) ? Math.max(0, Math.min(1, r)) : (rec.did === 'finished' ? 1 : 0.6);
    }
    if (!count) return null;
    const avgRatio = round2(ratioSum / count);
    const level = finished >= 2 || avgRatio >= 0.75 ? 'high' : (finished >= 1 || read >= 2 || avgRatio >= 0.45 ? 'medium' : 'low');
    return { read, finished, avgRatio, level };
  }

  const canLearnSender = (id, rec) => !privacy || (
    (!privacy.isSourceOpen || privacy.isSourceOpen(rec.sourceId))
    && !privacy.isPrivate?.(id)
    && !privacy.causeOfMail?.({ id, ...rec })
  );

  function recordSenderFeedback(id, feedback) {
    if (!feedback) {
      if (!Object.hasOwn(state.senderFeedback, id)) return;
      delete state.senderFeedback[id];
    } else {
      const rec = { ...feedback, sender: effectiveSenderKey(feedback.sender) };
      if (!rec.sender || !rec.sourceId || !canLearnSender(id, rec)) return;
      state.senderFeedback[id] = rec;
      pruneOld(now());
    }
    void persist();
  }

  function senderFeedbackScoreOf(sender, { at = now(), excludeId = '' } = {}) {
    const key = effectiveSenderKey(sender);
    if (!key) return 0;
    const latest = Object.entries(state.senderFeedback)
      .filter(([id, rec]) => id !== excludeId && rec.sender === key && at - rec.at <= MAX_AGE_MS && canLearnSender(id, rec))
      .map(([, rec]) => rec).sort((a, b) => b.at - a.at);
    const byDay = new Map();
    const weights = algorithm().evidence;
    let total = 0;
    for (const rec of latest) {
      const day = calendarDay(rec.at);
      const count = byDay.get(day) || 0;
      if (count >= MAX_PER_DAY) continue;
      byDay.set(day, count + 1);
      const weight = rec.wish === 'more' ? weights.moreLikeThis : weights.lessLikeThis;
      total += weight * 0.5 ** (Math.max(0, at - rec.at) / (HALF_LIFE_DAYS * DAY_MS));
    }
    return round2(Math.max(-24, Math.min(24, total)));
  }

  /** Record an archive or delete handling event for a permitted mail item (IDs/sender/flags only, never text). */
  function recordSenderHandling({ id, sender, sourceId, folder = 'INBOX', thread = [], action, wasUnread = false, at = now() }) {
    const senderKey = effectiveSenderKey(sender);
    if (!id || !senderKey || !sourceId || (action !== 'archived' && action !== 'deleted')) return false;
    if (privacy) {
      if (typeof privacy.isSourceOpen === 'function' && !privacy.isSourceOpen(sourceId)) return false;
      if (typeof privacy.isPrivate === 'function' && privacy.isPrivate(id)) return false;
      if (typeof privacy.causeOfMail === 'function' && privacy.causeOfMail({ id, sourceId, sender: senderKey, folder, thread })) return false;
    }
    state.senderHandling[id] = {
      sender: senderKey,
      sourceId,
      folder,
      thread: Array.isArray(thread) ? thread.filter((t) => typeof t === 'string') : [],
      at,
      action,
      wasUnread: Boolean(wasUnread),
      confirmed: true,
    };
    pruneOld(at);
    void persist();
    return true;
  }

  function forgetSenderHandling(ids) {
    let changed = false;
    for (const id of ids) {
      if (Object.hasOwn(state.senderHandling, id)) {
        delete state.senderHandling[id];
        changed = true;
      }
    }
    if (changed) void persist();
  }

  /** Return permitted handling records for `senderOrAuthor`, newest first. */
  function senderHandlingOf(senderOrAuthor, { at = now(), learningOff = false, excludeId = '' } = {}) {
    if (learningOff) return [];
    const key = effectiveSenderKey(senderOrAuthor);
    if (!key) return [];
    const out = [];
    for (const [id, rec] of Object.entries(state.senderHandling)) {
      if (id === excludeId || rec.sender !== key || at - rec.at > MAX_AGE_MS) continue;
      if (privacy) {
        if (rec.sourceId && typeof privacy.isSourceOpen === 'function' && !privacy.isSourceOpen(rec.sourceId)) continue;
        if (typeof privacy.isPrivate === 'function' && privacy.isPrivate(id)) continue;
        if (typeof privacy.causeOfMail === 'function' && privacy.causeOfMail({ id, sourceId: rec.sourceId, sender: rec.sender, folder: rec.folder, thread: rec.thread })) continue;
      }
      out.push({ id, at: rec.at, action: rec.action, wasUnread: rec.wasUnread });
    }
    return out.sort((a, b) => b.at - a.at);
  }

  /** Purge newsletter reading and sender handling records for revoked/private items, rules, folders, threads or closed sources. */
  function purgePrivate({ itemIds = [], sourceIds = [] } = {}) {
    const itemSet = new Set(itemIds);
    const sourceSet = new Set(sourceIds);
    let purged = 0;
    for (const bucket of [state.newsletters, state.senderHandling, state.senderFeedback]) {
      for (const [id, rec] of Object.entries(bucket)) {
        const badItem = itemSet.has(id) || Boolean(privacy?.isPrivate?.(id));
        const badSource = Boolean(rec.sourceId) && (sourceSet.has(rec.sourceId) || Boolean(privacy?.isSourceOpen && !privacy.isSourceOpen(rec.sourceId)));
        const badMail = Boolean(privacy?.causeOfMail?.({ id, sourceId: rec.sourceId, sender: rec.sender, folder: rec.folder, thread: rec.thread }));
        if (badItem || badSource || badMail) {
          delete bucket[id];
          purged += 1;
        }
      }
    }
    if (purged > 0) void persist();
    return purged;
  }

  /**
   * Mark a sender as uncertain (e.g. after the 1-in-20 agent audit disagreed with local sorting).
   * Persisted across restarts so that sender always goes to the agent until cleared.
   */
  function markSenderUncertain(senderOrAuthor, { at = now(), reason = 'agent-disagreed' } = {}) {
    const key = effectiveSenderKey(senderOrAuthor);
    if (!key) return false;
    if (privacy?.causeOfMail?.({ id: '', sourceId: '', sender: key, folder: '', thread: [] })) return false;
    state.uncertainSenders[key] = { at, reason };
    pruneOld(at);
    void persist();
    return true;
  }

  function isSenderUncertain(senderOrAuthor, at = now()) {
    const key = effectiveSenderKey(senderOrAuthor);
    if (!key) return false;
    const rec = state.uncertainSenders[key];
    return Boolean(rec && at - rec.at <= MAX_AGE_MS);
  }

  /** Clear all newsletter reading and sender handling records (L1 Reset learning). */
  async function resetNewsletters() {
    if (!Object.keys(state.newsletters).length && !Object.keys(state.senderHandling).length && !Object.keys(state.senderFeedback).length) return;
    state.newsletters = {};
    state.senderHandling = {};
    state.senderFeedback = {};
    await persist();
  }

  return {
    getLearnSince: (source) => state.learnSince[source],
    async setLearnSince(source, at) {
      if (!source || !Number.isFinite(at)) return;
      state.learnSince = { ...state.learnSince, [source]: at };
      await persist();
    },
    async advanceLearnSince(sources, at) {
      if (!Number.isFinite(at)) return;
      let changed = false;
      const next = { ...state.learnSince };
      for (const source of sources) {
        if (!source) continue;
        if (at > (next[source] ?? 0)) {
          next[source] = at;
          changed = true;
        }
      }
      if (!changed) return;
      state.learnSince = next;
      await persist();
    },
    async dropLearnSince(source, knowsSender = (_key) => true) {
      let changed = false;
      if (Object.hasOwn(state.learnSince, source)) {
        const { [source]: _dropped, ...rest } = state.learnSince;
        state.learnSince = rest;
        changed = true;
      }
      if (purgePrivate({ sourceIds: [source] }) > 0) changed = true;
      // These have no account with them, so a sender that no other mailbox has mail from goes.
      for (const key of Object.keys(state.uncertainSenders)) if (!knowsSender(key)) {
        delete state.uncertainSenders[key];
        changed = true;
      }
      if (changed) await persist();
    },
    /** How much was learnt here, as one number. */
    usefulCount: () => countMailSignals([state.newsletters, state.senderHandling, state.senderFeedback]),
    recordNewsletterVisit,
    readingScoreOf,
    readRatioSummaryOf,
    hasReadNewsletter: (senderOrAuthor, opts = {}) => readingScoreOf(senderOrAuthor, opts) > 0,
    recordSenderHandling,
    recordSenderFeedback,
    senderFeedbackScoreOf,
    senderHandlingOf,
    forgetSenderHandling,
    markSenderUncertain,
    isSenderUncertain,
    purgePrivate,
    resetNewsletters,
    flush: () => writeQueue,
  };
}
