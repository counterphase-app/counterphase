// SECURITY REVIEW REQUIRED
/**
 * The agents that Counterphase knows: a name, what the person decided, and a hash of the key. Never the key itself.
 * See docs/agent-keys.md for what this does and does not protect.
 *
 * A removed agent stays here as removed. Otherwise its installation would come back by itself as a new one.
 *
 * The file ends in `.key`, so that no backup, update or restore of any version copies it or puts an older one back.
 */
import crypto from 'node:crypto';
import path from 'node:path';

import { CounterphaseError } from '../errors.mjs';
import { ensureDataDir, JsonFile } from '../storage.mjs';
import { cleanLine } from '../text.mjs';
import { KEY_RE } from './own-key.mjs';
import { MAX_PROGRAM } from './programs.mjs';
import { directionTo } from '../../src/places/settings/table.js';

const FORMAT = 'counterphase-agents-1';
export const AGENTS_FILE = path.join('modules', 'agents.key');
const MAX_NAME = 40;
const MAX_PLACE = 120;
const MAX_WAITING = 10;
const MAX_REMOVED = 100;
/** The time of the last use is saved this often, not at every request. */
const SAVE_USE_MS = 10 * 60_000;

/**
 * @typedef {{ id: string, keyHash: string, name: string, program: string, place: string, state: 'waiting' | 'approved' | 'removed',
 *   isMuted: boolean, usesPage?: boolean, since: number, approvedAt?: number, removedAt?: number, lastUsedAt: number }} Agent
 *   `usesPage`: it may look at the page and use it, see docs/agent-page.md. `program` and `place` are what the agent said when it first came. `since` is when that was
 */

const hashOf = (key) => crypto.createHash('sha256').update(key).digest('hex');
const HASH_RE = /^[a-f0-9]{64}$/;
/** Fail closed on damaged register entries before comparing the two SHA-256 digests. */
const matchesHash = (saved, hash) => typeof saved === 'string' && HASH_RE.test(saved)
  && hash.length === 64 && crypto.timingSafeEqual(Buffer.from(saved, 'hex'), Buffer.from(hash, 'hex'));
/** Who else can be named beside a change. */
const RESERVED = ['You', 'Me', 'Ask', 'A rule', 'Rule', 'Counterphase', 'Your agent', 'An agent'];
const invalid = (message) => new CounterphaseError(message, 'invalid_request');
/** Names that look the same count as the same. */
const lookOf = (name) => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').replace(/[i1]/g, 'l').replaceAll('0', 'o');

/** An agent's own name for itself gets no letters that only look like others, and no markup. */
function readProgram(value) {
  const text = cleanLine(String(value ?? ''), MAX_PROGRAM);
  const plain = /^[\w .+()-]+$/.test(text) && /[a-z0-9]/i.test(text) ? text : 'Another agent';
  return /^[a-z]/.test(plain) ? plain[0].toUpperCase() + plain.slice(1) : plain;
}

