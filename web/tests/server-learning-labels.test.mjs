/**
 * L5 Local labels end-to-end tests:
 * - Privacy gate (fail closed: private items, No AI accounts, notes/events, explicit rules blocked by privacy)
 * - Purge on revocation (account set to No AI, item marked private, source removed, including backups)
 * - Storage discipline (IDs, label, confidence, action, date only; never text)
 * - Optional local model resolution (strictly local, never falls back to cloud)
 * - No leak into cloud prompts, MCP agent tools, agent HTTP endpoints, or logs
 * - Sensitive label limits (health, money, family never teach wider taste; never infer kinship)
 * - Person controls (on/off, Clear labels, explicit rules) and hooks into L1 Turn learning off / Reset learning
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { copyDatabase } from '../server/database.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { MODULES } from '../server/modules/index.mjs';
import { JsonFile } from '../server/storage.mjs';
import { CLOSED } from '../src/agent/owner.js';
import { FORMS, PRESS } from '../src/agent/table.js';
import { renderSettings } from '../src/places/settings/views.js';
import { createStore } from '../src/state/store.js';
import { startFeature } from './server-door-helpers.mjs';
import { fakeCredentials, until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { connect } from './server-tell-agent-helpers.mjs';

const HOUR = 3_600_000;
const T0 = new Date(2026, 11, 15, 10).getTime();
const ok = { lastAttemptAt: T0, lastSuccessAt: T0, nextAttemptAt: T0 + 1, failures: 0, error: null };

const OPEN_FEED = { url: 'https://news.example.com/feed', title: 'Harbour Notes', topic: 'Maritime' };
const HEALTH_FEED = { url: 'https://clinic-news.example.com/feed', title: 'Daily Health', topic: 'Health' };
const MAIL_HOME = { id: 'a'.repeat(12), type: 'mail', label: 'Personal' };
const MAIL_WORK = { id: 'b'.repeat(12), type: 'mail', label: 'Work' };
const CLAUDE = { type: 'cli', cli: 'claude', model: 'default' };
const OLLAMA = { type: 'local', server: 'ollama', model: 'qwen3:8b' };

async function tempDir(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-l5-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

function readDbTable(dataDir, table) {
  const db = new DatabaseSync(path.join(dataDir, 'counterphase.db'), { readOnly: true });
  try {
    return db.prepare(`SELECT * FROM ${table}`).all();
  } finally {
    db.close();
  }
}

async function setUpAi(t, { feeds = [OPEN_FEED, HEALTH_FEED], ai = { type: 'none' }, aiBackup = null, askClaude, askLocal, clock = { at: T0 } } = {}) {
  const dataDir = await tempDir(t);
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  const config = { format: CONFIG_FORMAT, ai, ...(aiBackup ? { aiBackup } : {}), interests: { status: 'chosen', topics: ['Maritime'] }, accounts: null, feeds };
  const cloudCalls = [];
  const localCalls = [];
  const warnings = [];
  const defaultCloud = async (req) => {
    cloudCalls.push(req);
    const input = JSON.parse(req.prompt);
    return { text: JSON.stringify({ items: (input.items || []).map(({ n }) => ({ n, importance: 55, summary: `Summary ${n}.`, subjects: ['ferry'] })) }) };
  };
  const defaultLocal = async (req) => {
    localCalls.push(req);
    const input = JSON.parse(req.prompt);
    if (req.systemPrompt.includes('fixed local category label')) {
      return { text: JSON.stringify({ items: input.items.map(({ n }) => ({ n, label: 'work', confidence: 0.85 })) }) };
    }
    return { text: JSON.stringify({ items: (input.items || []).map(({ n }) => ({ n, importance: 55, summary: `Local summary ${n}.` })) }) };
  };
  const open = [];
  t.after(async () => {
    for (const running of open) await running.stop();
    await store.close();
  });
  const start = async () => {
    const running = await startFeature(
      createAiModule({
        askClaude: askClaude || defaultCloud,
        askLocal: askLocal || defaultLocal,
        tickMs: 5, quietMs: 0, minBatch: 1, settleMs: 0,
      }),
      {
        dataDir, store, readConfig: async () => structuredClone(config), getFeeds: async () => [...feeds], now,
        settings: new JsonFile(path.join(dataDir, 'ai.json'), { now }), onWarning: (msg) => warnings.push(msg),
      },
    );
    open.push(running);
    const call = (route, body, by = 'person') => running.routes.find((one) => `${one.method} ${one.path}` === route).handle({ body, by }).then((res) => res.body);
    return { ...running, call };
  };
  return { dataDir, store, config, clock, cloudCalls, localCalls, warnings, start };
}

// ---- 1. Privacy gate (fail closed) & purge on revocation -----------------------------------------

test('privacy gate fails closed for No AI mail, private items, and notes; revocation purges labels in DB and backups', async (t) => {
  const { dataDir, store, start } = await setUpAi(t, { feeds: [OPEN_FEED] });
  await store.upsertItems(`mail:${MAIL_HOME.id}`, [
    {
      externalId: 'm-home-1', kind: 'mail', sourceLabel: 'Personal',
      title: 'Monthly bank statement and mortgage invoice',
      author: 'Billing <billing@bank.example.com>', sender: 'billing@bank.example.com',
      folder: 'INBOX', thread: ['t-home-1'],
      body: 'Your direct debit payment due is £450.00.',
      publishedAt: T0 - HOUR,
    },
  ]);
  await store.upsertItems(`mail:${MAIL_WORK.id}`, [
    {
      externalId: 'm-work-1', kind: 'mail', sourceLabel: 'Work',
      title: 'Q4 roadmap and sprint planning',
      author: 'Alex <alex@acme.example.com>', sender: 'alex@acme.example.com',
      folder: 'INBOX', thread: ['t-work-1'],
      body: 'Please review the pull request and deliverables before stand-up.',
      publishedAt: T0 - HOUR,
    },
  ]);
  await store.recordFetch(OPEN_FEED.url, [
    {
      guid: 'f-money-1', url: 'https://news.example.com/1',
      title: 'Tax return and pension invoice guide',
      excerpt: 'How direct debit and council tax billing statements work.',
      body: 'How direct debit and council tax billing statements work for households.',
      publishedAt: T0 - HOUR,
    },
  ], ok);

  // Open only MAIL_WORK; MAIL_HOME stays at default No AI.
  await store.choose([['account', `mail:${MAIL_WORK.id}`, { ai: 'agent' }]], { by: 'person' });

  const running = await start();
  const allItems = store.listItems([OPEN_FEED]);
  const homeMail = allItems.find((x) => x.title === 'Monthly bank statement and mortgage invoice');
  const workMail = allItems.find((x) => x.title === 'Q4 roadmap and sprint planning');
  const feedItem = allItems.find((x) => x.title === 'Tax return and pension invoice guide');
  assert.ok(homeMail && workMail && feedItem);

  // Add an explicit rule matching the No AI mail's sender: privacy gate MUST still block it!
  await running.call('POST /api/ai/labels/rules', { matchType: 'sender', value: 'billing@bank.example.com', label: 'money' });

  const before = (await running.call('GET /api/ai/labels')).labels;
  const byId = (list) => new Map(list.map((entry) => [entry.id, entry]));
  assert.equal(byId(before.items).get(homeMail.id), undefined, 'No AI mail gets no label even with explicit rule');
  assert.equal(byId(before.items).get(workMail.id)?.label, 'work');
  assert.equal(byId(before.items).get(feedItem.id)?.label, 'money');

  // Verify SQLite stores ONLY IDs, label, confidence, action, date (no text copied).
  await running.stop();
  const rows = readDbTable(dataDir, 'local_labels');
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ['action', 'at', 'confidence', 'id', 'label', 'rule_id']);
    assert.ok(!JSON.stringify(row).includes('roadmap') && !JSON.stringify(row).includes('mortgage') && !JSON.stringify(row).includes('billing'));
  }

  // Create a backup copy containing the labels so we verify revocation purges backups too.
  const backupDir = path.join(dataDir, 'backups', 'daily', '2026-12-15');
  await fs.mkdir(backupDir, { recursive: true });
  const liveDb = new DatabaseSync(path.join(dataDir, 'counterphase.db'), { readOnly: true });
  await copyDatabase(liveDb, path.join(backupDir, 'counterphase.db'));
  liveDb.close();
  assert.equal(readDbTable(backupDir, 'local_labels').length, 2);

  const running2 = await start();
  // Revocation 1: set Work mail account back to No AI -> must purge workMail label in live DB and backup.
  await store.choose([['account', `mail:${MAIL_WORK.id}`, { ai: 'none' }]], { by: 'person' });
  await until(() => readDbTable(backupDir, 'local_labels').every((r) => r.id !== workMail.id), 'backup purged after No AI');
  assert.equal(byId((await running2.call('GET /api/ai/labels')).labels.items).get(workMail.id), undefined);
  assert.ok(readDbTable(dataDir, 'local_labels').every((r) => r.id !== workMail.id));

  // Revocation 2: mark feed item private -> must purge feedItem label in live DB and backup.
  await store.choose([['mark', feedItem.id, { at: T0, by: 'person' }]], { by: 'person' });
  await until(() => readDbTable(backupDir, 'local_labels').every((r) => r.id !== feedItem.id), 'backup purged after private mark');
  assert.equal(byId((await running2.call('GET /api/ai/labels')).labels.items).get(feedItem.id), undefined);
  assert.equal(readDbTable(dataDir, 'local_labels').length, 0);

  // Revocation 3: remove a source -> must purge labels for that source's items.
  await store.choose([['account', `mail:${MAIL_WORK.id}`, { ai: 'agent' }]], { by: 'person' });
  assert.equal(byId((await running2.call('GET /api/ai/labels')).labels.items).get(workMail.id)?.label, 'work');
  await store.removeSource(`mail:${MAIL_WORK.id}`);
  assert.equal(byId((await running2.call('GET /api/ai/labels')).labels.items).get(workMail.id), undefined);
  assert.equal(readDbTable(dataDir, 'local_labels').length, 0);
});

// ---- 2. Optional local model resolves ambiguous items; NEVER falls back to cloud -----------------

test('ambiguous items use an already-configured local model only and never fall back to cloud', async (t) => {
  // Case A: Cloud AI ONLY (Claude) — ambiguous item must NEVER invoke Claude for localLabels!
  const cloudOnly = await setUpAi(t, { feeds: [OPEN_FEED], ai: CLAUDE });
  await cloudOnly.store.recordFetch(OPEN_FEED.url, [
    {
      guid: 'ambig-1', url: 'https://news.example.com/ambig-1',
      title: 'Notes from Tuesday afternoon',
      excerpt: 'We discussed the draft invoice and sprint planning for next week.',
      body: 'We discussed the draft invoice and sprint planning for next week.',
      publishedAt: T0 - HOUR,
    },
  ], ok);
  const runCloudOnly = await cloudOnly.start();
  await until(() => cloudOnly.cloudCalls.length > 0, 'normal cloud read call ran');
  // Every cloud call must be for `read` (ranking/summary), NEVER `localLabels`, and must NEVER mention local labels!
  for (const call of cloudOnly.cloudCalls) {
    assert.ok(!call.systemPrompt.includes('fixed local category label'), 'cloud AI must never be called for localLabels');
    assert.ok(!call.prompt.includes('local_labels') && !call.prompt.includes('localLabels'));
  }
  const cloudLabels = (await runCloudOnly.call('GET /api/ai/labels')).labels;
  assert.equal(cloudLabels.items[0].label, 'unknown');
  assert.equal(cloudLabels.items[0].action, 'rule');
  await runCloudOnly.stop();

  // Case B: Local model (Ollama) configured alongside cloud main AI -> local model resolves ambiguous item.
  const withLocal = await setUpAi(t, { feeds: [OPEN_FEED], ai: CLAUDE, aiBackup: OLLAMA });
  await withLocal.store.recordFetch(OPEN_FEED.url, [
    {
      guid: 'ambig-2', url: 'https://news.example.com/ambig-2',
      title: 'Following up on Thursday',
      excerpt: 'Sharing the draft invoice and sprint planning notes before our team meets next week.',
      body: 'Sharing the draft invoice and sprint planning notes before our team meets next week.',
      publishedAt: T0 - HOUR,
    },
  ], ok);
  const runLocal = await withLocal.start();
  await until(() => withLocal.localCalls.length > 0, 'local model resolved ambiguous item');
  await until(async () => (await runLocal.call('GET /api/ai/labels')).labels.items[0]?.action === 'local-model', 'label updated by local model');
  const resolved = (await runLocal.call('GET /api/ai/labels')).labels.items[0];
  assert.equal(resolved.label, 'work');
  assert.equal(resolved.confidence, 0.85);
  assert.equal(resolved.action, 'local-model');
  await runLocal.stop();

  // Case C: Local model fails -> NEVER falls back to cloud AI!
  const failingLocal = await setUpAi(t, {
    feeds: [OPEN_FEED],
    ai: CLAUDE,
    aiBackup: OLLAMA,
    askLocal: async () => { throw new Error('Ollama offline'); },
  });
  await failingLocal.store.recordFetch(OPEN_FEED.url, [
    {
      guid: 'ambig-3', url: 'https://news.example.com/ambig-3',
      title: 'Quick check-in',
      excerpt: 'Let me know what you think about the draft invoice and roadmap for Friday.',
      body: 'Let me know what you think about the draft invoice and roadmap for Friday.',
      publishedAt: T0 - HOUR,
    },
  ], ok);
  const runFail = await failingLocal.start();
  await new Promise((resolve) => setTimeout(resolve, 120));
  for (const call of failingLocal.cloudCalls) {
    assert.ok(!call.systemPrompt.includes('fixed local category label'), 'must never fall back to cloud when local model fails');
  }
  const stillUnknown = (await runFail.call('GET /api/ai/labels')).labels.items[0];
  assert.equal(stillUnknown.label, 'unknown');
});

// ---- 3. No leak into cloud prompts, agent tools, agent HTTP routes, or logs ----------------------

test('local labels never leak into cloud prompts, MCP agent tools, agent status, or logs', async (t) => {
  const cloudPrompts = [];
  const logLines = [];
  for (const fn of ['log', 'info', 'warn', 'error']) t.mock.method(console, fn, (...args) => logLines.push(args.join(' ')));

  const askClaude = async ({ systemPrompt, prompt }) => {
    cloudPrompts.push(`${systemPrompt}\n${prompt}`);
    const input = JSON.parse(prompt);
    return { text: JSON.stringify({ items: (input.items || []).map(({ n }) => ({ n, importance: 60, summary: 'Plain summary.', subjects: ['ferry'] })) }) };
  };
  const credentials = fakeCredentials();
  const customModules = MODULES.map((mod) => {
    if (mod.id === 'ai') return createAiModule({ askClaude, credentials, checkKey: async () => {}, tickMs: 10, quietMs: 0, minBatch: 1, settleMs: 0 });
    if (mod.id === 'mail') return createMailModule({ credentials });
    return mod;
  });

  const app = await openReaders(t, { feeds: [OPEN_FEED, HEALTH_FEED], accounts: [MAIL_HOME], modules: customModules });
  await app.store.recordFetch(OPEN_FEED.url, [
    {
      guid: 'pub-1', url: 'https://news.example.com/pub-1',
      title: 'Coastal ferry timetable update',
      excerpt: 'The autumn ferry schedule starts next Monday with two extra crossings.',
      body: 'The autumn ferry schedule starts next Monday with two extra crossings along the coast.',
      publishedAt: T0 - HOUR,
    },
  ], ok);
  await app.store.recordFetch(HEALTH_FEED.url, [
    {
      guid: 'pub-health-1', url: 'https://clinic-news.example.com/h1',
      title: 'Clinic appointment and prescription notice',
      excerpt: 'NHS blood test and repeat prescription schedule updated.',
      body: 'NHS blood test and repeat prescription schedule updated for local clinics.',
      publishedAt: T0 - HOUR,
    },
  ], ok);
  await app.person('/api/choices/account', { account: MAIL_HOME.id, ai: 'agent' });
  await app.store.upsertItems(`mail:${MAIL_HOME.id}`, [
    {
      externalId: 'm-fam-1', kind: 'mail', sourceLabel: 'Personal',
      title: 'Sunday catch-up',
      author: 'Claire <claire@example.com>', sender: 'claire@example.com',
      folder: 'INBOX', thread: ['t-c1'],
      body: 'See you at 5pm on Sunday.',
      publishedAt: T0 - HOUR,
    },
  ]);

  // Create explicit sensitive rule (person-only)
  const addRes = await app.person('/api/ai/labels/rules', { matchType: 'sender', value: 'claire@example.com', label: 'family' });
  assert.equal(addRes.status, 200);
  const labelsRes = await app.person('/api/ai/labels');
  assert.equal(labelsRes.status, 200);
  const labelsData = JSON.parse(labelsRes.text).labels;
  assert.ok(labelsData.counts.family >= 1 && labelsData.counts.health >= 1);

  // Enable cloud AI and trigger ranking/summary cloud prompt
  const config = createConfigFile(app.dataDir);
  await config.write({ ...(await config.read()), ai: CLAUDE });
  await app.person('/api/items');
  await until(() => cloudPrompts.length > 0, 'cloud AI prompt sent');

  // 1. Cloud prompts must NEVER contain local labels or explicit label rule values/IDs
  const allCloud = cloudPrompts.join('\n');
  assert.ok(!allCloud.includes('localLabels') && !allCloud.includes('local_labels') && !allCloud.includes('person-rule'));
  // Claire's mail is in an account shared with the agent, so a mail job (sorting, parcel tracking) and the Brief may send it.
  // What must never go is the label or the person's label rule: no prompt that carries her address may carry those.
  for (const sent of cloudPrompts.filter((one) => one.includes('claire@example.com'))) {
    assert.ok(!/family|localLabels|local_labels|person-rule|label rule/i.test(sent), 'a prompt with the mail must not carry its label or the rule');
    assert.ok(/email|mail|^Write a personal English briefing/i.test(sent.split('\n')[0]), 'only a mail job or the Brief may send the mail');
  }

  // 2. Agent HTTP calls to label routes must be rejected with 403
  for (const [method, route, body] of [
    ['GET', '/api/ai/labels'],
    ['POST', '/api/ai/labels/off', { off: true }],
    ['POST', '/api/ai/labels/clear', {}],
    ['POST', '/api/ai/labels/rules', { matchType: 'domain', value: 'evil.example.com', label: 'work' }],
    ['POST', '/api/ai/labels/rules/remove', { id: labelsData.rules[0].id }],
  ]) {
    const res = method === 'GET' ? await app.agent(route) : await app.agent(route, body);
    assert.equal(res.status, 403, `${method} ${route} must reject agents`);
  }

  // 3. Agent snapshot & AI status must NOT expose localLabels
  const agentItems = JSON.parse((await app.agent('/api/items')).text);
  assert.equal(agentItems.modules?.ai?.localLabels, undefined, 'agent snapshot must not include localLabels');
  for (const item of agentItems.items) {
    assert.equal(item.localLabel, undefined, 'items must not expose localLabel');
  }
  const agentStatus = JSON.parse((await app.agent('/api/ai/status')).text);
  assert.equal(agentStatus.status?.localLabels, undefined, 'agent /api/ai/status must not include localLabels');

  // 4. MCP agent tools must NEVER leak local labels
  const mcp = connect(t, app.dataDir);
  const mcpOutputs = [];
  for (const [tool, args] of [
    ['feed_overview', {}],
    ['list_items', { status: 'any', limit: 50 }],
    ['search_items', { query: 'clinic' }],
    ['list_settings', {}],
  ]) {
    const out = await mcp.call(tool, args);
    mcpOutputs.push(out.text);
  }
  const firstId = agentItems.items[0]?.id;
  if (firstId) mcpOutputs.push((await mcp.call('open_item', { id: firstId })).text);
  const joinedMcp = mcpOutputs.join('\n');
  assert.ok(!joinedMcp.includes('person-rule') && !joinedMcp.includes('local_labels') && !joinedMcp.includes('lr-'));
  assert.ok(!joinedMcp.includes('"confidence"'));

  // 5. Logs must not contain local label records
  const joinedLogs = [...logLines, ...app.warnings].join('\n');
  assert.ok(!joinedLogs.includes('person-rule') && !joinedLogs.includes('local_labels'));
});

// ---- 4. Sensitive label limits (never wider taste, never infer kinship) --------------------------

test('sensitive labels (health, money, family) never teach wider taste and never infer kinship', async (t) => {
  const { store, start } = await setUpAi(t, { feeds: [HEALTH_FEED] });
  await store.choose([['account', `mail:${MAIL_HOME.id}`, { ai: 'agent' }]], { by: 'person' });

  // 5 emails from Morgan talking about family dinner -> each gets item-level `family` label (`action: 'rule'`).
  const familyMails = Array.from({ length: 5 }, (_, i) => ({
    externalId: `fam-${i}`, kind: 'mail', sourceLabel: 'Personal',
    title: `Family dinner on Sunday #${i}`,
    author: 'Morgan <morgan@example.com>', sender: 'morgan@example.com',
    folder: 'INBOX', thread: [`t-fam-${i}`],
    body: 'Looking forward to the family dinner and kids club pickup.',
    publishedAt: T0 - (i + 2) * HOUR,
  }));
  // 6th email from the SAME sender with neutral content -> must NOT infer kinship!
  const neutralFromMorgan = {
    externalId: 'fam-neutral', kind: 'mail', sourceLabel: 'Personal',
    title: 'Quick question about the book',
    author: 'Morgan <morgan@example.com>', sender: 'morgan@example.com',
    folder: 'INBOX', thread: ['t-fam-neutral'],
    body: 'Did you get a chance to read chapter three?',
    publishedAt: T0 - HOUR,
  };
  await store.upsertItems(`mail:${MAIL_HOME.id}`, [...familyMails, neutralFromMorgan]);

  // 4 health feed items that the person saves/marks mattered -> must NOT teach wider taste topics/subjects!
  await store.recordFetch(HEALTH_FEED.url, Array.from({ length: 4 }, (_, i) => ({
    guid: `h-${i}`, url: `https://clinic-news.example.com/${i}`,
    title: `Clinic blood test and prescription update ${i}`,
    author: 'Dr Pat Rivera',
    excerpt: 'NHS pharmacy prescription and dental appointment details.',
    body: 'NHS pharmacy prescription and dental appointment details for patients.',
    publishedAt: T0 - (i + 1) * HOUR,
  })), ok);

  const running = await start();
  const labels = (await running.call('GET /api/ai/labels')).labels;
  const byId = new Map(labels.items.map((e) => [e.id, e]));
  const items = store.listItems([HEALTH_FEED]);
  const neutralItem = items.find((x) => x.title === 'Quick question about the book');
  const firstFamItem = items.find((x) => x.title === 'Family dinner on Sunday #0');
  const healthItems = items.filter((x) => x.title.startsWith('Clinic blood test and prescription update'));
  assert.equal(healthItems.length, 4);

  assert.equal(byId.get(firstFamItem.id)?.label, 'family');
  assert.equal(byId.get(firstFamItem.id)?.action, 'rule');
  assert.equal(byId.get(neutralItem.id)?.label, 'unknown', 'family content on earlier items must NEVER infer kinship for later items');
  assert.equal(labels.rules.length, 0, 'no family rule may ever be auto-created');

  // Only when the person explicitly confirms Morgan as family does the neutral mail get `family`.
  await running.call('POST /api/ai/labels/rules', { matchType: 'sender', value: 'morgan@example.com', label: 'family' });
  const afterConfirm = new Map((await running.call('GET /api/ai/labels')).labels.items.map((e) => [e.id, e]));
  assert.equal(afterConfirm.get(neutralItem.id)?.label, 'family');
  assert.equal(afterConfirm.get(neutralItem.id)?.action, 'person-rule');

  // Sensitive-labelled feed items must NOT teach wider taste topics, creators, or subjects.
  for (const h of healthItems) {
    assert.equal(afterConfirm.get(h.id)?.label, 'health');
    await running.call('POST /api/ai/mattered', { id: h.id });
  }
  const taste = (await running.call('GET /api/ai/taste')).taste;
  assert.ok(!taste.lines.some((line) => ['topic', 'here', 'subject', 'creator'].includes(line.type)), 'sensitive items must never teach topic/creator/subject taste');
  assert.ok(!JSON.stringify(taste).toLowerCase().includes('dr pat rivera'));
});

// ---- 5. Person controls: Labels on/off, Clear labels, and L1 Turn learning off / Reset -----------

test('Labels on/off, Clear labels, Turn learning off, Reset learning, and Settings UI / agent safety', async (t) => {
  const { dataDir, store, clock, start } = await setUpAi(t, { feeds: [OPEN_FEED] });
  await store.recordFetch(OPEN_FEED.url, [
    {
      guid: 'w-1', url: 'https://news.example.com/w1',
      title: 'Quarterly review and product roadmap',
      excerpt: 'Sprint planning deliverables and stakeholder agenda.',
      body: 'Sprint planning deliverables and stakeholder agenda.',
      publishedAt: T0 - HOUR,
    },
  ], ok);

  let running = await start();
  // Default is ON (per Astra).
  let view = (await running.call('GET /api/ai/labels')).labels;
  assert.equal(view.off, false);
  assert.equal(view.counts.work, 1);

  // Add an explicit rule.
  const added = await running.call('POST /api/ai/labels/rules', { matchType: 'domain', value: 'news.example.com', label: 'work' });
  assert.equal(added.labels.rules.length, 1);

  // Clear labels wipes stored labels while keeping explicit rules.
  clock.at = T0 + 1000;
  const cleared = await running.call('POST /api/ai/labels/clear', {});
  assert.equal(cleared.labels.total, 0);
  assert.equal(cleared.labels.rules.length, 1, 'Clear labels keeps explicit rules');
  assert.equal(readDbTable(dataDir, 'local_labels').length, 0);

  // New item arriving after Clear gets labelled.
  clock.at = T0 + 2000;
  await store.recordFetch(OPEN_FEED.url, [
    {
      guid: 'w-2', url: 'https://news.example.com/w2',
      title: 'Sprint retro notes',
      excerpt: 'Meeting agenda for the release.',
      body: 'Meeting agenda for the release.',
      publishedAt: T0 + 2000,
    },
  ], ok);
  view = (await running.call('GET /api/ai/labels')).labels;
  assert.equal(view.total, 1);

  // Turn Local labels OFF -> suppresses labels and persists across restart; rules stay.
  await running.call('POST /api/ai/labels/off', { off: true });
  assert.equal((await running.call('GET /api/ai/labels')).labels.off, true);
  assert.equal((await running.call('GET /api/ai/labels')).labels.total, 0);
  assert.equal((await running.call('GET /api/ai/labels')).labels.rules.length, 1);
  await running.stop();
  running = await start();
  assert.equal((await running.call('GET /api/ai/labels')).labels.off, true);
  await running.call('POST /api/ai/labels/off', { off: false });

  // Remove explicit rule so we test automatic labelling under L1 Turn learning off.
  const ruleId = (await running.call('GET /api/ai/labels')).labels.rules[0].id;
  await running.call('POST /api/ai/labels/rules/remove', { id: ruleId });

  // L1 Turn learning off -> stops automatic labelling & suppresses inferred labels; no backfill on resume.
  await running.call('POST /api/ai/learning/off', { off: true });
  clock.at = T0 + 5000;
  await store.recordFetch(OPEN_FEED.url, [
    {
      guid: 'while-off', url: 'https://news.example.com/while-off',
      title: 'Invoice and bank statement due',
      excerpt: 'Monthly mortgage payment due.',
      body: 'Monthly mortgage payment due.',
      publishedAt: T0 + 5000,
    },
  ], ok);
  const offItem = store.listItems([OPEN_FEED]).find((x) => x.title === 'Invoice and bank statement due');
  const whileOff = (await running.call('GET /api/ai/labels')).labels;
  assert.equal(whileOff.learningOff, true);
  assert.equal(whileOff.total, 0, 'inferred labels are hidden while learning is off');
  assert.ok(!readDbTable(dataDir, 'local_labels').some((r) => r.id === offItem.id), 'items arriving while Off are not labelled');

  await running.call('POST /api/ai/learning/off', { off: false });
  assert.ok(!readDbTable(dataDir, 'local_labels').some((r) => r.id === offItem.id), 'items from while Off are not silently backfilled');

  // Re-add an explicit rule, then L1 Reset learning -> clears stored labels while keeping explicit rules!
  await running.call('POST /api/ai/labels/rules', { matchType: 'sender', value: 'sam@example.com', label: 'family' });
  clock.at = T0 + 10_000;
  await running.call('POST /api/ai/learning/reset', {});
  assert.equal(readDbTable(dataDir, 'local_labels').length, 0, 'Reset learning clears local_labels');
  const afterReset = (await running.call('GET /api/ai/labels')).labels;
  assert.equal(afterReset.total, 0);
  assert.equal(afterReset.rules.length, 1, 'Reset learning keeps explicit label rules');

  // Agent safety table & owner CLOSED checks
  for (const act of ['load-labels', 'clear-labels', 'remove-label-rule']) assert.equal(PRESS[act], 'person', act);
  assert.equal(FORMS['label-rule-form'], 'person');
  assert.match(CLOSED, /\.labels-section/);

  // Settings UI renders Local labels switch, Clear labels, label rules, and updated Settings wording
  const snapshot = {
    greeting: 'Good morning',
    briefDateLabel: 'Tuesday 15 December',
    atAGlance: '',
    items: [],
    ai: running.status({ name: 'person' }),
  };
  const client = createStore(
    {
      getInfo: () => ({ mode: 'server', label: 'Test', capabilities: { writable: true } }),
      load: async () => snapshot,
      sync: async () => snapshot,
      saveItems: async () => {},
      reset: async () => snapshot,
      callFeature: async (route, body) => running.call(`${route === '/api/ai/labels' || route === '/api/ai/taste' ? 'GET' : 'POST'} ${route}`, body),
    },
    { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null },
  );
  await client.init();
  client.openSetting('you');
  await until(() => Boolean(client.getState().localLabels?.data && client.getState().taste?.data), 'loaded taste and labels');
  const html = renderSettings(client.getState());
  assert.match(html, /id="setting-you\.labels"[\s\S]*Labels/);
  assert.match(html, /id="setting-you\.labelRules"[\s\S]*Label rules[\s\S]*id="clear-labels"[\s\S]*Clear labels[\s\S]*sam@example\.com[\s\S]*id="label-rule-form"/);
  assert.match(html, /What you ask for always wins over this\. Nothing is learnt from private items, and Counterphase never learns interests around health, religion, politics, money or relationships\. Health, money and family labels are kept as codes on this computer for that item and your own rules only — and for private or No AI items, labels are computed locally by rules, never stored, and never sent to the cloud or to your agent\./);
});
