/** A pretend Todoist on this computer, with a task app module that talks to it. Nothing leaves the machine. */
import http from 'node:http';

import { createTaskAppsModule } from '../server/modules/task-apps/index.mjs';
import { requestOnce, safeFetch } from '../server/safe-fetch.mjs';

export const PRETEND_TOKEN = 'todoist_synth_token_9876543210abcdef';

/** Loopback is allowed here only: the real `safeFetch` refuses it. */
const loopbackFetch = (input, options = {}) => safeFetch(input, {
  ...options,
  httpsOnly: false,
  transport: (target, more) => requestOnce(target, {
    ...more,
    lookup: (_host, opts, cb) => (opts?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)),
    isAllowedAddress: () => true,
  }),
});

function memoryCredentials() {
  const map = new Map();
  return {
    availability: async () => ({ available: true, where: 'memory test store' }),
    has: async (key) => map.has(key),
    get: async (key) => map.get(key) ?? null,
    set: async (key, value) => { map.set(key, value); },
    remove: async (key) => { map.delete(key); },
  };
}

/** `fails` answers every change with a server error. */
export async function startTodoist(t, { tasks = [] } = {}) {
  const state = { tasks: tasks.map((one) => ({ project_id: 'p-inbox', ...one })), closed: new Map(), sent: [], fails: false, next: 100 };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') : {};
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const [, id, verb] = /^\/api\/v1\/tasks(?:\/([^/]+))?(?:\/(close|reopen))?$/.exec(pathname) || [];
    const send = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(value === undefined ? '' : JSON.stringify(value));
    };
    if (req.method !== 'GET') state.sent.push({ method: req.method, path: pathname, body });
    if (pathname === '/api/v1/user') return send(200, { full_name: 'Rowan Test' });
    if (pathname === '/api/v1/projects') return send(200, { results: [{ id: 'p-inbox', name: 'Inbox', inbox_project: true }, { id: 'p-garden', name: 'Garden' }], next_cursor: null });
    if (pathname === '/api/v1/tasks/filter') return send(200, { results: state.tasks, next_cursor: null });
    if (state.fails) return send(500, {});
    const dated = (fields) => (fields.due_string === 'no date' ? null : fields.due_datetime || fields.due_date ? { date: fields.due_datetime || fields.due_date } : undefined);
    if (req.method === 'POST' && pathname === '/api/v1/tasks') {
      const task = { id: `n${(state.next += 1)}`, content: body.content, description: body.description || '', project_id: body.project_id || 'p-inbox', due: dated(body) || null };
      state.tasks.push(task);
      return send(200, task);
    }
    if (verb === 'reopen') {
      if (state.closed.has(id)) state.tasks.push(state.closed.get(id));
      state.closed.delete(id);
      return send(204);
    }
    const task = state.tasks.find((one) => one.id === id);
    if (!task) return send(404, {});
    if (verb === 'close' || req.method === 'DELETE') {
      if (verb === 'close') state.closed.set(id, task);
      state.tasks = state.tasks.filter((one) => one !== task);
      return send(204);
    }
    if (body.content !== undefined) task.content = body.content;
    if (body.description !== undefined) task.description = body.description;
    if (dated(body) !== undefined) task.due = dated(body);
    return send(200, task);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://api.todoist.example:${server.address().port}`;
  state.module = createTaskAppsModule({ credentials: memoryCredentials(), fetchFn: loopbackFetch, todoistOrigin: origin, todoistHttpsOnly: false, platform: 'linux' });
  return state;
}
