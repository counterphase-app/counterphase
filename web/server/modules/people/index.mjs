/**
 * Counterphase server module: local people record (L2).
 *
 * - Keeps a local person ID per person with separate identities (email, social, byline).
 * - Each identity keeps its own evidence so splitting restores both histories.
 * - Suggested joins are only shown to the person and joined only on their yes; never matched by name alone.
 * - Private accounts/items, No AI, and anything derived from them never enter; revoking purges dependent evidence.
 * - Agents' door has no access unless the person explicitly enables summary access in Settings (default: none).
 */
import { EVENTS } from '../../contract.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { PIN_UNDO_WINDOW_MS } from '../ai/learning.mjs';
import { computeFeedAuthorLift, detectSingleAuthorFeeds, extractItemAuthorIdentity, summarizeFeedAuthorSignal } from './feed-lift.mjs';
import { peopleWeights, summarizePersonSignal } from './evidence.mjs';
import { describeIdentity, isSourceNotPerson, normalizeIdentity } from './identities.mjs';
import { followIdentity, visitSignal } from './signals.mjs';
import { AGENT_ACCESS_MODES, createPeopleStore, LEARNING_MODES } from './store.mjs';

export {
  AGENT_ACCESS_MODES,
  computeFeedAuthorLift,
  createPeopleStore,
  describeIdentity,
  detectSingleAuthorFeeds,
  extractItemAuthorIdentity,
  followIdentity,
  isSourceNotPerson,
  LEARNING_MODES,
  normalizeIdentity,
  peopleWeights,
  summarizeFeedAuthorSignal,
  summarizePersonSignal,
  visitSignal,
};

const MAX_PAUSE_MS = 366 * 86_400_000;
const isRecord = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const invalid = (msg = 'That request is not valid.') => new CounterphaseError(msg, 'invalid_request');
const isNonEmptyString = (v, max = 300) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

/**
 * @param {{ onStart?: (api: any) => void, initial?: any }} [options]
 * @returns {import('../../contract.mjs').ServerModule}
 */
export function createPeopleModule(options = {}) {
  return {
    id: 'people',
    start: (ctx) => startPeople(ctx, options),
  };
}

export default createPeopleModule();

