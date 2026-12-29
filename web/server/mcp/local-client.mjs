// SECURITY REVIEW REQUIRED
/**
 * The same method surface as `web/server/mcp/client.mjs` `createServerClient`, but in-process, for the
 * remote MCP endpoint. It talks to nothing on the network.
 *
 * - Item reads and changes go through `ctx.doors.agents` — never `ctx.doors.person` — so private items
 *   and items from a "No AI" account are never returned, exactly as with the local MCP.
 * - Feature routes go through `ctx.request(..., 'agent')`, which refuses `onlyPage` and `local-token`
 *   routes, so person-only actions are unreachable.
 */
import { agentItem } from '../contract.mjs';

/**
 * @param {import('../contract.mjs').ModuleContext} ctx
 * @returns {ReturnType<typeof import('./client.mjs').createServerClient>}
 */
export function createLocalClient(ctx) {
  const agents = ctx.doors.agents;
  const get = (path) => ctx.request('GET', path, undefined, 'agent');
  const post = (path, body) => ctx.request('POST', path, body, 'agent');

  return {
    /** The feed through the agents' door, in the order the person sees it. */
    async readFeed() {
      // checkSources() covers every configured feed. Apply the agent's current permissions
      // after the last await, including sources withdrawn while the view was loading.
      const [allFeeds, view, allChecks] = await Promise.all([ctx.getFeeds(), ctx.listView(agents), ctx.checkSources()]);
      const feeds = allFeeds.filter(({ url, module }) => agents.seesSource(url, module));
      const allowed = new Set(feeds.map(({ url }) => url));
      const visible = agents.listAll();
      const items = view.filter(({ id }) => visible.get(id)?.isHere).map(agentItem);
      const checks = allChecks.filter(({ id, type }) => type === 'feed' ? allowed.has(id) : agents.seesSource(id));
      return {
        refreshing: false,
        feeds: { total: feeds.length, list: feeds.map(({ title, topic }) => ({ title, ...(topic ? { topic } : {}) })) },
        checks,
        items,
      };
    },

    /** Save item changes or a new note. Nothing an agent sends is passed on unchanged. */
    applyChange({ changes = [], notes = [] }) {
      return agents.applyChanges({ changes, notes }, { by: 'agent' });
    },

    usePage: (what, body) => post(`/api/page/${what}`, body),
    introduce: async () => null,
    tellSuggested: () => post('/api/start/suggested', {}),
    listFollowed: async () => (await get('/api/sources/list')).sources,
    findOlder: async ({ query = '', used = '' }) =>
      (await get(`/api/keep/find?${new URLSearchParams({ q: query, ...(used ? { used } : {}) })}`)).results,
    listRules: () => get('/api/rules/list'),
    listReminders: () => get('/api/reminders/list'),
    listTasks: () => get('/api/task-apps/list'),
    proposeTask: (task) => post('/api/task-apps/propose', task),
    listTrending: () => get('/api/trending/list'),
    readBrief: () => get('/api/brief/now'),
    listParcels: () => get('/api/tracking/open'),
    readStoredText: (id) => get(`/api/reading/stored?${new URLSearchParams({ id })}`),
    suggestEvent: (event) => post('/api/reminders/suggest', event),
    listWork: (from) => get(`/api/work/list${from ? `?from=${from}` : ''}`),
    startOfWork: async () => (await get('/api/work/start')).lines,
    checkProjectFolder: (cwd) => get(`/api/progress/check-folder?${new URLSearchParams({ cwd: String(cwd || '') })}`),
    updateWork: (work) => post('/api/work/update', work),
    sendMessage: (message) => post('/api/messages/send', message),
    getReplies: () => get('/api/messages/replies'),
    startOfMessages: async () => (await get('/api/messages/start')).lines,
    startOfUpdates: async () => (await get('/api/updates/start')).lines,
    suggestRule: (text) => post('/api/rules/propose', { text }),
    proposeGoal: (text) => post('/api/ai/goals/propose', { text }),
    proposeOverride: (payload) => post('/api/ai/overrides/propose', payload),
    listUnlabelled: ({ kind, limit, includeFallback } = {}) => {
      const query = new URLSearchParams();
      if (kind !== undefined) query.set('kind', String(kind));
      if (limit !== undefined) query.set('limit', String(limit));
      if (includeFallback === false) query.set('includeFallback', 'false');
      const qs = query.toString();
      return get(`/api/ai/labels/unlabelled${qs ? `?${qs}` : ''}`);
    },
    applyLabels: (payload) => post('/api/ai/labels/apply', payload),
    saveLinks: (payload) => post('/api/reading/save-links', payload),
    markConsumed: (payload) => post('/api/reading/mark-consumed', payload),
    proposeKnowledgeSave: (payload) => post('/api/knowledge/propose', payload),
    listSettings: () => get('/api/layout/agent/settings'),
    changeSettings: (changes) => post('/api/layout/agent/settings', { changes }),
    readPage: async () => (await get('/api/layout/state')).layout,
    changePage: (what, body) => post(`/api/layout/agent/${what}`, body),
  };
}
