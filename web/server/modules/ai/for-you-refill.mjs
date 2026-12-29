/**
 * Agent-first "For you" refill for the Feed.
 *
 * When unread "For you" picks run out, the agent picks the next batch from unread
 * public feed items within the shared daily agent sorting budget (batched & cached).
 * Private and "No AI" items are strictly excluded by the privacy gate and never
 * leave this computer. When the budget is spent, AI is off/absent, weak/local, or
 * slow, a deterministic rule-based fallback runs immediately.
 */
import { cleanLine } from '../../text.mjs';
import { contentHash, filterPublicForAgent, isItemOpenForAgent } from './agent-first.mjs';
import { publicGoalsForPrompt } from './goals.mjs';
import { SENT_KINDS } from './limits.mjs';
import { ENGLISH_PROSE } from './output-language.mjs';
import { itemText, publicReason } from './prompt.mjs';

export const DEFAULT_REFILL_COUNT = 6;
export const MAX_REFILL_COUNT = 12;
const MAX_CANDIDATES = 36;
const MAX_EXCERPT_CHARS = 240;
const MAX_WHY_CHARS = 160;
const MAX_PER_SOURCE_FALLBACK = 2;
const KEEP_PICK_MS = 7 * 24 * 3_600_000;
const HOUR_MS = 3_600_000;

export const FOR_YOU_SYSTEM_PROMPT = `You pick the next batch of unread feed items for one reader's "For you" list.
You receive JSON with:
- interests: topics the reader follows (may be empty).
- less: topics the reader asked to see less of. Never pick an item mainly about one of these.
- goals: approved ranking goals written by the reader (optional).
- habits: compact summary of public sources and topics the reader often or seldom finishes (optional).
- count: maximum number of items to pick.
- items: numbered unread feed items (n, kind, source, title, excerpt, ageHours).

Rules:
- ${ENGLISH_PROSE}
- Pick up to count items that are genuinely worth this reader's time, best first.
- Prefer variety across sources so one feed does not dominate.
- If interests, goals and habits are empty, pick the most substantive, varied items from the list.
- If there is truly nothing worthwhile to pick, return {"picks": []}.
- For each pick, write a short, plain British English reason (one concise sentence, max 120 characters) saying why it is worth reading. Omit a generic reason such as following the author. Never mention scores, numbers or rules.
- Return ONLY a JSON object matching {"picks":[{"n":1,"why":"..."}]}.`;

export const FOR_YOU_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['picks'],
  properties: {
    picks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['n', 'why'],
        properties: {
          n: { type: 'integer', minimum: 1 },
          why: { type: 'string' },
        },
      },
    },
  },
});

/** Extract the first JSON object from an AI reply and map numbered picks back to items. */
export function parseForYouAnswer(text, batch, maxCount = DEFAULT_REFILL_COUNT) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed;
  try {
    parsed = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || !Array.isArray(parsed.picks)) return null;
  const seen = new Set();
  const picks = [];
  for (const entry of parsed.picks) {
    if (!entry || typeof entry !== 'object') continue;
    const index = Number(entry.n) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= batch.length) continue;
    const candidate = batch[index];
    if (!candidate || seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    const why = publicReason(typeof entry.why === 'string' ? cleanLine(entry.why, MAX_WHY_CHARS) : '');
    picks.push({ id: candidate.id, why });
    if (picks.length >= maxCount) break;
  }
  return picks;
}

/**
 * Deterministic rule-based fallback: takes top-ranked unread feed items with per-source diversity.
 * Never fabricates an AI reason; keeps any existing local why (interest/goal/habit) or empty string.
 */
