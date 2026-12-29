/**
 * Focused server tests for the Projects page slice (Run 5, server side):
 *
 * - the `projects` module is registered and exposes one person-only GET route;
 * - the route composes the person progress/work snapshots through `runtime`
 *   and reports the version-2 snapshot as honestly unavailable;
 * - an agent (or any non-person caller) is rejected with `not_allowed`, and an
 *   unauthorised HTTP request returns 403;
 * - serve.mjs and live-server.mjs deliver `.mjs` browser modules only from
 *   `src/places/projects`, with a JavaScript MIME type, and refuse traversal,
 *   server files and unrelated `.mjs` files.
 *
 * Synthetic fixtures only. No real accounts, no network beyond loopback, no
 * browser and no full suites.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createProjectsPageModule } from '../server/modules/projects/index.mjs';
import { MODULES } from '../server/modules/index.mjs';
import { runtime } from '../server/modules/projects/runtime.mjs';
import { guardRoute } from '../server/door.mjs';
import { CounterphaseError } from '../server/errors.mjs';
import { createStaticServer, resolveAllowedAssetPath } from '../serve.mjs';
import { createLiveServer } from '../server/live-server.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';

const WEB_ROOT = fileURLToPath(new URL('..', import.meta.url));
const NOW = 1_700_000_000_000;

function makeDoors() {
  const person = { name: 'person' };
  return {
    person,
    agents: { name: 'agents' },
    of: (by) => (by === 'person' ? person : { name: 'agents' }),
  };
}

/** A minimal module context with only what the projects page route reads. */
function makeCtx(status = {}) {
  return {
    doors: makeDoors(),
    moduleStatus: async () => status,
    now: () => NOW,
  };
}

async function startRoute(status = {}) {
  const ctx = makeCtx(status);
  const running = await createProjectsPageModule().start(ctx);
  const route = running.routes.find((one) => one.path === '/api/projects/page');
  assert.ok(route, 'expected the projects page route');
  return { route, ctx };
}

function progressStatus() {
  return {
    on: true,
    shareWithAgent: true,
    needsCount: 1,
    projects: [
      { id: 'proj-1', title: 'Atlas', goal: '', doneLooksLike: '', latestUpdate: '', owner: 'Marc', due: '', updated: NOW, finished: false, stale: false, statusOutOfDate: false, hasGood: true, needs: [], steps: [] },
    ],
  };
}

function workStatus() {
  return {
    isOn: true,
    hasTasks: true,
    hasAgentTask: true,
    tasks: [{ id: 'work-t1', title: 'Ship', state: 'doing', when: { span: 'today', day: '2026-12-17' }, group: 'today', due: '', project: '', from: 'Your agent' }],
    projects: [],
  };
}

