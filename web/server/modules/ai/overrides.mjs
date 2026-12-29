/**
 * Versioned JSONC overrides under the Counterphase data folder (L6).
 *
 * - `algorithm.jsonc`: weights and learning mode (`on` | `paused` | `off`).
 * - `rules.jsonc`: local goals and exceptions.
 * - `people.jsonc`: explicit preferences keyed ONLY by opaque local person IDs (`per-...`).
 *   Identities and behavioural evidence stay in the database.
 *
 * Security & safety invariants:
 * - No setting in any override file can widen access or raise spending limits.
 * - Ranges, references and conflicts are strictly validated before anything takes effect.
 * - On error, the last good version stays active and the error is shown.
 * - Up to 50 settings revisions are kept for Undo.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { CounterphaseError } from '../../errors.mjs';
import { JsonFile } from '../../storage.mjs';
import { cleanLine } from '../../text.mjs';
import { algorithm, LIMITS, stripJsonc } from './algorithm.mjs';

export const OVERRIDE_FILES = Object.freeze(['algorithm.jsonc', 'rules.jsonc', 'people.jsonc']);
export const MAX_OVERRIDE_REVISIONS = 50;
export const MAX_GOALS = 20;
export const MAX_GOAL_ITEMS = 20;
export const MAX_TOP_EXCEPTIONS = 50;
export const GOAL_DELTA_LIMITS = Object.freeze({
  topic: [-30, 30],
  source: [-30, 30],
  person: [-20, 20],
  friendsPlaces: [0, 8],
  maxOtherNews: [0, 15],
  explorePlaces: [0, 4],
});

const LEARNING_MODES = Object.freeze(['on', 'paused', 'off']);
const PEOPLE_GROUPS = Object.freeze(['friends', 'family', 'important']);
const PEOPLE_PREF_KEYS = Object.freeze(['important', 'notImportant', 'family', 'notFamily', 'friend']);
const EXCEPTION_KINDS = Object.freeze(['friend_shares_news', 'topic', 'source', 'person']);

const GOAL_ID_RE = /^goal-[a-z0-9_-]{1,48}$/;
const EXC_ID_RE = /^exc-[a-z0-9_-]{1,48}$/;
const PERSON_ID_RE = /^per-[a-f0-9]{8,32}$/;
const LINK_OR_HTML_RE = /:\/\/|\bwww\.|<\/?[a-z!]/i;

/**
 * Keys that are NEVER allowed anywhere in an override file because they could widen access,
 * alter privacy/permissions, expose secrets or raise AI/X spending limits.
 */
const FORBIDDEN_KEYS = new Set([
  'ai',
  'aibackup',
  'aibudget',
  'aifor',
  'aimode',
  'access',
  'account',
  'accounts',
  'agentaccess',
  'agents',
  'allow',
  'allowai',
  'allowcloud',
  'apikey',
  'approve',
  'approveagent',
  'autoapprove',
  'budget',
  'budgetusd',
  'canread',
  'cloud',
  'credentials',
  'dailyitems',
  'dailyopened',
  'door',
  'doors',
  'key',
  'keys',
  'limitusd',
  'monthly',
  'noai',
  'password',
  'permission',
  'permissions',
  'privacy',
  'private',
  'secret',
  'secrets',
  'share',
  'sharewithagent',
  'spend',
  'spending',
  'spendlimit',
  'token',
  'tokens',
  'unmute',
  'usespage',
  'xlimit',
]);

const HEADERS = Object.freeze({
  'algorithm.jsonc': [
    '// Counterphase algorithm overrides (local only).',
    '// Put changed weights and learning mode ("on", "paused", or "off") here.',
    '// Overrides cannot widen access or raise spending limits.',
  ].join('\n'),
  'rules.jsonc': [
    '// Counterphase local goals and exceptions (local only).',
    '// Goals rank below privacy, rules and explicit choices, and above habits.',
  ].join('\n'),
  'people.jsonc': [
    '// Counterphase explicit people preferences by opaque local ID (local only).',
    '// Identities and evidence stay in the database.',
  ].join('\n'),
});

const isRecord = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

function fail(file, message, code = 'invalid_request') {
  throw new CounterphaseError(`${file}: ${message}`, code);
}

/** Recursively block any key that could widen access or raise spending limits. */
function rejectForbiddenKeys(value, file, trail = '') {
  if (Array.isArray(value)) {
    value.forEach((entry, idx) => rejectForbiddenKeys(entry, file, `${trail}[${idx}]`));
    return;
  }
  if (!isRecord(value)) return;
  for (const [k, v] of Object.entries(value)) {
    const here = trail ? `${trail}.${k}` : k;
    const lowered = k.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (FORBIDDEN_KEYS.has(lowered)) {
      fail(file, `Overrides can’t widen access or raise spending limits (“${here}” isn’t allowed).`, 'not_allowed');
    }
    rejectForbiddenKeys(v, file, here);
  }
}

