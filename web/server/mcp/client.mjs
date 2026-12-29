/** Talks to the running Counterphase server as another program of the same user. Holds no feed data of its own. */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { SERVER_API, SERVER_SNAPSHOT_FORMAT } from '../../src/adapter/serverAdapter.js';
import { dropKey, ownKey } from '../agents/own-key.mjs';
import { agentItem } from '../contract.mjs';
import { CounterphaseError } from '../errors.mjs';
import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER, CONTROL_SESSION_PATH, HOST } from '../live-server.mjs';
import { isTransientError, openMessageQueue } from './message-queue.mjs';

const TIMEOUT_MS = 15_000;
/** Adding a source back first reads the site. */
const SLOW_TIMEOUT_MS = 90_000;
const keyHashOf = (key) => key ? createHash('sha256').update(key).digest('hex') : null;

/**
 * @param {{
 *   dataDir: string, startCommand: string, fetchFn?: typeof fetch,
 *   whoIsIt?: () => ReturnType<typeof import('../agents/programs.mjs').whoIsThis>,   Null for an agent without a name
 * }} options
 */
export function createServerClient({ dataDir, startCommand, fetchFn = fetch, whoIsIt = () => null }) {
  /** @type {{ origin: string, token: string, key: string | null } | null} */
  let session = null;
  let cached = null;

  const notRunning = () =>
    new CounterphaseError(
      `Counterphase is not running, so the feed cannot be read. Start it with: ${startCommand}\n` +
        'If it was never set up, do that first. Then try again. From a closed-off area (sandbox) it cannot be reached either.',
      'not_running',
    );

  async function connect(signal) {
    let details;
    try {
      details = JSON.parse(await fs.readFile(path.join(dataDir, 'running.json'), 'utf8'));
    } catch {
      throw notRunning();
    }
    if (!Number.isInteger(details?.port) || typeof details.controlToken !== 'string') {
      throw new CounterphaseError('Counterphase is still starting. Try again in a few seconds.', 'starting');
    }
    const origin = `http://${HOST}:${details.port}`;
    let token;
    try {
      const response = await send(origin + CONTROL_SESSION_PATH, { method: 'POST', headers: { [CONTROL_HEADER]: details.controlToken } }, signal);
      token = response.ok && (await response.json()).token;
    } catch (err) {
      if (err instanceof CounterphaseError) throw err;
    }
    // A server that was killed leaves its file behind, and something else may use the port now.
    if (typeof token !== 'string' || !token) throw notRunning();
    return { origin, token, key: await introduce(origin, details.controlToken, signal) };
  }

  /**
   * Says which installation this is, with its own key, which is made the first time. It is an agent without a name only when
   * it can have no key, or when the server is from before the names. Any other failure is said and tried again the next
   * time, because someone who was muted or removed must not come in without a name.
   */
  async function introduce(origin, controlToken, signal) {
    const who = whoIsIt();
    if (!who) return null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const key = await ownKey({ dataDir, who });
      if (!key) return null;
      const response = await send(origin + CONTROL_AGENT_PATH, {
        method: 'POST', headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' }, body: JSON.stringify(who),
      }, signal).catch((err) => {
        if (err instanceof CounterphaseError || signal?.aborted) throw err;
        return null;
      });
      if (response?.ok) return key;
      if (response?.status === 404) return null;
      // A copy of the key of another agent. This one gets its own.
      if (response?.status !== 409) break;
      await dropKey({ dataDir, who });
    }
    throw new CounterphaseError('Counterphase could not check which agent this is, so nothing was read or changed. Try again.', 'agent_not_known');
  }

  async function send(url, { timeoutMs = TIMEOUT_MS, ...options }, signal) {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      return await fetchFn(url, { ...options, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    } catch (err) {
      if (timeout.aborted) {
        throw new CounterphaseError(
          options.method === 'POST'
            ? 'Counterphase did not answer in time. The change may or may not have been made. Check before you try again.'
            : 'Counterphase is running but did not answer in time. Try again later.',
          'timeout',
        );
      }
      throw err;
    }
  }

  /** One retry with a fresh session, only when the first attempt certainly did nothing. */
  async function request(pathname, options, signal, requiredKeyHash) {
    for (let attempt = 0; ; attempt += 1) {
      const isFresh = !session;
      session ||= await connect(signal);
      const { origin, token, key } = session;
      if (requiredKeyHash !== undefined && requiredKeyHash !== keyHashOf(key)) {
        session = null;
        if (attempt === 0 && !isFresh) continue;
        throw new CounterphaseError('The agent key for this message has changed.', 'queue_identity_changed');
      }
      let response;
      try {
        response = await send(
          origin + pathname,
          { ...options, headers: { ...options.headers, [SERVER_API.tokenHeader]: token, ...(key ? { [AGENT_HEADER]: key } : {}), ...(options.method === 'POST' ? { Origin: origin } : {}) } },
          signal,
        );
      } catch (err) {
        if (err instanceof CounterphaseError || signal?.aborted) throw err;
        session = null;
        const refused = err.cause?.code === 'ECONNREFUSED';
        if (attempt === 0 && !isFresh && (refused || options.method !== 'POST')) continue;
        if (refused) throw notRunning();
        throw new CounterphaseError(
          options.method === 'POST'
            ? 'The connection to Counterphase was lost. The change may or may not have been saved. Check before you try again.'
            : 'The connection to Counterphase was lost. Try again.',
          'connection_lost',
        );
      }
      if (response.status === 403) {
        session = null;
        const { code, message } = (await response.json().catch(() => null)) || {};
        // Not a lost session: the server says what this agent may not do, and where the person can change that.
        if (['agent_removed', 'not_allowed'].includes(code) && typeof message === 'string') throw new CounterphaseError(message, code);
        if (attempt === 0 && !isFresh) continue;
        throw notRunning();
      }
      if (response.status === 404 && !response.headers.get('content-type')?.includes('json')) {
        throw new CounterphaseError('The running Counterphase is older than this command. Restart it, then try again.', 'version_mismatch');
      }
      const body = await response.json().catch(() => null);
      if (!response.ok || !body) {
        throw new CounterphaseError(
          typeof body?.message === 'string' ? body.message : 'Counterphase could not complete that request.',
          typeof body?.code === 'string' ? body.code : 'server_error',
        );
      }
      return body;
    }
  }

  const post = (pathname, body, signal, timeoutMs, keyHash) =>
    request(pathname, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), timeoutMs }, signal, keyHash);

  const postMessage = (payload, signal, keyHash) => post('/api/messages/send', payload, signal, undefined, keyHash);
  const flushMessages = (queue, signal) => queue.flush((payload, keyHash) => postMessage(payload, signal, keyHash)).catch(() => {});

  return {
    /** The page that the person has open: look, use or mail. The server checks that the person let this agent use it. */
    usePage: (what, body, signal) => post(`/api/page/${what}`, body, signal, SLOW_TIMEOUT_MS),

    /** The person then sees it on the page, before it has done anything. */
    async introduce(signal) {
      session ||= await connect(signal);
      return session.key;
    },

    /** There is a new suggestion for the setup. An open page then shows it at once. */
    tellSuggested: (signal) => post('/api/start/suggested', {}, signal),

    /** What the person follows, with the ids that `changePage('sources')` needs. Empty in a server without that feature. */
    async listFollowed(signal) {
      try {
        return (await request('/api/sources/list', { method: 'GET' }, signal)).sources;
      } catch (err) {
        if (err.code === 'version_mismatch') return [];
        throw err;
      }
    },

    /** What is no longer in the lists, with what the person did with it. @param {{ query?: string, used?: string }} what */
    async findOlder({ query = '', used = '' }, signal) {
      return (await request(`/api/keep/find?${new URLSearchParams({ q: query, ...(used ? { used } : {}) })}`, { method: 'GET' }, signal)).results;
    },
    /** The rules that agents may know, and what waits for the person. */
    listRules: (signal) => request('/api/rules/list', { method: 'GET' }, signal),
    listReminders: (signal) => request('/api/reminders/list', { method: 'GET' }, signal),
    /** What several sources cover now, as `{ topics: [{ name, ids }] }`. */
    listTrending: (signal) => request('/api/trending/list', { method: 'GET' }, signal),
    /** The written edition and what is worth opening, without what an agent may not know. */
    readBrief: (signal) => request('/api/brief/now', { method: 'GET' }, signal),
    listParcels: (signal) => request('/api/tracking/open', { method: 'GET' }, signal),
    /** The whole article, only when it is stored here. */
    readStoredText: (id, signal) => request(`/api/reading/stored?${new URLSearchParams({ id })}`, { method: 'GET' }, signal),
    suggestEvent: (event, signal) => post('/api/reminders/suggest', event, signal),
    listTasks: (signal) => request('/api/task-apps/list', { method: 'GET' }, signal),
    proposeTask: (task, signal) => post('/api/task-apps/propose', task, signal),
    /** @param {number} from   How many of each kind it has already */
    listWork: (from, signal) => request(`/api/work/list${from ? `?from=${from}` : ''}`, { method: 'GET' }, signal),
    /** The few lines for the start of a conversation. Empty when the person did not switch this on. */
    startOfWork: async (signal) => (await request('/api/work/start', { method: 'GET' }, signal)).lines,
    /** Checks whether `cwd` sits inside a followed project folder (returns `{ followed, projectFolder? }`). */
    checkProjectFolder: (cwd, signal) => request(`/api/progress/check-folder?${new URLSearchParams({ cwd: String(cwd || '') })}`, { method: 'GET' }, signal),
    updateWork: (work, signal) => post('/api/work/update', work, signal),
    async sendMessage(message, signal) {
      const who = whoIsIt();
      const queue = who ? openMessageQueue({ dataDir, who }) : null;
      if (queue) await flushMessages(queue, signal);
      const keyHash = who ? keyHashOf(await ownKey({ dataDir, who })) : null;
      try {
        const res = await postMessage(message, signal, keyHash ?? undefined);
        const queueNotes = queue ? await queue.takeNotices().catch(() => []) : [];
        return queueNotes.length ? { ...res, notes: [...(res.notes || []), ...queueNotes] } : res;
      } catch (err) {
        if (queue && keyHash && isTransientError(err) && message?.id) {
          const queued = await queue.enqueue(message, keyHash);
          const queueNotes = await queue.takeNotices().catch(() => []);
          return queueNotes.length ? { ...queued, notes: queueNotes } : queued;
        }
        throw err;
      }
    },
    async getReplies(signal) {
      const who = whoIsIt();
      const queue = who ? openMessageQueue({ dataDir, who }) : null;
      if (queue) await flushMessages(queue, signal);
      const res = await request('/api/messages/replies', { method: 'GET' }, signal);
      const queueNotes = queue ? await queue.takeNotices().catch(() => []) : [];
      return queueNotes.length ? { ...res, notes: [...(res.notes || []), ...queueNotes] } : res;
    },
    async startOfMessages(signal) {
      const who = whoIsIt();
      if (who) await flushMessages(openMessageQueue({ dataDir, who }), signal);
      return (await request('/api/messages/start', { method: 'GET' }, signal)).lines;
    },
    startOfUpdates: async (signal) => (await request('/api/updates/start', { method: 'GET' }, signal)).lines,
    suggestRule: (text, signal) => post('/api/rules/propose', { text }, signal),
    proposeGoal: (text, signal) => post('/api/ai/goals/propose', { text }, signal),
    proposeOverride: (payload, signal) => post('/api/ai/overrides/propose', payload, signal),
    listUnlabelled: ({ kind, limit, includeFallback } = {}, signal) => {
      const qs = new URLSearchParams();
      if (kind !== undefined) qs.set('kind', String(kind));
      if (limit !== undefined) qs.set('limit', String(limit));
      if (includeFallback === false) qs.set('includeFallback', 'false');
      const query = qs.toString();
      return request(`/api/ai/labels/unlabelled${query ? `?${query}` : ''}`, { method: 'GET' }, signal);
    },
    applyLabels: (payload, signal) => post('/api/ai/labels/apply', payload, signal),
    saveLinks: (payload, signal) => post('/api/reading/save-links', payload, signal, SLOW_TIMEOUT_MS),
    markConsumed: (payload, signal) => post('/api/reading/mark-consumed', payload, signal),
    proposeKnowledgeSave: (payload, signal) => post('/api/knowledge/propose', payload, signal),

    listSettings: (signal) => request('/api/layout/agent/settings', { method: 'GET' }, signal),
    changeSettings: (changes, signal) => post('/api/layout/agent/settings', { changes }, signal, SLOW_TIMEOUT_MS),

    /** Layout, topics and the latest changes. */
    readPage: async (signal) => (await request('/api/layout/state', { method: 'GET' }, signal)).layout,

    /**
     * The only way for an agent to change the page. The server checks, limits, records and announces it.
     *
     * @param {'page' | 'topics' | 'suggest' | 'suggest-pause' | 'suggest-modules' | 'sources' | 'undo'} what
     */
    async changePage(what, body, signal) {
      const answer = await post(`/api/layout/agent/${what}`, body, signal, SLOW_TIMEOUT_MS);
      // Fetch a source that came back now and not at the next round. The change itself is already saved.
      if (what === 'undo' && answer.layout.last?.sources) await post(SERVER_API.refresh, {}, signal).catch(() => {});
      return answer;
    },

    /**
     * The feed in the order the person sees. The server leaves out what an agent may not read, and a server that does not
     * say so is refused. Everything a tool returns or changes goes through here.
     *
     * @param {AbortSignal} [signal]
     */
    async readFeed(signal) {
      const headers = cached ? { [SERVER_API.revisionHeader]: cached.revision } : {};
      const answer = await request(SERVER_API.items, { method: 'GET', headers }, signal);
      if (answer.format !== SERVER_SNAPSHOT_FORMAT || answer.door !== 'agents' || !(answer.unchanged ? cached : Array.isArray(answer.items))) {
        throw new CounterphaseError('The running Counterphase has a different version. Restart it, then restart your agent.', 'version_mismatch');
      }
      const snapshot = answer.unchanged ? cached : (cached = answer);
      return {
        refreshing: Boolean(snapshot.refreshing),
        feeds: snapshot.feeds || { total: 0 },
        checks: snapshot.checks || [],
        items: snapshot.items.map(agentItem),
      };
    },

    /**
     * Save item changes or a new note. The tools build the change, so nothing an agent sends is passed on.
     *
     * @param {{ changes?: Record<string, unknown>[], notes?: Record<string, unknown>[] }} change
     * @param {AbortSignal} [signal]
     * @returns {Promise<{ ignored: string[] }>}
     */
    applyChange({ changes = [], notes = [] }, signal) {
      return post(SERVER_API.state, { changes, notes }, signal);
    },
  };
}