async function startPeople(ctx, options = {}) {
  const { store, doors, settings, now, onWarning } = ctx;

  const saved = options.initial ?? (await settings.read());

  /** While one list is decorated, which nothing can come between: the setting, read once and not once for each item. */
  let modeForList = null;

  /** Read AI learning pause/off state from ai_state so Pause / L1 Off are honoured automatically. */
  function readExternalLearningMode() {
    if (modeForList) return modeForList.mode;
    try {
      const aiSettings = store.readRecord ? store.readRecord('ai_state', 'settings') : store.readRecords?.('ai_state')?.settings;
      if (!aiSettings) return null;
      if (aiSettings.learningOff === true || aiSettings.learningMode === 'off') {
        return { off: true, paused: false, pauseUntil: null };
      }
      const pause = aiSettings.learningPause;
      if (pause && (pause.until === null || pause.until > now())) {
        return { off: false, paused: true, pauseUntil: pause.until ?? null };
      }
      return { off: false, paused: false, pauseUntil: null };
    } catch {
      return null;
    }
  }

  let writeQueue = Promise.resolve();
  function persist(snapshot) {
    writeQueue = writeQueue
      .then(() => settings.write(snapshot))
      .catch((err) => onWarning?.(`Could not save people record: ${err.message}`));
    return writeQueue;
  }

  function shareStoryCorrespondents({ identities, people }) {
    const contacts = new Map();
    for (const identity of Object.values(identities)) {
      if (identity.kind !== 'email') continue;
      const choices = people[identity.personId]?.choices;
      if (choices?.important || choices?.family || identity.evidence?.some(({ kind }) => kind === 'replied' || kind === 'started-thread')) {
        contacts.set(identity.personId, true);
      } else if (!contacts.has(identity.personId)) contacts.set(identity.personId, new Set());
      const addresses = contacts.get(identity.personId);
      if (addresses !== true) addresses.add(identity.address);
    }
    const key = JSON.stringify([Object.entries(identities).map(([key, { personId }]) => [key, personId]), [...contacts].map(([id, entry]) => [id, entry === true ? entry : [...entry]])]);
    if (key === previousStoryContacts) return;
    previousStoryContacts = key;
    store.events?.emit?.('story-correspondents', (item, sentAddresses) => {
      const identity = item.kind === 'mail' ? normalizeIdentity({ kind: 'email', address: item.sender }) : extractItemAuthorIdentity(item);
      const known = contacts.get(identities[identity?.key]?.personId);
      return known === true || Boolean(known && [...known].some((address) => sentAddresses.has(address)));
    });
  }
  let previousStoryContacts;
  const peopleStore = createPeopleStore({
    initial: saved,
    now,
    privacy: store.privacy || null,
    externalMode: readExternalLearningMode,
    onChange: (next) => {
      shareStoryCorrespondents(next);
      void persist(next);
    },
  });

  // Purge anything that became private while the server was not running
  if (store.privacy) {
    const privateIds = [...store.privacy.ids()];
    const derived = privateIds.flatMap((id) => (store.findBasedOn?.(id) || []).map((entry) => entry.id));
    peopleStore.purgePrivate({ itemIds: [...privateIds, ...derived] });
    await writeQueue;
  }

  // ---- Privacy revocation & source removal listeners ----------------------------------------------

  const onMadePrivate = ({ ids = [], basedOn = [] } = {}) => {
    const revoked = [...ids, ...basedOn.map((entry) => entry.id)];
    const purged = peopleStore.purgePrivate({ itemIds: revoked });
    if (purged > 0) store.touch();
  };

  const onSourceRemoved = ({ sourceId, ids = [], kept = [] } = {}) => {
    const purged = peopleStore.purgePrivate({
      sourceIds: sourceId ? [sourceId] : [],
      itemIds: [...ids, ...kept],
    });
    if (purged > 0) store.touch();
  };

  const onChoicesChanged = () => {
    const privateIds = store.privacy ? [...store.privacy.ids()] : [];
    const purged = peopleStore.purgePrivate({ itemIds: privateIds });
    if (purged > 0) store.touch();
  };

  const onHistoryCleared = ({ ids = [] } = {}) => {
    const purged = peopleStore.purgePrivate({ itemIds: ids });
    if (purged > 0) store.touch();
  };

  const onLearningReset = () => {
    peopleStore.resetLearning();
  };

  const onLearningChanged = ({ off } = {}) => {
    if (off === false && peopleStore.getData().mode === 'off') {
      peopleStore.setMode('on');
    }
  };

  /** Extract permitted sender/author identity for pin / add-to-brief people learning (fail closed for private & No AI). */
  function itemPersonTarget(raw) {
    if (!raw || raw.private) return null;
    if (raw.kind === 'mail') {
      const addr = typeof raw.sender === 'string' ? raw.sender.trim().toLowerCase() : '';
      if (!addr || !addr.includes('@')) return null;
      const label = String(raw.author || '').replace(/<[^>]+>/g, '').replace(/^["'\s]+|["'\s]+$/g, '').trim() || addr;
      const refId = (Array.isArray(raw.thread) && raw.thread[0]) || raw.id;
      return {
        identity: { kind: 'email', address: addr, label },
        place: 'mail',
        refId,
        opts: { place: 'mail', itemId: raw.id, sourceId: raw.sourceId || '', folder: raw.folder || 'INBOX', threadIds: raw.thread, refId },
      };
    }
    if (['event', 'note'].includes(raw.kind)) return null;
    const sourceKey = raw.sourceId || raw.feedUrl || '';
    const identity = extractItemAuthorIdentity(raw, sourceKey);
    if (!identity) return null;
    return {
      identity,
      place: 'feed',
      refId: raw.id,
      opts: { place: 'feed', itemId: raw.id, sourceId: sourceKey, refId: raw.id },
    };
  }

  /** Pin, Add to today's Brief and Unpin count towards the person (permitted items only; immediate undo gives zero signal). */
  const onStateChanged = ({ changes = [], by, before = {}, isUndo = false } = {}) => {
    if (by !== 'person') return;
    const at = now();
    let changed = false;
    for (const change of changes) {
      const { id, pinned, briefDay } = change;
      if (pinned === undefined && briefDay === undefined) continue;
      const raw = doors.agents.getItem(id);
      if (!raw) continue;
      const target = itemPersonTarget(raw);
      if (!target) continue;
      const prev = before[id] || {};
      const { identity, place, refId, opts } = target;
      if (pinned === true && !prev.pinned) {
        const res = peopleStore.recordEvidence(identity, 'pinned', at, opts);
        if (res.recorded) changed = true;
      } else if (pinned === false && prev.pinned) {
        const prevPin = peopleStore.findEvidenceForRef(identity, place, refId, 'pinned');
        if (isUndo || (prevPin && at - prevPin.at <= PIN_UNDO_WINDOW_MS)) {
          if (peopleStore.removeEvidenceForRef(identity, place, refId, 'pinned')) changed = true;
        } else {
          const res = peopleStore.recordEvidence(identity, 'unpinned', at, { ...opts, replaceRef: true });
          if (res.recorded) changed = true;
        }
      }
      if (briefDay && !prev.briefDay) {
        const res = peopleStore.recordEvidence(identity, 'added-to-brief', at, opts);
        if (res.recorded) changed = true;
      } else if (briefDay === '' && prev.briefDay) {
        const prevAdd = peopleStore.findEvidenceForRef(identity, place, refId, 'added-to-brief');
        if (isUndo || (prevAdd && at - prevAdd.at <= PIN_UNDO_WINDOW_MS)) {
          if (peopleStore.removeEvidenceForRef(identity, place, refId, 'added-to-brief')) changed = true;
        }
      }
    }
    if (changed) store.touch();
  };

  function matchItemPerson(raw) {
    if (!raw || raw.private) return null;
    const data = peopleStore.getData();
    const ident = extractItemAuthorIdentity(raw);
    const hit = ident && data.identities[ident.key];
    if (hit && data.people[hit.personId]) {
      const person = data.people[hit.personId];
      return { personId: person.id, name: person.name, choices: { ...person.choices } };
    }
    return null;
  }

  function applyOverridePreferences(preferences = {}) {
    peopleStore.applyChoiceOverrides(preferences);
  }

  /** Record a visit-derived `read-post` signal (person-only reading/listening/watching). Fails closed on Pause/Off/privacy. */
  function recordVisitSignal(item, visit, at = now()) {
    const mode = peopleStore.effectiveMode(at).mode;
    if (mode !== 'on') return { recorded: false, reason: `learning_${mode}` };
    const signal = visitSignal(item, visit);
    if (!signal) return { recorded: false, reason: 'no_signal' };
    const res = peopleStore.recordEvidence(signal.identity, signal.kind, at, signal.opts);
    if (res.recorded) store.touch();
    return res;
  }

  /** Record a person-only account-follow starting signal. Only `follow` has a producer (no reply/repost/like). */
  function recordSocialAction(accountOrIdentity, action, opts = {}) {
    if (action !== 'follow') return { recorded: false, reason: 'unsupported_action' };
    const at = Number.isFinite(opts.at) ? opts.at : now();
    if (opts.by !== 'person') return { recorded: false, reason: 'not_person' };
    const mode = peopleStore.effectiveMode(at).mode;
    if (mode !== 'on') return { recorded: false, reason: `learning_${mode}` };

    let resolved;
    if (isRecord(accountOrIdentity) && accountOrIdentity.kind === 'social') {
      resolved = { identity: accountOrIdentity, opts: { place: 'feed', sourceId: opts.sourceId || '' } };
    } else {
      const via = opts.via || (typeof accountOrIdentity === 'string' ? 'x' : accountOrIdentity?.type || 'mastodon');
      resolved = followIdentity(accountOrIdentity, { via });
    }
    if (!resolved || !resolved.identity) return { recorded: false, reason: 'not_a_person' };

    const res = peopleStore.recordEvidence(resolved.identity, 'follow', at, { place: 'feed', ...resolved.opts, ...opts });
    if (res.recorded) store.touch();
    return res;
  }

  const onItemVisited = ({ item, visit, at = now() } = {}) => {
    recordVisitSignal(item, visit, at);
  };

  const onSourcesFollowed = ({ accounts = [] } = {}) => {
    for (const account of accounts) {
      if (!account) continue;
      recordSocialAction(account, 'follow', { by: 'person', via: account.type });
    }
  };

  const onXPeopleChanged = ({ added = [], removed = [] } = {}) => {
    for (const handle of added) {
      recordSocialAction(handle, 'follow', { by: 'person', via: 'x' });
    }
    for (const handle of removed) {
      if (peopleStore.removeStartingSignal({ kind: 'social', service: 'x', handle }, 'follow')) store.touch();
    }
  };
  // ---- Server-side Evidence & Integration API (for L1, L3, L4, L5, L6) ----------------------------

  const mailSenderFavourite = (sender) => peopleStore.isFavourite({ kind: 'email', address: sender });
  const itemFavourite = (raw) => {
    const target = itemPersonTarget(raw);
    return Boolean(target && peopleStore.isFavourite(target.identity));
  };

  const scoreMailSender = (rawSender, at = now()) => {
    if (peopleStore.effectiveMode(at).mode === 'off') return null;
    const scored = peopleStore.scoreIdentity(typeof rawSender === 'string' ? { kind: 'email', address: rawSender } : rawSender, at);
    if (!scored) return null;
    const c = scored.choices || {};
    const tier = c.notImportant ? 'notImportant' : (c.important || (c.family && !c.notFamily)) ? 'explicit' : 'normal';
    return {
      personId: scored.personId,
      score: scored.mail.score,
      tier,
      why: scored.whyMail || '',
    };
  };

  /**
   * Compact, anonymous relationship cue for SORT_PROMPT (no names, addresses, person IDs or why-lines).
   * Never populated from private or No AI records, and returns null when learning is off.
   */
  const mailSenderCue = (rawSender, at = now()) => {
    if (peopleStore.effectiveMode(at).mode === 'off') return null;
    const scored = peopleStore.scoreIdentity(typeof rawSender === 'string' ? { kind: 'email', address: rawSender } : rawSender, at);
    if (!scored) return null;
    const c = scored.choices || {};
    const weights = peopleWeights();
    const important = Boolean(c.important || (!c.notImportant && scored.mail.starting >= weights.favouritePoints));
    const family = Boolean(c.family && !c.notFamily);
    const notImportant = Boolean(c.notImportant);
    const counts = scored.mail.counts || { recent: {}, all: {} };
    const recentActive = (counts.recent?.replied || 0) + (counts.recent?.['started-thread'] || 0);
    const allActive = (counts.all?.replied || 0) + (counts.all?.['started-thread'] || 0);
    const replyFrequency = recentActive >= 4 || allActive >= 8
      ? 'often'
      : recentActive >= 2 || allActive >= 3
        ? 'sometimes'
        : allActive >= 1
          ? 'rare'
          : undefined;
    const cue = {
      ...(important ? { important: true } : {}),
      ...(family ? { family: true } : {}),
      ...(notImportant ? { notImportant: true } : {}),
      ...(replyFrequency ? { replyFrequency } : {}),
    };
    return Object.keys(cue).length ? cue : null;
  };

  const api = {
    recordEvidence: (...args) => peopleStore.recordEvidence(...args),
    addSelfIdentity: (...args) => peopleStore.addSelfIdentity(...args),
    suggestJoin: (...args) => peopleStore.suggestJoin(...args),
    joinPeople: (...args) => peopleStore.joinPeople(...args),
    splitIdentity: (...args) => peopleStore.splitIdentity(...args),
    setPersonChoice: (...args) => peopleStore.setPersonChoice(...args),
    forgetPerson: (...args) => peopleStore.forgetPerson(...args),
    resetLearning: () => peopleStore.resetLearning(),
    setLearningMode: (mode, opts) => peopleStore.setMode(mode, opts),
    effectiveMode: (at) => peopleStore.effectiveMode(at),
    scorePerson: (id, at) => peopleStore.scorePerson(id, at),
    scoreIdentity: (identity, at) => peopleStore.scoreIdentity(identity, at),
    scoreMailSender,
    mailSenderCue,
    mailSenderFavourite,
    recordMissedNotImportant: (identity, opts) => peopleStore.recordMissedNotImportant(identity, opts),
    undoMissedNotImportant: (signalId) => peopleStore.undoMissedNotImportant(signalId),
    recordVisitSignal,
    recordSocialAction,
    purgePrivate: (criteria) => peopleStore.purgePrivate(criteria),
    feedAuthorLift: (params) => computeFeedAuthorLift({ peopleStore, now: now(), ...params }),
    feedAuthorCue: (params) => summarizeFeedAuthorSignal({ peopleStore, now: now(), ...params }),
    flush: () => writeQueue,
    store: peopleStore,
  };

  const provider = {
    itemFavourite,
    feedLift: (params) => computeFeedAuthorLift({ peopleStore, ...params }),
    feedAuthorCue: (params) => summarizeFeedAuthorSignal({ peopleStore, now: now(), ...params }),
    detectSingleAuthorFeeds,
    matchItemPerson,
    listConfirmedPeople: () => peopleStore.personOverview().people.map(({ id, name, choices }) => ({ id, name, choices: { ...choices } })),
    hasPersonId: (id) => Boolean(peopleStore.getData().people[id]),
    applyOverridePreferences,
    recordEvidence: api.recordEvidence,
    addSelfIdentity: api.addSelfIdentity,
    effectiveMode: api.effectiveMode,
    scoreIdentity: api.scoreIdentity,
    scoreMailSender,
    mailSenderCue,
    mailSenderFavourite,
    recordMissedNotImportant: api.recordMissedNotImportant,
    undoMissedNotImportant: api.undoMissedNotImportant,
    recordVisitSignal: api.recordVisitSignal,
    recordSocialAction: api.recordSocialAction,
    flush: api.flush,
  };
  const emitProvider = () => store.events?.emit?.('people-changed', provider);

  const listeners = {
    [EVENTS.stateChanged]: onStateChanged,
    [EVENTS.madePrivate]: onMadePrivate,
    [EVENTS.sourceRemoved]: onSourceRemoved,
    [EVENTS.choicesChanged]: onChoicesChanged,
    [EVENTS.historyCleared]: onHistoryCleared,
    'learning-reset': onLearningReset,
    'learning-changed': onLearningChanged,
    'item-visited': onItemVisited,
    'sources-followed': onSourcesFollowed,
    'x-people-changed': onXPeopleChanged,
    'people-request': emitProvider,
    'brief-missed-ready': emitProvider,
  };
  for (const [name, fn] of Object.entries(listeners)) store.events?.on?.(name, fn);

  // Announce feed author lift, mail evidence and Brief missed hooks on store.events (no cross-module import needed).
  emitProvider();
  shareStoryCorrespondents(peopleStore.getData());
  if (typeof options.onStart === 'function') options.onStart(api);

  // ---- Routes -------------------------------------------------------------------------------------

  const answerPerson = (extra = {}) => ({ body: { ok: true, ...extra, people: peopleStore.personOverview() } });

  /** @type {import('../../contract.mjs').Route[]} */
  const routes = [
    {
      method: 'GET',
      path: '/api/people/list',
      door: 'caller',
      async handle({ by }) {
        if (by === 'person') return answerPerson();
        return { body: { ok: true, people: peopleStore.agentView() } };
      },
    },
    {
      method: 'POST',
      path: '/api/people/favourite',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || typeof body.on !== 'boolean' || Boolean(body.id) === Boolean(body.identity)) throw invalid();
        let target;
        if (isNonEmptyString(body.id, 200)) {
          const raw = doors.agents.getItem(body.id);
          target = itemPersonTarget(raw);
          if (!target) {
            throw new CounterphaseError('This person can’t be added to favourites.', 'not_allowed');
          }
        } else if (isNonEmptyString(body.identity, 1200)) {
          target = { key: body.identity };
        }
        if (!target || !peopleStore.setFavourite({ ...target, on: body.on })) throw invalid('Choose a person to add to favourites.');
        await writeQueue;
        store.touch();
        return answerPerson();
      },
    },
    {
      method: 'POST',
      path: '/api/people/choice',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || !isNonEmptyString(body.id, 80)) throw invalid();
        const choice = {};
        for (const field of ['important', 'notImportant', 'family', 'notFamily']) {
          if (body[field] !== undefined) {
            if (typeof body[field] !== 'boolean') throw invalid();
            choice[field] = body[field];
          }
        }
        if (body.clear !== undefined) {
          if (!['important', 'notImportant', 'family', 'notFamily'].includes(body.clear)) throw invalid();
          choice.clear = body.clear;
        }
        if (!Object.keys(choice).length) throw invalid();
        peopleStore.setPersonChoice(body.id, choice);
        await writeQueue;
        store.touch();
        return answerPerson();
      },
    },
    {
      method: 'POST',
      path: '/api/people/join',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body)) throw invalid();
        let personId;
        if (isNonEmptyString(body.suggestionId, 80)) {
          personId = peopleStore.acceptSuggestion(body.suggestionId);
        } else if (isNonEmptyString(body.targetId, 80) && isNonEmptyString(body.sourceId, 80)) {
          personId = peopleStore.joinPeople(body.targetId, body.sourceId);
        } else {
          throw invalid();
        }
        await writeQueue;
        store.touch();
        return answerPerson({ personId });
      },
    },
    {
      method: 'POST',
      path: '/api/people/dismiss-suggestion',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || !isNonEmptyString(body.suggestionId, 80)) throw invalid();
        peopleStore.dismissSuggestion(body.suggestionId);
        await writeQueue;
        store.touch();
        return answerPerson();
      },
    },
    {
      method: 'POST',
      path: '/api/people/split',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || !isNonEmptyString(body.id, 80) || !isNonEmptyString(body.identityKey, 500)) throw invalid();
        const result = peopleStore.splitIdentity(body.id, body.identityKey);
        await writeQueue;
        store.touch();
        return answerPerson(result);
      },
    },
    {
      method: 'POST',
      path: '/api/people/forget',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || !isNonEmptyString(body.id, 80)) throw invalid();
        peopleStore.forgetPerson(body.id);
        await writeQueue;
        store.touch();
        return answerPerson();
      },
    },
    {
      method: 'POST',
      path: '/api/people/mode',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || !LEARNING_MODES.includes(body.mode)) throw invalid('Choose on, paused or off.');
        let until = null;
        if (body.mode === 'paused' && body.until !== undefined && body.until !== null) {
          if (!Number.isSafeInteger(body.until) || body.until <= now() || body.until > now() + MAX_PAUSE_MS) {
            throw invalid('Choose a time in the coming year.');
          }
          until = body.until;
        }
        peopleStore.setMode(body.mode, { until });
        await writeQueue;
        store.events?.emit?.('people-mode-changed', { mode: body.mode, until });
        store.touch();
        return answerPerson();
      },
    },
    {
      method: 'POST',
      path: '/api/people/reset',
      door: 'person',
      async handle() {
        peopleStore.resetLearning();
        await writeQueue;
        store.events?.emit?.('people-reset', {});
        store.touch();
        return answerPerson();
      },
    },
    {
      method: 'POST',
      path: '/api/people/settings',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || !AGENT_ACCESS_MODES.includes(body.agentAccess)) throw invalid('Choose none or summary.');
        peopleStore.setAgentAccess(body.agentAccess);
        await writeQueue;
        store.touch();
        return answerPerson();
      },
    },
  ];

  // ---- Decorate items for the person only (never agents, never private items) ----

  const mailSenderOf = (raw) => {
    const rawSender = raw?.sender || (/<([^<>\s]+@[^<>\s]+)>\s*$/.exec(String(raw?.author || '')) || /^([^<>\s]+@[^<>\s]+)$/.exec(String(raw?.author || '').trim()))?.[1] || '';
    return rawSender.trim().toLowerCase();
  };

  function decorate(items, door) {
    // People evidence and choices never leave through the agents' door.
    if (door && door.name !== 'person') return items;
    modeForList = { mode: readExternalLearningMode() };
    try {
      return decorateForPerson(items);
    } finally {
      modeForList = null;
    }
  }

  function decorateForPerson(items) {
    const learningOff = peopleStore.effectiveMode().mode === 'off';
    const rawById = new Map();
    const feedRaw = [];
    for (const item of items) {
      if (!item || item.private || ['event', 'note'].includes(item.kind)) continue;
      // Only ever inspect items visible through the agents' door (never private or No AI)
      const raw = doors.agents.getItem(item.id);
      if (!raw) continue;
      rawById.set(item.id, raw);
      if (item.kind !== 'mail') feedRaw.push(raw);
    }
    const singleFeeds = detectSingleAuthorFeeds(feedRaw);
    const at = now();
    return items.map((item) => {
      if (!item || item.private || ['event', 'note'].includes(item.kind)) return item;
      const raw = rawById.get(item.id);
      if (!raw) return item;
      const { identity } = itemPersonTarget(raw) || {};
      if (peopleStore.canFavourite(identity) && !item.mail?.isSelf && !item.mail?.isAutomatedOrBulk) {
        item = { ...item, canFavouritePerson: true, ...(peopleStore.isFavourite(identity) ? { personFavourite: true } : {}) };
      }
      if (learningOff) return item;

      if (item.kind === 'mail') {
        // Newsletters and held bulk mail rank by reading (L4 ratios), never by sender importance.
        if (item.mail?.group === 'news' || item.mail?.group === 'rest') return item;
        const sender = mailSenderOf(raw);
        if (!sender) return item;
        const scored = scoreMailSender(sender, at);
        if (!scored) return item;
        const mailMeta = {
          ...(item.mail || {}),
          personScore: scored.score,
          personTier: scored.tier,
        };
        const showWhy = Boolean(scored.why) && !item.lowered && !item.whyPersonId;
        return {
          ...item,
          mail: mailMeta,
          ...(showWhy ? { why: item.why || scored.why, whyPersonId: scored.personId, whyLearnt: true } : {}),
        };
      }

      if (item.lowered || item.whyPersonId) return item;
      const sourceKey = raw.sourceId || raw.feedUrl || '';
      const lift = computeFeedAuthorLift({
        peopleStore,
        item: raw,
        sourceKey,
        isSingleAuthorFeed: singleFeeds.has(sourceKey),
        now: at,
      });
      if (!lift.personId || !lift.why) return item;
      const canSetWhy = !item.why || /^You often /.test(item.why);
      if (!canSetWhy) return item;
      return { ...item, why: lift.why, whyPersonId: lift.personId };
    });
  }

  return {
    routes,
    decorate,
    api,
    // Strictly person-only in snapshot: never sent to agents, AI or phone.
    status(door) {
      if (door?.name !== 'person') return undefined;
      const view = peopleStore.personOverview();
      return {
        mode: view.mode,
        pauseUntil: view.pauseUntil,
        agentAccess: view.agentAccess,
        count: view.people.length,
        suggestions: view.suggestions.length,
      };
    },
    async stop() {
      for (const [name, fn] of Object.entries(listeners)) store.events?.off?.(name, fn);
      store.events?.emit?.('people-changed', null);
      await writeQueue;
    },
  };
}
