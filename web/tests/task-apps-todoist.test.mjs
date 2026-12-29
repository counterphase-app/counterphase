/**
 * Provider and server module unit tests for Todoist API v1 against a loopback stand-in server.
 * Covers: 2-page pagination cap, token binding/scrubbing (never in logs/URLs/disk), redirect refusal,
 * 401 auth error, 429 "slow down" with zero retries, single-send complete & create with uncertain drop
 * message, first-name-only test, 10-minute TTL + cold-start cache, disconnect wipe, and Apple platform note.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { safeFetch, requestOnce } from '../server/safe-fetch.mjs';
import { createTaskAppsModule } from '../server/modules/task-apps/index.mjs';
import {
  bindTodoistSecret,
  createTodoistProvider,
  TODOIST_CREDENTIAL_KEY,
  TODOIST_OPEN_URL,
  TODOIST_ORIGIN,
  TodoistError,
  unbindTodoistSecret,
} from '../server/modules/task-apps/providers/todoist.mjs';
import { TASK_APP_PROVIDER_IDS, taskAppProviders } from '../src/places/taskApps/providers.js';

const FAKE_TOKEN = 'todoist_synth_token_9876543210abcdef';
const NOW = Date.parse('2026-12-22T10:00:00Z');

/** Loopback-capable safeFetch wrapper for offline unit tests (production always rejects loopback & http). */
function loopbackFetch(input, options = {}) {
  return safeFetch(input, {
    ...options,
    httpsOnly: false,
    transport: (target, transportOpts) => requestOnce(target, {
      ...transportOpts,
      lookup: (_host, opts, cb) => {
        if (opts?.all) cb(null, [{ address: '127.0.0.1', family: 4 }]);
        else cb(null, '127.0.0.1', 4);
      },
      isAllowedAddress: () => true,
    }),
  });
}

function makeMemoryCredentials() {
  const map = new Map();
  return {
    map,
    availability: async () => ({ available: true, where: 'memory test store' }),
    has: async (key) => map.has(key),
    get: async (key) => map.get(key) ?? null,
    set: async (key, val) => { map.set(key, val); },
    remove: async (key) => { map.delete(key); },
  };
}

async function startStandInTodoist(handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    const entry = {
      method: req.method,
      url: req.url,
      auth: req.headers.authorization || '',
      contentType: req.headers['content-type'] || '',
      body,
    };
    requests.push(entry);
    await handler(entry, req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    origin: `http://api.todoist.example:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('Todoist secret binding pins token to https://api.todoist.com and rejects unbound values', () => {
  const bound = bindTodoistSecret(FAKE_TOKEN);
  assert.equal(bound, `${TODOIST_ORIGIN}|${FAKE_TOKEN}`);
  assert.equal(unbindTodoistSecret(bound), FAKE_TOKEN);
  assert.equal(unbindTodoistSecret(FAKE_TOKEN), null, 'raw unbound token must not be accepted');
  assert.equal(unbindTodoistSecret(`https://evil.example|${FAKE_TOKEN}`), null, 'other origin must not be accepted');
  assert.throws(() => bindTodoistSecret('short'), TodoistError);
  assert.throws(() => bindTodoistSecret('has space in token'), TodoistError);
});

