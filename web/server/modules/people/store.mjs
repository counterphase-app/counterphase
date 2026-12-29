/**
 * Local people store: opaque local person IDs, separate identities with their own evidence
 * (so splitting restores both histories), suggested joins (only joined on explicit yes, never by name),
 * privacy fail-closed gate, revocation purging, Pause/Off/Reset and explicit person choices.
 */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import {
  baseWeightOf,
  BEHAVIOURAL_KINDS,
  describePersonWhy,
  medianReplyMs,
  normalizeEvidenceKind,
  peopleWeights,
  placeOfEvidence,
  scorePersonPlace,
  STARTING_KINDS,
} from './evidence.mjs';
import { describeIdentity, isSourceNotPerson, normalizeIdentity } from './identities.mjs';

export const PEOPLE_FORMAT = 'counterphase-people-1';
export const AGENT_ACCESS_MODES = Object.freeze(['none', 'summary']);
export const LEARNING_MODES = Object.freeze(['on', 'paused', 'off']);

const MAX_EVIDENCE_PER_IDENTITY = 500;

/** The four explicit person choices that a JSONC people override may set. */
const CHOICE_FIELDS = Object.freeze(['important', 'notImportant', 'family', 'notFamily']);
/** Mutual-exclusion pairs: setting one clears the other. */
const CHOICE_OPPOSITE = Object.freeze({ important: 'notImportant', notImportant: 'important', family: 'notFamily', notFamily: 'family' });

const isRecord = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const newId = (prefix) => `${prefix}-${crypto.randomBytes(8).toString('hex')}`;

function emptyData() {
  return {
    format: PEOPLE_FORMAT,
    mode: 'on',
    pauseUntil: null,
    agentAccess: 'none',
    selfIdentities: [],
    people: {},
    identities: {},
    suggestions: {},
    choiceOverrides: {},
  };
}

function normalizeData(raw) {
  if (!isRecord(raw) || raw.format !== PEOPLE_FORMAT) return emptyData();
  const mode = LEARNING_MODES.includes(raw.mode) ? raw.mode : 'on';
  const pauseUntil = mode === 'paused' && (raw.pauseUntil === null || Number.isFinite(raw.pauseUntil)) ? raw.pauseUntil : null;
  const agentAccess = AGENT_ACCESS_MODES.includes(raw.agentAccess) ? raw.agentAccess : 'none';
  const selfIdentities = Array.isArray(raw.selfIdentities) ? raw.selfIdentities.filter((s) => typeof s === 'string') : [];
  const people = isRecord(raw.people) ? structuredClone(raw.people) : {};
  const identities = isRecord(raw.identities) ? structuredClone(raw.identities) : {};
  const suggestions = isRecord(raw.suggestions) ? structuredClone(raw.suggestions) : {};
  const choiceOverrides = isRecord(raw.choiceOverrides) ? structuredClone(raw.choiceOverrides) : {};
  return { format: PEOPLE_FORMAT, mode, pauseUntil, agentAccess, selfIdentities, people, identities, suggestions, choiceOverrides };
}

const hasExplicitChoices = (person) => {
  const c = person?.choices || {};
  return Boolean(c.important || c.notImportant || c.family || c.notFamily);
};

/**
 * Create a local people store instance.
 *
 * @param {{
 *   initial?: any,
 *   now?: () => number,
 *   weights?: () => ReturnType<typeof peopleWeights>,
 *   privacy?: {
 *     isPrivate?: (id: string) => boolean,
 *     isAnyPrivate?: (ids: string[]) => boolean,
 *     isSourceOpen?: (key: string) => boolean,
 *     causeOfMail?: (mail: any) => any,
 *     aiOf?: (source: string) => string,
 *   } | null,
 *   externalMode?: () => { paused?: boolean, pauseUntil?: number | null, off?: boolean } | null,
 *   onChange?: (data: any) => void,
 * }} [options]
 */