export function fallbackPickForYou(rankedCandidates, count = DEFAULT_REFILL_COUNT) {
  if (!Array.isArray(rankedCandidates) || !rankedCandidates.length || count <= 0) return [];
  const chosen = [];
  const chosenIds = new Set();
  const bySource = new Map();
  const sourceOf = (entry) => (entry.source || entry.item?.sourceLabel || entry.item?.author || '').trim().toLowerCase();

  for (const candidate of rankedCandidates) {
    if (chosen.length >= count) break;
    const src = sourceOf(candidate);
    const used = src ? (bySource.get(src) || 0) : 0;
    if (src && used >= MAX_PER_SOURCE_FALLBACK) continue;
    chosen.push({ id: candidate.id, why: candidate.item?.why || '' });
    chosenIds.add(candidate.id);
    if (src) bySource.set(src, used + 1);
  }
  if (chosen.length < count) {
    for (const candidate of rankedCandidates) {
      if (chosen.length >= count) break;
      if (chosenIds.has(candidate.id)) continue;
      chosen.push({ id: candidate.id, why: candidate.item?.why || '' });
      chosenIds.add(candidate.id);
    }
  }
  return chosen;
}

/** @param {import('./index.mjs').Desk} desk */
export function createForYouRefill(desk) {
  const { store, now, data } = desk;
  if (!data.forYouPicks || typeof data.forYouPicks !== 'object') data.forYouPicks = {};

  function prune() {
    const cutoff = now() - KEEP_PICK_MS;
    let changed = false;
    for (const [id, pick] of Object.entries(data.forYouPicks)) {
      if (!pick || !Number.isFinite(pick.at) || pick.at < cutoff || !store.hasItem(id)) {
        delete data.forYouPicks[id];
        changed = true;
      }
    }
    return changed;
  }

  function readerProfile() {
    const { interests, less } = desk.calls.reader({ includeGoals: false, includeHabits: false, includeSourceTopics: false });
    const goals = publicGoalsForPrompt(desk.overrides?.activeGoals?.() || [], { door: desk.items });
    const habits = !desk.learning.isLearningOff()
      ? desk.lessons.habits({
        isPublicSource: (sourceKey) => !/^(?:mail|calendar|social|note):/i.test(String(sourceKey || '')) && desk.items.seesSource(sourceKey),
      })
      : null;
    const hasHabits = Boolean(habits && (habits.often?.length || habits.seldom?.length));
    return {
      interests,
      less,
      ...(goals.length ? { goals } : {}),
      ...(hasHabits ? { habits: { ...(habits.often?.length ? { often: habits.often } : {}), ...(habits.seldom?.length ? { seldom: habits.seldom } : {}) } } : {}),
    };
  }

  function collectCandidates({ excludeIds = [] } = {}) {
    const exclude = new Set(Array.isArray(excludeIds) ? excludeIds : []);
    const onPage = new Set(data.page ? [...data.page.top, ...data.page.more] : []);
    const existingPicks = data.forYouPicks || {};
    const personDoor = desk.doors?.person || desk.items;
    const allItems = personDoor.listItems(desk.feeds);
    const ranked = desk.order.rank(allItems, { door: personDoor, skipGrouping: true });
    const eligible = [];
    for (const row of ranked) {
      const { item, entry } = row;
      if (!SENT_KINDS.includes(item.kind)) continue;
      if (item.status !== 'active' || item.read || item.hiddenBy) continue;
      if (item.lowered || entry?.isLowered) continue;
      if (exclude.has(item.id) || onPage.has(item.id)) continue;
      if (existingPicks[item.id]) continue;
      const source = desk.learning.feedOf(row.raw || item)?.title || item.sourceLabel || item.author || '';
      eligible.push({ id: item.id, item, raw: desk.items.getItem(item.id), source });
    }
    return eligible;
  }

  /**
   * Refill "For you" with up to `count` unread items.
   * Uses the agent within the daily budget (batched & cached); falls back to local rules
   * when budget is spent, AI is off/absent, weak/local, or slow.
   */
  async function refill({ excludeIds = [], count = DEFAULT_REFILL_COUNT, force = false } = {}) {
    const targetCount = Math.max(1, Math.min(MAX_REFILL_COUNT, Number.isInteger(count) ? count : DEFAULT_REFILL_COUNT));
    prune();
    const eligible = collectCandidates({ excludeIds });

    if (!eligible.length) {
      return {
        picks: [],
        source: 'empty',
        reason: 'nothing',
        fallback: null,
        budget: budgetSummary(),
      };
    }

    // Strict privacy gate: private items, "No AI" items, notes, and anything hidden from the agents' door
    // may NEVER be passed to the agent.
    const { allowed: publicItems } = filterPublicForAgent(
      eligible.map(({ item }) => item),
      { door: desk.items, store },
    );
    const publicIds = new Set(publicItems.map(({ id }) => id));
    const agentPool = eligible
      .filter(({ id, raw }) => publicIds.has(id) && isItemOpenForAgent(raw, { door: desk.items, store }))
      .slice(0, MAX_CANDIDATES);

    // If every remaining unread item is private / No AI, never call the agent; use local fallback only.
    if (!agentPool.length) {
      const localPicks = fallbackPickForYou(eligible, targetCount);
      savePicks(localPicks, { by: null, fallback: true });
      await desk.saved.save();
      store.touch();
      return {
        picks: localPicks,
        source: 'fallback',
        reason: 'private',
        fallback: null,
        budget: budgetSummary(),
      };
    }

    const profile = readerProfile();
    const at = now();
    const batchPayload = agentPool.map(({ id, raw, source }, index) => ({
      id,
      n: index + 1,
      kind: raw.kind || 'reading',
      source: cleanLine(source, 80),
      title: cleanLine(raw.title || '', 200),
      excerpt: cleanLine(itemText(raw), MAX_EXCERPT_CHARS),
      ageHours: Math.max(0, Math.round((at - (raw.publishedAt || at)) / HOUR_MS)),
      hash: contentHash(raw),
    }));

    const contentKey = JSON.stringify({
      count: targetCount,
      profile,
      items: batchPayload.map(({ id, hash }) => [id, hash]),
    });

    const runResult = await desk.agentFirst.run({
      area: 'feed',
      job: 'forYou',
      scope: 'feed:for-you',
      cacheKey: 'refill',
      contentKey,
      door: desk.items,
      force,
      async ask({ signal }) {
        const prompt = JSON.stringify({
          ...profile,
          count: targetCount,
          items: batchPayload.map(({ n, kind, source, title, excerpt, ageHours }) => ({ n, kind, source, title, excerpt, ageHours })),
        });
        const ids = batchPayload.map(({ id }) => id);
        const { text, by } = await desk.ask('forYou', {
          ids,
          systemPrompt: FOR_YOU_SYSTEM_PROMPT,
          prompt,
          schema: FOR_YOU_SCHEMA,
          signal,
        }, { fallbackOnError: true });
        const picks = parseForYouAnswer(text, batchPayload, targetCount);
        if (picks === null) throw new Error('The agent returned an unusable For you reply.');
        return { picks, by };
      },
      fallback() {
        return { picks: fallbackPickForYou(eligible, targetCount), by: null };
      },
    });

    const isFallback = runResult.source === 'fallback';
    const picks = Array.isArray(runResult.value?.picks)
      ? runResult.value.picks.map((pick) => isFallback ? pick : { ...pick, why: publicReason(pick.why) })
      : [];
    const by = runResult.value?.by || null;
    if (picks.length) {
      savePicks(picks, { by, fallback: isFallback });
      await desk.saved.save();
      store.touch();
    }

    return {
      picks,
      source: picks.length ? runResult.source : (isFallback ? 'empty' : runResult.source),
      reason: runResult.reason || null,
      fallback: runResult.fallback || null,
      budget: budgetSummary(),
    };
  }

  function savePicks(picks, { by, fallback }) {
    const at = now();
    for (const pick of picks) {
      if (!pick?.id) continue;
      data.forYouPicks[pick.id] = {
        at,
        why: pick.why || '',
        ...(by ? { by } : {}),
        ...(fallback ? { fallback: true } : {}),
      };
    }
  }

  function budgetSummary() {
    return {
      used: desk.agentFirst.callsToday(),
      limit: desk.agentFirst.budget(),
      remaining: desk.agentFirst.remaining(),
    };
  }

  return { refill, prune, collectCandidates };
}
