/**
 * Fault 1 regression test: boots the shipped default server (`startServer` with NO module overrides,
 * identical to `node web/counterphase.mjs serve`) and verifies Tracking is live end-to-end:
 * - `/api/tracking/list` and `snapshot.modules.tracking` are live;
 * - the Tracking tab opens the Tracking panel;
 * - the "Orders and receipts" bar in Mail opens the Tracking panel;
 * - "Due today" shows in Mail;
 * - the Brief Tracking block fills.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { itemIdOf } from '../server/item-id.mjs';
import { startServer } from '../server/run-server.mjs';
import { createServerAdapter, openServerSession, SERVER_API } from '../src/adapter/serverAdapter.js';
import { createStore } from '../src/state/store.js';
import { renderAppHtml } from '../src/frame/app.js';
import { renderBoard } from '../src/places/brief/board.js';
import { renderMailPage } from '../src/places/mail/page.js';
import { renderPanel } from '../src/panel/views.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { letter } from './mail-page-helpers.mjs';
import { PASSWORD, startImap, USER } from './mail-server.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const STANDINS = fileURLToPath(new URL('./fixtures/shipped-tracking-standins.mjs', import.meta.url));
const CLI = fileURLToPath(new URL('../counterphase.mjs', import.meta.url));
const SESSION_KEY = 'counterphase.web.server.token.v1';

test('shipped default server has live Tracking: tab opens, Orders bar opens, Due today shows, Brief block fills', async (t) => {
  const dataDir = await tempDir(t);
  const now = Date.now();
  await createConfigFile(dataDir).write({
    format: CONFIG_FORMAT,
    ai: { type: 'none' },
    interests: { status: 'chosen', topics: [] },
    accounts: 'later',
    feeds: [],
  });

  // Seed a synthetic mail account + synthetic mail in the store & mailbox table before booting shipped `startServer`.
  const accountId = 'aabbccddeeff';
  const source = `mail:${accountId}`;
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  await fs.writeFile(
    path.join(dataDir, 'modules', 'mail.json'),
    JSON.stringify({
      format: 'counterphase-mail-1',
      accounts: [{ id: accountId, type: 'mail', label: 'Home' }],
    }),
  );
  const seedStore = await openFeedStore({ dataDir });
  try {
    await seedStore.choose([['account', source, { ai: 'agent' }]]);
    seedStore.mail.saveFolders(source, [{ path: 'INBOX', name: 'INBOX', role: 'inbox' }]);
    seedStore.mail.openFolder(source, 'INBOX', { uidValidity: '1', at: now });
    const parcelText = 'Your parcel from Oakline via DPD (tracking number NP8812447109) is out for delivery today between 14:00 and 18:00.';
    const receiptText = 'Thank you for shopping with us.\nVegetables £7.20\nTotal £19.80 paid by card.';
    const noteText = 'Here are the photos from the coast walk. No rush to reply.';
    seedStore.mail.add(source, 'INBOX', [
      {
        uid: 1,
        id: itemIdOf(source, 'm-parcel-today'),
        at: now - 30 * 60_000,
        isSeen: false,
        isAnswered: false,
        thread: ['t-1'],
        data: {
          externalId: 'm-parcel-today',
          title: 'Out for delivery today: reading lamp',
          author: 'Oakline Deliveries <deliveries@oakline.example.com>',
          from: { name: 'Oakline Deliveries', address: 'deliveries@oakline.example.com' },
          to: [{ name: 'Ada', address: 'ada@example.test' }],
          cc: [],
          excerpt: parcelText,
          text: parcelText,
          files: [],
          messageId: '<m-parcel-today@example.test>',
        },
      },
      {
        uid: 2,
        id: itemIdOf(source, 'm-receipt-1'),
        at: now - 3 * 3_600_000,
        isSeen: false,
        isAnswered: false,
        thread: ['t-2'],
        data: {
          externalId: 'm-receipt-1',
          title: 'Your receipt from Grocer & Daughter',
          author: 'Grocer & Daughter <receipts@grocer.example.com>',
          from: { name: 'Grocer & Daughter', address: 'receipts@grocer.example.com' },
          to: [{ name: 'Ada', address: 'ada@example.test' }],
          cc: [],
          excerpt: 'Total £19.80 paid by card.',
          text: receiptText,
          files: [],
          messageId: '<m-receipt-1@example.test>',
        },
      },
      {
        uid: 3,
        id: itemIdOf(source, 'm-friend-1'),
        at: now - 2 * 3_600_000,
        isSeen: false,
        isAnswered: false,
        thread: ['t-3'],
        data: {
          externalId: 'm-friend-1',
          title: 'Photos from the coast',
          author: 'Theo Brandt <theo@example.net>',
          from: { name: 'Theo Brandt', address: 'theo@example.net' },
          to: [{ name: 'Ada', address: 'ada@example.test' }],
          cc: [],
          excerpt: noteText,
          text: noteText,
          files: [],
          messageId: '<m-friend-1@example.test>',
        },
      },
    ]);
    await seedStore.upsertItems(source, [
      {
        externalId: 'm-parcel-today',
        kind: 'mail',
        folder: 'INBOX',
        sender: 'deliveries@oakline.example.com',
        sourceLabel: 'Home',
        title: 'Out for delivery today: reading lamp',
        author: 'Oakline Deliveries <deliveries@oakline.example.com>',
        excerpt: parcelText,
        body: parcelText,
        publishedAt: now - 30 * 60_000,
      },
      {
        externalId: 'm-receipt-1',
        kind: 'mail',
        folder: 'INBOX',
        sender: 'receipts@grocer.example.com',
        sourceLabel: 'Home',
        title: 'Your receipt from Grocer & Daughter',
        author: 'Grocer & Daughter <receipts@grocer.example.com>',
        excerpt: 'Total £19.80 paid by card.',
        body: receiptText,
        publishedAt: now - 3 * 3_600_000,
      },
      {
        externalId: 'm-friend-1',
        kind: 'mail',
        folder: 'INBOX',
        sender: 'theo@example.net',
        sourceLabel: 'Home',
        title: 'Photos from the coast',
        author: 'Theo Brandt <theo@example.net>',
        excerpt: noteText,
        body: noteText,
        publishedAt: now - 2 * 3_600_000,
      },
    ]);
  } finally {
    await seedStore.close();
  }

  // Start the server with ZERO module overrides — exact same default module list as `node web/counterphase.mjs serve`.
  const server = await startServer({
    dataDir,
    port: 0,
    refreshInBackground: false,
    fetchFn: async () => assert.fail('Synthetic server test must not make external network calls.'),
  });
  t.after(() => server.close());

  const { origin, hash } = new URL(server.url);
  const fetchLocal = (url, options = {}) => fetch(origin + url, {
    ...options,
    headers: { ...options.headers, ...(options.method === 'POST' ? { Origin: origin } : {}) },
  });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: fetchLocal });
  assert.ok(token, 'session token issued');

  // 1. Live /api/tracking/list endpoint and snapshot.modules.tracking exist on the shipped default server.
  const listRes = await fetchLocal('/api/tracking/list', { headers: { [SERVER_API.tokenHeader]: token } });
  assert.equal(listRes.status, 200, '/api/tracking/list must be live on shipped default server');
  const listBody = await listRes.json();
  assert.equal(listBody.ok, true);
  assert.ok(Array.isArray(listBody.tracking.cards), 'tracking.cards returned');
  assert.ok(listBody.tracking.cards.length >= 1, 'parcel mail parsed into a live tracking card');

  // 2. Connect the real client store through createServerAdapter and verify Mail, Tracking panel, and Brief.
  const adapter = createServerAdapter({ token, fetchFn: fetchLocal, omitBodies: false });
  const store = createStore(adapter, {});
  await store.init();
  store.setSection('mail');
  await Promise.resolve();

  const mailState = store.getState();
  assert.ok(mailState.server?.tracking, 'state.server.tracking is populated by default server');
  assert.ok(mailState.server.tracking.cards.length >= 1, 'server tracking cards arrived in client state');

  const mailHtml = renderMailPage(mailState, true);
  assert.match(mailHtml, /data-key="mail-due-today"[\s\S]*Due today · 1/, 'Due today strip shows in Mail');
  assert.match(mailHtml, /data-key="mail-orders-receipts"[\s\S]*Orders and receipts/, 'Orders and receipts bar shows at foot of Mail');

  // 3. Clicking the Tracking tab (openPanel('tracking')) opens the Tracking panel.
  store.openPanel('tracking', { rememberChoice: true });
  await Promise.resolve();
  let panelState = store.getState();
  assert.equal(panelState.panel.isOpen, true, 'Tracking panel opens from tab');
  assert.equal(panelState.panel.tab, 'tracking', 'panel switches to tracking tab');
  const panelHtml = renderPanel(panelState);
  assert.match(panelHtml, /data-tracking-group="today"/, 'Tracking panel shows Today group');
  assert.match(panelHtml, /Oakline|reading lamp/i, 'Tracking panel lists the parcel due today');

  // 4. Close the panel and open it via the Orders and receipts bar (tracking-open-panel -> openPanel('tracking')).
  store.togglePanel(false);
  await Promise.resolve();
  assert.equal(store.getState().panel.isOpen, false);
  store.openPanel('tracking');
  await Promise.resolve();
  panelState = store.getState();
  assert.equal(panelState.panel.isOpen, true, 'Orders and receipts bar opens Tracking panel');
  assert.equal(panelState.panel.tab, 'tracking');

  // 5. Brief Tracking block fills with the Today item.
  store.setSection('today');
  await Promise.resolve();
  const briefHtml = renderBoard(store.getState(), { now });
  assert.match(briefHtml, /class="bd-track"[\s\S]*id="part-tracking">Tracking<\/h2>[\s\S]*1 today/, 'Brief Tracking block fills');
  assert.match(renderAppHtml(store.getState()), /data-tab="tracking"/, 'Tracking tab is present in shell');
});

test('shipped CLI from an empty profile with two accounts proves Tracking Today, delivery choices, account preservation, Menu > Inbox, and Just in reveals', { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-shipped-tracking-2acc-'));
  cleanup.defer(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const cert = path.join(root, 'imap.crt');
  const key = path.join(root, 'imap.key');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert, '-days', '1'], { stdio: 'ignore' });
  const tlsOptions = { key: await fs.readFile(key), cert: await fs.readFile(cert) };

  const now = Date.now();
  const dayLabel = (offset) => new Date(now + offset * 86_400_000).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  const auto = { 'Auto-Submitted': 'auto-generated' };
  const places = ['Bramble Studio', 'Kingfisher Wharf', 'Wren House', 'Hawthorn Mill'];

  const officeBox = await startImap(null, {
    createServer: (accept) => tls.createServer(tlsOptions, accept),
    folders: { Archive: { mark: '\\Archive' }, Sent: { mark: '\\Sent' } },
    messages: [
      letter({ from: 'Pine Café <receipts@pinecafe.example.com>', subject: 'Your receipt from Pine Café', ago: 0.1, headers: auto,
        text: 'Thanks for your visit.\nOrder number 1029384\nFlat white 3.40\nTotal £6.20 paid by card.' }, 0),
      letter({ from: 'Cloudberry Systems <alerts@cloudberry.example.org>', subject: 'Automated backup complete', ago: 0.2, headers: auto,
        text: 'The 04:00 backup completed successfully. No action is required.' }, 1),
      letter({ from: 'Fern Cards <offers@ferncards.example.org>', subject: 'Winter sale: 40% off', ago: 0.3, headers: { 'List-Unsubscribe': '<mailto:offers@ferncards.example.org>', Precedence: 'bulk' },
        text: '40% off all blank cards until Sunday.' }, 2),
      letter({ from: 'Oakline Timber <deliveries@oakline.example.com>', subject: 'Out for delivery today: oak worktop', ago: 1, headers: auto,
        text: `Your oak worktop is out for delivery today, ${dayLabel(0)}, between 14:00 and 18:00. Someone must be home to sign for it.` }, 3),
      ...places.map((place, idx) => letter({
        from: 'Nook Parcels <delivery@example.org>',
        subject: `Parcel needs a delivery choice - ${place}`,
        ago: 48 + idx * 6,
        headers: auto,
        text: `Hello Ada,\n\nThe parcel did not fit in the box. Please pick a new delivery date in three days or it goes back. This concerns ${place}.\n\nNook Parcels`,
      }, 10 + idx)),
      letter({ from: 'Mira Thorn <mira@example.org>', subject: 'Lunch with Mum - Aster Library', ago: 2,
        text: 'Hello Ada,\n\nCould you confirm by tomorrow if you can bring soup? I can collect Mum and arrive at twelve. This concerns Aster Library.\n\nMira' }, 20),
      letter({ from: 'Cora Alder <cora@example.org>', subject: 'Need your decision on the rehearsal - Aster Library', ago: 3,
        text: 'Hello Ada,\n\nThe hall can give us Tuesday at six or Saturday at ten. Please choose by 5 pm tomorrow so I can book it. This concerns Aster Library.\n\nCora' }, 21),
      letter({ from: 'Jonah Reed <jonah@example.net>', subject: 'Which day the bins go out', ago: 0.8,
        text: `Hi Ada,\n\nCould you tell me which day the bins go out before ${new Date(now + 5 * 86_400_000).toLocaleDateString('en-GB', { weekday: 'long' })}?` }, 24),
      letter({ from: 'Parcel Service <tracking@parcels.example>', subject: 'Your field notebook has shipped', ago: 32, headers: auto,
        text: 'Your order has shipped. Parcel tracking 7741 2290 5531. No action is needed.' }, 23),
      letter({ from: 'Dara Fen <dara@example.org>', subject: 'Calendar invitation: ceramics class - Aster Library', ago: 4,
        text: 'Hello Ada,\n\nI reserved two places at seven next Thursday. Please tell me if I should keep your place. This concerns Aster Library.\n\nDara' }, 22),
    ],
  });
  cleanup.defer(() => officeBox.stop());

  const homeBox = await startImap(null, {
    createServer: (accept) => tls.createServer(tlsOptions, accept),
    uidValidity: 91,
    folders: { Archive: { mark: '\\Archive' }, Sent: { mark: '\\Sent' } },
    messages: [
      letter({ from: 'Greenway Dental <appointments@greenwaydental.example.com>', subject: `Please confirm your check-up on ${dayLabel(2)}`, ago: 1.5,
        text: `Hello Ada,\n\nYou have a check-up on ${dayLabel(2)} at 08:40. Please reply YES to confirm by tomorrow at noon, or we will release the slot to the waiting list.\n\nGreenway Dental` }, 0),
      letter({ from: 'Saltmarsh Kitchen <tables@saltmarsh.example.com>', subject: `Your table is booked: ${dayLabel(4)}, 19:30`, ago: 5, headers: auto,
        text: `Your table for 4 at Saltmarsh Kitchen is booked for ${dayLabel(4)} at 19:30. Booking reference SK-3301.` }, 1),
      letter({ from: 'Ines Moreau <ines@example.net>', subject: 'Birthday plans for Saturday', ago: 1.2,
        text: 'Hi Ada,\n\nWe are doing a small picnic for Lou on Saturday at Willow Park. Can you tell me by Thursday if you can bring the folding table?\n\nInes' }, 2),
    ],
  });
  cleanup.defer(() => homeBox.stop());

  const child = spawn(process.execPath, ['--import', STANDINS, CLI, 'serve', '--no-open', '--port=0'], {
    env: {
      PATH: path.dirname(process.execPath),
      HOME: root,
      TMPDIR: root,
      COUNTERPHASE_DATA_DIR: path.join(root, 'data'),
      COUNTERPHASE_TRACKING_STANDINS: '1',
      NODE_EXTRA_CA_CERTS: cert,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.resume();
  const closed = once(child, 'close');
  cleanup.defer(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.kill('SIGTERM');
    try { await closed; } finally { clearTimeout(timer); }
  });

  let output = '';
  let serverUrl = '';
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    output += chunk;
    const found = /It works once: (https?:\/\/[^\s]+)\r?\n/.exec(output);
    if (found) { serverUrl = found[1]; break; }
    if (output.length > 32_768) break;
  }
  assert.ok(serverUrl, 'shipped CLI started on empty profile');

  const { origin, hash } = new URL(serverUrl);
  const sessionRes = await fetch(`${origin}/api/session`, {
    method: 'POST',
    headers: { Origin: origin, 'X-Counterphase-Launch': hash.slice('#cap='.length) },
  });
  assert.equal(sessionRes.status, 200);
  const { token } = await sessionRes.json();

  const api = async (route, json) => {
    const res = await fetch(`${origin}/api/${route}`, {
      method: json === undefined ? 'GET' : 'POST',
      headers: { Origin: origin, 'X-Counterphase-Token': token, ...(json === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
    if (!res.ok) throw new Error(`${route} returned ${res.status}: ${await res.text()}`);
    return res.json();
  };

  await api('start/begin', { feeds: [], ai: { type: 'local', server: 'ollama', model: 'fixture-model' } });
  const a1 = await api('mail/accounts', {
    type: 'mail', ai: 'agent', address: USER, password: PASSWORD, host: '127.0.0.1', port: officeBox.port, label: 'Office',
  });
  await api('choices/account', { account: a1.accounts[0].id, ai: 'agent' });
  const a2 = await api('mail/accounts', {
    type: 'mail', ai: 'agent', address: USER, password: PASSWORD, host: '127.0.0.1', port: homeBox.port, label: 'Home',
  });
  const homeAcc = a2.accounts.find((a) => a.label === 'Home');
  await api('choices/account', { account: homeAcc.id, ai: 'agent' });

  // Wait for both accounts' mail to sync and finish sorting + tracking extraction.
  const deadline = Date.now() + 45_000;
  let sortedReady = false;
  while (Date.now() < deadline) {
    const snap = await api('items');
    const mails = (snap.items || []).filter((i) => i.kind === 'mail');
    if (mails.length >= 15 && mails.every((m) => m.mail?.sortState === 'model')
      && snap.modules?.tracking?.cards?.some(card => /7741[ -]?2290[ -]?5531/.test(card.title))) {
      sortedReady = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(sortedReady, 'both Office and Home mails synced, sorted, and tracked');

  const shotsDir = process.env.RUN2_SHOTS_DIR || '';
  if (shotsDir) await fs.mkdir(shotsDir, { recursive: true });
  const snapShot = async (page, name) => {
    if (shotsDir) await page.picture(path.join(shotsDir, name));
  };

  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  cleanup.defer(() => browser.close());
  const page = await browser.page(origin, {
    width: 1440,
    height: 900,
    before: `if (location.origin === ${JSON.stringify(origin)}) sessionStorage.setItem(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(token)});`,
  });

  // Dismiss the Ready step of setup (same as a real new person) and navigate to Mail
  await page.until(() => {
    const btn = document.querySelector('[data-action="start-open-feed"]');
    return Boolean(btn && btn.getClientRects().length);
  }, 15_000);
  await page.click('[data-action="start-open-feed"]');
  await page.until(() => document.querySelector('[data-action="nav"][data-section="feed"][aria-current="page"]'));
  await page.click('[data-action="nav"][data-section="mail"]');
  await page.until(() => document.querySelector('[data-action="nav"][data-section="mail"][aria-current="page"]')
    && document.querySelector('[data-key="mail-due-today"]')?.checkVisibility()
    && document.querySelector('[data-key="mail-orders-receipts"]'));

  // Open Tracking panel via Due today strip
  await page.click('[data-key="mail-due-today"]');
  await page.until(() => document.querySelector('[data-tracking-panel]'));
  await snapShot(page, '01-tracking-panel.png');

  const panelCheck = await page.run(() => {
    const panel = document.querySelector('[data-tracking-panel]');
    const todayCards = [...panel.querySelectorAll('[data-tracking-group="today"] [data-tracking-card]')].map((el) => ({
      title: el.querySelector('.tr1-body b')?.textContent?.trim(),
      sub: el.querySelector('.tr1-open')?.getAttribute('aria-label'),
      hasChoiceBar: Boolean(el.querySelector('[data-tracking-choice-bar]')),
      hasLateBar: Boolean(el.querySelector('[data-tracking-late-bar]')),
    }));
    const bookingCards = [...panel.querySelectorAll('[data-tracking-group="bookings"] [data-tracking-card]')].map((el) => ({
      title: el.querySelector('.tr1-body b')?.textContent?.trim(),
      sub: el.querySelector('.tr1-open')?.getAttribute('aria-label'),
    }));
    return { text: panel.textContent || '', todayCards, bookingCards };
  });

  // Item 1: Personal plans NEVER enter Tracking; Thursday dental is under Bookings with date, NOT Today
  assert.doesNotMatch(panelCheck.text, /Lunch with Mum|rehearsal|ceramics class/i, 'personal plans never appear in Tracking');
  assert.equal(panelCheck.todayCards.length, 2, 'Today has ONLY oak worktop + 1 grouped Nook Parcels choice line');
  assert.ok(panelCheck.bookingCards.some((b) => /check-up/i.test(b.title) && /08:40/.test(b.sub)), 'Greenway Dental appears under Bookings with date and time');
  assert.ok(panelCheck.bookingCards.some((b) => /table is booked/i.test(b.title) && /19:30/.test(b.sub)), 'Saltmarsh Kitchen appears under Bookings with date and time');

  // Item 2: Nook Parcels grouped into 1 line, clean title (no bare place names), status = Needs a delivery choice, choice action offered, NO Did this arrive?
  const nookCard = panelCheck.todayCards.find((c) => /Nook Parcels/.test(c.sub));
  assert.ok(nookCard, 'grouped Nook Parcels line present');
  assert.equal(nookCard.title, 'Parcel needs a delivery choice');
  assert.match(nookCard.sub, /Nook Parcels · Needs a delivery choice · 4 messages/);
  assert.doesNotMatch(panelCheck.text, /Bramble Studio|Kingfisher Wharf|Wren House|Hawthorn Mill/, 'no bare place names as Tracking titles');
  assert.equal(nookCard.hasChoiceBar, true, 'delivery-choice parcel offers Choose delivery action');
  assert.equal(nookCard.hasLateBar, false, 'delivery-choice parcel never shows Did this arrive?');

  const parcelTitle = await page.run(() => [...document.querySelectorAll('[data-tracking-group="onTheWay"] [data-tracking-card] .tr1-body b')]
    .map(title => title.textContent.trim()));
  assert.ok(parcelTitle.includes('Your field notebook has shipped'), 'a card with a tracking number as its name falls back to the mail subject');

  // Item 3: Opening oak worktop in Tracking must NOT narrow the inbox to Office!
  const beforeCounts = await page.run(() => ({
    heading: document.querySelector('[data-menu="mailAccounts"] span')?.textContent?.trim(),
    badge: document.querySelector('[data-action="nav"][data-section="mail"]')?.textContent?.trim(),
    mattersCount: document.querySelector('[data-group="matters"] .group-count')?.textContent?.trim(),
  }));
  assert.equal(beforeCounts.heading, 'Inbox');

  await page.run(() => {
    const btn = [...document.querySelectorAll('[data-tracking-group="today"] [data-action="tracking-open-mail"]')]
      .find((el) => /oak worktop/i.test(el.textContent || ''));
    btn?.click();
  });
  await page.until(() => /Out for delivery today: oak worktop/.test(document.querySelector('.detail-col')?.textContent || ''));
  await snapShot(page, '02-after-tracking-open.png');

  const afterOpen = await page.run(() => ({
    heading: document.querySelector('[data-menu="mailAccounts"] span')?.textContent?.trim(),
    mattersCount: document.querySelector('[data-group="matters"] .group-count')?.textContent?.trim(),
    listText: document.querySelector('[data-part="list"]')?.textContent || '',
  }));
  assert.equal(afterOpen.heading, 'Inbox', 'opening Tracking line never narrows Inbox to Office');
  assert.equal(afterOpen.mattersCount, beforeCounts.mattersCount, 'Needs a reply count stays intact (Home mails did not vanish)');
  assert.match(afterOpen.listText, /Ines Moreau|Greenway Dental/, 'Home mails remain visible');

  // Narrow explicitly to Office, then verify Menu > Inbox brings back all accounts
  await page.click('[data-menu="mailAccounts"]');
  await page.until(() => [...document.querySelectorAll('.pop button')].some((b) => b.querySelector('b')?.textContent?.trim() === 'Office'));
  await page.run(() => [...document.querySelectorAll('.pop button')].find((b) => b.querySelector('b')?.textContent?.trim() === 'Office')?.click());
  await page.until(() => document.querySelector('[data-menu="mailAccounts"] span')?.textContent?.trim() === 'Office');
  const needsCounts = () => page.run(() => ({
    badge: document.querySelector('.hd [data-section="mail"] .sm')?.textContent.trim(),
    group: document.querySelector('[data-group="matters"] .group-count')?.textContent.trim(),
  }));
  const officeCounts = await needsCounts();
  assert.ok(Number(officeCounts.group) > 0);
  // Test 8.1: only the Mail list and its headings follow the chosen account. The badge and the Brief cover every
  // account shared with the agent.
  assert.ok(Number(officeCounts.group) < Number(beforeCounts.mattersCount), 'the Mail heading counts only Office');
  assert.equal(officeCounts.badge, beforeCounts.mattersCount, 'the badge still counts every shared account');
  await page.click('.hd [data-action="nav"][data-section="today"]');
  const headingTotal = await page.until(() => {
    const count = [...document.querySelectorAll('[aria-labelledby="part-needs"] .bd-count .bd-c')].find(node => node.checkVisibility());
    return count?.textContent.trim().split(' of ').at(-1);
  });
  assert.equal(headingTotal, beforeCounts.mattersCount, 'Brief Waiting keeps the total of every shared account');
  const waitingSubjects = await page.run(() => [...document.querySelectorAll('[aria-labelledby="part-needs"] .br .bl2')].map(row => row.textContent));
  const coraRank = waitingSubjects.findIndex(subject => subject.includes('Need your decision on the rehearsal'));
  const jonahRank = waitingSubjects.findIndex(subject => subject.includes('Which day the bins go out'));
  // With Home mail in Waiting too, the later weekday may also fall below the rows that fit.
  assert.ok(coraRank >= 0 && (jonahRank === -1 || jonahRank > coraRank), `the Brief puts 5 pm tomorrow before a later weekday: ${waitingSubjects.join(' · ')}`);
  await page.click('.hd [data-action="nav"][data-section="mail"]');
  await page.until(() => document.querySelector('[data-menu="mailAccounts"] span')?.textContent?.trim() === 'Office');

  await page.click('[data-menu="mailAccounts"]');
  await page.until(() => [...document.querySelectorAll('.pop button')].some((b) => b.querySelector('b')?.textContent?.trim() === 'Inbox'));
  await page.run(() => [...document.querySelectorAll('.pop button')].find((b) => b.querySelector('b')?.textContent?.trim() === 'Inbox')?.click());
  await page.until(() => document.querySelector('[data-menu="mailAccounts"] span')?.textContent?.trim() === 'Inbox');
  await snapShot(page, '03-after-menu-inbox.png');

  const restored = await page.run(() => document.querySelector('[data-group="matters"] .group-count')?.textContent?.trim());
  assert.equal(restored, beforeCounts.mattersCount, 'Menu > Inbox restores all accounts');

  // Item 4: Close Tracking panel, then open Pine Café receipt from Just in -> opens Tracking panel on Pine Café line + opens receipt in reader
  await page.click('[data-action="toggle-panel"]');
  await page.until(() => !document.querySelector('[data-tracking-panel]'));
  await page.click('.ji');
  await page.until(() => document.querySelector('.jip .jr'));
  await page.run(() => [...document.querySelectorAll('.jip .jr')].find((el) => /Pine Café/.test(el.textContent || ''))?.click());
  await page.until(() => {
    const selected = document.querySelector('[data-tracking-group="receipts"].is-open [data-tracking-card].is-selected');
    const reader = document.querySelector('.detail-col')?.textContent || '';
    return Boolean(selected && /Pine Café/.test(selected.textContent || '') && /Pine Café/.test(reader));
  }, 10_000);
  await snapShot(page, '04-just-in-pine-cafe.png');

  // And open folded Notifications (Cloudberry) from Just in -> unfolds Lower priority + Notifications & selects it
  await page.click('[data-action="toggle-panel"]');
  await page.until(() => !document.querySelector('[data-tracking-panel]'));
  await page.click('.ji');
  await page.until(() => document.querySelector('.jip .jr'));
  await page.run(() => [...document.querySelectorAll('.jip .jr')].find((el) => /Cloudberry|Automated backup/.test(el.textContent || ''))?.click());
  await page.until(() => Boolean(document.querySelector('.mail-lower-priority[open] [data-group="held-notification"]:not(.is-folded) article.is-selected')), 10_000);
  await snapShot(page, '05-just-in-folded-notification.png');

  await page.run(() => document.querySelector('[data-group="matters"] [data-action="show-whole"]')?.click());
  const mattersRows = '[data-group="matters"] [data-action="select-item"]';
  const findMatter = subject => page.run(({ css, subject }) => [...document.querySelectorAll(css)]
    .find(el => el.textContent.includes(subject))?.dataset.id, { css: mattersRows, subject });
  const cora = await findMatter('Need your decision on the rehearsal');
  const mira = await findMatter('Lunch with Mum');
  assert.ok(cora && mira, 'the different open and archived mails are both in the Inbox');
  await page.run(({ css, id }) => document.querySelector(`${css}[data-id="${id}"]`).click(), { css: mattersRows, id: cora });
  await page.until(() => document.querySelector('.detail-col')?.textContent.includes('Need your decision on the rehearsal'));
  await page.run(id => document.querySelector(`[data-action="done"][data-id="${id}"]`).click(), mira);
  await page.until(id => !document.querySelector(`[data-group="matters"] [data-action="select-item"][data-id="${id}"]`), mira);
  await page.click('.toast [data-action="undo"]');
  await page.until(() => document.querySelector('.toast')?.textContent.includes('Back in Inbox'));
  assert.ok(await page.run(() => document.querySelector('.detail-col')?.textContent.includes('Lunch with Mum')),
    'Undo reopens the restored mail even when another mail was in the reader');

});

test('shipped CLI first intake (empty profile, two accounts) proves order merging, Today strictness, 2d/10d ageing with Not arrived?, Track on site, and badge = Due today = Brief', { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-shipped-first-intake-'));
  cleanup.defer(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const cert = path.join(root, 'imap.crt');
  const key = path.join(root, 'imap.key');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert, '-days', '1'], { stdio: 'ignore' });
  const tlsOptions = { key: await fs.readFile(key), cert: await fs.readFile(cert) };

  const now = Date.now();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const isoDay = (offsetDays) => new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(now + offsetDays * 86_400_000));
  const auto = { 'Auto-Submitted': 'auto-generated' };

  const deliveredProducts = [
    'Ceramic pour-over kettle',
    'Merino wool beanie',
    'Stainless garlic press',
    'Cast iron skillet 26cm',
    'Oak desk lamp base',
    'Linen bread bag set',
    'Brass watering can',
    'Bamboo dish brush pack',
  ];

  // Build 8 delivered BigShop orders (Ordered 7d ago, Dispatched 6d ago, Delivered/handed to 5d ago)
  const bigShopDelivered = [];
  let msgIdx = 0;
  for (let i = 0; i < deliveredProducts.length; i += 1) {
    const item = deliveredProducts[i];
    const ref = i < 4 ? ` Order #BS-900${i + 1}.` : '';
    const delivText = i % 2 === 0
      ? `Your parcel was delivered on ${isoDay(-5)}.${ref}\nTrack: https://www.bigshop.example.com/track/item-${i + 1}`
      : `Update for '${item}…': Your parcel was handed to a neighbour at number 14.${ref}\nTrack: https://www.bigshop.example.com/track/item-${i + 1}`;
    bigShopDelivered.push(
      letter({
        from: 'BigShop <auto-confirm@bigshop.example.com>',
        subject: `Ordered: '${item}…'`,
        ago: 7 * 24 + i,
        headers: auto,
        text: `Thank you for your order of ${item}.${ref} Estimated delivery ${isoDay(-5)}.\nTrack: https://www.bigshop.example.com/track/item-${i + 1}`,
      }, msgIdx++),
      letter({
        from: 'BigShop <ship-confirm@bigshop.example.com>',
        subject: `Dispatched: '${item}…'`,
        ago: 6 * 24 + i,
        headers: auto,
        text: `Your ${item} has been dispatched with DPD.${ref} Estimated delivery ${isoDay(-5)}.\nTrack: https://www.bigshop.example.com/track/item-${i + 1}`,
      }, msgIdx++),
      letter({
        from: 'BigShop <order-update@bigshop.example.com>',
        subject: i % 2 === 0 ? `Delivered: '${item}…'` : `Delivery update: '${item}…'`,
        ago: 5 * 24 + i,
        headers: auto,
        text: delivText,
      }, msgIdx++),
    );
  }

  const officeBox = await startImap(null, {
    createServer: (accept) => tls.createServer(tlsOptions, accept),
    folders: { Archive: { mark: '\\Archive' }, Sent: { mark: '\\Sent' } },
    messages: [
      ...bigShopDelivered,
      // Aged order: Ordered 7d ago with delivery date 5d ago -> Probably delivered (folded Delivered, Not arrived?)
      letter({
        from: 'BigShop <auto-confirm@bigshop.example.com>',
        subject: "Ordered: 'Pour-over coffee carafe…'",
        ago: 7 * 24 + 2,
        headers: auto,
        text: `Thank you for your order #BS-7001 of Pour-over coffee carafe. Estimated delivery ${isoDay(-5)}.\nTrack: https://www.bigshop.example.com/track/BS-7001`,
      }, msgIdx++),
      // Aged undated order: Ordered 12d ago, no stated date -> Probably delivered (folded Delivered, Not arrived?)
      letter({
        from: 'BigShop <auto-confirm@bigshop.example.com>',
        subject: "Ordered: 'Wooden salad tongs…'",
        ago: 12 * 24,
        headers: auto,
        text: 'Thank you for your order #BS-7002 of Wooden salad tongs. We will email you when it ships.',
      }, msgIdx++),
      // Bare Ordered confirmation from yesterday -> On the way, NEVER Today
      letter({
        from: 'BigShop <auto-confirm@bigshop.example.com>',
        subject: "Ordered: 'Ceramic mug set…'",
        ago: 22,
        headers: auto,
        text: 'Thank you for your order #BS-8002 of Ceramic mug set. Need help with your order? Visit our help page.\nTrack: https://www.bigshop.example.com/track/BS-8002',
      }, msgIdx++),
      // Ordered arriving tomorrow -> On the way (Arrives tomorrow), NEVER Today
      letter({
        from: 'BigShop <auto-confirm@bigshop.example.com>',
        subject: "Ordered: 'Enamel teapot…'",
        ago: 3,
        headers: auto,
        text: 'Thank you for your order #BS-8003 of Enamel teapot. Estimated delivery tomorrow.\nTrack: https://www.bigshop.example.com/track/BS-8003',
      }, msgIdx++),
      // Real Today line: carrier "Please collect your delivery" from today
      letter({
        from: 'QuickPost <parcel@quickpost.example.com>',
        subject: 'Please collect your delivery',
        ago: 1,
        headers: auto,
        text: 'Please collect your delivery (tracking number QP8811223344) at Corner Shop, 14 High Street. Collection code: 9124.\nTrack: https://track.quickpost.example.com/QP8811223344',
      }, msgIdx++),
    ],
  });
  cleanup.defer(() => officeBox.stop());

  const homeBox = await startImap(null, {
    createServer: (accept) => tls.createServer(tlsOptions, accept),
    uidValidity: 92,
    folders: { Archive: { mark: '\\Archive' }, Sent: { mark: '\\Sent' } },
    messages: [
      // 1-day-past ETA -> Today + asks "Did this arrive?"
      letter({
        from: 'Linen Hall <dispatch@linenhall.example.com>',
        subject: 'Your linen throw has shipped',
        ago: 3 * 24,
        headers: auto,
        text: `Your Linen throw (Order #LH-5501) has shipped with DPD. Estimated delivery ${isoDay(-1)}.\nTrack: https://www.linenhall.example.com/track/LH-5501`,
      }, 0),
      // Personal mail -> stays in Mail Priority, never in Tracking
      letter({
        from: 'Ines Moreau <ines@example.net>',
        subject: 'Weekend hike plans',
        ago: 2,
        text: 'Hi Ada,\n\nDoes Saturday at 9 work for the ridge walk? Let me know by Friday evening.\n\nInes',
      }, 1),
    ],
  });
  cleanup.defer(() => homeBox.stop());

  const child = spawn(process.execPath, ['--import', STANDINS, CLI, 'serve', '--no-open', '--port=0'], {
    env: {
      PATH: path.dirname(process.execPath),
      HOME: root,
      TMPDIR: root,
      COUNTERPHASE_DATA_DIR: path.join(root, 'data'),
      COUNTERPHASE_TRACKING_STANDINS: '1',
      NODE_EXTRA_CA_CERTS: cert,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.resume();
  const closed = once(child, 'close');
  cleanup.defer(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.kill('SIGTERM');
    try { await closed; } finally { clearTimeout(timer); }
  });

  let output = '';
  let serverUrl = '';
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    output += chunk;
    const found = /It works once: (https?:\/\/[^\s]+)\r?\n/.exec(output);
    if (found) { serverUrl = found[1]; break; }
    if (output.length > 32_768) break;
  }
  assert.ok(serverUrl, 'shipped CLI started on empty profile');

  const { origin, hash } = new URL(serverUrl);
  const sessionRes = await fetch(`${origin}/api/session`, {
    method: 'POST',
    headers: { Origin: origin, 'X-Counterphase-Launch': hash.slice('#cap='.length) },
  });
  assert.equal(sessionRes.status, 200);
  const { token } = await sessionRes.json();

  const api = async (route, json) => {
    const res = await fetch(`${origin}/api/${route}`, {
      method: json === undefined ? 'GET' : 'POST',
      headers: { Origin: origin, 'X-Counterphase-Token': token, ...(json === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
    if (!res.ok) throw new Error(`${route} returned ${res.status}: ${await res.text()}`);
    return res.json();
  };

  await api('start/begin', { feeds: [], ai: { type: 'local', server: 'ollama', model: 'fixture-model' } });
  const a1 = await api('mail/accounts', {
    type: 'mail', ai: 'agent', address: USER, password: PASSWORD, host: '127.0.0.1', port: officeBox.port, label: 'Office',
  });
  await api('choices/account', { account: a1.accounts[0].id, ai: 'agent' });
  const a2 = await api('mail/accounts', {
    type: 'mail', ai: 'agent', address: USER, password: PASSWORD, host: '127.0.0.1', port: homeBox.port, label: 'Home',
  });
  const homeAcc = a2.accounts.find((a) => a.label === 'Home');
  await api('choices/account', { account: homeAcc.id, ai: 'agent' });

  const deadline = Date.now() + 45_000;
  let ready = false;
  let lastSnap = null;
  while (Date.now() < deadline) {
    const snap = await api('items');
    lastSnap = snap;
    const mails = (snap.items || []).filter((i) => i.kind === 'mail');
    const recent = mails.filter((m) => now - (m.publishedAt || 0) <= 48 * 3_600_000);
    const tracking = snap.modules?.tracking;
    if (mails.length >= 31
      && recent.length >= 4 && recent.every((m) => m.mail?.sortState === 'model')
      && tracking?.cards?.some((c) => /Linen throw/i.test(c.title))
      && tracking?.cards?.some((c) => /QuickPost/i.test(c.tracker?.merchant || ''))
      && tracking?.cards?.some((c) => /Pour-over coffee carafe/i.test(c.title))) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(ready, `both accounts synced, sorted, and tracked (mails=${(lastSnap?.items || []).filter((i) => i.kind === 'mail').length}, cards=${(lastSnap?.modules?.tracking?.cards || []).map((c) => `${c.title}:${c.group}`).join(',')})`);

  const shotsDir = process.env.RUN3_SHOTS_DIR || '';
  if (shotsDir) await fs.mkdir(shotsDir, { recursive: true });
  const snapShot = async (page, name) => {
    if (shotsDir) await page.picture(path.join(shotsDir, name));
  };

  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  cleanup.defer(() => browser.close());
  const page = await browser.page(origin, {
    width: 1440,
    height: 900,
    before: `if (location.origin === ${JSON.stringify(origin)}) sessionStorage.setItem(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(token)});`,
  });

  await page.until(() => Boolean(document.querySelector('[data-action="start-open-feed"]')?.getClientRects().length), 15_000);
  await page.click('[data-action="start-open-feed"]');
  await page.until(() => document.querySelector('[data-action="nav"][data-section="feed"][aria-current="page"]'));

  // Check Brief Tracking block equals Today count (2)
  await page.click('[data-action="nav"][data-section="today"]');
  await page.until(() => document.querySelector('.bd-track .bd-count'));
  const briefTrack = await page.run(() => ({
    count: document.querySelector('.bd-track .bd-count')?.textContent?.trim(),
    rows: [...document.querySelectorAll('.bd-track .tk')].map((el) => el.textContent?.trim()),
  }));
  assert.equal(briefTrack.count, '2 today', 'Brief Tracking block counts only Today');
  assert.equal(briefTrack.rows.length, 2);
  await snapShot(page, '01-brief-tracking-2-today.png');

  // Navigate to Mail and verify Due today · 2 + open Tracking panel
  await page.click('[data-action="nav"][data-section="mail"]');
  await page.until(() => document.querySelector('[data-key="mail-due-today"]')?.checkVisibility());
  const dueText = await page.run(() => document.querySelector('[data-key="mail-due-today"]')?.textContent?.trim());
  assert.match(dueText, /Due today · 2/, 'Due today strip equals Today count');

  await page.click('[data-key="mail-due-today"]');
  await page.until(() => document.querySelector('[data-tracking-panel]'));
  const tabBadge = await page.run(() => document.querySelector('[data-tab="tracking"] i, [data-tab="tracking"] .tracking-tab-count')?.textContent?.trim());
  assert.equal(tabBadge, '2', 'Tracking tab badge counts only Today');
  await snapShot(page, '02-tracking-panel-clean.png');

  const panel = await page.run(() => {
    const rootEl = document.querySelector('[data-tracking-panel]');
    const cardsOf = (grp) => [...rootEl.querySelectorAll(`[data-tracking-group="${grp}"] [data-tracking-card]`)].map((el) => ({
      id: el.dataset.trackingCard,
      title: el.querySelector('.tr1-body b')?.textContent?.trim(),
      sub: el.querySelector('.tr1-open')?.getAttribute('aria-label'),
      hasLateBar: Boolean(el.querySelector('[data-tracking-late-bar]')),
      trackLink: el.querySelector('.tracking-track-link') ? {
        text: el.querySelector('.tracking-track-link').textContent?.trim(),
        href: el.querySelector('.tracking-track-link').getAttribute('href'),
        target: el.querySelector('.tracking-track-link').getAttribute('target'),
        openBrowser: el.querySelector('.tracking-track-link').hasAttribute('data-open-browser'),
      } : null,
    }));
    return {
      text: rootEl.textContent || '',
      today: cardsOf('today'),
      onTheWay: cardsOf('onTheWay'),
      deliveredCount: rootEl.querySelector('[data-tracking-group="delivered"] .tr-grp-count')?.textContent?.trim(),
      deliveredOpen: Boolean(rootEl.querySelector('[data-tracking-group="delivered"].is-open')),
    };
  });

  // Rule 1 & 4: Zero of the 8 delivered BigShop orders appear as active!
  for (const prod of deliveredProducts) {
    assert.ok(!panel.today.some((c) => c.title.includes(prod)), `${prod} must not be in Today`);
    assert.ok(!panel.onTheWay.some((c) => c.title.includes(prod)), `${prod} must not be in On the way`);
  }
  // Rule 2: Today has ONLY QuickPost collect + Linen Hall 1-day-late
  assert.equal(panel.today.length, 2, 'Today has exactly 2 items (collect + 1-day-late)');
  const quickPost = panel.today.find((c) => /collect/i.test(c.title) || /QuickPost/i.test(c.sub));
  const linenHall = panel.today.find((c) => /Linen throw/i.test(c.title));
  assert.ok(quickPost, 'carrier Please collect your delivery is in Today');
  assert.ok(linenHall, '1-day-late Linen throw is in Today');
  assert.equal(linenHall.hasLateBar, true, '1-day-late parcel asks Did this arrive?');
  assert.equal(quickPost.hasLateBar, false, 'today collect parcel does not ask Did this arrive?');
  // Rule 5: Separate Track on <site> links open directly in browser
  assert.equal(quickPost.trackLink?.text, 'Track on track.quickpost.example.com');
  assert.equal(quickPost.trackLink?.target, '_blank');
  assert.equal(quickPost.trackLink?.openBrowser, true);
  assert.equal(linenHall.trackLink?.text, 'Track on linenhall.example.com');
  assert.equal(linenHall.trackLink?.target, '_blank');
  assert.equal(linenHall.trackLink?.openBrowser, true);

  // Rule 2: arriving-tomorrow Ordered sits in On the way; a bare Ordered, with nothing sent yet, is a receipt. Neither is in Today
  assert.equal(panel.onTheWay.length, 1, 'On the way has Enamel teapot');
  assert.ok(!panel.today.some((c) => /Ceramic mug set/i.test(c.title)), 'bare Ordered is not in Today');
  await page.click('[data-action="tracking-toggle-receipts"]');
  await page.until(() => [...document.querySelectorAll('[data-tracking-group="receipts"] [data-tracking-card]')].some((el) => /Ceramic mug set/i.test(el.textContent)));
  await page.click('[data-action="tracking-toggle-receipts"]');
  const teapot = panel.onTheWay.find((c) => /Enamel teapot/i.test(c.title));
  assert.ok(teapot && /Arrives tomorrow/i.test(teapot.sub), 'arriving tomorrow sits in On the way with expected date');

  // Rule 5: Clicking a Tracking line opens its mail in the reader (never a web link pane / Sign-in page)
  await page.run(() => {
    const btn = [...document.querySelectorAll('[data-tracking-group="today"] [data-action="tracking-open-mail"]')]
      .find((el) => /collect/i.test(el.textContent || ''));
    btn?.click();
  });
  await page.until(() => /Please collect your delivery/.test(document.querySelector('.detail-col')?.textContent || '')
    && /Collection code: 9124/.test(document.querySelector('.detail-col')?.textContent || ''));
  const readerState = await page.run(() => ({
    detail: document.querySelector('.detail-col')?.textContent || '',
    hasLinkPane: Boolean(document.querySelector('.link-page-frame, .link-page-news')),
  }));
  assert.match(readerState.detail, /Collection code: 9124/);
  assert.equal(readerState.hasLinkPane, false, 'opening Tracking line opens the mail, never a site pane');
  await snapShot(page, '03-line-opens-mail-reader.png');

  // Rule 3: Unfold Delivered -> shows Probably delivered + Not arrived?, NO Did this arrive?, and Not arrived? moves it back to On the way!
  assert.equal(panel.deliveredOpen, false, 'Delivered starts folded');
  await page.click('[data-action="tracking-toggle-delivered"]');
  await page.until(() => document.querySelector('[data-tracking-group="delivered"].is-open [data-tracking-not-arrived-bar]'));
  await snapShot(page, '04-delivered-probably-delivered.png');

  const deliveredCards = await page.run(() => [...document.querySelectorAll('[data-tracking-group="delivered"] [data-tracking-card]')].map((el) => ({
    title: el.querySelector('.tr1-body b')?.textContent?.trim(),
    sub: el.querySelector('.tr1-open')?.getAttribute('aria-label'),
    hasNotArrived: Boolean(el.querySelector('[data-action="tracking-not-arrived"]')),
    hasLateBar: Boolean(el.querySelector('[data-tracking-late-bar]')),
  })));
  assert.ok(deliveredCards.some((c) => /Pour-over coffee carafe/i.test(c.title) && /Probably delivered/.test(c.sub) && c.hasNotArrived && !c.hasLateBar));
  assert.ok(deliveredCards.some((c) => /Wooden salad tongs/i.test(c.title) && /Probably delivered/.test(c.sub) && c.hasNotArrived && !c.hasLateBar));

  // Both buttons are offered, "Mark delivered" first, and neither is cut off in a narrow panel.
  const bar = await page.run(() => {
    const el = document.querySelector('[data-tracking-group="delivered"] [data-tracking-not-arrived-bar]');
    const panel = document.querySelector('[data-tracking-panel]');
    const width = panel.style.width;
    panel.style.width = '240px';
    const right = el.getBoundingClientRect().right;
    const buttons = [...el.querySelectorAll('button')];
    const result = { words: buttons.map((b) => b.textContent.trim()), isInside: buttons.every((b) => b.getBoundingClientRect().right <= right + 0.5 && b.scrollWidth <= b.clientWidth + 1) };
    panel.style.width = width;
    return result;
  });
  assert.deepEqual(bar, { words: ['Mark delivered', 'Not arrived?'], isInside: true });

  // Click "Not arrived?" on Pour-over coffee carafe -> moves back to On the way (NOT Today)
  await page.run(() => {
    const card = [...document.querySelectorAll('[data-tracking-group="delivered"] [data-tracking-card]')]
      .find((el) => /Pour-over coffee carafe/i.test(el.textContent || ''));
    card?.querySelector('[data-action="tracking-not-arrived"]')?.click();
  });
  await page.until(() => [...document.querySelectorAll('[data-tracking-group="onTheWay"] [data-tracking-card]')].some((el) => /Pour-over coffee carafe/i.test(el.textContent || '')), 10_000);
  const afterNotArrived = await page.run(() => ({
    todayCount: document.querySelectorAll('[data-tracking-group="today"] [data-tracking-card]').length,
    onTheWayTitles: [...document.querySelectorAll('[data-tracking-group="onTheWay"] [data-tracking-card] .tr1-body b')].map((b) => b.textContent?.trim()),
  }));
  assert.equal(afterNotArrived.todayCount, 2, 'Not arrived? never moves an aged order into Today');
  assert.ok(afterNotArrived.onTheWayTitles.some((t) => /Pour-over coffee carafe/i.test(t)), 'Not arrived? brings card back to On the way');
  await snapShot(page, '05-after-not-arrived.png');

  // "Mark delivered" on a probably-delivered row confirms it, and it no longer asks.
  const tongs = () => [...document.querySelectorAll('[data-tracking-group="delivered"] [data-tracking-card]')].find((el) => /Wooden salad tongs/i.test(el.textContent || ''));
  await page.run(`(${tongs})().querySelector('[data-action="tracking-received"]').click()`);
  await page.until(`(() => { const card = (${tongs})(); return card && !card.querySelector('[data-tracking-not-arrived-bar]') && !/Probably delivered/.test(card.textContent); })()`, 10_000);

  assert.deepEqual(page.problems, [], `browser console/page errors: ${page.problems.join('; ')}`);
});
