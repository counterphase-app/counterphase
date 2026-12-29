/**
 * 3c · Scoped update_work reports.
 *
 * submitReport(contract, actor, body) dispatches one authorised v2
 * update_work request through an injected 2f contract and returns the
 * acknowledgement plus an internal receipt. It performs no I/O, keeps no
 * parallel store, performs no legacy conversion and no automatic conflict
 * retry, and never mutates its inputs.
 *
 * The module uses the same fixed error codes as 2f (E_INVALID, E_FORBIDDEN,
 * E_REFERENCE, E_CONFLICT, E_EVENT_REUSE, ...) and only reads the trusted
 * actor's identity, explicit request and Stop provenance. The authoritative
 * agent, scope and grant checks stay in 2f. Every acknowledgement is copied
 * defensively and malformed stored or conflict pairs fail closed instead of
 * silently producing a receipt or leaking untrusted values.
 *
 * The Stop provenance is the trusted actor's `stopProposed` boolean, the
 * same field 2f consumes. It is required to be a strict boolean and the
 * legacy `proposed` actor field is refused alongside it, so a missing,
 * ambiguous or untrusted classification fails closed with E_FORBIDDEN
 * before any contract call and no client can bypass the classification.
 *
 * A proposal-classified dispatch, trusted Stop provenance or any change
 * flagged `proposal: true` for an uncertain match, may only create brand
 * new rows at revision 0. Edits (revision > 0) and removals of agreed work
 * are refused with E_FORBIDDEN before dispatch, so trusted Stop or
 * uncertain classification can never modify agreed work. 2f stamps
 * `proposed: true` on the created rows and keeps them separate; the
 * acknowledgement carries `proposed: true` and a null receipt. Only a
 * successful non-proposal acknowledgement produces an internal receipt
 * {key, projectId, stored}.
 */
import { sourceId } from './records.mjs';

const E_INVALID = 'E_INVALID';
const E_FORBIDDEN = 'E_FORBIDDEN';

const OP_ID = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_EVENT_ID = 200;
const MAX_CHANGES = 50;

const UPDATE_V2_KEYS = new Set(['version', 'eventId', 'projectId', 'changes']);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function hasDangerousOwnKey(object) {
  for (const key of Object.getOwnPropertyNames(object)) {
    if (DANGEROUS_KEYS.has(key)) return true;
  }
  return false;
}

/**
 * A change record's prototype must be plain Object.prototype or null, so
 * inherited flags (e.g. Object.create({ proposal: true })) can never be
 * honoured as if they were own fields. Ordinary `{}` and `Object.create(null)`
 * records both pass; any other (non-plain) prototype is rejected before the
 * contract is read or dispatched.
 */
