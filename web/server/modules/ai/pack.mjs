/** Pure batch packer for AI requests bounded by item count and conservative input token size. */

export const DEFAULT_MAX_ITEMS = 8;
export const DEFAULT_MAX_INPUT_TOKENS = 4096;
export const MAX_OUTPUT_TOKENS = 768;

/**
 * One sorting or review request to a subscription CLI or cloud model. A full-length Feed item (2,500 characters of
 * text) estimates at about 870 tokens and the instructions at about 1,860, so 10 such items estimate at about 10,600.
 * The estimate counts 3 bytes a token, about a third more than the models count, so 12,000 is about 9,000 real tokens:
 * far below every supported provider's input limit.
 */
export const MAX_ITEMS_PER_REQUEST = 10;
export const REQUEST_INPUT_TOKENS = 12_000;
/** A local model runs with a 16,384-token context (local-model.mjs), which holds this and the longest answer. */
export const LOCAL_INPUT_TOKENS = 8192;

/** How many items one request to this provider carries at most. */
export const maxItemsOf = (ai) => Math.max(1, Math.min(ai?.batch || DEFAULT_MAX_ITEMS, MAX_ITEMS_PER_REQUEST));
/**
 * For one long text, such as a transcript: it goes whole to a model that is known to have room for it, because a long
 * text read in parts costs a request a part. Those that are not known, such as an own address, keep the usual size.
 */
export const LONG_INPUT_TOKENS = 100_000;
const HAS_LARGE_WINDOW = new Set(['claude', 'codex', 'anthropic', 'openai', 'google']);
/** The estimated input size one request to this provider may have. */
export const maxInputTokensOf = (ai, { isLong = false } = {}) => (ai?.isLocal || ai?.staysLocal ? LOCAL_INPUT_TOKENS
  : isLong && HAS_LARGE_WINDOW.has(ai?.account) ? LONG_INPUT_TOKENS : REQUEST_INPUT_TOKENS);

/** Conservative UTF-8 byte-based token estimate (~3 bytes per token). */
export const estimateTokens = (text) => Math.ceil(Buffer.byteLength(String(text || ''), 'utf8') / 3);

/**
 * Packs items in order while the complete serialised request stays within `maxItems` and `maxInputTokens`.
 * Any single item that does not fit on its own is placed in `oversize` so it can be handled locally and never sent.
 * Items remaining after the batch hits a bound stay for a later request.
 *
 * @template T
 * @param {T[]} items
 * @param {(list: T[]) => string} serialise   Returns the complete request text (instructions, schema and items)
 * @param {{ maxItems?: number, maxInputTokens?: number }} [options]
 * @returns {{ batch: T[], oversize: T[] }}
 */
export function packBatch(items, serialise, { maxItems = DEFAULT_MAX_ITEMS, maxInputTokens = DEFAULT_MAX_INPUT_TOKENS } = {}) {
  const batch = [];
  const oversize = [];
  if (!Array.isArray(items) || items.length === 0 || maxItems <= 0) {
    return { batch, oversize };
  }
  for (const item of items) {
    if (batch.length >= maxItems) break;
    const next = [...batch, item];
    if (estimateTokens(serialise(next)) <= maxInputTokens) {
      batch.push(item);
      continue;
    }
    if (batch.length === 0) {
      oversize.push(item);
      continue;
    }
    if (estimateTokens(serialise([item])) > maxInputTokens) {
      oversize.push(item);
      continue;
    }
    break;
  }
  return { batch, oversize };
}
