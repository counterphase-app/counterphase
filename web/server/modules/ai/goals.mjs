/**
 * Ranking goals (L6, agent-first): approved, non-private goal texts are sent in the ranking prompt
 * so the person's own agent applies them. `evaluateItemGoals` stays as the immediate fallback when
 * the agent is absent, over budget, or slow (and for private/local-only goals).
 *
 * Privacy invariant:
 * - Private goals, local-only goals, goals naming private people/sources, unapproved proposals,
 *   people graph identities, and private/No AI items are NEVER sent to the agent.
 */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import { contentHash, createAgentFirst, filterPublicForAgent } from './agent-first.mjs';
import { GOAL_DELTA_LIMITS, validateGoalObject } from './overrides.mjs';
import { ANSWER_SCHEMA, buildPrompt, itemText, readAnswer, SYSTEM_PROMPT } from './prompt.mjs';

const FORBIDDEN_GOAL_RE = /\b(?:spend(?:ing)?\s+limit|budget|daily\s+limit|api\s*key|widen\s+access|private\s+mail|no\s*ai|bypass\s+privacy|enable\s+cloud|send\s+to\s+cloud|share\s+private|auto[- ]?approve)\b/i;

const NEWS_TOPIC_HINTS = new Set(['news', 'world', 'headlines', 'breaking', 'current affairs', 'politics']);
const NEWS_SOURCE_RE = /\b(?:news|times|post|guardian|herald|gazette|wire|press|daily|chronicle|dispatch|tribune)\b/i;

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function wordRegex(phrase) {
  return new RegExp(`\\b${escapeRegex(phrase.trim())}\\b`, 'i');
}

