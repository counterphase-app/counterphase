/** Shared server notification state across browsers: live sync <2s, simultaneous dismiss, offline reconnect, question dismiss vs answer, restore. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import { createMessagesModule } from '../server/modules/messages/index.mjs';
import { finish, putInPlace } from '../server/modules/keep/restore.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { createNotificationSync } from '../src/places/messages/notifications.js';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

function makeFakeNotification() {
  const created = [];
  class FakeNotification {
    static permission = 'granted';
    constructor(title, opts) {
      this.title = title;
      this.body = opts?.body;
      this.tag = opts?.tag;
      this.closed = false;
      created.push(this);
    }
    close() {
      this.closed = true;
      this.onclose?.();
    }
  }
  return { FakeNotification, created };
}

async function open(t, extra = {}) {
  let serverBackups;
  const grab = { id: 'grab', start: async (ctx) => { serverBackups = ctx.backups; return {}; } };
  const app = await openReaders(t, {
    accounts: [],
    modules: [grab, agents, keep, createLayoutModule({ waitMs: 500 }), createMessagesModule({ tickMs: 60_000 })],
    ...extra,
  });
  const addAgent = async (program = 'Claude Code') => {
    const key = crypto.randomBytes(32).toString('base64url');
    const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
    const { name } = await (await fetch(app.origin + CONTROL_AGENT_PATH, {
      method: 'POST',
      headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ program, place: `~/${program}` }),
    })).json();
    const { id } = (await app.person(SERVER_API.items)).body.modules.agents.list.find((one) => one.name === name);
    await app.person('/api/agents/approve', { id });
    return { id, key, send: (body) => app.agent('/api/messages/send', body, { [AGENT_HEADER]: key }) };
  };
  return { ...app, addAgent, getBackups: () => serverBackups };
}

test('dismissed in one of two browsers closes it in the other within 2 seconds; dismissing a question keeps it in Needs you', async (t) => {
  const app = await open(t);
  const claude = await app.addAgent();
  await claude.send({ id: 'q1', kind: 'question', title: 'Approve migration?', answers: ['Yes', 'No'] });
  const snap0 = (await app.person(SERVER_API.items)).body;
  const msg = snap0.modules.messages.list[0];
  const notifId = `message:${msg.id}`;

  const call = (p, b) => app.person(p, b).then((r) => r.body);
  const n1 = makeFakeNotification();
  const n2 = makeFakeNotification();
  const browser1 = createNotificationSync({ call, NotificationCtor: n1.FakeNotification });
  const browser2 = createNotificationSync({ call, NotificationCtor: n2.FakeNotification });

  await browser1.reconcile();
  await browser2.reconcile();

  // Both browsers show the notification.
  const shown1 = browser1.show({ id: notifId, kind: 'question', title: 'Your agent has a question', body: '' });
  const shown2 = browser2.show({ id: notifId, kind: 'question', title: 'Your agent has a question', body: '' });
  assert.ok(shown1 && shown2);
  assert.equal(browser2.openIds().length, 1);

  // Browser 2 starts listening on /api/layout/wait.
  const { seq, news } = snap0.modules.layout;
  const t0 = Date.now();
  const waitPromise = app.person(`/api/layout/wait?after=${seq}&news=${news}`);

  // Browser 1 dismisses the notification.
  await browser1.report(notifId, 'question', 'dismissed');

  // Browser 2 wakes up well within 2 seconds!
  const woken = await waitPromise;
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 2000, `Expected wakeup < 2000ms, took ${elapsed}ms`);
  assert.ok(woken.body.news > news);

  // Browser 2 applies the new snapshot -> its open notification closes immediately.
  const snap1 = (await app.person(SERVER_API.items)).body;
  browser2.applyHandled(snap1.modules.messages.notifications.handled, snap1.modules.messages.notifications.seq);
  assert.equal(shown2.closed, true);
  assert.equal(browser2.openIds().length, 0);

  // Crucial rule: dismissing a question is NOT answering it -> it STAYS in "Needs you"!
  assert.ok(snap1.needs.some((n) => n.id === notifId), 'Dismissed question must stay in Needs you');
  assert.equal(snap1.modules.messages.list[0].state, 'new', 'A notice that closed was not read');
});

test('both browsers dismissing at once succeeds cleanly; non-message notifications (reminder/event/mail) share the same state', async (t) => {
  const app = await open(t);
  const id = 'reminder rem-1 1797240000000';
  const [r1, r2] = await Promise.all([
    app.person('/api/messages/notifications/handle', { id, kind: 'reminder', state: 'dismissed' }),
    app.person('/api/messages/notifications/handle', { id, kind: 'reminder', state: 'dismissed' }),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  const res = await app.person('/api/messages/notifications');
  assert.equal(res.body.handled[id].state, 'dismissed');

  // Trying to revert a handled notification back to "new" is ignored (handled wins over new).
  await app.person('/api/messages/notifications/handle', { id, kind: 'reminder', state: 'new' });
  const res2 = await app.person('/api/messages/notifications');
  assert.equal(res2.body.handled[id].state, 'dismissed');
});

test('offline browser asks what is handled before showing anything; handled wins over new; pending offline dismiss flushes on reconnect', async (t) => {
  const app = await open(t);
  const onlineCall = (p, b) => app.person(p, b).then((r) => r.body);
  let offline = false;
  const maybeCall = (p, b) => (offline ? Promise.reject(new Error('offline')) : onlineCall(p, b));

  const n = makeFakeNotification();
  const browser = createNotificationSync({ call: maybeCall, NotificationCtor: n.FakeNotification });

  // Before reconcile, browser refuses to show anything!
  assert.equal(browser.show({ id: 'mail:m1', kind: 'mail', title: 'Mail', body: '' }), null);

  // Another device handles mail:m1 while this browser is offline.
  await onlineCall('/api/messages/notifications/handle', { id: 'mail:m1', kind: 'mail', state: 'dismissed' });

  // Meanwhile, this browser goes offline and dismisses event:e1 locally.
  offline = true;
  const ok = await browser.report('event:e1', 'event', 'dismissed');
  assert.equal(ok, false);
  assert.equal(browser.pendingCount(), 1);

  // Browser comes back online and reconciles BEFORE showing anything.
  offline = false;
  assert.equal(await browser.reconcile(), true);
  assert.equal(browser.pendingCount(), 0);

  // mail:m1 was handled on the server -> will NOT pop up!
  assert.equal(browser.show({ id: 'mail:m1', kind: 'mail', title: 'Mail', body: '' }), null);
  // event:e1 was flushed to the server!
  const serverState = await onlineCall('/api/messages/notifications');
  assert.equal(serverState.handled['event:e1'].state, 'dismissed');
});

test('restore of an older backup preserves handled notifications so nothing old pops up again', async (t) => {
  const dataDir = await tempDir(t);
  const app = await open(t, { dataDir });

  // Backup taken BEFORE event:old was dismissed.
  await app.getBackups().beforeRestore('test');
  const [backup] = await app.getBackups().list();

  // Dismiss event:old after the backup.
  await app.person('/api/messages/notifications/handle', { id: 'event:old', kind: 'event', state: 'dismissed' });
  await app.close();

  // Restore older backup.
  await putInPlace({ dataDir, backup, at: Date.now() });
  await finish(dataDir);

  const app2 = await open(t, { dataDir });
  const res = await app2.person('/api/messages/notifications');
  assert.equal(res.body.handled['event:old']?.state, 'dismissed');
});

test('dismissal while server is unreachable retries without an online event, and refuses new notices until reconciled', async (t) => {
  const app = await open(t);
  let serverUp = true;
  const flakyCall = async (p, b) => {
    if (!serverUp) throw new Error('Connection refused');
    return (await app.person(p, b)).body;
  };
  const n = makeFakeNotification();
  const sync = createNotificationSync({ call: flakyCall, NotificationCtor: n.FakeNotification });
  await sync.reconcile();
  assert.equal(sync.isReady(), true);

  // Server goes down (no browser offline/online event fires on a server restart).
  serverUp = false;
  const ok = await sync.report('event:restart-1', 'event', 'dismissed');
  assert.equal(ok, false);
  assert.equal(sync.pendingCount(), 1);
  // After a failed request, sync must not show new notices until it has asked the server again.
  assert.equal(sync.isReady(), false);
  assert.equal(sync.show({ id: 'event:new-1', kind: 'event', title: 'New', body: '' }), null);

  // Server comes back up. Even if a snapshot arrives, reconcile flushes pending and restores readiness.
  serverUp = true;
  assert.equal(await sync.reconcile(), true);
  assert.equal(sync.pendingCount(), 0);
  assert.equal(sync.isReady(), true);
  const serverState = (await app.person('/api/messages/notifications')).body;
  assert.equal(serverState.handled['event:restart-1']?.state, 'dismissed');
});
