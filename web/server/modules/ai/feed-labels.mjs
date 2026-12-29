/**
 * Labels for learning: what each sorted Feed item is about (one interest, one to three subjects and the kind of story),
 * for every item that was sorted without them. The lean first-backlog request and decision-only sorters (Jev, GLiNER)
 * give a rank only, so without this pass learning could not tell "phones: rumours" from "phones: deals".
 *
 * - Behind everything else: it runs only when Feed and Mail sorting have nothing waiting, the first Brief is written and
 *   no edition is being written, and it leaves part of the day's requests for what arrives later.
 * - Items the person acted on first, then the upper tiers, then the rest, newest first within each.
 * - Public Feed items only, through the agents' door. Never mail, notes or anything private.
 * - It asks the sorting model when that model can write (Haiku, Luna, a local model); with a decision-only sorter the
 *   job falls back to the Intelligence model, see resolveChoiceFor in limits.mjs.
 * Status: `sortingJobs.labels` in docs/SORTING-STATUS.md.
 */
import { isItemOpenForAgent } from './agent-first.mjs';
import { itemRetry, retrySize } from './item-retry.mjs';
import { usesLanes } from './lanes.mjs';
import { actionRequired, SENT_KINDS } from './limits.mjs';
import { feedResultIsCurrent } from './order.mjs';
import { estimateTokens, LOCAL_INPUT_TOKENS, packBatch, REQUEST_INPUT_TOKENS } from './pack.mjs';
import { buildLabelPrompt, itemText, LABEL_ANSWER_SCHEMA, LABEL_SYSTEM_PROMPT, LABEL_TEXT_CHARS, labelAnswerTokens, readLabels } from './prompt.mjs';
import { feedLowBelow } from './selectivity.mjs';

const HOUR_MS = 3_600_000;
/** The same window as Feed sorting (calls.mjs). */
const WINDOW_MS = 14 * 24 * HOUR_MS;
/** Items per labelling request to a subscription CLI or cloud model. Short texts, so twice a sorting request. */
export const LABEL_ITEMS = 20;
/** Items per request to a model on this computer, within its context. */
export const LOCAL_LABEL_ITEMS = 8;
/** An item whose labelling failed this many times is left without labels. */
export const LABEL_MAX_TRIES = 2;

/**
 * Requests of today's subscription total that the pass always leaves for sorting new arrivals and the scheduled
 * editions: a tenth of the total, at least the editions' own reserve of 6.
 * @param {number | null} limit
 */
export const labelHeadroomOf = (limit) => (typeof limit === 'number' ? Math.max(6, Math.ceil(limit / 10)) : 0);

/** A sorted Feed result that came without labels, and whose labelling has not been given up. */
export function needsLabels(result) {
  return Boolean(result && result.state === 'ok' && (result.lean || result.decisionOnly) && !result.labelledAt
    && (Number.isFinite(result.labelRetry?.retryAt) || (result.labelTries || 0) < LABEL_MAX_TRIES));
}

/** A sorted Feed result whose labels are known: from a full sorting answer or from this pass. */
export const hasLabels = (result) => Boolean(result && result.state === 'ok' && (result.labelledAt || (!result.lean && !result.decisionOnly)));