const LEAD_IN_RE = /^(?:i\s+(?:really\s+)?(?:love|like|enjoy|care\s+about|want(?:\s+to\s+(?:know|see|follow|read|hear|learn|keep\s+up\s+with))?|['’]d\s+like(?:\s+to\s+(?:know|see|follow|read|hear|learn))?|would\s+like(?:\s+to\s+(?:know|see|follow|read|hear|learn))?|am\s+interested\s+in|['’]m\s+interested\s+in|follow|listen\s+to|read)|i['’]m\s+into|i\s+am\s+into|interested\s+in|please|show\s+me|give\s+me|make\s+my\s+(?:brief|feed)\s+have)\s+/i;

/**
 * Split a phrase on commas or on "and"/"or"/"&" only between clear separate items.
 * Keeps coordinated phrases inside one clause whole (e.g. "mail from family and friends that needs an answer",
 * "how Apple and other tech companies make money").
 */
function subjectsOf(phrase) {
  const out = [];
  for (const chunk of String(phrase || '').split(/\s*,\s*/).map((one) => one.trim()).filter(Boolean)) {
    const parts = chunk.split(/\s+(and|or|&)\s+/i);
    if (parts.length === 1) {
      out.push(chunk);
      continue;
    }
    let current = parts[0].trim();
    for (let i = 1; i < parts.length; i += 2) {
      const conj = parts[i];
      const next = (parts[i + 1] || '').trim();
      if (!next) continue;
      const keepTogether =
        // "how Apple and other tech companies make money": subordinate clause + coordinated subject
        (/^(?:how|what|why|when|where|whether|who)\s+/i.test(current) && (/^(?:other|more|their|its)\b/i.test(next) || current.split(/\s+/).length <= 3))
        // "mail from family and friends that needs an answer": paired object of a preposition or relative clause
        || /\b(?:that|which|who)\s+\w+/i.test(next)
        || (/\b(?:from|with|about|on|of|for|between)\s+(?:my\s+)?[\w'-]+$/i.test(current) && !/^(?:from|with|about|anything|everything|anyone|less|fewer|more)\b/i.test(next));
      if (keepTogether) {
        current = `${current} ${conj} ${next}`;
      } else {
        if (current) out.push(current);
        current = next;
      }
    }
    if (current) out.push(current);
  }
  return out;
}

function cleanTopicPhrase(raw) {
  return cleanLine(
    raw
      .replace(/^(?:and|or)\s+/i, '')
      .replace(/^(?:of|about|on|the|my|all|some|any|other|general|random)\s+/i, '')
      .replace(/\s+(?:please|thanks|thank you|in my brief|in the brief|in brief|in my feed|in feed|for me)$/i, '')
      .replace(/[.!?]+$/, ''),
    80,
  ).toLowerCase();
}

/**
 * Parse a plain-words goal (e.g. "less news, more from my friends") into a validated local goal.
 * Strictly local — zero cloud calls.
 *
 * @param {string} rawText
 * @param {{
 *   id?: string,
 *   feeds?: Array<{ url: string, title?: string, topic?: string }>,
 *   now?: () => number,
 *   standard?: any,
 *   effectiveWeights?: any,
 *   hasPersonId?: (id: string) => boolean,
 * }} [options]
 */
export function parsePlainGoal(rawText, { id, feeds = [], now = Date.now, standard, effectiveWeights, hasPersonId } = {}) {
  const text = cleanLine(String(rawText ?? ''), 240);
  if (!text) {
    throw new CounterphaseError('Write a goal in plain words, such as “less news, more from my friends”.', 'invalid_request');
  }
  if (FORBIDDEN_GOAL_RE.test(text)) {
    throw new CounterphaseError('Goals can only adjust local ordering. They can’t widen access or raise spending limits.', 'not_allowed');
  }

  // Split on explicit lines first, then sentence ends, commas, semicolons, "but", or "and" before a direction word.
  const clauses = String(rawText ?? '')
    .split(/\r?\n+/)
    .map((line) => cleanLine(line, 240).replace(/^[-•*]\s+/, '').trim())
    .filter(Boolean)
    .flatMap((line) => line
      .split(/(?<=[.!?])\s+|\s*(?:[,;]|\bbut\b|\band\b(?=\s+(?:more|less|fewer|quiet|reduce|lower|boost|lift|prefer|prioriti[sz]e|cut\s+back|calmer|shorter)))\s*/i))
    .map((part) => part.replace(/[.!?]+$/, '').replace(/^(?:and|or)\s+/i, '').trim())
    // "I love history podcasts", "I want to know how Apple...": the lead-in is not part of the subject.
    .map((part) => part.replace(LEAD_IN_RE, '').trim())
    .filter(Boolean);

  const topics = new Map();
  const sources = new Map();
  const people = new Map();
  const brief = {};
  const weights = {};
  const exceptions = [];

  const addTopic = (name, delta) => {
    const clean = cleanTopicPhrase(name);
    if (!clean || clean.length < 2) return;
    if (topics.has(clean)) return;
    topics.set(clean, { name: clean, delta });
  };

  const addSource = (feed, delta) => {
    const key = feed.url;
    if (sources.has(key)) return;
    sources.set(key, { sourceKey: key, ...(feed.title ? { label: feed.title } : {}), delta });
  };

  const addPeopleGroup = (group, delta) => {
    if (people.has(group)) return;
    people.set(group, { group, delta });
  };

  const findFeedByName = (phrase, { explicitFrom = false } = {}) => {
    const trimmed = String(phrase || '').trim();
    // "a new Rest Is History episode" names the show The Rest Is History.
    const needle = cleanTopicPhrase(trimmed)
      .replace(/^(?:(?:a|an|the|new|latest|every|each|any)\s+)+/, '')
      .replace(/\s+(?:episodes?|podcasts?|posts?|articles?|videos?|newsletters?|issues?|pieces?)$/, '');
    if (!needle) return null;
    // Never turn a plain topic word like "space" into a source name (e.g. "Phys.org Space"):
    // require an exact title match (ignoring leading "the "), and for single-word titles require
    // either explicit "from <name>" or a capitalised proper name.
    const isMultiWord = needle.includes(' ');
    const looksProper = /\p{Lu}/u.test(trimmed);
    return feeds.find((f) => {
      const title = (f.title || '').toLowerCase().replace(/^the\s+/, '').trim();
      return Boolean(title && title === needle && (explicitFrom || isMultiWord || looksProper));
    }) || null;
  };

  /** Something to see more of: a source the person follows when it names one, otherwise a topic. */
  const addWanted = (phrase, delta = 16) => {
    const explicitFrom = /^(?:(?:anything|everything|all|stuff|things)\s+)?from\s+/i.test(phrase);
    const target = phrase.replace(/^(?:anything|everything|all|stuff|things)\s+(?:from|by|about|on)\s+/i, '').replace(/^(?:from|by|about|on)\s+/i, '').trim();
    // "history podcasts" is a kind of thing, not the show that happens to have "History" in its name.
    const isKind = /^\p{L}+\s+(?:podcasts|videos|articles|newsletters|books)$/iu.test(target);
    const matchedFeed = !isKind && findFeedByName(target, { explicitFrom });
    if (matchedFeed) addSource(matchedFeed, delta);
    // "a new Apple product" is about Apple products, whatever comes first.
    else addTopic(target.replace(/^(?:(?:a|an|the|new|latest|every|each|any)\s+)+/i, '').replace(/\s+(?:episodes?|posts?|articles?|videos?|pieces?)$/i, '') || target, delta);
  };

  for (const clause of clauses) {
    // 0. "Never miss X or anything from Y": the question the page asks, answered in the person's words.
    const neverMiss = /^(?:never\s+miss|don['’]?t\s+miss|do\s+not\s+miss|always\s+show(?:\s+me)?|always)\s+(.+)$/i.exec(clause);
    if (neverMiss) {
      for (const part of subjectsOf(neverMiss[1])) addWanted(part, 20);
      continue;
    }

    // 1. Calmer / shorter Brief
    if (/\b(?:calmer|shorter|smaller)\s+(?:brief|front\s+page)\b/i.test(clause)) {
      weights.page = { ...(weights.page || {}), items: 10 };
      continue;
    }

    // 2. Discovery / variety
    if (/\b(?:more|increase|higher)\b.*\b(?:discovery|variety|new\s+(?:things|sources|topics))\b/i.test(clause)) {
      brief.explorePlaces = 4;
      continue;
    }
    if (/\b(?:less|fewer|reduce|no|lower)\b.*\b(?:discovery|variety|new\s+(?:things|sources|topics))\b/i.test(clause)) {
      brief.explorePlaces = 0;
      continue;
    }

    // 3. People groups: friends, family, important people / VIPs
    const peopleMore = /\b(?:more|prioriti[sz]e|boost|lift|prefer|highlight)\b.*\b(?:from\s+)?(?:my\s+)?(friends|family|important\s+people|vips?)\b/i.exec(clause);
    if (peopleMore) {
      const rawGroup = peopleMore[1].toLowerCase();
      const group = rawGroup.startsWith('fam') ? 'family' : rawGroup.startsWith('friend') ? 'friends' : 'important';
      addPeopleGroup(group, 16);
      if (brief.friendsPlaces === undefined) brief.friendsPlaces = 4;
      continue;
    }
    const peopleLess = /\b(?:less|fewer|quiet|reduce|lower)\b.*\b(?:from\s+)?(?:my\s+)?(friends|family|important\s+people|vips?)\b/i.exec(clause);
    if (peopleLess) {
      const rawGroup = peopleLess[1].toLowerCase();
      const group = rawGroup.startsWith('fam') ? 'family' : rawGroup.startsWith('friend') ? 'friends' : 'important';
      addPeopleGroup(group, -14);
      continue;
    }

    // 4. Explicit "more/less from <source>"
    const fromMatch = /\b(more|less|fewer|quiet|reduce|lower|boost|lift|prefer|prioriti[sz]e)\b(?:\s+(?:posts|articles|items|stories|updates))?\s+from\s+(.+)$/i.exec(clause);
    if (fromMatch) {
      const dir = /^(?:less|fewer|quiet|reduce|lower)$/i.test(fromMatch[1]) ? -1 : 1;
      const target = fromMatch[2].trim();
      const matchedFeed = findFeedByName(target, { explicitFrom: true });
      if (matchedFeed) {
        addSource(matchedFeed, dir * 16);
      } else {
        addTopic(target, dir * 16);
      }
      continue;
    }

    // 5. General "less/fewer/quiet/cut back on <topic>"
    const lessTopic = /\b(?:less|fewer|quiet|reduce|lower|cut\s+back\s+on|tone\s+down)\s+(.+)$/i.exec(clause);
    if (lessTopic) {
      for (const part of subjectsOf(lessTopic[1])) {
        const phrase = cleanTopicPhrase(part.replace(/^(?:less|fewer|quiet|reduce|lower)\s+/i, ''));
        if (!phrase) continue;
        const isNews = phrase === 'news' || phrase === 'breaking news' || phrase === 'world news' || phrase === 'other news';
        addTopic(isNews ? 'news' : phrase, isNews ? -18 : -16);
        if (isNews && brief.maxOtherNews === undefined) brief.maxOtherNews = 2;
      }
      continue;
    }

    // 6. General "more/focus on/prioritise <topic>"
    const moreTopic = /\b(?:more|focus\s+on|prioriti[sz]e|boost|lift|prefer|highlight)\s+(.+)$/i.exec(clause);
    if (moreTopic) {
      for (const part of subjectsOf(moreTopic[1])) {
        const raw = part.replace(/^(?:more|focus\s+on|prioriti[sz]e|boost|lift|prefer|highlight)\s+/i, '');
        const phrase = cleanTopicPhrase(raw);
        if (!phrase) continue;
        const matchedFeed = findFeedByName(raw);
        if (matchedFeed) addSource(matchedFeed, 16);
        else addTopic(phrase, 16);
      }
      continue;
    }

    // 7. A bare subject, as an answer to "What should it never miss?": "Rumoured Apple devices".
    if (/\p{L}{2,}/u.test(clause) && clause.split(/\s+/).length <= 20) for (const part of subjectsOf(clause)) addWanted(part);
  }

  // Astra line 46: A friend sharing news counts as a friend.
  const hasFriendBoost = [...people.values()].some((p) => p.delta > 0);
  const lowersNews = topics.has('news') && topics.get('news').delta < 0;
  if (hasFriendBoost && (lowersNews || brief.maxOtherNews !== undefined)) {
    exceptions.push({
      kind: 'friend_shares_news',
      note: 'A friend sharing news counts as a friend.',
    });
  }

  const hasEffect = topics.size > 0 || sources.size > 0 || people.size > 0 || Object.keys(brief).length > 0 || Object.keys(weights).length > 0;
  if (!hasEffect) {
    throw new CounterphaseError('Describe what you want more or less of, such as “less news, more from my friends” or “more design”.', 'invalid_request');
  }

  const candidate = {
    id: id || `goal-${crypto.randomBytes(6).toString('hex')}`,
    text,
    enabled: true,
    createdAt: now(),
    ...(Object.keys(brief).length ? { brief } : {}),
    ...(topics.size ? { topics: [...topics.values()] } : {}),
    ...(sources.size ? { sources: [...sources.values()] } : {}),
    ...(people.size ? { people: [...people.values()] } : {}),
    ...(Object.keys(weights).length ? { weights } : {}),
    ...(exceptions.length ? { exceptions } : {}),
  };

  return validateGoalObject(candidate, 'rules.jsonc', 'goal', { hasPersonId, standard, effectiveWeights });
}

/** Plain-words summary of what a structured goal changes (no internal weights, private data or people names). */
export function describeGoal(goal) {
  const parts = [];
  const hasFriendsRule = goal.brief?.friendsPlaces > 0;
  const hasNewsLimit = goal.brief?.maxOtherNews !== undefined;
  const peopleGroupLabels = { friends: 'confirmed friends', family: 'confirmed family', important: 'people you marked important' };
  const boostedGroup = (goal.people || []).find((p) => p.group && p.delta > 0)?.group;

  if (hasFriendsRule) {
    const n = goal.brief.friendsPlaces;
    const who = peopleGroupLabels[boostedGroup] || 'confirmed friends';
    parts.push(`Up to ${n} Brief ${n === 1 ? 'place' : 'places'} for ${who}.`);
  }
  if (hasNewsLimit) {
    const n = goal.brief.maxOtherNews;
    parts.push(n === 0 ? 'No other news in the Brief.' : `At most ${n} for other news.`);
  }
  if (goal.brief?.explorePlaces !== undefined) {
    const n = goal.brief.explorePlaces;
    if (n === 0) parts.push('New sources in the Brief turned off.');
    else parts.push(`${n} discovery ${n === 1 ? 'place' : 'places'} in the Brief.`);
  }
  for (const { name, delta } of goal.topics || []) {
    if (hasNewsLimit && name.toLowerCase() === 'news' && delta < 0) continue;
    parts.push(`${delta > 0 ? 'Show more' : 'Show less'} ${name}.`);
  }
  for (const { label, sourceKey, delta } of goal.sources || []) {
    parts.push(`${delta > 0 ? 'Show more' : 'Show less'} from ${label || sourceKey}.`);
  }
  for (const entry of goal.people || []) {
    if (hasFriendsRule && entry.group && entry.delta > 0 && entry.group === (boostedGroup || 'friends')) continue;
    const who = peopleGroupLabels[entry.group] || entry.group || entry.personId;
    parts.push(`${entry.delta > 0 ? 'Show more' : 'Show less'} from ${who}.`);
  }
  if (goal.exceptions?.some((e) => e.kind === 'friend_shares_news')) {
    parts.push('A friend sharing news counts as a friend.');
  }
  return parts.join(' ') || goal.text;
}

/** Combine Brief-level rules across all active goals. */
export function activeBriefGoal(goals) {
  const enabled = (goals || []).filter((g) => g.enabled !== false);
  let friendsPlaces;
  let maxOtherNews;
  let explorePlaces;
  for (const g of enabled) {
    if (g.brief?.friendsPlaces !== undefined) friendsPlaces = g.brief.friendsPlaces;
    if (g.brief?.maxOtherNews !== undefined) maxOtherNews = g.brief.maxOtherNews;
    if (g.brief?.explorePlaces !== undefined) explorePlaces = g.brief.explorePlaces;
  }
  if (friendsPlaces === undefined && maxOtherNews === undefined && explorePlaces === undefined) return null;
  return {
    ...(friendsPlaces !== undefined ? { friendsPlaces } : {}),
    ...(maxOtherNews !== undefined ? { maxOtherNews } : {}),
    ...(explorePlaces !== undefined ? { explorePlaces } : {}),
  };
}

function isConfirmedInGroup(group, personMatch, peoplePrefs = {}) {
  if (!personMatch?.personId) return false;
  const pref = peoplePrefs[personMatch.personId] || {};
  const choices = personMatch.choices || {};
  if (pref.notImportant || choices.notImportant) return false;
  if (group === 'family') {
    return Boolean((pref.family || choices.family) && !(pref.notFamily || choices.notFamily));
  }
  if (group === 'important') {
    return Boolean(pref.important || choices.important);
  }
  if (group === 'friends') {
    return Boolean(pref.friend || pref.family || choices.family || pref.important || choices.important);
  }
  return false;
}

function itemMatchesTopic(raw, { topic, subjects = [], sourceTitle = '' }, targetName) {
  const needle = targetName.trim().toLowerCase();
  if (!needle) return false;
  const itemTopic = (topic || '').toLowerCase();
  if (itemTopic && (itemTopic === needle || wordRegex(needle).test(itemTopic))) return true;
  if (subjects.some((s) => String(s).toLowerCase() === needle || wordRegex(needle).test(String(s)))) return true;
  const chips = Array.isArray(raw.chips) ? raw.chips.map((c) => (typeof c === 'string' ? c : c?.label || '')) : [];
  if (chips.some((c) => wordRegex(needle).test(c))) return true;

  if (needle === 'news') {
    if (itemTopic && NEWS_TOPIC_HINTS.has(itemTopic)) return true;
    const srcText = `${sourceTitle} ${raw.sourceLabel || ''}`;
    if (NEWS_SOURCE_RE.test(srcText)) return true;
  }
  const haystack = `${raw.title || ''} ${raw.excerpt || ''} ${sourceTitle} ${raw.sourceLabel || ''}`;
  return wordRegex(needle).test(haystack);
}

/**
 * Evaluate all active goals against a single public item.
 *
 * Returns bounded `delta` (`[-30, 30]`), `isGoalFriend`, `isGoalOtherNews`, and a local `why` line.
 * Respects `friend_shares_news` exception: a confirmed friend sharing news counts as a friend,
 * never as "other news".
 */
export function evaluateItemGoals(raw, { sourceKey, sourceTitle = '', topic = '', subjects = [], personMatch = null, peoplePrefs = {} }, goals = [], onRaisedTopic) {
  const enabled = (goals || []).filter((g) => g.enabled !== false);
  if (!enabled.length || !raw) {
    return { delta: 0, isGoalFriend: false, isGoalOtherNews: false, why: '' };
  }

  let delta = 0;
  let isGoalFriend = false;
  let isGoalOtherNews = false;
  let why = '';

  for (const goal of enabled) {
    const friendCountsOverNews =
      (goal.exceptions || []).some((e) => e.kind === 'friend_shares_news')
      || Boolean(goal.brief?.friendsPlaces > 0)
      || (goal.people || []).some((p) => p.delta > 0);

    // 1. Check people adjustments first (more specific than topic/source).
    let matchedPositiveFriend = false;
    for (const p of goal.people || []) {
      const matched = p.personId
        ? personMatch?.personId === p.personId
        : isConfirmedInGroup(p.group, personMatch, peoplePrefs);
      if (matched) {
        delta += p.delta;
        if (p.delta > 0) {
          matchedPositiveFriend = true;
          isGoalFriend = true;
          why ||= p.group === 'family'
            ? 'From family (your goal).'
            : p.group === 'important'
              ? 'From someone you marked important (your goal).'
              : 'From a confirmed friend (your goal).';
        } else if (p.delta < 0) {
          why ||= 'Lowered by your goal.';
        }
      }
    }

    // Even if goal only specified brief.friendsPlaces without an explicit people[] entry:
    if (!matchedPositiveFriend && goal.brief?.friendsPlaces > 0 && isConfirmedInGroup('friends', personMatch, peoplePrefs)) {
      matchedPositiveFriend = true;
      isGoalFriend = true;
    }

    // 2. Check explicit exceptions (topic / source / person).
    const isExcepted = (goal.exceptions || []).some((exc) => {
      if (exc.kind === 'person') return personMatch?.personId === exc.personId;
      if (exc.kind === 'source') return exc.value && (sourceKey === exc.value || sourceTitle.toLowerCase() === exc.value.toLowerCase());
      if (exc.kind === 'topic') return exc.value && itemMatchesTopic(raw, { topic, subjects, sourceTitle }, exc.value);
      return false;
    });
    if (isExcepted) continue;

    // 3. Source adjustments.
    for (const src of goal.sources || []) {
      const matchesSource =
        src.sourceKey === sourceKey
        || (src.label && sourceTitle.toLowerCase() === src.label.toLowerCase())
        || (raw.alsoIn || []).includes(src.sourceKey);
      if (matchesSource) {
        delta += src.delta;
        why ||= `${src.delta > 0 ? 'Raised' : 'Lowered'} by your goal (${src.label || src.sourceKey}).`;
      }
    }

    // 4. Topic adjustments (skip negative news penalty if a confirmed friend shared it!).
    for (const t of goal.topics || []) {
      if (!itemMatchesTopic(raw, { topic, subjects, sourceTitle }, t.name)) continue;
      const isNewsPenalty = t.name.toLowerCase() === 'news' && t.delta < 0;
      if (isNewsPenalty && matchedPositiveFriend && friendCountsOverNews) {
        // A friend sharing news counts as a friend, never penalised as other news.
        continue;
      }
      delta += t.delta;
      if (t.delta > 0) onRaisedTopic?.(goal, t.name);
      if (isNewsPenalty) {
        isGoalOtherNews = true;
        why ||= 'Lowered by your goal (less news).';
      } else {
        why ||= `${t.delta > 0 ? 'Raised' : 'Lowered'} by your goal (${t.delta > 0 ? 'more' : 'less'} ${t.name}).`;
      }
    }

    // Also classify other news for Brief cap when maxOtherNews is set.
    if (goal.brief?.maxOtherNews !== undefined && !matchedPositiveFriend) {
      if (itemMatchesTopic(raw, { topic, subjects, sourceTitle }, 'news')) {
        isGoalOtherNews = true;
      }
    }
  }

  const [minD, maxD] = GOAL_DELTA_LIMITS.topic;
  const clamped = Math.max(minD, Math.min(maxD, delta));
  return { delta: clamped, isGoalFriend, isGoalOtherNews: isGoalOtherNews && !isGoalFriend, why };
}

/**
 * List confirmed people who qualify for a goal (for person-only preview UI; NEVER sent to agents).
 */
export function qualifyingPeopleForGoal(goal, { peopleList = [], peoplePrefs = {} } = {}) {
  const groups = new Set((goal.people || []).filter((p) => p.group && p.delta > 0).map((p) => p.group));
  const ids = new Set((goal.people || []).filter((p) => p.personId && p.delta > 0).map((p) => p.personId));
  if (goal.brief?.friendsPlaces > 0) groups.add('friends');
  if (!groups.size && !ids.size) return [];

  const matched = [];
  for (const person of peopleList) {
    const pref = peoplePrefs[person.id] || {};
    const choices = person.choices || {};
    if (pref.notImportant || choices.notImportant) continue;
    let reason = '';
    if (ids.has(person.id)) reason = 'Named in goal';
    else if (groups.has('family') && (pref.family || choices.family) && !(pref.notFamily || choices.notFamily)) reason = 'Confirmed family';
    else if (groups.has('important') && (pref.important || choices.important)) reason = 'Marked important';
    else if (groups.has('friends')) {
      if (pref.friend) reason = 'Confirmed friend';
      else if ((pref.family || choices.family) && !(pref.notFamily || choices.notFamily)) reason = 'Confirmed family';
      else if (pref.important || choices.important) reason = 'Marked important';
    }
    if (reason) matched.push({ id: person.id, name: person.name, reason });
  }
  return matched;
}

const MAX_PROMPT_GOALS = 10;

/**
 * Privacy gate for goals: private, local-only, No AI, unapproved, person-ID-specific,
 * private-source, or private-name goals NEVER enter any agent prompt.
 */
export function isPrivateGoal(goal, { door, privateNames } = {}) {
  if (!goal || typeof goal !== 'object') return true;
  if (goal.enabled === false || goal.proposed === true) return true;
  if (goal.private || goal.isPrivate || goal.noAi || goal.localOnly) return true;
  if ((goal.people || []).some((p) => Boolean(p.personId))) return true;
  if ((goal.exceptions || []).some((e) => e.kind === 'person')) return true;
  if (door && (goal.sources || []).some((s) => s.sourceKey && !door.seesSource?.(s.sourceKey))) return true;
  if (privateNames?.areIn?.(goal.text || '')) return true;
  return false;
}

/**
 * Approved, non-private goal texts safe to include in the ranking prompt.
 * Never includes people names, person IDs, private goals, or unapproved proposals.
 */
export function publicGoalsForPrompt(goals, options = {}) {
  const texts = [];
  for (const goal of goals || []) {
    if (isPrivateGoal(goal, options)) continue;
    const text = cleanLine(String(goal.text || ''), 240);
    if (text && !texts.includes(text)) texts.push(text);
    if (texts.length >= MAX_PROMPT_GOALS) break;
  }
  return texts;
}

/** Deterministic hash of approved non-private goal texts for cache invalidation. */
export function goalsPromptHash(goalTexts) {
  if (!Array.isArray(goalTexts) || !goalTexts.length) return '';
  return contentHash(JSON.stringify([...goalTexts].sort()));
}

/**
 * Ask the agent to score public items with approved, non-private goal texts via the shared layer.
 * Falls back immediately to `evaluateItemGoals` when the agent is absent, over budget, slow,
 * or when the goal/items are private.
 *
 * @param {{
 *   items: any[],
 *   goals: any[],
 *   reader?: { interests?: string[], less?: string[] },
 *   agentFirst?: ReturnType<typeof createAgentFirst>,
 *   askAi?: Function,
 *   door?: any,
 *   store?: any,
 *   privateNames?: { areIn: (text: string) => boolean },
 *   timeoutMs?: number,
 *   sourceNameOf?: (item: any) => string,
 *   fallbackEval?: (item: any) => { delta: number, isGoalFriend: boolean, isGoalOtherNews: boolean, why: string },
 * }} options
 */
export async function applyGoalsAgentFirst({
  items = [],
  goals = [],
  reader = { interests: [], less: [] },
  agentFirst,
  askAi,
  door = null,
  store = null,
  privateNames = null,
  timeoutMs,
  sourceNameOf = (item) => item.sourceLabel || '',
  isFriendOf = () => false,
  fallbackEval = (item) => evaluateItemGoals(item, { sourceKey: item.feedUrl || item.sourceId || '', sourceTitle: sourceNameOf(item) }, goals),
}) {
  const goalTexts = publicGoalsForPrompt(goals, { door, privateNames });
  const { allowed, blocked } = filterPublicForAgent(items, { door, store });

  const runFallback = (reason = 'local') => {
    const evaluations = new Map();
    for (const item of items) {
      evaluations.set(item.id, fallbackEval(item));
    }
    return { source: reason === 'local' ? 'local' : 'fallback', reason, scores: new Map(), evaluations, goalTexts, blocked, fallback: null };
  };

  if (!goalTexts.length || !allowed.length || !askAi) {
    return runFallback(!goalTexts.length ? 'local' : 'absent');
  }

  const gHash = goalsPromptHash(goalTexts);
  const scope = `goals:${gHash}`;
  const runner = agentFirst || createAgentFirst({ door, store, ...(timeoutMs !== undefined ? { timeoutMs } : {}) });
  const itemHash = (item) => contentHash({ title: item.title, excerpt: item.excerpt, body: item.body, sourceLabel: sourceNameOf(item), goalsHash: gHash });

  const outcome = await runner.run({
    area: 'goals',
    job: 'read',
    scope,
    items: allowed,
    hashOf: itemHash,
    door,
    allowWeakOrLocal: true,
    ask: async ({ pending, signal }) => {
      const batch = pending.map(({ item }) => ({
        id: item.id,
        kind: item.kind || 'reading',
        source: sourceNameOf(item),
        title: item.title || '',
        text: itemText(item),
        ...(isFriendOf(item) ? { fromFriend: true } : {}),
      }));
      const { text, by } = await askAi(
        'read',
        {
          ids: batch.map(({ id }) => id),
          systemPrompt: SYSTEM_PROMPT,
          prompt: buildPrompt(batch, { interests: reader.interests || [], less: reader.less || [], goals: goalTexts }),
          schema: ANSWER_SCHEMA,
          signal,
        },
        { isAsked: true, fallbackOnError: true },
      );
      const answers = readAnswer(text, batch, reader.interests || []);
      const fresh = new Map();
      answers.forEach((answer, idx) => {
        if (!answer) return;
        const entry = pending[idx];
        const scored = { score: answer.score, why: answer.why || '', by: by || 'agent', goalsHash: gHash };
        runner.setCached(scope, entry.item.id, entry.hash, scored, by || 'agent');
        fresh.set(entry.item.id, scored);
      });
      if (!fresh.size) throw new Error('Agent returned no usable goal scores.');
      return fresh;
    },
    fallback: () => {
      const evaluations = new Map();
      for (const item of items) evaluations.set(item.id, fallbackEval(item));
      return evaluations;
    },
  });

  if (outcome.source === 'fallback') {
    return { source: 'fallback', reason: outcome.reason, scores: new Map(), evaluations: outcome.value, goalTexts, blocked, fallback: outcome.fallback };
  }

  const scores = new Map(outcome.cached);
  if (outcome.value instanceof Map) {
    for (const [id, scored] of outcome.value) scores.set(id, scored);
  }
  return { source: outcome.source, reason: null, scores, evaluations: new Map(), goalTexts, blocked, fallback: null };
}

/**
 * Truthful preview summary when the agent applied a candidate goal, using ONLY the existing
 * `describeGoal` templates (zero new strings). Only describes the clauses whose effect the
 * agent actually produced in the previewed Brief/Feed order.
 */
export function describeAgentAppliedGoal(candidateGoal, { briefAfter = [], beforeFeedPos = new Map(), afterFeedPos = new Map(), itemsById = new Map(), metaById = new Map() } = {}) {
  const movedUp = (id) => {
    const before = beforeFeedPos.get(id);
    const after = afterFeedPos.get(id);
    return Number.isFinite(before) && Number.isFinite(after) && after < before;
  };
  const movedDown = (id) => {
    const before = beforeFeedPos.get(id);
    const after = afterFeedPos.get(id);
    return Number.isFinite(before) && Number.isFinite(after) && after > before;
  };
  const inBrief = new Set(briefAfter.map((entry) => entry.id));
  const anyMovement = [...afterFeedPos.keys()].some((id) => beforeFeedPos.get(id) !== afterFeedPos.get(id));
  if (!anyMovement) return describeGoal(candidateGoal);

  const observed = { id: candidateGoal.id, text: candidateGoal.text, enabled: true };
  const brief = {};

  if (candidateGoal.brief?.friendsPlaces > 0) {
    const friendEntries = briefAfter.filter((entry) => entry.isFriend);
    const friendRose = [...afterFeedPos.keys()].some((id) => metaById.get(id)?.isGoalFriend && (movedUp(id) || inBrief.has(id)));
    if (friendEntries.length > 0 && friendRose) brief.friendsPlaces = Math.min(candidateGoal.brief.friendsPlaces, friendEntries.length);
  }
  if (candidateGoal.brief?.maxOtherNews !== undefined) {
    const newsEntries = briefAfter.filter((entry) => entry.isOtherNews);
    const newsDropped = [...afterFeedPos.keys()].some((id) => metaById.get(id)?.isGoalOtherNews && movedDown(id));
    if (newsDropped || newsEntries.length <= candidateGoal.brief.maxOtherNews) {
      brief.maxOtherNews = newsEntries.length;
    }
  }
  if (candidateGoal.brief?.explorePlaces !== undefined) {
    brief.explorePlaces = candidateGoal.brief.explorePlaces;
  }
  if (Object.keys(brief).length) observed.brief = brief;

  const topics = (candidateGoal.topics || []).filter((t) => {
    for (const [id, raw] of itemsById) {
      const meta = metaById.get(id) || {};
      if (!itemMatchesTopic(raw, { topic: meta.topic || '', subjects: meta.subjects || [], sourceTitle: meta.sourceTitle || '' }, t.name)) continue;
      if ((t.delta > 0 && (movedUp(id) || inBrief.has(id))) || (t.delta < 0 && movedDown(id))) return true;
    }
    return false;
  });
  if (topics.length) observed.topics = topics;

  const sources = (candidateGoal.sources || []).filter((src) => {
    for (const [id, raw] of itemsById) {
      const meta = metaById.get(id) || {};
      const match = src.sourceKey === meta.sourceKey || (src.label && (meta.sourceTitle || '').toLowerCase() === src.label.toLowerCase());
      if (!match) continue;
      if ((src.delta > 0 && (movedUp(id) || inBrief.has(id))) || (src.delta < 0 && movedDown(id))) return true;
    }
    return false;
  });
  if (sources.length) observed.sources = sources;

  const people = (candidateGoal.people || []).filter((p) => {
    for (const [id] of itemsById) {
      const meta = metaById.get(id) || {};
      if (!meta.isGoalFriend) continue;
      if ((p.delta > 0 && (movedUp(id) || inBrief.has(id))) || (p.delta < 0 && movedDown(id))) return true;
    }
    return false;
  });
  if (people.length) observed.people = people;

  if (candidateGoal.exceptions?.some((e) => e.kind === 'friend_shares_news')) {
    const friendNewsKept = briefAfter.some((entry) => {
      if (!entry.isFriend) return false;
      const raw = itemsById.get(entry.id);
      const meta = metaById.get(entry.id) || {};
      return raw && itemMatchesTopic(raw, { topic: meta.topic || '', subjects: meta.subjects || [], sourceTitle: meta.sourceTitle || '' }, 'news');
    });
    if (friendNewsKept) observed.exceptions = candidateGoal.exceptions.filter((e) => e.kind === 'friend_shares_news');
  }

  return describeGoal(observed);
}

/**
 * Comms-approved knock-on reason lines for L6 goal preview (`words-l6-2026-12-15.md`):
 * - Move up: `Moved up as {category} moved down.` / `Moved up as other items moved down.`
 * - Move down: `Moved down as {category} moved up.` / `Moved down as other items moved up.`
 *
 * @param {'up' | 'down'} direction
 * @param {any} candidateGoal
 * @param {{ hasOtherNewsDown?: boolean, hasFriendsUp?: boolean }} [context]
 */
export function knockOnReason(direction, candidateGoal, { hasOtherNewsDown = false, hasFriendsUp = false } = {}) {
  if (direction === 'up') {
    const loweredTopics = (candidateGoal?.topics || []).filter((t) => t.delta < 0).map((t) => t.name.toLowerCase());
    if (hasOtherNewsDown || candidateGoal?.brief?.maxOtherNews !== undefined || loweredTopics.includes('news')) {
      return 'Moved up as news moved down.';
    }
    if (loweredTopics.length === 1) return `Moved up as ${loweredTopics[0]} moved down.`;
    return 'Moved up as other items moved down.';
  }
  const boostedGroup = (candidateGoal?.people || []).find((p) => p.group && p.delta > 0)?.group;
  if (hasFriendsUp || candidateGoal?.brief?.friendsPlaces > 0 || boostedGroup) {
    const category = boostedGroup === 'family' ? 'family' : boostedGroup === 'important' ? 'important people' : 'friends';
    return `Moved down as ${category} moved up.`;
  }
  const raisedTopics = (candidateGoal?.topics || []).filter((t) => t.delta > 0).map((t) => t.name.toLowerCase());
  if (raisedTopics.length === 1) return `Moved down as ${raisedTopics[0]} moved up.`;
  return 'Moved down as other items moved up.';
}
