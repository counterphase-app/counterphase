/**
 * Local goals & versioned JSONC overrides routes (L6).
 *
 * Security & privacy invariants:
 * - Stored goals, previews with people/behaviour, and override files are `door: 'person'` ONLY.
 * - Guarded agents may ONLY call `POST /api/ai/goals/propose` and `POST /api/ai/overrides/propose`.
 *   Those routes never mutate active settings and never return stored goals, override contents,
 *   people graph entries, or private items.
 * - Only the person can confirm, apply, remove, or undo goals and override revisions.
 */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import { diffLines } from '../../../src/shared/textDiff.js';
import { choosePage } from './front-page.mjs';
import {
  activeBriefGoal,
  applyGoalsAgentFirst,
  describeAgentAppliedGoal,
  describeGoal,
  evaluateItemGoals,
  isPrivateGoal,
  knockOnReason,
  parsePlainGoal,
  qualifyingPeopleForGoal,
} from './goals.mjs';
import { SENT_KINDS } from './limits.mjs';
import { mergeWeights, OVERRIDE_FILES, validateGoalObject } from './overrides.mjs';

const MAX_PENDING_PROPOSALS = 20;
const MAX_PREVIEW_MOVERS = 12;
const HOUR_MS = 3_600_000;
const MAX_AGENT_PROPOSALS_PER_HOUR = 20;

const isRecord = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const invalid = (msg = 'That request is not valid.') => new CounterphaseError(msg, 'invalid_request');
const isPageCandidate = (entry) => (entry.kind === 'event' ? entry.isActive : SENT_KINDS.includes(entry.kind) && entry.isOpen);

/**
 * Read-only simulation of what changes in Brief and Feed if `candidateGoal` is applied.
 * When the goal is non-private and the agent is available, asks the agent to apply the goal
 * through the shared layer and builds a truthful preview of what the agent did (using only
 * `describeGoal` templates). Falls back immediately to `evaluateItemGoals` when private,
 * absent, slow, or over budget. Never mutates `desk.data` or disk state.
 */
