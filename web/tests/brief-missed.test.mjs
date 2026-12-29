/**
 * "You might have missed" (Y1): local cross-source candidate scoring, promotions exclusion,
 * 0/1/2 heavy-day cap, Not important teaching & Undo, fail-closed privacy gate,
 * zero cloud/agent/log leak proof, L1 Off & Reset, and real browser render at 1440/390 light/dark.
 *
 * Synthetic data only (invented names, example.com / example.org).
 */
import test from 'node:test';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

import { PRESS } from '../src/agent/table.js';
import { createServerAdapter, SERVER_API } from '../src/adapter/serverAdapter.js';
import { renderAppHtml } from '../src/frame/app.js';
import { createStore } from '../src/state/store.js';
import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { createLiveServer } from '../server/live-server.mjs';
import { startModules } from '../server/module-host.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createBriefModule } from '../server/modules/brief/index.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { evaluateMissed, isCrossSource, isExcludedMail, isItemPermitted, isPlainOverdue } from '../server/modules/brief/missed-engine.mjs';
import choices from '../server/modules/choices/index.mjs';
import { createMessagesModule } from '../server/modules/messages/index.mjs';
import { createPeopleModule } from '../server/modules/people/index.mjs';
import { createRemindersModule } from '../server/modules/reminders/index.mjs';
import { createRulesModule } from '../server/modules/rules/index.mjs';
import { createWorkModule } from '../server/modules/work/index.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { tempDir } from './server-mail-helpers.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-15T09:00:00Z');
const ACC = 'mail:aaaaaaaaaaaa';
const CAL = 'calendar:bbbbbbbbbbbb';

/** Synthetic fail-closed privacy + door harness for pure engine tests. */
function makeGate({ privateIds = new Set(), closedSources = new Set(), missingIds = new Set() } = {}) {
  const privacy = {
    isPrivate: (id) => privateIds.has(id),
    isAnyPrivate: (ids) => (ids || []).some((id) => privateIds.has(id)),
    isSourceOpen: (source) => !closedSources.has(source),
    aiOf: (source) => (closedSources.has(source) ? 'none' : 'agent'),
    causeOfMail: ({ id, sourceId }) => (privateIds.has(id) || closedSources.has(sourceId) ? { by: 'account' } : undefined),
  };
  const door = {
    name: 'agents',
    getItem: (id) => (privateIds.has(id) || missingIds.has(id) ? null : { id }),
    seesSource: (source) => !closedSources.has(source),
  };
  return { privacy, door };
}

const mailItem = (id, more = {}) => ({
  id,
  kind: 'mail',
  sourceId: ACC,
  status: 'active',
  title: 'Hello',
  author: 'Jordan Hale <jordan@example.com>',
  sender: 'jordan@example.com',
  folder: 'INBOX',
  body: 'Can you confirm Saturday?',
  publishedAt: NOW - 18 * HOUR,
  mail: { box: 'inbox', group: 'reply', account: ACC, conversation: `conv-${id}`, isAnswered: false },
  ...more,
});

const eventItem = (id, startOffsetMs, durationMin = 60, more = {}) => ({
  id,
  kind: 'event',
  sourceId: CAL,
  status: 'active',
  title: `Event ${id}`,
  extra: {
    startsAt: NOW + startOffsetMs,
    endsAt: NOW + startOffsetMs + durationMin * MINUTE,
    allDay: false,
    place: 'Room 4',
    account: CAL,
  },
  ...more,
});

// ---- 1. Candidate rules: every source & cross-source joins ---------------------------------------

