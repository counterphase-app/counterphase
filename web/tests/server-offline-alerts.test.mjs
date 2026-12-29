import { profileRecovery, renderRecovery } from '../src/frame/profile.js';
/** Unified connection, account and AI alerts: grouped offline line, preserved auth errors, staggered recovery, and root banners. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { renderBanner, renderHealthBanners, renderTopBarUpdateNotice } from '../src/frame/banners.js';
import { renderCalendarForm, renderMailForm } from '../src/places/settings/mailSettings.js';
import { summarizeHealth } from '../src/state/connectivity.js';
import { classifyAiPauseReason } from '../server/modules/ai/limits.mjs';
import { afterFailure, judgeSource } from '../server/source-checks.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test('groups multiple network failures under one offline line while keeping confirmed sign-in errors visible', () => {
  const checks = [
    judgeSource(
      { id: 'mail:a1', title: 'Home', type: 'mail', everyMs: 5 * MINUTE },
      { lastAttemptAt: T0, lastSuccessAt: T0 - HOUR, error: 'Could not reach server.', isNetwork: true, failureKind: 'network' },
      { at: T0, awakeSince: 0 },
    ),
    judgeSource(
      { id: 'https://feed.example/rss', title: 'Harbour Feed', type: 'feed', everyMs: 30 * MINUTE },
      { lastAttemptAt: T0, lastSuccessAt: T0 - HOUR, error: 'Could not reach the site.', isNetwork: true, failureKind: 'network' },
      { at: T0, awakeSince: 0 },
    ),
    judgeSource(
      { id: 'mail:a2', title: 'Studio', type: 'mail', everyMs: 5 * MINUTE },
      { lastAttemptAt: T0, lastSuccessAt: T0 - 2 * HOUR, error: 'The server refused your sign-in.', needsAttention: true, failureKind: 'auth' },
      { at: T0, awakeSince: 0 },
    ),
  ];
  const accounts = [
    { id: 'a1', type: 'mail', source: 'mail:a1', label: 'Home', state: 'waiting', message: 'Could not reach server.', checkedAt: T0 - HOUR, aiAnswered: true },
    { id: 'a2', type: 'mail', source: 'mail:a2', label: 'Studio', state: 'attention', message: 'The server refused your sign-in.', checkedAt: T0 - 2 * HOUR, aiAnswered: true },
  ];

  const health = summarizeHealth({ checks, accounts });
  assert.equal(health.offline, true);
  assert.equal(health.serverOffline, true);
  assert.equal(health.groupedCount, 2);
  // Transport failure on Home is suppressed into the single offline line, while Studio's confirmed sign-in failure stays visible!
  assert.equal(health.accountAlerts.length, 1);
  assert.equal(health.accountAlerts[0].id, 'a2');
  assert.equal(health.accountAlerts[0].kind, 'auth');
  assert.equal(health.accountAlerts[0].action, 'reconnect');
  assert.equal(health.accountAlerts[0].checkedAt, T0 - 2 * HOUR);
});

test('a single failing feed while another source succeeds does not trigger offline, and individual account connection error shows retry', () => {
  const checks = [
    judgeSource(
      { id: 'mail:a1', title: 'Home', type: 'mail', everyMs: 5 * MINUTE },
      { lastAttemptAt: T0, lastSuccessAt: T0 - HOUR, error: 'Server timed out.', isNetwork: true, failureKind: 'network' },
      { at: T0, awakeSince: 0 },
    ),
    judgeSource(
      { id: 'https://ok.example/rss', title: 'Good Feed', type: 'feed', everyMs: 30 * MINUTE },
      { lastAttemptAt: T0, lastSuccessAt: T0, error: null },
      { at: T0, awakeSince: 0 },
    ),
  ];
  const accounts = [
    { id: 'a1', type: 'mail', source: 'mail:a1', label: 'Home', state: 'waiting', message: 'Server timed out.', checkedAt: T0 - HOUR, aiAnswered: true },
  ];

  const health = summarizeHealth({ checks, accounts });
  assert.equal(health.offline, false);
  assert.equal(health.accountAlerts.length, 1);
  assert.equal(health.accountAlerts[0].kind, 'connection');
  assert.equal(health.accountAlerts[0].action, 'retry');
});

test('AI status distinguishes exhausted credit, refused key, temporary rate limit, backup takeover and silent daily limit', () => {
  assert.equal(classifyAiPauseReason({ kind: 'limit', message: 'Insufficient credit balance' }), 'credit');
  assert.equal(classifyAiPauseReason({ kind: 'attention', message: 'API key was refused (401)' }), 'auth');
  assert.equal(classifyAiPauseReason({ kind: 'limit', message: 'Rate limit reached (429)' }), 'rate_limit');
  assert.equal(classifyAiPauseReason({ kind: 'temporary', message: 'Could not reach host: ENOTFOUND' }), 'offline');

  // Exhausted credit -> non-dismissible root alert.
  const credit = summarizeHealth({ ai: { label: 'OpenAI', state: 'attention', reason: 'credit', message: 'Out of credit.' } });
  assert.equal(credit.aiAlert?.kind, 'credit');
  assert.equal(credit.aiAlert?.title, 'OpenAI is out of credit');
  assert.equal(credit.aiAlert?.dismissible, false);

  // Refused key -> non-dismissible root alert.
  const refused = summarizeHealth({ ai: { label: 'OpenAI', state: 'attention', reason: 'auth', message: 'Refused.' } });
  assert.equal(refused.aiAlert?.kind, 'auth');
  assert.equal(refused.aiAlert?.title, 'OpenAI didn’t accept its key');
  assert.equal(refused.aiAlert?.dismissible, false);

  // Temporary rate limit with resume time -> dismissible root alert.
  const rate = summarizeHealth({ ai: { label: 'Claude', state: 'paused', reason: 'rate_limit', notice: 'Rate limit reached.', resumesAt: T0 + 15 * MINUTE } });
  assert.equal(rate.aiAlert?.kind, 'rate_limit');
  assert.equal(rate.aiAlert?.title, 'Claude has reached a usage limit.');
  assert.equal(rate.aiAlert?.resumesAt, T0 + 15 * MINUTE);
  assert.equal(rate.aiAlert?.dismissible, true);

  // Backup took over -> quiet dismissible alert naming backup.
  const backup = summarizeHealth({ ai: { label: 'Ollama', state: 'ready', helpsFor: 'OpenAI', message: 'Ollama helps out.' } });
  assert.equal(backup.aiAlert?.kind, 'backup');
  assert.equal(backup.aiAlert?.title, 'Using Ollama for now');
  assert.equal(backup.aiAlert?.dismissible, true);

  // Daily background limit alone -> NO root alert.
  const daily = summarizeHealth({ ai: { label: 'OpenAI', state: 'limit', message: "Today's 60 background items are used." } });
  assert.equal(daily.aiAlert, null);
});

test('Design stacking rule: at most one top strip at a time (sign-in needed > offline > new version)', () => {
  const withAllThree = {
    isServerMode: true,
    ready: true,
    section: 'mail',
    network: { offline: true, backOnlineUntil: 0, dismissedAiKey: '' },
    updates: { showCommand: false, copied: false },
    server: {
      problem: null,
      updates: { showBanner: true, availableVersion: '0.9.0', notesUrl: 'https://counterphase.example/releases/0.9.0' },
      checks: [
        { id: 'mail:a2', title: 'Studio', type: 'mail', state: 'failed', checkedAt: T0, succeededAt: T0 - HOUR, problem: 'The mail server refused the sign-in. Check the user name and use an app password, not your normal password.', failureKind: 'auth' },
      ],
      mail: {
        list: [
          { id: 'a2', type: 'mail', source: 'mail:a2', label: 'Studio', state: 'attention', message: 'The mail server refused the sign-in. Check the user name and use an app password, not your normal password.', checkedAt: T0 - HOUR, aiAnswered: true },
        ],
        writing: [{ id: 'out-1', state: 'queued', subject: 'Hello' }],
      },
      ai: null,
    },
  };

  // Sign-in appears in the recovery panel while the global strip shows the outage.
  const step1 = renderBanner(withAllThree, T0);
  assert.equal((step1.match(/<section\b/g) || []).length, 1, 'at most one top strip');
  const panel = renderRecovery(profileRecovery(withAllThree));
  assert.match(panel, /Sign in to Studio again/);
  assert.match(panel, /data-action="account-reconnect"/);
  assert.doesNotMatch(step1, /Studio|account-reconnect|app password/i);
  assert.match(step1, /data-health="offline"/);
  assert.doesNotMatch(step1, /update-banner/);

  // 2. Sign-in clears while offline + new version remain: ONLY offline shows.
  const withoutAuth = {
    ...withAllThree,
    server: { ...withAllThree.server, checks: [], mail: { list: [], writing: withAllThree.server.mail.writing } },
  };
  const step2 = renderBanner(withoutAuth, T0);
  assert.equal((step2.match(/<section\b/g) || []).length, 1, 'at most one top strip');
  assert.match(step2, /data-health="offline"/);
  assert.match(step2, /Offline\.<\/strong> Showing what was saved\. Sync resumes when you’re back online\./);
  assert.match(step2, /1 message waiting to send\./);
  assert.doesNotMatch(step2, /update-banner/);

  // 3. Offline clears while new version remains: no strip. A new version is a quiet notice in the top bar.
  const onlyUpdate = {
    ...withoutAuth,
    network: { offline: false, backOnlineUntil: 0, dismissedAiKey: '' },
  };
  assert.equal(renderBanner(onlyUpdate, T0), '');
  const notice = renderTopBarUpdateNotice(onlyUpdate);
  assert.match(notice, /class="upd-pill"/);
  assert.match(notice, /0\.9\.0/);
  assert.doesNotMatch(notice, /<section\b|data-health=/, 'closed until the person opens it');

  // 4. All clear: nothing shows.
  const allClear = {
    ...onlyUpdate,
    server: { ...onlyUpdate.server, updates: { showBanner: false, availableVersion: null } },
  };
  assert.equal(renderBanner(allClear, T0), '');
  assert.equal(renderTopBarUpdateNotice(allClear), '');
});

test('renderHealthBanners uses Comms strings for offline, back online, unreachable account, and AI resume time', () => {
  const baseState = {
    isServerMode: true,
    ready: true,
    section: 'mail',
    network: { offline: false, backOnlineUntil: 0, dismissedAiKey: '' },
    server: { problem: null, checks: [], mail: { list: [], writing: [] }, ai: null },
  };

  // Unreachable individual account when online.
  const connHtml = renderHealthBanners({
    ...baseState,
    server: {
      ...baseState.server,
      mail: { list: [{ id: 'a1', type: 'mail', source: 'mail:a1', label: 'Home', state: 'waiting', message: 'Timed out.', checkedAt: null, aiAnswered: true }], writing: [] },
    },
  }, T0);
  assert.match(connHtml, /Can’t reach Home/);
  assert.match(connHtml, /Not checked yet\./);

  // A real provider limit can include a retry time.
  const aiHtml = renderHealthBanners({
    ...baseState,
    server: {
      ...baseState.server,
      ai: { label: 'Claude', state: 'paused', reason: 'rate_limit', notice: 'Busy', resumesAt: T0 + 15 * MINUTE },
    },
  }, T0);
  assert.match(aiHtml, /Claude has reached a usage limit\./);
  assert.match(aiHtml, /Next try /);
  const at = new Date(2026, 11, 17, 21, 30).getTime();
  const resumesAt = new Date(2026, 11, 18, 11).getTime();
  const paused = (reason, now) => renderHealthBanners({
    ...baseState,
    server: { ...baseState.server, ai: { label: 'Claude', state: 'paused', reason, notice: 'Paused', resumesAt } },
  }, now);
  assert.match(paused('rate_limit', at), /Next try 18 Dec at 11:00/);
  assert.equal(paused('rate_limit', resumesAt), '');
  assert.equal(paused('usage_pause', at), '');

  // Back online transient line appears when offline flips to false and backOnlineUntil is in the future.
  const onlineHtml = renderHealthBanners({
    ...baseState,
    network: { offline: false, backOnlineUntil: T0 + 5000, dismissedAiKey: '' },
  }, T0);
  assert.match(onlineHtml, /data-health="online"/);
  assert.match(onlineHtml, /Back online\.<\/strong> Checking for updates…/);

  // Once backOnlineUntil passes, banner clears completely.
  const quietHtml = renderHealthBanners({
    ...baseState,
    network: { offline: false, backOnlineUntil: T0 - 1, dismissedAiKey: '' },
  }, T0);
  assert.equal(quietHtml, '');
});

test('Reconnect flow shows app-password advice only for accounts that use app passwords', () => {
  const note = 'If your provider uses app passwords, create one and use it here instead of your usual password.';
  const mailReconnect = renderMailForm({ storedIn: 'Keychain', replaces: { id: 'a1', label: 'Office', aiAnswered: true } });
  assert.ok(mailReconnect.includes(note), 'mail reconnect shows app-password advice');

  const davReconnect = renderCalendarForm({ storedIn: 'Keychain', replaces: { id: 'c1', label: 'Cal', aiAnswered: true }, way: 'dav' });
  assert.ok(davReconnect.includes(note), 'CalDAV reconnect shows app-password advice');

  const webReconnect = renderCalendarForm({ storedIn: 'Keychain', replaces: { id: 'c2', label: 'Sub', aiAnswered: true }, way: 'web' });
  assert.ok(!webReconnect.includes(note), 'web .ics subscription does not show app-password advice');

  const fileReconnect = renderCalendarForm({ storedIn: 'Keychain', replaces: { id: 'c3', label: 'File', aiAnswered: true }, way: 'file' });
  assert.ok(!fileReconnect.includes(note), '.ics file calendar does not show app-password advice');
});

test('recovery staggers checks across failing accounts, clears warnings after success, and skips sign-in refused accounts', async (t) => {
  const imap1 = await startImap(t, { messages: [{ uid: 1, raw: message({ From: 'Bo <bo@example.org>', Subject: 'One' }) }] });
  const imap2 = await startImap(t, { messages: [{ uid: 1, raw: message({ From: 'Bo <bo@example.org>', Subject: 'Two' }) }] });
  const imapAuth = await startImap(t, { messages: [{ uid: 1, raw: message({ From: 'Bo <bo@example.org>', Subject: 'Three' }) }] });

  // This is about recovery from warnings already shown, so there are no quiet retries first (server-mail.test.mjs has those).
  const app = await startModule(t, { dataDir: await tempDir(t), tickMs: 60_000, imapOptions: { plainLoopback: true, quietRetryMs: [] } });
  const { accounts: [a1] } = await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap1.port, password: PASSWORD, label: 'One' });
  const { accounts: [, a2] } = await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap2.port, password: PASSWORD, label: 'Two' });
  const { accounts: [, , a3] } = await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imapAuth.port, password: PASSWORD, label: 'Locked' });
  await until(async () => (await app.call('accounts')).accounts.every(({ state }) => state === 'ok'), 'all three ok');

  // Put One & Two into network failure, and Locked into confirmed sign-in failure.
  imap1.answer = (_cmd, socket) => { socket.destroy(); return true; };
  imap2.answer = (_cmd, socket) => { socket.destroy(); return true; };
  imapAuth.password = 'changed-password';
  await app.call('check', { id: a1.id });
  await app.call('check', { id: a2.id });
  await app.call('check', { id: a3.id });
  await until(async () => {
    const list = app.status().list;
    return list.find((a) => a.id === a1.id)?.state === 'waiting'
      && list.find((a) => a.id === a2.id)?.state === 'waiting'
      && list.find((a) => a.id === a3.id)?.state === 'attention';
  }, 'failed states recorded');

  // Verify afterFailure recorded failureKind cleanly.
  assert.equal(app.store.getFeedStatus(`mail:${a1.id}`).failureKind, 'network');
  assert.equal(app.store.getFeedStatus(`mail:${a3.id}`).failureKind, 'auth');

  // Now bring network back and call /api/mail/recover with a small stagger.
  imap1.answer = null;
  imap2.answer = null;
  const authConnsBefore = imapAuth.connections;
  const { scheduled } = await app.call('recover', { staggerMs: 120 });
  assert.deepEqual(scheduled.map((s) => [s.id, s.delay]), [[a1.id, 0], [a2.id, 120]]);

  // Both network-failed accounts recover to ok, while Locked stays in attention and is NOT retried!
  await until(async () => {
    const list = app.status().list;
    return list.find((a) => a.id === a1.id)?.state === 'ok'
      && list.find((a) => a.id === a2.id)?.state === 'ok';
  }, 'staggered accounts recover to ok');
  assert.equal(app.status().list.find((a) => a.id === a3.id)?.state, 'attention');
  assert.equal(imapAuth.connections, authConnsBefore, 'sign-in refused account must not be auto-retried on recover');
});

test('afterFailure records network vs auth failureKind', () => {
  const net = afterFailure(null, { at: T0, awakeSince: 0, isNetwork: true, error: 'Unreachable', delayOf: () => MINUTE });
  assert.equal(net.failureKind, 'network');
  const auth = afterFailure(null, { at: T0, awakeSince: 0, isNetwork: false, failureKind: 'auth', error: 'Refused', delayOf: () => MINUTE });
  assert.equal(auth.failureKind, 'auth');
});