function request(port, pathname, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

// ---------------------------------------------------------------------------

test('the projects page module is registered and exposes one person-only route', async () => {
  assert.ok(MODULES.some((module) => module.id === 'projects'), 'projects is in MODULES');

  const mod = createProjectsPageModule();
  assert.equal(mod.id, 'projects');
  assert.equal(typeof mod.start, 'function');

  const { route } = await startRoute();
  assert.equal(route.method, 'GET');
  assert.equal(route.path, '/api/projects/page');
  assert.equal(route.door, 'person');
});

test('the person route composes progress and work into an honest result', async () => {
  const { route, ctx } = await startRoute({ progress: progressStatus(), work: workStatus() });
  const guarded = guardRoute(route, ctx.doors);
  const { body } = await guarded.handle({ by: 'person', body: undefined, query: new URLSearchParams() });

  assert.equal(body.ok, true);
  assert.equal(body.person, true);
  assert.equal(body.projects, null);
  assert.deepEqual(body.unavailable, { projects: true, goalCounts: true, coverage: true });

  assert.equal(body.legacy.progress.on, true);
  assert.equal(body.legacy.progress.needsCount, 1);
  assert.equal(body.legacy.progress.projects[0].title, 'Atlas');
  assert.equal(body.legacy.work.isOn, true);
  assert.equal(body.legacy.work.tasks[0].id, 'work-t1');
});

test('an agent is rejected by the guarded route with not_allowed', async () => {
  const { route, ctx } = await startRoute();
  const guarded = guardRoute(route, ctx.doors);
  await assert.rejects(
    () => guarded.handle({ by: 'agent', body: undefined, query: new URLSearchParams() }),
    (err) => err instanceof CounterphaseError && err.code === 'not_allowed',
  );
});

test('the denied runtime result is empty and honest', () => {
  const result = runtime({ viewer: { kind: 'agent', agentId: 'A', enabled: true } });
  assert.equal(result.person, false);
  assert.equal(result.projects, null);
  assert.deepEqual(result.unavailable, { projects: true, goalCounts: true, coverage: true });
  assert.deepEqual(result.legacy.progress.projects, []);
  assert.deepEqual(result.legacy.work.tasks, []);
});

test('resolveAllowedAssetPath permits .mjs only directly in src/places/projects', () => {
  assert.equal(resolveAllowedAssetPath('/src/places/projects/model.mjs'), 'src/places/projects/model.mjs');
  assert.equal(resolveAllowedAssetPath('/src/places/projects/page.mjs'), 'src/places/projects/page.mjs');
  assert.equal(resolveAllowedAssetPath('/src/places/projects/nested/x.mjs'), null);
  assert.equal(resolveAllowedAssetPath('/src/other/thing.mjs'), null);
  assert.equal(resolveAllowedAssetPath('/server/modules/projects/index.mjs'), null);
  assert.equal(resolveAllowedAssetPath('/counterphase.mjs'), null);
  assert.equal(resolveAllowedAssetPath('/../secret.mjs'), 'forbidden');
  assert.equal(resolveAllowedAssetPath('/.hidden.mjs'), 'forbidden');
  assert.equal(resolveAllowedAssetPath('/src/state/serverMode.js'), 'src/state/serverMode.js');
});

test('serve.mjs serves .mjs under src/places/projects and refuses the rest', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'cp-serve-'));
  await mkdir(path.join(root, 'src', 'places', 'projects'), { recursive: true });
  const source = 'export const served = true;\n';
  await writeFile(path.join(root, 'src', 'places', 'projects', 'hello.mjs'), source);

  const server = createStaticServer(root);
  const port = await listen(server);
  t.after(() => close(server));

  const ok = await request(port, '/src/places/projects/hello.mjs');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(ok.body, source);

  assert.equal((await request(port, '/../secret.mjs')).status, 403);
  assert.equal((await request(port, '/server/modules/projects/index.mjs')).status, 404);
  assert.equal((await request(port, '/counterphase.mjs')).status, 404);
  assert.equal((await request(port, '/src/other/thing.mjs')).status, 404);
});

test('live-server.mjs serves the Projects .mjs modules with a JavaScript MIME type', async (t) => {
  const projectsDir = path.join(WEB_ROOT, 'src', 'places', 'projects');
  const entries = await readdir(projectsDir);
  const mjs = entries.find((name) => name.endsWith('.mjs'));
  assert.ok(mjs, 'expected at least one .mjs module in src/places/projects');

  const expected = await readFile(path.join(projectsDir, mjs), 'utf8');
  const live = createLiveServer({
    store: {},
    doors: makeDoors(),
    refresher: { isRefreshing: () => false, refresh: async () => {} },
    getFeeds: async () => [],
  });
  const port = await live.listen(0);
  t.after(() => live.close());

  const res = await request(port, `/src/places/projects/${mjs}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(res.body, expected);
});

test('an unauthorised HTTP request to the projects page route returns 403', async (t) => {
  const { route, ctx } = await startRoute();
  const guarded = guardRoute(route, ctx.doors);
  const live = createLiveServer({
    store: {},
    doors: ctx.doors,
    refresher: { isRefreshing: () => false, refresh: async () => {} },
    getFeeds: async () => [],
    modules: {
      getRoutes: (pathname) => (pathname === '/api/projects/page' ? { GET: guarded } : undefined),
      status: () => ({}),
      land: () => false,
      needs: () => [],
      checkSources: () => [],
      decorate: (items) => items,
    },
  });
  const port = await live.listen(0);
  t.after(() => live.close());

  const res = await request(port, '/api/projects/page', { headers: { [SERVER_API.tokenHeader]: live.askToken } });
  assert.equal(res.status, 403);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, false);
  assert.equal(body.code, 'not_allowed');
});

test('the person route never reads source grants or versioned records from module status', async () => {
  const status = { progress: progressStatus(), work: workStatus() };
  for (const name of ['snapshot', 'sources', 'viewer', 'threadAccess']) {
    Object.defineProperty(status, name, { get() { throw new Error(name); } });
  }
  const { route, ctx } = await startRoute(status);
  const { body } = await guardRoute(route, ctx.doors).handle({ by: 'person' });
  assert.equal(body.legacy.progress.projects[0].id, 'proj-1');
  assert.equal(body.projects, null);
  assert.equal(body.unavailable.coverage, true);
  assert.equal(runtime({ viewer: { kind: 'person', personScope: 'local' },
    get snapshot() { throw new Error('missing grant'); } }).person, false);
});