test('each source qualifies with explicit rules and cross-source joins', () => {
  const gate = makeGate();

  // Calendar clash + Mail reschedule join
  const ev1 = eventItem('e1', 26 * HOUR, 60, { title: 'Dental check-up' });
  const ev2 = eventItem('e2', 26 * HOUR + 30 * MINUTE, 60, { title: 'Design review' });
  const rescheduleMail = mailItem('m-move', {
    title: 'Dental check-up moved to 11:00',
    author: 'Northwind Dental <desk@dental.example.com>',
    sender: 'desk@dental.example.com',
    body: 'We moved your dental check-up to 11:00 tomorrow.',
    mail: { box: 'inbox', group: 'good', account: ACC, conversation: 'c-move', isAnswered: false },
  });
  const clashRes = evaluateMissed({ ...gate, items: [ev1, ev2, rescheduleMail], now: NOW, zone: 'UTC' });
  assert.equal(clashRes.shown.length, 1);
  assert.equal(clashRes.shown[0].kind, 'clash');
  assert.deepEqual(clashRes.shown[0].sources, ['calendar', 'mail']);
  assert.deepEqual(clashRes.shown[0].actions.map((a) => a.label), ['Resolve clash', 'See both']);
  // Joined mail is deduplicated so it does not also appear separately.
  assert.equal(clashRes.candidates.filter((c) => c.id === 'mail:m-move').length, 0);

  // Bill coming up / bill went up (Mail + local money label)
  const bill = mailItem('m-bill', {
    title: 'Lumen Energy December bill',
    author: 'Lumen Energy <billing@lumen.example.com>',
    sender: 'billing@lumen.example.com',
    body: 'Your bill is £18 higher than November. Fixed price ended on 1 December. Payment due by 20 December.',
    mail: { box: 'inbox', group: 'good', account: ACC, conversation: 'c-bill', isAnswered: false },
  });
  const billRes = evaluateMissed({
    ...gate,
    items: [bill],
    labels: { 'm-bill': { label: 'money', confidence: 0.9, action: 'rule', at: NOW } },
    now: NOW,
    zone: 'UTC',
  });
  assert.equal(billRes.shown.length, 1);
  assert.equal(billRes.shown[0].subkind, 'bill');
  assert.ok(billRes.shown[0].sources.includes('labels'));
  assert.match(billRes.shown[0].detail, /£18|higher/i);
  assert.deepEqual(billRes.shown[0].actions.map((a) => a.label), ['Open', 'Reply']);

  // Important person waiting for reply (Mail + People record + Calendar join)
  const personMail = mailItem('m-jordan', {
    title: 'Saturday workshop plans',
    author: 'Jordan Hale <jordan@example.com>',
    sender: 'jordan@example.com',
    body: 'Are we still on for the workshop on Saturday?',
    publishedAt: NOW - 20 * HOUR,
  });
  const workshopEvent = eventItem('e-work', 4 * DAY, 90, { title: 'Saturday workshop' });
  const people = {
    scoreIdentity: () => ({
      personId: 'per-1',
      name: 'Jordan Hale',
      choices: { important: true },
      mail: { score: 18 },
      missedNotImportant: 0,
    }),
  };
  const personRes = evaluateMissed({ ...gate, items: [personMail, workshopEvent], people, now: NOW, zone: 'UTC' });
  assert.equal(personRes.shown.length, 1);
  assert.equal(personRes.shown[0].subkind, 'person-reply');
  assert.ok(personRes.shown[0].sources.includes('people'));
  assert.ok(personRes.shown[0].sources.includes('calendar'));
  assert.deepEqual(personRes.shown[0].actions.map((a) => a.label), ['Reply', 'Open']);

  // Counterphase reminder undone for days + Calendar free slot join
  const rem = { id: 'r1', title: 'Renew the passport', when: { day: '2026-12-10' }, createdAt: NOW - 6 * DAY };
  const busyMorning = eventItem('e-busy', 0, 120, { title: 'Morning block' });
  const remRes = evaluateMissed({ ...gate, items: [busyMorning], reminders: [rem], now: NOW, zone: 'UTC' });
  assert.equal(remRes.shown.length, 1);
  assert.equal(remRes.shown[0].kind, 'reminder');
  assert.deepEqual(remRes.shown[0].sources, ['reminders', 'calendar']);
  assert.match(remRes.shown[0].title, /5 days overdue/);
  assert.match(remRes.shown[0].detail, /free half hour today at 11:00/);
  assert.deepEqual(remRes.shown[0].actions.map((a) => a.label), ['Mark done', 'Open']);

  // Agent question waiting for an answer + Projects join
  const msg = {
    id: 'msg-1',
    kind: 'question',
    priority: 'normal',
    title: 'Which frost dates should it use?',
    project: 'Garden planner',
    answers: ['The Met Office’s', 'My own log'],
    state: 'new',
    revision: 1,
    createdAt: NOW - 4 * DAY,
    expiresAt: NOW + 7 * DAY,
    agent: 'agent-1',
    agentName: 'Builder',
  };
  const proj = { id: 'proj-1', kind: 'project', title: 'Garden planner', state: 'waiting', needs: 'Frost dates', updatedAt: NOW - 4 * DAY };
  const qRes = evaluateMissed({ ...gate, messages: [msg], work: [proj], now: NOW, zone: 'UTC' });
  assert.equal(qRes.shown.length, 1);
  assert.equal(qRes.shown[0].kind, 'agent-question');
  assert.deepEqual(qRes.shown[0].sources, ['messages', 'projects']);
  assert.deepEqual(qRes.shown[0].actions.map((a) => a.label), ['The Met Office’s', 'My own log']);
  // Waiting project deduplicated behind the agent question for the same project.
  assert.equal(qRes.candidates.filter((c) => c.kind === 'project').length, 0);

  // A brand-new waiting project (just updated) is not "missed" yet and stays in Projects.
  const freshProjRes = evaluateMissed({
    ...gate,
    work: [{ id: 'proj-fresh', kind: 'project', title: 'Village walk', state: 'waiting', needs: 'Choose route', heardAt: NOW }],
    now: NOW,
    zone: 'UTC',
  });
  assert.equal(freshProjRes.shown.length, 0);

  // Projects / tasks directly (waiting folder project & overdue task)
  const folderRes = evaluateMissed({
    ...gate,
    folderProjects: [{ id: 'fp-1', title: 'Shed electrics', needs: ['Confirm cable gauge'], updatedAt: NOW - 2 * DAY }],
    now: NOW,
    zone: 'UTC',
  });
  assert.equal(folderRes.shown.length, 1);
  assert.equal(folderRes.shown[0].kind, 'project');
  assert.equal(folderRes.shown[0].actions[0].label, 'Open project');

  const taskRes = evaluateMissed({
    ...gate,
    work: [{ id: 't-1', kind: 'task', title: 'Send meter reading', state: 'todo', due: '2026-12-12', when: { span: 'today', day: '2026-12-12' } }],
    now: NOW,
    zone: 'UTC',
  });
  assert.equal(taskRes.shown.length, 1);
  assert.equal(taskRes.shown[0].kind, 'task');
  assert.deepEqual(taskRes.shown[0].actions.map((a) => a.label), ['Mark done', 'Open']);
});

// ---- 2. Promotions, newsletters and Held back mail are NEVER included ----------------------------

test('promotions, newsletters, Worth reading and Held back mail are never included', () => {
  const gate = makeGate();
  const junk = [
    mailItem('m-promo-cat', { title: '40% off winter coats', mail: { box: 'inbox', group: 'news', category: 'promotion', account: ACC } }),
    mailItem('m-newsletter', { title: 'Weekly digest: please confirm your reading', mail: { box: 'inbox', group: 'news', category: 'newsletter', worthReading: true, account: ACC } }),
    mailItem('m-held-rest', { title: 'Order invoice £42 due tomorrow', mail: { box: 'inbox', group: 'rest', category: 'other', account: ACC } }),
    mailItem('m-held-receipt', { title: 'Receipt for £25', mail: { box: 'inbox', group: 'good', category: 'receipt', account: ACC } }),
    mailItem('m-promo-sender', { title: 'Can you confirm your discount?', author: 'Harbour Shop <deals@shop.example.com>', sender: 'deals@shop.example.com', mail: { box: 'inbox', group: 'reply', account: ACC } }),
    mailItem('m-promo-text', { title: 'Limited-time offer: use promo code SAVE20 by tomorrow', author: 'Someone <hello@store.example.com>', sender: 'hello@store.example.com', mail: { box: 'inbox', group: 'reply', account: ACC } }),
    mailItem('m-answered', { title: 'Re: Can you confirm the workshop title?', mail: { box: 'inbox', group: 'reply', isAnswered: true, account: ACC } }),
    mailItem('m-done', { title: 'Re: Can you confirm the workshop title?', status: 'done', mail: { box: 'inbox', group: 'reply', account: ACC } }),
  ];

  for (const item of junk) assert.equal(isExcludedMail(item), true, `must exclude ${item.id}`);
  const res = evaluateMissed({ ...gate, items: junk, now: NOW, zone: 'UTC' });
  assert.deepEqual(res.shown, []);
  assert.deepEqual(res.candidates, []);
});

// ---- 3. Cap of 0 when empty, 1 normally, 2 at most on a heavy day --------------------------------

