/**
 * Deterministic, local-only topic interest matching ("Your content. Your algorithm.")
 * for the Counterphase web client.
 *
 * Guarantees:
 *   - Zero model calls, zero network calls, zero randomness.
 *   - Never mutates input items or arrays.
 *   - Strict whole-word / phrase matching with deterministic field weights and
 *     human-readable "Why this?" explanations.
 */

export const MAX_INTERESTS = 6;
export const MAX_INTEREST_LENGTH = 40;
export const MAX_SUGGESTIONS = 4;

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
const WORD_RE = /[\p{L}\p{N}]+/gu;

const META_CHIP_RE =
  /^(due\b|entry\b|pinned$|local note$|no reply\b|needs reply$|transcript$|has note$|unread$|saved$|top picks$|coming up$|someday$|mail$|reading$|podcast$|note$|\d)/i;

const WEEKDAY_CHIP_RE = /^(mon|tue|wed|thu|fri|sat|sun)\b/i;

/**
 * Clean a raw topic interest string for display.
 * Returns `''` if empty or contains no letters/digits.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function cleanInterestLabel(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(CONTROL_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_INTEREST_LENGTH)
    .trim();
  if (!cleaned) return '';
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return '';
  return cleaned;
}

/**
 * Canonical deduplication key for a topic interest.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeInterestKey(raw) {
  const cleaned = cleanInterestLabel(raw);
  return cleaned ? cleaned.toLowerCase() : '';
}

/**
 * Sanitize, deduplicate (case-insensitive), and cap a list of topic interests.
 * Preserves first-seen order.
 *
 * @param {unknown} list
 * @returns {string[]}
 */
export function normalizeInterestsList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const result = [];
  for (const raw of list) {
    const label = cleanInterestLabel(raw);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(label);
    if (result.length >= MAX_INTERESTS) break;
  }
  return result;
}

/**
 * Split user input (single topic or comma/semicolon-separated list) into clean labels.
 *
 * @param {unknown} raw
 * @returns {string[]}
 */
export function parseInterestInput(raw) {
  if (typeof raw !== 'string') return [];
  return raw
    .split(/[,;]+/)
    .map((part) => cleanInterestLabel(part))
    .filter(Boolean);
}

/**
 * Extract lowercase Unicode alphanumeric word tokens.
 *
 * @param {unknown} text
 * @returns {string[]}
 */
export function tokenizeText(text) {
  if (typeof text !== 'string' || !text) return [];
  return text.toLowerCase().match(WORD_RE) || [];
}

function tokenMatches(interestToken, fieldToken) {
  if (interestToken === fieldToken) return true;
  if (interestToken.length >= 4 && fieldToken.length >= 4) {
    if (fieldToken === `${interestToken}s` || interestToken === `${fieldToken}s`) {
      return true;
    }
  }
  return false;
}

function tokensMatchField(interestTokens, fieldTokens) {
  if (interestTokens.length === 0 || fieldTokens.length === 0) return false;

  // 1. Contiguous whole-word phrase match
  const len = interestTokens.length;
  for (let i = 0; i <= fieldTokens.length - len; i += 1) {
    let all = true;
    for (let j = 0; j < len; j += 1) {
      if (!tokenMatches(interestTokens[j], fieldTokens[i + j])) {
        all = false;
        break;
      }
    }
    if (all) return true;
  }

  // 2. For multi-word interests, allow all distinct tokens present in the same field
  if (len > 1) {
    const distinct = [...new Set(interestTokens)];
    return distinct.every((it) => fieldTokens.some((ft) => tokenMatches(it, ft)));
  }

  return false;
}

