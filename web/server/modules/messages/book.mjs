/**
 * Messages from approved agents: questions, alerts and results. Each belongs to one agent,
 * and only that agent can change it or read the person's answer.
 *
 * @typedef {{ n: number, answer: string, at: number, toldAt?: number }} Reply
 * @typedef {{
 *   id: string, ref: string, agent: string | null, agentName?: string, formerAgent?: string, revision: number,
 *   kind: 'question' | 'alert' | 'result', priority: 'normal' | 'urgent', title: string,
 *   text?: string, project?: string, statusLine?: string, link?: string,
 *   answers?: string[], allowFreeText?: boolean, expiresAt: number,
 *   state: 'new' | 'seen' | 'answered' | 'collected' | 'expired',
 *   seenAt?: number, reply?: Reply, collectedAt?: number,
 *   removedAt?: number, removedBy?: 'agent' | 'person',
 *   createdAt: number, changedAt: number,
 * }} MessageEntry
 */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { DEFAULT_EXPIRY_MS, invalid, MAX, readConfirm, readReplyText, readSendBody } from './read.mjs';
import { COUNT_ROW } from './tables.mjs';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** An answered question stops waiting for its agent after this long. */
const WAIT_MS = 7 * DAY_MS;
/** Expired, seen or collected messages stay this long before automatic tidy-up. */
const KEPT_MS = 90 * DAY_MS;
/** Removed messages keep their full text for Undo this long, then only the ref tombstone. */
const REMOVED_MS = 30 * DAY_MS;
/** Tombstones remembered per agent so a removed message cannot be resurrected with the same id. */
const MAX_REMOVED = 2000;
const ROW = 'message';

const newId = () => `msg-${crypto.randomBytes(8).toString('hex')}`;
const orNull = (value) => (value === '' || value === undefined ? null : value);
const isSame = (a, b) => JSON.stringify(orNull(a)) === JSON.stringify(orNull(b));

/** Effective state taking expiry into account. @param {MessageEntry} entry @param {number} at */
export function effectiveState(entry, at) {
  if ((entry.state === 'new' || entry.state === 'seen') && entry.expiresAt <= at) return 'expired';
  return entry.state;
}

function canDeliverReply(entry, at) {
  return !entry.notToldAt && entry.reply?.at > at - WAIT_MS;
}

// Both history and refused edits disclose the current version to the agent.
function agentEntry(entry, at) {
  const message = { ...entry, state: effectiveState(entry, at) };
  if (!canDeliverReply(entry, at)) delete message.reply;
  return message;
}

/** Whether incoming fields match the existing entry (for idempotent retries without a revision). */
function matchesExisting(entry, fields) {
  const keys = ['kind', 'priority', 'title', 'text', 'project', 'statusLine', 'link', 'answers', 'allowFreeText'];
  for (const key of keys) {
    if (fields[key] === undefined) continue;
    // "answers": [] means free text, the same as leaving answers out; a stored entry has no empty answers.
    if (key === 'answers' && Array.isArray(fields[key]) && !fields[key].length && !entry[key]?.length) continue;
    if (!isSame(entry[key], fields[key])) return false;
  }
  if (fields.expiresAt !== undefined && Math.abs(entry.expiresAt - fields.expiresAt) > 1000) return false;
  return true;
}

