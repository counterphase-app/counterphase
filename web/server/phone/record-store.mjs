/**
 * Sealed envelopes in memory, with the rules the phone relies on (Swift `MemorySyncTransport`): change notices only when
 * something changed, and one winner when the server claims an intent while the phone withdraws it.
 */
import { EventEmitter } from 'node:events';

import { PhoneLinkError } from './errors.mjs';

/** @typedef {import('./sealing.mjs').Envelope} Envelope */

export class MemoryRecordStore extends EventEmitter {
  /** @type {Map<string, Map<string, Envelope>>} */
  #records = new Map();

  #kind(kind) {
    if (!this.#records.has(kind)) this.#records.set(kind, new Map());
    return this.#records.get(kind);
  }

  /** @param {Envelope} envelope */
  put(envelope) {
    this.#kind(envelope.kind).set(envelope.recordID, envelope);
    this.emit('changed', [envelope.kind]);
  }

  /** @returns {Envelope | undefined} */
  get(kind, id) { return this.#kind(kind).get(id); }

  /** Oldest first. @returns {Envelope[]} */
  list(kind) {
    return [...this.#kind(kind).values()]
      .sort((a, b) => a.sealedAt - b.sealedAt || (a.recordID < b.recordID ? -1 : a.recordID > b.recordID ? 1 : 0));
  }

  /** Silent when the record is not there. The phone deletes answers after reading them, so a notice here would loop. */
  delete(kind, id) {
    if (this.#kind(kind).delete(id)) this.emit('changed', [kind]);
  }

  /** Moves an intent out of `pending` unless another move came first. @returns {{ state: string, by: string }} what stands */
  transition(id, to, by) {
    const held = this.get('intent', id);
    if (!held) throw new PhoneLinkError('missing', id);
    const state = held.state ?? 'pending';
    if (state !== 'pending') return { state, by: held.stateBy ?? '' };
    this.put({ ...held, state: to, stateBy: by });
    return { state: to, by };
  }
}
