/**
 * One way to read token and cost usage no matter which provider reported it.
 *
 * Every provider says something different, and some of their fields already include what others report separately.
 * This module turns each into one canonical object, without ever counting the same tokens twice.
 */

/** True only for a finite non-negative integer token count. */
const isCount = (value) => Number.isInteger(value) && value >= 0;
/** True only for a finite non-negative cost. */
const isCost = (value) => Number.isFinite(value) && value >= 0;
/** True only for a non-empty model name. */
const isText = (value) => typeof value === 'string' && value.length > 0;
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const CHAT_PROVIDERS = new Set(['openai', 'openrouter', 'custom', 'lmstudio', 'llamacpp', 'codex']);

const firstCount = (...values) => values.find(isCount);

function canonical({ input, output, total, cost, model }) {
  const both = input !== undefined && output !== undefined;
  const anyKnown = input !== undefined || output !== undefined || total !== undefined;
  const result = {
    reported: both || total !== undefined,
    partial: anyKnown && !both,
  };
  if (input !== undefined) result.inputTokens = input;
  if (output !== undefined) result.outputTokens = output;
  if (total !== undefined) result.totalTokens = total;
  if (both) result.tokens = /** @type {[number, number]} */ ([input, output]);
  if (cost !== undefined) result.cost = cost;
  if (model !== undefined) result.model = model;
  return result;
}

/**
 * @param {string} provider   `anthropic`, `claude`, `openai`, `openrouter`, `custom`, `lmstudio`, `codex`, `google`, or `ollama`
 * @param {unknown} raw       A provider response, or just its usage object, or nothing at all.
 * @returns {{
 *   reported: boolean,
 *   partial: boolean,
 *   inputTokens?: number,
 *   outputTokens?: number,
 *   totalTokens?: number,
 *   tokens?: [number, number],
 *   cost?: number,
 *   model?: string,
 * }}
 */
export function normalizeUsage(provider, raw) {
  const doc = isRecord(raw) ? raw : {};
  let input;
  let output;
  let total;
  let cost;
  let model;

  if (provider === 'anthropic' || provider === 'claude') {
    const usage = isRecord(doc.usage) ? doc.usage : null;
    const src = usage && (isCount(usage.input_tokens) || isCount(usage.output_tokens)) ? usage : doc;
    if (isCount(src.input_tokens)) {
      input = src.input_tokens;
      for (const key of ['cache_creation_input_tokens', 'cache_read_input_tokens']) {
        if (isCount(src[key])) input += src[key];
      }
    }
    if (isCount(src.output_tokens)) output = src.output_tokens;
    if (input !== undefined && output !== undefined) {
      total = input + output;
      if (isCount(src.total_tokens) && src.total_tokens >= total) total = src.total_tokens;
    } else if (isCount(src.total_tokens)) {
      total = src.total_tokens;
    }
    model = isText(doc.model) ? doc.model : undefined;
  } else if (CHAT_PROVIDERS.has(provider)) {
    const usage = isRecord(doc.usage) ? doc.usage : doc;
    // OpenAI and Codex already include cached and reasoning tokens in prompt/completion counts.
    input = firstCount(usage.prompt_tokens, usage.input_tokens);
    output = firstCount(usage.completion_tokens, usage.output_tokens);
    if (isCount(usage.total_tokens) && (input === undefined || output === undefined || usage.total_tokens >= input + output)) {
      total = usage.total_tokens;
    } else if (input !== undefined && output !== undefined) {
      total = input + output;
    }
    cost = isCost(usage.cost) ? usage.cost : undefined;
    model = isText(doc.model) ? doc.model : undefined;
  } else if (provider === 'google') {
    const src = isRecord(doc.usageMetadata) ? doc.usageMetadata : isRecord(doc.usage) ? doc.usage : doc;
    if (isCount(src.promptTokenCount)) input = src.promptTokenCount;
    if (isCount(src.candidatesTokenCount)) {
      output = src.candidatesTokenCount + (isCount(src.thoughtsTokenCount) ? src.thoughtsTokenCount : 0);
    }
    if (isCount(src.totalTokenCount) && (input === undefined || output === undefined || src.totalTokenCount >= input + output)) {
      total = src.totalTokenCount;
    } else if (input !== undefined && output !== undefined) {
      total = input + output;
    }
    model = isText(doc.modelVersion) ? doc.modelVersion : isText(doc.model) ? doc.model : undefined;
  } else if (provider === 'ollama') {
    if (isCount(doc.prompt_eval_count)) input = doc.prompt_eval_count;
    if (isCount(doc.eval_count)) output = doc.eval_count;
    if (input !== undefined && output !== undefined) total = input + output;
    model = isText(doc.model) ? doc.model : undefined;
  }

  return canonical({ input, output, total, cost, model });
}

/**
 * Sums token usage across distinct turns of a multi-turn stream (such as Codex `turn.completed` events).
 * The same event, or an event with the same `turn_id` / `id`, is only counted once.
 *
 * @param {unknown[]} events
 * @param {string} [provider]   Provider passed to `normalizeUsage`; `codex` by default.
 * @returns {{
 *   reported: boolean,
 *   partial: boolean,
 *   inputTokens?: number,
 *   outputTokens?: number,
 *   totalTokens?: number,
 *   tokens?: [number, number],
 *   cost?: number,
 * }}
 */
export function accumulateTurnUsage(events, provider = 'codex') {
  const list = Array.isArray(events) ? events : [];
  const seenIds = new Set();
  const seenEvents = new Set();
  let input;
  let output;
  let total;
  let cost;
  let anyReported = false;
  let anyUnreported = false;

  for (const event of list) {
    const id = isRecord(event) ? (event.turn_id ?? event.id) : undefined;
    if (id !== undefined && id !== null) {
      if (seenIds.has(id)) continue;
      seenIds.add(id);
    } else if (isRecord(event)) {
      if (seenEvents.has(event)) continue;
      seenEvents.add(event);
    }
    const turn = normalizeUsage(provider, event);
    if (turn.inputTokens !== undefined) input = (input ?? 0) + turn.inputTokens;
    if (turn.outputTokens !== undefined) output = (output ?? 0) + turn.outputTokens;
    const turnTotal = turn.totalTokens ?? (turn.inputTokens !== undefined && turn.outputTokens !== undefined ? turn.inputTokens + turn.outputTokens : undefined);
    if (turnTotal !== undefined) total = (total ?? 0) + turnTotal;
    if (turn.cost !== undefined) cost = (cost ?? 0) + turn.cost;
    if (turn.reported) anyReported = true;
    else anyUnreported = true;
  }

  const both = input !== undefined && output !== undefined;
  const result = { reported: anyReported, partial: anyUnreported };
  if (input !== undefined) result.inputTokens = input;
  if (output !== undefined) result.outputTokens = output;
  if (total !== undefined) result.totalTokens = total;
  if (both) result.tokens = /** @type {[number, number]} */ ([input, output]);
  if (cost !== undefined) result.cost = cost;
  return result;
}

/**
 * Adds `usage` to an adapter answer without changing its enumerable shape.
 * Adapter callers can read `answer.usage`; older `deepEqual` checks on the returned object still see
 * only the fields that were always there.
 *
 * @template {{ text: string }} T
 * @param {T} answer
 * @param {ReturnType<typeof normalizeUsage>} usage
 * @returns {T & { usage: ReturnType<typeof normalizeUsage> }}
 */
export function withUsage(answer, usage) {
  return Object.defineProperty({ ...answer }, 'usage', {
    value: usage,
    enumerable: false,
    writable: true,
    configurable: true,
  });
}
