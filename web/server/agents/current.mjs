/**
 * Which approved agent the request that runs now came from. The live server sets it, the guard of every route passes it on
 * as `agent`, and “Recently changed” writes it down. It follows the work of that request also when it waits its turn.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { directionTo } from '../../src/places/settings/table.js';

/** @typedef {{ id: string, name: string, isMuted: boolean, usesPage: boolean }} CallingAgent */

/** @type {AsyncLocalStorage<CallingAgent | null>} */
const current = new AsyncLocalStorage();

/** @template T @param {CallingAgent | null} agent @param {() => T} work @returns {T} */
export const runAs = (agent, work) => current.run(agent, work);

/** What an agent hears until the person approved it, for every tool and route. It says nothing about what is there. */
export const NOT_APPROVED = `The person has not approved this agent yet. Ask them to open Counterphase, go to ${directionTo('privacy.connected')}, and approve it. Until then you can read and change nothing.`;

/** Null for the person, for Ask and for an agent that is not approved. */
export const currentAgent = () => current.getStore() ?? null;
