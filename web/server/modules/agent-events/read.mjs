/**
 * Strict allow-list validation for POST /api/agent-events payloads.
 *
 * Every unknown or forbidden field (last_assistant_message, transcript_path, prompts,
 * tool input/output, diffs, env, updates, questions, raw payloads) is rejected with 400
 * without echoing any field name or value.
 */
import path from 'node:path';

import { CounterphaseError } from '../../errors.mjs';

export const EVENT_SOURCES = Object.freeze(['claude', 'codex', 't3']);
export const EVENT_TYPES = Object.freeze([
  'session_start',
  'turn_start',
  'notification',
  'permission_request',
  'subagent_stop',
  'turn_end',
  'stop',
  'session_end',
]);
export const NOTIFICATION_TYPES = Object.freeze([
  'permission_prompt',
  'idle_prompt',
  'elicitation_dialog',
]);
export const ALLOWED_FIELDS = Object.freeze([
  'source',
  'sessionId',
  'turnId',
  'event',
  'cwd',
  'branch',
  'at',
  'notificationType',
]);

const ALLOWED_SET = new Set(ALLOWED_FIELDS);
const SOURCE_SET = new Set(EVENT_SOURCES);
const EVENT_SET = new Set(EVENT_TYPES);
const NOTIFICATION_SET = new Set(NOTIFICATION_TYPES);

/** Opaque identifiers: no slashes, whitespace, control characters or path-like content. */
const ID_RE = /^[A-Za-z0-9._:@-]+$/;
/** Safe single-line branch label: no whitespace, control or hidden characters. */
// eslint-disable-next-line no-control-regex
const UNSAFE_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/;
const BRANCH_RE = /^[^\s]+$/;

export const MAX = Object.freeze({
  id: 128,
  cwd: 1024,
  branch: 160,
});

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function readTimestamp(value, fallbackMs) {
  if (value === undefined) return fallbackMs;
  let ms;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 1) throw invalid('Invalid timestamp.');
    ms = value;
  } else if (typeof value === 'string') {
    if (!value || value.length > 40 || UNSAFE_RE.test(value)) throw invalid('Invalid timestamp.');
    ms = Date.parse(value);
    if (!Number.isFinite(ms) || ms < 1) throw invalid('Invalid timestamp.');
    ms = Math.floor(ms);
  } else {
    throw invalid('Invalid timestamp.');
  }
  return ms;
}

/**
 * Validates and normalizes an incoming hook event payload against the strict allow-list.
 * Throws CounterphaseError('invalid_request') (HTTP 400) on any violation.
 *
 * @param {unknown} body
 * @param {{ now?: () => number }} [options]
 * @returns {{
 *   source: 'claude' | 'codex' | 't3',
 *   sessionId: string,
 *   turnId: string,
 *   event: string,
 *   cwd: string,
 *   branch: string,
 *   at: number,
 *   notificationType?: string,
 * }}
 */
export function readAgentEvent(body, { now = Date.now } = {}) {
  if (!isPlainObject(body)) throw invalid('Expected a JSON object.');

  // Strict allow-list check first: never echo rejected keys or values.
  for (const key of Object.keys(body)) {
    if (!ALLOWED_SET.has(key)) {
      throw invalid('Unexpected field in agent event.');
    }
  }

  const { source, sessionId, turnId, event, cwd, branch, at, notificationType } = body;

  if (typeof source !== 'string' || !SOURCE_SET.has(source)) {
    throw invalid('Invalid event source.');
  }

  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > MAX.id || !ID_RE.test(sessionId)) {
    throw invalid('Invalid sessionId.');
  }

  let cleanTurnId = '';
  if (turnId !== undefined) {
    if (typeof turnId !== 'string' || turnId.length > MAX.id || (turnId !== '' && !ID_RE.test(turnId))) {
      throw invalid('Invalid turnId.');
    }
    cleanTurnId = turnId;
  }

  if (typeof event !== 'string' || !EVENT_SET.has(event)) {
    throw invalid('Invalid event type.');
  }

  if (typeof cwd !== 'string' || !cwd || cwd.length > MAX.cwd || UNSAFE_RE.test(cwd) || !path.isAbsolute(cwd)) {
    throw invalid('Invalid cwd.');
  }
  if (/\.jsonl$/i.test(cwd.trim())) {
    throw invalid('Invalid cwd.');
  }

  let cleanBranch = '';
  if (branch !== undefined) {
    if (typeof branch !== 'string' || branch.length > MAX.branch || UNSAFE_RE.test(branch) || (branch !== '' && !BRANCH_RE.test(branch))) {
      throw invalid('Invalid branch.');
    }
    cleanBranch = branch;
  }

  const timestamp = readTimestamp(at, Math.floor(now()));

  let cleanNotificationType;
  if (notificationType !== undefined) {
    if (event !== 'notification' && event !== 'permission_request') {
      throw invalid('Invalid notificationType.');
    }
    if (typeof notificationType !== 'string' || !NOTIFICATION_SET.has(notificationType)) {
      throw invalid('Invalid notificationType.');
    }
    cleanNotificationType = notificationType;
  }

  return {
    source: /** @type {'claude' | 'codex' | 't3'} */ (source),
    sessionId,
    turnId: cleanTurnId,
    event,
    cwd: cwd.trim(),
    branch: cleanBranch,
    at: timestamp,
    ...(cleanNotificationType ? { notificationType: cleanNotificationType } : {}),
  };
}