export function parseJsoncObject(text, file) {
  if (typeof text !== 'string' || !text.trim()) fail(file, 'file is empty.');
  if (text.length > 200_000) fail(file, 'file is too large.');
  let parsed;
  try {
    parsed = JSON.parse(stripJsonc(text));
  } catch (err) {
    fail(file, `invalid JSONC: ${err.message}`);
  }
  if (!isRecord(parsed)) fail(file, 'must be a JSON object.');
  rejectForbiddenKeys(parsed, file);
  if (parsed.counterphase !== 1) fail(file, 'must start with "counterphase": 1.');
  return parsed;
}

/** Deep-merge partial weight overrides onto the standard algorithm weights. */
export function mergeWeights(standard, partial = {}) {
  const out = {};
  for (const [group, fields] of Object.entries(standard)) {
    out[group] = { ...fields, ...(isRecord(partial?.[group]) ? partial[group] : {}) };
  }
  return out;
}

/** Validate a partial `weights` object against LIMITS and cross-field constraints. */
export function validateWeightsOverride(weights, file, standard = algorithm()) {
  if (weights === undefined) return {};
  if (!isRecord(weights)) fail(file, '"weights" must be an object.');
  const clean = {};
  for (const [group, fields] of Object.entries(weights)) {
    if (!Object.hasOwn(LIMITS, group)) fail(file, `"weights.${group}" is not known.`);
    if (!isRecord(fields)) fail(file, `"weights.${group}" must be an object.`);
    clean[group] = {};
    for (const [name, num] of Object.entries(fields)) {
      if (!Object.hasOwn(LIMITS[group], name)) fail(file, `"weights.${group}.${name}" is not known.`);
      const [least, most] = LIMITS[group][name];
      if (!isFiniteNumber(num) || num < least || num > most) {
        fail(file, `"weights.${group}.${name}" must be a number from ${least} to ${most}.`);
      }
      clean[group][name] = num;
    }
  }
  const merged = mergeWeights(standard, clean);
  checkWeightConflicts(merged, file);
  return clean;
}

function checkWeightConflicts(merged, file) {
  if (merged.visit.readShare > merged.visit.finishedShare) {
    fail(file, 'conflict: "visit.readShare" cannot be greater than "visit.finishedShare".');
  }
  if (merged.visit.glanceSeconds > merged.visit.leftSeconds) {
    fail(file, 'conflict: "visit.glanceSeconds" cannot be greater than "visit.leftSeconds".');
  }
  if (merged.visit.teaserReadSeconds > merged.visit.teaserFinishedSeconds) {
    fail(file, 'conflict: "visit.teaserReadSeconds" cannot be greater than "visit.teaserFinishedSeconds".');
  }
  if (merged.page.leastTop > merged.page.top) {
    fail(file, 'conflict: "page.leastTop" cannot be greater than "page.top".');
  }
  if (merged.page.top > merged.page.items) {
    fail(file, 'conflict: "page.top" cannot be greater than "page.items".');
  }
  if (merged.page.newPlaces > merged.page.items) {
    fail(file, 'conflict: "page.newPlaces" cannot be greater than "page.items".');
  }
  if (merged.page.wantedPlaces > merged.page.items) {
    fail(file, 'conflict: "page.wantedPlaces" cannot be greater than "page.items".');
  }
  if (merged.page.mostPerSubject > merged.page.mostPerLikedSubject) {
    fail(file, 'conflict: "page.mostPerSubject" cannot be greater than "page.mostPerLikedSubject".');
  }
  if (merged.habits.sourcePoints > merged.habits.togetherPoints) {
    fail(file, 'conflict: "habits.sourcePoints" cannot be greater than "habits.togetherPoints".');
  }
  if (merged.habits.topicPoints > merged.habits.togetherPoints) {
    fail(file, 'conflict: "habits.topicPoints" cannot be greater than "habits.togetherPoints".');
  }
  if (merged.people.maxPoints > merged.people.togetherPoints) {
    fail(file, 'conflict: "people.maxPoints" cannot be greater than "people.togetherPoints".');
  }
}

