/**
 * 3d · Claude Code and Codex hook facts.
 *
 * Pure reduction of allow-listed agent hook events into short, deduplicated
 * facts ({sessionKey,key,at,kind}) for one trusted host and provider. No
 * prompts, proposals, work writes or path resolution happen here: Stop hooks
 * may be forwarded twice and the separate missed-agreements prompt runs at
 * most once elsewhere, so this module only records what a hook actually said.
 */

import { dedupeKeyOf } from '../agent-events/book.mjs';
import { ALLOWED_FIELDS, readAgentEvent } from '../agent-events/read.mjs';
import { sourceId } from './records.mjs';

const ALLOWED_EVENTS = Object.freeze({
  claude: new Set(['session_start', 'stop', 'notification']),
  codex: new Set(['session_start', 'stop', 'permission_request']),
});

const VALID_PROVIDERS = new Set(['claude', 'codex']);

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Snapshot only JSON data properties. Never invoke getters or inherit fields.
function snapshotEvent(raw) {
  if (!isObjectLike(raw)) return null;
  const body = Object.create(null);
  for (const key of Reflect.ownKeys(raw)) {
    if (!ALLOWED_FIELDS.includes(key)) return null;
    const property = Object.getOwnPropertyDescriptor(raw, key);
    if (!property?.enumerable || !Object.hasOwn(property, 'value')) return null;
    body[key] = property.value;
  }
  return body.at === undefined ? null : body;
}

function validHostId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[\0/\\]/.test(value);
}

/**
 * Stable opaque identity for one hook session.
 */
export function sessionKey(hostId, provider, sessionId) {
  return sourceId('session', hostId, provider, sessionId);
}

/**
 * Reduces hook events for one trusted grant into facts and gaps.
 *
 * Grant shape:
 * - enabled: true, authenticated: true (revoked otherwise)
 * - scope: 'public', personScope: 'local' (scope otherwise)
 * - hostId: opaque local host id
 * - provider: 'claude' | 'codex' (t3 and unknown providers are denied)
 * - approved: Map<sessionId, exact canonical cwd>
 *
 * @param {Iterable<unknown>} events raw allow-listed hook event bodies
 * @param {unknown} grant
 * @returns {{ facts: Array<{sessionKey:string,key:string,at:number,kind:string}>, gaps: string[] }}
 */
export function hookFacts(events, grant) {
  const deny = (code) => ({ facts: [], gaps: [code] });

  // Deny before touching `events` at all, including a throwing iterator.
  if (!isObjectLike(grant)) return deny('missing');
  if (grant.enabled !== true) return deny('revoked');
  if (grant.authenticated !== true) return deny('revoked');
  if (grant.scope !== 'public') return deny('scope');
  if (grant.personScope !== 'local') return deny('scope');
  if (!validHostId(grant.hostId)) return deny('missing');
  if (!VALID_PROVIDERS.has(grant.provider)) return deny('missing');
  if (!(grant.approved instanceof Map)) return deny('missing');

  const hostId = grant.hostId;
  const provider = grant.provider;
  const approved = grant.approved;
  const allowedEvents = ALLOWED_EVENTS[provider];

  let iterator;
  try {
    if (events == null || typeof events[Symbol.iterator] !== 'function') {
      return deny('invalid-hook');
    }
    iterator = events[Symbol.iterator]();
  } catch {
    return deny('invalid-hook');
  }

  const byKey = new Map();
  const gapSet = new Set();

  const internalize = (raw) => {
    // One broken event must never abort the rest of the batch: guard the
    // whole reduction of a single body (including property reads, the strict
    // allow-list parser and the approved-cwd lookup) and turn any failure into
    // the fixed invalid-hook gap.
    try {
      const body = snapshotEvent(raw);
      if (!body) return null;
      const event = readAgentEvent(body, { now: () => 0 });
      if (event.cwd !== body.cwd) return null;
      if (event.source !== provider) return null;
      if (!allowedEvents.has(event.event)) return null;
      if (typeof event.sessionId !== 'string' || !approved.has(event.sessionId)) return null;
      if (approved.get(event.sessionId) !== event.cwd) return null;

      const key = sourceId('hook', hostId, 'event', dedupeKeyOf(event));
      return {
        sessionKey: sessionKey(hostId, provider, event.sessionId),
        key,
        at: event.at,
        kind: event.event,
      };
    } catch {
      return null;
    }
  };

  try {
    for (let step = iterator.next(); !step.done; step = iterator.next()) {
      const fact = internalize(step.value);
      if (!fact) {
        gapSet.add('invalid-hook');
        continue;
      }
      const existing = byKey.get(fact.key);
      if (!existing || fact.at < existing.at) byKey.set(fact.key, fact);
    }
  } catch {
    gapSet.add('invalid-hook');
  }

  const facts = [...byKey.values()].sort((a, b) => (a.at - b.at) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { facts, gaps: [...gapSet] };
}
