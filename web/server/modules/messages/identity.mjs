/**
 * Per-agent identity for the message store: id, key hash, name and the person's
 * decisions (approved, muted, removed). The raw key never enters this file; the
 * store only ever sees the hash, and views never return it.
 *
 * In the live server the same decisions live in `server/agents/register.mjs`.
 * This module is the small adapter the message store talks to so the store and
 * its tests stay self-contained and synthetic.
 */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

const readId = (label, value) => {
  if (typeof value !== 'string' || !value.trim()) throw invalid(`${label} must be a non-empty string.`);
  return value;
};

/** @param {{ now?: () => number }} [options] */
export function createAgentIdentity({ now = Date.now } = {}) {
  /** @type {Map<string, { id: string, name: string, keyHash: string, approved: boolean, muted: boolean, removedAt: string | null }>} */
  const byId = new Map();
  /** @type {Map<string, string>} keyHash -> agent id */
  const byKeyHash = new Map();

  const get = (agentId) => (typeof agentId === 'string' && byId.has(agentId) ? byId.get(agentId) : null);
  const getByKeyHash = (keyHash) => {
    if (typeof keyHash !== 'string' || !keyHash) return null;
    const id = byKeyHash.get(keyHash);
    return id ? byId.get(id) : null;
  };

  /** A public view with the key hash removed. Nothing else here is secret. */
  const view = (agent) => (agent ? { id: agent.id, name: agent.name, approved: agent.approved, muted: agent.muted, removedAt: agent.removedAt } : null);

  const register = ({ id, name, keyHash, approved = false, muted = false, removedAt = null } = {}) => {
    const cleanId = readId('Agent id', id);
    const cleanHash = readId('Key hash', keyHash);
    if (byId.has(cleanId)) throw new CounterphaseError('That agent is already registered.', 'conflict');
    if (byKeyHash.has(cleanHash)) throw new CounterphaseError('That key already belongs to another agent.', 'conflict');
    if (typeof name !== 'string') throw invalid('Agent name must be text.');
    if (typeof approved !== 'boolean' || typeof muted !== 'boolean') throw invalid('"approved" and "muted" must be true or false.');
    if (removedAt !== null && typeof removedAt !== 'string') throw invalid('"removedAt" must be an ISO string or null.');
    const agent = { id: cleanId, name, keyHash: cleanHash, approved, muted, removedAt };
    byId.set(cleanId, agent);
    byKeyHash.set(cleanHash, cleanId);
    return view(agent);
  };

  const approve = (agentId, approved, at = now()) => {
    const agent = get(agentId);
    if (!agent) throw new CounterphaseError('That agent is no longer there.', 'not_found');
    if (typeof approved !== 'boolean') throw invalid('"approved" must be true or false.');
    agent.approved = approved;
    return view(agent);
  };

  const setMuted = (agentId, muted, at = now()) => {
    const agent = get(agentId);
    if (!agent) throw new CounterphaseError('That agent is no longer there.', 'not_found');
    if (typeof muted !== 'boolean') throw invalid('"muted" must be true or false.');
    agent.muted = muted;
    return view(agent);
  };

  const remove = (agentId, at = now()) => {
    const agent = get(agentId);
    if (!agent) throw new CounterphaseError('That agent is no longer there.', 'not_found');
    agent.removedAt = new Date(at).toISOString();
    return view(agent);
  };

  /** Eligible to send or collect: the person approved a named agent that is still present. */
  const isEligible = (agentId, { allowMuted = false } = {}) => {
    const agent = get(agentId);
    return Boolean(agent && agent.approved === true && agent.name !== '' && agent.removedAt === null && (allowMuted || !agent.muted));
  };

  /** The same rule looked up by key hash, for the store's ingest path. */
  const isEligibleByKeyHash = (keyHash, options) => {
    const agent = getByKeyHash(keyHash);
    return Boolean(agent && isEligible(agent.id, options));
  };

  return { register, approve, setMuted, remove, get, getByKeyHash, isEligible, isEligibleByKeyHash, view };
}

export const newAgentId = () => `agent-${crypto.randomBytes(8).toString('hex')}`;