/** @param {{ dataDir: string, now?: () => number, onChange?: () => void }} options */
export async function openAgentRegister({ dataDir, now = Date.now, onChange = () => {} }) {
  const file = new JsonFile(path.join(dataDir, AGENTS_FILE), { validate: ({ format, agents }) => format === FORMAT && Array.isArray(agents), now });
  /** @type {Agent[]} */
  const saved = await file.read();
  let agents = saved?.agents || [];
  /** Since when the list can miss someone, because the file was damaged. An agent that the person removed then comes back as new. */
  let lostAt = file.quarantinedTo ? now() : Number.isFinite(saved?.lostAt) ? saved.lostAt : undefined;
  /** @type {Map<string, number>} Not saved yet */
  const used = new Map();
  /** @type {Set<(id: string) => void>} */
  const onRemoved = new Set();
  /** Counts what an agent did that the person sees, so that an open page can ask for it at once. Not saved. */
  let news = 0;
  /** @type {Set<() => void>} */
  const onNews = new Set();
  /** @type {Set<(id: string) => unknown>} */
  const onOpened = new Set();
  function tell() {
    news += 1;
    for (const listener of [...onNews]) listener();
  }
  let queue = Promise.resolve();

  const usedAt = ({ id, lastUsedAt }) => used.get(id) ?? lastUsedAt;
  const isReserved = (name) => RESERVED.some((one) => lookOf(one) === lookOf(name));
  const isTaken = (name, but) => isReserved(name) || agents.some(({ id, name: other, state }) => id !== but && state !== 'removed' && lookOf(other) === lookOf(name));

  /** One change at a time, and it counts when it is on disk. @param {(list: Agent[]) => Agent[]} change */
  function update(change) {
    const run = queue.then(async () => {
      const next = change(agents).map((agent) => ({ ...agent, lastUsedAt: usedAt(agent) }));
      await ensureDataDir(path.join(dataDir, 'modules'));
      await file.write({ format: FORMAT, agents: next, ...(lostAt ? { lostAt } : {}) });
      agents = next;
      // One that came in while this was being saved stays for the next time.
      for (const { id, lastUsedAt } of next) if (used.get(id) === lastUsedAt) used.delete(id);
      onChange();
    });
    queue = run.catch(() => {});
    return run;
  }
  const patch = (id, change) => update((list) => {
    const found = list.find((agent) => agent.id === id);
    if (!found) throw new CounterphaseError('That agent is no longer there.', 'not_found');
    const changed = change(found);
    return list.map((agent) => (agent === found ? { ...agent, ...changed } : agent));
  });

  function freeName(program) {
    for (let n = 1; ; n += 1) {
      const name = n === 1 ? program : `${program} ${n}`;
      if (!isTaken(name)) return name;
    }
  }
  /** One that only knocks cannot fill the list. What the person approved is never dropped. */
  function trim(list) {
    const last = (state, count, at) => new Set(list.filter((agent) => agent.state === state).sort((a, b) => at(b) - at(a)).slice(count));
    const gone = [last('waiting', MAX_WAITING, usedAt), last('removed', MAX_REMOVED, ({ removedAt }) => removedAt)];
    return list.filter((agent) => !gone.some((set) => set.has(agent)));
  }
  const find = (key) => {
    const hash = typeof key === 'string' && KEY_RE.test(key) ? hashOf(key) : '';
    return agents.find(({ keyHash }) => matchesHash(keyHash, hash));
  };

  if (file.quarantinedTo) await update((list) => list);

  return {
    /**
     * An installation says who it is, each time it connects. The first time it gets a name and waits for the person. What
     * it says later changes nothing, so it can't take another name.
     * @param {{ key: unknown, program: unknown, place: unknown }} about @returns {Promise<{ state: Agent['state'], name: string }>}
     */
    async introduce({ key, program: saidProgram, place: saidPlace }) {
      if (typeof key !== 'string' || !KEY_RE.test(key)) throw invalid('That is not a key for an agent.');
      const [program, place] = [readProgram(saidProgram), cleanLine(String(saidPlace ?? ''), MAX_PLACE)];
      const isNew = !find(key);
      if (isNew) {
        await update((list) => {
          // Two connections of one installation can come at once.
          if (list.some(({ keyHash }) => keyHash === hashOf(key))) return list;
          const at = now();
          return trim([...list, { id: crypto.randomBytes(8).toString('hex'), keyHash: hashOf(key), name: freeName(program), program, place, state: 'waiting', isMuted: false, since: at, lastUsedAt: at }]);
        });
      }
      const known = find(key);
      if (isNew) tell();
      if (known.program !== program || known.place !== place) throw new CounterphaseError('That key belongs to another agent.', 'agent_other');
      return { state: known.state, name: known.name };
    },

    /**
     * Who sent this key with a request. Looked up every time, so that a decision of the person counts at once.
     * @param {unknown} key @returns {{ id: string, agent: import('./current.mjs').CallingAgent | null } | null}
     *   Null without a key. `agent` is null until the person approved it: the live server then refuses it
     */
    identify(key) {
      if (key === undefined) return null;
      const known = find(key);
      if (!known) throw new CounterphaseError('Counterphase does not know this key.', 'agent_unknown');
      if (known.state === 'removed') throw new CounterphaseError(`The person removed this agent from Counterphase, so it can read and change nothing there. Only they can let it back in, in Counterphase under ${directionTo('privacy.connected')}.`, 'agent_removed');
      const at = now();
      used.set(known.id, at);
      if (at - known.lastUsedAt > SAVE_USE_MS) void update((list) => list).catch(() => {});
      return { id: known.id, agent: known.state === 'approved' ? { id: known.id, name: known.name, isMuted: known.isMuted, usesPage: known.usesPage === true } : null };
    },

    /** For the person. Nothing here can be used to get in. */
    list: () => agents.map(({ keyHash: _hash, ...agent }) => ({ ...agent, lastUsedAt: usedAt(agent) })),
    lostAt: () => lostAt,
    /** @param {string} id */
    nameOf: (id) => agents.find((agent) => agent.id === id)?.name,

    /** Also lets one that was removed back in. */
    approve: (id, { usesPage = false } = {}) => patch(id, ({ name, program, state }) => ({ ...(usesPage ? { usesPage } : {}), state: 'approved', approvedAt: now(), removedAt: undefined, ...(state === 'removed' && isTaken(name, id) ? { name: freeName(program) } : {}) })),
    /** Setup grants page access only while the agent is still awaiting its first approval. */
    approveFromSetup: (id) => patch(id, (agent) => {
      if (agent.state !== 'waiting' || agent.isMuted) throw new CounterphaseError(`Agent access changed. Review it under ${directionTo('privacy.connected')}.`, 'conflict');
      return { state: 'approved', approvedAt: now(), usesPage: true };
    }),
    rename: (id, value) => patch(id, () => {
      const name = cleanLine(String(value ?? ''), 200);
      if (!lookOf(name) || name.length > MAX_NAME) throw invalid(`Give a name of at most ${MAX_NAME} characters.`);
      if (isReserved(name)) throw invalid('Counterphase uses that name itself. Choose another one.');
      if (isTaken(name, id)) throw new CounterphaseError('Another agent already has that name.', 'conflict');
      return { name };
    }),
    mute: (id, isMuted) => patch(id, () => ({ isMuted: Boolean(isMuted) })),
    allowPage: (id, usesPage) => patch(id, () => ({ usesPage: Boolean(usesPage) })),
    async remove(id) {
      await patch(id, ({ state, removedAt }) => ({ state: 'removed', removedAt: state === 'removed' ? removedAt : now(), isMuted: false, usesPage: false }));
      for (const listener of onRemoved) listener(id);
    },
    /** What is still being answered for it stops too. @param {(id: string) => void} listener @returns {() => void} */
    whenRemoved(listener) {
      onRemoved.add(listener);
      return () => void onRemoved.delete(listener);
    },
    /** A link that an agent asked for carries who that was, and nothing that it says about itself. @param {unknown} key @returns {string} */
    openerFor(key) {
      const known = find(key);
      return known && known.state !== 'removed' ? known.id : '';
    },
    /** The person's browser used a link. @param {string} id   Empty when no agent asked for it */
    async opened(id) {
      for (const listener of [...onOpened]) await listener(id);
    },
    /** @param {(id: string) => unknown} listener @returns {() => void} */
    whenOpened(listener) {
      onOpened.add(listener);
      return () => void onOpened.delete(listener);
    },
    tell,
    news: () => news,
    /** @param {() => void} listener @returns {() => void} */
    whenNews(listener) {
      onNews.add(listener);
      return () => void onNews.delete(listener);
    },
    async close() {
      if (used.size) await update((list) => list).catch(() => {});
      await queue;
    },
  };
}

/** What an export says about them. Not the hash, and not those that were removed. @param {any} saved   The file */
export const listForExport = (saved) => (saved?.agents || []).filter(({ state }) => state !== 'removed').map(({ name, state, isMuted, since, lastUsedAt }) => ({ name, isApproved: state === 'approved', isMuted, since, lastUsedAt }));