test('returns 0 when nothing qualifies, 1 normally, and at most 2 on a heavy day', () => {
  const gate = makeGate();

  // 0 when empty
  assert.deepEqual(evaluateMissed({ ...gate, items: [], now: NOW, zone: 'UTC' }).shown, []);

  // 2 moderate non-overdue items (below heavy-day high-severity bar and < 3 total) -> cap at 1!
  const modMailA = mailItem('m1', {
    title: 'Can you check the draft?',
    body: 'Please confirm when you have a moment.',
    publishedAt: NOW - 2 * HOUR,
    mail: { box: 'inbox', group: 'reply', account: ACC },
  });
  const modMailB = mailItem('m2', {
    title: 'Thoughts on the agenda?',
    author: 'Nadia Khan <nadia@example.com>',
    sender: 'nadia@example.com',
    body: 'Please confirm when you can.',
    publishedAt: NOW - 3 * HOUR,
    mail: { box: 'inbox', group: 'reply', account: ACC },
  });
  const normalDay = evaluateMissed({ ...gate, items: [modMailA, modMailB], now: NOW, zone: 'UTC' });
  assert.equal(normalDay.candidates.length, 2);
  assert.equal(normalDay.shown.length, 1, 'normal day shows at most 1 item');

  // Heavy day: 2 high-severity distinct sources (clash + urgent agent question) -> 2 items
  const ev1 = eventItem('e1', 3 * HOUR, 60, { title: 'Dentist' });
  const ev2 = eventItem('e2', 3 * HOUR + 30 * MINUTE, 60, { title: 'Review' });
  const urgentQ = {
    id: 'msg-u', kind: 'question', priority: 'urgent', title: 'Approve deploy?', state: 'new',
    createdAt: NOW - 5 * MINUTE, expiresAt: NOW + DAY, answers: ['Approve', 'Hold'],
  };
  const heavyTwo = evaluateMissed({ ...gate, items: [ev1, ev2], messages: [urgentQ], now: NOW, zone: 'UTC' });
  assert.equal(heavyTwo.shown.length, 2);
  assert.notEqual(heavyTwo.shown[0].kind, heavyTwo.shown[1].kind);

  // Even when 5+ sources qualify, strictly capped at 2!
  const rem = { id: 'r1', title: 'Renew passport', when: { day: '2026-12-09' } };
  const bill = mailItem('m-b', { title: 'Gas bill £95 due tomorrow', body: 'Your utility bill of £95 is due tomorrow.', mail: { box: 'inbox', group: 'good', account: ACC } });
  const proj = { id: 'p1', kind: 'project', title: 'Decking', state: 'waiting', needs: 'Pick timber', updatedAt: NOW - 2 * DAY };
  const modTask = { id: 't1', kind: 'task', title: 'Sort receipts', state: 'todo', when: { span: 'today', day: '2026-12-13' } };
  const heavyFive = evaluateMissed({
    ...gate,
    items: [ev1, ev2, bill, modMailA],
    reminders: [rem],
    messages: [urgentQ],
    work: [proj, modTask],
    now: NOW,
    zone: 'UTC',
  });
  assert.ok(heavyFive.candidates.length >= 5);
  assert.equal(heavyFive.shown.length, 2, 'strictly capped at 2 on a heavy day');
});

test('prefers cross-source findings over plain overdue reminders/tasks; plain overdue appears only when nothing cross-source qualifies', () => {
  const gate = makeGate();
  const ev1 = eventItem('e1', 26 * HOUR, 60, { title: 'Dental check-up' });
  const ev2 = eventItem('e2', 26 * HOUR + 30 * MINUTE, 60, { title: 'Design review' });
  const overdueRem = { id: 'r-late', title: 'Renew the passport', when: { day: '2026-12-09' }, createdAt: NOW - 7 * DAY };
  const overdueTask = { id: 't-late', kind: 'task', title: 'Send meter reading', state: 'todo', due: '2026-12-10', when: { span: 'today', day: '2026-12-10' } };

  // Clash + plain overdue reminder + plain overdue task -> ONLY the clash is shown (not padded with overdue reminder!).
  const withClash = evaluateMissed({
    ...gate,
    items: [ev1, ev2],
    reminders: [overdueRem],
    work: [overdueTask],
    now: NOW,
    zone: 'UTC',
  });
  assert.equal(withClash.shown.length, 1, 'plain overdue items do not take a second slot beside a clash');
  assert.equal(withClash.shown[0].kind, 'clash');
  assert.equal(isCrossSource(withClash.shown[0]), true);
  assert.equal(isPlainOverdue(withClash.candidates.find((c) => c.kind === 'reminder')), true);

  // Cross-source Mail+People beats plain overdue reminder too.
  const personMail = mailItem('m-p', {
    title: 'Saturday plans?',
    author: 'Jordan Hale <jordan@example.com>',
    sender: 'jordan@example.com',
    publishedAt: NOW - 18 * HOUR,
  });
  const people = {
    scoreIdentity: () => ({ personId: 'per-1', name: 'Jordan Hale', choices: { important: true }, mail: { score: 18 }, missedNotImportant: 0 }),
  };
  const withPerson = evaluateMissed({
    ...gate,
    items: [personMail],
    reminders: [overdueRem],
    people,
    now: NOW,
    zone: 'UTC',
  });
  assert.equal(withPerson.shown.length, 1);
  assert.equal(withPerson.shown[0].kind, 'mail');
  assert.equal(isCrossSource(withPerson.shown[0]), true);

  // When NOTHING cross-source or non-overdue qualifies, the plain overdue reminder DOES appear.
  const onlyOverdue = evaluateMissed({
    ...gate,
    items: [],
    reminders: [overdueRem],
    now: NOW,
    zone: 'UTC',
  });
  assert.equal(onlyOverdue.shown.length, 1);
  assert.equal(onlyOverdue.shown[0].kind, 'reminder');
  assert.equal(isPlainOverdue(onlyOverdue.shown[0]), true);
});

// ---- 4. Fail-closed privacy gate -----------------------------------------------------------------

test('privacy gate fails closed on private items, No AI accounts, private reminders and missing gate', () => {
  const secretMail = mailItem('m-secret', { title: 'Bill £500 due tomorrow', body: 'Invoice due tomorrow £500' });
  const noAiAcc = 'mail:noaiaccount0';
  const noAiMail = mailItem('m-noai', { sourceId: noAiAcc, title: 'Bill £500 due tomorrow', body: 'Invoice due tomorrow £500', mail: { box: 'inbox', group: 'reply', account: noAiAcc } });
  const privateEvent1 = eventItem('e-priv1', 2 * HOUR, 60, { title: 'Clinic visit' });
  const privateEvent2 = eventItem('e-priv2', 2 * HOUR + 30 * MINUTE, 60, { title: 'Team call' });
  const privateReminder = { id: 'r-priv', title: 'Call clinic', when: { day: '2026-12-10' }, items: ['m-secret'] };

  // Missing privacy or door -> fails closed
  assert.equal(isItemPermitted(secretMail, {}), false);
  assert.deepEqual(evaluateMissed({ items: [secretMail], privacy: null, door: null, now: NOW }).shown, []);

  // Private item, No AI account, private event, reminder based on private item -> ALL excluded
  const gate = makeGate({ privateIds: new Set(['m-secret', 'e-priv1']), closedSources: new Set([noAiAcc]) });
  const res = evaluateMissed({
    ...gate,
    items: [secretMail, noAiMail, privateEvent1, privateEvent2],
    reminders: [privateReminder],
    now: NOW,
    zone: 'UTC',
  });
  assert.deepEqual(res.shown, []);
  assert.deepEqual(res.candidates, []);

  // Rules-hidden and lowered items are also excluded
  const lowered = mailItem('m-low', { title: 'Bill £200 due tomorrow', lowered: true });
  const hidden = mailItem('m-hid', { title: 'Bill £200 due tomorrow', hiddenBy: { id: 'r', label: 'Never' } });
  assert.deepEqual(evaluateMissed({ ...gate, items: [lowered, hidden], now: NOW }).shown, []);
});