export function validateAlgorithmOverride(text, { standard = algorithm() } = {}) {
  const file = 'algorithm.jsonc';
  const parsed = parseJsoncObject(text, file);
  const allowed = new Set(['counterphase', 'mode', 'weights']);
  for (const k of Object.keys(parsed)) {
    if (!allowed.has(k)) fail(file, `"${k}" is not allowed in ${file}.`);
  }
  let mode;
  if (parsed.mode !== undefined) {
    if (typeof parsed.mode !== 'string' || !LEARNING_MODES.includes(parsed.mode)) {
      fail(file, '"mode" must be "on", "paused", or "off".');
    }
    mode = parsed.mode;
  }
  const weights = validateWeightsOverride(parsed.weights, file, standard);
  return { counterphase: 1, ...(mode ? { mode } : {}), weights };
}

function validateException(raw, file, loc, { hasPersonId, goalIds } = {}) {
  if (!isRecord(raw)) fail(file, `${loc} must be an object.`);
  const allowed = new Set(['id', 'goalId', 'kind', 'value', 'personId', 'note']);
  for (const k of Object.keys(raw)) if (!allowed.has(k)) fail(file, `${loc}.${k} is not allowed.`);
  if (raw.id !== undefined && (typeof raw.id !== 'string' || !EXC_ID_RE.test(raw.id))) {
    fail(file, `${loc}.id must match exc-...`);
  }
  if (raw.goalId !== undefined) {
    if (typeof raw.goalId !== 'string' || !GOAL_ID_RE.test(raw.goalId)) fail(file, `${loc}.goalId is not valid.`);
    if (goalIds && !goalIds.has(raw.goalId)) fail(file, `${loc}.goalId references unknown goal "${raw.goalId}".`);
  }
  if (typeof raw.kind !== 'string' || !EXCEPTION_KINDS.includes(raw.kind)) {
    fail(file, `${loc}.kind must be one of: ${EXCEPTION_KINDS.join(', ')}.`);
  }
  const clean = { ...(raw.id ? { id: raw.id } : {}), ...(raw.goalId ? { goalId: raw.goalId } : {}), kind: raw.kind };
  if (raw.kind === 'person') {
    if (typeof raw.personId !== 'string' || !PERSON_ID_RE.test(raw.personId)) {
      fail(file, `${loc}.personId must be an opaque local person ID (per-...).`);
    }
    if (hasPersonId && !hasPersonId(raw.personId)) {
      fail(file, `${loc}.personId references unknown person "${raw.personId}".`);
    }
    clean.personId = raw.personId;
  } else if (raw.kind === 'topic' || raw.kind === 'source') {
    const val = cleanLine(String(raw.value ?? ''), 200);
    if (!val || LINK_OR_HTML_RE.test(val)) fail(file, `${loc}.value must be plain text.`);
    clean.value = val;
  }
  if (raw.note !== undefined) {
    const note = cleanLine(String(raw.note), 160);
    if (LINK_OR_HTML_RE.test(note)) fail(file, `${loc}.note must be plain text.`);
    if (note) clean.note = note;
  }
  return clean;
}

