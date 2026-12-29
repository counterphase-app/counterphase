/**
 * Shipped-server browser test for Todoist task-apps integration:
 * connect from Agenda empty state -> Settings, Test (first name only), list in Agenda/Brief/Glance,
 * complete + complete refusal rollback, Add to Todoist with editable preview (Feed, Mail, Reminder),
 * and disconnect (removes token and cached list).
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { FEED_URL } from './fixtures/task-apps-standins.mjs';
import { letter } from './mail-page-helpers.mjs';
import { PASSWORD, startImap, USER } from './mail-server.mjs';

const STANDINS = fileURLToPath(new URL('./fixtures/task-apps-standins.mjs', import.meta.url));
const CLI = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));
const SESSION_KEY = 'counterphase.web.server.token.v1';
const FAKE_TOKEN = 'todoist_browser_synth_token_123456';

function isoDayOffset(days) {
  const d = new Date(Date.now() + days * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function startStandInTodoist() {
  const today = isoDayOffset(0);
  const yesterday = isoDayOffset(-1);
  const inThreeDays = isoDayOffset(3);
  const state = {
    refuseComplete: false,
    closeCalls: [],
    createCalls: [],
    tasks: [
      { id: 't-over', content: 'Pay harbour dues', project_id: 'p-admin', due: { date: yesterday, is_recurring: false } },
      { id: 't-today', content: 'Collect lifejacket straps', project_id: 'p-admin', due: { date: today, is_recurring: false } },
      { id: 't-next', content: 'Check mooring lines', project_id: 'p-inbox', due: { date: inThreeDays, is_recurring: true } },
    ],
  };
  let nextId = 100;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    if (req.headers.authorization !== `Bearer ${FAKE_TOKEN}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && u.pathname === '/api/v1/user') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ full_name: 'Ada Lovelace', email: 'ada@private.example' }));
      return;
    }
    if (req.method === 'GET' && u.pathname === '/api/v1/projects') {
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
    if (req.method === 'GET' && u.pathname === '/api/v1/tasks/filter') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ results: state.tasks, next_cursor: null }));
      return;
    }
    const closeMatch = /^\/api\/v1\/tasks\/([^/]+)\/close$/.exec(u.pathname);
    if (req.method === 'POST' && closeMatch) {
      const id = closeMatch[1];
      state.closeCalls.push(id);
      if (state.refuseComplete) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Rate limit' }));
        return;
      }
      state.tasks = state.tasks.filter((t) => t.id !== id);
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'POST' && u.pathname === '/api/v1/tasks') {
      const body = JSON.parse(raw);
      state.createCalls.push(body);
      const created = {
        id: `t-new-${++nextId}`,
        content: body.content,
        description: body.description || '',
        project_id: body.project_id || 'p-inbox',
        due: body.due_date ? { date: body.due_date, is_recurring: false } : null,
      };
      state.tasks.push(created);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(created));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function launchShipped(cleanup, root, cert, todoistPort) {
  const child = spawn(process.execPath, ['--import', STANDINS, CLI, 'serve', '--no-open', '--port=0'], {
    env: {
      PATH: path.dirname(process.execPath),
      HOME: root,
      TMPDIR: root,
      COUNTERPHASE_DATA_DIR: path.join(root, 'data'),
      COUNTERPHASE_TASK_APPS_STANDINS: '1',
      COUNTERPHASE_TODOIST_PORT: String(todoistPort),
      NODE_EXTRA_CA_CERTS: cert,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.resume();
  const closed = once(child, 'close');
  cleanup.defer(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.kill('SIGTERM');
    try { await closed; } finally { clearTimeout(timeout); }
  });
  let output = '';
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    output += chunk;
    const found = /It works once: (https?:\/\/[^\s]+)\r?\n/.exec(output);
    if (found) return { url: found[1] };
    if (output.length > 32_768) break;
  }
  throw new Error('Shipped CLI did not print its launch URL.');
}

test('shipped server: Todoist connect, Agenda/Brief/Glance display, complete with refusal, Add preview (Feed/Mail/Reminder), disconnect', { skip: NO_BROWSER, timeout: 90_000 }, async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-task-apps-browser-'));
  cleanup.defer(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));

  const cert = path.join(root, 'imap.crt');
  const key = path.join(root, 'imap.key');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert, '-days', '1'], { stdio: 'ignore' });
  const tlsOptions = { key: await fs.readFile(key), cert: await fs.readFile(cert) };
  const box = await startImap(null, {
    createServer: (accept) => tls.createServer(tlsOptions, accept),
    folders: { Archive: { mark: '\\Archive' }, Sent: { mark: '\\Sent' } },
    messages: [
      letter({ from: 'Nadia Alder <nadia@hall.example>', subject: 'Re: Slipway slot confirmation', ago: 0.2, text: 'Please confirm the slipway slot for Thursday.' }, 0),
    ],
  });
  cleanup.defer(() => box.stop());

  const todoist = await startStandInTodoist();
  cleanup.defer(() => todoist.close());

  const { url } = await launchShipped(cleanup, root, cert, todoist.port);
  const { origin, hash } = new URL(url);
  const session = await fetch(`${origin}/api/session`, {
    method: 'POST',
    headers: { Origin: origin, 'X-Counterphase-Launch': hash.slice('#cap='.length) },
  });
  assert.equal(session.status, 200);
  const { token } = await session.json();
  const call = async (route, body) => {
    const res = await fetch(`${origin}/api/${route}`, {
      method: 'POST',
      headers: { Origin: origin, 'X-Counterphase-Token': token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert.ok(res.ok, `${route} -> ${res.status}`);
    return res.json();
  };

  await call('start/import', { text: `<opml version="2.0"><body><outline text="Harbour Gazette" xmlUrl="${FEED_URL}"/></body></opml>` });
  await call('start/begin', { feeds: [FEED_URL], ai: { type: 'local', server: 'ollama', model: 'fixture-model' } });
  await call('mail/accounts', { type: 'mail', ai: 'agent', address: USER, password: PASSWORD, host: '127.0.0.1', port: box.port, label: 'Home' });
  await call('reminders/add', { title: 'Check bilge pump', day: isoDayOffset(0), zone: 'UTC' });
  await call('start/finish', {});
  await call('refresh');

  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  cleanup.defer(() => browser.close());
  const page = await browser.page(`${origin}/calendar`, {
    width: 1440,
    height: 900,
    before: `if (location.origin === ${JSON.stringify(origin)}) sessionStorage.setItem(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(token)});`,
  });

  // 1. Agenda empty state offers "Connect Todoist" -> opens Settings -> Reminders and tasks.
  await page.until(() => document.querySelector('[data-action="open-task-apps-settings"]'));
  await page.click('[data-action="open-task-apps-settings"]');
  await page.until(() => document.querySelector('#todoist-token-input'));

  // 2. Test connection shows first name ONLY ("Ada", not "Lovelace").
  await page.run((tok) => {
    const input = document.getElementById('todoist-token-input');
    input.value = tok;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, FAKE_TOKEN);
  await page.click('[data-action="todoist-test"]');
  await page.until(() => document.querySelector('.task-app-status')?.textContent.includes('Ada'));
  const testText = await page.run(() => document.querySelector('.task-app-status').textContent);
  assert.ok(!testText.includes('Lovelace'), 'test connection must show first name only');

  // 3. Connect saves token and fetches tasks + projects. From the same row under Accounts & calendars, where it also stands.
  await page.click('[data-action="open-section"][data-id="mail"]');
  await page.until(() => document.querySelector('[data-action="open-section"][data-id="mail"]')?.getAttribute('aria-current') === 'page'
    && document.querySelector('#setting-mail\\.accounts') && document.querySelector('#todoist-token-input'));
  await page.run((tok) => {
    const input = document.getElementById('todoist-token-input');
    input.value = tok;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, FAKE_TOKEN);
  await page.click('#todoist-connect-form button[type="submit"]');
  await page.until(() => document.querySelector('[data-action="todoist-disconnect"]'));

  // 4. Agenda shows overdue, today, and upcoming Todoist tasks with title, project, due, Complete, Open in Todoist.
  await page.click('[data-action="nav"][data-section="event"]');
  await page.until(() => document.body.innerText.includes('Collect lifejacket straps'));
  const agendaInfo = await page.run(() => ({
    text: document.querySelector('.cal-agenda, .ag')?.innerText || '',
    openLinks: [...document.querySelectorAll('.task-app-open')].map((a) => a.getAttribute('href')),
    completeButtons: document.querySelectorAll('[data-action="complete-task-app"]').length,
  }));
  assert.ok(agendaInfo.text.includes('Pay harbour dues'), 'overdue task shown in Agenda');
  assert.ok(agendaInfo.text.includes('Collect lifejacket straps'), 'today task shown in Agenda');
  assert.ok(agendaInfo.text.includes('Check mooring lines'), 'next-7-days task shown in Agenda');
  assert.ok(agendaInfo.text.includes('Admin'), 'project name shown');
  assert.ok(agendaInfo.completeButtons >= 3);
  assert.ok(agendaInfo.openLinks.every((href) => href === 'https://app.todoist.com/app/today'));

  // 5. Brief shows due-today and overdue Todoist tasks where own reminders show today.
  await page.click('[data-action="nav"][data-section="today"]');
  await page.until(() => document.querySelector('[aria-labelledby="part-reminders"]')?.textContent.includes('Pay harbour dues'));
  const briefRemText = await page.run(() => document.querySelector('[aria-labelledby="part-reminders"]').innerText);
  assert.ok(briefRemText.includes('Pay harbour dues'));
  assert.ok(!briefRemText.includes('Check mooring lines'), 'Brief shows only today and overdue tasks');

  // 6. Glance Reminders widget shows due-today & overdue Todoist tasks.
  await page.run(() => {
    const btn = document.querySelector('[data-action="open-panel"][data-tab="glance"]');
    if (btn) btn.click();
  });
  await page.until(() => document.querySelector('[data-part="panel"]')?.textContent.includes('Pay harbour dues'));

  // 7. Complete removes row immediately; Complete refusal brings row back with plain error and zero retry.
  await page.click('[data-action="nav"][data-section="event"]');
  await page.until(() => document.querySelector('.cal-agenda [data-action="complete-task-app"][data-id="todoist:t-today"]'));
  await page.click('.cal-agenda [data-action="complete-task-app"][data-id="todoist:t-today"]');
  await page.until(() => !document.querySelector('.cal-agenda [data-action="complete-task-app"][data-id="todoist:t-today"]'));
  await page.until(() => document.querySelector('.toast')?.textContent.includes('Completed'));
  assert.deepEqual(todoist.state.closeCalls, ['t-today']);

  todoist.state.refuseComplete = true;
  await page.click('.cal-agenda [data-action="complete-task-app"][data-id="todoist:t-over"]');
  await page.until(() => document.querySelector('.toast')?.textContent.toLowerCase().includes('slow down')
    && Boolean(document.querySelector('.cal-agenda [data-action="complete-task-app"][data-id="todoist:t-over"]')));
  assert.deepEqual(todoist.state.closeCalls, ['t-today', 't-over'], 'refused complete must never retry');

  // 8a. Add to Todoist from a Reminder card in Agenda.
  await page.run(() => {
    const rem = [...document.querySelectorAll('.cal-row-open, .agenda-entry')].find((el) => el.textContent.includes('Check bilge pump'));
    rem?.click();
  });
  await page.until(() => document.querySelector('.cal-card [data-action="open-task-add"]'));
  await page.click('.cal-card [data-action="open-task-add"]');
  await page.until(() => document.querySelector('#task-add-form'));
  assert.equal(await page.run(() => document.getElementById('task-add-title').value), 'Check bilge pump');
  assert.equal(await page.run(() => document.getElementById('task-add-due').value), '', 'due day stays blank unless person sets it');
  await page.run(() => {
    document.getElementById('task-add-project').value = 'p-admin';
    document.getElementById('task-add-due').value = '2026-12-23';
  });
  await page.click('#task-add-form button[type="submit"]');
  await page.until(() => !document.querySelector('#task-add-form'));
  assert.equal(todoist.state.createCalls.length, 1);
  assert.equal(todoist.state.createCalls[0].content, 'Check bilge pump');
  assert.equal(todoist.state.createCalls[0].project_id, 'p-admin');
  assert.equal(todoist.state.createCalls[0].due_date, '2026-12-23');

  // 8b. Add to Todoist from a Feed item menu.
  await page.click('[data-action="nav"][data-section="feed"]');
  await page.until(() => document.querySelector('[data-action="open-menu"][data-menu="item"]'));
  await page.click('[data-action="open-menu"][data-menu="item"]');
  await page.until(() => [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].some((b) => b.textContent.includes('Add to Todoist')));
  await page.run(() => [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((b) => b.textContent.includes('Add to Todoist')).click());
  await page.until(() => document.querySelector('#task-add-form'));
  assert.equal(await page.run(() => document.getElementById('task-add-title').value), 'Harbour ferry summer timetable');
  assert.ok((await page.run(() => document.getElementById('task-add-note').value)).includes('https://paper.example/ferry-timetable'));
  await page.click('#task-add-form button[type="submit"]');
  await page.until(() => !document.querySelector('#task-add-form'));
  assert.equal(todoist.state.createCalls.length, 2);

  // 8c. Add to Todoist from a Mail item menu.
  await page.click('[data-action="nav"][data-section="mail"]');
  await page.until(() => document.querySelector('.item-card [data-action="select-item"]'));
  await page.run(() => document.querySelector('.item-card [data-action="select-item"]').click());
  await page.until(() => document.querySelector('.detail-col [data-action="open-menu"][data-menu="item"]'));
  await page.run(() => document.querySelector('.detail-col [data-action="open-menu"][data-menu="item"]').click());
  await page.until(() => [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].some((b) => b.textContent.includes('Add to Todoist')));
  await page.run(() => [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((b) => b.textContent.includes('Add to Todoist')).click());
  await page.until(() => document.querySelector('#task-add-form'));
  assert.equal(await page.run(() => document.getElementById('task-add-title').value), 'Slipway slot confirmation');
  await page.click('#task-add-form button[type="submit"]');
  await page.until(() => !document.querySelector('#task-add-form'));
  assert.equal(todoist.state.createCalls.length, 3);

  // 9. Disconnect removes token and clears cached tasks.
  await page.run(() => { location.href = `${location.origin}/settings#integrations.taskApps`; });
  await page.until(() => document.querySelector('[data-action="todoist-disconnect"]'));
  await page.click('[data-action="todoist-disconnect"]');
  // Removing asks first (settings/removeDialog.js).
  await page.until(() => document.querySelector('.remove-dialog [type="submit"]'));
  await page.click('.remove-dialog [type="submit"]');
  await page.until(() => document.querySelector('#todoist-token-input'));
  await page.click('[data-action="nav"][data-section="event"]');
  await page.until(() => !document.body.innerText.includes('Pay harbour dues'));
});