// ---- 5. Full server integration: Not important teaching, Undo, people/labels, L1 Off, Reset, Zero Cloud Leak ----

async function openFullMissedServer(t, { nowFn = () => NOW, editionWriter, mailFixture } = {}) {
  const dataDir = await tempDir(t);
  const store = await openFeedStore({ dataDir, now: nowFn });
  const doors = openDoors(store);
  let cloudCalls = 0;
  const warnings = [];
  const cloudPrompts = [];
  let peopleApi = null;

  const aiMod = createAiModule({
    askCloud: async (req) => {
      cloudCalls += 1;
      cloudPrompts.push(JSON.stringify(req));
      return { text: '{}' };
    },
    askClaude: async (req) => {
      cloudCalls += 1;
      cloudPrompts.push(JSON.stringify(req));
      return { text: '{}' };
    },
  });
  const peopleMod = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
  const briefMod = createBriefModule();
  const brief = editionWriter ? {
    ...briefMod,
    start: ctx => briefMod.start({ ...ctx, canWriteEdition: () => true, askAi: editionWriter }),
  } : briefMod;
  const modules = await startModules(
    [choices, aiMod, peopleMod, createRulesModule(), createRemindersModule(), brief, createWorkModule(), createMessagesModule(), createCalendarModule(), ...(mailFixture ? [mailFixture] : [])],
    {
      dataDir,
      store,
      doors,
      now: nowFn,
      readConfig: async () => ({ feeds: [] }),
      getFeeds: async () => [],
      fetchFn: async () => { throw new Error('Network call forbidden in missed pass'); },
      onWarning: (msg) => warnings.push(msg),
    },
  );
  t.after(async () => {
    await modules.stop();
    await store.close();
  });

  const route = (method, pathname, body, by = 'person') => {
    const handler = modules.getRoutes(pathname)?.[method];
    assert.ok(handler, `missing route ${method} ${pathname}`);
    return handler.handle({ body, by, query: new URLSearchParams() }).then((r) => r.body);
  };

  const openMailAccount = async (sourceId) => {
    await store.choose([['account', sourceId, { ai: 'agent' }]]);
  };

  return {
    store,
    doors,
    modules,
    route,
    openMailAccount,
    get peopleApi() { return peopleApi; },
    get cloudCalls() { return cloudCalls; },
    cloudPrompts,
    warnings,
  };
}

test('Not important dismisses, teaches local signals + people record, Undo reverses both, and Reset clears learnt signals', async (t) => {
  const srv = await openFullMissedServer(t);
  await srv.openMailAccount(ACC);

  // Add two similar actionable mails from the same sender (Samira Patel) so after dismissing #1, #2 ranks lower.
  await srv.store.upsertItems(ACC, [
    {
      externalId: 'sam-1',
      kind: 'mail',
      sourceLabel: 'Personal',
      title: 'Can you confirm Tuesday?',
      author: 'Samira Patel <samira@vendor.example.com>',
      sender: 'samira@vendor.example.com',
      folder: 'INBOX',
      thread: ['t-sam-1'],
      body: 'Please confirm by tomorrow if Tuesday works.',
      publishedAt: NOW - 16 * HOUR,
    },
    {
      externalId: 'sam-2',
      kind: 'mail',
      sourceLabel: 'Personal',
      title: 'Can you confirm Wednesday?',
      author: 'Samira Patel <samira@vendor.example.com>',
      sender: 'samira@vendor.example.com',
      folder: 'INBOX',
      thread: ['t-sam-2'],
      body: 'Please confirm by tomorrow if Wednesday works.',
      publishedAt: NOW - 14 * HOUR,
    },
  ], { complete: true });

  // Seed a local money label on sam-1 to verify label feedback stays local too.
  const listed = srv.modules.decorate(srv.doors.person.listItems([]));
  const sam1 = listed.find((i) => i.title.includes('Tuesday'));
  const sam2 = listed.find((i) => i.title.includes('Wednesday'));
  assert.ok(sam1 && sam2);

  // First snapshot shows one of the two equal-score mails (1 item on a normal day).
  const before = srv.modules.status(srv.doors.person).brief.missed;
  assert.equal(before.length, 1);
  const firstId = before[0].id;
  const otherId = firstId === `mail:${sam1.id}` ? `mail:${sam2.id}` : `mail:${sam1.id}`;
  assert.ok(firstId === `mail:${sam1.id}` || firstId === `mail:${sam2.id}`);
  assert.equal(srv.cloudCalls, 0, 'zero cloud calls');

  // Dismiss the first mail as "Not important": teaches local signal AND feeds people record.
  const dismissed = await srv.route('POST', '/api/brief/missed/dismiss', { id: firstId });
  assert.equal(dismissed.ok, true);
  assert.equal(dismissed.learnt, true);
  assert.ok(dismissed.undoId);

  // People record received the reversible "Not important" feedback for samira@vendor.example.com.
  const scored = srv.peopleApi.scoreIdentity({ kind: 'email', address: 'samira@vendor.example.com' }, NOW);
  assert.ok(scored, 'people record created/updated for sender');
  assert.equal(scored.missedNotImportant, 1);

  // Because sender + domain + subkind + people penalty were taught, the second mail drops below MIN_SCORE!
  assert.deepEqual(dismissed.missed, [], 'similar mail from same sender now ranks below threshold');

  // Undo restores firstId AND reverses both the local signal and the people record feedback!
  const undone = await srv.route('POST', '/api/brief/missed/undo', { undoId: dismissed.undoId });
  assert.equal(undone.ok, true);
  assert.equal(undone.restoredId, firstId);
  assert.equal(undone.missed.length, 1);
  assert.equal(undone.missed[0].id, firstId);
  assert.equal(srv.peopleApi.scoreIdentity({ kind: 'email', address: 'samira@vendor.example.com' }, NOW), null, 'undo reversed people record cleanly');

  // Dismiss firstId again, then run L1 Reset (`POST /api/ai/learning/reset`): clears learnt signals so otherId qualifies again!
  const dismissedAgain = await srv.route('POST', '/api/brief/missed/dismiss', { id: firstId });
  assert.deepEqual(dismissedAgain.missed, []);

  await srv.route('POST', '/api/ai/learning/reset', {});
  srv.modules.decorate(srv.doors.person.listItems([]));
  const afterReset = srv.modules.status(srv.doors.person).brief.missed;
  assert.equal(afterReset.length, 1, 'Reset clears learnt signals so similar item qualifies again');
  assert.equal(afterReset[0].id, otherId, 'first mail stays dismissed while the second is no longer penalised');
  assert.equal(srv.peopleApi.scoreIdentity({ kind: 'email', address: 'samira@vendor.example.com' }, NOW), null, 'Reset also cleared people missed signal');
  assert.equal(srv.cloudCalls, 0);
});

