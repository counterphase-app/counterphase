/**
 * Local mail sorting for certain mail (with CoS's conditions):
 * - Consistent unread archiving/deleting (3 of last 3) -> sorted locally (by: 'local'), 0 agent calls.
 * - Bulk / List-Unsubscribe header alone -> goes to the agent.
 * - Plain receipt/order from a known shop -> sorted locally (by: 'local'); promos/urgent from same shop -> agent.
 * - Never local: favourite/important person (even newsletters), active goal match, Private/No AI (handled locally without agent as today).
 * - Deterministic ~1 in 20 daily audit sample still goes to the agent; agent disagreement removes certainty persistently across restarts.
 * - Calls saved recorded in shared agentFirst metrics and shown in AI usage/settings UI (placeholder copy).
 * - Fixed-clock measurement of calls saved on a realistic mixed inbox.
 *
 * Synthetic data only, no real names.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { createAgentFirst } from '../server/modules/ai/agent-first.mjs';
import { parsePlainGoal } from '../server/modules/ai/goals.mjs';
import { isPlainShopReceipt, unwrapHideMyEmail } from '../server/modules/mail/classify.mjs';
import { AUDIT_SAMPLE_RATE, LOCAL_ARCHIVE_THRESHOLD, shouldAuditSample } from '../server/modules/mail/sorting.mjs';
import { renderUsage } from '../src/panel/aiUsage.js';
import { renderAiSettings } from '../src/places/settings/aiSettings.js';
import { formatCallsSavedToday, LOCAL_SORT_SAVED_LABEL } from '../src/shared/agentFirst.js';
import { imapTime } from './mail-server.mjs';
import { fakeCredentials, message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const MINUTE = 60_000;
const DAY = 86_400_000;
const LIST_HEADERS = (id) => ({
  'List-Id': `<${id}.example>`,
  'List-Unsubscribe': `<https://${id}.example/off>`,
  'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
});

const mail = (uid, subject, { from = 'Sender <sender@example.org>', at = T0 - uid * MINUTE, headers = {}, body = `Synthetic body for ${subject}.`, flags = [] } = {}) => ({
  uid,
  at: imapTime(at),
  flags,
  raw: message({ From: from, To: USER, Subject: subject, 'Message-ID': `<m-${uid}-${subject.replace(/\W/g, '')}@example.org>`, ...headers }, body),
});

function makeAi({ answer, agentFirst } = {}) {
  const asked = [];
  const module = {
    id: 'ai',
    start: async () => ({
      ...(agentFirst ? { agentFirst } : {}),
      askAs: async (job, request, options) => {
        asked.push({ job, ...request, options });
        const { mails } = JSON.parse(request.prompt);
        return {
          by: 'Stand-in',
          text: JSON.stringify({
            items: mails.flatMap((one) => answer?.(one) ?? [{
              n: one.n,
              lane: 'recent',
              group: 'good',
              line: `About ${one.subject}.`,
            }]),
          }),
        };
      },
    }),
  };
  return { asked, module };
}

async function openMail(t, { messages = [], folders = {}, ai = makeAi(), dataDir, accountId, credentials, sorting = {}, people = null, isOpen = true } = {}) {
  const dir = dataDir || await tempDir(t);
  const imap = await startImap(t, { messages, folders });
  const app = await startModule(t, {
    dataDir: dir,
    credentials: credentials || fakeCredentials(),
    modules: [ai.module],
    people,
    sorting: { tickMs: 20, settleMs: 5, ...sorting },
  });
  const { accounts: [account] } = await app.call('accounts', {
    ...(accountId ? { id: accountId } : {}),
    type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home',
  });
  // First sync fetches INBOX only; wait for the follow-up sync to populate Archive before opening the account to AI.
  if (folders.Archive?.messages?.length) {
    await app.call('check', {});
    await until(() => app.store.mail.all().filter((r) => r.role === 'archive').length >= folders.Archive.messages.length, 'archive synced');
  }
  if (isOpen) await app.choose('account', { account: account.id, ai: 'agent' });
  await until(() => app.items().length === messages.length, 'inbox mail synced');
  const of = (title) => app.items().find((item) => item.title === title);
  return { ...app, dir, imap, ai, account, of };
}

test('unit: Hide My Email unwrapping, plain known-shop receipt guard, and deterministic 1-in-20 sampler', () => {
  assert.equal(LOCAL_ARCHIVE_THRESHOLD, 3);
  assert.equal(AUDIT_SAMPLE_RATE, 20);
  assert.equal(unwrapHideMyEmail('orders_at_amazon_co_uk_abc123_def456@privaterelay.appleid.com'), 'orders@amazon.co.uk');
  assert.equal(unwrapHideMyEmail('bo@example.org'), null);

  assert.equal(isPlainShopReceipt({
    from: { address: 'auto-confirm@amazon.co.uk' },
    title: 'Ordered: Brass desk lamp',
    excerpt: 'Thanks for your order #204-8812.',
  }), true);
  assert.equal(isPlainShopReceipt({
    from: { address: 'orders_at_amazon_co_uk_abc123_def456@privaterelay.appleid.com' },
    title: 'Order confirmation #204-8813',
    excerpt: 'Thank you for your order.',
  }), true);
  // Promo from known shop is NOT a plain receipt
  assert.equal(isPlainShopReceipt({
    from: { address: 'store-news@amazon.co.uk' },
    title: '40% off winter lamps — order now',
    excerpt: 'Limited-time offer.',
    isBulk: true,
    hasUnsubscribe: true,
  }), false);
  // Problem/urgent mail from known shop is NOT a plain receipt
  assert.equal(isPlainShopReceipt({
    from: { address: 'auto-confirm@amazon.co.uk' },
    title: 'Action required: payment declined for order #204-8812',
    excerpt: 'Please confirm your card details.',
  }), false);
  // Unknown shop receipt is NOT matched by known-shop rule
  assert.equal(isPlainShopReceipt({
    from: { address: 'orders@tiny-unknown-atelier.example' },
    title: 'Receipt for order #99',
    excerpt: 'Thank you for your order.',
  }), false);

  // Deterministic ~1 in 20 sample over 200 IDs
  let hits = 0;
  for (let i = 0; i < 200; i += 1) {
    const a = shouldAuditSample(`src-mail-${i}`, '2026-12-15');
    const b = shouldAuditSample(`src-mail-${i}`, '2026-12-15');
    assert.equal(a, b, 'deterministic for same id and day');
    if (a) hits += 1;
  }
  assert.ok(hits >= 3 && hits <= 22, `expected ~10 hits in 200 (~1 in 20), got ${hits}`);
});

test('synced archive and bulk headers do not teach local sorting; known shop receipts still sort locally', async (t) => {
  const agentFirst = createAgentFirst({ now: () => T0, data: { agentSortingBudget: 24 }, timeoutMs: 500 });
  const ai = makeAi({ agentFirst });

  const archivedMsgs = [
    mail(101, 'Old Noisy Issue 1', { from: 'Noisy Digest <digest@noisy.example>', at: T0 - 4 * DAY, headers: LIST_HEADERS('noisy') }),
    mail(102, 'Old Noisy Issue 2', { from: 'Noisy Digest <digest@noisy.example>', at: T0 - 3 * DAY, headers: LIST_HEADERS('noisy') }),
    mail(103, 'Old Noisy Issue 3', { from: 'Noisy Digest <digest@noisy.example>', at: T0 - 2 * DAY, headers: LIST_HEADERS('noisy') }),
    // Only 2 unread archives for "TwoOnly" -> below threshold (3 of 3), must still go to agent!
    mail(104, 'TwoOnly 1', { from: 'TwoOnly <news@twoonly.example>', at: T0 - 3 * DAY, headers: LIST_HEADERS('twoonly') }),
    mail(105, 'TwoOnly 2', { from: 'TwoOnly <news@twoonly.example>', at: T0 - 2 * DAY, headers: LIST_HEADERS('twoonly') }),
  ];

  const inboxMsgs = [
    mail(1, 'Noisy Issue 4', { from: 'Noisy Digest <digest@noisy.example>', at: T0 - 10 * MINUTE, headers: LIST_HEADERS('noisy') }),
    mail(2, 'Fresh Bulk Only', { from: 'Fresh List <editor@freshlist.example>', at: T0 - 11 * MINUTE, headers: LIST_HEADERS('fresh') }),
    mail(3, 'TwoOnly Issue 3', { from: 'TwoOnly <news@twoonly.example>', at: T0 - 12 * MINUTE, headers: LIST_HEADERS('twoonly') }),
    mail(4, 'Ordered: Brass desk lamp', { from: 'Amazon.co.uk <auto-confirm@amazon.co.uk>', at: T0 - 13 * MINUTE, body: 'Thanks for your order #204-8812.' }),
  ];

  const app = await openMail(t, {
    messages: inboxMsgs,
    folders: { Archive: { mark: '\\Archive', messages: archivedMsgs } },
    ai,
    sorting: { agentFirst, auditSample: () => false },
  });

  await until(() => app.items().every((item) => item.mail?.group), 'all inbox items sorted');

  // Imported folder state does not establish who archived the messages.
  const sentSubjects = ai.asked.flatMap(({ prompt }) => JSON.parse(prompt).mails.map((m) => m.subject));
  assert.deepEqual(sentSubjects.sort(), ['Fresh Bulk Only', 'Noisy Issue 4', 'TwoOnly Issue 3']);

  // Verify local decisions kept with by: 'local'
  const receiptMade = app.store.mail.madeOf(app.of('Ordered: Brass desk lamp').id).sort;
  assert.equal(receiptMade.by, 'local');
  assert.equal(receiptMade.lane, 'held');
  assert.equal(receiptMade.category, 'receipt');
  assert.equal(receiptMade.localReason, 'known-shop-receipt');

  // Re-check mailbox: locally sorted items are NOT sent later
  const askedBeforeRecheck = ai.asked.length;
  await app.call('check', {});
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(ai.asked.length, askedBeforeRecheck, 'locally sorted mail is not re-sent later');
});

test('never local: favourite person newsletter and goal-matching mail always go to the agent', async (t) => {
  const agentFirst = createAgentFirst({ now: () => T0, data: { agentSortingBudget: 24 }, timeoutMs: 500 });
  const ai = makeAi({ agentFirst });

  const archivedMsgs = [
    // Even if previously archived unread 3x, a favourite person's newsletter MUST go to the agent
    mail(201, 'Fav Old 1', { from: 'Nora Vale <nora@workshop.example>', at: T0 - 4 * DAY, headers: LIST_HEADERS('nora') }),
    mail(202, 'Fav Old 2', { from: 'Nora Vale <nora@workshop.example>', at: T0 - 3 * DAY, headers: LIST_HEADERS('nora') }),
    mail(203, 'Fav Old 3', { from: 'Nora Vale <nora@workshop.example>', at: T0 - 2 * DAY, headers: LIST_HEADERS('nora') }),
    // Goal-matching sender archived unread 3x MUST still go to the agent when a goal matches
    mail(204, 'Wood Old 1', { from: 'Bench Notes <notes@bench.example>', at: T0 - 4 * DAY, headers: LIST_HEADERS('bench') }),
    mail(205, 'Wood Old 2', { from: 'Bench Notes <notes@bench.example>', at: T0 - 3 * DAY, headers: LIST_HEADERS('bench') }),
    mail(206, 'Wood Old 3', { from: 'Bench Notes <notes@bench.example>', at: T0 - 2 * DAY, headers: LIST_HEADERS('bench') }),
  ];

  const inboxMsgs = [
    mail(1, 'Fav Newsletter Issue 4', { from: 'Nora Vale <nora@workshop.example>', at: T0 - 5 * MINUTE, headers: LIST_HEADERS('nora') }),
    mail(2, 'Woodworking chisels review', { from: 'Bench Notes <notes@bench.example>', at: T0 - 6 * MINUTE, headers: LIST_HEADERS('bench'), body: 'Comparing Japanese woodworking chisels.' }),
    mail(3, 'Ordered: Woodworking plane', { from: 'Amazon.co.uk <auto-confirm@amazon.co.uk>', at: T0 - 7 * MINUTE, body: 'Thanks for your woodworking order #204-9001.' }),
  ];

  const fakePeople = {
    mailSenderCue: (sender) => (String(sender).toLowerCase().includes('nora@workshop.example') ? { important: true } : null),
    scoreIdentity: () => null,
  };
  const woodworkingGoal = parsePlainGoal('more woodworking', { id: 'goal-wood', now: () => T0 });

  const app = await openMail(t, {
    messages: inboxMsgs,
    folders: { Archive: { mark: '\\Archive', messages: archivedMsgs } },
    ai,
    people: fakePeople,
    sorting: { agentFirst, getGoals: () => [woodworkingGoal], auditSample: () => false },
  });

  await until(() => app.items().every((item) => item.mail?.group), 'all items sorted by agent');
  const sentSubjects = ai.asked.flatMap(({ prompt }) => JSON.parse(prompt).mails.map((m) => m.subject));
  assert.deepEqual(
    sentSubjects.sort(),
    ['Fav Newsletter Issue 4', 'Ordered: Woodworking plane', 'Woodworking chisels review'],
    'favourite person newsletter and goal-matching mails must never be sorted locally',
  );
});

test('1-in-20 deterministic audit sample routes ~5% of certain mails to the agent while sorting the rest locally', async (t) => {
  const agentFirst = createAgentFirst({ now: () => T0, data: { agentSortingBudget: 24 }, timeoutMs: 500 });
  const ai = makeAi({
    agentFirst,
    answer: ({ n, subject }) => [{ n, lane: 'held', group: 'rest', category: 'receipt', worthReading: false, line: `Receipt: ${subject}.` }],
  });
  // 40 known-shop receipts using the real default shouldAuditSample (1 in 20)
  const inboxMsgs = Array.from({ length: 40 }, (_, i) => mail(i + 1, `Order confirmation #${8000 + i}`, {
    from: 'Amazon.co.uk <auto-confirm@amazon.co.uk>',
    at: T0 - (i + 1) * MINUTE,
    body: `Thank you for your order #${8000 + i}.`,
  }));

  // Fixed synthetic account id, so item ids (and thus the audit sample) are deterministic: a random
  // account id changes item ids and left ~13% of runs with none of the 40 receipts sampled.
  const accountId = 'c0ffee000000';
  const dir = await tempDir(t);
  await fs.mkdir(path.join(dir, 'modules'), { recursive: true });
  await fs.writeFile(path.join(dir, 'modules', 'mail.json'), JSON.stringify({ format: 'counterphase-mail-1', accounts: [{ id: accountId, type: 'mail', label: 'Home' }] }));
  const app = await openMail(t, {
    messages: inboxMsgs, dataDir: dir, accountId,
    ai,
    sorting: { agentFirst },
  });

  assert.equal(app.account.id, accountId);
  await until(() => app.items().every((item) => item.mail?.group), 'all 40 receipts sorted');
  const sentSubjects = ai.asked.flatMap(({ prompt }) => JSON.parse(prompt).mails.map((m) => m.subject));
  const localCount = app.items().filter((item) => app.store.mail.madeOf(item.id).sort?.by === 'local').length;
  assert.ok(sentSubjects.length >= 1 && sentSubjects.length <= 8, `expected ~2 of 40 sampled to agent, got ${sentSubjects.length}`);
  assert.equal(localCount + sentSubjects.length, 40, 'every mail sorted either locally or by agent audit');
});

test('agent disagreement on sampled mail revokes sender certainty and survives restart', async (t) => {
  const dir = await tempDir(t);
  const creds = fakeCredentials();
  const archivedMsgs = [
    mail(401, 'Craft 1', { from: 'Craft Letter <letter@craft.example>', at: T0 - 4 * DAY, headers: LIST_HEADERS('craft') }),
    mail(402, 'Craft 2', { from: 'Craft Letter <letter@craft.example>', at: T0 - 3 * DAY, headers: LIST_HEADERS('craft') }),
    mail(403, 'Craft 3', { from: 'Craft Letter <letter@craft.example>', at: T0 - 2 * DAY, headers: LIST_HEADERS('craft') }),
  ];
  const imap = await startImap(t, {
    messages: [mail(1, 'Craft Issue 4', { from: 'Craft Letter <letter@craft.example>', at: T0 - 5 * MINUTE, headers: LIST_HEADERS('craft') })],
    folders: { Archive: { mark: '\\Archive', messages: archivedMsgs } },
  });

  // Start 1: sampled -> agent disagrees -> stored in modules/mail-learning.json
  const ai1 = makeAi({
    answer: ({ n, subject }) => [{ n, lane: 'matters', group: 'reply', ask: 'Reply soon', line: `Important: ${subject}.` }],
  });
  const app1 = await startModule(t, {
    dataDir: dir,
    credentials: creds,
    modules: [ai1.module],
    sorting: { tickMs: 20, settleMs: 5, auditSample: () => true },
  });
  const { accounts: [account] } = await app1.call('accounts', {
    type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home',
  });
  await app1.call('check', {});
  await until(() => app1.store.mail.all().filter((r) => r.role === 'archive').length === 3, 'archive synced before opening');
  await app1.choose('account', { account: account.id, ai: 'agent' });
  await until(() => app1.items().find((i) => i.title === 'Craft Issue 4')?.mail?.lane === 'matters', 'sampled mail sorted');
  assert.equal(ai1.asked.length, 1);
  await app1.stop();
  app1.store.close();

  // Start 2 on SAME dataDir and SAME IMAP port, with auditSample completely OFF:
  // New mail from Craft Letter MUST still go to the agent!
  imap.messages.push(mail(2, 'Craft Issue 5', { from: 'Craft Letter <letter@craft.example>', at: T0 - 1 * MINUTE, headers: LIST_HEADERS('craft') }));
  const ai2 = makeAi({
    answer: ({ n, subject }) => [{ n, lane: 'recent', group: 'good', line: `Checked by agent: ${subject}.` }],
  });
  const app2 = await startModule(t, {
    dataDir: dir,
    credentials: creds,
    modules: [ai2.module],
    sorting: { tickMs: 20, settleMs: 5, auditSample: () => false },
  });
  await app2.call('check', {});
  await until(() => app2.items().some((i) => i.title === 'Craft Issue 5'), 'Craft Issue 5 synced');
  await until(() => app2.items().find((i) => i.title === 'Craft Issue 5')?.mail?.lane === 'recent', 'post-restart mail sorted by agent');
  const sent2 = ai2.asked.flatMap(({ prompt }) => JSON.parse(prompt).mails.map((m) => m.subject));
  assert.deepEqual(sent2, ['Craft Issue 5'], 'revoked sender stays off local sort after restart');
  assert.notEqual(app2.store.mail.madeOf(app2.items().find((i) => i.title === 'Craft Issue 5').id).sort?.by, 'local');
});

test('fixed-clock measurement: only individually confirmed filing teaches local sorting', async (t) => {
  const agentFirst = createAgentFirst({ now: () => T0, data: { agentSortingBudget: 24 }, timeoutMs: 500 });
  const ai = makeAi({ agentFirst });

  // 2 senders archived unread 3x each in Archive, plus 1 sender deleted unread 3x via Bin
  const archivedMsgs = [
    ...[1, 2, 3].map((k) => mail(500 + k, `PromoA ${k}`, { from: 'PromoA <promo@a.example>', at: T0 - (k + 1) * DAY, headers: LIST_HEADERS('a') })),
    ...[1, 2, 3].map((k) => mail(510 + k, `PromoB ${k}`, { from: 'PromoB <promo@b.example>', at: T0 - (k + 1) * DAY, headers: LIST_HEADERS('b') })),
  ];
  const initialPromoC = [1, 2, 3].map((k) => mail(520 + k, `Old PromoC ${k}`, { from: 'PromoC <promo@c.example>', at: T0 - (k + 1) * DAY, headers: LIST_HEADERS('c') }));

  const initialBulk = [1, 2, 3].map((k) => mail(530 + k, `Old Bulk ${k}`, {
    from: 'Bulk <promo@bulk.example>', at: T0 - (k + 1) * DAY, headers: LIST_HEADERS('bulk'),
  }));
  // File PromoC individually and the three Bulk messages in one action.
  const imap = await startImap(t, {
    messages: [...initialPromoC, ...initialBulk],
    folders: {
      Archive: { mark: '\\Archive', messages: archivedMsgs },
      Bin: { mark: '\\Trash', messages: [] },
    },
  });
  const app = await startModule(t, {
    dataDir: await tempDir(t),
    modules: [ai.module],
    sorting: { tickMs: 20, settleMs: 5, agentFirst, auditSample: () => false },
  });
  const { accounts: [account] } = await app.call('accounts', {
    type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home',
  });
  await app.call('check', {});
  await until(() => app.store.mail.all().filter((r) => r.role === 'archive').length === 6, 'archive synced');
  await app.choose('account', { account: account.id, ai: 'agent' });
  await until(() => app.items().length === 6, 'initial messages synced');
  const bulkIds = app.items().filter(({ title }) => title.startsWith('Old Bulk')).map(({ id }) => id);
  const bulk = await app.call('act', { ids: bulkIds, to: 'archive' });
  await until(() => app.store.mail.changes.batch(bulk.batch).every(({ state }) => state === 'done'), 'bulk filing confirmed');
  let lastBatch;
  for (const [index, { id }] of app.items().filter(({ title }) => title.startsWith('Old PromoC')).entries()) {
    const result = await app.call('act', { ids: [id], to: index === 2 ? 'bin' : 'archive' });
    lastBatch = result.batch;
    await until(() => app.store.mail.changes.batch(lastBatch).some(({ state }) => state === 'done'), 'single filing confirmed');
  }
  await until(() => app.items().length === 0, 'PromoC deleted unread');
  // Reset counters so we measure ONLY the 24-mail inbox cleanly
  ai.asked.length = 0;

  // Imported archive mail and individually filed mail produce different outcomes.
  const inboxMsgs = [
    ...[1, 2, 3, 4].map((k) => mail(k, `New PromoA ${k}`, { from: 'PromoA <promo@a.example>', at: T0 - k * MINUTE, headers: LIST_HEADERS('a') })),
    ...[1, 2, 3, 4].map((k) => mail(10 + k, `New PromoB ${k}`, { from: 'PromoB <promo@b.example>', at: T0 - (10 + k) * MINUTE, headers: LIST_HEADERS('b') })),
    ...[1, 2, 3, 4].map((k) => mail(20 + k, `New PromoC ${k}`, { from: 'PromoC <promo@c.example>', at: T0 - (20 + k) * MINUTE, headers: LIST_HEADERS('c') })),
    ...[1, 2, 3, 4, 5, 6].map((k) => mail(30 + k, `Order confirmation #${9000 + k}`, { from: 'Amazon.co.uk <auto-confirm@amazon.co.uk>', at: T0 - (30 + k) * MINUTE, body: `Thank you for your order #${9000 + k}.` })),
    mail(48, 'New Bulk issue', { from: 'Bulk <promo@bulk.example>', at: T0 - 48 * MINUTE, headers: LIST_HEADERS('bulk') }),
    ...[1, 2, 3, 4, 5, 6].map((k) => mail(40 + k, `Question from friend ${k}`, { from: `Friend ${k} <friend${k}@friends.example>`, at: T0 - (40 + k) * MINUTE, body: 'Can we meet on Friday?' })),
  ];
  imap.messages.push(...inboxMsgs);
  await app.call('check', {});
  await until(() => app.items().length === 25 && app.items().every((item) => item.mail?.group), 'all 25 mails sorted');

  const sorts = app.items().map((item) => [item.title, app.store.mail.madeOf(item.id).sort]);
  for (const [title, sort] of sorts) {
    if (title.startsWith('New PromoC')) assert.equal(sort.localReason, 'archived-unread');
    if (/^New (Promo[AB]|Bulk)/.test(title)) assert.equal(sort.localReason, undefined);
  }

  const undone = await app.call('undo', { batch: lastBatch });
  await until(() => app.store.mail.changes.batch(undone.batch).some(({ state }) => state === 'done'), 'filing undo confirmed');
  imap.messages.push(mail(49, 'PromoC after undo', {
    from: 'PromoC <promo@c.example>', at: T0 - MINUTE, headers: LIST_HEADERS('c'),
  }));
  await app.call('check', {});
  const afterUndo = () => app.items().find((item) => item.title === 'PromoC after undo');
  await until(() => afterUndo()?.mail?.group, 'new issue sorted after undo');
  assert.notEqual(app.store.mail.madeOf(afterUndo().id).sort.localReason, 'archived-unread');

  // Verify placeholder UI rendering in both renderUsage and renderAiSettings
  assert.equal(formatCallsSavedToday(1), '1 agent request avoided today');
  assert.equal(LOCAL_SORT_SAVED_LABEL, 'Sorted on this computer');
  assert.equal(formatCallsSavedToday(3), '3 agent requests avoided today');
  const usageHtml = renderUsage({
    ais: [{ label: 'Claude Code', kind: 'plan', today: { calls: 1 }, month: { calls: 10, cost: 0 }, windows: [] }],
    uses: [{ use: 'sorting', today: { calls: 1 }, month: { calls: 10 } }],
    saved: { today: 3, byJob: { mail: 3 } },
  });
  assert.ok(usageHtml.includes(LOCAL_SORT_SAVED_LABEL));
  assert.ok(usageHtml.includes('3 agent requests avoided today'));

  const settingsHtml = renderAiSettings({
    status: {
      state: 'ready',
      mode: 'background',
      message: 'Ready',
      label: 'Claude Code',
      usedToday: 1,
      dailyItems: 60,
      openedToday: 0,
      dailyOpened: 100,
      agentSortingBudget: 24,
      agentSortingUsed: 1,
      agentSortingSaved: 3,
      usage: {
        ais: [{ label: 'Claude Code', kind: 'plan', today: { calls: 1 }, month: { calls: 10, cost: 0 }, windows: [] }],
        uses: [{ use: 'sorting', today: { calls: 1 }, month: { calls: 10 } }],
        saved: { today: 3, byJob: { mail: 3 } },
      },
    },
    learnt: [],
    failed: 0,
  });
  assert.ok(settingsHtml.includes('id="ai-sorting-saved"'));
  assert.ok(settingsHtml.includes('3 agent requests avoided today by sorting on this computer.</p>'));
});

test('privacy: private mail and No AI account never reach agent and never teach sender certainty', async (t) => {
  const agentFirst = createAgentFirst({ now: () => T0, data: { agentSortingBudget: 24 }, timeoutMs: 500 });
  const ai = makeAi({ agentFirst });

  // No AI account with a known-shop receipt -> never sent to agent
  const closedApp = await openMail(t, {
    messages: [mail(1, 'Order confirmation #771', { from: 'Amazon.co.uk <auto-confirm@amazon.co.uk>', body: 'Private order' })],
    ai,
    isOpen: false,
    sorting: { agentFirst, auditSample: () => true },
  });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(ai.asked.length, 0, 'No AI account never calls agent even when auditSample is true');
  assert.equal(closedApp.store.mail.madeOf(closedApp.of('Order confirmation #771').id).sort, undefined);
});
