/**
 * Apple Reminders provider, server module, privacy, and honest-state UI tests.
 * Uses a local mock Unix socket server — NEVER launches the real helper or touches macOS Reminders.
 */
import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { createTaskAppsModule } from '../server/modules/task-apps/index.mjs';
import { APPLE_REMINDERS_MESSAGES, DEFAULT_HELPER_BUNDLE } from '../server/modules/task-apps/providers/apple-reminders.mjs';
import { renderStart } from '../src/places/start/views.js';
import { renderTaskAddDialog, renderTaskAppsSettings, todayAndOverdueTasks } from '../src/places/taskApps/views.js';

function memoryCredentials() {
  const map = new Map();
  return {
    availability: async () => ({ available: true, where: 'memory test store' }),
    has: async (k) => map.has(k),
    get: async (k) => map.get(k) ?? null,
    set: async (k, v) => { map.set(k, v); },
    remove: async (k) => { map.delete(k); },
  };
}

/** Starts a mock Unix-socket server simulating CounterphaseReminders.app with an in-memory fake store. */
function makeMockHelper(t, { authOnRequest = 'authorized', lists, tasks, isOld = false } = {}) {
  let state = 'not-asked';
  let launchCount = 0;
  let nextId = 50;
  const seenCommands = [];
  const currentLists = lists || [
    { id: 'list-default', name: 'Reminders', isDefault: true },
    { id: 'list-errands', name: 'Errands', isDefault: false },
  ];
  let currentTasks = tasks || [
    { id: 'r-today', title: 'Collect parcel from post office', note: 'Bring ID', dueDay: '2026-12-22', dueTime: '14:00', dueAtMs: Date.parse('2026-12-22T14:00:00Z'), recurring: false, listId: 'list-errands', listName: 'Errands', done: false },
    { id: 'r-next', title: 'Book MOT service', note: '', dueDay: '2026-12-25', dueTime: null, dueAtMs: null, recurring: false, listId: 'list-default', listName: 'Reminders', done: false },
  ];
  let server = null;

  const launchHelper = async (_bundlePath, socketPath) => {
    launchCount += 1;
    // Verify parent directory was created with mode 0700.
    const parentStat = await fs.stat(path.dirname(socketPath));
    assert.equal(parentStat.mode & 0o077, 0, 'socket parent directory must be 0700');

    await fs.rm(socketPath, { force: true }).catch(() => {});
    server = net.createServer((conn) => {
      let buf = '';
      conn.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl < 0) return;
        const req = JSON.parse(buf.slice(0, nl));
        seenCommands.push(req);
        let reply;
        const found = currentTasks.find((one) => one.id === req.id);
        // A helper built before this version knows no other words, and reads no time.
        if (['update', 'delete', 'uncomplete'].includes(req.cmd) && !isOld) {
          if (!found) reply = { ok: false, error: 'not_found', message: 'Not found' };
          else if (req.cmd === 'delete') {
            currentTasks = currentTasks.filter((one) => one !== found);
            reply = { ok: true, id: req.id };
          } else {
            if (req.cmd === 'uncomplete') found.done = false;
            if (req.title !== undefined) found.title = req.title;
            if (req.note !== undefined) found.note = req.note;
            if (req.clearDue) Object.assign(found, { dueDay: null, dueTime: null, dueAtMs: null });
            else if (req.dueDay) Object.assign(found, { dueDay: req.dueDay, dueTime: req.dueTime || null, dueAtMs: null });
            reply = { ok: true, id: req.id, task: found };
          }
        } else if (req.cmd === 'status') {
          if (req.request && state === 'not-asked') state = authOnRequest;
          reply = { ok: true, state };
        } else if (req.cmd === 'list') {
          reply = state === 'authorized'
            ? { ok: true, state: 'authorized', lists: currentLists, tasks: currentTasks.filter((one) => !one.done) }
            : { ok: false, error: 'not_authorized', state };
        } else if (req.cmd === 'complete') {
          if (state !== 'authorized') {
            reply = { ok: false, error: 'not_authorized', state };
          } else {
            const idx = currentTasks.findIndex((one) => one.id === req.id);
            if (idx < 0) reply = { ok: false, error: 'not_found', message: 'Not found' };
            else {
              const rec = Boolean(currentTasks[idx].recurring);
              currentTasks[idx].done = true;
              reply = { ok: true, id: req.id, recurring: rec };
            }
          }
        } else if (req.cmd === 'create') {
          if (state !== 'authorized') {
            reply = { ok: false, error: 'not_authorized', state };
          } else {
            const targetList = currentLists.find((l) => l.id === req.listId) || currentLists[0];
            const created = {
              id: `r-new-${++nextId}`,
              title: req.title,
              note: req.note || null,
              dueDay: req.dueDay || null,
              dueTime: isOld ? null : req.dueTime || null,
              dueAtMs: null,
              recurring: false,
              listId: targetList.id,
              listName: targetList.name,
              done: false,
            };
            currentTasks.push(created);
            reply = { ok: true, id: created.id, task: created };
          }
        } else {
          reply = { ok: false, error: 'unsupported_command' };
        }
        conn.end(`${JSON.stringify(reply)}\n`);
      });
    });
    await new Promise((resolve) => server.listen(socketPath, resolve));
    await fs.chmod(socketPath, 0o600);
    t.after(() => new Promise((resolve) => server.close(() => resolve())));
  };

  return {
    launchHelper,
    get launchCount() { return launchCount; },
    seenCommands,
    setState(next) { state = next; },
  };
}

