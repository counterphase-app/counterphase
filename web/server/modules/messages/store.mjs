/**
 * Message store for agent questions, alerts and results.
 *
 * All agent text is plain text and is stored unchanged: it is never parsed as
 * HTML, never treated as a command, never auto-linkified and never fetched.
 * Agent identity is always by per-agent key hash; the hash is never stored on
 * a message and never appears in a view, an export row or an error response.
 */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { createAgentIdentity } from './identity.mjs';

const KINDS = Object.freeze(['question', 'alert', 'result']);
const PRIORITIES = Object.freeze(['normal', 'urgent']);
const MESSAGE_STATES = Object.freeze(['new', 'seen', 'answered', 'collected', 'expired']);
const ANSWER_STATES = Object.freeze(['pending_collect', 'collected', 'expired']);
const RESERVED_VISIBILITY = new Set(['private', 'no-ai', 'noAI']);
const RESERVED_FIELDS = ['privateItemId', 'noAIItemId', 'noAiItemId'];

const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const toMs = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value);
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value.trim());
    if (Number.isFinite(ms)) return ms;
  }
  return Number.NaN;
};
const iso = (ms) => new Date(ms).toISOString();
const newMessageId = () => `msg-${crypto.randomBytes(8).toString('hex')}`;
const newAnswerId = () => `ans-${crypto.randomBytes(8).toString('hex')}`;

/** Read a required plain-text field. Objects and arrays are refused; the text itself is kept unchanged. */
const readString = (label, value, { required = false, max = 0 } = {}) => {
  if (typeof value !== 'string') throw invalid(`${label} must be text.`);
  if (required && !value.trim()) throw invalid(`${label} must not be empty.`);
  if (max && value.length > max) throw invalid(`${label} can have at most ${max} characters.`);
  return value;
};

const readOptionalString = (label, value, max = 0) => {
  if (value === undefined || value === null || value === '') return null;
  return readString(label, value, { max });
};

const oneOf = (label, list) => (value) => {
  if (!list.includes(value)) throw invalid(`${label} must be one of: ${list.join(', ')}.`);
  return value;
};

/** Effective message state taking expiry into account. */
function effectiveState(entry, atMs) {
  if ((entry.state === 'new' || entry.state === 'seen' || entry.state === 'answered') && atMs >= Date.parse(entry.expiresAt)) {
    return 'expired';
  }
  return entry.state;
}

/** Effective answer state: a pending answer dies with its question. */
function effectiveAnswerState(answer, entry, atMs) {
  if (answer.state === 'pending_collect' && atMs >= Date.parse(entry.expiresAt)) return 'expired';
  return answer.state;
}

/**
 * @param {{ now?: () => number, identity?: ReturnType<typeof createAgentIdentity> }} [options]
 */