/** @param {import('./index.mjs').Desk} desk */
export function createFeedLabels(desk) {
  const { store, now, data, abort } = desk;
  let inFlight = 0;

  /** The last refusal of the allowance, for the status: `{ reason, until }`. */
  let refusal = null;

  /** Every sorted public Feed item of the window, with what decides its turn. */
  function sortedItems() {
    const at = now();
    const cutoff = at - WINDOW_MS;
    const lowBelow = feedLowBelow(desk.selectivity?.('feed'));
    const list = [];
    for (const { id, kind, isHere, status, at: came } of desk.items.listAll().values()) {
      if (!isHere || status !== 'active' || came < cutoff || !SENT_KINDS.includes(kind)) continue;
      const result = data.results[id];
      if (result?.state !== 'ok') continue;
      if (desk.items.storyLead && desk.items.storyLead(id) !== id) continue;
      const raw = desk.items.getItem(id);
      if (!isItemOpenForAgent(raw, { door: desk.items, store }) || !feedResultIsCurrent(raw, result)) continue;
      // Health, money and family labels stay on the item: learning never takes their topic.
      if (desk.labels?.isSensitive?.(id)) continue;
      const turn = data.signals?.[id] && data.signals[id].did !== 'exposed' ? 0 : Number.isInteger(result.score) && result.score >= lowBelow ? 1 : 2;
      list.push({ id, at: came, turn, result });
    }
    return list;
  }

  /** What waits for labels, in its turn: acted on, upper tiers, the rest; newest first within each. */
  function waiting({ ready = false } = {}) {
    return sortedItems()
      .filter(({ result }) => needsLabels(result) && (!ready || !(result.labelRetry?.retryAt > now())))
      .sort((a, b) => a.turn - b.turn || b.at - a.at || a.id.localeCompare(b.id));
  }

  /** Real counts over the window. `total` is every sorted item, `labelled` those whose labels are known. */
  function counts() {
    let total = 0;
    let labelled = 0;
    let pending = 0;
    let failed = 0;
    for (const { result } of sortedItems()) {
      total += 1;
      if (hasLabels(result)) labelled += 1;
      else if (needsLabels(result)) pending += 1;
      else failed += 1;
    }
    return { total, labelled, pending, failed };
  }

  const provider = () => desk.limits.provider('feedLabels');

  /**
   * Why the pass waits now, or null when it may send. `{ state, reason, resumesAt? }` in the words of the contract.
   * @param {{ pending: number }} [known]
   */
  function blocker({ pending } = { pending: waiting().length }) {
    const ai = provider();
    if (data.mode !== 'background') return { state: 'off', reason: data.mode === 'open' ? 'open_only' : 'ai_off' };
    if (desk.config.isSettingUp) return { state: 'off', reason: 'setting_up' };
    if (desk.learning.isLearningOff()) return { state: 'off', reason: 'learning_off' };
    if (!ai) return { state: 'off', reason: 'no_model' };
    // A decision-only model gives a rank and nothing else.
    if (!ai.supported || ai.decision) return { state: 'off', reason: 'unsupported' };
    if (!pending) return null;
    if (desk.learning.isLearningPaused()) return { state: 'held', reason: 'learning_paused', resumesAt: data.learningPause?.until ?? null };
    if (desk.waiting > 0 || desk.catchUp?.hasWork?.() || desk.calls?.isSent?.()) return { state: 'held', reason: 'sorting_first' };
    const mail = desk.mailSortingJob?.();
    if (mail && (mail.pending > 0 || mail.state === 'working' || mail.state === 'queued')) return { state: 'held', reason: 'sorting_first' };
    if (desk.briefBusy?.()) return { state: 'held', reason: 'brief_first' };
    const pause = desk.limits.blockedBy(ai, { job: 'feedLabels' });
    if (pause) return { state: pause.until === null ? 'failed' : 'held', reason: pause.reason || 'other', message: pause.message, resumesAt: pause.until ?? null };
    const spare = desk.allowance?.spare?.(ai) ?? Infinity;
    const limit = desk.allowance ? desk.allowance.limit(ai) : null;
    const pool = desk.allowance?.poolOf(ai, { job: 'feedLabels', role: 'sorting', origin: 'automatic' }) || 'subscription';
    // `kept`: the pass stops while part of the day's total is still kept back for sorting and editions; `daily`: the total is used.
    const spent = () => typeof limit === 'number' && desk.allowance.usedToday() >= limit;
    if (pool === 'subscription' && spare <= labelHeadroomOf(limit)) {
      const midnight = new Date(now()).setHours(24, 0, 0, 0);
      const isDaily = typeof limit === 'number' && desk.allowance.usedToday() >= limit - labelHeadroomOf(limit);
      return isDaily ? { state: 'limit', reason: spent() ? 'daily' : 'kept', resetsAt: midnight } : { state: 'held', reason: 'pace', resumesAt: desk.allowance.resumesAt?.(ai) ?? refusal?.until ?? null };
    }
    if (refusal && refusal.until > now()) {
      if (refusal.reason !== 'daily') return { state: 'held', reason: refusal.reason, resumesAt: refusal.until };
      return { state: 'limit', reason: pool === 'subscription' && !spent() ? 'kept' : 'daily', resetsAt: refusal.until };
    }
    return null;
  }

  /** The items of one request, within its item and token bounds. */
  const batchSize = (ai) => ai.isLocal || ai.staysLocal ? LOCAL_LABEL_ITEMS : LABEL_ITEMS;

  function pack(list, ai, known, names, maxItems = batchSize(ai)) {
    const maxInputTokens = ai.isLocal || ai.staysLocal ? LOCAL_INPUT_TOKENS : REQUEST_INPUT_TOKENS;
    const serialise = (batch) => `${LABEL_SYSTEM_PROMPT}\n${JSON.stringify(LABEL_ANSWER_SCHEMA)}\n${buildLabelPrompt(batch, known, names)}`;
    return packBatch(list, serialise, { maxItems, maxInputTokens });
  }

  function toLabelItem(id) {
    const raw = desk.items.getItem(id);
    const result = data.results[id];
    return {
      id,
      kind: raw.kind || 'reading',
      source: desk.learning.feedOf(raw)?.title || raw.sourceLabel || '',
      title: raw.title,
      text: itemText(raw, LABEL_TEXT_CHARS),
      contentHash: result.contentHash,
      revision: result.revision,
    };
  }

  /** One request. Returns how many items got labels; throws nothing. */
  async function label(ai, batch, known, names) {
    const at = now();
    function currentOf({ id, revision, contentHash }) {
      const current = data.results[id];
      const raw = desk.items.getItem(id);
      return current?.revision === revision && current.contentHash === contentHash && isItemOpenForAgent(raw, { door: desk.items, store }) ? current : null;
    }
    function retryMissing(missing) {
      for (const item of missing) {
        const current = currentOf(item);
        if (!current) continue;
        const labelRetry = itemRetry(current.labelRetry, missing.length, now());
        data.results[item.id] = { ...current, labelTries: labelRetry.failedTries, labelRetry };
      }
    }
    let release = () => {};
    inFlight += 1;
    store.touch();
    try {
      if (usesLanes(ai)) release = await desk.lanes.acquire(ai, 'read', abort.signal);
      const { text } = await desk.send('feedLabels', ai, {
        ids: batch.map(({ id }) => id),
        systemPrompt: LABEL_SYSTEM_PROMPT,
        prompt: buildLabelPrompt(batch, known, names),
        schema: LABEL_ANSWER_SCHEMA,
        maxAnswerTokens: labelAnswerTokens(batch.length),
        origin: 'automatic',
      });
      const answers = readLabels(text, batch, known.interests);
      let labelled = 0;
      answers.forEach((answer, index) => {
        const { id } = batch[index];
        const current = currentOf(batch[index]);
        if (!answer || !current) return;
        const next = { ...current, ...answer, labelledAt: at };
        delete next.labelTries;
        delete next.labelRetry;
        data.results[id] = next;
        desk.learning.addFound(id);
        labelled += 1;
      });
      if (labelled) desk.learning.relearn();
      refusal = null;
      retryMissing(batch.filter((_, index) => !answers[index]));
      return labelled;
    } catch (err) {
      if (err?.daily) {
        refusal = { reason: err.reason === 'pace' ? 'pace' : 'daily', until: err.until ?? new Date(now()).setHours(24, 0, 0, 0) };
      } else if (!['limit', 'withdrawn', 'stopped'].includes(err?.kind) && !actionRequired(err)) {
        retryMissing(batch);
      }
      return 0;
    } finally {
      release();
      inFlight -= 1;
      desk.saved.saveSoon();
      store.touch();
    }
  }

  /**
   * Sends what one turn of the worker allows: one request per free lane of the sorting model. Returns whether any item
   * got labels, so the worker looks at sorting again before the next turn.
   */
  async function runOnce() {
    const list = waiting();
    if (blocker({ pending: list.length })) return false;
    const ai = provider();
    const known = { interests: desk.calls.reader({ includeGoals: false, includeHabits: false, includeSourceTopics: false }).interests };
    let rest = waiting({ ready: true }).map(({ id }) => toLabelItem(id));
    // Never more at once than the requests above the part kept for sorting and editions.
    const limit = desk.allowance ? desk.allowance.limit(ai) : null;
    const pool = desk.allowance?.poolOf(ai, { job: 'feedLabels', role: 'sorting', origin: 'automatic' }) || 'subscription';
    const above = pool === 'subscription' && typeof limit === 'number' ? (desk.allowance.spare?.(ai) ?? Infinity) - labelHeadroomOf(limit) : Infinity;
    const lanes = Math.max(1, Math.min(usesLanes(ai) ? desk.lanes.capacity(ai) : 1, above));
    const batches = [];
    for (let lane = 0; lane < lanes && rest.length; lane += 1) {
      const names = ai.isLocal && !desk.learning.isLearningOff() ? desk.taste.namesFor(rest.slice(0, LOCAL_LABEL_ITEMS)) : [];
      const width = ({ id }) => retrySize(data.results[id].labelRetry, batchSize(ai));
      const maxItems = width(rest[0]);
      const { batch, oversize } = pack(rest.filter((item) => width(item) === maxItems), ai, known, names, maxItems);
      // An item too long to send alone is left without labels.
      for (const { id } of oversize) data.results[id] = { ...data.results[id], labelTries: LABEL_MAX_TRIES, labelRetry: null };
      if (!batch.length) break;
      batches.push({ batch, names });
      const taken = new Set([...batch, ...oversize].map(({ id }) => id));
      rest = rest.filter(({ id }) => !taken.has(id));
    }
    if (!batches.length) return false;
    const done = await Promise.all(batches.map(({ batch, names }) => label(ai, batch, known, names)));
    return done.some((n) => n > 0);
  }

  /** The labelling job for the person's snapshot. See docs/SORTING-STATUS.md. */
  function job() {
    const { total, labelled, pending, failed } = counts();
    const ai = provider();
    const base = { labelled, total, pending, failed, model: ai?.supported && !ai.decision ? ai.label : null };
    const why = blocker({ pending });
    if (why) return { ...base, ...why };
    if (inFlight) return { ...base, state: 'working' };
    if (!pending) return { ...base, state: 'done' };
    const due = nextRetry();
    if (!waiting({ ready: true }).length && Number.isFinite(due)) return { ...base, state: 'held', reason: 'retry', resumesAt: due };
    return { ...base, state: 'queued' };
  }

  /** For a measurement: how many requests, and how large, the waiting items would take with this model. */
  function estimate(ai = provider()) {
    const known = { interests: desk.calls.reader({ includeGoals: false, includeHabits: false, includeSourceTopics: false }).interests };
    let rest = waiting().map(({ id }) => toLabelItem(id));
    let requests = 0;
    let inputTokens = 0;
    let answerTokens = 0;
    while (rest.length) {
      const { batch, oversize } = pack(rest, ai, known, []);
      if (!batch.length) break;
      requests += 1;
      inputTokens += estimateTokens(`${LABEL_SYSTEM_PROMPT}\n${buildLabelPrompt(batch, known)}`);
      answerTokens += labelAnswerTokens(batch.length);
      const taken = new Set([...batch, ...oversize].map(({ id }) => id));
      rest = rest.filter(({ id }) => !taken.has(id));
    }
    return { items: waiting().length, requests, inputTokens, answerTokens };
  }

  const nextRetry = () => Math.min(...waiting().map(({ result }) => result.labelRetry?.retryAt > now() ? result.labelRetry.retryAt : Infinity));
  function retry() {
    refusal = null;
    for (const { result } of waiting()) if (Number.isFinite(result.labelRetry?.retryAt)) result.labelRetry.retryAt = now();
  }
  return { runOnce, job, waiting, estimate, nextRetry, retry, isWorking: () => inFlight > 0 };
}