async function startTestModule(t, { helper, platform = 'darwin', available = true, nowMs = Date.parse('2026-12-22T10:00:00Z') } = {}) {
  // Short path under /tmp so macOS Unix sun_path stays well below 104 bytes.
  const dataDir = await fs.mkdtemp(path.join('/tmp', 'cp-rem-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const store = await openFeedStore({ dataDir });
  t.after(() => store.close());
  const doors = openDoors(store);
  let settings = {};
  const ctx = {
    dataDir,
    store,
    doors,
    now: () => nowMs,
    settings: {
      read: async () => settings,
      write: async (val) => { settings = structuredClone(val); },
    },
  };
  const mod = createTaskAppsModule({
    credentials: memoryCredentials(),
    platform,
    appleRemindersAvailable: available,
    appleRemindersLaunchHelper: helper?.launchHelper,
  });
  const running = await mod.start(ctx);
  t.after(() => running.stop?.());
  const route = (method, p) => running.routes.find((r) => r.method === method && r.path === p);
  return { ctx, store, doors, running, route };
}

test('Apple Reminders helper is never launched at server start; Connect launches over 0700/0600 Unix socket and supports list/complete/create/disconnect', async (t) => {
  const helper = makeMockHelper(t, { authOnRequest: 'authorized' });
  const { doors, running, route } = await startTestModule(t, { helper });

  // Never launched on startup or status read!
  assert.equal(helper.launchCount, 0);
  const initialStatus = running.status(doors.person);
  assert.equal(initialStatus.appleReminders.supported, true);
  assert.equal(initialStatus.appleReminders.available, true);
  assert.equal(initialStatus.appleReminders.connected, false);
  assert.equal(initialStatus.appleReminders.state, 'not-asked');
  assert.equal(helper.launchCount, 0);

  // Person clicks Connect -> launches helper once, requests access, fetches lists + tasks.
  const connectRes = await route('POST', '/api/task-apps/apple-reminders/connect').handle({ body: { zone: 'UTC' } });
  assert.equal(helper.launchCount, 1);
  assert.equal(connectRes.body.ok, true);
  assert.equal(connectRes.body.connected, true);
  assert.equal(connectRes.body.state, 'connected');
  assert.equal(connectRes.body.tasks.length, 2);
  assert.equal(connectRes.body.tasks[0].id, 'apple-reminders:r-today');
  assert.equal(connectRes.body.tasks[0].project, 'Errands');
  assert.equal(connectRes.body.tasks[0].isToday, true);

  // Create once
  const createdRes = await route('POST', '/api/task-apps/create').handle({
    door: doors.person,
    body: { provider: 'apple-reminders', title: 'Buy lamp oil', dueDay: '2026-12-22', projectId: 'list-errands', note: 'Harbour chandlery' },
  });
  assert.equal(createdRes.body.ok, true);
  assert.equal(createdRes.body.task.provider, 'apple-reminders');
  assert.equal(createdRes.body.task.title, 'Buy lamp oil');
  assert.equal(running.status(doors.person).tasks.length, 3);

  // Complete once
  const completeRes = await route('POST', '/api/task-apps/complete').handle({ body: { id: 'apple-reminders:r-today' } });
  assert.equal(completeRes.body.ok, true);
  assert.equal(running.status(doors.person).tasks.some((one) => one.id === 'apple-reminders:r-today'), false);

  // Disconnect clears cached tasks & lists and returns to not-asked.
  await route('POST', '/api/task-apps/apple-reminders/disconnect').handle({ body: {} });
  const afterDisc = running.status(doors.person);
  assert.equal(afterDisc.appleReminders.connected, false);
  assert.equal(afterDisc.appleReminders.state, 'not-asked');
  assert.deepEqual(afterDisc.tasks, []);
  assert.deepEqual(afterDisc.appleReminders.lists, []);
});

test('Apple Reminders takes a new time, a new name, a delete and an Undo, through a stand-in helper', async (t) => {
  const helper = makeMockHelper(t);
  const { doors, running, route } = await startTestModule(t, { helper });
  const send = async (name, body) => (await route('POST', `/api/task-apps/${name}`).handle({ door: doors.person, body })).body;
  const task = (id) => running.status(doors.person).tasks.find((one) => one.id === `apple-reminders:${id}`);
  await send('apple-reminders/connect', { zone: 'UTC' });
  assert.equal(running.status(doors.person).newIn.provider, 'apple-reminders');

  const made = await send('create', { provider: 'apple-reminders', title: 'Ring the plumber', dueDay: '2026-12-23', dueTime: '14:00', zone: 'UTC' });
  assert.equal(made.warning, undefined);
  assert.deepEqual([made.task.dueDay, made.task.dueTime], ['2026-12-23', '14:00']);

  const changed = await send('change', { id: 'apple-reminders:r-today', title: 'Collect the parcel', dueDay: '2026-12-24', dueTime: null, zone: 'UTC' });
  assert.deepEqual([task('r-today').title, task('r-today').dueDay, task('r-today').dueTime], ['Collect the parcel', '2026-12-24', null]);
  await send('undo', { id: changed.undo });
  assert.deepEqual([task('r-today').dueDay, task('r-today').dueTime], ['2026-12-22', '14:00']);

  const done = await send('complete', { id: 'apple-reminders:r-today' });
  assert.equal(task('r-today'), undefined);
  await send('undo', { id: done.undo });
  assert.equal(task('r-today').title, 'Collect parcel from post office');

  await send('remove', { id: 'apple-reminders:r-today' });
  assert.equal(task('r-today'), undefined);
  assert.deepEqual(helper.seenCommands.map(({ cmd }) => cmd).filter((cmd) => ['update', 'delete', 'uncomplete'].includes(cmd)), ['update', 'update', 'uncomplete', 'delete']);
});

test('An Apple Reminders helper from before says it must be rebuilt, and nothing changes here', async (t) => {
  const { doors, running, route } = await startTestModule(t, { helper: makeMockHelper(t, { isOld: true }) });
  const send = async (name, body) => (await route('POST', `/api/task-apps/${name}`).handle({ door: doors.person, body })).body;
  await send('apple-reminders/connect', { zone: 'UTC' });
  assert.match((await send('change', { id: 'apple-reminders:r-today', dueDay: '2026-12-24', zone: 'UTC' })).message, /older than Counterphase\. Rebuild it/);
  assert.equal(running.status(doors.person).tasks.find((one) => one.id === 'apple-reminders:r-today').dueDay, '2026-12-22');
  const made = await send('create', { provider: 'apple-reminders', title: 'Ring the plumber', dueDay: '2026-12-23', dueTime: '14:00', zone: 'UTC' });
  assert.match(made.warning, /^Added without the time\./);
});

test('Apple Reminders reports denied (with System Settings path) and restricted honestly without connecting', async (t) => {
  const deniedHelper = makeMockHelper(t, { authOnRequest: 'denied' });
  const denied = await startTestModule(t, { helper: deniedHelper });
  const deniedRes = await denied.route('POST', '/api/task-apps/apple-reminders/connect').handle({ body: {} });
  assert.equal(deniedRes.body.connected, false);
  assert.equal(deniedRes.body.state, 'denied');
  assert.match(deniedRes.body.message, /System Settings › Privacy & Security › Reminders/);
  assert.equal(denied.running.status(denied.doors.person).appleReminders.state, 'denied');

  const restrictedHelper = makeMockHelper(t, { authOnRequest: 'restricted' });
  const restricted = await startTestModule(t, { helper: restrictedHelper });
  const restrictedRes = await restricted.route('POST', '/api/task-apps/apple-reminders/connect').handle({ body: {} });
  assert.equal(restrictedRes.body.connected, false);
  assert.equal(restrictedRes.body.state, 'restricted');
  assert.match(restrictedRes.body.message, /restricted/i);
  assert.equal(restricted.running.status(restricted.doors.person).appleReminders.state, 'restricted');
});

test('Apple Reminders privacy: unlinked reminders hide from agents when marked private, and private-item tasks stay hidden', async (t) => {
  const helper = makeMockHelper(t, {
    authOnRequest: 'authorized',
    tasks: [
      { id: 'r-unlinked', title: 'Confidential dentist visit', note: '', dueDay: '2026-12-22', dueTime: null, dueAtMs: null, recurring: false, listId: 'list-default', listName: 'Reminders', done: false },
    ],
  });
  const { store, doors, route } = await startTestModule(t, { helper });

  // Add one private feed item to link against.
  const feedUrl = 'https://paper.example/rss.xml';
  await store.recordFetch(feedUrl, [
    { guid: 'g-priv', url: 'https://paper.example/p', title: 'Private topic', body: 'Secret body.', publishedAt: Date.now() - 5_000 },
  ], { lastSuccessAt: Date.now() });
  const privItem = doors.person.listItems([{ url: feedUrl, title: 'Paper' }])[0];
  await store.choose([['mark', privItem.id, { at: Date.now(), by: 'person' }]], { by: 'person' });
  assert.equal(store.privacy.isPrivate(privItem.id), true);

  await route('POST', '/api/task-apps/apple-reminders/connect').handle({ body: { zone: 'UTC' } });

  // While shared (private: false), agent sees the unlinked reminder.
  const sharedList = await route('GET', '/api/task-apps/list').handle({ door: doors.agents });
  assert.equal(sharedList.body.tasks.length, 1);
  assert.equal(sharedList.body.tasks[0].title, 'Confidential dentist visit');

  // Reminder created from a private item is hidden from agents even while Apple Reminders is shared.
  await route('POST', '/api/task-apps/create').handle({
    door: doors.person,
    body: { provider: 'apple-reminders', title: 'Follow up private item', dueDay: '2026-12-22', items: [privItem.id] },
  });
  const afterPrivItem = await route('GET', '/api/task-apps/list').handle({ door: doors.agents });
  assert.deepEqual(afterPrivItem.body.tasks.map((one) => one.title), ['Confidential dentist visit']);
  const personSeesBoth = await route('GET', '/api/task-apps/list').handle({ door: doors.person });
  assert.equal(personSeesBoth.body.tasks.length, 2);

  // Person marks Apple Reminders private -> ALL Apple Reminders tasks (including unlinked ones) hidden from agents!
  await route('POST', '/api/task-apps/settings').handle({ body: { provider: 'apple-reminders', private: true } });
  const privateAgentList = await route('GET', '/api/task-apps/list').handle({ door: doors.agents });
  assert.deepEqual(privateAgentList.body.tasks, []);
  const privatePersonList = await route('GET', '/api/task-apps/list').handle({ door: doors.person });
  assert.equal(privatePersonList.body.tasks.length, 2);
});

test('Apple Reminders UI renders every honest state cleanly and hides the row completely when helper is missing', () => {
  const mkState = (appleReminders, extra = {}) => ({
    start: {
      isOpen: true, isReady: true, way: 'steps', step: 'sources', reminderForm: '',
      use: { mail: true, calendar: true, articles: true, podcasts: true, video: true, social: true, tasks: false },
      topics: [], chosen: [], named: [], added: [], off: [], followed: [], newest: {},
    },
    server: { x: { enabled: false } },
    taskApps: {
      tasks: [],
      todoist: { connected: false, firstName: '', projects: [], error: '' },
      appleReminders,
      busy: false,
      appleBusy: false,
      addDialog: null,
      ...extra,
    },
    items: [],
  });

  // 1. Helper missing on macOS: row completely absent in BOTH Settings and Setup.
  const missingState = mkState({ platform: 'darwin', supported: true, available: false, state: 'helper-missing', note: '' });
  assert.doesNotMatch(renderTaskAppsSettings(missingState), /data-provider="apple-reminders"|Apple Reminders/);
  assert.doesNotMatch(renderStart(missingState), /data-reminder-provider="apple-reminders"|Apple Reminders/);

  // 2. Linux / Windows: absent in Setup, honest one-line note in Settings with no Connect button.
  const linuxState = mkState({ platform: 'linux', supported: false, available: false, state: 'unsupported', note: APPLE_REMINDERS_MESSAGES.unsupported });
  assert.doesNotMatch(renderStart(linuxState), /Apple Reminders/);
  const linuxSettings = renderTaskAppsSettings(linuxState);
  assert.match(linuxSettings, /Apple Reminders is only available on macOS\./);
  assert.doesNotMatch(linuxSettings, /apple-reminders-connect/);

  // 3. Not asked yet
  const notAsked = mkState({ platform: 'darwin', supported: true, available: true, connected: false, state: 'not-asked', note: APPLE_REMINDERS_MESSAGES.notAsked });
  assert.match(renderTaskAppsSettings(notAsked), /data-state="not-asked"[^]*apple-reminders-connect[^>]*>Connect</);
  assert.match(renderStart(notAsked), /data-reminder-provider="apple-reminders"[^]*apple-reminders-connect[^>]*>Connect</);

  // 4. Asked and waiting
  const waiting = mkState({ platform: 'darwin', supported: true, available: true, connected: false, state: 'waiting', note: APPLE_REMINDERS_MESSAGES.waiting }, { appleBusy: true });
  assert.match(renderTaskAppsSettings(waiting), /Waiting for macOS Reminders permission[^]*disabled>Waiting…/);
  assert.match(renderStart(waiting), /disabled>Waiting…/);

  // 5. Denied with System Settings path + Try again
  const denied = mkState({ platform: 'darwin', supported: true, available: true, connected: false, state: 'denied', note: APPLE_REMINDERS_MESSAGES.denied, error: APPLE_REMINDERS_MESSAGES.denied });
  assert.match(renderTaskAppsSettings(denied), /System Settings › Privacy &amp; Security › Reminders[^]*Try again/);
  assert.match(renderStart(denied), /System Settings › Privacy &amp; Security › Reminders[^]*Try again/);

  // 6. Restricted (no Connect button)
  const restricted = mkState({ platform: 'darwin', supported: true, available: true, connected: false, state: 'restricted', note: APPLE_REMINDERS_MESSAGES.restricted });
  assert.match(renderTaskAppsSettings(restricted), /restricted on this Mac/);
  assert.doesNotMatch(renderTaskAppsSettings(restricted), /apple-reminders-connect/);
  assert.doesNotMatch(renderStart(restricted), /apple-reminders-connect/);

  // 7. Connected (shows in Arriving now, enables Open my Feed, feeds Brief/Glance, Add dialog supports Apple Reminders)
  const connected = mkState(
    { platform: 'darwin', supported: true, available: true, connected: true, state: 'connected', lists: [{ id: 'l1', name: 'Reminders', isInbox: true }, { id: 'l2', name: 'Home', isInbox: false }] },
    {
      tasks: [{ id: 'apple-reminders:r1', provider: 'apple-reminders', providerLabel: 'Apple Reminders', title: 'Post letter', project: 'Home', due: 'Today', isToday: true, isOverdue: false, done: false }],
      addDialog: { provider: 'apple-reminders', title: 'Post letter', dueDay: '', projectId: '', note: '', busy: false, error: '' },
    },
  );
  assert.equal(todayAndOverdueTasks(connected).length, 1);
  assert.match(renderStart(connected), /Arriving now · 1 source[^]*Apple Reminders/);
  assert.doesNotMatch(renderStart(connected), /data-action="start-open-feed"[^>]*disabled/);
  assert.match(renderTaskAddDialog(connected), /Add to Apple Reminders[^]*Default list|Add to Apple Reminders[^]*Reminders[^]*Home/);
});

test('built CounterphaseReminders.app bundle metadata on macOS (read-only check, never launches or prompts)', { skip: process.platform !== 'darwin' }, async (t) => {
  const plistPath = path.join(DEFAULT_HELPER_BUNDLE, 'Contents', 'Info.plist');
  const binPath = path.join(DEFAULT_HELPER_BUNDLE, 'Contents', 'MacOS', 'counterphase-reminders');
  if (!fsSync.existsSync(binPath)) return t.skip(`CounterphaseReminders.app not built at ${DEFAULT_HELPER_BUNDLE}`);
  assert.equal(fsSync.existsSync(binPath), true, `built universal binary exists at ${binPath}`);
  const plist = await fs.readFile(plistPath, 'utf8');
  assert.match(plist, /<key>LSUIElement<\/key>\s*<true\/>/);
  assert.match(plist, /<key>NSRemindersFullAccessUsageDescription<\/key>\s*<string>Counterphase reads and updates your Apple Reminders so due tasks appear in Agenda, Brief and Glance\.<\/string>/);
});