export async function buildGoalPreview(desk, candidateGoal) {
  const at = desk.now();
  const baseGoals = desk.overrides.activeGoals().filter((g) => g.id !== candidateGoal.id);
  const nextGoals = [...baseGoals, { ...candidateGoal, enabled: true }];

  const baseWeights = desk.overrides.effectiveWeights();
  const nextWeights = candidateGoal.weights ? mergeWeights(baseWeights, candidateGoal.weights) : baseWeights;

  const listed = desk.items.listItems(desk.feeds);
  const beforeRanked = desk.order.rank(listed, { isChoosing: true, goals: baseGoals, weightsOverride: baseWeights, skipGrouping: true });

  const isPriv = isPrivateGoal(candidateGoal, { door: desk.items });
  const publicFeedItems = listed
    .filter((item) => SENT_KINDS.includes(item.kind || 'reading'))
    .map((item) => {
      const raw = desk.items.getItem(item.id);
      return raw ? { ...raw, kind: raw.kind || item.kind || 'reading' } : null;
    })
    .filter(Boolean);

  const peoplePrefs = desk.overrides.peoplePreferences();
  const isFriendOf = (raw) => {
    const personMatch = desk.peopleLift?.matchItemPerson ? desk.peopleLift.matchItemPerson(raw) : null;
    if (!personMatch) return false;
    const sourceTitle = desk.learning.feedOf(raw)?.title || raw.sourceLabel || '';
    return evaluateItemGoals(raw, { sourceKey: desk.learning.sourceKey(raw), sourceTitle, personMatch, peoplePrefs }, nextGoals).isGoalFriend;
  };

  let agentOutcome = { source: 'local', scores: new Map(), fallback: null };
  if (!isPriv && publicFeedItems.length && desk.ask && desk.agentFirst && desk.limits.provider()?.supported) {
    agentOutcome = await applyGoalsAgentFirst({
      items: publicFeedItems.slice(0, 20),
      goals: nextGoals,
      reader: { interests: desk.topics?.interests || [], less: desk.topics?.less || [] },
      agentFirst: desk.agentFirst,
      askAi: desk.ask,
      door: desk.items,
      store: desk.store,
      sourceNameOf: (raw) => desk.learning.feedOf(raw)?.title || raw.sourceLabel || '',
      isFriendOf,
    });
  }

  const usedAgent = (agentOutcome.source === 'agent' || agentOutcome.source === 'cache') && agentOutcome.scores.size > 0;
  const afterRanked = desk.order.rank(listed, {
    isChoosing: true,
    goals: nextGoals,
    weightsOverride: nextWeights,
    skipGrouping: true,
    ...(usedAgent ? { agentGoalScores: agentOutcome.scores } : {}),
  });

  const beforeEntries = beforeRanked.flatMap(({ entry }) => entry || []);
  const afterEntries = afterRanked.flatMap(({ entry }) => entry || []);

  const beforeById = new Map(beforeEntries.map((entry, idx) => [entry.id, { entry, place: idx + 1 }]));
  const afterById = new Map(afterEntries.map((entry, idx) => [entry.id, { entry, place: idx + 1 }]));
  const itemMeta = new Map(listed.map((item) => [item.id, item]));
  const rawById = new Map(listed.map((item) => [item.id, desk.items.getItem(item.id) || item]));

  const labelOf = (entry, direction) => {
    const raw = itemMeta.get(entry.id);
    return {
      id: entry.id,
      title: entry.title || raw?.title || 'Untitled',
      source: raw?.sourceLabel || entry.source || '',
      kind: entry.kind,
      isFriend: Boolean(entry.isGoalFriend),
      isOtherNews: Boolean(entry.isGoalOtherNews),
      reason: entry.goalWhy || (direction ? knockOnReason(direction, candidateGoal) : ''),
    };
  };

  // ---- Brief comparison ---------------------------------------------------------------------------
  const beforeBrief = choosePage(beforeEntries.filter(isPageCandidate), at, {
    newPlaces: desk.explorePlaces(),
    briefGoal: activeBriefGoal(baseGoals),
    weights: baseWeights,
  });
  const afterBrief = choosePage(afterEntries.filter(isPageCandidate), at, {
    newPlaces: desk.explorePlaces(),
    briefGoal: activeBriefGoal(nextGoals),
    weights: nextWeights,
  });

  const beforeOrder = [...beforeBrief.top, ...beforeBrief.more];
  const afterOrder = [...afterBrief.top, ...afterBrief.more];
  const beforePos = new Map(beforeOrder.map((id, i) => [id, i + 1]));
  const afterPos = new Map(afterOrder.map((id, i) => [id, i + 1]));

  const added = [];
  const removed = [];
  const moved = [];

  for (const [idx, id] of afterOrder.entries()) {
    const afterPlace = idx + 1;
    const info = afterById.get(id)?.entry;
    if (!info) continue;
    if (!beforePos.has(id)) {
      added.push({ ...labelOf(info, 'up'), afterPlace });
    } else {
      const beforePlace = beforePos.get(id);
      if (beforePlace !== afterPlace) {
        const direction = afterPlace < beforePlace ? 'up' : 'down';
        moved.push({
          ...labelOf(info, direction),
          beforePlace,
          afterPlace,
          delta: beforePlace - afterPlace,
          direction,
        });
      }
    }
  }
  for (const [idx, id] of beforeOrder.entries()) {
    if (afterPos.has(id)) continue;
    const info = afterById.get(id)?.entry || beforeById.get(id)?.entry;
    if (!info) continue;
    removed.push({ ...labelOf(info, 'down'), beforePlace: idx + 1 });
  }

  // ---- Feed comparison (active non-private feed items) --------------------------------------------
  const isFeedActive = (entry) => SENT_KINDS.includes(entry.kind) && entry.isActive;
  const beforeFeed = beforeEntries.filter(isFeedActive);
  const afterFeed = afterEntries.filter(isFeedActive);
  const beforeFeedPos = new Map(beforeFeed.map((e, i) => [e.id, i + 1]));

  const movedUp = [];
  const movedDown = [];
  let unchangedCount = 0;

  for (const [idx, entry] of afterFeed.entries()) {
    const afterPlace = idx + 1;
    const beforePlace = beforeFeedPos.get(entry.id);
    if (!beforePlace || beforePlace === afterPlace) {
      unchangedCount += 1;
      continue;
    }
    const delta = beforePlace - afterPlace;
    const direction = delta > 0 ? 'up' : 'down';
    const row = { ...labelOf(entry, direction), beforePlace, afterPlace, delta, direction };
    if (delta > 0) movedUp.push(row);
    else movedDown.push(row);
  }
  movedUp.sort((a, b) => b.delta - a.delta || a.afterPlace - b.afterPlace);
  movedDown.sort((a, b) => a.delta - b.delta || b.afterPlace - a.afterPlace);

  const peopleList = desk.peopleLift?.listConfirmedPeople?.() || [];
  const qualifyingPeople = qualifyingPeopleForGoal(candidateGoal, { peopleList, peoplePrefs });

  const briefAfter = afterOrder.map((id, i) => {
    const info = afterById.get(id)?.entry;
    return info ? { ...labelOf(info), place: i + 1 } : null;
  }).filter(Boolean);

  const afterFeedPos = new Map(afterFeed.map((e, i) => [e.id, i + 1]));
  const metaById = new Map(afterEntries.map((entry) => [entry.id, {
    topic: entry.topic,
    subjects: entry.subjects,
    sourceKey: entry.source,
    sourceTitle: itemMeta.get(entry.id)?.sourceLabel || entry.source,
    isGoalFriend: entry.isGoalFriend,
    isGoalOtherNews: entry.isGoalOtherNews,
  }]));

  const summary = usedAgent
    ? describeAgentAppliedGoal(candidateGoal, {
      briefAfter,
      beforeFeedPos,
      afterFeedPos,
      itemsById: rawById,
      metaById,
    })
    : describeGoal(candidateGoal);

  return {
    goal: candidateGoal,
    summary,
    appliedBy: usedAgent ? 'agent' : isPriv ? 'local' : 'fallback',
    ...(agentOutcome.fallback ? { fallback: agentOutcome.fallback } : {}),
    qualifyingPeople,
    brief: {
      beforeCount: beforeOrder.length,
      afterCount: afterOrder.length,
      added: added.slice(0, MAX_PREVIEW_MOVERS),
      removed: removed.slice(0, MAX_PREVIEW_MOVERS),
      moved: moved.slice(0, MAX_PREVIEW_MOVERS),
      after: briefAfter,
    },
    feed: {
      total: afterFeed.length,
      movedUp: movedUp.slice(0, MAX_PREVIEW_MOVERS),
      movedDown: movedDown.slice(0, MAX_PREVIEW_MOVERS),
      unchangedCount,
    },
  };
}

