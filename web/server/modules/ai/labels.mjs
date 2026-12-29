import { itemRetry, retrySize } from './item-retry.mjs';
import { actionRequired } from './limits.mjs';
/**
 * Runtime manager for L5/L5b labels and priority.
 *
 * - Agent-first by default: when an approved agent is present, permitted items wait for the agent to read
 *   content (`listUnlabelled`) and assign labels and priority (`applyAgentLabels`).
 * - Fallback: when no agent is present, deterministic local rules (plus an optional local-only model) run as fallback.
 * - Private and "No AI" items NEVER enter `local_labels`, `label_priorities`, prompts, exports, sync, or agent reads.
 *   On the person's own screen (`doors.person` ONLY), they receive an ephemeral, deterministic LOCAL-ONLY label
 *   computed without AI via `localOnlyLabelOf(id, door)`.
 * - The person's explicit label rules (`label_rules`) always win over the agent and over fallback rules.
 * - Sensitive labels (health, money, family) are item-only: never fed into wider taste and never used to infer kinship.
 */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { clip } from '../../text.mjs';
import {
  buildLocalLabelPrompt,
  canLabelItem,
  classifyByRules,
  classifyPrivateLocalOnly,
  isAssignableLabel,
  isLabelPriority,
  isLocalLabel,
  isSensitiveLabel,
  LABEL_KINDS,
  LABEL_PRIORITIES,
  LOCAL_LABEL_SCHEMA,
  LOCAL_LABEL_SYSTEM_PROMPT,
  LOCAL_LABELS,
  matchLabelRule,
  MAX_LABEL_RULES,
  normaliseRuleValue,
  readLocalLabelAnswer,
  stripQuotedAndSignature,
} from './local-labels.mjs';

const MAX_ITEMS_OVERVIEW = 500;
const MAX_LOCAL_BATCH = 4;
const MAX_UNTAUGHT = 2000;
const MAX_AGENT_LIST = 50;
const MAX_AGENT_TEXT_CHARS = 1600;
const DEFAULT_AGENT_CONFIDENCE = 0.9;

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const round2 = (n) => Math.round(n * 100) / 100;

