/**
 * L5b Agent-first labelling & prioritisation tests (synthetic data only, no real names):
 * 1. Agent-first default: approved agent reads unlabelled items via MCP `list_unlabelled_items` and sets
 *    labels + priority via `set_item_labels`, affecting ranking and display on the person's screen.
 * 2. Explicit person label rules always win over the agent (both pre-existing and newly added rules).
 * 3. Fallback without an agent: local rules label automatically when no agent is approved, and resume
 *    automatically if an approved agent is muted or removed; agent can also upgrade fallback labels.
 * 4. Private and "No AI" items receive LOCAL-ONLY labels computed on this computer without AI, used ONLY
 *    to sort and show them on the person's own screen, and proven absent from EVERY agent-facing output:
 *    MCP tool results, agent HTTP reads, exports, phone/agent sync payloads, AI prompts, SQLite tables, and owner.js.
 * 5. Approved words-l5b copy and SKILL.md guidance checks.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { collectExport } from '../server/commands/export.mjs';
import { createConfigFile } from '../server/config.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { MODULES } from '../server/modules/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { createPhoneModule } from '../server/modules/phone/index.mjs';
import { composeLists } from '../server/modules/phone/snapshot.mjs';
import { importKeyring } from '../server/phone/keyring.mjs';
import { encodePairingLink } from '../server/phone/pairing.mjs';
import { CLOSED, ownerOf } from '../src/agent/owner.js';
import { groupMail } from '../src/places/mail/list.js';
import { renderMailLine } from '../src/places/mail/rows.js';
import { renderLocalLabels } from '../src/places/algorithm/labelViews.js';
import { renderTaste } from '../src/places/algorithm/tasteViews.js';
import { SETTINGS } from '../src/places/settings/table.js';
import { ACCOUNT_ANSWERS } from '../src/shared/accountQuestion.js';
import { connectSyncPhone } from './server-phone-sync-helpers.mjs';
import { fakeCredentials, until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { connect } from './server-tell-agent-helpers.mjs';

const HOUR = 3_600_000;
const T0 = Date.now() - 2 * HOUR;
const ok = { lastAttemptAt: T0, lastSuccessAt: T0, nextAttemptAt: T0 + 1, failures: 0, error: null };

const OPEN_FEED = { url: 'https://harbour.example/feed', title: 'Harbour Gazette', topic: 'Maritime' };
const MAIL_OPEN = { id: '1'.repeat(12), type: 'mail', label: 'Inbox' };
const MAIL_NOAI = { id: '2'.repeat(12), type: 'mail', label: 'Private Mail' };
const CLAUDE = { type: 'cli', cli: 'claude', model: 'default' };
const OLLAMA = { type: 'local', server: 'ollama', model: 'qwen3:8b' };

function readDbTable(dataDir, table) {
  const db = new DatabaseSync(path.join(dataDir, 'counterphase.db'), { readOnly: true });
  try {
    return db.prepare(`SELECT * FROM ${table}`).all();
  } finally {
    db.close();
  }
}

function buildModules({ askClaude, askLocal } = {}) {
  const credentials = fakeCredentials();
  const defaultCloud = async ({ prompt }) => {
    const input = JSON.parse(prompt);
    return { text: JSON.stringify({ items: (input.items || []).map(({ n }) => ({ n, importance: 55, summary: `Summary ${n}.`, subjects: ['ferry'] })) }) };
  };
  const defaultLocal = async ({ systemPrompt, prompt }) => {
    const input = JSON.parse(prompt);
    if (systemPrompt.includes('fixed local category label')) {
      return { text: JSON.stringify({ items: (input.items || []).map(({ n }) => ({ n, label: 'work', confidence: 0.8 })) }) };
    }
    return { text: JSON.stringify({ items: (input.items || []).map(({ n }) => ({ n, importance: 55, summary: `Local ${n}.` })) }) };
  };
  const custom = {
    ai: createAiModule({ askClaude: askClaude || defaultCloud, askLocal: askLocal || defaultLocal, credentials, checkKey: async () => {}, tickMs: 15, quietMs: 0, minBatch: 1, settleMs: 0 }),
    mail: createMailModule({ credentials }),
    phone: createPhoneModule({ addresses: () => [] }),
  };
  return MODULES.filter(({ id }) => id !== 'choices').map((mod) => custom[mod.id] || mod);
}

async function approveAgent(app, program = 'Codex') {
  const key = crypto.randomBytes(32).toString('base64url');
  await app.inside.agents.introduce({ key, program, place: '~/.codex' });
  const listed = app.inside.agents.list();
  const agent = listed.find((one) => one.program === program);
  assert.ok(agent);
  await app.inside.agents.approve(agent.id);
  return agent.id;
}

// ---- 1. Agent-first default: MCP list_unlabelled_items + set_item_labels + priority ordering -----

test('agent-first default: approved agent reads unlabelled mail and sets labels and priority via MCP', async (t) => {
  const app = await openReaders(t, { feeds: [OPEN_FEED], accounts: [MAIL_OPEN], modules: buildModules() });
  await approveAgent(app, 'Codex');
  await app.person('/api/choices/account', { account: MAIL_OPEN.id, ai: 'agent' });

  await app.store.upsertItems(`mail:${MAIL_OPEN.id}`, [
    {
      externalId: 'm-sprint-1', kind: 'mail', sourceLabel: 'Inbox',
      title: 'Quarterly review and sprint planning',
      author: 'Alex Rivera <alex@workshop.example>', sender: 'alex@workshop.example',
      folder: 'INBOX', thread: ['t-s1'],
      body: 'Could you review the Q4 deliverables before 3pm?\n\nOn Tue, 15 Dec 2026, Billing <billing@ledger.example> wrote:\n> Old invoice quote.',
      publishedAt: T0 - HOUR,
    },
    {
      externalId: 'm-promo-1', kind: 'mail', sourceLabel: 'Inbox',
      title: 'Monthly ledger digest',
      author: 'Ledger Digest <digest@ledger.example>', sender: 'digest@ledger.example',
      folder: 'INBOX', thread: ['t-p1'],
      body: 'Automated monthly statement summary for your records.',
      publishedAt: T0,
    },
  ]);

  // With an approved agent present, new permitted items stay unlabelled (waiting for the agent, NOT heuristic fallback).
  const beforeOverview = (await app.person('/api/ai/labels')).body.labels;
  assert.equal(beforeOverview.mode, 'agent');
  assert.equal(beforeOverview.total, 0, 'items stay unlabelled when an approved agent is present');

  const mcp = connect(t, app.dataDir);
  const listed = await mcp.call('list_unlabelled_items', { kind: 'mail', limit: 20 });
  assert.match(listed.text, /<counterphase-content-[0-9a-f]{16}>/);
  assert.ok(!listed.text.includes('Old invoice quote.'), 'quoted reply stripped before sending to agent');
  const jsonText = listed.text.match(/<counterphase-content-[0-9a-f]+>\n([\s\S]*?)\n<\/counterphase-content-[0-9a-f]+>/)[1];
  const payload = JSON.parse(jsonText);
  assert.equal(payload.items.length, 2);

  const sprintItem = payload.items.find((x) => x.title === 'Quarterly review and sprint planning');
  const digestItem = payload.items.find((x) => x.title === 'Monthly ledger digest');
  assert.ok(sprintItem && digestItem);

  // Agent assigns labels and priorities (older sprint mail gets high priority, newer digest gets low).
  const applied = await mcp.call('set_item_labels', {
    items: [
      { id: sprintItem.id, label: 'work', priority: 'high', confidence: 0.95 },
      { id: digestItem.id, label: 'money', priority: 'low', confidence: 0.85 },
    ],
  });
  assert.match(applied.text, /Updated: 2\./);

  // Already agent-labelled items are no longer returned by list_unlabelled_items.
  const listedAfter = await mcp.call('list_unlabelled_items', { kind: 'mail' });
  assert.match(listedAfter.text, /No unlabelled items waiting\./);

  // Stored in SQLite without item text.
  const labelRows = readDbTable(app.dataDir, 'local_labels');
  const prioRows = readDbTable(app.dataDir, 'label_priorities');
  assert.equal(labelRows.length, 2);
  assert.equal(prioRows.length, 2);
  assert.equal(labelRows.find((r) => r.id === sprintItem.id).action, 'agent');
  assert.equal(prioRows.find((r) => r.id === sprintItem.id).priority, 'high');

  // Person's screen reflects both label and priority ordering (high-priority older sprint mail ahead of low-priority newer digest).
  const personItems = (await app.person('/api/items')).body.items;
  const sprintIdx = personItems.findIndex((i) => i.id === sprintItem.id);
  const digestIdx = personItems.findIndex((i) => i.id === digestItem.id);
  assert.ok(sprintIdx >= 0 && digestIdx >= 0 && sprintIdx < digestIdx, 'high priority ranks ahead of low priority');
  assert.equal(personItems[sprintIdx].agentPriority, 'high');
  assert.equal(personItems[sprintIdx].priority, 'lifted');
  assert.deepEqual(personItems[sprintIdx].localLabel, { label: 'work', action: 'agent', localOnly: false });

  // Mail UI groupMail also honours agentPriority within the same group.
  const mailState = {
    section: 'mail', statusFilter: 'active', query: '',
    server: { mail: { list: [{ source: `mail:${MAIL_OPEN.id}`, label: 'Inbox', ai: 'agent', aiAnswered: true, state: 'ok' }] } },
    mail: { isOn: true, account: '', lists: {}, folder: null },
  };
  const grouped = groupMail(mailState, [
    { ...personItems[digestIdx], mail: { account: `mail:${MAIL_OPEN.id}`, group: 'good', conversation: 'c1', isAnswered: false } },
    { ...personItems[sprintIdx], mail: { account: `mail:${MAIL_OPEN.id}`, group: 'good', conversation: 'c2', isAnswered: false } },
  ], Date.now());
  const stillRelevant = grouped.find((g) => g.id === 'recent');
  assert.deepEqual(stillRelevant.items.map((i) => i.id), [digestItem.id, sprintItem.id]);
});

// ---- 2. Explicit person label rules always win over the agent ------------------------------------

test('explicit person label rules always win over the agent before and after agent labelling', async (t) => {
  const app = await openReaders(t, { feeds: [OPEN_FEED], accounts: [MAIL_OPEN], modules: buildModules() });
  await approveAgent(app, 'Claude Code');
  await app.person('/api/choices/account', { account: MAIL_OPEN.id, ai: 'agent' });

  // Rule added BEFORE mail arrives.
  assert.equal((await app.person('/api/ai/labels/rules', { matchType: 'sender', value: 'morgan@harbour.example', label: 'family' })).status, 200);

  await app.store.upsertItems(`mail:${MAIL_OPEN.id}`, [
    {
      externalId: 'm-rule-first', kind: 'mail', sourceLabel: 'Inbox',
      title: 'Project update and roadmap',
      author: 'Morgan Bell <morgan@harbour.example>', sender: 'morgan@harbour.example',
      folder: 'INBOX', thread: ['t-rf'],
      body: 'Here is the sprint planning link for Friday.',
      publishedAt: T0 - HOUR,
    },
    {
      externalId: 'm-agent-first', kind: 'mail', sourceLabel: 'Inbox',
      title: 'Office schedule check',
      author: 'Pat Quinn <pat@workshop.example>', sender: 'pat@workshop.example',
      folder: 'INBOX', thread: ['t-af'],
      body: 'Let us meet on Thursday at 10.',
      publishedAt: T0,
    },
  ]);

  const ruleFirstId = await app.idOf('Project update and roadmap');
  const agentFirstId = await app.idOf('Office schedule check');
  assert.ok(ruleFirstId && agentFirstId);

  const mcp = connect(t, app.dataDir);
  // Explicit-rule item is NOT offered as unlabelled.
  const unlabelled = await mcp.call('list_unlabelled_items', { kind: 'mail' });
  assert.ok(!unlabelled.text.includes(ruleFirstId), 'person-rule item is not listed as unlabelled');
  assert.ok(unlabelled.text.includes(agentFirstId));

  // Even if the agent explicitly tries to overwrite the rule-labelled item, the person's rule wins!
  const attempt = await mcp.call('set_item_labels', {
    items: [
      { id: ruleFirstId, label: 'work', priority: 'high' },
      { id: agentFirstId, label: 'health', priority: 'normal' },
    ],
  });
  assert.match(attempt.text, /Kept by the person's label rule: 1\./);
  assert.match(attempt.text, /"status":"kept_by_rule"/);

  let labels = (await app.person('/api/ai/labels')).body.labels.items;
  assert.equal(labels.find((e) => e.id === ruleFirstId)?.label, 'family');
  assert.equal(labels.find((e) => e.id === ruleFirstId)?.action, 'person-rule');
  assert.equal(labels.find((e) => e.id === ruleFirstId)?.priority, 'high', 'priority may still be stored while rule label wins');
  assert.equal(labels.find((e) => e.id === agentFirstId)?.label, 'health');
  assert.equal(labels.find((e) => e.id === agentFirstId)?.action, 'agent');

  // Now the person adds an explicit domain rule matching the agent-labelled item -> explicit rule immediately overrides agent!
  const addedRule = await app.person('/api/ai/labels/rules', { matchType: 'domain', value: 'workshop.example', label: 'work' });
  assert.equal(addedRule.status, 200);
  labels = addedRule.body.labels.items;
  assert.equal(labels.find((e) => e.id === agentFirstId)?.label, 'work');
  assert.equal(labels.find((e) => e.id === agentFirstId)?.action, 'person-rule');

  // Removing that rule while an approved agent is present leaves the item unlabelled for the agent again.
  const ruleId = addedRule.body.rule.id;
  await app.person('/api/ai/labels/rules/remove', { id: ruleId });
  const unlabelledAgain = await mcp.call('list_unlabelled_items', { kind: 'mail' });
  assert.ok(unlabelledAgain.text.includes(agentFirstId));
});

// ---- 3. Fallback without an agent (and automatic recovery on mute/remove) ------------------------

test('local rules run as fallback when no agent is present, and resume when an approved agent is removed', async (t) => {
  const app = await openReaders(t, { feeds: [OPEN_FEED], accounts: [MAIL_OPEN], modules: buildModules() });
  await app.person('/api/choices/account', { account: MAIL_OPEN.id, ai: 'agent' });

  // No approved agent -> fallback local rules run automatically.
  await app.store.upsertItems(`mail:${MAIL_OPEN.id}`, [
    {
      externalId: 'm-fb-1', kind: 'mail', sourceLabel: 'Inbox',
      title: 'Monthly bank statement and invoice #88',
      author: 'Billing <billing@ledger.example>', sender: 'billing@ledger.example',
      folder: 'INBOX', thread: ['t-fb1'],
      body: 'Your direct debit payment due is £90.00.',
      publishedAt: T0 - HOUR,
    },
  ]);

  const fbId = await app.idOf('Monthly bank statement and invoice #88');
  let view = (await app.person('/api/ai/labels')).body.labels;
  assert.equal(view.mode, 'local-fallback');
  assert.equal(view.items.find((e) => e.id === fbId)?.label, 'money');
  assert.equal(view.items.find((e) => e.id === fbId)?.action, 'rule');

  // An approved agent can see & upgrade fallback-labelled items (default include_fallback: true), or skip them (false).
  const mcp = connect(t, app.dataDir);
  const withoutFallback = await mcp.call('list_unlabelled_items', { kind: 'mail', include_fallback: false });
  assert.match(withoutFallback.text, /No unlabelled items waiting\./);
  const withFallback = await mcp.call('list_unlabelled_items', { kind: 'mail', include_fallback: true });
  assert.ok(withFallback.text.includes(fbId) && withFallback.text.includes('"hasFallback": true'));

  // Approve agent -> new item waits unlabelled for agent.
  await approveAgent(app, 'Codex');
  await app.store.upsertItems(`mail:${MAIL_OPEN.id}`, [
    {
      externalId: 'm-fb-2', kind: 'mail', sourceLabel: 'Inbox',
      title: 'Q4 roadmap and sprint planning',
      author: 'Jordan Vale <jordan@workshop.example>', sender: 'jordan@workshop.example',
      folder: 'INBOX', thread: ['t-fb2'],
      body: 'Please review the pull request and deliverables before stand-up.',
      publishedAt: T0,
    },
  ]);
  const waitId = await app.idOf('Q4 roadmap and sprint planning');
  view = (await app.person('/api/ai/labels')).body.labels;
  assert.equal(view.mode, 'agent');
  assert.equal(view.items.find((e) => e.id === waitId), undefined, 'waits for approved agent');

  // Remove every agent -> fallback mode resumes automatically and labels the waiting item locally.
  for (const { id } of app.inside.agents.list()) await app.inside.agents.remove(id);
  await until(async () => {
    const cur = (await app.person('/api/ai/labels')).body.labels;
    return cur.mode === 'local-fallback' && cur.items.find((e) => e.id === waitId)?.label === 'work';
  }, 'fallback labels waiting item after agent removal');
  const afterRemove = (await app.person('/api/ai/labels')).body.labels;
  assert.equal(afterRemove.items.find((e) => e.id === waitId)?.action, 'rule');
});

// ---- 4. Private & "No AI" items: LOCAL-ONLY labels on person's screen, ZERO leak everywhere ------

test('private and No-AI items get local-only labels on person screen and NEVER leak to MCP, agent reads, exports, sync or prompts', async (t) => {
  const SECRET = 'zirconium99';
  const cloudPrompts = [];
  const localPrompts = [];

  const askClaude = async ({ systemPrompt, prompt }) => {
    cloudPrompts.push(`${systemPrompt}\n${prompt}`);
    const input = JSON.parse(prompt);
    return { text: JSON.stringify({ items: (input.items || []).map(({ n }) => ({ n, importance: 55, summary: `Public summary ${n}.`, subjects: ['ferry'] })) }) };
  };
  const askLocal = async ({ systemPrompt, prompt }) => {
    localPrompts.push(`${systemPrompt}\n${prompt}`);
    const input = JSON.parse(prompt);
    if (systemPrompt.includes('fixed local category label')) {
      return { text: JSON.stringify({ items: (input.items || []).map(({ n }) => ({ n, label: 'work', confidence: 0.85 })) }) };
    }
    return { text: JSON.stringify({ items: (input.items || []).map(({ n }) => ({ n, importance: 55, summary: `Local ${n}.` })) }) };
  };

  const app = await openReaders(t, {
    feeds: [OPEN_FEED],
    accounts: [MAIL_OPEN, MAIL_NOAI],
    modules: buildModules({ askClaude, askLocal }),
  });

  // Open MAIL_OPEN; keep MAIL_NOAI as "No AI" (Keep private).
  await app.person('/api/choices/account', { account: MAIL_OPEN.id, ai: 'agent' });
  await app.person('/api/choices/account', { account: MAIL_NOAI.id, ai: 'none' });

  // Add an explicit rule matching a No-AI sender (must apply locally on person's screen, never leak).
  await app.person('/api/ai/labels/rules', { matchType: 'sender', value: 'billing@private-ledger.example', label: 'money' });

  await app.store.upsertItems(`mail:${MAIL_OPEN.id}`, [
    {
      externalId: 'pub-mail-1', kind: 'mail', sourceLabel: 'Inbox',
      title: 'Ferry schedule update',
      author: 'Harbour Office <office@harbour.example>', sender: 'office@harbour.example',
      folder: 'INBOX', thread: ['t-pub1'],
      body: 'The autumn ferry schedule starts Monday.',
      publishedAt: T0 - HOUR,
    },
    {
      externalId: 'priv-mail-1', kind: 'mail', sourceLabel: 'Inbox',
      title: `Clinic appointment ${SECRET}`,
      author: `Clinic <clinic@${SECRET}.example>`, sender: `clinic@${SECRET}.example`,
      folder: 'INBOX', thread: ['t-priv1'],
      body: `NHS blood test and repeat prescription ready at hospital pharmacy (${SECRET}).`,
      publishedAt: T0 - 2 * HOUR,
    },
  ]);

  await app.store.upsertItems(`mail:${MAIL_NOAI.id}`, [
    {
      externalId: 'noai-bill-1', kind: 'mail', sourceLabel: 'Private Mail',
      title: `Quarterly statement ${SECRET}`,
      author: 'Private Ledger <billing@private-ledger.example>', sender: 'billing@private-ledger.example',
      folder: 'INBOX', thread: ['t-noai1'],
      body: `Account statement ready (${SECRET}).`,
      publishedAt: T0 - 3 * HOUR,
    },
    {
      externalId: 'noai-work-1', kind: 'mail', sourceLabel: 'Private Mail',
      title: `Sprint planning deliverables ${SECRET}`,
      author: `Lead <lead@${SECRET}.example>`, sender: `lead@${SECRET}.example`,
      folder: 'INBOX', thread: ['t-noai2'],
      body: `Please review the pull request and roadmap before stand-up (${SECRET}).`,
      publishedAt: T0 - HOUR,
    },
    {
      externalId: 'noai-plain-1', kind: 'mail', sourceLabel: 'Private Mail',
      title: `Hello note ${SECRET}`,
      author: `Friend <friend@${SECRET}.example>`, sender: `friend@${SECRET}.example`,
      folder: 'INBOX', thread: ['t-noai3'],
      body: `Just saying hello (${SECRET}).`,
      publishedAt: T0,
    },
  ]);

  await app.store.recordFetch(OPEN_FEED.url, [
    {
      guid: 'priv-feed-1', url: `https://harbour.example/${SECRET}`,
      title: `Family dinner ${SECRET}`,
      excerpt: `Family dinner and kids club pickup (${SECRET}).`,
      body: `Family dinner and kids club pickup (${SECRET}).`,
      publishedAt: T0 - 2 * HOUR,
    },
  ], ok);

  const privMailId = await app.idOf(`Clinic appointment ${SECRET}`);
  const privFeedId = await app.idOf(`Family dinner ${SECRET}`);
  const noaiBillId = await app.idOf(`Quarterly statement ${SECRET}`);
  const noaiWorkId = await app.idOf(`Sprint planning deliverables ${SECRET}`);
  const noaiPlainId = await app.idOf(`Hello note ${SECRET}`);
  const pubMailId = await app.idOf('Ferry schedule update');
  const privateIds = [privMailId, privFeedId, noaiBillId, noaiWorkId, noaiPlainId];
  assert.ok(privateIds.every(Boolean) && pubMailId);

  // Mark privMailId and privFeedId explicitly private BEFORE enabling any AI.
  await app.person('/api/choices/private', { id: privMailId, private: true });
  await app.person('/api/choices/private', { id: privFeedId, private: true });

  // Now configure BOTH cloud AI (Claude) and local backup model (Ollama), and fetch an ambiguous public item so both prompts fire.
  const config = createConfigFile(app.dataDir);
  await config.write({ ...(await config.read()), ai: CLAUDE, aiBackup: OLLAMA });
  await app.person('/api/ai/status');
  await app.store.recordFetch(OPEN_FEED.url, [
    {
      guid: 'pub-feed-1', url: 'https://harbour.example/pub-1',
      title: 'Harbour tides this week',
      excerpt: 'Tide table and draft invoice and sprint planning note.',
      body: 'Tide table and draft invoice and sprint planning note.',
      publishedAt: T0 - HOUR,
    },
  ], ok);

  // --- A. Person's own screen gets LOCAL-ONLY labels (computed without AI) and sorts/shows them ---
  const personSnapshot = (await app.person('/api/items')).body;
  const byPersonId = new Map(personSnapshot.items.map((i) => [i.id, i]));
  assert.deepEqual(byPersonId.get(noaiBillId)?.localLabel, { label: 'money', action: 'person-rule', localOnly: true });
  assert.deepEqual(byPersonId.get(noaiWorkId)?.localLabel, { label: 'work', action: 'local-only', localOnly: true });
  assert.deepEqual(byPersonId.get(privMailId)?.localLabel, { label: 'health', action: 'local-only', localOnly: true });
  assert.deepEqual(byPersonId.get(privFeedId)?.localLabel, { label: 'family', action: 'local-only', localOnly: true });
  assert.equal(byPersonId.get(noaiPlainId)?.localLabel, undefined, 'unmatched private mail stays unlabelled');

  // Person's plain No-AI inbox sorts by local-only label (explicit rule first, then local-only rule, then unlabelled) and shows closed badge.
  const plainState = {
    section: 'mail', statusFilter: 'active', query: '',
    server: { mail: { list: [{ source: `mail:${MAIL_NOAI.id}`, label: 'Private Mail', ai: 'none', aiAnswered: true, state: 'ok' }] } },
    mail: { isOn: true, account: `mail:${MAIL_NOAI.id}`, lists: {}, folder: null },
  };
  const noaiItems = [byPersonId.get(noaiPlainId), byPersonId.get(noaiWorkId), byPersonId.get(noaiBillId)];
  const plainGroups = groupMail(plainState, noaiItems, Date.now());
  assert.deepEqual(plainGroups[0].items.map((i) => i.id), [noaiBillId, noaiWorkId, noaiPlainId]);

  const renderedRow = renderMailLine({ selectedItem: null, felt: {}, mail: { drafts: {}, details: {} } }, byPersonId.get(noaiBillId));
  assert.match(renderedRow, /class="item-label is-local-only" data-closed>Money<\/span>/);

  // owner.js blocks any element matching `.is-local-only` / `[data-closed]` from look_at_screen.
  assert.match(CLOSED, /\.is-local-only/);
  const fakeBadge = { closest: (sel) => (sel.includes('.is-local-only') || sel.includes('[data-closed]') ? {} : null) };
  assert.deepEqual(ownerOf(/** @type {any} */ (fakeBadge), { items: [], mail: { drafts: {} }, calendar: {} }), { is: 'unknown' });

  // Wait for cloud read prompt AND local model localLabels prompt (triggered by ambiguous public feed item) to fire.
  await until(() => cloudPrompts.length > 0, 'cloud AI prompt sent');
  await until(() => localPrompts.length > 0, 'local model prompt sent');

  // --- B. PROOF 1: Prompts (cloud AND local model) NEVER contain private/No-AI items or their labels ---
  const allPrompts = [...cloudPrompts, ...localPrompts].join('\n').toLowerCase();
  assert.ok(!allPrompts.includes(SECRET), 'no prompt (cloud or local model) contains private/No-AI content');
  assert.ok(!allPrompts.includes('local-only') && !allPrompts.includes('localonly') && !allPrompts.includes('locallabel'));
  assert.ok(!allPrompts.includes('private-ledger.example'));
  for (const id of privateIds) assert.ok(!allPrompts.includes(id), `no prompt contains private id ${id}`);

  // --- C. PROOF 2: SQLite tables NEVER persist private or No-AI item IDs ---
  const dbLabels = JSON.stringify(readDbTable(app.dataDir, 'local_labels'));
  const dbPriorities = JSON.stringify(readDbTable(app.dataDir, 'label_priorities'));
  for (const id of privateIds) {
    assert.ok(!dbLabels.includes(id), `local_labels must not contain private id ${id}`);
    assert.ok(!dbPriorities.includes(id), `label_priorities must not contain private id ${id}`);
  }

  // --- D. PROOF 3: Agent HTTP reads NEVER expose private/No-AI items or their local-only labels ---
  const agentItemsRes = await app.agent('/api/items');
  const agentStatusRes = await app.agent('/api/ai/status');
  const agentUnlabelledRes = await app.agent('/api/ai/labels/unlabelled?limit=50');
  const agentApplyRes = await app.agent('/api/ai/labels/apply', { items: privateIds.map((id) => ({ id, label: 'work', priority: 'high' })) });
  const agentPersonOnlyRes = await app.agent('/api/ai/labels');
  assert.equal(agentPersonOnlyRes.status, 403);
  assert.equal(agentApplyRes.status, 200);
  assert.equal(agentApplyRes.body.applied, 0);
  assert.equal(agentApplyRes.body.notFound, privateIds.length);
  for (const row of agentApplyRes.body.results) assert.equal(row.status, 'not_found');

  const agentHttpJoined = [agentItemsRes.text, agentStatusRes.text, agentUnlabelledRes.text].join('\n');
  assert.ok(!agentHttpJoined.toLowerCase().includes(SECRET), 'agent HTTP reads contain zero private content');
  assert.ok(!agentHttpJoined.includes('localLabel') && !agentHttpJoined.includes('localOnly') && !agentHttpJoined.includes('local-only'));
  for (const id of privateIds) assert.ok(!agentHttpJoined.includes(id), `agent HTTP reads must not contain private id ${id}`);

  // --- E. PROOF 4: MCP tool results NEVER expose private/No-AI items or their local-only labels ---
  const mcp = connect(t, app.dataDir);
  const mcpByTool = [];
  for (const [tool, args] of [
    ['feed_overview', {}],
    ['list_items', { status: 'any', limit: 50 }],
    ['search_items', { query: SECRET }],
    ['list_unlabelled_items', { limit: 50 }],
    ['set_item_labels', { items: privateIds.map((id) => ({ id, label: 'work', priority: 'high' })) }],
    ['list_settings', {}],
    ...privateIds.map((id) => ['open_item', { id }]),
  ]) {
    const out = await mcp.call(tool, args);
    mcpByTool.push([tool, out.text]);
  }
  const mcpJoined = mcpByTool.map(([, text]) => text).join('\n');
  assert.ok(!mcpJoined.toLowerCase().includes(SECRET), 'MCP outputs contain zero private content');
  assert.ok(!mcpJoined.includes('"localLabel"') && !mcpJoined.includes('localOnly') && !mcpJoined.includes('local-only'));
  assert.ok(!mcpJoined.includes('person-rule') && !mcpJoined.includes('local_labels'));
  for (const [tool, text] of mcpByTool) {
    if (tool === 'set_item_labels') continue; // set_item_labels echoes only the requested ids with status "not_found"
    for (const id of privateIds) assert.ok(!text.includes(id), `MCP ${tool} must not contain private id ${id}`);
  }

  // --- F. PROOF 5: Exports NEVER contain private/No-AI labels (or any localLabel / local_labels) ---
  const exported = await collectExport({ dataDir: app.dataDir });
  const exportTexts = exported.files.map(({ name, text }) => `${name}\n${text || ''}`).join('\n');
  assert.ok(!exportTexts.includes('localLabel'), 'export must not contain localLabel');
  assert.ok(!exportTexts.includes('localOnly'), 'export must not contain localOnly');
  assert.ok(!exportTexts.includes('local-only'), 'export must not contain local-only');
  assert.ok(!exportTexts.includes('local_labels'), 'export must not contain local_labels');
  assert.ok(!exportTexts.includes('label_priorities'), 'export must not contain label_priorities');
  const exportJson = JSON.parse(exported.files.find((f) => f.name === 'counterphase.json').text);
  for (const item of exportJson.items) {
    assert.equal(item.localLabel, undefined, 'exported item must never carry localLabel');
  }

  // --- G. PROOF 6: Sync payloads (legacy phone snapshot AND delta sync) NEVER carry private labels ---
  const legacySnapshot = composeLists(personSnapshot.items, {
    phoneID: (id) => id,
    bodyOf: (id) => app.doors.person.getItem(id)?.body,
  });
  const legacyText = JSON.stringify(legacySnapshot.items);
  assert.ok(!legacyText.includes('localLabel') && !legacyText.includes('localOnly') && !legacyText.includes('local-only'));

  // Paired phone delta sync (`sync.changes` with `private` ability across mail, feed, saved, brief).
  assert.equal((await app.person('/api/phone/start', { address: '127.0.0.1' })).status, 200);
  const folder = path.join(app.dataDir, 'modules');
  const phoneState = JSON.parse(await fs.readFile(path.join(folder, 'phone.json'), 'utf8'));
  const ring = importKeyring(await fs.readFile(path.join(folder, 'phone.key')));
  const phone = await connectSyncPhone(
    encodePairingLink({ host: phoneState.address, port: phoneState.port, macID: phoneState.macID, macName: 'Test', ring }),
    { abilities: ['sync', 'private', 'mail', 'feed', 'saved', 'brief'] },
  );
  t.after(() => phone.close());
  const delta = await phone.syncAll({ kinds: ['mail', 'feed', 'saved', 'brief'] });
  const deltaText = JSON.stringify(delta);
  assert.ok(deltaText.includes(noaiBillId), 'paired phone with private ability receives the private mail record itself');
  assert.ok(!deltaText.includes('localLabel'), 'sync payload must NEVER contain localLabel');
  assert.ok(!deltaText.includes('localOnly'), 'sync payload must NEVER contain localOnly');
  assert.ok(!deltaText.includes('local-only'), 'sync payload must NEVER contain local-only');
  assert.ok(!deltaText.includes('person-rule'), 'sync payload must NEVER contain person-rule');
});