test('L1 Turn learning off: rule-based items still show, but Not important is not learnt', async (t) => {
  const srv = await openFullMissedServer(t);
  await srv.openMailAccount(ACC);

  // Turn learning OFF (L1)
  await srv.route('POST', '/api/ai/learning/off', { off: true });

  // Add an overdue reminder (rule-based) and two actionable mails from same sender
  srv.store.saveRecords({
    reminders: {
      'rem-off-1': { id: 'rem-off-1', title: 'Submit council form', when: { day: '2026-12-10' }, createdAt: NOW - 6 * DAY },
    },
  });
  await srv.store.upsertItems(ACC, [
    {
      externalId: 'off-1',
      kind: 'mail',
      sourceLabel: 'Personal',
      title: 'Electricity bill £84 due tomorrow',
      author: 'Alder Power <billing@alder.example.com>',
      sender: 'billing@alder.example.com',
      folder: 'INBOX',
      thread: ['t-off-1'],
      body: 'Your electricity bill of £84 is due tomorrow.',
      publishedAt: NOW - 4 * HOUR,
    },
    {
      externalId: 'off-2',
      kind: 'mail',
      sourceLabel: 'Personal',
      title: 'Gas bill £62 due tomorrow',
      author: 'Alder Power <billing@alder.example.com>',
      sender: 'billing@alder.example.com',
      folder: 'INBOX',
      thread: ['t-off-2'],
      body: 'Your gas bill of £62 is due tomorrow.',
      publishedAt: NOW - 3 * HOUR,
    },
  ], { complete: true });

  srv.modules.decorate(srv.doors.person.listItems([]));
  const shown = srv.modules.status(srv.doors.person).brief.missed;
  assert.ok(shown.length >= 1, 'rule-based items still show when learning is off');

  // Dismiss the first bill while learning is OFF -> dismisses that item, but does NOT learn!
  const bill1 = shown.find((x) => x.kind === 'mail') || shown[0];
  const res = await srv.route('POST', '/api/brief/missed/dismiss', { id: bill1.id });
  assert.equal(res.learnt, false, 'Not important must not learn when learning is off');
  assert.equal(srv.peopleApi.scoreIdentity({ kind: 'email', address: 'billing@alder.example.com' }, NOW), null, 'people record untouched while learning is off');
  // The other rule-based item(s) still show without penalty.
  assert.ok(res.missed.length >= 1);
  assert.equal(srv.cloudCalls, 0);
});

test('Zero cloud leak proof: no cloud calls, no people/labels/evidence in agent status, routes or logs', async (t) => {
  const srv = await openFullMissedServer(t);
  await srv.openMailAccount(ACC);

  // Add a sensitive person in People record + a local money label + a bill mail
  srv.peopleApi.recordEvidence(
    { kind: 'email', address: 'elena.kestrel@private-family.example.com', label: 'Elena Kestrel' },
    'family',
    NOW,
    { sourceId: ACC, personConfirmed: true },
  );
  await srv.store.upsertItems(ACC, [
    {
      externalId: 'leak-1',
      kind: 'mail',
      sourceLabel: 'Personal',
      title: 'Mortgage statement due tomorrow',
      author: 'Elena Kestrel <elena.kestrel@private-family.example.com>',
      sender: 'elena.kestrel@private-family.example.com',
      folder: 'INBOX',
      thread: ['t-leak-1'],
      body: 'Invoice £1250 due tomorrow for mortgage.',
      publishedAt: NOW - 5 * HOUR,
    },
  ], { complete: true });

  const decorated = srv.modules.decorate(srv.doors.person.listItems([]));
  const leakItem = decorated.find((i) => i.title.includes('Mortgage'));
  srv.store.saveRecords({
    local_labels: { [leakItem.id]: { label: 'money', confidence: 1, action: 'rule', at: NOW } },
  });

  // Person sees the missed item locally
  const personStatus = srv.modules.status(srv.doors.person);
  assert.equal(personStatus.brief.missed.length, 1);

  // Agents' door NEVER receives missed, people names, labels or evidence!
  const agentStatus = srv.modules.status(srv.doors.agents);
  const agentJson = JSON.stringify(agentStatus);
  assert.deepEqual(agentStatus.brief, {});
  assert.equal(agentStatus.people, undefined);
  assert.doesNotMatch(agentJson, /Elena Kestrel|elena\.kestrel|missed|money/);

  // Agents cannot call dismiss or undo routes
  await assert.rejects(() => srv.route('POST', '/api/brief/missed/dismiss', { id: `mail:${leakItem.id}` }, 'agent'), /Only the person/);
  await assert.rejects(() => srv.route('POST', '/api/brief/missed/undo', { undoId: 'mnd-1234' }, 'agent'), /Only the person/);

  // Zero cloud calls, zero prompts, zero warnings containing people names or labels
  assert.equal(srv.cloudCalls, 0);
  assert.equal(srv.cloudPrompts.length, 0);
  assert.doesNotMatch(srv.warnings.join('\n'), /Elena Kestrel|elena\.kestrel|money|Mortgage/);
});

// ---- 6. Agent table permission levels & SSR Brief render -----------------------------------------

