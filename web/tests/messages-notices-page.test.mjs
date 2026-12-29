/** Real-browser test for background tab notices: wakes while hidden when notices are on, closes on dismiss in another page, stops when notices are off. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER } from '../server/live-server.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openNewServer } from './new-server-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const FAKE_NOTIFICATIONS = `
  window.__notices = [];
  window.Notification = class FakeNotification {
    static permission = 'granted';
    static requestPermission = async () => 'granted';
    constructor(title, opts) {
      this.title = title;
      this.body = opts?.body || '';
      this.tag = opts?.tag || '';
      this.closed = false;
      window.__notices.push(this);
    }
    close() {
      this.closed = true;
      this.onclose?.();
    }
  };
`;

const HIDDEN_TAB = `
  Object.defineProperty(Document.prototype, 'visibilityState', {
    configurable: true,
    get() { return 'hidden'; },
  });
  Object.defineProperty(Document.prototype, 'hidden', {
    configurable: true,
    get() { return true; },
  });
`;

test('hidden browser tab receives notices while notices are on, closes when dismissed in visible tab, and stops waiting when notices are off', { skip: NO_BROWSER }, async (t) => {
  const app = await openNewServer(t);
  const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
  const key = crypto.randomBytes(32).toString('base64url');
  await fetch(app.origin + CONTROL_AGENT_PATH, {
    method: 'POST',
    headers: { [CONTROL_HEADER]: controlToken, [AGENT_HEADER]: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ program: 'Claude Code', place: '~/Claude Code' }),
  });
  const agentId = (await app.person(SERVER_API.items)).body.modules.agents.list[0].id;
  await app.person('/api/agents/approve', { id: agentId });
  await app.person('/api/messages/settings', { notices: { isOn: true } });

  const browser = await openBrowser();
  t.after(() => browser.close());
  const tokenInit = `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});`;

  // Page 1: hidden tab with fetch counter for /api/layout/wait.
  const waitTracker = `
    window.__waitInFlight = 0;
    window.__waitCount = 0;
    const origFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('/api/layout/wait')) {
        window.__waitInFlight += 1;
        window.__waitCount += 1;
        return origFetch(input, init).finally(() => { window.__waitInFlight -= 1; });
      }
      return origFetch(input, init);
    };
  `;
  const hiddenPage = await browser.page(`${app.origin}/`, { before: tokenInit + HIDDEN_TAB + FAKE_NOTIFICATIONS + waitTracker });
  await hiddenPage.until(() => document.querySelector('.nav-list .nav'));

  // Hidden page should have an active waiting request while notices are on.
  await hiddenPage.until(() => window.__waitInFlight === 1);

  // Page 2: visible tab.
  const visiblePage = await browser.page(`${app.origin}/`, { before: tokenInit + FAKE_NOTIFICATIONS });
  await visiblePage.until(() => document.querySelector('.nav-list .nav'));

  // Agent sends a question: hidden page must receive a notice within 3 seconds.
  const sentAt = Date.now();
  await app.agent('/api/messages/send', { id: 'bg-q1', kind: 'question', title: 'Ship now?', answers: ['Yes', 'No'] }, { [AGENT_HEADER]: key });
  await hiddenPage.until(() => window.__notices.length === 1);
  assert.ok(Date.now() - sentAt < 5000, 'Hidden tab should receive notice promptly');
  assert.equal(await hiddenPage.run(() => window.__notices[0].closed), false);

  await visiblePage.until(() => document.querySelector('[data-action="msg-answer"]'));
  assert.equal(await visiblePage.run(() => window.__notices.length), 0, 'Only one page of a browser shows a notice');

  // A notice that closes by itself was not read: the alert stays.
  await app.person('/api/messages/settings', { notices: { agent: { id: agentId, level: 'alerts' } } });
  await app.agent('/api/messages/send', { id: 'bg-a1', kind: 'alert', priority: 'urgent', title: 'Disk is full' }, { [AGENT_HEADER]: key });
  await hiddenPage.until(() => window.__notices.length === 2);
  await hiddenPage.run(() => window.__notices[1].close());
  await new Promise((r) => setTimeout(r, 600));
  const { needs } = (await app.person(SERVER_API.items)).body;
  assert.ok(needs.some(({ kind }) => kind === 'alert'), 'An alert whose notice closed is still in Needs you');

  // Visible page answers the question -> hidden page's notice must close promptly.
  await visiblePage.until(() => document.querySelector('[data-action="msg-answer"]'));
  const dismissAt = Date.now();
  await visiblePage.click('[data-action="msg-answer"]');
  await hiddenPage.until(() => window.__notices[0]?.closed === true);
  assert.ok(Date.now() - dismissAt < 5000, 'Hidden tab notice should close promptly when handled in visible tab');

  // Turn notices OFF -> hidden page must stop waiting!
  await app.person('/api/messages/settings', { notices: { isOn: false } });
  await new Promise((r) => setTimeout(r, 600));
  await hiddenPage.until(() => window.__waitInFlight === 0);
  const countAfterOff = await hiddenPage.run(() => window.__waitCount);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(await hiddenPage.run(() => window.__waitInFlight), 0);
  assert.equal(await hiddenPage.run(() => window.__waitCount), countAfterOff);

  assert.deepEqual(visiblePage.problems, []);
  assert.deepEqual(hiddenPage.problems, []);
});
