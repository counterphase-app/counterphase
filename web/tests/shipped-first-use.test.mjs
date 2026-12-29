/** First use of the real CLI and its default modules, with no mail or models outside the fixture. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import tls from 'node:tls';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { ARTICLE, EPISODE, FEEDS, MAIL, PARCEL, REPLY } from './fixtures/shipped-first-use-standins.mjs';
import { letter } from './mail-page-helpers.mjs';
import { PASSWORD, startImap, USER } from './mail-server.mjs';

const STANDINS = fileURLToPath(new URL('./fixtures/shipped-first-use-standins.mjs', import.meta.url));
const CLI = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));
const SESSION_KEY = 'counterphase.web.server.token.v1';
const PERSON = 'Nadia Alder <nadia@hall.example>';
const CONVERSATION = '<fixture-hall@mail.example>';

async function launch(cleanup, root, cert, port = 0) {
  const child = spawn(process.execPath, ['--import', STANDINS, CLI, 'serve', '--no-open', `--port=${port}`], {
    env: {
      PATH: path.dirname(process.execPath), HOME: root, TMPDIR: root,
      COUNTERPHASE_DATA_DIR: path.join(root, 'data'), COUNTERPHASE_FIRST_USE_STANDINS: '1',
      NODE_EXTRA_CA_CERTS: cert,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.resume();
  const closed = once(child, 'close');
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.kill('SIGTERM');
    try { await closed; } finally { clearTimeout(timeout); }
  };
  cleanup.defer(stop);
  let output = '';
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    output += chunk;
    const found = /It works once: (https?:\/\/[^\s]+)\r?\n/.exec(output);
    if (found) return { url: found[1], stop };
    if (output.length > 32_768) break;
  }
  throw new Error('The CLI did not open the synthetic profile.');
}

async function hasText(page, selector, text, timeout = 40_000) {
  const end = Date.now() + timeout;
  do {
    if (await page.run((selector, text) => [...document.querySelectorAll(selector)].some(node =>
      node.getClientRects().length && node.textContent.includes(text)), selector, text)) return true;
    await wait(125);
  } while (Date.now() < end);
  return false;
}

test('a shipped server fills the first Brief, Tracking, Feed and incoming reply in one tab', { skip: NO_BROWSER, timeout: 145_000 }, async t => {
  await using cleanup = new AsyncDisposableStack();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-shipped-first-use-'));
  cleanup.defer(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const cert = path.join(root, 'imap.crt');
  const key = path.join(root, 'imap.key');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert, '-days', '1'], { stdio: 'ignore' });
  const tlsOptions = { key: await fs.readFile(key), cert: await fs.readFile(cert) };
  const box = await startImap(null, {
    createServer: accept => tls.createServer(tlsOptions, accept),
    folders: { Archive: { mark: '\\Archive' }, Sent: { mark: '\\Sent' } },
    messages: [
      letter({ from: PERSON, subject: MAIL, headers: { 'Message-ID': CONVERSATION }, ago: 0.2,
        text: 'The hall is available on Friday. Can you confirm the hall booking before Friday?' }, 0),
      letter({ from: 'Post Office <parcel@post-office.example>', subject: PARCEL, ago: 0.1,
        text: 'Your parcel is ready to collect today from Harbour Post Office. Your collection code is 3182. Please collect by Friday. Tracking number: CP123456789GB.' }, 1),
    ],
  });
  cleanup.defer(() => box.stop());
  const original = await launch(cleanup, root, cert);
  const { origin, hash, port } = new URL(original.url);
  const session = await fetch(origin + '/api/session', {
    method: 'POST', headers: { Origin: origin, 'X-Counterphase-Launch': hash.slice('#cap='.length) },
  });
  assert.equal(session.status, 200, 'the empty CLI profile accepts its one-time session');
  const { token } = await session.json();
  const request = async (route, json) => {
    const response = await fetch(`${origin}/api/${route}`, {
      method: json === undefined ? 'GET' : 'POST',
      headers: { Origin: origin, 'X-Counterphase-Token': token, ...(json === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
    if (!response.ok) throw new Error(`${route} returned ${response.status}`);
    return response.json();
  };
  const { sources } = await request('start/import', { text: `<opml version="2.0"><body>${FEEDS.map((url, index) => `<outline text="Fixture ${['news', 'podcast', 'quiet'][index]}" xmlUrl="${url}"/>`).join('')}</body></opml>` });
  assert.equal(sources.length, FEEDS.length, 'setup offers all three feeds, including the quiet subscription');
  await request('start/save', { added: FEEDS });
  // Walk the two Setup screens in one browser document, from Screen 1 through Screen 2 to the Feed and incoming reply.
  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  cleanup.defer(() => browser.close());
  const page = await browser.page(origin, { before: `if (location.origin === ${JSON.stringify(origin)}) sessionStorage.setItem(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(token)});` });
  const timeOrigin = await page.run(() => performance.timeOrigin);
  // Screen 1: Welcome + recommended agent ("fixture-model") -> continue to Screen 2.
  await page.until(() => document.querySelector('.start[data-stage="welcome"] [data-action="start-use-setup"]:not(:disabled)'));
  await page.click('[data-action="start-use-setup"]');
  await page.until(() => document.querySelector('.start[data-stage="sources"] .start-arriving')?.textContent.includes('Fixture news'));
  // Connect the invented mailbox (and share with agent) while on Screen 2.
  const { accounts } = await request('mail/accounts', {
    type: 'mail', ai: 'agent', address: USER, password: PASSWORD, host: '127.0.0.1', port: box.port, label: 'Fixture Hall',
  });
  assert.equal(accounts.length, 1, 'setup connects its invented mailbox');
  await request('choices/account', { account: accounts[0].id, ai: 'agent' });
  await page.until(() => !document.querySelector('.start [data-action="start-open-feed"]')?.disabled);
  // Under Setup the app is hidden, not merely covered: no control there can be pressed and do nothing.
  const underSetup = await page.run(() => [...document.querySelectorAll('[data-action], a[href], button')]
    .filter(node => !node.closest('.start') && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')
    .map(node => node.dataset.action || node.textContent.trim()));
  assert.deepEqual(underSetup, [], 'nothing under Setup can be seen or pressed');
  await page.click('[data-action="start-open-feed"]');
  await page.until(() => !document.querySelector('.start') && document.querySelector('[data-action="nav"][data-section="feed"][aria-current="page"]'));
  const goTo = async section => {
    const selector = `[data-action="nav"][data-section="${section}"]`;
    const visible = await page.run(selector => [...document.querySelectorAll(selector)].some(node => node.getClientRects().length), selector);
    if (!visible) return false;
    await page.click(selector);
    await page.until(selector => Boolean(document.querySelector(`${selector}[aria-current="page"]`)), selector);
    return true;
  };
  assert.ok(await goTo('today'), 'setup opens the Brief in the same tab');
  // The lead tells the article, so Worth opening gives its row to the next story of the Feed (a19f10c0).
  const checks = new Map(await Promise.all([
    ['Brief lead tells the article', '.bl .bl-text', ARTICLE],
    ['Brief Waiting for you', '[aria-labelledby="part-needs"]', MAIL],
    ['Brief Worth opening', '[aria-labelledby="part-picks"]', 'The coastal boardwalk reopens'],
    ['Brief Listen & watch', '[aria-labelledby="part-media"]', EPISODE],
    ['Brief Tracking', '[aria-labelledby="part-tracking"]', PARCEL],
  ].map(async ([name, selector, text]) => [name, await hasText(page, selector, text)])));
  checks.set('Worth opening does not tell the article again', await page.run(
    title => !document.querySelector('[aria-labelledby="part-picks"]')?.textContent.includes(title), ARTICLE));

  const clickedTracking = await page.run(() => {
    const button = [...document.querySelectorAll('[data-action="tracking-open-panel"]')].find(node => node.getClientRects().length);
    if (!button) return false;
    button.click();
    return true;
  });
  checks.set('Tracking side panel has the parcel', clickedTracking && await hasText(page, '[data-tracking-panel]', PARCEL, 4000));

  const openedFeed = await goTo('feed');
  checks.set('the Feed fills after setup', openedFeed && await hasText(page, '.priority-list, main', ARTICLE, 6000));

  const openedMail = await goTo('mail');
  box.messages.push(letter({
    from: PERSON, subject: `Re: ${REPLY}`, headers: { 'In-Reply-To': CONVERSATION, References: CONVERSATION },
    ago: 0, text: 'The caretaker changed the time. Can you confirm the hall booking for Friday at 4 pm?',
  }, 2));
  checks.set('the live reply reaches Needs a reply', openedMail
    && await hasText(page, '[data-group="matters"][aria-label="Needs a reply"]', REPLY, 45_000));
  assert.equal(await page.run(() => performance.timeOrigin), timeOrigin, 'the browser has kept the same document');
  if (!checks.get('the live reply reaches Needs a reply')) {
    const { items } = await request('items');
    const reply = items?.find(({ kind, title }) => kind === 'mail' && title.includes(REPLY));
    t.diagnostic(reply ? `Reply server classification — ${reply.mail?.group || 'no group'} / ${reply.mail?.lane || 'no lane'}` : 'Reply has not reached the server snapshot');
  }
  for (const [label, ok] of checks) t.diagnostic(`${label} — ${ok ? 'passed' : 'failed'}`);
  assert.deepEqual([...checks].filter(([, ok]) => !ok).map(([label]) => label), []);

  // Hold a provisional Feed order while synthetic sorting progresses on this same shipped server.
  const sortingPage = await browser.page(origin + '/feed', { before: `
    sessionStorage.setItem(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(token)});
    window.testSort = 'working';
    const read = window.fetch;
    window.fetch = async (input, options) => {
      if (new URL(input, location.origin).pathname !== '/api/items') return read(input, options);
      const headers = new Headers(options?.headers);
      for (const key of [...headers.keys()]) if (/revision/i.test(key)) headers.delete(key);
      const response = await read('/api/items', { ...options, headers });
      if (!response.ok) return response;
      const snapshot = await response.json();
      const sorted = window.testSort === 'done';
      const items = snapshot.items.filter(item => ['reading', 'podcast', 'video', 'social'].includes(item.kind));
      for (const [rank, item] of items.entries()) {
        Object.assign(item, {
          sortState: sorted ? 'model' : 'provisional',
          feedPlace: { place: sorted ? 'pick' : 'waiting', rank },
        });
      }
      snapshot.revision += '~' + window.testSort;
      snapshot.modules.ai.sortingJobs.feed = {
        state: window.testSort, sorted: sorted ? items.length + 1 : 0, total: items.length + 1,
        pending: sorted ? 0 : items.length + 1, ...(sorted ? { finishedAt: Date.now() } : {}),
      };
      return new Response(JSON.stringify(snapshot), { headers: { 'Content-Type': 'application/json' } });
    };
  ` });
  await sortingPage.until(() => document.querySelector('.priority-unsorted [data-action="select-item"]'));
  const rows = () => sortingPage.run(() => [...document.querySelectorAll('.priority-unsorted [data-action="select-item"]')].map(one => one.dataset.id));
  const held = await rows();
  await sortingPage.click('.priority-unsorted [data-action="select-item"]');
  await sortingPage.run(() => {
    window.testSort = 'done';
    window.dispatchEvent(new Event('online'));
  });
  await sortingPage.until(() => document.querySelector('[data-action="sorting-update-list"]'));
  assert.deepEqual(await rows(), held, 'the previous rows stay in the same order');
  assert.match(await sortingPage.run(() => document.querySelector('.priority-unsorted h2').textContent), /^\d+ sorted, waiting for Update list$/);
  assert.ok(await sortingPage.run(() => !document.querySelector('[data-sorting-line] .sst-bar')));
  await sortingPage.click('[data-action="sorting-update-list"]');
  await sortingPage.until(() => !document.querySelector('.priority-unsorted'));
  const completedCount = await sortingPage.until(() => document.querySelector('[data-sorting-line]')?.textContent.match(/Feed sorted · ([\d,]+) items/)?.[1]);
  await sortingPage.click('[data-menu="feedSources"]');
  const allSources = await sortingPage.until(() => document.querySelector('[data-sf-kind="all"] em')?.textContent.trim());
  assert.equal(completedCount, allSources, 'completed Feed and All sources count the same list');
  const subscriptions = await sortingPage.run(() => [...document.querySelectorAll('[data-sf-kind="source"]')].map(row => [
    row.querySelector('.opt-lb').textContent, row.querySelector('em').textContent,
  ]));
  assert.deepEqual(subscriptions, [['Fixture news', '4'], ['Fixture podcast', '4'], ['Fixture quiet', '0']],
    'all configured subscriptions are represented exactly once, even one with no items');
  await sortingPage.close();

  const firstBriefPage = await browser.page(origin, { before: `
    sessionStorage.setItem(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(token)});
    const read = window.fetch;
    window.fetch = async (input, options) => {
      if (new URL(input, location.origin).pathname !== '/api/items') return read(input, options);
      const headers = new Headers(options?.headers);
      for (const key of [...headers.keys()]) if (/revision/i.test(key)) headers.delete(key);
      const response = await read('/api/items', { ...options, headers });
      if (!response.ok) return response;
      const snapshot = await response.json();
      snapshot.modules.brief.edition = { firstRun: { state: 'waiting', sorted: 45, total: 708 } };
      snapshot.modules.ai.sortingJobs.feed = { state: 'working', sorted: 46, total: 852, pending: 806 };
      return new Response(JSON.stringify(snapshot), { headers: { 'Content-Type': 'application/json' } });
    };
  ` });
  await firstBriefPage.click('.hd [data-action="nav"][data-section="today"]');
  const firstBrief = await firstBriefPage.until(() => document.querySelector('[data-first-run="waiting"] p')?.textContent);
  assert.match(firstBrief, /45 of 708 items from the last 48 hours sorted/);
  await firstBriefPage.close();

  await original.stop();
  const restarted = await launch(cleanup, root, cert, Number(port));
  assert.equal(new URL(restarted.url).origin, origin);
  const restartResult = await page.run(async () => {
    // Exercise a settings request rather than waiting for the list's regular refresh.
    const access = new Promise(resolve => {
      const fetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await fetch(...args);
        if (response.status === 403) resolve(performance.now());
        return response;
      };
    });
    const action = document.createElement('button');
    action.dataset.action = 'open-mail';
    document.querySelector('#app').append(action);
    action.click();
    action.remove();
    const deniedAt = await Promise.race([access, new Promise(resolve => setTimeout(() => resolve(0), 3000))]);
    if (!deniedAt) return { denied: false };
    const until = deniedAt + 1500;
    let banner;
    while (performance.now() < until) {
      banner = document.querySelector('.page-banner [role="alert"]');
      if (banner?.textContent.includes('Open Counterphase again:')) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return {
      denied: true, message: banner?.textContent.trim(),
      retries: document.querySelectorAll('.page-banner [data-action="server-refresh"], [data-action="mail-reload"]').length,
    };
  });
  assert.deepEqual(restartResult, {
    // The command is the one for the way this copy was started (1607b81c): this data folder and this CLI.
    denied: true, message: `This page no longer has access and needs a new link. Open Counterphase again: say 'Open Counterphase' to your agent, or run: COUNTERPHASE_DATA_DIR="${path.join(root, 'data')}" node "${CLI}" open`,
    retries: 0,
  }, 'the first denied settings request shows only the reopen instruction');
});

test('shipped Setup and Settings can each connect another mailbox', { skip: NO_BROWSER, timeout: 90_000 }, async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-shipped-first-use-'));
  cleanup.defer(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const cert = path.join(root, 'imap.crt');
  const key = path.join(root, 'imap.key');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert, '-days', '1'], { stdio: 'ignore' });
  const tlsOptions = { key: await fs.readFile(key), cert: await fs.readFile(cert) };
  const box = await startImap(null, { createServer: accept => tls.createServer(tlsOptions, accept) });
  cleanup.defer(() => box.stop());
  const secondBox = await startImap(null, { createServer: accept => tls.createServer(tlsOptions, accept) });
  cleanup.defer(() => secondBox.stop());
  const settingsBox = await startImap(null, { createServer: accept => tls.createServer(tlsOptions, accept) });
  cleanup.defer(() => settingsBox.stop());
  const { origin, hash } = new URL((await launch(cleanup, root, cert)).url);
  const session = await fetch(origin + '/api/session', {
    method: 'POST', headers: { Origin: origin, 'X-Counterphase-Launch': hash.slice('#cap='.length) },
  });
  assert.equal(session.status, 200, 'the empty CLI profile accepts its one-time session');
  const { token } = await session.json();
  const request = async (route, json) => {
    const response = await fetch(`${origin}/api/${route}`, {
      method: json === undefined ? 'GET' : 'POST',
      headers: { Origin: origin, 'X-Counterphase-Token': token, ...(json === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
    if (!response.ok) throw new Error(`${route} returned ${response.status}`);
    return response.json();
  };
  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  cleanup.defer(() => browser.close());
  const page = await browser.page(origin, { before: `if (location.origin === ${JSON.stringify(origin)}) sessionStorage.setItem(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(token)});` });
  // Walk Screen 1 -> Screen 2, then open Another mail account directly from Section 1's provider card.
  await page.until(() => document.querySelector('.start[data-stage="welcome"] [data-action="start-use-setup"]'));
  await page.click('[data-action="start-use-setup"]');
  await page.until(() => document.querySelector('.start[data-stage="sources"] [data-action="start-page"][data-id="mail-other"]'));
  await page.click('[data-action="start-page"][data-id="mail-other"]');
  await page.click('[data-action="connect-account"]');
  await page.until(() => document.querySelector('dialog[open] [data-step="sign-in"]'));
  const fill = (address, port) => page.run(({ address, user, password, port }) => {
    const form = document.querySelector('dialog[open] [data-step="sign-in"]');
    for (const [name, value] of Object.entries({ address, user, password, host: '127.0.0.1', port })) {
      form.elements[name].value = value;
      form.elements[name].dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, { address, user: USER, password: PASSWORD, port: String(port) });
  await fill(USER, box.port);
  const agenda = 'dialog[open] input[type="checkbox"][name="part"][value="calendar"]';
  const stepAgenda = '.start [data-action="start-part"][data-id="calendar"]';
  const calendarField = 'dialog[open] [name="calendarServer"]';
  const calendarState = () => page.run(selector => {
    const input = document.querySelector(selector);
    return input && { visible: input.checkVisibility(), required: input.required, value: input.value };
  }, calendarField);
  assert.equal(await page.run(selector => document.querySelector(selector)?.getAttribute('aria-pressed'), stepAgenda), 'false', 'Another mail account starts with Agenda off');
  assert.equal(await page.run(selector => document.querySelector(selector), agenda), null, 'Setup has one Agenda control');
  await page.click(stepAgenda);
  assert.deepEqual(await calendarState(), { visible: true, required: true, value: '' }, 'the Agenda switch above the form turns the Calendar field on');
  await page.run(selector => { document.querySelector(selector).value = 'calendar.example.org'; }, calendarField);
  await page.click(stepAgenda);
  assert.deepEqual(await calendarState(), { visible: false, required: false, value: 'calendar.example.org' }, 'the same switch turns validation off without losing the server');
  await page.click(stepAgenda);
  assert.deepEqual(await calendarState(), { visible: true, required: true, value: 'calendar.example.org' }, 'turning Agenda back on restores its server');
  await page.click(stepAgenda);
  assert.ok(await page.run(address => {
    const form = document.querySelector('dialog[open] [data-step="sign-in"]');
    return form.elements.address.value === address && Boolean(form.elements.password.value) && form.checkValidity();
  }, USER), 'Mail can continue with the typed sign-in while Agenda is off');
  await page.click('dialog[open] [data-step="sign-in"] [type="submit"]');
  await page.until(() => document.querySelector('dialog[open] [data-step="choose"]'));
  await page.click('dialog[open] [data-step="choose"] [type="submit"]');
  await page.until(() => document.querySelector('dialog[open] [data-step="connected"]'));
  const addDuringSetup = 'dialog[open] [data-step="connected"] [data-mail="add"]:not([data-part])';
  assert.ok(await hasText(page, addDuringSetup, 'Add another account'), 'Setup offers a visible way to add another account before Feed');
  await page.click(addDuringSetup);
  await page.until(() => document.querySelector('dialog[open] [data-step="sign-in"]'));
  await fill('second@example.org', secondBox.port);
  assert.equal(await page.run(selector => document.querySelector(selector)?.getAttribute('aria-pressed'), stepAgenda), 'false', 'the second account also starts with Agenda off');
  assert.deepEqual(await calendarState(), { visible: false, required: false, value: '' });
  await page.click('dialog[open] [data-step="sign-in"] [type="submit"]');
  await page.until(() => document.querySelector('dialog[open] [data-step="choose"]'));
  await page.click('dialog[open] [data-step="choose"] [type="submit"]');
  await page.until(() => document.querySelectorAll('dialog[open] .mail-connected li').length === 2);
  const { accounts } = await request('mail/accounts');
  assert.equal(accounts.filter(({ type }) => type === 'mail').length, 2, 'Setup connects another mailbox before leaving the dialog');
  // Test 8 run 5: the same mailbox once ended up connected twice. Adding it again shows the one already there.
  await page.click(addDuringSetup);
  await page.until(() => document.querySelector('dialog[open] [data-step="sign-in"]'));
  await fill('second@example.org', secondBox.port);
  await page.click('dialog[open] [data-step="sign-in"] [type="submit"]');
  await page.until(() => document.querySelector('dialog[open] [data-step="choose"]'));
  await page.click('dialog[open] [data-step="choose"] [type="submit"]');
  await page.until(() => document.querySelector('dialog[open] [data-step="connected"]'));
  assert.equal(await page.run(() => document.querySelector('dialog[open] [data-step="connected"] h3').textContent), 'example.org is connected already');
  assert.equal(await page.run(() => document.querySelectorAll('dialog[open] .mail-connected li').length), 2, 'still two accounts on screen');
  assert.equal((await request('mail/accounts')).accounts.filter(({ type }) => type === 'mail').length, 2, 'and two on the server');
  await page.click('dialog[open] [data-mail="continue"]');
  assert.ok(await hasText(page, '#start-title', 'Connect what matters to you'));
  // Connected accounts appear on the provider card and enable Open my Feed on Screen 2.
  await page.until(() => !document.querySelector('[data-action="start-open-feed"]')?.disabled);
  await page.click('[data-action="start-open-feed"]');
  await page.until(() => !document.querySelector('.start') && document.querySelector('[data-action="nav"][data-section="feed"][aria-current="page"]'));
  await page.goTo(origin + '/settings');
  await page.click('[data-action="open-section"][data-id="mail"]');

  await page.click('[id="control-mail.accounts"]');
  const addInSettings = 'dialog[open] [data-mail="add"]';
  assert.ok(await hasText(page, addInSettings, 'Connect an account'));
  await page.click(addInSettings);
  await page.until(() => document.querySelector('dialog[open] [data-step="sign-in"]'));
  const mail = 'dialog[open] input[type="checkbox"][name="part"][value="mail"]';
  const defaults = await page.run((mail, calendar) => ({
    mail: document.querySelector(mail)?.checked,
    calendar: document.querySelector(calendar)?.checked,
  }), mail, agenda);
  assert.deepEqual(defaults, { mail: true, calendar: false }, 'Settings defaults to Mail when adding another mailbox');
  await fill('third@example.org', settingsBox.port);
  assert.equal(await page.run(selector => document.querySelector(selector)?.disabled, calendarField), true);
  await page.click('dialog[open] [data-step="sign-in"] [type="submit"]');
  await page.until(() => document.querySelector('dialog[open] [data-step="choose"]'));
  await page.click('dialog[open] [data-step="choose"] [type="submit"]');
  await page.until(() => document.querySelectorAll('dialog[open] .mail-account').length === 3);
  const { accounts: afterSettings } = await request('mail/accounts');
  assert.equal(afterSettings.filter(({ type }) => type === 'mail').length, 3, 'Settings connects the new mailbox without changing its default parts');
});