test('agent table levels and SSR for a calendar clash in the lead', async () => {
  assert.equal(PRESS['missed-open'], 'see');
  assert.equal(PRESS['missed-do'], 'do');
  assert.equal(PRESS['missed-answer'], 'person');
  assert.equal(PRESS['missed-not-important'], 'person');
  assert.equal(PRESS['open-glance'], undefined);

  const openMockBrief = async (missed) => {
    const fetchFn = async (path) => new Response(JSON.stringify(path === SERVER_API.items
      ? {
          format: 'counterphase-server-snapshot-1',
          revision: 'r1',
          greeting: 'Good morning',
          briefDateLabel: 'Tuesday 15 December',
          atAGlance: 'Old glance text that must not appear.',
          refreshing: false,
          checks: [],
          needs: [],
          items: [
            { id: 'f1', kind: 'reading', title: 'Tidal bridges', gist: '', body: 'Text', author: 'Clara Osei', sourceLabel: 'Field Notes', avatarInitials: 'CO', avatarTone: 'teal', timestampLabel: 'Now', status: 'active', priority: 'normal', saved: false, pinned: false, read: false, sortOrder: 0, chips: [] },
          ],
          modules: {
            brief: { greeting: 'Good morning', isFirstBrief: false, glance: [{ text: 'Old glance sentence.', items: ['f1'] }], missed, choices: {} },
            ai: { state: 'ready', mode: 'background', label: 'AI', message: '', frontPage: { id: 'p1', preparing: false, top: ['f1'], more: [], newCount: 0 } },
          },
        }
      : { ok: true }));
    const store = createStore(createServerAdapter({ token: 't', fetchFn }), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
    await store.init();
    return renderAppHtml(store.getState()).split('data-part="reader"')[0];
  };

  // Hidden when empty, and At a glance is gone
  const emptyHtml = await openMockBrief([]);
  assert.doesNotMatch(emptyHtml, /class="missed"|You might have missed|At a glance|Old glance/);

  // One item
  const oneHtml = await openMockBrief([{
    id: 'clash:e1:e2',
    kind: 'clash',
    subkind: 'clash',
    title: 'Dental check-up clashes with Design review.',
    detail: 'Both overlap tomorrow (10:30–11:00).',
    sources: ['calendar', 'mail'],
    itemIds: [],
    actions: [
      { id: 'resolve', label: 'Resolve clash', style: 'primary', kind: 'open-clash', itemId: 'e1', day: '2026-12-16' },
      { id: 'see-both', label: 'See both', style: 'secondary', kind: 'open-calendar-day', itemId: 'e1', day: '2026-12-16' },
    ],
  }]);
  assert.match(oneHtml, /aria-labelledby="part-needs"[\s\S]*data-missed-kind="clash"/);
  assert.match(oneHtml, /Dental check-up clashes with Design review\./);
  assert.match(oneHtml, /data-action="missed-open"[^>]*>Resolve clash/);
  assert.match(oneHtml, /data-action="missed-not-important"[^>]*>Not important/);
  assert.doesNotMatch(oneHtml, /At a glance|AI agent/i);
});

test('ranked items appear once and return to their original sections when dismissed', async () => {
  const todayStart = Date.now() - MINUTE;
  const todayEnd = todayStart + HOUR;
  const evToday = {
    id: 'e-today-1', kind: 'event', title: 'Dental check-up', gist: '', body: '', author: 'Calendar', sourceLabel: 'Calendar',
    avatarInitials: 'CA', avatarTone: 'teal', timestampLabel: 'Today', status: 'active', priority: 'normal', saved: false, pinned: false, read: false, sortOrder: 0, chips: [],
    extra: { startsAt: todayStart, endsAt: todayEnd, allDay: false, place: 'North Quay' },
  };
  const mailNeed = {
    id: 'm-need-1', kind: 'mail', title: 'Confirm Saturday workshop', gist: '', body: 'Please confirm.', author: 'Jordan Hale <jordan@example.com>', sourceLabel: 'Personal',
    avatarInitials: 'JH', avatarTone: 'amber', timestampLabel: 'Yesterday', status: 'active', priority: 'lifted', saved: false, pinned: false, read: false, sortOrder: 1, chips: [],
    mail: { box: 'inbox', group: 'reply', account: ACC, conversation: 'c-1', isAnswered: false },
  };
  const feedPick = {
    id: 'f1', kind: 'reading', title: 'Tidal bridges', gist: '', body: 'Text', author: 'Clara Osei', sourceLabel: 'Field Notes',
    avatarInitials: 'CO', avatarTone: 'teal', timestampLabel: 'Now', status: 'active', priority: 'normal', saved: false, pinned: false, read: false, sortOrder: 2, chips: [],
  };
  let serverMissed = [
    {
      id: 'clash:e-today-1:e-today-2',
      kind: 'clash',
      subkind: 'clash',
      title: 'Dental check-up clashes with Design review.',
      detail: 'Both overlap today.',
      sources: ['calendar'],
      itemIds: ['e-today-1'],
      actions: [{ id: 'resolve', label: 'Resolve clash', style: 'primary', kind: 'open-clash', itemId: 'e-today-1', day: '2026-12-15' }],
    },
    {
      id: 'mail:m-need-1',
      kind: 'mail',
      subkind: 'person-reply',
      title: 'Jordan Hale has not heard back about “Confirm Saturday workshop”.',
      detail: 'Marked as important.',
      sources: ['mail', 'people'],
      itemIds: ['m-need-1'],
      actions: [{ id: 'reply', label: 'Reply', style: 'primary', kind: 'reply-mail', itemId: 'm-need-1' }],
    },
  ];
  const needs = [
    { id: 'mail:m-need-1', kind: 'mail', item: 'm-need-1', title: 'Confirm Saturday workshop', detail: 'Jordan Hale' },
    { id: 'reminder:r-late', kind: 'reminder', title: 'Renew the passport', detail: 'Was due on Thursday', dueAt: Date.now() - 4 * DAY, actions: [{ label: 'Done' }] },
  ];

  const fetchFn = async (path, { body } = {}) => {
    if (path === '/api/brief/missed/dismiss') {
      const { id } = JSON.parse(body);
      serverMissed = serverMissed.filter((x) => x.id !== id);
      return new Response(JSON.stringify({ ok: true, undoId: 'u-1', learnt: true, missed: serverMissed }));
    }
    return new Response(JSON.stringify(path === SERVER_API.items
      ? {
          format: 'counterphase-server-snapshot-1',
          revision: `r-${serverMissed.length}`,
          greeting: 'Good morning',
          briefDateLabel: 'Tuesday 15 December',
          atAGlance: '',
          refreshing: false,
          checks: [],
          needs,
          items: [evToday, mailNeed, feedPick],
          modules: {
            brief: { greeting: 'Good morning', isFirstBrief: false, glance: [], missed: serverMissed, choices: {} },
            reminders: { open: [{ id: 'r-late', title: 'Renew the passport', due: 'Was due on Thursday', dueAt: Date.now() - 4 * DAY }], done: [], lists: [], suggestions: [] },
            ai: { state: 'ready', mode: 'background', label: 'AI', message: '', frontPage: { id: 'p1', preparing: false, top: ['f1'], more: [], newCount: 0 } },
          },
        }
      : { ok: true }));
  };

  const store = createStore(createServerAdapter({ token: 't', fetchFn }), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();

  const mainHtml = () => renderAppHtml(store.getState()).split('data-part="reader"')[0];
  assert.match(mainHtml(), /aria-labelledby="part-needs"[\s\S]*Dental check-up clashes with Design review/);
  assert.match(mainHtml(), /Confirm Saturday workshop/);
  assert.doesNotMatch(mainHtml(), /data-action="select-item" data-id="e-today-1"|id="item-m-need-1"/);
  assert.match(mainHtml(), /Renew the passport/);

  await store.dismissMissed('mail:m-need-1');
  // The mail is back in Waiting for you as a row, no longer as You might have missed, and never as a card.
  assert.match(mainHtml(), /aria-labelledby="part-needs"[\s\S]*data-key="br-m-need-1"/);
  assert.doesNotMatch(mainHtml(), /id="item-m-need-1"|data-missed-id="mail:m-need-1"/);
  assert.doesNotMatch(mainHtml(), /data-action="select-item" data-id="e-today-1"/);

  await store.dismissMissed('clash:e-today-1:e-today-2');
  assert.doesNotMatch(mainHtml(), /data-missed-id=/);
  assert.match(mainHtml(), /data-action="select-item" data-id="e-today-1"/);
});

// ---- 7. Real browser render at 1440 and 390, light and dark --------------------------------------

const browserTest = { skip: NO_BROWSER, timeout: 90_000 };

test('ranked priorities render on the one-page Brief at 1440 and 1100, light and dark, with Not important and Undo', browserTest, async (t) => {
  const browserNow = Date.now();
  const midnight = new Date(browserNow).setHours(24, 0, 0, 0);
  const startA = Math.min(browserNow + 2 * HOUR, midnight - 45 * MINUTE);
  const endA = Math.max(startA + HOUR, browserNow + 45 * MINUTE);
  const startB = Math.min(startA + 30 * MINUTE, midnight - 15 * MINUTE);
  const endB = endA + 30 * MINUTE;
  const overdueDay = new Date(browserNow - 5 * DAY).toISOString().slice(0, 10);

  let rejectEdition = true;
  const srv = await openFullMissedServer(t, {
    nowFn: () => browserNow,
    editionWriter: async (role, request) => {
      assert.equal(role, 'brief');
      assert.equal(request.canDispatch(), true);
      request.onDispatch('Synthetic writer');
      if (rejectEdition) return { text: '{}' };
      const fact = JSON.parse(request.prompt).items.find(item => item.section === 'mail');
      return { text: JSON.stringify({ sections: [{ section: fact.section, text: fact.text, items: [fact.n] }] }) };
    },
    mailFixture: {
      id: 'mail',
      start: async () => ({
        status: () => ({ list: [{ source: ACC, ai: 'agent' }] }),
        decorate: items => items.map(item => item.kind !== 'mail' ? item : {
          ...item,
          mail: { ...item.mail, account: ACC, box: 'inbox', group: 'reply', canFeatureReply: true,
            sourceQuestion: 'Can you confirm the workshop title?',
            line: 'Can you confirm the workshop title?',
            sourceDeadline: { at: new Date(browserNow).setHours(23, 59, 0, 0), passage: 'by 23:59 today' },
            replies: [{ label: 'The title is confirmed', text: 'The title is confirmed.' }],
          },
        }),
      }),
    },
  });
  await srv.openMailAccount(ACC);

  // Heavy day with 2 cross-source findings:
  // 1) Calendar clash today (Dental check-up + Design review)
  // 2) Mail from important person (Jordan Hale)
  await srv.store.upsertItems(CAL, [
    { externalId: 'ev-a', kind: 'event', sourceLabel: 'Calendar', title: 'Dental check-up', publishedAt: browserNow, extra: { startsAt: startA, endsAt: endA, allDay: false, place: 'North Quay' } },
    { externalId: 'ev-b', kind: 'event', sourceLabel: 'Calendar', title: 'Design review', publishedAt: browserNow, extra: { startsAt: startB, endsAt: endB, allDay: false, place: 'Studio' } },
  ], { complete: true });
  await srv.store.choose([['account', CAL, { ai: 'agent' }]]);
  srv.peopleApi.recordEvidence(
    { kind: 'email', address: 'jordan@example.com', label: 'Jordan Hale' },
    'favourite',
    browserNow,
    { sourceId: ACC },
  );
  await srv.store.upsertItems(ACC, [
    {
      externalId: 'm-jordan',
      kind: 'mail',
      sourceLabel: 'Personal',
      title: 'Re: Can you confirm the workshop title?',
      author: 'Jordan Hale <jordan@example.com>',
      sender: 'jordan@example.com',
      folder: 'INBOX',
      thread: ['t-jordan'],
      body: 'Can you confirm the workshop title? Please confirm by 23:59 today.',
      publishedAt: browserNow - 16 * HOUR,
    },
  ], { complete: true });
  // Also add an overdue reminder: should stay in Needs you (NOT displace or pad beside cross-source findings).
  await srv.route('POST', '/api/reminders/add', { title: 'Renew the passport', day: overdueDay, zone: 'UTC' });

  const live = createLiveServer({
    store: srv.store,
    doors: srv.doors,
    refresher: /** @type {any} */ ({ isRefreshing: () => false, refresh: async () => {} }),
    getFeeds: async () => [],
    modules: srv.modules,
    now: () => browserNow,
  });
  const port = await live.listen(0);
  t.after(async () => {
    live.server.closeAllConnections();
    await new Promise((resolve) => live.server.close(resolve));
  });

  const browser = await openBrowser();
  t.after(() => browser.close());

  // The Brief is the one-page board now (Test 8), and desktop only: 1440 in light and dark, and 1100 for two columns.
  const variants = [
    [1440, 900, false, '1440 light'],
    [1100, 800, false, '1100 light'],
    [1440, 900, true, '1440 dark'],
  ];
  const ROWS = '[aria-labelledby="part-needs"] .br';
  const BELOW = '[aria-labelledby="part-today"], .bd-side section, .bd .missed-item';
  for (const [width, height, isDark, label] of variants) {
    const briefUrl = new URL(live.launchUrl());
    briefUrl.pathname = '/brief';
    const page = await browser.page(briefUrl.href, {
      width,
      height,
      isDark,
      before: `localStorage.setItem('counterphase.web.theme.v1', ${JSON.stringify(isDark ? 'black' : 'light')});`,
    });
    await page.until((css) => document.querySelector(`${css}[data-missed-id]`) && document.querySelector('[data-missed-kind="clash"]'), ROWS);
    // The writer's answer was empty, so a retry is scheduled: the slot keeps one calm line, never a block of explanation.
    const status = await page.until(() => {
      const line = document.querySelector('.bd-status, .bd .bl-note');
      return line && { text: line.innerText, height: line.getBoundingClientRect().height };
    });
    assert.ok(status.height <= 44, `${label}: the status is one line (${status.height}px): ${status.text}`);
    assert.equal(await page.run(() => location.pathname), '/brief');
    const mail = await page.run((css) => {
      const row = document.querySelector(`${css}[data-missed-id]`);
      return {
        text: row.innerText,
        mark: row.querySelector('.lgo')?.textContent,
        more: row.querySelector('[data-action="brief-row-more"]')?.getAttribute('aria-haspopup'),
      };
    }, ROWS);
    assert.equal(mail.mark, 'JH', `${label}: the sender's mark`);
    assert.match(mail.text, /Jordan Hale/);
    assert.match(mail.text, /Can you confirm the workshop title\?/);
    assert.match(mail.text, /23:59/);
    assert.doesNotMatch(mail.text, /Not important|You often reply|Waiting since|has not heard back/i);
    assert.equal(mail.more, 'menu', `${label}: Not important lives in the row's More menu`);
    if (process.env.BRIEF_CAPTURE_DIR) {
      const { data } = await page.call('Page.captureScreenshot', { format: 'png' });
      await writeFile(`${process.env.BRIEF_CAPTURE_DIR}/brief-${label.replace(' ', '-')}.png`, Buffer.from(data, 'base64'));
    }

    const check = await page.run(({ rows, below }) => {
      const setup = document.querySelector('details[data-key="brief-setup"]');
      return {
        hasGlance: Boolean(document.querySelector('.glance')),
        waiting: [...document.querySelectorAll(rows)].filter((row) => row.offsetParent).length,
        clash: document.querySelectorAll('.bd .missed-item[data-missed-kind="clash"]').length,
        heading: document.querySelector('#part-needs')?.textContent?.trim() || '',
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        clashText: document.querySelector('[data-missed-kind="clash"]')?.innerText || '',
        needsPart: document.querySelector('[aria-labelledby="part-needs"]')?.innerText || '',
        reminders: [...document.querySelectorAll('[aria-labelledby="part-reminders"], .bd-remline')].map((el) => el.innerText).join('\n'),
        below: [...document.querySelectorAll(below)].filter((el) => !el.matches('[data-missed-kind="clash"]')).map((el) => el.innerText).join('\n'),
        compactSetup: setup?.open === false,
        setupAfterContent: Boolean(setup && document.querySelector('[aria-labelledby="part-needs"]')?.compareDocumentPosition(setup) & Node.DOCUMENT_POSITION_FOLLOWING),
      };
    }, { rows: ROWS, below: BELOW });
    assert.equal(check.hasGlance, false, `${label}: At a glance must be replaced`);
    assert.ok(check.waiting >= 1, `${label}: the important mail is a row in Waiting for you`);
    assert.equal(check.clash, 1, `${label}: the clash is said once`);
    assert.equal(check.compactSetup, true, `${label}: setup starts collapsed`);
    assert.equal(check.setupAfterContent, true, `${label}: setup follows priority content`);
    assert.match(check.heading, /^Waiting for you/, `${label}: heading`);
    assert.equal(check.docOverflow, false, `${label}: no horizontal overflow`);
    assert.ok(!/AI agent/i.test(check.clashText), `${label}: never says AI agent`);
    assert.ok(!/Renew the passport/.test(check.clashText), `${label}: plain overdue reminder stays out of the clash`);
    // The overdue reminder keeps its place in Reminders; in a short window that is one line that counts it.
    assert.match(check.reminders, height >= 820 ? /Renew the passport/ : /1 overdue/, `${label}: plain overdue reminder is still on the page`);
    assert.ok(!/Can you confirm the workshop title/.test(check.below), `${label}: mail in Waiting does not repeat elsewhere`);
    assert.deepEqual(page.problems.filter((p) => !p.includes('favicon')), [], `${label}: zero runtime errors`);

    if (width === 1440 && !isDark) {
      // Not important, from the row's More menu: the row goes at once, and Undo brings it back.
      await page.run((css) => document.querySelector(`${css}[data-missed-id] [data-action="brief-row-more"]`).click(), ROWS);
      await page.until(() => [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].some((b) => /Not important/.test(b.textContent)));
      await page.run(() => [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((b) => /Not important/.test(b.textContent)).click());
      await page.until((css) => !document.querySelector(`${css}[data-missed-id]`), ROWS);
      await page.click('.toast-undo');
      await page.until((css) => document.querySelector(`${css}[data-missed-id]`), ROWS);
      // The clash says Not important too; dismissed, its events return to the day, and Undo restores it.
      await page.click('[data-missed-kind="clash"] [data-action="missed-not-important"]');
      await page.until(() => !document.querySelector('[data-missed-kind="clash"]'));
      await page.until(() => /Not important/i.test(document.querySelector('.toast')?.innerText || ''));
      await page.click('.toast-undo');
      await page.until(() => document.querySelector('[data-missed-kind="clash"]'));
    }
    if (width === 1440 && isDark) {
      await page.click('details[data-key="brief-setup"] > summary');
      await page.until(() => document.querySelector('details[data-key="brief-setup"][open] .gs-list'));
      await page.click('[data-action="brief-hide-getting-started"]');
      await page.until(() => !document.querySelector('details[data-key="brief-setup"]'));
      await page.reload();
      await page.until(() => document.querySelector('[data-missed-kind="clash"]'));
      assert.equal(await page.run(() => document.querySelector('details[data-key="brief-setup"]') === null), true, 'setup dismissal persists');
    }
  }

  rejectEdition = false;
  await srv.route('POST', '/api/brief/edition/retry', {});
  for (const [width, height, isDark, label] of variants) {
    const briefUrl = new URL(live.launchUrl());
    briefUrl.pathname = '/brief';
    const page = await browser.page(briefUrl.href, {
      width, height, isDark,
      before: `localStorage.setItem('counterphase.web.theme.v1', ${JSON.stringify(isDark ? 'black' : 'light')});`,
    });
    // The written edition is the lead, signed by its writer.
    await page.until(() => {
      const lead = document.querySelector('.bd .bl')?.innerText || '';
      return lead.includes('Synthetic writer') && lead.includes('Can you confirm the workshop title?');
    });
    assert.equal(await page.run(() => document.documentElement.scrollWidth > innerWidth), false);
    if (process.env.BRIEF_CAPTURE_DIR) {
      const { data } = await page.call('Page.captureScreenshot', { format: 'png' });
      await writeFile(`${process.env.BRIEF_CAPTURE_DIR}/written-${label.replace(' ', '-')}.png`, Buffer.from(data, 'base64'));
    }
    await page.until((css) => document.querySelector(`${css}[data-missed-id]`)?.innerText.includes('Jordan Hale'), ROWS);
    if (width === 1440 && !isDark) {
      // Enter opens the row in place; Open in Mail goes on to Mail.
      await page.run((css) => document.querySelector(`${css}[data-missed-id] .bo-open`).focus(), ROWS);
      await page.press('Enter');
      await page.until(() => document.querySelector('.bd .bo[data-open] [data-action="brief-row-go"]'));
      await page.click('.bd .bo[data-open] .bo-go');
      await page.until(() => location.pathname.startsWith('/mail'));
    }
  }
});