export function validateGoalObject(raw, file, loc, { hasPersonId, standard = algorithm(), effectiveWeights = standard } = {}) {
  if (!isRecord(raw)) fail(file, `${loc} must be an object.`);
  rejectForbiddenKeys(raw, file, loc);
  const allowed = new Set(['id', 'text', 'enabled', 'localOnly', 'createdAt', 'brief', 'topics', 'sources', 'people', 'weights', 'exceptions']);
  for (const k of Object.keys(raw)) if (!allowed.has(k)) fail(file, `${loc}.${k} is not allowed.`);

  if (typeof raw.id !== 'string' || !GOAL_ID_RE.test(raw.id)) fail(file, `${loc}.id must match goal-...`);
  const text = cleanLine(String(raw.text ?? ''), 240);
  if (!text || LINK_OR_HTML_RE.test(text)) fail(file, `${loc}.text must be plain words (1 to 240 characters, no links).`);
  const enabled = raw.enabled === undefined ? true : raw.enabled;
  if (typeof enabled !== 'boolean') fail(file, `${loc}.enabled must be true or false.`);
  if (raw.localOnly !== undefined && typeof raw.localOnly !== 'boolean') fail(file, `${loc}.localOnly must be true or false.`);
  const createdAt = raw.createdAt === undefined ? 0 : raw.createdAt;
  if (!Number.isSafeInteger(createdAt) || createdAt < 0) fail(file, `${loc}.createdAt must be a timestamp.`);

  const goal = { id: raw.id, text, enabled, ...(raw.localOnly ? { localOnly: true } : {}), createdAt };

  if (raw.brief !== undefined) {
    if (!isRecord(raw.brief)) fail(file, `${loc}.brief must be an object.`);
    const briefAllowed = new Set(['friendsPlaces', 'maxOtherNews', 'explorePlaces']);
    for (const k of Object.keys(raw.brief)) if (!briefAllowed.has(k)) fail(file, `${loc}.brief.${k} is not allowed.`);
    const brief = {};
    for (const field of ['friendsPlaces', 'maxOtherNews', 'explorePlaces']) {
      if (raw.brief[field] === undefined) continue;
      const [lo, hi] = GOAL_DELTA_LIMITS[field];
      const n = raw.brief[field];
      if (!Number.isInteger(n) || n < lo || n > hi) fail(file, `${loc}.brief.${field} must be a whole number from ${lo} to ${hi}.`);
      brief[field] = n;
    }
    if (brief.friendsPlaces !== undefined && brief.friendsPlaces > effectiveWeights.page.items) {
      fail(file, `conflict: ${loc}.brief.friendsPlaces (${brief.friendsPlaces}) exceeds Brief size (${effectiveWeights.page.items}).`);
    }
    if (Object.keys(brief).length) goal.brief = brief;
  }

  if (raw.topics !== undefined) {
    if (!Array.isArray(raw.topics) || raw.topics.length > MAX_GOAL_ITEMS) fail(file, `${loc}.topics must be a list of at most ${MAX_GOAL_ITEMS} items.`);
    const seen = new Set();
    goal.topics = raw.topics.map((entry, idx) => {
      if (!isRecord(entry)) fail(file, `${loc}.topics[${idx}] must be an object.`);
      for (const k of Object.keys(entry)) if (!['name', 'delta'].includes(k)) fail(file, `${loc}.topics[${idx}].${k} is not allowed.`);
      const name = cleanLine(String(entry.name ?? ''), 80);
      if (!name || LINK_OR_HTML_RE.test(name)) fail(file, `${loc}.topics[${idx}].name must be plain text.`);
      const key = name.toLowerCase();
      if (seen.has(key)) fail(file, `conflict: ${loc}.topics lists "${name}" twice.`);
      seen.add(key);
      const [lo, hi] = GOAL_DELTA_LIMITS.topic;
      if (!isFiniteNumber(entry.delta) || entry.delta < lo || entry.delta > hi) {
        fail(file, `${loc}.topics[${idx}].delta must be between ${lo} and ${hi}.`);
      }
      return { name, delta: entry.delta };
    });
  }

  if (raw.sources !== undefined) {
    if (!Array.isArray(raw.sources) || raw.sources.length > MAX_GOAL_ITEMS) fail(file, `${loc}.sources must be a list of at most ${MAX_GOAL_ITEMS} items.`);
    const seen = new Set();
    goal.sources = raw.sources.map((entry, idx) => {
      if (!isRecord(entry)) fail(file, `${loc}.sources[${idx}] must be an object.`);
      for (const k of Object.keys(entry)) if (!['sourceKey', 'label', 'delta'].includes(k)) fail(file, `${loc}.sources[${idx}].${k} is not allowed.`);
      const sourceKey = cleanLine(String(entry.sourceKey ?? ''), 300);
      if (!sourceKey) fail(file, `${loc}.sources[${idx}].sourceKey is required.`);
      const key = sourceKey.toLowerCase();
      if (seen.has(key)) fail(file, `conflict: ${loc}.sources lists "${sourceKey}" twice.`);
      seen.add(key);
      const [lo, hi] = GOAL_DELTA_LIMITS.source;
      if (!isFiniteNumber(entry.delta) || entry.delta < lo || entry.delta > hi) {
        fail(file, `${loc}.sources[${idx}].delta must be between ${lo} and ${hi}.`);
      }
      const label = entry.label ? cleanLine(String(entry.label), 120) : undefined;
      return { sourceKey, ...(label ? { label } : {}), delta: entry.delta };
    });
  }

  if (raw.people !== undefined) {
    if (!Array.isArray(raw.people) || raw.people.length > MAX_GOAL_ITEMS) fail(file, `${loc}.people must be a list of at most ${MAX_GOAL_ITEMS} items.`);
    const seen = new Set();
    goal.people = raw.people.map((entry, idx) => {
      if (!isRecord(entry)) fail(file, `${loc}.people[${idx}] must be an object.`);
      for (const k of Object.keys(entry)) if (!['group', 'personId', 'delta'].includes(k)) fail(file, `${loc}.people[${idx}].${k} is not allowed.`);
      const hasGroup = entry.group !== undefined;
      const hasId = entry.personId !== undefined;
      if (hasGroup === hasId) fail(file, `${loc}.people[${idx}] must specify either "group" or "personId".`);
      let dedupe;
      const clean = {};
      if (hasGroup) {
        if (typeof entry.group !== 'string' || !PEOPLE_GROUPS.includes(entry.group)) {
          fail(file, `${loc}.people[${idx}].group must be one of: ${PEOPLE_GROUPS.join(', ')}.`);
        }
        clean.group = entry.group;
        dedupe = `group:${entry.group}`;
      } else {
        if (typeof entry.personId !== 'string' || !PERSON_ID_RE.test(entry.personId)) {
          fail(file, `${loc}.people[${idx}].personId must be an opaque local person ID (per-...).`);
        }
        if (hasPersonId && !hasPersonId(entry.personId)) {
          fail(file, `${loc}.people[${idx}].personId references unknown person "${entry.personId}".`);
        }
        clean.personId = entry.personId;
        dedupe = `id:${entry.personId}`;
      }
      if (seen.has(dedupe)) fail(file, `conflict: ${loc}.people lists "${dedupe}" twice.`);
      seen.add(dedupe);
      const [lo, hi] = GOAL_DELTA_LIMITS.person;
      if (!isFiniteNumber(entry.delta) || entry.delta < lo || entry.delta > hi) {
        fail(file, `${loc}.people[${idx}].delta must be between ${lo} and ${hi}.`);
      }
      clean.delta = entry.delta;
      return clean;
    });
  }

  if (raw.weights !== undefined) {
    const cleanWeights = validateWeightsOverride(raw.weights, file, effectiveWeights);
    if (Object.keys(cleanWeights).length) goal.weights = cleanWeights;
  }

  if (raw.exceptions !== undefined) {
    if (!Array.isArray(raw.exceptions) || raw.exceptions.length > MAX_GOAL_ITEMS) {
      fail(file, `${loc}.exceptions must be a list of at most ${MAX_GOAL_ITEMS} items.`);
    }
    goal.exceptions = raw.exceptions.map((entry, idx) => validateException(entry, file, `${loc}.exceptions[${idx}]`, { hasPersonId }));
  }

  return goal;
}