function extractItemFields(item) {
  return [
    {
      field: 'title',
      label: 'title',
      weight: 4,
      texts: [item.title || ''],
    },
    {
      field: 'tag',
      label: 'tag',
      weight: 3,
      texts: Array.isArray(item.chips) ? item.chips.map((c) => c && c.label ? c.label : '') : [],
    },
    {
      field: 'summary',
      label: 'summary',
      weight: 2,
      texts: [item.gist || ''],
    },
    {
      field: 'source',
      label: 'source',
      weight: 2,
      texts: [item.sourceLabel || '', item.author || ''],
    },
    {
      field: 'takeaways',
      label: 'takeaways',
      weight: 1,
      texts: Array.isArray(item.keyPoints) ? item.keyPoints : [],
    },
    {
      field: 'body',
      label: 'body',
      weight: 1,
      texts: [item.body || ''],
    },
    {
      field: 'transcript',
      label: 'transcript',
      weight: 1,
      texts: Array.isArray(item.transcript)
        ? item.transcript.map((cue) => (cue && cue.text ? cue.text : ''))
        : [],
    },
  ];
}

function formatFieldList(fields) {
  const unique = [...new Set(fields)].slice(0, 2);
  if (unique.length === 0) return 'content';
  if (unique.length === 1) return unique[0];
  return `${unique[0]} and ${unique[1]}`;
}

/**
 * Format a concise, precise human-readable "Why this?" explanation.
 *
 * @param {Array<{ interest: string, weight: number, fields: string[] }>} matchedInterests
 * @returns {string}
 */
export function formatInterestExplanation(matchedInterests) {
  if (!Array.isArray(matchedInterests) || matchedInterests.length === 0) {
    return '';
  }
  if (matchedInterests.length === 1) {
    const first = matchedInterests[0];
    return `Matches "${first.interest}" in ${formatFieldList(first.fields)}`;
  }
  if (matchedInterests.length === 2) {
    const [first, second] = matchedInterests;
    return `Matches "${first.interest}" (${first.fields[0]}) and "${second.interest}" (${second.fields[0]})`;
  }
  const [first, second] = matchedInterests;
  const more = matchedInterests.length - 2;
  return `Matches "${first.interest}" (${first.fields[0]}), "${second.interest}" (${second.fields[0]}), and ${more} more`;
}

/**
 * Evaluate a single item against an ordered list of topic interests.
 * Returns `null` if no interest matches. Never mutates `item`.
 *
 * @param {import('../adapter/contract.js').CounterphaseItem} item
 * @param {string[]} interests
 */
export function matchItemAgainstInterests(item, interests) {
  const normalized = normalizeInterestsList(interests);
  if (!item || normalized.length === 0) return null;

  const preparedFields = extractItemFields(item).map((entry) => ({
    ...entry,
    tokenLists: entry.texts.map((t) => tokenizeText(t)).filter((arr) => arr.length > 0),
  }));

  const matchedInterests = [];

  for (let interestIndex = 0; interestIndex < normalized.length; interestIndex += 1) {
    const interest = normalized[interestIndex];
    const interestTokens = tokenizeText(interest);
    if (interestTokens.length === 0) continue;

    const matchedFields = [];
    for (const field of preparedFields) {
      if (field.tokenLists.some((tokens) => tokensMatchField(interestTokens, tokens))) {
        matchedFields.push(field);
      }
    }

    if (matchedFields.length > 0) {
      matchedInterests.push({
        interest,
        interestIndex,
        weight: matchedFields[0].weight,
        fields: matchedFields.map((f) => f.label),
      });
    }
  }

  if (matchedInterests.length === 0) return null;

  matchedInterests.sort((a, b) => {
    if (a.weight !== b.weight) return b.weight - a.weight;
    return a.interestIndex - b.interestIndex;
  });

  const score = matchedInterests.reduce((sum, entry) => sum + entry.weight, 0);
  const firstInterestIndex = matchedInterests.reduce(
    (min, entry) => Math.min(min, entry.interestIndex),
    Infinity,
  );

  return {
    itemId: item.id,
    score,
    firstInterestIndex,
    matchedInterests,
    explanation: formatInterestExplanation(matchedInterests),
  };
}

const SENTENCE_RE = /[^.!?…\n]+[.!?…]*/gu;
const sentencesOf = (text) => (typeof text === 'string' ? text.match(SENTENCE_RE) || [] : []);
const sentenceKey = (sentence) => sentence.toLowerCase().replace(/\s+/g, ' ').trim();
const sourceOf = (item) => item?.sourceId || item?.feedUrl || item?.feedId || item?.sourceLabel || '';