/** @param {{ store: any, now: () => number, onChange: () => void }} options */
export function openMessages({ store, now, onChange }) {
  const { [COUNT_ROW]: counter, ...saved } = store.readRecords('messages');
  /** @type {Record<string, MessageEntry>} */
  let entries = saved;
  let count = counter?.n || 0;
  const base = counter?.base || 0;
  let top = Math.max(base, counter?.top || 0);

  /** Clean up very old finished/removed entries, keeping ref tombstones for removed ones. */
  function keep(all) {
    const at = now();
    return Object.fromEntries(Object.entries(all).flatMap(([id, one]) => {
      if (!one) return [];
      if (one.removedAt && one.removedAt <= at - REMOVED_MS) {
        const { ref, agent, formerAgent, revision, kind, priority, expiresAt, state, removedAt, removedBy, createdAt } = one;
        return [[id, { id, ref, agent, ...(formerAgent ? { formerAgent } : {}), revision, kind, priority, title: '', expiresAt, state, removedAt, removedBy, createdAt, changedAt: removedAt }]];
      }
      const st = effectiveState(one, at);
      const settledAt = one.collectedAt ?? one.notToldAt ?? one.seenAt ?? one.expiresAt ?? one.changedAt;
      if (!one.removedAt && (['expired', 'collected', 'seen'].includes(st) || (st === 'answered' && one.notToldAt)) && settledAt <= at - KEPT_MS) {
        return [];
      }
      return [[id, one]];
    }));
  }

  function trim(all) {
    const removed = Object.values(all).filter((one) => one.removedAt);
    if (removed.length <= MAX_REMOVED) return all;
    const byAgent = Map.groupBy(removed, (one) => one.agent || one.formerAgent || '');
    const gone = new Set([...byAgent.values()].flatMap((list) => list.sort((a, b) => b.changedAt - a.changedAt).slice(MAX_REMOVED).map(({ id }) => id)));
    return gone.size ? Object.fromEntries(Object.entries(all).filter(([id]) => !gone.has(id))) : all;
  }

  const isGone = (one) => !one || Boolean(one.removedAt);

  function write(patch) {
    const next = trim(keep({ ...entries, ...patch }));
    for (const one of Object.values(patch)) if (one?.revision > top) top = one.revision;
    store.saveRecords({ messages: { ...next, [COUNT_ROW]: { n: count, base, top } } });
    for (const id of Object.keys(patch)) {
      if (isGone(entries[id]) !== isGone(next[id])) store.markDeleted(ROW, id, isGone(next[id]));
    }
    entries = next;
    onChange();
  }

  function record(label, patch, by) {
    const id = crypto.randomBytes(8).toString('hex');
    const ids = Object.keys(patch);
    const was = Object.fromEntries(ids.map((one) => [one, entries[one] || null]));
    const first = Object.values(patch).find(Boolean) || Object.values(was).find(Boolean);
    const gone = ids.filter((one) => isGone(patch[one]) && !isGone(entries[one]));
    const keyed = (value) => Object.fromEntries(ids.map((one) => [`${ROW}:${one}`, value]));
    write(patch);
    store.recordChange({
      kind: ROW, by, label, title: first?.title || 'Message',
      ...(ids.length > 1 ? { count: ids.length } : {}),
      before: keyed(null), after: keyed(id), merges: false,
      undo: { path: '/api/messages/undo', body: { id }, was, ...(gone.length ? { gone } : {}) },
    });
    return id;
  }

  const ofAgent = (agentId) => Object.values(entries).filter((one) => one.agent === agentId);
  const openCountOf = (agentId, at) => ofAgent(agentId).filter((one) => {
    if (one.removedAt) return false;
    const st = effectiveState(one, at);
    return st !== 'expired' && st !== 'collected';
  }).length;
  const hourlyNewCountOf = (agentId, at) => ofAgent(agentId).filter((one) => one.createdAt > at - HOUR_MS).length;

  function find(id) {
    const entry = typeof id === 'string' && Object.hasOwn(entries, id) ? entries[id] : null;
    if (!entry || entry.removedAt) throw new CounterphaseError('That message is no longer there.', 'conflict');
    return entry;
  }

  function applyFields(baseEntry, fields) {
    const next = { ...baseEntry };
    for (const [key, value] of Object.entries(fields)) {
      if (orNull(value) === null || (Array.isArray(value) && !value.length)) delete next[key];
      else next[key] = value;
    }
    if (next.kind !== 'question') {
      delete next.answers;
      delete next.allowFreeText;
    } else if (next.allowFreeText === undefined) {
      next.allowFreeText = !(next.answers?.length);
    }
    return next;
  }

  /** Confirm reply numbers for an agent. */
  function confirmFor(agentId, numbers, patch, notes, at) {
    const confirmed = [];
    for (const n of numbers) {
      const entry = Object.values(entries).find((one) => one.agent === agentId && !one.removedAt && one.state === 'answered' && one.reply?.n === n && canDeliverReply(one, at));
      if (!entry) {
        notes.push(`Reply ${n} does not wait for you any more.`);
        continue;
      }
      const current = patch[entry.id] || entry;
      patch[entry.id] = { ...current, state: 'collected', collectedAt: at, revision: current.revision + 1, changedAt: at };
      confirmed.push(n);
    }
    return confirmed;
  }

  return {
    /** All non-removed messages, with effective expiry applied. */
    list() {
      const at = now();
      return Object.values(entries)
        .filter((one) => !one.removedAt)
        .map((one) => ({ ...one, state: effectiveState(one, at) }));
    },

    /** All non-removed messages of one agent. */
    listForAgent(agentId) {
      const at = now();
      return ofAgent(agentId)
        .filter((one) => !one.removedAt)
        .map((one) => agentEntry(one, at))
        .sort((a, b) => b.changedAt - a.changedAt);
    },

    /** Waiting (unconfirmed) replies for one agent. */
    repliesFor(agentId) {
      const at = now();
      return ofAgent(agentId)
        .filter((one) => !one.removedAt && one.state === 'answered' && canDeliverReply(one, at))
        .sort((a, b) => a.reply.n - b.reply.n)
        .map((one) => ({
          n: one.reply.n,
          id: one.ref,
          title: one.title,
          answer: one.reply.answer,
          answeredAt: one.reply.at,
          revision: one.revision,
        }));
    },

    /** Record that the agent has heard of these replies. */
    told(agentId, replies) {
      const at = now();
      const patch = {};
      for (const { n } of replies) {
        const entry = ofAgent(agentId).find((one) => !one.removedAt && one.state === 'answered' && one.reply?.n === n);
        if (entry && !entry.reply.toldAt) {
          patch[entry.id] = { ...entry, reply: { ...entry.reply, toldAt: at } };
        }
      }
      if (Object.keys(patch).length) {
        write(patch);
        return true;
      }
      return false;
    },

    /** Send or update a message, and/or confirm reply numbers. */
    send(agent, body) {
      const at = now();
      const { confirm, message } = readSendBody(body, { now: at });
      const patch = {};
      const notes = [];
      const confirmed = confirmFor(agent.id, confirm, patch, notes, at);
      let stored = null;
      let refused = null;
      let isNew = false;
      let reopened = null;

      if (message) {
        const { ref, revision, fields } = message;
        const existing = ofAgent(agent.id).find((one) => one.ref === ref);
        const former = !existing && Object.values(entries).find((one) => one.formerAgent === agent.id && one.ref === ref);
        if (former) {
          refused = { id: ref, why: former.removedAt ? 'The person removed this message. Choose a new id for a new message.' : 'It belongs to the person now, because they removed you once. Use another id for something new.' };
        } else if (!existing) {
          if (revision !== undefined) {
            refused = { id: ref, why: 'There is no message of yours with that id. Leave out "revision" to send a new one.' };
          } else if (!fields.kind || !fields.title) {
            throw invalid('A new message needs "kind" (question, alert or result) and "title".');
          } else if (openCountOf(agent.id, at) >= MAX.messagesPerAgent) {
            throw invalid(`An agent can have at most ${MAX.messagesPerAgent} open messages. Wait for old ones to expire or be handled.`);
          } else if (hourlyNewCountOf(agent.id, at) >= MAX.newPerAgentPerHour) {
            throw new CounterphaseError(`An agent can send at most ${MAX.newPerAgentPerHour} new messages an hour. Wait before sending more.`, 'rate_limited');
          } else {
            const id = newId();
            const entry = applyFields({
              id, ref, agent: agent.id, agentName: agent.name,
              revision: Math.max(base, 0) + 1,
              kind: fields.kind, priority: fields.priority || 'normal', title: fields.title,
              expiresAt: fields.expiresAt ?? at + DEFAULT_EXPIRY_MS[fields.kind],
              state: 'new', createdAt: at, changedAt: at,
            }, fields);
            patch[id] = entry;
            stored = { id: ref, revision: entry.revision, state: entry.state };
            isNew = true;
          }
        } else if (existing.removedAt) {
          refused = { id: ref, why: 'The person removed this message. Choose a new id for a new message.' };
        } else if (revision === undefined) {
          const current = patch[existing.id] || existing;
          if (matchesExisting(current, fields)) {
            stored = { id: ref, revision: current.revision, state: effectiveState(current, at) };
          } else {
            refused = { id: ref, why: 'This message already exists. Name its present "revision" to change it.', entry: agentEntry(current, at) };
          }
        } else {
          const current = patch[existing.id] || existing;
          if (revision < current.revision && matchesExisting(current, fields)) {
            // Sent again, because the first answer got lost on the way.
            stored = { id: ref, revision: current.revision, state: effectiveState(current, at) };
          } else if (revision !== current.revision) {
            refused = { id: ref, why: 'This message changed since you saw it. Name its present "revision" to change it.', entry: agentEntry(current, at) };
          } else if (current.state === 'answered' || current.state === 'collected') {
            refused = { id: ref, why: 'This question has already been answered and cannot be changed.', entry: agentEntry(current, at) };
          } else {
            const nextKind = fields.kind ?? current.kind;
            if (nextKind !== 'question' && (fields.answers?.length || fields.allowFreeText === true)) {
              throw invalid('Only a question can have "answers" or "allowFreeText".');
            }
            const wasExpired = effectiveState(current, at) === 'expired';
            const reallyChanged = !matchesExisting(current, fields);
            const updated = applyFields({ ...current, revision: current.revision + 1, changedAt: at }, fields);
            if ((wasExpired || (current.state === 'seen' && reallyChanged)) && updated.expiresAt > at) {
              updated.state = 'new';
              delete updated.seenAt;
              reopened = existing.id;
            }
            patch[existing.id] = updated;
            stored = { id: ref, revision: updated.revision, state: effectiveState(updated, at) };
          }
        }
      }

      if (Object.keys(patch).length) write(patch);
      return { stored, confirmed, refused, notes, isNew, reopened };
    },

    /** The person answers a question. Allowed only while not expired and not yet collected. */
    answer(id, rawAnswer, revision) {
      const at = now();
      const entry = find(id);
      if (entry.kind !== 'question') throw invalid('Only a question can be answered.');
      if (revision !== undefined) {
        if (!Number.isSafeInteger(revision) || revision < 1) throw invalid('"revision" must be a positive integer.');
        if (revision !== entry.revision) {
          throw new CounterphaseError('This question changed before your answer was sent. Check the new question and try again.', 'conflict');
        }
      }
      const st = effectiveState(entry, at);
      if (st === 'expired') throw new CounterphaseError('This question has expired and can no longer be answered.', 'conflict');
      if (st === 'collected') throw new CounterphaseError('The agent already collected your answer.', 'conflict');
      const answer = readReplyText(rawAnswer);
      if (entry.answers?.length && !entry.allowFreeText && !entry.answers.includes(answer)) {
        throw invalid('Choose one of the given answers.');
      }
      const next = {
        ...entry,
        state: 'answered',
        seenAt: entry.seenAt ?? at,
        reply: { n: (count += 1), answer, at },
        revision: entry.revision + 1,
        changedAt: at,
      };
      const undo = record('Answered a question from your agent', { [id]: next }, 'person');
      return { undo, message: next };
    },

    /** Mark a message as seen (e.g. dismissing an alert or notification). Does not answer a question. */
    markSeen(id) {
      const at = now();
      const entry = find(id);
      const st = effectiveState(entry, at);
      if (st !== 'new') return { message: { ...entry, state: st } };
      const next = { ...entry, state: 'seen', seenAt: at, changedAt: at };
      write({ [id]: next });
      return { message: next };
    },

    /** Remove a message (with Undo). */
    remove(id) {
      const at = now();
      const entry = find(id);
      const next = { ...entry, removedAt: at, removedBy: 'person', revision: entry.revision + 1, changedAt: at };
      return { undo: record('Removed a message from your agent', { [id]: next }, 'person') };
    },

    /** Undo a person's answer or removal. Refused if the agent already collected the answer. */
    undo(changeId) {
      if (typeof changeId !== 'string' || !changeId) throw invalid('Say which change to undo.');
      const rows = store.findChanges(ROW);
      const idx = rows.findIndex(({ undo }) => undo?.body?.id === changeId);
      if (idx < 0) throw new CounterphaseError('That change can no longer be undone.', 'conflict');
      const { n, keys, undo: { was = {} } } = rows[idx];
      if (rows.slice(idx + 1).some((later) => later.keys.some((key) => keys.includes(key)))) {
        throw new CounterphaseError('This was changed again since. Undo that first.', 'conflict');
      }
      const at = now();
      const patch = {};
      for (const [id, prev] of Object.entries(was)) {
        const current = entries[id];
        const isUndoingAnswer = Boolean(!current?.removedAt && current?.reply && (!prev?.reply || prev.reply.n !== current.reply.n));
        if (isUndoingAnswer) {
          if (current.state === 'collected') {
            throw new CounterphaseError('The agent already collected this answer, so it cannot be undone.', 'conflict');
          }
          if (current.reply.toldAt) {
            throw new CounterphaseError('The agent already read this answer, so it cannot be undone.', 'conflict');
          }
        }
        if (prev) {
          const nextRev = Math.max(current?.revision || 0, prev.revision || 0) + 1;
          const detached = current && current.agent === null
            ? { agent: null, formerAgent: current.formerAgent || prev.agent || prev.formerAgent }
            : {};
          patch[id] = { ...prev, ...detached, revision: nextRev, changedAt: at };
        } else {
          patch[id] = null;
        }
      }
      if (Object.keys(patch).length) write(patch);
      store.endChange(n, { isUndone: true });
    },

    /** Answered questions do not wait for ever: after 7 days (or when the agent is gone) they stop waiting. */
    stopWaiting() {
      const at = now();
      const patch = Object.fromEntries(
        Object.values(entries)
          .filter((one) => !one.removedAt && one.state === 'answered' && one.reply && !one.notToldAt && (!one.agent || one.reply.at <= at - WAIT_MS))
          .map((one) => [one.id, { ...one, notToldAt: at, changedAt: at }]),
      );
      if (Object.keys(patch).length) write(patch);
    },

    /** An agent was removed: its messages stay as the person's by default. */
    leave(agentId) {
      const at = now();
      const patch = Object.fromEntries(
        ofAgent(agentId).map((one) => [
          one.id,
          { ...one, agent: null, formerAgent: agentId, ...(one.state === 'answered' && one.reply && !one.notToldAt ? { notToldAt: at } : {}) },
        ]),
      );
      if (Object.keys(patch).length) write(patch);
    },

    /** After removing an agent, the person chose to remove its messages too. */
    removeFormer(agentId) {
      const at = now();
      const patch = Object.fromEntries(
        Object.values(entries)
          .filter((one) => !one.agent && one.formerAgent === agentId && !one.removedAt)
          .map((one) => [one.id, { ...one, removedAt: at, removedBy: 'person', revision: one.revision + 1, changedAt: at }]),
      );
      if (!Object.keys(patch).length) return '';
      return record('Removed messages of a removed agent', patch, 'person');
    },

    /** Person-initiated goal correction/notice delivered through the agent-messages reply queue. */
    receivePersonNotice(agent, { ref, title, project = '', answer }) {
      const at = now();
      const safeRef = `goal-${String(ref || 'item').replace(/[^a-zA-Z0-9._:/#@+-]+/g, '-').slice(0, MAX.id - 5)}`;
      const existing = ofAgent(agent.id).find((one) => one.ref === safeRef && !one.removedAt);
      const id = existing ? existing.id : newId();
      const entry = {
        id,
        ref: safeRef,
        agent: agent.id,
        agentName: agent.name,
        revision: (existing ? existing.revision : Math.max(base, 0)) + 1,
        kind: /** @type {const} */ ('question'),
        priority: /** @type {const} */ ('normal'),
        title: String(title || 'Goal update').slice(0, MAX.title),
        ...(project ? { project: String(project).slice(0, MAX.project) } : {}),
        expiresAt: at + DEFAULT_EXPIRY_MS.question,
        state: /** @type {const} */ ('answered'),
        seenAt: at,
        fromPerson: true,
        reply: { n: (count += 1), answer: String(answer || '').slice(0, MAX.replyText), at },
        createdAt: existing?.createdAt || at,
        changedAt: at,
      };
      write({ [id]: entry });
      return entry;
    },

    agents: () => [...new Set(Object.values(entries).map(({ agent }) => agent).filter(Boolean))],
    countOf: (agentId) => ofAgent(agentId).filter((one) => !one.removedAt).length,
    find: (id) => (typeof id === 'string' && Object.hasOwn(entries, id) && !entries[id].removedAt ? entries[id] : null),
  };
}