export function validateRulesOverride(text, { hasPersonId, standard = algorithm(), effectiveWeights = standard } = {}) {
  const file = 'rules.jsonc';
  const parsed = parseJsoncObject(text, file);
  const allowed = new Set(['counterphase', 'goals', 'exceptions']);
  for (const k of Object.keys(parsed)) if (!allowed.has(k)) fail(file, `"${k}" is not allowed in ${file}.`);

  const rawGoals = parsed.goals === undefined ? [] : parsed.goals;
  if (!Array.isArray(rawGoals) || rawGoals.length > MAX_GOALS) fail(file, `"goals" must be a list of at most ${MAX_GOALS} items.`);
  const goalIds = new Set();
  const goals = rawGoals.map((entry, idx) => {
    const goal = validateGoalObject(entry, file, `goals[${idx}]`, { hasPersonId, standard, effectiveWeights });
    if (goalIds.has(goal.id)) fail(file, `conflict: duplicate goal id "${goal.id}".`);
    goalIds.add(goal.id);
    return goal;
  });

  // Cross-goal conflict detection among enabled goals.
  const topicSigns = new Map();
  const sourceSigns = new Map();
  const peopleSigns = new Map();
  let seenFriendsPlaces;
  let seenMaxOtherNews;
  for (const goal of goals) {
    if (!goal.enabled) continue;
    for (const { name, delta } of goal.topics || []) {
      const k = name.toLowerCase();
      const sign = Math.sign(delta);
      if (sign !== 0) {
        if (topicSigns.has(k) && topicSigns.get(k) !== sign) {
          fail(file, `conflict: enabled goals give opposing directions for topic "${name}".`);
        }
        topicSigns.set(k, sign);
      }
    }
    for (const { sourceKey, delta } of goal.sources || []) {
      const k = sourceKey.toLowerCase();
      const sign = Math.sign(delta);
      if (sign !== 0) {
        if (sourceSigns.has(k) && sourceSigns.get(k) !== sign) {
          fail(file, `conflict: enabled goals give opposing directions for source "${sourceKey}".`);
        }
        sourceSigns.set(k, sign);
      }
    }
    for (const entry of goal.people || []) {
      const k = entry.group ? `group:${entry.group}` : `id:${entry.personId}`;
      const sign = Math.sign(entry.delta);
      if (sign !== 0) {
        if (peopleSigns.has(k) && peopleSigns.get(k) !== sign) {
          fail(file, `conflict: enabled goals give opposing directions for "${entry.group || entry.personId}".`);
        }
        peopleSigns.set(k, sign);
      }
    }
    if (goal.brief?.friendsPlaces !== undefined) {
      if (seenFriendsPlaces !== undefined && seenFriendsPlaces !== goal.brief.friendsPlaces) {
        fail(file, `conflict: enabled goals set different Brief friend places (${seenFriendsPlaces} vs ${goal.brief.friendsPlaces}).`);
      }
      seenFriendsPlaces = goal.brief.friendsPlaces;
    }
    if (goal.brief?.maxOtherNews !== undefined) {
      if (seenMaxOtherNews !== undefined && seenMaxOtherNews !== goal.brief.maxOtherNews) {
        fail(file, `conflict: enabled goals set different Brief news limits (${seenMaxOtherNews} vs ${goal.brief.maxOtherNews}).`);
      }
      seenMaxOtherNews = goal.brief.maxOtherNews;
    }
  }

  const rawExceptions = parsed.exceptions === undefined ? [] : parsed.exceptions;
  if (!Array.isArray(rawExceptions) || rawExceptions.length > MAX_TOP_EXCEPTIONS) {
    fail(file, `"exceptions" must be a list of at most ${MAX_TOP_EXCEPTIONS} items.`);
  }
  const excIds = new Set();
  const exceptions = rawExceptions.map((entry, idx) => {
    const exc = validateException(entry, file, `exceptions[${idx}]`, { hasPersonId, goalIds });
    if (exc.id) {
      if (excIds.has(exc.id)) fail(file, `conflict: duplicate exception id "${exc.id}".`);
      excIds.add(exc.id);
    }
    return exc;
  });

  return { counterphase: 1, goals, exceptions };
}