// ---- 5. Approved words-l5b copy and SKILL.md guidance checks -------------------------------------

test('approved words-l5b copy is applied verbatim and all three SKILL.md files include agent labelling guidance', async () => {
  const shareChoice = ACCOUNT_ANSWERS.mail.find((a) => a.value === 'agent');
  const privateChoice = ACCOUNT_ANSWERS.mail.find((a) => a.value === 'none');
  assert.equal(shareChoice.text, 'Your agent can read, label, sort and summarise this mail. If it uses a cloud model, the mail it reads is sent to the cloud.');
  assert.equal(privateChoice.text, 'Counterphase won’t ask your agent to read, label, sort or summarise this mail. An agent that has its own access can still do so.');

  const startViews = await fs.readFile(new URL('../src/places/start/views.js', import.meta.url), 'utf8');
  // Both setup places (Agent and AI choice, and the compact What is sent) use the one shared warning (300aa7de).
  assert.equal((startViews.match(/escapeHtml\(CLOUD_WARNING\)/g) || []).length, 2, 'setup uses one shared cloud warning');
  assert.doesNotMatch(startViews, /the content Counterphase shares with your agent is sent to the cloud/, 'the cloud warning is not copied into setup');
  // Model-first setup reworded the local-model line (f3454667).
  assert.match(startViews, /Selected models process AI requests on this computer or your private network\./);

  const youLabels = SETTINGS.find((s) => s.id === 'you.labels');
  const youLabelRules = SETTINGS.find((s) => s.id === 'you.labelRules');
  assert.equal(youLabels.title, 'Labels');
  assert.equal(youLabels.note, 'Labels mail and feed items as work, family, money, health or unknown. Your agent labels accounts you share (sent to the cloud if your agent uses a cloud model); private items, No AI accounts and fallback without an agent use local rules on this computer only.');
  assert.equal(youLabelRules.note, 'Your own sender and domain rules always win over your agent and automatic labels. Only you can confirm family. Health, money and family labels stay on this computer for that item and your rules only.');

  const withLocalHtml = renderLocalLabels({ localLabels: { data: { off: false, learningOff: false, counts: {}, total: 0, rules: [], hasLocalModel: true, localModelLabel: 'Ollama (qwen3:8b)' } }, server: { ai: {} } });
  const withoutLocalHtml = renderLocalLabels({ localLabels: { data: { off: false, learningOff: false, counts: {}, total: 0, rules: [], hasLocalModel: false, localModelLabel: null } }, server: { ai: {} } });
  assert.ok(withLocalHtml.includes('Your agent labels shared mail (sent to the cloud if it uses a cloud model). Private items and No AI accounts use local rules only, and fallback without an agent uses local rules and Ollama (qwen3:8b) on this computer — never sent to the cloud.'));
  assert.ok(withoutLocalHtml.includes('Your agent labels shared mail (sent to the cloud if it uses a cloud model). Private items, No AI accounts and fallback without an agent use local rules on this computer — never sent to the cloud.'));

  const tasteHtml = renderTaste({ taste: { data: { lines: [], about: [], corrected: [], paused: null, off: false }, whole: [], open: '', isBusy: false, problem: '' } });
  assert.ok(tasteHtml.includes('What you ask for always wins over this. Nothing is learnt from private items, and Counterphase never learns interests around health, religion, politics, money or relationships. Health, money and family labels are kept as codes on this computer for that item and your own rules only — and for private or No AI items, labels are computed locally by rules, never stored, and never sent to the cloud or to your agent.'));

  for (const rel of [
    '../skills/counterphase-web/SKILL.md',
    '../../packaging/plugin/skills/counterphase/SKILL.md',
    '../../legacy/mac-app/skills/counterphase/SKILL.md',
  ]) {
    const text = await fs.readFile(new URL(rel, import.meta.url), 'utf8');
    assert.ok(text.includes('list_unlabelled_items'), `${rel} documents list_unlabelled_items`);
    assert.ok(text.includes('set_item_labels'), `${rel} documents set_item_labels`);
    assert.ok(text.includes('kept_by_rule'), `${rel} documents explicit rule precedence`);
  }
});