test('Todoist provider: testConnection returns first name only, pagination caps at 2 pages, token never in URL', async (t) => {
  const standIn = await startStandInTodoist((entry, _req, res) => {
    assert.equal(entry.auth, `Bearer ${FAKE_TOKEN}`, 'token goes only in Authorization header');
    assert.ok(!entry.url.includes(FAKE_TOKEN), 'token must never appear in request URL');
    const u = new URL(entry.url, 'http://127.0.0.1');
    if (u.pathname === '/api/v1/user') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ full_name: 'Ada Lovelace', email: 'ada@private.example' }));
      return;
    }
    if (u.pathname === '/api/v1/projects') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        results: [
          { id: 'p-inbox', name: 'Inbox', inbox_project: true },
          { id: 'p-admin', name: 'Admin', inbox_project: false },
        ],
        next_cursor: null,
      }));
      return;
    }
    if (u.pathname === '/api/v1/tasks/filter') {
      const cursor = u.searchParams.get('cursor');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (!cursor) {
        res.end(JSON.stringify({
          results: [{ id: 't1', content: 'Send VAT return', project_id: 'p-admin', due: { date: '2026-12-22', is_recurring: false } }],
          next_cursor: 'cur-2',
        }));
      } else if (cursor === 'cur-2') {
        res.end(JSON.stringify({
          results: [{ id: 't2', content: 'Renew mooring permit', project_id: 'p-inbox', due: { date: '2026-12-21', is_recurring: true } }],
          next_cursor: 'cur-3',
        }));
      } else {
        // Must NEVER be reached because pagination is capped at 2 pages.
        res.end(JSON.stringify({
          results: [{ id: 't3', content: 'Page three task should never be fetched', project_id: 'p-admin', due: { date: '2026-12-22' } }],
          next_cursor: null,
        }));
      }
      return;
    }
    res.writeHead(404);
    res.end();
  });
  t.after(() => standIn.close());

  const provider = createTodoistProvider({ fetchFn: loopbackFetch, origin: standIn.origin, httpsOnly: false });
  const tested = await provider.testConnection({ token: FAKE_TOKEN });
  assert.deepEqual(tested, { firstName: 'Ada' }, 'test connection returns first name only');

  const projects = await provider.fetchProjects({ token: FAKE_TOKEN });
  assert.equal(projects.length, 2);

  const tasks = await provider.fetchTasks({ token: FAKE_TOKEN, projects, nowMs: NOW, zone: 'UTC' });
  assert.equal(tasks.length, 2, 'stops strictly after 2 pages');
  const filterCalls = standIn.requests.filter((r) => r.url.startsWith('/api/v1/tasks/filter'));
  assert.equal(filterCalls.length, 2, 'at most 2 pagination requests');
  assert.ok(!tasks.some((task) => task.remoteId === 't3'));
  // Overdue task sorted before today task
  assert.equal(tasks[0].remoteId, 't2');
  assert.equal(tasks[0].isOverdue, true);
  assert.equal(tasks[0].recurring, true);
  assert.equal(tasks[0].project, '', 'Inbox project name is left blank');
  assert.equal(tasks[0].url, TODOIST_OPEN_URL);
  assert.equal(tasks[1].remoteId, 't1');
  assert.equal(tasks[1].isToday, true);
  assert.equal(tasks[1].project, 'Admin');
});