/** @param {import('./index.mjs').Desk} desk @returns {import('../../contract.mjs').Route[]} */
export function createGoalRoutes(desk) {
  const { store, now, overrides } = desk;
  /** Pending goal proposals waiting for the person's confirmation. Never persisted to cloud or shown to agents. */
  const goalProposals = [];
  /** Pending override file edit proposals waiting for the person's confirmation. */
  const overrideProposals = [];
  /** Rate-limit timestamps for agent proposals. */
  const agentProposalTimes = [];

  function checkAgentRateLimit() {
    const at = now();
    while (agentProposalTimes.length && agentProposalTimes[0] <= at - HOUR_MS) agentProposalTimes.shift();
    if (agentProposalTimes.length >= MAX_AGENT_PROPOSALS_PER_HOUR) {
      throw new CounterphaseError('Too many proposals this hour. The person can review existing ones in Counterphase.', 'conflict');
    }
    agentProposalTimes.push(at);
  }

  function hasPersonId(id) {
    return desk.peopleLift?.hasPersonId ? desk.peopleLift.hasPersonId(id) : true;
  }

  /** Sources the person chose during the start, before they are followed, so "never miss X" can name one. */
  function chosenFeeds(feeds) {
    if (!Array.isArray(feeds)) return [];
    return feeds.slice(0, 300)
      .filter((feed) => isRecord(feed) && typeof feed.url === 'string' && /^https?:\/\//i.test(feed.url) && feed.url.length <= 2000)
      .map(({ url, title }) => ({ url, title: typeof title === 'string' ? title.slice(0, 200) : '' }));
  }

  function parseCandidate(body) {
    if (typeof body.proposalId === 'string') {
      const found = goalProposals.find((p) => p.id === body.proposalId);
      if (!found) throw new CounterphaseError('That goal proposal is no longer there.', 'conflict');
      return { goal: found.goal, proposal: found };
    }
    if (isRecord(body.goal)) {
      const goal = validateGoalObject(
        { id: body.goal.id || `goal-${crypto.randomBytes(6).toString('hex')}`, createdAt: body.goal.createdAt ?? now(), enabled: true, ...body.goal },
        'rules.jsonc',
        'goal',
        { hasPersonId, effectiveWeights: overrides.effectiveWeights() },
      );
      return { goal, proposal: null };
    }
    if (typeof body.text === 'string') {
      const goal = parsePlainGoal(body.text, {
        feeds: [...desk.feeds, ...chosenFeeds(body.feeds)],
        now,
        effectiveWeights: overrides.effectiveWeights(),
        hasPersonId,
      });
      return { goal, proposal: null };
    }
    throw invalid('Write a goal in plain words, such as “less news, more from my friends”.');
  }

  function goalsOverview() {
    return {
      goals: overrides.allGoals().map((goal) => ({ ...goal, summary: describeGoal(goal) })),
      proposals: goalProposals.map(({ id, text, goal, by, agentName, at }) => ({
        id, text, summary: describeGoal(goal), goal, by, ...(agentName ? { agentName } : {}), at,
      })),
      briefGoal: activeBriefGoal(overrides.activeGoals()),
      learningOff: desk.learning.isLearningOff(),
    };
  }

  function overridesOverview() {
    const overview = overrides.overview();
    return {
      ...overview,
      proposals: overrideProposals.map(({ id, file, text, note, by, agentName, at }) => {
        const before = overview.files?.[file]?.text ?? '';
        return {
          id, file, before, text, diff: diffLines(before, text), ...(note ? { note } : {}), by, ...(agentName ? { agentName } : {}), at,
        };
      }),
    };
  }

  const replyGoals = (extra = {}) => ({
    body: { ok: true, ...extra, status: desk.status(desk.doors.person), goals: goalsOverview() },
  });

  const replyOverrides = (extra = {}) => ({
    body: { ok: true, ...extra, status: desk.status(desk.doors.person), overrides: overridesOverview() },
  });

  desk.goalsOverview = goalsOverview;
  desk.pendingGoalProposalsCount = () => goalProposals.length;
  desk.pendingOverrideProposalsCount = () => overrideProposals.length;

  return [
    // ---- Goals: person-only read, preview, confirm, decline, toggle, remove -------------------------
    {
      method: 'GET',
      path: '/api/ai/goals',
      door: 'person',
      async handle() {
        return replyGoals();
      },
    },
    {
      method: 'POST',
      path: '/api/ai/goals/preview',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body)) throw invalid();
        const { goal, proposal } = parseCandidate(body);
        const preview = await buildGoalPreview(desk, goal);
        return replyGoals({ preview, ...(proposal ? { proposalId: proposal.id } : {}) });
      },
    },
    {
      // Guarded agent (or Ask) proposes a goal. Never mutates active goals; never leaks stored goals or people.
      method: 'POST',
      path: '/api/ai/goals/propose',
      door: 'agents',
      async handle({ body, by, agent }) {
        if (!isRecord(body)) throw invalid();
        if (by !== 'person') checkAgentRateLimit();
        const { goal } = parseCandidate(body);
        const id = `gp-${crypto.randomBytes(6).toString('hex')}`;
        const proposal = {
          id,
          text: goal.text,
          goal,
          by: by === 'ask' ? 'ask' : by === 'person' ? 'person' : 'agent',
          agentName: agent?.name || '',
          at: now(),
        };
        goalProposals.push(proposal);
        while (goalProposals.length > MAX_PENDING_PROPOSALS) goalProposals.shift();
        store.touch();
        return {
          body: {
            ok: true,
            proposed: true,
            proposalId: id,
            requiresConfirmation: true,
            summary: describeGoal(goal),
          },
        };
      },
    },
    {
      method: 'POST',
      path: '/api/ai/goals/confirm',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body)) throw invalid();
        const { goal, proposal } = parseCandidate(body);
        const currentRules = overrides.state().rules;
        const nextGoals = [...(currentRules.goals || []).filter((g) => g.id !== goal.id), { ...goal, enabled: true }];
        const nextRules = { counterphase: 1, goals: nextGoals, exceptions: currentRules.exceptions || [] };
        const { revision } = await overrides.saveObject('rules.jsonc', nextRules, {
          by: 'person',
          label: `Applied goal: ${goal.text}`,
        });
        if (proposal) {
          const idx = goalProposals.indexOf(proposal);
          if (idx !== -1) goalProposals.splice(idx, 1);
        }
        store.touch();
        return replyGoals({ applied: goal, revision: { id: revision.id, seq: revision.seq, label: revision.label } });
      },
    },
    {
      method: 'POST',
      path: '/api/ai/goals/decline',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || typeof body.proposalId !== 'string') throw invalid('Name the goal proposal to decline.');
        const idx = goalProposals.findIndex((p) => p.id === body.proposalId);
        if (idx === -1) throw new CounterphaseError('That goal proposal is no longer there.', 'conflict');
        goalProposals.splice(idx, 1);
        store.touch();
        return replyGoals();
      },
    },
    {
      method: 'POST',
      path: '/api/ai/goals/toggle',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || typeof body.id !== 'string' || typeof body.enabled !== 'boolean') throw invalid();
        const currentRules = overrides.state().rules;
        const target = (currentRules.goals || []).find((g) => g.id === body.id);
        if (!target) throw new CounterphaseError('That goal is no longer there.', 'conflict');
        const nextGoals = currentRules.goals.map((g) => (g.id === body.id ? { ...g, enabled: body.enabled } : g));
        await overrides.saveObject('rules.jsonc', { counterphase: 1, goals: nextGoals, exceptions: currentRules.exceptions || [] }, {
          by: 'person',
          label: `${body.enabled ? 'Enabled' : 'Paused'} goal: ${target.text}`,
        });
        store.touch();
        return replyGoals();
      },
    },
    {
      method: 'POST',
      path: '/api/ai/goals/remove',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || typeof body.id !== 'string') throw invalid();
        const currentRules = overrides.state().rules;
        const target = (currentRules.goals || []).find((g) => g.id === body.id);
        if (!target) throw new CounterphaseError('That goal is no longer there.', 'conflict');
        const nextGoals = currentRules.goals.filter((g) => g.id !== body.id);
        const nextExceptions = (currentRules.exceptions || []).filter((e) => e.goalId !== body.id);
        await overrides.saveObject('rules.jsonc', { counterphase: 1, goals: nextGoals, exceptions: nextExceptions }, {
          by: 'person',
          label: `Removed goal: ${target.text}`,
        });
        store.touch();
        return replyGoals();
      },
    },

    // ---- Versioned JSONC overrides: person-only read/save/reload/undo + guarded agent propose ------
    {
      method: 'GET',
      path: '/api/ai/overrides',
      door: 'person',
      async handle() {
        return replyOverrides();
      },
    },
    {
      method: 'POST',
      path: '/api/ai/overrides/save',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || typeof body.file !== 'string' || typeof body.text !== 'string') {
          throw invalid('Name the file and its JSONC text.');
        }
        const { revision } = await overrides.saveFile(body.file, body.text, {
          by: 'person',
          label: typeof body.label === 'string' ? body.label : undefined,
        });
        store.touch();
        return replyOverrides({ revision: { id: revision.id, seq: revision.seq, label: revision.label, file: revision.file } });
      },
    },
    {
      method: 'POST',
      path: '/api/ai/overrides/reload',
      door: 'person',
      async handle() {
        const result = await overrides.reloadFromDisk({ recordChanges: true, checkRefs: true });
        if (result.changedFiles.length) store.touch();
        return replyOverrides(result);
      },
    },
    {
      method: 'POST',
      path: '/api/ai/overrides/undo',
      door: 'person',
      async handle({ body }) {
        const revisionId = isRecord(body) && typeof body.revisionId === 'string' ? body.revisionId : undefined;
        const result = await overrides.undo(revisionId);
        store.touch();
        return replyOverrides(result);
      },
    },
    {
      // Guarded agent proposes an override edit. Strictly validated; NEVER applied until person confirms.
      method: 'POST',
      path: '/api/ai/overrides/propose',
      door: 'agents',
      async handle({ body, by, agent }) {
        if (!isRecord(body) || typeof body.file !== 'string' || typeof body.text !== 'string') {
          throw invalid(`Choose a file (${OVERRIDE_FILES.join(', ')}) and valid JSONC text.`);
        }
        if (by !== 'person') checkAgentRateLimit();
        // Validate ranges, references, conflicts and security/spending guard BEFORE queueing.
        overrides.validateFile(body.file, body.text, { checkRefs: true });
        const id = `op-${crypto.randomBytes(6).toString('hex')}`;
        const note = typeof body.note === 'string' ? cleanLine(body.note, 160) : '';
        overrideProposals.push({
          id,
          file: body.file,
          text: body.text,
          note,
          by: by === 'ask' ? 'ask' : by === 'person' ? 'person' : 'agent',
          agentName: agent?.name || '',
          at: now(),
        });
        while (overrideProposals.length > MAX_PENDING_PROPOSALS) overrideProposals.shift();
        store.touch();
        return {
          body: {
            ok: true,
            proposed: true,
            proposalId: id,
            file: body.file,
            requiresConfirmation: true,
          },
        };
      },
    },
    {
      method: 'POST',
      path: '/api/ai/overrides/confirm',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || typeof body.proposalId !== 'string') throw invalid('Name the override proposal to confirm.');
        const idx = overrideProposals.findIndex((p) => p.id === body.proposalId);
        if (idx === -1) throw new CounterphaseError('That override proposal is no longer there.', 'conflict');
        const proposal = overrideProposals[idx];
        const { revision } = await overrides.saveFile(proposal.file, proposal.text, {
          by: 'person',
          label: proposal.note || `Applied proposed edit to ${proposal.file}`,
        });
        overrideProposals.splice(idx, 1);
        store.touch();
        return replyOverrides({ revision: { id: revision.id, seq: revision.seq, label: revision.label, file: revision.file } });
      },
    },
    {
      method: 'POST',
      path: '/api/ai/overrides/decline',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || typeof body.proposalId !== 'string') throw invalid('Name the override proposal to decline.');
        const idx = overrideProposals.findIndex((p) => p.id === body.proposalId);
        if (idx === -1) throw new CounterphaseError('That override proposal is no longer there.', 'conflict');
        overrideProposals.splice(idx, 1);
        store.touch();
        return replyOverrides();
      },
    },
  ];
}