export function createMessagesStore({ now = Date.now, identity } = {}) {
  const agents = identity || createAgentIdentity({ now });
  /** @type {Map<string, any>} */
  const messages = new Map();

  const canSend = (agentId) => agents.isEligible(agentId, { allowMuted: false });
  const canCollect = (agentId) => agents.isEligible(agentId, { allowMuted: true });

  const findMessage = (messageId) => {
    if (typeof messageId !== 'string' || !messages.has(messageId)) {
      throw new CounterphaseError('That message is no longer there.', 'not_found');
    }
    return messages.get(messageId);
  };

  /** Public answer view. Answers never carry a key hash. */
  const viewAnswer = (answer) => ({
    id: answer.id,
    agentId: answer.agentId,
    project: answer.project,
    text: answer.text,
    choiceIndex: answer.choiceIndex,
    createdAt: answer.createdAt,
    state: answer.state,
  });

  /** Public message view. The key hash is not stored here, so it cannot leak. */
  const viewMessage = (entry, atMs) => {
    const muted = Boolean(agents.get(entry.agentId)?.muted);
    const state = effectiveState(entry, atMs);
    const suppressedByMute = muted && state !== 'collected' && state !== 'expired';
    return {
      id: entry.id,
      agentId: entry.agentId,
      key: entry.key,
      kind: entry.kind,
      priority: entry.priority,
      title: entry.title,
      text: entry.text,
      project: entry.project,
      line: entry.line,
      link: entry.link,
      createdAt: entry.createdAt,
      expiresAt: entry.expiresAt,
      state,
      answerType: entry.answerType,
      choices: [...entry.choices],
      answers: entry.answers.map((answer) => ({ ...viewAnswer(answer), state: effectiveAnswerState(answer, entry, atMs) })),
      notificationState: { ...entry.notificationState },
      suppressedByMute,
    };
  };

  /** @param {{ id: string, name: string, keyHash: string, approved?: boolean, muted?: boolean, removedAt?: string | null }} record */
  function registerAgent(record) {
    return agents.register(record);
  }

  /** Person-only: approve or unapprove an agent. */
  function approveAgent(agentId, approved, at = now()) {
    return agents.approve(agentId, approved, at);
  }

  /** Person-only: mute or unmute an agent. Muting hides existing uncollected messages, but never deletes them. */
  function setAgentMuted(agentId, muted, at = now()) {
    return agents.setMuted(agentId, muted, at);
  }

  /**
   * Ingest one message from an agent. The agent must be approved, named,
   * present and unmuted; the key hash must match the agent id.
   */
  function ingestAgentMessage({ agentId, keyHash, key, kind, priority = 'normal', title, text = '', project = null, line = null, link = null, expiresAt, answerType = 'text', choices = [] } = {}) {
    if (!isRecord(arguments[0])) throw invalid('Send an object with the message to store.');
    const payload = arguments[0];
    for (const field of RESERVED_FIELDS) {
      if (Object.hasOwn(payload, field)) throw invalid('Private and No-AI items cannot be part of an agent message.');
    }
    if (Object.hasOwn(payload, 'visibility') && RESERVED_VISIBILITY.has(payload.visibility)) {
      throw invalid('Private and No-AI items cannot be part of an agent message.');
    }

    const at = now();
    const atMs = at;

    if (typeof agentId !== 'string' || !agentId.trim()) throw invalid('"agentId" must be a non-empty string.');
    const agent = agents.get(agentId);
    if (!agent) throw new CounterphaseError('The person must approve this agent first, in Counterphase.', 'invalid_request');
    if (typeof keyHash !== 'string' || !keyHash || agent.keyHash !== keyHash) {
      throw new CounterphaseError('This key does not belong to that agent.', 'invalid_request');
    }
    if (agent.name === '' || agent.removedAt !== null) {
      throw new CounterphaseError('The person must approve this agent first, in Counterphase.', 'invalid_request');
    }
    if (agent.approved !== true) {
      throw new CounterphaseError('The person must approve this agent first, in Counterphase.', 'invalid_request');
    }
    if (agent.muted) {
      throw new CounterphaseError('This agent is muted, so it cannot send new messages right now.', 'invalid_request');
    }

    const cleanKey = readString('"key"', key, { required: true, max: 200 });
    const cleanKind = oneOf('"kind"', KINDS)(kind);
    const cleanPriority = oneOf('"priority"', PRIORITIES)(priority);
    const cleanTitle = readString('"title"', title, { required: true, max: 2000 });
    const cleanText = readString('"text"', text, { max: 20000 });
    const cleanProject = readOptionalString('"project"', project, 1000);
    const cleanLine = readOptionalString('"line"', line, 2000);
    const cleanLink = readOptionalString('"link"', link, 2000);
    const cleanChoices = Array.isArray(choices) ? choices : null;
    if (cleanChoices === null) throw invalid('"choices" must be a list of at most 4 short choices.');
    if (cleanChoices.length > 4) throw invalid('"choices" can have at most 4 choices.');
    const keptChoices = cleanChoices.map((choice, index) => readString(`Choice ${index + 1}`, choice, { required: true, max: 200 }));
    if (new Set(keptChoices).size !== keptChoices.length) throw invalid('Each choice must be different.');

    const providedAnswerType = Object.hasOwn(payload, 'answerType') ? payload.answerType : undefined;
    if (providedAnswerType !== undefined && !['text', 'choice'].includes(providedAnswerType)) {
      throw invalid('"answerType" must be "text" or "choice".');
    }

    let cleanAnswerType;
    if (cleanKind === 'question') {
      if (keptChoices.length) {
        if (providedAnswerType !== undefined && providedAnswerType !== 'choice') throw invalid('A question with choices must have "answerType" of "choice".');
        cleanAnswerType = 'choice';
      } else {
        if (providedAnswerType === 'choice') throw invalid('A choice question needs at least one choice.');
        cleanAnswerType = 'text';
      }
    } else {
      if (keptChoices.length) throw invalid('Only a question can have choices.');
      if (providedAnswerType === 'choice') throw invalid('Only a question can have choices.');
      cleanAnswerType = 'text';
    }

    const expiryMs = toMs(expiresAt);
    if (!Number.isFinite(expiryMs)) throw invalid('"expiresAt" must be a future ISO date-time string or epoch milliseconds.');
    if (expiryMs <= atMs) throw invalid('"expiresAt" must be in the future.');
    const cleanExpiresAt = iso(expiryMs);

    // Deduplicate by (agentId, key) while the existing message has not expired.
    for (const existing of messages.values()) {
      if (existing.agentId === agentId && existing.key === cleanKey && effectiveState(existing, atMs) !== 'expired') {
        return { ...viewMessage(existing, atMs), duplicate: true };
      }
    }

    const entry = {
      id: newMessageId(),
      agentId,
      key: cleanKey,
      kind: cleanKind,
      priority: cleanPriority,
      title: cleanTitle,
      text: cleanText,
      project: cleanProject,
      line: cleanLine,
      link: cleanLink,
      createdAt: iso(atMs),
      expiresAt: cleanExpiresAt,
      state: 'new',
      answerType: cleanAnswerType,
      choices: keptChoices,
      answers: [],
      notificationState: { dismissedAt: null, seenAt: null, answeredAt: null, collectedAt: null },
      suppressedByMute: false,
    };
    messages.set(entry.id, entry);
    return { ...viewMessage(entry, atMs), duplicate: false };
  }

  /** The person answers a question. Identity and project are read from the message, never from the request. */
  function answerAgentMessage({ agentId, questionId, text, choiceIndex = null, now: at = now() } = {}) {
    if (!isRecord(arguments[0])) throw invalid('Send an object with the answer to store.');
    const payload = arguments[0];
    if (Object.hasOwn(payload, 'project')) {
      throw invalid('The answer belongs to the question\'s project, so do not send "project".');
    }
    const atMs = toMs(at);
    const entry = findMessage(questionId);
    if (entry.kind !== 'question') throw invalid('Only a question can be answered.');
    if (typeof agentId !== 'string' || entry.agentId !== agentId) {
      throw new CounterphaseError('That is not this agent\'s question.', 'invalid_request');
    }
    const state = effectiveState(entry, atMs);
    if (state === 'expired') throw new CounterphaseError('This question has expired and can no longer be answered.', 'conflict');
    if (state === 'collected') throw new CounterphaseError('The agent already collected your answer.', 'conflict');

    let answerText;
    let cleanChoiceIndex = null;
    if (entry.answerType === 'choice') {
      if (!Number.isInteger(choiceIndex) || choiceIndex < 0 || choiceIndex >= entry.choices.length) {
        throw invalid(`Choose one of the given answers (1 to ${entry.choices.length}).`);
      }
      cleanChoiceIndex = choiceIndex;
      answerText = entry.choices[choiceIndex];
    } else {
      if (choiceIndex !== null && choiceIndex !== undefined) throw invalid('A free-text answer has no choice number.');
      answerText = readString('Your answer', text, { required: true, max: 20000 });
    }

    const answer = {
      id: newAnswerId(),
      agentId: entry.agentId,
      project: entry.project,
      text: answerText,
      choiceIndex: cleanChoiceIndex,
      createdAt: iso(atMs),
      state: 'pending_collect',
    };
    entry.answers.push(answer);
    if (entry.state === 'new' || entry.state === 'seen') entry.state = 'answered';
    if (!entry.notificationState.answeredAt) entry.notificationState.answeredAt = iso(atMs);
    return viewAnswer(answer);
  }

  /** The person dismisses a message. A dismissed question stays answerable. */
  function dismissAgentMessage({ messageId, now: at = now() } = {}) {
    const entry = findMessage(messageId);
    const atMs = toMs(at);
    if (entry.kind === 'question') {
      entry.notificationState.dismissedAt = iso(atMs);
    } else {
      if (entry.state === 'new') entry.state = 'seen';
      entry.notificationState.seenAt = iso(atMs);
    }
    return viewMessage(entry, atMs);
  }

  /** Persist expiry: questions, alerts, results and their pending answers expire. */
  function expireAgentMessages(at = now()) {
    const atMs = toMs(at);
    const expired = [];
    for (const entry of messages.values()) {
      if (entry.state === 'collected') continue;
      if (atMs < Date.parse(entry.expiresAt)) continue;
      for (const answer of entry.answers) {
        if (answer.state === 'pending_collect') answer.state = 'expired';
      }
      entry.state = 'expired';
      expired.push(entry.id);
    }
    return expired;
  }

  /** What the person sees. Muted agents' uncollected messages are hidden unless asked for. */
  function listMessagesForUser({ includeSuppressed = false } = {}) {
    const atMs = now();
    const out = [];
    for (const entry of messages.values()) {
      const view = viewMessage(entry, atMs);
      if (view.state === 'expired') continue;
      if (view.suppressedByMute && !includeSuppressed) continue;
      out.push(view);
    }
    return out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  /** The owning, eligible agent reads its uncollected answers since `since`. */
  function getRepliesForAgent({ agentId, since } = {}) {
    if (!canCollect(agentId)) return { replies: [] };
    const sinceMs = since === undefined || since === null ? 0 : toMs(since);
    if (!Number.isFinite(sinceMs)) throw invalid('"since" must be an ISO date-time string or epoch milliseconds.');
    const atMs = now();
    const replies = [];
    for (const entry of messages.values()) {
      if (entry.agentId !== agentId) continue;
      const state = effectiveState(entry, atMs);
      if (state === 'expired') continue;
      for (const answer of entry.answers) {
        if (answer.state !== 'pending_collect') continue;
        if (effectiveAnswerState(answer, entry, atMs) === 'expired') continue;
        if (Date.parse(answer.createdAt) <= sinceMs) continue;
        replies.push({
          questionId: entry.id,
          answerId: answer.id,
          text: answer.text,
          choiceIndex: answer.choiceIndex,
          project: answer.project,
          createdAt: answer.createdAt,
        });
      }
    }
    return { replies };
  }

  /** The owning, eligible agent confirms one answer it has collected. */
  function ackReply({ agentId, questionId, answerId, now: at = now() } = {}) {
    if (!canCollect(agentId)) {
      throw new CounterphaseError('Only the agent that the person approved can collect replies.', 'invalid_request');
    }
    const atMs = toMs(at);
    const entry = findMessage(questionId);
    if (entry.agentId !== agentId) {
      throw new CounterphaseError('That reply is not waiting for this agent.', 'not_found');
    }
    const answer = entry.answers.find((one) => one.id === answerId);
    if (!answer || answer.agentId !== agentId) {
      throw new CounterphaseError('That reply is not waiting for this agent.', 'not_found');
    }
    if (effectiveAnswerState(answer, entry, atMs) === 'expired') {
      throw new CounterphaseError('This answer expired with its question and can no longer be collected.', 'conflict');
    }
    answer.state = 'collected';
    if (entry.answers.every((one) => one.state !== 'pending_collect') && entry.state !== 'collected') {
      entry.state = 'collected';
    }
    if (!entry.notificationState.collectedAt) entry.notificationState.collectedAt = iso(atMs);
    return { ok: true, answerId, state: 'collected' };
  }

  return {
    registerAgent,
    approveAgent,
    setAgentMuted,
    ingestAgentMessage,
    answerAgentMessage,
    dismissAgentMessage,
    expireAgentMessages,
    listMessagesForUser,
    getRepliesForAgent,
    ackReply,
    agents,
    messages,
  };
}

export const MESSAGE_KINDS = KINDS;
export const MESSAGE_PRIORITIES = PRIORITIES;
export const MESSAGE_STATE_LIST = MESSAGE_STATES;
export const ANSWER_STATE_LIST = ANSWER_STATES;