test('Todoist provider: 401, 429 ("slow down", zero retries), redirect refusal, and single-send create/complete', async (t) => {
  let mode = '401';
  const standIn = await startStandInTodoist((entry, req, res) => {
    if (mode === '401') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Unauthorized ${FAKE_TOKEN}` }));
      return;
    }
    if (mode === '429') {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '30' });
      res.end(JSON.stringify({ error: 'Rate limit exceeded' }));
      return;
    }
    if (mode === 'redirect') {
      res.writeHead(302, { Location: 'https://evil.example/steal-token' });
      res.end();
      return;
    }
    if (mode === 'drop-create') {
      // Simulate connection drop after request reached server.
      req.socket.destroy();
      return;
    }
    if (mode === 'ok-create' && entry.method === 'POST' && entry.url === '/api/v1/tasks') {
      const parsed = JSON.parse(entry.body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'new42', content: parsed.content, description: parsed.description || '', project_id: parsed.project_id || 'p-inbox', due: parsed.due_date ? { date: parsed.due_date } : null }));
      return;
    }
    if (mode === 'ok-close' && entry.method === 'POST' && entry.url === '/api/v1/tasks/t1/close') {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(500);
    res.end();
  });
  t.after(() => standIn.close());

  const provider = createTodoistProvider({ fetchFn: loopbackFetch, origin: standIn.origin, httpsOnly: false });

  // 401: auth error, token scrubbed, 1 request only
  mode = '401';
  await assert.rejects(
    () => provider.testConnection({ token: FAKE_TOKEN }),
    (err) => err instanceof TodoistError && err.kind === 'auth' && !err.message.includes(FAKE_TOKEN),
  );
  assert.equal(standIn.requests.length, 1);

  // 429: says slow down and NOTHING retries
  mode = '429';
  const before429 = standIn.requests.length;
  await assert.rejects(
    () => provider.fetchTasks({ token: FAKE_TOKEN }),
    (err) => err instanceof TodoistError && err.kind === 'rate_limit' && /slow down/i.test(err.message),
  );
  assert.equal(standIn.requests.length - before429, 1, '429 must never trigger automatic retry');

  // Redirect off origin refused
  mode = 'redirect';
  const beforeRedir = standIn.requests.length;
  await assert.rejects(
    () => provider.testConnection({ token: FAKE_TOKEN }),
    (err) => err instanceof TodoistError && err.kind === 'redirect',
  );
  assert.equal(standIn.requests.length - beforeRedir, 1);

  // Create dropped connection -> uncertain error saying "may have been added; check Todoist", sent ONCE
  mode = 'drop-create';
  const beforeDrop = standIn.requests.length;
  await assert.rejects(
    () => provider.createTask({ token: FAKE_TOKEN, title: 'Book dry dock', dueDay: '2026-12-24' }),
    (err) => err instanceof TodoistError && err.uncertain === true && /may have been added; check Todoist/i.test(err.message),
  );
  assert.equal(standIn.requests.length - beforeDrop, 1, 'create must never be retried after dropped connection');

  // Create success -> sent ONCE with exact payload
  mode = 'ok-create';
  const beforeCreate = standIn.requests.length;
  const created = await provider.createTask({
    token: FAKE_TOKEN,
    title: 'Re: Confirm harbour berth.',
    note: 'https://paper.example/berth',
    dueDay: '2026-12-24',
    projectId: 'p-admin',
    projects: [{ id: 'p-admin', name: 'Admin' }],
    nowMs: NOW,
    zone: 'UTC',
  });
  assert.equal(standIn.requests.length - beforeCreate, 1);
  assert.equal(created.id, 'todoist:new42');
  assert.equal(created.title, 'Confirm harbour berth');
  assert.equal(created.project, 'Admin');
  assert.equal(created.dueDay, '2026-12-24');

  // Complete -> 204 accepted, sent ONCE; invalid ID rejected without network
  mode = 'ok-close';
  const beforeClose = standIn.requests.length;
  await provider.completeTask({ token: FAKE_TOKEN, remoteId: 't1' });
  assert.equal(standIn.requests.length - beforeClose, 1);
  await assert.rejects(() => provider.completeTask({ token: FAKE_TOKEN, remoteId: '../evil' }), TodoistError);
  assert.equal(standIn.requests.length - beforeClose, 1, 'invalid id never hits network');
});

test('taskApps module: caches list for cold start, enforces 10-min TTL, wipes token+cache on disconnect, reports Linux/macOS Apple Reminders status', async (t) => {
  let filterHits = 0;
  const standIn = await startStandInTodoist((entry, _req, res) => {
    const u = new URL(entry.url, 'http://127.0.0.1');
    if (u.pathname === '/api/v1/user') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ full_name: 'Nora Lind' }));
      return;
    }
    if (u.pathname === '/api/v1/projects') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ results: [{ id: 'p1', name: 'Home' }], next_cursor: null }));
      return;
    }
    if (u.pathname === '/api/v1/tasks/filter') {
      filterHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        results: [{ id: 'a1', content: 'Buy varnish', project_id: 'p1', due: { date: '2026-12-22' } }],
        next_cursor: null,
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  t.after(() => standIn.close());

  const credentials = makeMemoryCredentials();
  let storedSettings = null;
  let clock = NOW;
  const makeCtx = () => ({
    store: { touch: () => {}, privacy: { isAnyPrivate: () => false } },
    doors: { person: { name: 'person', getItem: () => null }, agents: { name: 'agents', getItem: () => null } },
    settings: {
      read: async () => storedSettings,
      write: async (val) => { storedSettings = JSON.parse(JSON.stringify(val)); },
    },
    fetchFn: loopbackFetch,
    now: () => clock,
  });

  const mod = createTaskAppsModule({ credentials, fetchFn: loopbackFetch, todoistOrigin: standIn.origin, todoistHttpsOnly: false, platform: 'linux' });
  const started = await mod.start(makeCtx());
  const route = (method, p) => started.routes.find((r) => r.method === method && r.path === p);

  // Linux reports honest Apple Reminders note.
  const initialStatus = started.status({ name: 'person' });
  assert.equal(initialStatus.appleReminders.supported, false);
  assert.equal(initialStatus.appleReminders.note, 'Apple Reminders is only available on macOS.');

  // Connect stores token ONLY in credential store (never in persisted settings JSON).
  const conn = await route('POST', '/api/task-apps/todoist/connect').handle({ body: { token: FAKE_TOKEN, zone: 'UTC' } });
  assert.equal(conn.body.ok, true);
  assert.equal(conn.body.firstName, 'Nora');
  assert.equal(credentials.map.get(TODOIST_CREDENTIAL_KEY), `${TODOIST_ORIGIN}|${FAKE_TOKEN}`);
  assert.ok(!JSON.stringify(storedSettings).includes(FAKE_TOKEN), 'token must never be written to disk settings');
  assert.equal(filterHits, 1);

  // Non-forced refresh within 10 minutes uses cache without hitting Todoist.
  clock += 5 * 60_000;
  const cachedRes = await route('POST', '/api/task-apps/refresh').handle({ body: { force: false } });
  assert.equal(cachedRes.body.cached, true);
  assert.equal(filterHits, 1);

  // Cold start (new module instance reading storedSettings) immediately serves cached tasks with ZERO network calls.
  const restarted = await mod.start(makeCtx());
  assert.equal(restarted.status({ name: 'person' }).tasks.length, 1);
  assert.equal(restarted.status({ name: 'person' }).tasks[0].title, 'Buy varnish');
  assert.equal(filterHits, 1, 'cold start makes zero network calls');

  // After 10 minutes, non-forced refresh reads again.
  clock += 6 * 60_000;
  const freshRes = await restarted.routes.find((r) => r.path === '/api/task-apps/refresh').handle({ body: { force: false } });
  assert.equal(freshRes.body.refreshed, true);
  assert.equal(filterHits, 2);

  // Disconnect removes token from credential store and wipes cached tasks & projects.
  await restarted.routes.find((r) => r.path === '/api/task-apps/todoist/disconnect').handle({ body: {} });
  assert.equal(credentials.map.has(TODOIST_CREDENTIAL_KEY), false);
  assert.equal(restarted.status({ name: 'person' }).todoist.connected, false);
  assert.deepEqual(restarted.status({ name: 'person' }).tasks, []);
  assert.deepEqual(restarted.status({ name: 'person' }).todoist.projects, []);
});

test('shared taskAppProviders registration exposes both providers for Settings and Setup across platforms', () => {
  assert.deepEqual(TASK_APP_PROVIDER_IDS, ['todoist', 'apple-reminders']);

  const disconnectedLinux = taskAppProviders({
    taskApps: {
      todoist: { connected: false, firstName: '', error: '' },
      appleReminders: { platform: 'linux', supported: false, available: false, note: 'Apple Reminders is only available on macOS.' },
    },
  });
  assert.equal(disconnectedLinux.length, 2);
  assert.deepEqual(disconnectedLinux[0], {
    id: 'todoist',
    name: 'Todoist',
    note: 'See due tasks in Agenda, Brief and Glance, complete them, or add tasks from items.',
    platform: 'all',
    supported: true,
    available: true,
    connected: false,
    connectedSummary: '',
    connectAction: 'open-task-apps-settings',
    connectMode: 'token',
    disconnectAction: null,
    error: '',
    openUrl: TODOIST_OPEN_URL,
  });
  assert.deepEqual(disconnectedLinux[1], {
    id: 'apple-reminders',
    name: 'Apple Reminders',
    note: 'Apple Reminders is only available on macOS.',
    platform: 'darwin',
    supported: false,
    available: false,
    connected: false,
    state: 'unsupported',
    connectedSummary: '',
    connectAction: null,
    connectMode: 'unavailable',
    disconnectAction: null,
    error: '',
    openUrl: '',
  });

  const connectedMac = taskAppProviders({
    taskApps: {
      todoist: { connected: true, firstName: 'Ada', lastRefreshAt: null, error: '' },
      appleReminders: { platform: 'darwin', supported: true, available: false, note: 'Apple Reminders uses macOS EventKit through a local helper (not enabled in this build yet).' },
    },
  });
  assert.equal(connectedMac[0].connected, true);
  assert.equal(connectedMac[0].connectedSummary, 'Connected as Ada');
  assert.equal(connectedMac[0].disconnectAction, 'todoist-disconnect');
  assert.equal(connectedMac[1].supported, true);
  assert.equal(connectedMac[1].available, false);
  assert.equal(connectedMac[1].connectAction, null);
});

test('where a token can’t be kept, Settings says so and offers no connection', async () => {
  const { renderTaskAppsSettings } = await import('../src/places/taskApps/views.js');
  const why = 'Passwords and keys can’t be kept safely here.';
  const html = renderTaskAppsSettings({ taskApps: { todoist: { connected: false, keyProblem: why }, appleReminders: {} } });
  assert.match(html, /can’t be kept safely here\. So Todoist can’t be connected\./);
  assert.doesNotMatch(html, /system credential store/);
  assert.match(html, /type="submit" class="btn is-first" disabled>Connect/);
});