export function validatePeopleOverride(text, { hasPersonId } = {}) {
  const file = 'people.jsonc';
  const parsed = parseJsoncObject(text, file);
  const allowed = new Set(['counterphase', 'preferences']);
  for (const k of Object.keys(parsed)) if (!allowed.has(k)) fail(file, `"${k}" is not allowed in ${file}.`);

  const rawPrefs = parsed.preferences === undefined ? {} : parsed.preferences;
  if (!isRecord(rawPrefs)) fail(file, '"preferences" must be an object keyed by opaque local person ID.');
  const preferences = {};
  for (const [personId, entry] of Object.entries(rawPrefs)) {
    if (!PERSON_ID_RE.test(personId)) {
      fail(file, `people.jsonc must use opaque local person IDs (per-...), never names or addresses (got "${personId}").`);
    }
    if (hasPersonId && !hasPersonId(personId)) {
      fail(file, `unknown person reference "${personId}".`);
    }
    if (!isRecord(entry)) fail(file, `preferences["${personId}"] must be an object.`);
    const clean = {};
    for (const [k, v] of Object.entries(entry)) {
      if (!PEOPLE_PREF_KEYS.includes(k)) fail(file, `preferences["${personId}"].${k} is not allowed.`);
      if (typeof v !== 'boolean') fail(file, `preferences["${personId}"].${k} must be true or false.`);
      clean[k] = v;
    }
    if (clean.important && clean.notImportant) {
      fail(file, `conflict: "${personId}" cannot be both important and notImportant.`);
    }
    if (clean.family && clean.notFamily) {
      fail(file, `conflict: "${personId}" cannot be both family and notFamily.`);
    }
    preferences[personId] = clean;
  }
  return { counterphase: 1, preferences };
}

export function formatOverrideJsonc(file, value) {
  return `${HEADERS[file]}\n${JSON.stringify(value, null, 2)}\n`;
}

const DEFAULT_VALUES = Object.freeze({
  'algorithm.jsonc': { counterphase: 1, weights: {} },
  'rules.jsonc': { counterphase: 1, goals: [], exceptions: [] },
  'people.jsonc': { counterphase: 1, preferences: {} },
});

async function writeAtomicText(filePath, text) {
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    const handle = await fs.open(tmp, 'wx', 0o600);
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, filePath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw new CounterphaseError(`Could not save ${path.basename(filePath)} (${err.code || 'write error'}).`, 'storage_write');
  }
}