/**
 * The items' own text, without the words a source repeats on every item, such as a show's standard description
 * ("Politics, economics, climate, business, technology, health…" under every Global News Podcast episode). A local
 * reason must come from what the item itself says (Test 6). A sentence counts as standard when it is at least 25
 * characters long and another item from the same source carries it too. Items without such text come back unchanged.
 * @template T
 * @param {T[]} items
 * @returns {T[]}
 */
export function withOwnText(items) {
  if (!Array.isArray(items) || items.length < 2) return items;
  const seen = new Map();
  for (const item of items) {
    const source = sourceOf(item);
    if (!source) continue;
    const keys = new Set([item.body, item.gist].flatMap(sentencesOf).map(sentenceKey).filter((key) => key.length >= 25));
    for (const key of keys) seen.set(`${source}\u0000${key}`, (seen.get(`${source}\u0000${key}`) || 0) + 1);
  }
  const isStandard = (source, sentence) => (seen.get(`${source}\u0000${sentenceKey(sentence)}`) || 0) > 1;
  return items.map((item) => {
    const source = sourceOf(item);
    if (!source) return item;
    const own = (text) => sentencesOf(text).filter((sentence) => !isStandard(source, sentence)).join('').trim();
    const changed = ['body', 'gist'].filter((key) => typeof item[key] === 'string' && sentencesOf(item[key]).some((sentence) => isStandard(source, sentence)));
    return changed.length ? { ...item, ...Object.fromEntries(changed.map((key) => [key, own(item[key])])) } : item;
  });
}

/**
 * Compute deterministic interest matches for a list of items.
 * Returns a `Map<string, ReturnType<typeof matchItemAgainstInterests>>`.
 *
 * @param {import('../adapter/contract.js').CounterphaseItem[]} items
 * @param {string[]} interests
 */
export function computeInterestMatches(items, interests) {
  const result = new Map();
  const normalized = normalizeInterestsList(interests);
  if (!Array.isArray(items) || normalized.length === 0) {
    return result;
  }

  for (const item of withOwnText(items)) {
    const match = matchItemAgainstInterests(item, normalized);
    if (match) {
      result.set(item.id, match);
    }
  }
  return result;
}

/**
 * Deterministically derive up to `MAX_SUGGESTIONS` clean topic suggestions
 * from the current items' non-metadata chips, excluding active interests.
 *
 * @param {import('../adapter/contract.js').CounterphaseItem[]} items
 * @param {string[]} activeInterests
 * @param {boolean} isSnapshotMode
 * @returns {string[]}
 */
export function deriveSuggestedInterests(items, activeInterests = [], isSnapshotMode = false) {
  const activeKeys = new Set(normalizeInterestsList(activeInterests).map((i) => i.toLowerCase()));
  const counts = new Map();
  const labels = new Map();

  for (const item of items || []) {
    if (item.status === 'done') continue;
    for (const chip of item.chips || []) {
      const label = cleanInterestLabel(chip && chip.label);
      if (!label) continue;
      if (META_CHIP_RE.test(label) || WEEKDAY_CHIP_RE.test(label)) continue;
      const key = label.toLowerCase();
      if (activeKeys.has(key)) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
      if (!labels.has(key)) {
        labels.set(key, label);
      }
    }
  }

  const derived = [...counts.entries()]
    .sort((a, b) => {
      if (a[1] !== b[1]) return b[1] - a[1];
      return a[0].localeCompare(b[0]);
    })
    .map(([key]) => labels.get(key));

  // In demo mode only, supplement with a few synthetic fixture topics if needed.
  const extras = isSnapshotMode ? [] : ['quiet software', 'coffee', 'compost', 'harbour'];
  const combined = [];
  const seen = new Set(activeKeys);

  for (const candidate of [...derived, ...extras]) {
    const label = cleanInterestLabel(candidate);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(label);
    if (combined.length >= MAX_SUGGESTIONS) break;
  }

  return combined;
}
