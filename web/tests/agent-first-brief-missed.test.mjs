/**
 * Step 11: Agent-first "You might have missed" curation + full-refresh call-budget proof.
 * Synthetic data only; fake agent modes (fast, slow, absent, over-budget) and privacy gate.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { openDoors } from '../server/door.mjs';
import { startModules } from '../server/module-host.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import {
  BUDGET_EXHAUSTED_NOTE,
  contentHash,
  createAgentFirst,
  DEFAULT_DAILY_CALL_BUDGET,
  FALLBACK_NOTE,
} from '../server/modules/ai/agent-first.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { buildBriefChoicePrompt, choosePageAgentFirst } from '../server/modules/ai/front-page.mjs';
import { buildPrompt, SYSTEM_PROMPT } from '../server/modules/ai/prompt.mjs';
import { createBriefModule } from '../server/modules/brief/index.mjs';
import {
  buildMissedDigest,
  curateMissedAgentFirst,
  evaluateMissed,
  MISSED_PROMPT,
  readMissedAnswer,
} from '../server/modules/brief/missed-engine.mjs';
import choices from '../server/modules/choices/index.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { createMessagesModule } from '../server/modules/messages/index.mjs';
import { buildMailPrompt, SORT_PROMPT } from '../server/modules/mail/sort-prompt.mjs';
import { createPeopleModule } from '../server/modules/people/index.mjs';
import { createRemindersModule } from '../server/modules/reminders/index.mjs';
import { createRulesModule } from '../server/modules/rules/index.mjs';
import { createWorkModule } from '../server/modules/work/index.mjs';
import { fakeCredentials, tempDir, until } from './server-mail-helpers.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-15T10:00:00Z');
const ACC = 'mail:acctopen0001';
const NO_AI_ACC = 'mail:acctnoai0002';
const CLAUDE = { type: 'cli', cli: 'claude', model: 'default', effort: 'low' };

const mailItem = (id, more = {}) => ({
  id,
  kind: 'mail',
  sourceId: ACC,
  sourceLabel: 'Personal',
  title: 'Can you confirm Friday?',
  author: 'Maren Solberg <maren.solberg@example.org>',
  sender: 'maren.solberg@example.org',
  body: 'Please confirm by tomorrow if Friday works for the plumbing visit.',
  excerpt: 'Please confirm by tomorrow if Friday works.',
  publishedAt: NOW - 18 * HOUR,
  status: 'active',
  mail: { box: 'inbox', group: 'reply', isAnswered: false, account: ACC },
  ...more,
});

const eventItem = (id, offsetMs, durationMin = 60, more = {}) => ({
  id,
  kind: 'event',
  sourceId: 'calendar:cal000000001',
  sourceLabel: 'Personal',
  title: 'Boiler service',
  status: 'active',
  extra: {
    startsAt: NOW + offsetMs,
    endsAt: NOW + offsetMs + durationMin * MINUTE,
    allDay: false,
    place: 'Home',
  },
  ...more,
});

function makeGate({ items = [], privateIds = new Set(), closedSources = new Set([NO_AI_ACC]) } = {}) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const privacy = {
    isPrivate: (id) => privateIds.has(id),
    isAnyPrivate: (ids) => (ids || []).some((id) => privateIds.has(id)),
    aiOf: (src) => (closedSources.has(src) ? 'none' : 'agent'),
    isSourceOpen: (src) => !closedSources.has(src),
    causeOfMail: ({ id, sourceId }) => (privateIds.has(id) || closedSources.has(sourceId) ? 'private' : null),
  };
  const door = {
    name: 'agents',
    getItem: (id) => {
      if (privateIds.has(id)) return null;
      const found = byId.get(id);
      if (found) {
        const src = found.sourceId || found.mail?.account;
        if (src && closedSources.has(src)) return null;
        return found;
      }
      return { id, sourceId: ACC, folder: 'INBOX', thread: [] };
    },
    seesSource: (src) => !closedSources.has(src),
  };
  return { privacy, door };
}

test('buildMissedDigest sends compact cross-source digest without names, IDs, promotions or private items', () => {
  const openMail = mailItem('m-open-1', {
    title: 'Invoice £420 due tomorrow',
    author: 'Rowan Halvorsen <rowan.halvorsen@supplier.example.org>',
    sender: 'rowan.halvorsen@supplier.example.org',
    body: 'Monthly heating invoice £420 is due tomorrow.',
  });
  const promoMail = mailItem('m-promo', {
    title: 'Flash sale: 50% off winter coats!',
    author: 'Deals <deals@shop.example.org>',
    sender: 'deals@shop.example.org',
    body: 'Claim your discount code now.',
    mail: { box: 'inbox', group: 'rest', category: 'promotion', account: ACC },
  });
  const worthReadingMail = mailItem('m-news', {
    title: 'Weekly Craft Digest',
    author: 'Digest <newsletter@craft.example.org>',
    sender: 'newsletter@craft.example.org',
    mail: { box: 'inbox', group: 'news', category: 'newsletter', worthReading: true, account: ACC },
  });
  const privateMail = mailItem('m-secret', {
    title: 'Secret Private Clinic Note',
    author: 'Dr Secret <secret@clinic.example.org>',
    sender: 'secret@clinic.example.org',
    body: 'Confidential test result.',
  });
  const noAiMail = mailItem('m-noai', {
    sourceId: NO_AI_ACC,
    title: 'NoAI Bank Transfer',
    author: 'Bank <bank@noai.example.org>',
    sender: 'bank@noai.example.org',
    mail: { box: 'inbox', group: 'reply', account: NO_AI_ACC },
  });

  const ev1 = eventItem('e-1', 4 * HOUR, 60, { title: 'Dentist check-up' });
  const ev2 = eventItem('e-2', 4 * HOUR + 30 * MINUTE, 60, { title: 'Roof inspection' });
  const privateEv = eventItem('e-secret', 6 * HOUR, 60, { title: 'Private therapy' });

  const openReminder = { id: 'r-1', title: 'Renew railcard', when: { day: '2026-12-11', time: '09:00' }, items: [] };
  const privateReminder = { id: 'r-priv', title: 'Call Secret Clinic', when: { day: '2026-12-10', time: '09:00' }, items: ['m-secret'] };
  const openTask = { id: 't-1', kind: 'task', title: 'Submit meter reading', state: 'open', due: '2026-12-13' };
  const waitingProj = { id: 'p-1', kind: 'project', title: 'Garden Shed', state: 'waiting', needs: 'Pick roof felt colour', updatedAt: NOW - 6 * HOUR };
  const agentQ = { id: 'q-1', kind: 'question', state: 'new', title: 'Approve draft?', text: 'Ready to file the permit.', project: 'Garden Shed', answers: ['Approve', 'Hold'], createdAt: NOW - 5 * HOUR };

  const allItems = [openMail, promoMail, worthReadingMail, privateMail, noAiMail, ev1, ev2, privateEv];
  const gate = makeGate({ items: allItems, privateIds: new Set(['m-secret', 'e-secret']), closedSources: new Set([NO_AI_ACC]) });

  const people = {
    mailSenderCue: () => ({ important: true, replyFrequency: 'high' }),
    scoreIdentity: () => ({ personId: 'person-uuid-999', choices: { important: true }, mail: { score: 15 } }),
  };

  const digest = buildMissedDigest({
    ...gate,
    items: allItems,
    reminders: [openReminder, privateReminder],
    work: [openTask, waitingProj],
    messages: [agentQ],
    people,
    labels: { 'm-open-1': { label: 'money', action: 'person-rule' } },
    dismissed: { 'mail:old-dismissed-id': { at: NOW - DAY } },
    signals: {
      bySender: { 'nora.dismissed@example.org': 3 },
      byDomain: { 'dismissed-domain.example.org': 2 },
      bySubkind: { 'overdue-reminder': 2 },
      byLabel: { work: 1 },
    },
    now: NOW,
    zone: 'UTC',
  });

  const promptText = JSON.stringify(digest.payload);

  // Includes all 6 permitted cross-source types + anonymous dismissed patterns
  assert.ok(digest.entries.some((e) => e.kind === 'mail'), 'permitted mail included');
  assert.equal(digest.entries.filter((e) => e.kind === 'mail').length, 1, 'only 1 permitted non-promo mail');
  assert.equal(digest.entries.filter((e) => e.kind === 'event').length, 2, 'only 2 permitted events');
  assert.equal(digest.entries.filter((e) => e.kind === 'reminder').length, 1, 'only 1 permitted reminder');
  assert.equal(digest.entries.filter((e) => e.kind === 'task').length, 1, 'open overdue task included');
  assert.equal(digest.entries.filter((e) => e.kind === 'project').length, 1, 'waiting project included');
  assert.equal(digest.entries.filter((e) => e.kind === 'agent-question').length, 1, 'agent question included');
  assert.deepEqual(digest.payload.dismissedPatterns, { byKind: { 'overdue-reminder': 2 }, byTopic: { work: 1 }, total: 1 });

  // Strict privacy & anonymity: zero names, addresses, domains, raw IDs, private items, or promotions
  assert.doesNotMatch(promptText, /Rowan Halvorsen|rowan\.halvorsen|person-uuid-999|m-open-1|e-1|r-1|t-1|p-1|q-1/i);
  assert.doesNotMatch(promptText, /Secret Private Clinic|NoAI Bank|Private therapy|Call Secret Clinic/i);
  assert.doesNotMatch(promptText, /Flash sale|Weekly Craft Digest|nora\.dismissed|dismissed-domain|old-dismissed-id/i);
  assert.ok(digest.payload.items[0].relationship?.important === true, 'anonymous relationship cue present');
  assert.ok(digest.itemIds.includes('m-open-1') && !digest.itemIds.includes('m-secret') && !digest.itemIds.includes('m-noai'));

  // Empty picks answer hides the section; unsafe HTML/URLs are rejected
  const emptyParsed = readMissedAnswer('{"picks":[]}', digest, { ...gate, zone: 'UTC' });
  assert.deepEqual(emptyParsed, { ok: true, picks: [] });
  const badHtml = readMissedAnswer('{"picks":[{"items":[1],"title":"<script>x</script>","detail":"See https://bad.example"}]}', digest, { ...gate, zone: 'UTC' });
  assert.equal(badHtml.ok, false);
});

test('curateMissedAgentFirst: fast agent curates in 1 call and caches; slow, absent, over-budget fall back to evaluateMissed', async () => {
  const m1 = mailItem('m-1', { title: 'Invoice £350 due tomorrow', body: 'Utility bill £350 is due tomorrow.' });
  const ev1 = eventItem('e-1', 3 * HOUR, 60, { title: 'Dentist check-up' });
  const ev2 = eventItem('e-2', 3 * HOUR + 30 * MINUTE, 60, { title: 'Roof inspection' });
  const items = [m1, ev1, ev2];
  const gate = makeGate({ items });
  const baseInput = { ...gate, items, reminders: [], work: [], messages: [], now: NOW, zone: 'UTC' };
  const localFallback = evaluateMissed(baseInput);
  assert.ok(localFallback.shown.length >= 1, 'local fallback produces a finding');

  // 1) Fast agent: 1 call, picks 2 distinct items (clash + mail), caches unchanged digest (0 calls on repeat)
  let fastCalls = 0;
  const fastRunner = createAgentFirst({ now: () => NOW, door: gate.door, hasAi: () => true });
  const fastAsk = async (job, req) => {
    fastCalls += 1;
    assert.equal(job, 'brief');
    assert.equal(req.systemPrompt, MISSED_PROMPT);
    const parsed = JSON.parse(req.prompt);
    const evNums = parsed.items.filter((x) => x.source === 'calendar').map((x) => x.n);
    const mailNum = parsed.items.find((x) => x.source === 'mail').n;
    return {
      text: JSON.stringify({
        picks: [
          { items: evNums, title: 'Dentist check-up clashes with Roof inspection.', detail: 'Both overlap today.' },
          { items: [mailNum], title: 'Utility bill £350 due tomorrow.', detail: 'Needs payment check.' },
        ],
      }),
    };
  };
  const fast1 = await curateMissedAgentFirst(baseInput, { askAi: fastAsk, agentFirst: fastRunner });
  assert.equal(fast1.usedAgent, true);
  assert.equal(fast1.cached, false);
  assert.equal(fast1.shown.length, 2);
  assert.equal(fast1.shown[0].kind, 'clash');
  assert.equal(fast1.shown[1].kind, 'mail');
  assert.equal(fastCalls, 1);

  const fast2 = await curateMissedAgentFirst(baseInput, { askAi: fastAsk, agentFirst: fastRunner });
  assert.equal(fast2.usedAgent, true);
  assert.equal(fast2.cached, true);
  assert.equal(fastCalls, 1, 'unchanged digest served from cache with 0 extra calls');

  // Privacy revocation invalidates cached pick immediately
  const revokedGate = makeGate({ items, privateIds: new Set(['m-1']) });
  const afterRevoke = await curateMissedAgentFirst(
    { ...baseInput, ...revokedGate },
    { askAi: fastAsk, agentFirst: fastRunner },
  );
  assert.ok(afterRevoke.shown.every((p) => !p.itemIds.includes('m-1')), 'revoked private mail never returned');

  // Empty digest makes 0 calls and stays hidden
  const emptyRes = await curateMissedAgentFirst({ ...gate, items: [], now: NOW, zone: 'UTC' }, { askAi: fastAsk, agentFirst: fastRunner });
  assert.deepEqual(emptyRes.shown, []);
  assert.equal(emptyRes.reason, 'empty');

  // 2) Slow agent (> timeout): immediate fallback to evaluateMissed with FALLBACK_NOTE
  const slowRunner = createAgentFirst({ now: () => NOW, door: gate.door, hasAi: () => true, timeoutMs: 25 });
  const slowRes = await curateMissedAgentFirst(baseInput, {
    agentFirst: slowRunner,
    askAi: async (_job, { signal }) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }),
  });
  assert.equal(slowRes.usedAgent, false);
  assert.equal(slowRes.fallback, true);
  assert.equal(slowRes.reason, 'slow');
  assert.equal(slowRes.note, FALLBACK_NOTE);
  assert.deepEqual(slowRes.shown.map((x) => x.id), localFallback.shown.map((x) => x.id));

  // 3) Absent agent: 0 calls, fallback with FALLBACK_NOTE
  let absentCalls = 0;
  const absentRunner = createAgentFirst({ now: () => NOW, door: gate.door, hasAi: () => false });
  const absentRes = await curateMissedAgentFirst(baseInput, {
    agentFirst: absentRunner,
    askAi: async () => { absentCalls += 1; return { text: '{"picks":[]}' }; },
  });
  assert.equal(absentCalls, 0);
  assert.equal(absentRes.fallback, true);
  assert.equal(absentRes.reason, 'absent');
  assert.equal(absentRes.note, FALLBACK_NOTE);
  assert.deepEqual(absentRes.shown.map((x) => x.id), localFallback.shown.map((x) => x.id));

  // 4) Over-budget agent: 0 calls, fallback with BUDGET_EXHAUSTED_NOTE
  let budgetCalls = 0;
  const budgetRunner = createAgentFirst({ now: () => NOW, door: gate.door, hasAi: () => true, data: { agentSortingBudget: 1 } });
  budgetRunner.recordCall('brief');
  const budgetRes = await curateMissedAgentFirst(baseInput, {
    agentFirst: budgetRunner,
    askAi: async () => { budgetCalls += 1; return { text: '{"picks":[]}' }; },
  });
  assert.equal(budgetCalls, 0);
  assert.equal(budgetRes.fallback, true);
  assert.equal(budgetRes.reason, 'budget');
  assert.equal(budgetRes.note, FALLBACK_NOTE);
  assert.equal(budgetRunner.fallbackFor('missed')?.budgetUsedUp, true);
  assert.equal(budgetRunner.fallbackFor('missed')?.budgetLine, BUDGET_EXHAUSTED_NOTE);
  assert.deepEqual(budgetRes.shown.map((x) => x.id), localFallback.shown.map((x) => x.id));
});

test('server integration: Brief missed wakes fake agent once, curates, supports Not important + Undo, and hides from agents door', async (t) => {
  const dataDir = await tempDir(t);
  const store = await openFeedStore({ dataDir, now: () => NOW });
  const doors = openDoors(store);
  const credentials = fakeCredentials();
  const missedPrompts = [];

  const aiMod = createAiModule({
    credentials,
    tickMs: 60_000,
    quietMs: 60_000,
    askClaude: async ({ systemPrompt, prompt }) => {
      if (systemPrompt === MISSED_PROMPT) {
        missedPrompts.push(prompt);
        const parsed = JSON.parse(prompt);
        const mailEntry = parsed.items.find((x) => x.source === 'mail');
        return {
          text: JSON.stringify({
            picks: mailEntry
              ? [{ items: [mailEntry.n], title: 'Agent picked: Plumbing quote due.', detail: 'Waiting for confirmation.' }]
              : [],
          }),
        };
      }
      // Glance or other brief calls
      return { text: JSON.stringify({ glance: [], greeting: 'A quiet start', mood: 'usual' }) };
    },
  });

  const modules = await startModules(
    [choices, aiMod, createPeopleModule(), createRulesModule(), createRemindersModule(), createBriefModule(), createWorkModule(), createMessagesModule(), createCalendarModule()],
    {
      dataDir,
      store,
      doors,
      now: () => NOW,
      readConfig: async () => ({ feeds: [], ai: CLAUDE }),
      getFeeds: async () => [],
      fetchFn: async () => { throw new Error('no network'); },
      onWarning: () => {},
    },
  );
  t.after(async () => {
    await modules.stop();
    await store.close();
  });

  await store.choose([['account', ACC, { ai: 'agent' }]]);
  await store.upsertItems(ACC, [
    {
      externalId: 'plumb-1',
      kind: 'mail',
      sourceLabel: 'Personal',
      title: 'Plumbing quote £480 due tomorrow',
      author: 'Harriet Lind <harriet.lind@trades.example.org>',
      sender: 'harriet.lind@trades.example.org',
      folder: 'INBOX',
      thread: ['t-plumb'],
      body: 'Please confirm the £480 quote by tomorrow.',
      publishedAt: NOW - 15 * HOUR,
    },
    {
      externalId: 'priv-1',
      kind: 'mail',
      sourceLabel: 'Personal',
      title: 'Confidential medical bill £900 due tomorrow',
      author: 'Private Clinic <clinic@private.example.org>',
      sender: 'clinic@private.example.org',
      folder: 'INBOX',
      thread: ['t-priv'],
      body: 'Private statement due tomorrow.',
      publishedAt: NOW - 14 * HOUR,
    },
  ], { complete: true });

  const all = doors.person.listItems([]);
  const privItem = all.find((i) => i.title.includes('Confidential'));
  await modules.getRoutes('/api/choices/private').POST.handle({
    body: { id: privItem.id, private: true },
    by: 'person',
    query: new URLSearchParams(),
  });
  modules.decorate(doors.person.listItems([]));

  // Wake missed via person status
  modules.status(doors.person);
  await until(() => missedPrompts.length === 1);
  // Wait for in-flight promise to settle and touch store
  await until(() => (modules.status(doors.person).brief.missed[0]?.title || '').startsWith('Agent picked:'));

  const personMissed = modules.status(doors.person).brief.missed;
  assert.equal(personMissed.length, 1);
  assert.equal(personMissed[0].title, 'Agent picked: Plumbing quote due.');
  assert.equal(missedPrompts.length, 1, 'cached after first curation call');

  // Privacy check on sent prompt and agents door status
  assert.doesNotMatch(missedPrompts[0], /Confidential medical|Private Clinic|Harriet Lind|harriet\.lind/i);
  const agentStatus = modules.status(doors.agents);
  assert.deepEqual(agentStatus.brief, {});
  assert.doesNotMatch(JSON.stringify(agentStatus), /Plumbing quote|Harriet Lind|missed/i);

  // Dismiss ("Not important") and Undo work seamlessly on the agent-curated item
  const dismissRoute = modules.getRoutes('/api/brief/missed/dismiss').POST;
  const dismissedRes = await dismissRoute.handle({ body: { id: personMissed[0].id }, by: 'person', query: new URLSearchParams() });
  assert.equal(dismissedRes.body.missed.length, 0);

  const undoRoute = modules.getRoutes('/api/brief/missed/undo').POST;
  const undoRes = await undoRoute.handle({ body: { undoId: dismissedRes.body.undoId }, by: 'person', query: new URLSearchParams() });
  assert.ok(undoRes.body.restoredId === personMissed[0].id);
});

test('full refresh with a fake agent stays within 4 calls (and 0 calls on unchanged cached repeat)', async () => {
  const sharedData = {};
  const gate = makeGate({
    items: [
      mailItem('m-a', { title: 'Invoice £210 due tomorrow', body: 'Invoice £210 due tomorrow.' }),
      mailItem('m-b', { title: 'Weekly Woodwork Notes', body: 'Issue 42.', mail: { box: 'inbox', group: 'news', category: 'newsletter', account: ACC } }),
      eventItem('e-a', 3 * HOUR, 60, { title: 'Dentist' }),
      eventItem('e-b', 3 * HOUR + 30 * MINUTE, 60, { title: 'Builder' }),
    ],
  });
  const agentFirst = createAgentFirst({
    now: () => NOW,
    data: sharedData,
    door: gate.door,
    hasAi: () => true,
  });

  const callsByArea = { mail: 0, feed: 0, briefChoice: 0, missed: 0 };

  const runFullRefresh = async () => {
    // 1) Mail refresh: 1 batch call covering lanes, Worth reading order, and mail-by-person order
    const mailBatch = [
      { from: 'Sender A', title: 'Invoice £210 due tomorrow', at: NOW - 4 * HOUR, text: 'Due tomorrow.', relationship: { important: true } },
      { from: 'Newsletter B', title: 'Weekly Woodwork Notes', at: NOW - 3 * HOUR, text: 'Issue 42.', bulk: true, readRatio: { read: 8, finished: 7, avgRatio: 0.9, level: 'high' } },
    ];
    const mailPrompt = buildMailPrompt(mailBatch);
    await agentFirst.run({
      area: 'mail',
      job: 'mail',
      scope: 'mail-sort',
      cacheKey: 'batch-1',
      contentKey: contentHash(mailPrompt),
      door: gate.door,
      allowWeakOrLocal: true,
      ask: async () => {
        callsByArea.mail += 1;
        assert.ok(SORT_PROMPT.includes('lane'));
        return [{ n: 1, lane: 'matters', rank: 90 }, { n: 2, lane: 'reading', rank: 85 }];
      },
      fallback: () => [],
    });

    // 2) Feed rank refresh: 1 batch call covering habits, anonymous people signal, and goals
    const feedItems = [
      { id: 'f-1', kind: 'reading', title: 'Bridge engineering', sourceLabel: 'Civic Journal', excerpt: 'Suspension span update.', personSignal: { level: 'high' } },
      { id: 'f-2', kind: 'reading', title: 'Sourdough hydration', sourceLabel: 'Bakery Notes', excerpt: 'Flour ratios.' },
    ];
    const feedPrompt = buildPrompt(feedItems, {
      interests: ['engineering'],
      less: [],
      habits: { often: ['Civic Journal'], seldom: [] },
      goals: [{ text: 'Follow infrastructure design' }],
    });
    await agentFirst.run({
      area: 'feed',
      job: 'read',
      scope: 'feed-rank',
      cacheKey: 'batch-1',
      contentKey: contentHash(feedPrompt),
      door: gate.door,
      allowWeakOrLocal: true,
      ask: async () => {
        callsByArea.feed += 1;
        assert.ok(SYSTEM_PROMPT.includes('importance'));
        return [{ n: 1, importance: 88 }, { n: 2, importance: 52 }];
      },
      fallback: () => [],
    });

    // 3) Brief's choice refresh: 1 curation call over top candidates
    const briefCandidates = feedItems.map((item, idx) => ({
      ...item,
      source: item.sourceLabel,
      publishedAt: NOW - (idx + 1) * HOUR,
      priority: idx === 0 ? 'high' : 'normal',
      importance: idx === 0 ? 88 : 52,
      score: idx === 0 ? 88 : 52,
      read: false,
      status: 'active',
    }));
    assert.equal(JSON.parse(buildBriefChoicePrompt(briefCandidates, { interests: ['engineering'], now: NOW })).items.length, 2);
    await choosePageAgentFirst(briefCandidates, NOW, {
      interests: ['engineering'],
      agentFirst,
      door: gate.door,
      askAi: async () => {
        callsByArea.briefChoice += 1;
        return { text: JSON.stringify({ top: [1], more: [2] }) };
      },
    });

    // 4) "You might have missed" refresh: 1 curation call over cross-source digest
    await curateMissedAgentFirst(
      {
        ...gate,
        items: [
          mailItem('m-a', { title: 'Invoice £210 due tomorrow', body: 'Invoice £210 due tomorrow.' }),
          eventItem('e-a', 3 * HOUR, 60, { title: 'Dentist' }),
          eventItem('e-b', 3 * HOUR + 30 * MINUTE, 60, { title: 'Builder' }),
        ],
        reminders: [],
        work: [],
        messages: [],
        now: NOW,
        zone: 'UTC',
      },
      {
        agentFirst,
        askAi: async (_job, req) => {
          callsByArea.missed += 1;
          const parsed = JSON.parse(req.prompt);
          const evNums = parsed.items.filter((x) => x.source === 'calendar').map((x) => x.n);
          return { text: JSON.stringify({ picks: [{ items: evNums, title: 'Dentist clashes with Builder.', detail: 'Overlap today.' }] }) };
        },
      },
    );
  };

  // First full refresh: exactly 4 calls total (well within default daily budget of 24)
  await runFullRefresh();
  assert.deepEqual(callsByArea, { mail: 1, feed: 1, briefChoice: 1, missed: 1 });
  assert.equal(agentFirst.callsToday(), 4);
  assert.ok(agentFirst.callsToday() < DEFAULT_DAILY_CALL_BUDGET);

  // Unchanged repeat full refresh: 0 additional calls (all 4 served from content-hash cache)
  await runFullRefresh();
  assert.deepEqual(callsByArea, { mail: 1, feed: 1, briefChoice: 1, missed: 1 });
  assert.equal(agentFirst.callsToday(), 4);
});