async function readOptionalFile(filePath) {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Runtime manager for versioned JSONC overrides under `dataDir`.
 *
 * @param {{
 *   dataDir: string,
 *   now?: () => number,
 *   standard?: ReturnType<typeof algorithm>,
 *   hasPersonId?: (id: string) => boolean,
 *   onApply?: (state: any, changedFile?: string) => void,
 *   onWarning?: (msg: string) => void,
 * }} options
 */
export function createOverridesManager({ dataDir, now = Date.now, standard = algorithm(), hasPersonId = () => true, onApply, onWarning }) {
  const historyFile = new JsonFile(path.join(dataDir, 'overrides-history.json'), {
    now,
    validate: (v) => v?.format === 'counterphase-overrides-history-1' && Array.isArray(v.revisions),
  });

  /** Last known valid parsed state per file. */
  const good = {
    'algorithm.jsonc': structuredClone(DEFAULT_VALUES['algorithm.jsonc']),
    'rules.jsonc': structuredClone(DEFAULT_VALUES['rules.jsonc']),
    'people.jsonc': structuredClone(DEFAULT_VALUES['people.jsonc']),
  };
  /** Raw JSONC text of the last known valid file (null if absent on disk). */
  const goodText = {
    'algorithm.jsonc': null,
    'rules.jsonc': null,
    'people.jsonc': null,
  };
  /** Validation errors on disk or last rejected attempt (never replaces `good`). */
  const errors = {
    'algorithm.jsonc': '',
    'rules.jsonc': '',
    'people.jsonc': '',
  };
  /** Up to MAX_OVERRIDE_REVISIONS (50) settings revisions for Undo. */
  let revisions = [];
  let seq = 0;

  const filePath = (file) => path.join(dataDir, file);
  const checkFileName = (file) => {
    if (!OVERRIDE_FILES.includes(file)) {
      throw new CounterphaseError(`Choose one of: ${OVERRIDE_FILES.join(', ')}.`, 'invalid_request');
    }
  };

  function computeEffectiveWeights(algOverride = good['algorithm.jsonc'], rulesOverride = good['rules.jsonc']) {
    let merged = mergeWeights(standard, algOverride?.weights || {});
    for (const goal of rulesOverride?.goals || []) {
      if (goal.enabled && goal.weights) merged = mergeWeights(merged, goal.weights);
    }
    return merged;
  }

  function validateFile(file, text, { checkRefs = true } = {}) {
    checkFileName(file);
    const refChecker = checkRefs ? hasPersonId : undefined;
    if (file === 'algorithm.jsonc') return validateAlgorithmOverride(text, { standard });
    if (file === 'rules.jsonc') {
      return validateRulesOverride(text, { hasPersonId: refChecker, standard, effectiveWeights: mergeWeights(standard, good['algorithm.jsonc'].weights) });
    }
    return validatePeopleOverride(text, { hasPersonId: refChecker });
  }

  async function persistHistory() {
    await historyFile.write({ format: 'counterphase-overrides-history-1', seq, revisions: revisions.slice(-MAX_OVERRIDE_REVISIONS) });
  }

  function snapshotText() {
    return { ...goodText };
  }

  async function load() {
    const savedHistory = await historyFile.read();
    if (savedHistory) {
      seq = Number.isSafeInteger(savedHistory.seq) ? savedHistory.seq : savedHistory.revisions.length;
      revisions = savedHistory.revisions.slice(-MAX_OVERRIDE_REVISIONS);
    }
    await reloadFromDisk({ recordChanges: false, checkRefs: false });
    return state();
  }

  /**
   * Reload all three JSONC files from disk. If any file is invalid, keep its last good version
   * active and surface the error clearly.
   */
  async function reloadFromDisk({ recordChanges = true, checkRefs = true } = {}) {
    const before = snapshotText();
    const changedFiles = [];

    for (const file of OVERRIDE_FILES) {
      const raw = await readOptionalFile(filePath(file));
      if (raw === null) {
        if (goodText[file] !== null) {
          good[file] = structuredClone(DEFAULT_VALUES[file]);
          goodText[file] = null;
          changedFiles.push(file);
        }
        errors[file] = '';
        continue;
      }
      if (raw === goodText[file] && !errors[file]) continue;
      try {
        const parsed = validateFile(file, raw, { checkRefs });
        good[file] = parsed;
        goodText[file] = raw;
        errors[file] = '';
        changedFiles.push(file);
      } catch (err) {
        // Keep the last good version active and record the error.
        errors[file] = err.message;
        onWarning?.(err.message);
      }
    }

    if (recordChanges && changedFiles.length) {
      seq += 1;
      revisions.push({
        id: `rev-${seq}-${crypto.randomBytes(4).toString('hex')}`,
        seq,
        at: now(),
        by: 'file',
        file: changedFiles.length === 1 ? changedFiles[0] : 'all',
        label: `Reloaded ${changedFiles.join(', ')}`,
        before,
        after: snapshotText(),
      });
      if (revisions.length > MAX_OVERRIDE_REVISIONS) revisions = revisions.slice(-MAX_OVERRIDE_REVISIONS);
      await persistHistory();
    }
    if (changedFiles.length) onApply?.(state(), changedFiles[0]);
    return { changedFiles, errors: { ...errors } };
  }

  /**
   * Validate and atomically save one JSONC override file, recording a revision for Undo.
   * On validation failure, keeps the last good version on disk and in memory, records the error, and throws.
   */
  async function saveFile(file, text, { by = 'person', label, checkRefs = true } = {}) {
    checkFileName(file);
    let parsed;
    try {
      parsed = validateFile(file, text, { checkRefs });
    } catch (err) {
      errors[file] = err.message;
      throw err;
    }

    const before = snapshotText();
    await writeAtomicText(filePath(file), text);
    good[file] = parsed;
    goodText[file] = text;
    errors[file] = '';

    seq += 1;
    const rev = {
      id: `rev-${seq}-${crypto.randomBytes(4).toString('hex')}`,
      seq,
      at: now(),
      by,
      file,
      label: cleanLine(label || `Updated ${file}`, 140),
      before,
      after: snapshotText(),
    };
    revisions.push(rev);
    if (revisions.length > MAX_OVERRIDE_REVISIONS) revisions = revisions.slice(-MAX_OVERRIDE_REVISIONS);
    await persistHistory();
    onApply?.(state(), file);
    return { revision: rev, parsed };
  }

  /** Save a validated object as formatted JSONC. */
  async function saveObject(file, object, options = {}) {
    checkFileName(file);
    return saveFile(file, formatOverrideJsonc(file, object), options);
  }

  /** Undo the most recent settings revision (supports up to 50 revisions back). */
  async function undo(revisionId) {
    if (!revisions.length) {
      throw new CounterphaseError('There is no settings revision to undo.', 'conflict');
    }
    const last = revisions.at(-1);
    if (revisionId && last.id !== revisionId) {
      throw new CounterphaseError('Another settings revision was saved after that one. Undo the latest revision first.', 'conflict');
    }

    // Validate restored state before writing to disk so undo can never corrupt files.
    const nextGood = {};
    for (const file of OVERRIDE_FILES) {
      const prevText = last.before[file];
      if (prevText === null || prevText === undefined) {
        nextGood[file] = structuredClone(DEFAULT_VALUES[file]);
      } else {
        nextGood[file] = validateFile(file, prevText, { checkRefs: false });
      }
    }

    for (const file of OVERRIDE_FILES) {
      const prevText = last.before[file];
      if (prevText === null || prevText === undefined) {
        await fs.rm(filePath(file), { force: true });
        goodText[file] = null;
      } else {
        await writeAtomicText(filePath(file), prevText);
        goodText[file] = prevText;
      }
      good[file] = nextGood[file];
      errors[file] = '';
    }

    revisions.pop();
    await persistHistory();
    onApply?.(state(), last.file);
    return { undone: { id: last.id, seq: last.seq, label: last.label, file: last.file, at: last.at }, remaining: revisions.length };
  }

  function state() {
    return {
      algorithm: good['algorithm.jsonc'],
      rules: good['rules.jsonc'],
      people: good['people.jsonc'],
      weights: computeEffectiveWeights(),
      errors: { ...errors },
      revisionCount: revisions.length,
    };
  }

  /** Person-only overview for Settings UI (never exposed to agents). */
  function overview() {
    const files = Object.fromEntries(
      OVERRIDE_FILES.map((file) => [
        file,
        {
          exists: goodText[file] !== null,
          text: goodText[file] ?? formatOverrideJsonc(file, good[file]),
          error: errors[file] || '',
          path: filePath(file),
        },
      ]),
    );
    return {
      dataDir,
      files,
      errors: { ...errors },
      revisionCount: revisions.length,
      maxRevisions: MAX_OVERRIDE_REVISIONS,
      revisions: revisions.slice().reverse().map(({ id, seq: n, at, by, file, label }) => ({ id, seq: n, at, by, file, label })),
    };
  }

  return {
    load,
    reloadFromDisk,
    validateFile,
    saveFile,
    saveObject,
    undo,
    state,
    overview,
    effectiveWeights: () => computeEffectiveWeights(),
    activeGoals: () => (good['rules.jsonc'].goals || []).filter((g) => g.enabled !== false),
    allGoals: () => [...(good['rules.jsonc'].goals || [])],
    peoplePreferences: () => ({ ...(good['people.jsonc'].preferences || {}) }),
  };
}