/** @param {import('./index.mjs').Desk} desk */
export function createLabels(desk) {
  const { store, now, data } = desk;
  data.labelPriorities ||= {};
  /** Ambiguous item IDs eligible for optional local-model resolution. Never persisted; purged on revoke. */
  const pending = new Set();

  const isPermitted = (id) => canLabelItem(desk.items.getItem(id), { privacy: store.privacy, door: desk.items });
  const isLabelsOff = () => Boolean(data.labelsOff);
  const hasAgent = () => Boolean(desk.agents?.list?.().some((agent) => agent.state === 'approved' && !agent.isMuted));
  const isAutoActive = () => !isLabelsOff() && !desk.learning.isLearningOff() && !desk.learning.isLearningPaused();
  const isFallbackActive = () => isAutoActive() && !hasAgent();
  const localRetries = new Map();
  const readyForLocal = (id) => !(localRetries.get(id)?.retryAt > now());
  const nextRetry = () => Math.min(...[...pending].map((id) => readyForLocal(id) ? Infinity : localRetries.get(id).retryAt));
  const hasPending = () => [...pending].some(readyForLocal) && isFallbackActive() && Boolean(desk.limits.localProvider()?.isLocal);
  const rulesList = () => Object.values(data.labelRules);

  function labelOf(id) {
    if (isLabelsOff()) return null;
    if (!isPermitted(id)) return null;
    const entry = data.labels[id];
    if (!entry) return null;
    if (desk.learning.isLearningOff() && entry.action !== 'person-rule') return null;
    return entry;
  }

  function priorityOf(id) {
    if (isLabelsOff()) return null;
    if (!isPermitted(id)) return null;
    const entry = data.labelPriorities[id];
    if (!entry || !isLabelPriority(entry.priority)) return null;
    return entry.priority;
  }

  /**
   * Ephemeral, deterministic LOCAL-ONLY label for a private or "No AI" item.
   * Strictly gated to `door.name === 'person'`, never uses AI, never writes to SQLite,
   * and never leaks into prompts, exports, sync payloads or agent reads.
   *
   * @param {string} id
   * @param {import('../../door.mjs').Door | undefined} door
   */
  function localOnlyLabelOf(id, door) {
    if (door?.name !== 'person') return null;
    if (isLabelsOff()) return null;
    if (isPermitted(id)) return null;
    const raw = desk.doors?.person?.getItem(id);
    if (!raw) return null;
    const feed = desk.learning.feedOf(raw);
    return classifyPrivateLocalOnly(raw, {
      accountLabel: raw.sourceLabel || '',
      feedTopic: feed?.topic || '',
      rules: rulesList(),
      allowRules: !desk.learning.isLearningOff(),
    });
  }

  /** Whether this item carries a sensitive label (health, money, family). */
  const isSensitive = (id) => {
    const entry = labelOf(id);
    return Boolean(entry && isSensitiveLabel(entry.label));
  };

  /**
   * Classify one permitted item locally (explicit rules always run; automatic rules run only as fallback without an agent).
   * Privacy gate runs first (fail closed).
   * @param {string} id
   * @param {{ allowAuto?: boolean, force?: boolean, onlyExplicit?: boolean }} [options]
   */
  function classifyItem(id, { allowAuto = isFallbackActive(), force = false, onlyExplicit = false } = {}) {
    const raw = desk.items.getItem(id);
    if (!canLabelItem(raw, { privacy: store.privacy, door: desk.items })) {
      delete data.labels[id];
      delete data.labelPriorities[id];
      pending.delete(id);
      return null;
    }
    if (isLabelsOff()) {
      pending.delete(id);
      return null;
    }

    const rules = rulesList();
    const explicit = matchLabelRule(raw, rules);
    if (explicit) {
      data.labels[id] = { label: explicit.label, confidence: 1, action: 'person-rule', at: now(), ruleId: explicit.ruleId };
      pending.delete(id);
      return data.labels[id];
    }
    if (onlyExplicit) return null;

    if (!allowAuto) {
      if (data.labels[id]?.action === 'person-rule') delete data.labels[id];
      pending.delete(id);
      return null;
    }

    // Never downgrade an agent-assigned label back to a local heuristic fallback.
    if (data.labels[id]?.action === 'agent') {
      pending.delete(id);
      return data.labels[id];
    }

    if (!force && data.untaught.includes(id)) return null;
    if (!force && data.labelsClearedAt > 0) {
      const seenAt = Math.max(raw.publishedAt || 0, raw.lastSeenAt || 0);
      if (seenAt <= data.labelsClearedAt) return null;
    }

    const feed = desk.learning.feedOf(raw);
    const result = classifyByRules(raw, { accountLabel: raw.sourceLabel || '', feedTopic: feed?.topic || '', rules });
    data.labels[id] = { label: result.label, confidence: result.confidence, action: 'rule', at: now() };
    if (result.ambiguous && result.label === 'unknown' && desk.limits.localCandidates().length > 0) pending.add(id);
    else pending.delete(id);
    return data.labels[id];
  }

  /** Classify visible permitted items that do not yet have a label (explicit rules always; fallback only without an agent). */
  function classifyVisible({ force = false } = {}) {
    if (isLabelsOff()) return;
    let changed = false;
    const allowAuto = isFallbackActive();
    for (const { id } of desk.items.listItems(desk.feeds)) {
      const existing = data.labels[id];
      if (!force && existing) {
        if (existing.action !== 'person-rule') {
          const explicit = classifyItem(id, { onlyExplicit: true });
          if (explicit) changed = true;
        }
        continue;
      }
      if (classifyItem(id, { allowAuto, force })) changed = true;
    }
    if (changed) desk.saved.saveSoon();
  }

  /** Called when new items arrive. Explicit rules always apply; fallback runs only when no agent is present. @param {string[]} ids */
  function onItemsAdded(ids) {
    if (isLabelsOff()) return;
    let changed = false;
    const auto = isAutoActive();
    const fallback = isFallbackActive();
    for (const id of ids) {
      if (!isPermitted(id)) continue;
      if (!auto) {
        const applied = classifyItem(id, { allowAuto: false, onlyExplicit: true });
        if (applied) {
          changed = true;
        } else if (desk.learning.isLearningOff() || desk.learning.isLearningPaused()) {
          data.untaught = [...data.untaught.filter((one) => one !== id), id].slice(-MAX_UNTAUGHT);
          changed = true;
        }
      } else if (fallback) {
        if (classifyItem(id, { allowAuto: true, force: true })) changed = true;
      } else if (classifyItem(id, { allowAuto: false, onlyExplicit: true })) {
        changed = true;
      }
    }
    if (changed) desk.saved.saveSoon();
  }

  /**
   * Optionally ask a LOCAL model already configured by the person to resolve ambiguous items during fallback.
   * Never calls a cloud model.
   */
  async function resolveAmbiguous() {
    if (!isFallbackActive() || !pending.size) return false;
    const localAi = desk.limits.localProvider();
    if (!localAi || !localAi.isLocal) return false;

    const batch = [];
    const first = [...pending].find(readyForLocal);
    const width = (id) => retrySize(localRetries.get(id), MAX_LOCAL_BATCH);
    const maxItems = width(first);
    for (const id of pending) {
      if (!readyForLocal(id) || width(id) !== maxItems) continue;
      if (batch.length >= maxItems) break;
      pending.delete(id);
      const existing = data.labels[id];
      if (!existing || existing.action !== 'rule' || existing.label !== 'unknown') continue;
      if (!isPermitted(id)) {
        delete data.labels[id];
        delete data.labelPriorities[id];
        continue;
      }
      const raw = desk.items.getItem(id);
      if (!raw) continue;
      batch.push({
        id,
        kind: raw.kind || 'reading',
        account: raw.sourceLabel || '',
        subject: raw.title || '',
        text: stripQuotedAndSignature(raw.body || raw.excerpt || ''),
      });
    }
    if (!batch.length) return false;

    function retryMissing(missing, held = false) {
      for (const { id } of missing) {
        if (!isPermitted(id)) continue;
        const next = held ? { ...localRetries.get(id), retryAt: now() } : itemRetry(localRetries.get(id), missing.length, now());
        if (Number.isFinite(next.retryAt)) {
          localRetries.set(id, next);
          pending.add(id);
        } else localRetries.delete(id);
      }
    }
    const startedAt = now();
    try {
      const { text } = await desk.ask('localLabels', {
        ids: batch.map(({ id }) => id),
        systemPrompt: LOCAL_LABEL_SYSTEM_PROMPT,
        prompt: buildLocalLabelPrompt(batch),
        schema: LOCAL_LABEL_SCHEMA,
      });
      // Re-check all gates after the async call in case revocation, Off, or Clear/Reset happened in between.
      if (isLabelsOff() || desk.learning.isLearningOff() || startedAt <= data.labelsClearedAt) return false;
      const answers = readLocalLabelAnswer(text, batch.length);
      retryMissing(batch.filter((_, index) => !answers[index]));
      let updated = false;
      batch.forEach(({ id }, index) => {
        const answer = answers[index];
        if (!answer) return;
        localRetries.delete(id);
        if (!isPermitted(id)) {
          delete data.labels[id];
          delete data.labelPriorities[id];
          return;
        }
        if (['person-rule', 'agent'].includes(data.labels[id]?.action)) return;
        data.labels[id] = { label: answer.label, confidence: answer.confidence, action: 'local-model', at: now() };
        updated = true;
      });
      if (updated) {
        await desk.saved.save();
        store.touch();
      }
      return updated;
    } catch (err) {
      if (!['withdrawn', 'stopped'].includes(err?.kind)) retryMissing(batch, err?.kind === 'limit' || actionRequired(err));
      return false;
    }
  }

  /**
   * Return permitted items waiting for the person's agent to label and prioritise.
   * Strictly reads through `desk.items` (`doors.agents`) and `canLabelItem`: private and No-AI items never appear.
   * Explicit person-rule items and already agent-labelled items are excluded.
   *
   * @param {{ kind?: string, limit?: number, includeFallback?: boolean }} [options]
   */
  function listUnlabelled({ kind, limit = 20, includeFallback = true } = {}) {
    if (kind !== undefined && !LABEL_KINDS.includes(kind)) {
      throw new CounterphaseError(`Choose one of: ${LABEL_KINDS.join(', ')}.`, 'invalid_request');
    }
    const max = Number.isInteger(limit) ? Math.min(MAX_AGENT_LIST, Math.max(1, limit)) : 20;
    if (isLabelsOff()) return { labelsOff: true, total: 0, items: [] };

    const rules = rulesList();
    const unlabelled = [];
    const fallbackOnly = [];

    for (const listed of desk.items.listItems(desk.feeds)) {
      const raw = desk.items.getItem(listed.id);
      if (!canLabelItem(raw, { privacy: store.privacy, door: desk.items })) continue;
      const itemKind = raw.kind || 'reading';
      if (kind !== undefined && itemKind !== kind) continue;
      if (matchLabelRule(raw, rules)) continue;
      const existing = data.labels[raw.id];
      if (existing?.action === 'person-rule' || existing?.action === 'agent') continue;

      const isFallback = Boolean(existing && (existing.action === 'rule' || existing.action === 'local-model'));
      if (isFallback && !includeFallback) continue;

      const prio = priorityOf(raw.id);
      const record = {
        id: raw.id,
        kind: itemKind,
        source: raw.sourceLabel || '',
        ...(raw.author && raw.author !== raw.sourceLabel ? { author: raw.author } : {}),
        title: raw.title || '',
        ...(Number.isFinite(raw.publishedAt) ? { published: new Date(raw.publishedAt).toISOString() } : {}),
        ...(raw.folder ? { folder: raw.folder } : {}),
        text: clip(stripQuotedAndSignature(raw.body || raw.excerpt || '').replace(/https?:\/\/\S+/gi, '').trim(), MAX_AGENT_TEXT_CHARS),
        ...(prio ? { priority: prio } : {}),
        ...(isFallback ? { hasFallback: true } : {}),
        _publishedAt: raw.publishedAt || 0,
      };
      if (isFallback) fallbackOnly.push(record);
      else unlabelled.push(record);
    }

    const byMailThenNewest = (a, b) => Number(b.kind === 'mail') - Number(a.kind === 'mail') || b._publishedAt - a._publishedAt || (a.id < b.id ? -1 : 1);
    unlabelled.sort(byMailThenNewest);
    fallbackOnly.sort(byMailThenNewest);

    const all = [...unlabelled, ...fallbackOnly];
    const items = all.slice(0, max).map(({ _publishedAt: _ts, ...one }) => one);
    return { labelsOff: false, total: all.length, items };
  }

  /**
   * Apply labels and/or priority chosen by the person's agent.
   * - Fail-closed privacy gate: private, No-AI, unsupported or missing items report `not_found`.
   * - Explicit person label rules always win: agent cannot overwrite a label matched by a person rule
   *   (priority may still be stored for that permitted item).
   *
   * @param {Array<{ id: string, label?: string, priority?: string, confidence?: number }>} entries
   */
  function applyAgentLabels(entries) {
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > MAX_AGENT_LIST) {
      throw new CounterphaseError(`Send between 1 and ${MAX_AGENT_LIST} items to label.`, 'invalid_request');
    }
    for (const entry of entries) {
      if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id.trim() || entry.id.length > 100) {
        throw new CounterphaseError('Each entry needs an item id.', 'invalid_request');
      }
      if (entry.label === undefined && entry.priority === undefined) {
        throw new CounterphaseError('Give a label, a priority, or both for each item.', 'invalid_request');
      }
      if (entry.label !== undefined && !isLocalLabel(entry.label)) {
        throw new CounterphaseError(`Choose a label from: ${LOCAL_LABELS.join(', ')}.`, 'invalid_request');
      }
      if (entry.priority !== undefined && !isLabelPriority(entry.priority)) {
        throw new CounterphaseError(`Choose a priority from: ${LABEL_PRIORITIES.join(', ')}.`, 'invalid_request');
      }
      if (entry.confidence !== undefined && (typeof entry.confidence !== 'number' || !Number.isFinite(entry.confidence) || entry.confidence < 0 || entry.confidence > 1)) {
        throw new CounterphaseError('Confidence must be a number between 0 and 1.', 'invalid_request');
      }
    }

    if (isLabelsOff()) {
      return {
        labelsOff: true,
        applied: 0,
        keptByRule: 0,
        notFound: 0,
        results: entries.map(({ id }) => ({ id, status: 'labels_off' })),
      };
    }

    const rules = rulesList();
    let applied = 0;
    let keptByRule = 0;
    let notFound = 0;
    let changed = false;
    const results = [];

    for (const { id, label, priority, confidence } of entries) {
      const raw = desk.items.getItem(id);
      if (!canLabelItem(raw, { privacy: store.privacy, door: desk.items })) {
        notFound += 1;
        results.push({ id, status: 'not_found' });
        continue;
      }

      const explicit = matchLabelRule(raw, rules);
      if (explicit) {
        data.labels[id] = { label: explicit.label, confidence: 1, action: 'person-rule', at: now(), ruleId: explicit.ruleId };
        pending.delete(id);
        changed = true;
        if (priority !== undefined) {
          data.labelPriorities[id] = { priority, action: 'agent', at: now() };
        }
        keptByRule += 1;
        results.push({
          id,
          status: 'kept_by_rule',
          ...(priority !== undefined ? { priority } : {}),
        });
        continue;
      }

      if (label !== undefined) {
        const conf = confidence !== undefined ? round2(confidence) : (label === 'unknown' ? 0 : DEFAULT_AGENT_CONFIDENCE);
        data.labels[id] = { label, confidence: conf, action: 'agent', at: now() };
        pending.delete(id);
        changed = true;
      }
      if (priority !== undefined) {
        data.labelPriorities[id] = { priority, action: 'agent', at: now() };
        changed = true;
      }
      applied += 1;
      results.push({
        id,
        status: 'applied',
        ...(label !== undefined ? { label } : {}),
        ...(priority !== undefined ? { priority } : {}),
      });
    }

    if (changed) desk.learning.relearn();
    return { labelsOff: false, applied, keptByRule, notFound, results };
  }

  /** Purge labels, priorities and pending work for any item that became private, No AI, or removed. */
  function purgeRevoked() {
    let removed = false;
    for (const id of [...pending]) {
      if (!isPermitted(id)) pending.delete(id);
    }
    for (const id of Object.keys(data.labels)) {
      if (!isPermitted(id)) {
        delete data.labels[id];
        removed = true;
      }
    }
    for (const id of Object.keys(data.labelPriorities)) {
      if (!isPermitted(id)) {
        delete data.labelPriorities[id];
        removed = true;
      }
    }
    return removed;
  }

  /** Clear all stored labels and agent priorities while keeping the person's own explicit label rules. */
  function clearAll() {
    data.labels = {};
    data.labelPriorities = {};
    pending.clear();
    data.labelsClearedAt = now();
    store.markDeleted('learning', 'labels');
    void store.eraseLearnt(['labels']);
  }

  function onLearningOff() {
    pending.clear();
  }

  function setOff(off) {
    data.labelsOff = Boolean(off);
    if (data.labelsOff) pending.clear();
  }

  /** Add or update a person-only explicit label rule (sender or domain -> fixed label). Always wins over agent labels. */
  function addRule({ matchType, value: rawValue, label }) {
    if (!isAssignableLabel(label)) throw new CounterphaseError('Choose work, family, money or health.', 'invalid_request');
    const value = normaliseRuleValue(matchType, rawValue);
    const existing = rulesList().find((rule) => rule.matchType === matchType && rule.value === value);
    let rule;
    if (existing) {
      rule = { ...existing, label, createdAt: now() };
      data.labelRules[rule.id] = rule;
    } else {
      if (Object.keys(data.labelRules).length >= MAX_LABEL_RULES) {
        throw new CounterphaseError(`You can add up to ${MAX_LABEL_RULES} label rules. Remove one first.`, 'invalid_request');
      }
      const id = `lr-${crypto.randomBytes(6).toString('hex')}`;
      rule = { id, matchType, value, label, createdAt: now() };
      data.labelRules[id] = rule;
    }
    // Apply this explicit rule immediately to permitted items when labels are on (overriding agent/fallback labels).
    if (!isLabelsOff()) {
      for (const { id } of desk.items.listItems(desk.feeds)) {
        const raw = desk.items.getItem(id);
        if (!canLabelItem(raw, { privacy: store.privacy, door: desk.items })) continue;
        if (matchLabelRule(raw, [rule])) classifyItem(id, { onlyExplicit: true });
      }
    }
    return rule;
  }

  function removeRule(id) {
    if (typeof id !== 'string' || !data.labelRules[id]) {
      throw new CounterphaseError('That label rule wasn’t found.', 'conflict');
    }
    delete data.labelRules[id];
    const fallback = isFallbackActive();
    for (const [itemId, entry] of Object.entries(data.labels)) {
      if (entry.ruleId !== id) continue;
      delete data.labels[itemId];
      if (!isLabelsOff() && isPermitted(itemId)) {
        classifyItem(itemId, { allowAuto: fallback, force: fallback });
      }
    }
  }

  function activeEntries() {
    purgeRevoked();
    const out = [];
    for (const [id] of Object.entries(data.labels)) {
      const visible = labelOf(id);
      if (visible) {
        const priority = priorityOf(id);
        out.push({ id, ...visible, ...(priority ? { priority } : {}) });
      }
    }
    out.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
    return out;
  }

  function countOf(entries) {
    const counts = Object.fromEntries(LOCAL_LABELS.map((name) => [name, 0]));
    for (const { label } of entries) if (Object.hasOwn(counts, label)) counts[label] += 1;
    return counts;
  }

  function localModelInfo() {
    const [first] = desk.limits.localCandidates();
    return { hasLocalModel: Boolean(first), localModelLabel: first ? first.label : null };
  }

  /** Full person-only overview for Settings → Your algorithm & you. Never returns item text. */
  function overview() {
    const entries = activeEntries();
    const { hasLocalModel, localModelLabel } = localModelInfo();
    return {
      off: isLabelsOff(),
      mode: hasAgent() ? 'agent' : 'local-fallback',
      learningOff: desk.learning.isLearningOff(),
      paused: desk.learning.isLearningPaused() ? { until: data.learningPause.until } : null,
      hasLocalModel,
      localModelLabel,
      counts: countOf(entries),
      total: entries.length,
      rules: rulesList().sort((a, b) => b.createdAt - a.createdAt),
      items: entries.slice(0, MAX_ITEMS_OVERVIEW),
    };
  }

  /** Compact summary included in status ONLY for the person's door, never for agents. */
  function statusSummary() {
    const entries = activeEntries();
    const { hasLocalModel, localModelLabel } = localModelInfo();
    return {
      off: isLabelsOff(),
      mode: hasAgent() ? 'agent' : 'local-fallback',
      counts: countOf(entries),
      total: entries.length,
      rulesCount: Object.keys(data.labelRules).length,
      hasLocalModel,
      ...(localModelLabel ? { localModelLabel } : {}),
    };
  }

  return {
    isPermitted,
    isLabelsOff,
    hasAgent,
    hasPending,
    labelOf,
    priorityOf,
    localOnlyLabelOf,
    isSensitive,
    classifyItem,
    classifyVisible,
    onItemsAdded,
    resolveAmbiguous, nextRetry,
    listUnlabelled,
    applyAgentLabels,
    purgeRevoked,
    clearAll,
    onLearningOff,
    setOff,
    addRule,
    removeRule,
    overview,
    statusSummary,
  };
}