function hasPlainPrototype(value) {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function readOpaqueId(value) {
  return typeof value === 'string' && OP_ID.test(value);
}

function readEventId(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= MAX_EVENT_ID;
}

/** Pass through the contract's fixed code, defaulting to E_INVALID. */
function readCode(result) {
  return isObjectLike(result) && typeof result.code === 'string' && result.code.length > 0
    ? result.code
    : E_INVALID;
}

function refuse(code) {
  return { ack: { ok: false, code }, receipt: null };
}

function validContract(contract) {
  return isObjectLike(contract)
    && typeof contract.listWork === 'function'
    && typeof contract.updateWork === 'function';
}

/**
 * Read only the trusted actor context this module consumes: identity
 * (agentId), explicit request (explicit) and Stop provenance (stopProposed).
 * The actor may carry the full 2f shape (enabled, scope, grants, ...);
 * those are validated by 2f itself and its code is surfaced.
 *
 * The Stop provenance is the only accepted classification channel and must
 * be an unambiguous strict boolean. A missing, non-boolean, doubled or
 * untrusted classification fails closed with E_FORBIDDEN before any
 * contract read.
 */
function readTrustedActor(actor) {
  if (!isObjectLike(actor) || hasDangerousOwnKey(actor)) return { ok: false, code: E_FORBIDDEN };
  if (actor.kind !== 'agent') return { ok: false, code: E_FORBIDDEN };
  if (!readOpaqueId(actor.agentId)) return { ok: false, code: E_FORBIDDEN };
  if (actor.trusted !== true) return { ok: false, code: E_FORBIDDEN };
  if (typeof actor.explicit !== 'boolean') return { ok: false, code: E_FORBIDDEN };
  if (!hasOwn(actor, 'stopProposed') || typeof actor.stopProposed !== 'boolean') {
    return { ok: false, code: E_FORBIDDEN };
  }
  // The legacy `proposed` actor field is ambiguous alongside stopProposed
  // and is refused so a confused or forged classification cannot slip through.
  if (hasOwn(actor, 'proposed')) return { ok: false, code: E_FORBIDDEN };
  return { ok: true, agentId: actor.agentId, stopProposed: actor.stopProposed };
}

/**
 * Validate the v2 update envelope before any contract read. Flat work and
 * unknown versions stay on 2f's legacy path, never here. Untrusted fields,
 * legacy keys and malformed changes are refused before any data is read.
 */
function readEnvelope(body) {
  if (!isObjectLike(body) || hasDangerousOwnKey(body)) return { ok: false, code: E_INVALID };
  if (!hasOwn(body, 'version') || body.version !== 2) return { ok: false, code: E_INVALID };

  const extra = Object.keys(body).filter((key) => !UPDATE_V2_KEYS.has(key));
  if (extra.length > 0) return { ok: false, code: E_INVALID };

  if (!hasOwn(body, 'eventId') || !hasOwn(body, 'projectId') || !hasOwn(body, 'changes')) {
    return { ok: false, code: E_INVALID };
  }
  if (!readEventId(body.eventId)) return { ok: false, code: E_INVALID };
  if (!readOpaqueId(body.projectId)) return { ok: false, code: E_INVALID };
  if (!Array.isArray(body.changes) || body.changes.length < 1 || body.changes.length > MAX_CHANGES) {
    return { ok: false, code: E_INVALID };
  }
  for (const change of body.changes) {
    if (!isObjectLike(change) || hasDangerousOwnKey(change) || !hasPlainPrototype(change)) return { ok: false, code: E_INVALID };
    // Mirror 2f: proposal and remove flags are strictly boolean true and own.
    if (hasOwn(change, 'proposal') && change.proposal !== true) return { ok: false, code: E_INVALID };
    if (hasOwn(change, 'remove') && change.remove !== true) return { ok: false, code: E_INVALID };
  }

  return { ok: true, body };
}

/**
 * Trusted proposal classification before dispatch. A dispatch is a proposal
 * when the trusted actor carries Stop provenance or any change is an
 * uncertain match (`proposal: true`). Proposal-classified dispatches may
 * only create new rows at revision 0; edits or removals of agreed work are
 * refused before any contract call so they can never mutate agreed records.
 */
function readClassification(changes, stopProposed) {
  let proposal = stopProposed;
  for (const change of changes) {
    if (hasOwn(change, 'proposal') && change.proposal === true) proposal = true;
  }
  if (!proposal) return { ok: true, proposal: false };
  // A Stop applies to the whole batch. Otherwise 2f stamps only marked rows,
  // so a mixed acknowledgement could conceal an agreed creation.
  if (!stopProposed && changes.some(change => !hasOwn(change, 'proposal') || change.proposal !== true)) {
    return { ok: false, code: E_FORBIDDEN };
  }

  for (const change of changes) {
    if (hasOwn(change, 'remove') && change.remove === true) {
      return { ok: false, code: E_FORBIDDEN };
    }
    if (change.revision !== 0) return { ok: false, code: E_FORBIDDEN };
  }
  return { ok: true, proposal: true };
}

/**
 * Copy acknowledged {id, revision} pairs. Returns null when any pair is
 * malformed so a misbehaving contract can never yield a partial receipt.
 */
function readStoredPairs(value) {
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const one of value) {
    if (!isObjectLike(one) || hasDangerousOwnKey(one)) return null;
    if (!readOpaqueId(one.id)) return null;
    if (!Number.isSafeInteger(one.revision) || one.revision < 1) return null;
    out.push({ id: one.id, revision: one.revision });
  }
  return out;
}

/**
 * Copy conflict pairs. Returns null when any pair is malformed (including a
 * negative revision) so untrusted conflict values are never passed through.
 */
function readConflictPairs(value) {
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const one of value) {
    if (!isObjectLike(one) || hasDangerousOwnKey(one)) return null;
    if (!readOpaqueId(one.id)) return null;
    if (!Number.isSafeInteger(one.revision) || one.revision < 0) return null;
    out.push({ id: one.id, revision: one.revision });
  }
  return out;
}

/**
 * @param {object} contract injected 2f contract { listWork, updateWork }
 * @param {object} actor trusted agent context carrying identity, explicit
 *   request and Stop provenance plus the 2f authorisation fields
 * @param {object} body v2 update_work request (Plan:83–90)
 * @returns {{ ack: object, receipt: object | null }}
 */
export function submitReport(contract, actor, body) {
  if (!validContract(contract)) return refuse(E_INVALID);

  const trusted = readTrustedActor(actor);
  if (!trusted.ok) return refuse(trusted.code);

  const envelope = readEnvelope(body);
  if (!envelope.ok) return refuse(envelope.code);

  // Fail closed before any contract call when a proposal-classified dispatch
  // would edit or remove agreed work.
  const classification = readClassification(envelope.body.changes, trusted.stopProposed);
  if (!classification.ok) return refuse(classification.code);

  // One scoped list first: the authorisation gate before any dispatch.
  const listed = contract.listWork(actor, { version: 2 });
  if (!isObjectLike(listed) || listed.ok === false || listed.version !== 2) {
    return refuse(readCode(listed));
  }

  const result = contract.updateWork(actor, envelope.body);
  if (!isObjectLike(result)) return refuse(E_INVALID);

  if (result.ok === true) {
    const ackStored = readStoredPairs(result.stored);
    if (ackStored === null) return refuse(E_INVALID); // fail closed on malformed stored pairs

    const ack = classification.proposal
      ? { ok: true, proposed: true, stored: ackStored }
      : { ok: true, stored: ackStored };
    if (classification.proposal) return { ack, receipt: null };

    return {
      ack,
      receipt: {
        key: sourceId('report', trusted.agentId, 'event', envelope.body.eventId),
        projectId: envelope.body.projectId,
        stored: readStoredPairs(result.stored),
      },
    };
  }

  const ack = { ok: false, code: readCode(result) };
  const conflicts = readConflictPairs(result.conflicts);
  if (conflicts !== null && conflicts.length > 0) ack.conflicts = conflicts;
  return { ack, receipt: null };
}