export function createPeopleStore(options = {}) {
  const now = options.now || Date.now;
  const getWeights = options.weights || peopleWeights;
  const privacy = options.privacy || null;
  const externalMode = options.externalMode || (() => null);
  const onChange = options.onChange || (() => {});

  let data = normalizeData(options.initial);

  const emitChange = () => onChange(structuredClone(data));

  /** Resolve current learning mode combining local mode and any external AI pause/off hook. */
  function effectiveMode(at = now()) {
    const ext = externalMode() || {};
    if (data.mode === 'off' || ext.off) return { mode: 'off', pauseUntil: null };
    if (data.mode === 'paused') {
      if (data.pauseUntil === null || data.pauseUntil > at) return { mode: 'paused', pauseUntil: data.pauseUntil };
      // Expired pause automatically resumes
      data.mode = 'on';
      data.pauseUntil = null;
    }
    if (ext.paused) return { mode: 'paused', pauseUntil: ext.pauseUntil ?? null };
    return { mode: 'on', pauseUntil: null };
  }

  /**
   * Fail-closed privacy check before anything enters the store.
   * Private accounts/items, No AI, and anything derived from them never enter.
   */
  function checkPrivacy(identity, place, opts = {}) {
    if (opts.isPrivate === true || opts.private === true) return { allowed: false, reason: 'private' };
    if (opts.noAi === true || opts.accountAi === 'none') return { allowed: false, reason: 'no_ai' };
    if (Array.isArray(opts.derivedFrom) && opts.derivedFrom.some((entry) => isRecord(entry) && (entry.isPrivate || entry.private))) {
      return { allowed: false, reason: 'derived_from_private' };
    }

    if (!privacy) return { allowed: true };

    if (opts.sourceId) {
      if (typeof privacy.isSourceOpen === 'function' && !privacy.isSourceOpen(opts.sourceId)) {
        return { allowed: false, reason: 'no_ai_or_private_source' };
      }
    } else if (place === 'mail' && opts.assumePermitted !== true) {
      // Mail starts at No AI: if privacy is attached and no sourceId is provided, fail closed.
      return { allowed: false, reason: 'unknown_mail_source_private' };
    }

    if (opts.itemId && typeof privacy.isPrivate === 'function' && privacy.isPrivate(opts.itemId)) {
      return { allowed: false, reason: 'private_item' };
    }

    const derivedIds = [
      ...(Array.isArray(opts.basedOn) ? opts.basedOn : []),
      ...(Array.isArray(opts.derivedFrom) ? opts.derivedFrom.filter((v) => typeof v === 'string') : []),
    ];
    if (derivedIds.length && typeof privacy.isAnyPrivate === 'function' && privacy.isAnyPrivate(derivedIds)) {
      return { allowed: false, reason: 'derived_from_private' };
    }

    if (identity.kind === 'email' && typeof privacy.causeOfMail === 'function') {
      const mailProbe = {
        id: opts.itemId || '',
        sourceId: opts.sourceId || '',
        sender: identity.address,
        folder: opts.folder || 'INBOX',
        thread: Array.isArray(opts.threadIds) ? opts.threadIds : [],
      };
      if (privacy.causeOfMail(mailProbe)) {
        return { allowed: false, reason: 'private_mail_rule' };
      }
    }

    return { allowed: true };
  }

  /**
   * All comparable replies across the store for computing the user's usual median reply time.
   */
  function usualMedianReplyMs() {
    const weights = getWeights();
    const allReplies = Object.values(data.identities).flatMap((ident) => ident.evidence || []);
    return medianReplyMs(allReplies, weights.fastReplyMinReplies);
  }

  /**
   * Ensure an identity record exists (creating a brand-new local person if new).
   * NEVER merges by name alone.
   */
  function ensureIdentity(identity, at, contactCardId = '') {
    let record = data.identities[identity.key];
    if (!record) {
      const personId = newId('per');
      const displayName = identity.kind === 'email' && identity.label === identity.address
        ? identity.address.split('@')[0]
        : identity.label;
      data.people[personId] = {
        id: personId,
        name: cleanLine(displayName, 100) || identity.label,
        identities: [identity.key],
        choices: {},
        createdAt: at,
        updatedAt: at,
      };
      record = {
        ...identity,
        personId,
        ...(contactCardId ? { contactCardId } : {}),
        starting: {},
        evidence: [],
        createdAt: at,
        updatedAt: at,
      };
      data.identities[identity.key] = record;
    } else {
      if (identity.label && record.label === record.address && identity.label !== identity.address) {
        record.label = identity.label;
        const owner = data.people[record.personId];
        if (owner && owner.name === record.address.split('@')[0]) owner.name = identity.label;
      }
      if (contactCardId && !record.contactCardId) record.contactCardId = contactCardId;
      record.updatedAt = at;
    }

    // Check for suggested joins via explicit structural link (same contact card) — never by name alone!
    if (contactCardId) {
      for (const other of Object.values(data.identities)) {
        if (other.key === record.key || other.personId === record.personId) continue;
        if (other.contactCardId && other.contactCardId === contactCardId) {
          addSuggestionInternal(record.key, other.key, 'Same contact card', at);
        }
      }
    }

    return record;
  }

  function suggestionKey(keyA, keyB) {
    return keyA < keyB ? `${keyA}\n${keyB}` : `${keyB}\n${keyA}`;
  }

  function addSuggestionInternal(keyA, keyB, reason, at) {
    const idA = data.identities[keyA];
    const idB = data.identities[keyB];
    if (!idA || !idB || idA.personId === idB.personId) return null;
    const pairKey = suggestionKey(keyA, keyB);
    const existing = Object.values(data.suggestions).find((s) => suggestionKey(s.identityA, s.identityB) === pairKey);
    if (existing) return existing;
    const id = newId('sug');
    const [first, second] = keyA < keyB ? [keyA, keyB] : [keyB, keyA];
    const suggestion = {
      id,
      identityA: first,
      identityB: second,
      reason: cleanLine(reason || 'Same contact card', 120),
      at,
      dismissed: false,
    };
    data.suggestions[id] = suggestion;
    return suggestion;
  }

  /**
   * Main Evidence API: recordEvidence(identity, kind, at, options)
   *
   * Supported kinds: contact, follow, favourite/vip, family (person-confirmed only),
   * started-thread, replied, read-post, replied-post.
   *
   * Stores IDs, kind, weight and date — NEVER message text.
   *
   * @param {any} rawIdentity
   * @param {string} rawKind
   * @param {number} [at]
   * @param {Record<string, any>} [opts]
   */
  function recordEvidence(rawIdentity, rawKind, at = now(), opts = {}) {
    const modeInfo = effectiveMode(at);
    if (modeInfo.mode === 'paused' || modeInfo.mode === 'off') {
      return { recorded: false, reason: modeInfo.mode === 'off' ? 'learning_off' : 'learning_paused' };
    }

    const kind = normalizeEvidenceKind(rawKind);
    if (!kind) return { recorded: false, reason: 'unknown_kind' };

    const timestamp = Number.isFinite(at) ? at : now();

    // Ignore Cc / Bcc / self / automation / agents / bulk
    const role = String(opts.role || '').trim().toLowerCase();
    if (role === 'cc' || opts.isCc === true) return { recorded: false, reason: 'cc_ignored' };
    if (role === 'bcc' || opts.isBcc === true) return { recorded: false, reason: 'bcc_ignored' };
    if (opts.isSelf === true) return { recorded: false, reason: 'self_ignored' };
    if (opts.by === 'agent' || opts.isAgent === true) return { recorded: false, reason: 'agent_ignored' };
    if (opts.isBulk === true) return { recorded: false, reason: 'bulk_ignored' };

    // Family is person-confirmed ONLY
    if (kind === 'family' && opts.confirmedByPerson !== true) {
      return { recorded: false, reason: 'family_requires_person_confirmation' };
    }

    const identity = normalizeIdentity(rawIdentity);
    if (!identity) return { recorded: false, reason: 'invalid_identity' };

    if (data.selfIdentities.includes(identity.key)) {
      return { recorded: false, reason: 'self_ignored' };
    }

    const sourceCheck = isSourceNotPerson(identity, opts);
    if (sourceCheck.isSource) return { recorded: false, reason: `source_${sourceCheck.reason}` };

    const place = placeOfEvidence(kind, identity.kind, opts.place);

    // Privacy gate: fail-closed
    const privacyCheck = checkPrivacy(identity, place, opts);
    if (!privacyCheck.allowed) return { recorded: false, reason: privacyCheck.reason };

    const contactCardId = typeof opts.contactCardId === 'string' ? cleanLine(opts.contactCardId, 160) : '';
    const record = ensureIdentity(identity, timestamp, contactCardId);

    const weights = getWeights();
    const baseWeight = baseWeightOf(kind, weights);
    const derivedFrom = [
      ...(Array.isArray(opts.basedOn) ? opts.basedOn : []),
      ...(Array.isArray(opts.derivedFrom) ? opts.derivedFrom.filter((v) => typeof v === 'string') : []),
    ];

    if (STARTING_KINDS.has(kind)) {
      record.starting ||= {};
      const entry = {
        at: timestamp,
        ...(typeof opts.sourceId === 'string' && opts.sourceId ? { sourceId: opts.sourceId } : {}),
        ...(typeof opts.itemId === 'string' && opts.itemId ? { itemId: opts.itemId } : {}),
        ...(derivedFrom.length ? { derivedFrom } : {}),
      };
      if (kind === 'favourite') {
        const places = Array.isArray(opts.places)
          ? opts.places.filter((p) => p === 'mail' || p === 'feed')
          : [place];
        const prevPlaces = record.starting.favourite?.places || [];
        record.starting.favourite = { ...entry, places: [...new Set([...prevPlaces, ...places])] };
      } else {
        record.starting[kind] = entry;
      }
      if (kind === 'family') {
        const owner = data.people[record.personId];
        if (owner && !owner.choices?.notFamily) {
          owner.choices = { ...owner.choices, family: true, updatedAt: timestamp };
        }
      }
      record.updatedAt = timestamp;
      emitChange();
      return { recorded: true, personId: record.personId, identityKey: record.key, kind, place, weight: baseWeight };
    }

    // Behavioural evidence: divide credit among direct recipients
    const rawRecipients = Number(opts.directRecipients ?? opts.recipients ?? 1);
    const recipients = Number.isFinite(rawRecipients) && rawRecipients >= 1 ? Math.floor(rawRecipients) : 1;
    const weight = Math.round((baseWeight / recipients) * 1000) / 1000;

    // Strictly store IDs, kind, weight, date — NEVER message text!
    const refId = cleanLine(String(opts.refId || opts.conversationId || opts.postId || opts.itemId || ''), 200);
    const evidenceEntry = {
      id: newId('ev'),
      kind,
      place,
      weight,
      at: timestamp,
      ...(refId ? { refId } : {}),
      ...(typeof opts.itemId === 'string' && opts.itemId ? { itemId: cleanLine(opts.itemId, 200) } : {}),
      ...(typeof opts.sourceId === 'string' && opts.sourceId ? { sourceId: cleanLine(opts.sourceId, 200) } : {}),
      ...(typeof opts.folder === 'string' && opts.folder ? { folder: cleanLine(opts.folder, 200) } : {}),
      ...(Array.isArray(opts.threadIds) && opts.threadIds.length ? { threadIds: opts.threadIds.map((t) => cleanLine(String(t), 200)).filter(Boolean) } : {}),
      ...(derivedFrom.length ? { derivedFrom: derivedFrom.map((d) => cleanLine(String(d), 200)).filter(Boolean) } : {}),
      ...(kind === 'replied' && Number.isFinite(opts.replyMs) && opts.replyMs >= 0 ? { replyMs: Math.round(opts.replyMs) } : {}),
    };

    // Strongest action once per conversation/post on this identity (or replace on explicit unpin).
    if (refId) {
      const existingIndex = record.evidence.findIndex((e) => e.place === place && e.refId === refId);
      if (existingIndex >= 0) {
        const prev = record.evidence[existingIndex];
        if (opts.replaceRef === true || evidenceEntry.weight > prev.weight || (evidenceEntry.weight === prev.weight && evidenceEntry.at > prev.at)) {
          record.evidence[existingIndex] = evidenceEntry;
        } else {
          // Stronger action already recorded for this conversation/post; keep it.
          return { recorded: false, reason: 'stronger_already_recorded', personId: record.personId, identityKey: record.key };
        }
      } else {
        record.evidence.push(evidenceEntry);
      }
    } else {
      record.evidence.push(evidenceEntry);
    }

    if (record.evidence.length > MAX_EVIDENCE_PER_IDENTITY) {
      record.evidence.sort((a, b) => b.at - a.at);
      record.evidence.length = MAX_EVIDENCE_PER_IDENTITY;
    }

    record.updatedAt = timestamp;
    const owner = data.people[record.personId];
    if (owner) owner.updatedAt = timestamp;
    emitChange();
    return { recorded: true, personId: record.personId, identityKey: record.key, kind, place, weight };
  }

  /** Register a self identity (user's own email/social handle) so it is always ignored. */
  function addSelfIdentity(rawIdentity) {
    const identity = normalizeIdentity(rawIdentity);
    if (!identity) return false;
    if (!data.selfIdentities.includes(identity.key)) {
      data.selfIdentities.push(identity.key);
      emitChange();
    }
    return true;
  }

  /** Suggest a join between two identities belonging to different people. Only shown to the person, never auto-joined. */
  function suggestJoin(identityKeyA, identityKeyB, reason = 'Same contact card') {
    const sug = addSuggestionInternal(identityKeyA, identityKeyB, reason, now());
    if (sug) emitChange();
    return sug;
  }

  /** Join two people explicitly on the person's yes. Identities keep their own evidence intact. */
  function joinPeople(targetPersonId, sourcePersonId) {
    if (targetPersonId === sourcePersonId) throw new CounterphaseError('Those are already the same person.', 'conflict');
    const target = data.people[targetPersonId];
    const source = data.people[sourcePersonId];
    if (!target || !source) throw new CounterphaseError('That person is no longer there.', 'not_found');

    const at = now();
    for (const key of source.identities) {
      const ident = data.identities[key];
      if (!ident) continue;
      ident.personId = target.id;
      ident.updatedAt = at;
      if (!target.identities.includes(key)) target.identities.push(key);
    }

    // Merge explicit choices: explicit positive/negative choices on target take precedence when conflicting
    const tc = target.choices || {};
    const sc = source.choices || {};
    target.choices = {
      ...(sc.important && !tc.notImportant ? { important: true } : {}),
      ...(sc.notImportant && !tc.important ? { notImportant: true } : {}),
      ...(sc.family && !tc.notFamily ? { family: true } : {}),
      ...(sc.notFamily && !tc.family ? { notFamily: true } : {}),
      ...tc,
      updatedAt: at,
    };
    target.updatedAt = at;
    delete data.people[sourcePersonId];
    delete data.choiceOverrides[sourcePersonId];

    // Remove suggestions that now point within the same person
    pruneRedundantSuggestions();
    emitChange();
    return target.id;
  }

  function acceptSuggestion(suggestionId) {
    const sug = data.suggestions[suggestionId];
    if (!sug) throw new CounterphaseError('That suggestion is no longer there.', 'not_found');
    const idA = data.identities[sug.identityA];
    const idB = data.identities[sug.identityB];
    if (!idA || !idB) {
      delete data.suggestions[suggestionId];
      emitChange();
      throw new CounterphaseError('That suggestion is no longer there.', 'not_found');
    }
    delete data.suggestions[suggestionId];
    if (idA.personId === idB.personId) {
      emitChange();
      return idA.personId;
    }
    return joinPeople(idA.personId, idB.personId);
  }

  function dismissSuggestion(suggestionId) {
    const sug = data.suggestions[suggestionId];
    if (!sug) throw new CounterphaseError('That suggestion is no longer there.', 'not_found');
    sug.dismissed = true;
    emitChange();
    return true;
  }

  /**
   * Split one identity off into its own local person.
   * Because each identity keeps its own evidence, both histories are restored intact.
   */
  function splitIdentity(personId, identityKey) {
    const person = data.people[personId];
    if (!person) throw new CounterphaseError('That person is no longer there.', 'not_found');
    if (!person.identities.includes(identityKey)) throw new CounterphaseError('That identity does not belong to this person.', 'not_found');
    if (person.identities.length < 2) throw new CounterphaseError('This person has only one identity to keep.', 'conflict');

    const ident = data.identities[identityKey];
    if (!ident) throw new CounterphaseError('That identity is no longer there.', 'not_found');

    const at = now();
    person.identities = person.identities.filter((k) => k !== identityKey);
    person.updatedAt = at;

    const newPersonId = newId('per');
    const displayName = ident.kind === 'email' && ident.label === ident.address
      ? ident.address.split('@')[0]
      : ident.label;
    data.people[newPersonId] = {
      id: newPersonId,
      name: cleanLine(displayName, 100) || ident.label,
      identities: [identityKey],
      choices: {},
      createdAt: at,
      updatedAt: at,
    };
    ident.personId = newPersonId;
    ident.updatedAt = at;

    emitChange();
    return { personId: person.id, newPersonId };
  }

  /**
   * Apply one explicit-choice patch to a person's choices in place (no emit, no validation).
   * This is the shared mutation behind setPersonChoice and the JSONC override reconcile.
   */
  function applyPersonChoice(person, choice, at) {
    const next = { ...(person.choices || {}), updatedAt: at };

    if (choice.important === true) {
      next.important = true;
      delete next.notImportant;
    } else if (choice.important === false) {
      delete next.important;
    }

    if (choice.notImportant === true) {
      next.notImportant = true;
      delete next.important;
      for (const key of person.identities) {
        if (data.identities[key]?.starting?.favourite) delete data.identities[key].starting.favourite;
      }
    } else if (choice.notImportant === false) {
      delete next.notImportant;
    }

    if (choice.family === true) {
      next.family = true;
      delete next.notFamily;
    } else if (choice.family === false) {
      delete next.family;
    }

    if (choice.notFamily === true) {
      next.notFamily = true;
      delete next.family;
      for (const key of person.identities) {
        if (data.identities[key]?.starting?.family) delete data.identities[key].starting.family;
      }
    } else if (choice.notFamily === false) {
      delete next.notFamily;
    }

    if (typeof choice.clear === 'string' && CHOICE_FIELDS.includes(choice.clear)) {
      delete next[choice.clear];
    }

    person.choices = next;
    person.updatedAt = at;
    return person;
  }

  /**
   * Explicit person controls: Important, Not important, Family (person-confirmed), Not family, or clear.
   * Explicit choices never fade and are kept across Reset.
   */
  function setPersonChoice(personId, choice) {
    const person = data.people[personId];
    if (!person) throw new CounterphaseError('That person is no longer there.', 'not_found');
    applyPersonChoice(person, choice, now());
    // Record an explicit choice even when it confirms the value shown by the file.
    const tracked = data.choiceOverrides[personId];
    if (tracked) {
      for (const field of CHOICE_FIELDS) {
        if (typeof choice[field] !== 'boolean' && choice.clear !== field) continue;
        for (const key of [field, CHOICE_OPPOSITE[field]]) {
          if (person.choices[key] === true) tracked.base[key] = true;
          else delete tracked.base[key];
        }
      }
    }
    emitChange();
    return person;
  }

  /** Snapshot only the four overrideable choice fields (true values only). */
  function snapshotChoices(choices = {}) {
    const out = {};
    for (const field of CHOICE_FIELDS) if (choices[field] === true) out[field] = true;
    return out;
  }

  /** Reduce a JSONC preference entry to the four boolean override fields it may carry. */
  function cleanOverrideSpec(raw = {}) {
    const out = {};
    if (isRecord(raw)) {
      for (const field of CHOICE_FIELDS) if (typeof raw[field] === 'boolean') out[field] = raw[field];
    }
    return out;
  }

  /** Treat mutually exclusive choices as a pair. Changing one pair never reapplies the other. */
  function applyChoiceOverrides(preferences = {}) {
    if (!isRecord(preferences)) preferences = {};
    let changed = false;
    const ids = new Set([...Object.keys(data.choiceOverrides), ...Object.keys(preferences)]);
    for (const id of ids) {
      const person = Object.hasOwn(data.people, id) && data.people[id];
      const tracked = Object.hasOwn(data.choiceOverrides, id) && data.choiceOverrides[id];
      if (!person) {
        if (tracked) {
          delete data.choiceOverrides[id];
          changed = true;
        }
        continue;
      }
      const spec = cleanOverrideSpec(Object.hasOwn(preferences, id) ? preferences[id] : {});
      const previous = cleanOverrideSpec(tracked?.spec);
      const base = snapshotChoices(tracked ? tracked.base : person.choices);
      const patch = {};
      for (const field of ['important', 'family']) {
        const opposite = CHOICE_OPPOSITE[field];
        if (previous[field] === spec[field] && previous[opposite] === spec[opposite]) continue;
        const original = { choices: base, identities: [] };
        const next = applyPersonChoice(original, { [field]: spec[field], [opposite]: spec[opposite] }, now());
        patch[field] = next.choices[field] === true;
        patch[opposite] = next.choices[opposite] === true;
      }
      if (!Object.keys(patch).length) continue;
      if (Object.keys(spec).length) data.choiceOverrides[id] = { base, spec };
      else delete data.choiceOverrides[id];
      applyPersonChoice(person, patch, now());
      changed = true;
    }
    if (changed) emitChange();
    return changed;
  }

  /** Forget one person completely: removes person, identities, evidence and related suggestions. */
  function forgetPerson(personId) {
    const person = data.people[personId];
    if (!person) return false;
    const keys = new Set(person.identities);
    for (const key of keys) delete data.identities[key];
    delete data.people[personId];
    delete data.choiceOverrides[personId];
    for (const [sugId, sug] of Object.entries(data.suggestions)) {
      if (keys.has(sug.identityA) || keys.has(sug.identityB)) delete data.suggestions[sugId];
    }
    emitChange();
    return true;
  }

  /**
   * Reset clears all behavioural evidence and derived starting signals while keeping explicit person wishes
   * (Important, Not important, Family, Not family).
   */
  function resetLearning() {
    for (const ident of Object.values(data.identities)) {
      ident.evidence = [];
      if (ident.missedNotImportant) delete ident.missedNotImportant;
      if (ident.starting) {
        delete ident.starting.contact;
        delete ident.starting.follow;
        if (!ident.starting.favourite?.chosen) delete ident.starting.favourite;
      }
    }
    // Drop people with no explicit wishes left; keep those with explicit wishes and their identities
    for (const [personId, person] of Object.entries(data.people)) {
      const hasFavourite = person.identities.some((key) => data.identities[key]?.starting?.favourite?.chosen);
      if (hasExplicitChoices(person) || hasFavourite) continue;
      for (const key of person.identities) delete data.identities[key];
      delete data.people[personId];
    }
    pruneRedundantSuggestions();
    emitChange();
  }

  function setMode(mode, { until = null } = {}) {
    if (!LEARNING_MODES.includes(mode)) throw new CounterphaseError('Choose on, paused or off.', 'invalid_request');
    data.mode = mode;
    data.pauseUntil = mode === 'paused' ? until : null;
    emitChange();
    return effectiveMode();
  }

  function setAgentAccess(level) {
    if (!AGENT_ACCESS_MODES.includes(level)) throw new CounterphaseError('Choose none or summary.', 'invalid_request');
    data.agentAccess = level;
    emitChange();
    return data.agentAccess;
  }

  function pruneRedundantSuggestions() {
    for (const [id, sug] of Object.entries(data.suggestions)) {
      const a = data.identities[sug.identityA];
      const b = data.identities[sug.identityB];
      if (!a || !b || a.personId === b.personId) delete data.suggestions[id];
    }
  }

  /**
   * Purge evidence and dependent identities on privacy revocation or source removal.
   * Zero traces of revoked/private items remain.
   *
   * @param {{
   *   itemIds?: Iterable<string>,
   *   sourceIds?: Iterable<string>,
   *   threadIds?: Iterable<string>,
   *   isPrivateItem?: (id: string) => boolean,
   *   isSourceOpen?: (sourceId: string) => boolean,
   *   isPrivateIdentity?: (ident: any) => boolean,
   * }} [criteria]
   */
  function purgePrivate(criteria = {}) {
    const itemSet = new Set(criteria.itemIds || []);
    const sourceSet = new Set(criteria.sourceIds || []);
    const threadSet = new Set(criteria.threadIds || []);
    const isPrivateItem = criteria.isPrivateItem || ((id) => itemSet.has(id) || Boolean(privacy?.isPrivate?.(id)));
    const isSourceClosed = (src) => Boolean(src) && (sourceSet.has(src) || (typeof criteria.isSourceOpen === 'function' ? !criteria.isSourceOpen(src) : Boolean(privacy?.isSourceOpen && !privacy.isSourceOpen(src))));

    const isBadRef = (entry, ident) => {
      if (entry.itemId && isPrivateItem(entry.itemId)) return true;
      if (entry.refId && isPrivateItem(entry.refId)) return true;
      if (entry.sourceId && isSourceClosed(entry.sourceId)) return true;
      if (Array.isArray(entry.threadIds) && entry.threadIds.some((t) => threadSet.has(t))) return true;
      if (Array.isArray(entry.derivedFrom) && entry.derivedFrom.some((d) => isPrivateItem(d))) return true;
      if (ident?.kind === 'email' && typeof privacy?.causeOfMail === 'function') {
        const cause = privacy.causeOfMail({
          id: entry.itemId || '',
          sourceId: entry.sourceId || '',
          sender: ident.address,
          folder: entry.folder || 'INBOX',
          thread: Array.isArray(entry.threadIds) ? entry.threadIds : [],
        });
        if (cause) return true;
      }
      return false;
    };

    let purgedCount = 0;

    for (const [key, ident] of Object.entries(data.identities)) {
      const mailPrivate = ident.kind === 'email' && typeof privacy?.causeOfMail === 'function' && Boolean(privacy.causeOfMail({
        id: '', sourceId: '', sender: ident.address, folder: 'INBOX', thread: [],
      }));
      const sourceClosed = ident.kind === 'byline' && isSourceClosed(ident.source);
      const customPrivate = typeof criteria.isPrivateIdentity === 'function' && criteria.isPrivateIdentity(ident);

      if (mailPrivate || sourceClosed || customPrivate) {
        purgedCount += (ident.evidence?.length || 0) + (ident.missedNotImportant?.length || 0) + Object.keys(ident.starting || {}).length + 1;
        ident.evidence = [];
        delete ident.missedNotImportant;
        ident.starting = {};
        continue;
      }

      const beforeEv = ident.evidence?.length || 0;
      ident.evidence = (ident.evidence || []).filter((e) => !isBadRef(e, ident));
      purgedCount += beforeEv - ident.evidence.length;

      if (Array.isArray(ident.missedNotImportant) && ident.missedNotImportant.length) {
        const beforeMissed = ident.missedNotImportant.length;
        ident.missedNotImportant = ident.missedNotImportant.filter((e) => !isBadRef(e, ident));
        purgedCount += beforeMissed - ident.missedNotImportant.length;
        if (!ident.missedNotImportant.length) delete ident.missedNotImportant;
      }

      if (ident.starting) {
        for (const [startKind, startEntry] of Object.entries(ident.starting)) {
          if (startEntry && isBadRef(startEntry, ident)) {
            delete ident.starting[startKind];
            purgedCount += 1;
          }
        }
      }
    }

    // Prune identities that became completely empty when their owning person has no explicit choices
    for (const [personId, person] of Object.entries(data.people)) {
      const keepPersonChoices = hasExplicitChoices(person);
      const remaining = [];
      for (const key of person.identities) {
        const ident = data.identities[key];
        if (!ident) continue;
        const hasOwn = (ident.evidence?.length || 0) > 0 || (ident.missedNotImportant?.length || 0) > 0 || Object.keys(ident.starting || {}).length > 0;
        if (hasOwn || keepPersonChoices) {
          remaining.push(key);
        } else {
          delete data.identities[key];
          purgedCount += 1;
        }
      }
      if (remaining.length) {
        person.identities = remaining;
      } else {
        delete data.people[personId];
      }
    }

    pruneRedundantSuggestions();
    if (purgedCount > 0) emitChange();
    return purgedCount;
  }

  /** Score a person across mail and feed. */
  function scorePerson(personId, at = now()) {
    const person = data.people[personId];
    if (!person) return null;
    const identityRecords = person.identities.map((k) => data.identities[k]).filter(Boolean);
    const weights = getWeights();
    const learningOff = effectiveMode(at).mode === 'off';
    const median = usualMedianReplyMs();

    const mail = scorePersonPlace(person, identityRecords, 'mail', at, { weights, usualMedianReplyMs: median, learningOff });
    const feed = scorePersonPlace(person, identityRecords, 'feed', at, { weights, usualMedianReplyMs: null, learningOff });
    const missedNotImportant = learningOff
      ? 0
      : identityRecords.reduce((sum, ident) => sum + (ident.missedNotImportant?.length || 0), 0);
    const scores = { mail, feed };
    return {
      personId: person.id,
      name: person.name,
      choices: { ...(person.choices || {}) },
      mail,
      feed,
      missedNotImportant,
      why: learningOff ? 'Learning is off.' : describePersonWhy(person, identityRecords, scores, { place: 'any' }),
      whyMail: learningOff ? '' : describePersonWhy(person, identityRecords, scores, { place: 'mail' }),
      whyFeed: learningOff ? '' : describePersonWhy(person, identityRecords, scores, { place: 'feed' }),
    };
  }

  /** Find and score a person by any identity input. */
  function scoreIdentity(rawIdentity, at = now()) {
    const identity = normalizeIdentity(rawIdentity);
    if (!identity) return null;
    const rec = data.identities[identity.key];
    if (!rec) return null;
    return scorePerson(rec.personId, at);
  }

  /** Person-only view of the people record for Your algorithm → People. */
  function personOverview(at = now()) {
    const modeInfo = effectiveMode(at);
    const weights = getWeights();
    const median = usualMedianReplyMs();
    const learningOff = modeInfo.mode === 'off';

    const people = Object.values(data.people).map((person) => {
      const identityRecords = person.identities.map((k) => data.identities[k]).filter(Boolean);
      const mail = scorePersonPlace(person, identityRecords, 'mail', at, { weights, usualMedianReplyMs: median, learningOff });
      const feed = scorePersonPlace(person, identityRecords, 'feed', at, { weights, usualMedianReplyMs: null, learningOff });
      const scores = { mail, feed };
      return {
        id: person.id,
        name: person.name,
        choices: {
          important: Boolean(person.choices?.important),
          notImportant: Boolean(person.choices?.notImportant),
          family: Boolean(person.choices?.family && !person.choices?.notFamily),
          notFamily: Boolean(person.choices?.notFamily),
        },
        scores: {
          mail: { score: mail.score, starting: mail.starting, decayed: mail.decayed, items: mail.itemCount, days: mail.distinctDays, meetsMinimum: mail.meetsMinimum, recent: mail.counts.recent },
          feed: { score: feed.score, starting: feed.starting, decayed: feed.decayed, items: feed.itemCount, days: feed.distinctDays, meetsMinimum: feed.meetsMinimum, recent: feed.counts.recent },
        },
        why: learningOff ? 'Learning is off.' : describePersonWhy(person, identityRecords, scores, { place: 'any' }),
        whyMail: learningOff ? '' : describePersonWhy(person, identityRecords, scores, { place: 'mail' }),
        whyFeed: learningOff ? '' : describePersonWhy(person, identityRecords, scores, { place: 'feed' }),
        identities: identityRecords.map((ident) => ({
          key: ident.key,
          kind: ident.kind,
          label: ident.label,
          display: describeIdentity(ident),
          ...(ident.kind === 'email' ? { address: ident.address } : {}),
          ...(ident.kind === 'social' ? { service: ident.service, server: ident.server, stableId: ident.stableId, handle: ident.handle } : {}),
          ...(ident.kind === 'byline' ? { source: ident.source, sourceLabel: ident.sourceLabel, name: ident.name } : {}),
          starting: Object.keys(ident.starting || {}),
          ...(ident.starting?.favourite?.chosen ? { favourite: true } : {}),
          evidenceCount: (ident.evidence || []).length,
        })),
        updatedAt: person.updatedAt,
      };
    }).sort((a, b) => {
      const rankA = a.choices.notImportant ? -1 : Math.max(a.scores.mail.score, a.scores.feed.score) + (a.choices.family || a.choices.important ? 5 : 0);
      const rankB = b.choices.notImportant ? -1 : Math.max(b.scores.mail.score, b.scores.feed.score) + (b.choices.family || b.choices.important ? 5 : 0);
      return rankB - rankA || b.updatedAt - a.updatedAt || a.name.localeCompare(b.name, 'en');
    });

    const suggestions = Object.values(data.suggestions)
      .filter((s) => !s.dismissed)
      .map((s) => {
        const a = data.identities[s.identityA];
        const b = data.identities[s.identityB];
        if (!a || !b || a.personId === b.personId) return null;
        return {
          id: s.id,
          reason: s.reason,
          at: s.at,
          first: { personId: a.personId, name: data.people[a.personId]?.name || a.label, key: a.key, display: describeIdentity(a) },
          second: { personId: b.personId, name: data.people[b.personId]?.name || b.label, key: b.key, display: describeIdentity(b) },
        };
      })
      .filter(Boolean);

    return {
      mode: modeInfo.mode,
      pauseUntil: modeInfo.pauseUntil,
      agentAccess: data.agentAccess,
      people,
      suggestions,
    };
  }

  /**
   * Agents' door view: strictly refused when agentAccess === 'none' (the default).
   * When explicitly allowed ('summary'), returns only opaque local IDs and explicit public flags — never raw addresses or evidence.
   */
  function agentView(at = now()) {
    if (data.agentAccess !== 'summary') {
      throw new CounterphaseError('Only the person can read the people record unless allowed in Settings.', 'not_allowed');
    }
    const view = personOverview(at);
    return {
      mode: view.mode,
      people: view.people
        .filter((p) => !p.choices.notImportant && (p.choices.important || p.choices.family || p.scores.feed.score > 0 || p.scores.mail.score > 0))
        .map((p) => ({
          id: p.id,
          name: p.name,
          important: p.choices.important,
          family: p.choices.family,
        })),
    };
  }

  /**
   * Record a reversible, privacy-gated "Not important" feedback signal from Brief's "You might have missed".
   * Honoured only while learning is on, cleared on Reset, and never overrides explicit Important / Family wishes.
   */
  function recordMissedNotImportant(rawIdentity, opts = {}) {
    const at = Number.isFinite(opts.at) ? opts.at : now();
    const modeInfo = effectiveMode(at);
    if (modeInfo.mode !== 'on') return { recorded: false, reason: `learning_${modeInfo.mode}` };
    const identity = normalizeIdentity(rawIdentity);
    if (!identity) return { recorded: false, reason: 'invalid_identity' };
    if (isSourceNotPerson(identity).isSource) return { recorded: false, reason: 'source_not_person' };
    if (data.selfIdentities.includes(identity.key)) return { recorded: false, reason: 'self' };
    const gate = checkPrivacy(identity, 'mail', opts);
    if (!gate.allowed) return { recorded: false, reason: gate.reason };

    const existedBefore = Boolean(data.identities[identity.key]);
    const record = ensureIdentity(identity, at);
    const signalId = newId('mni');
    record.missedNotImportant = [
      ...(record.missedNotImportant || []),
      {
        id: signalId,
        at,
        ...(opts.itemId ? { itemId: String(opts.itemId) } : {}),
        ...(opts.sourceId ? { sourceId: String(opts.sourceId) } : {}),
      },
    ].slice(-50);
    record.updatedAt = at;
    emitChange();
    return { recorded: true, signalId, personId: record.personId, identityKey: record.key, created: !existedBefore };
  }

  /** Reverse a previously recorded "Not important" feedback signal (Undo). */
  function undoMissedNotImportant(signalId) {
    if (typeof signalId !== 'string' || !signalId) return false;
    let found = false;
    for (const [key, ident] of Object.entries(data.identities)) {
      if (!Array.isArray(ident.missedNotImportant)) continue;
      const next = ident.missedNotImportant.filter((entry) => entry.id !== signalId);
      if (next.length === ident.missedNotImportant.length) continue;
      found = true;
      if (next.length) ident.missedNotImportant = next;
      else delete ident.missedNotImportant;
      const person = data.people[ident.personId];
      const hasOwn = (ident.evidence?.length || 0) > 0 || (ident.missedNotImportant?.length || 0) > 0 || Object.keys(ident.starting || {}).length > 0;
      if (!hasOwn && person && !hasExplicitChoices(person)) {
        person.identities = person.identities.filter((k) => k !== key);
        delete data.identities[key];
        if (!person.identities.length) delete data.people[person.id];
      }
      break;
    }
    if (found) {
      pruneRedundantSuggestions();
      emitChange();
    }
    return found;
  }

  /** Find a recorded behavioural evidence entry for an identity/place/refId (optionally matching kind). */
  function findEvidenceForRef(rawIdentity, place, refId, kind) {
    if (!refId) return null;
    const identity = normalizeIdentity(rawIdentity);
    if (!identity) return null;
    const record = data.identities[identity.key];
    if (!record || !Array.isArray(record.evidence)) return null;
    return record.evidence.find((e) => e.place === place && e.refId === refId && (!kind || e.kind === kind)) || null;
  }

  /** Remove a recorded behavioural evidence entry for an immediate undo (leaves zero signal). */
  function removeEvidenceForRef(rawIdentity, place, refId, kind) {
    if (!refId) return false;
    const identity = normalizeIdentity(rawIdentity);
    if (!identity) return false;
    const record = data.identities[identity.key];
    if (!record || !Array.isArray(record.evidence)) return false;
    const next = record.evidence.filter((e) => !(e.place === place && e.refId === refId && (!kind || e.kind === kind)));
    if (next.length === record.evidence.length) return false;
    record.evidence = next;
    const person = data.people[record.personId];
    const hasOwn = record.evidence.length > 0 || (record.missedNotImportant?.length || 0) > 0 || Object.keys(record.starting || {}).length > 0;
    if (!hasOwn && person && !hasExplicitChoices(person)) {
      person.identities = person.identities.filter((k) => k !== record.key);
      delete data.identities[record.key];
      if (!person.identities.length) delete data.people[person.id];
    }
    pruneRedundantSuggestions();
    emitChange();
    return true;
  }

  function canFavourite(identity) {
    const normalized = normalizeIdentity(identity);
    return Boolean(normalized && !data.selfIdentities.includes(normalized.key) && !isSourceNotPerson(normalized).isSource);
  }

  function isFavourite(rawIdentity) {
    const identity = normalizeIdentity(rawIdentity);
    const record = identity && data.identities[identity.key];
    const person = record && data.people[record.personId];
    return Boolean(record?.starting?.favourite?.chosen && !person?.choices?.notImportant);
  }

  /** An explicit favourite uses the same starting weight, with the reference that makes it safe to retain. */
  function setFavourite({ identity: rawIdentity, key, on, opts }) {
    const existing = key && Object.hasOwn(data.identities, key) ? data.identities[key] : null;
    const identity = normalizeIdentity(rawIdentity || existing);
    if (!canFavourite(identity)) return false;
    if (!on) {
      removeStartingSignal(identity, 'favourite');
      return true;
    }
    const place = identity.kind === 'email' ? 'mail' : 'feed';
    const known = existing ? [...Object.values(existing.starting || {}), ...(existing.evidence || [])] : [];
    const ref = opts || known.find((entry) => checkPrivacy(identity, place, entry).allowed);
    if (!ref || !checkPrivacy(identity, place, ref).allowed) return false;
    const at = now();
    const record = ensureIdentity(identity, at);
    const owner = data.people[record.personId];
    if (owner.choices?.notImportant) applyPersonChoice(owner, { clear: 'notImportant' }, at);
    const { sourceId, itemId, folder, threadIds, derivedFrom } = ref;
    record.starting ||= {};
    record.starting.favourite = { at, chosen: true, places: [place], sourceId, itemId, folder, threadIds, derivedFrom };
    owner.updatedAt = at;
    emitChange();
    return true;
  }

  /**
   * Remove one derived starting signal (follow/contact/favourite) for a single identity,
   * leaving that identity's behavioural evidence intact. Used when the person unfollows an
   * account (an explicit action), so the starting signal no longer reflects reality.
   */
  function removeStartingSignal(rawIdentity, kind = 'follow') {
    if (!STARTING_KINDS.has(kind)) return false;
    const identity = normalizeIdentity(rawIdentity);
    if (!identity) return false;
    const record = data.identities[identity.key];
    if (!record?.starting?.[kind]) return false;
    delete record.starting[kind];
    if (!Object.keys(record.starting).length) delete record.starting;
    record.updatedAt = now();
    const person = data.people[record.personId];
    if (person) person.updatedAt = now();
    const hasOwn = (record.evidence?.length || 0) > 0 || (record.missedNotImportant?.length || 0) > 0 || Object.keys(record.starting || {}).length > 0;
    if (!hasOwn && person && !hasExplicitChoices(person)) {
      person.identities = person.identities.filter((key) => key !== record.key);
      delete data.identities[record.key];
      if (!person.identities.length) delete data.people[person.id];
    }
    pruneRedundantSuggestions();
    emitChange();
    return true;
  }

  return {
    recordEvidence,
    findEvidenceForRef,
    removeEvidenceForRef,
    removeStartingSignal,
    isFavourite,
    canFavourite,
    setFavourite,
    recordMissedNotImportant,
    undoMissedNotImportant,
    addSelfIdentity,
    suggestJoin,
    joinPeople,
    acceptSuggestion,
    dismissSuggestion,
    splitIdentity,
    setPersonChoice,
    applyChoiceOverrides,
    forgetPerson,
    resetLearning,
    setMode,
    setAgentAccess,
    effectiveMode,
    purgePrivate,
    scorePerson,
    scoreIdentity,
    personOverview,
    agentView,
    getIdentity: (key) => data.identities[key] || null,
    getPerson: (id) => data.people[id] || null,
    getData: () => structuredClone(data),
    replaceData(raw) {
      data = normalizeData(raw);
    },
  };
}
