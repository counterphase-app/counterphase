/**
 * Step 2: Mail lanes (agent-first) — SORT_PROMPT returns target lane directly with bulk as a hint,
 * not a force; list.js lane rules apply only as fallback when there is no agent lane; shared
 * agent-first layer handles fast / slow / absent / over-budget fake agent and privacy gate.
 * Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createAgentFirst,
  FALLBACK_NOTE,
  FALLBACK_TOOLTIP,
} from '../server/modules/ai/agent-first.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { fallbackLaneOf } from '../server/modules/mail/classify.mjs';
import { buildMailPrompt, MAIL_LANES, readSorting, SORT_PROMPT, SORT_SCHEMA } from '../server/modules/mail/sort-prompt.mjs';
import { countReplies, groupMail, worthReadingOf } from '../src/places/mail/list.js';
import { renderMailPage } from '../src/places/mail/page.js';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 11, 15, 12, 0).getTime();

const HOME = { source: 'mail:home', label: 'Home', ai: 'agent', aiAnswered: true, state: 'ok' };
const makeState = (items, extra = {}) => ({
  section: 'mail',
  statusFilter: 'active',
  query: '',
  items,
  visibleItems: items,
  place: { id: 'mail' },
  view: { density: { mail: 'balanced' }, folded: [], whole: [], batches: {} },
  server: { mail: { list: [HOME] }, ...extra },
  mail: { isOn: true, account: '', lists: {}, folder: null },
});

const mailItem = (id, { lane, group, category, worthReading, isAnswered, at = NOW - HOUR, author = 'Mina <mina@harbour.example>', ...more } = {}) => ({
  id,
  kind: 'mail',
  title: `Message ${id}`,
  author,
  authorHandle: '',
  sourceLabel: 'Home',
  avatarInitials: 'M',
  avatarTone: 'teal',
  gist: 'Short synthetic excerpt.',
  body: group === 'reply' ? 'Could you send the notes?' : 'Short synthetic excerpt.',
  status: 'active',
  publishedAt: at,
  chips: [],
  mail: {
    account: 'mail:home',
    box: 'inbox',
    conversation: id,
    count: 1,
    ...(lane && { lane }),
    ...(group && { group }),
    ...(group === 'reply' && id !== 'fallback-old-reply' && { canFeatureReply: true, sourceQuestion: 'Could you send the notes?' }),
    ...(category && { category }),
    ...(worthReading !== undefined && { worthReading }),
    ...(isAnswered !== undefined && { isAnswered }),
  },
  ...more,
});

const rawMsg = (uid, subject, { at = T0 - uid * MINUTE, from = 'Mina <mina@harbour.example>', headers = {}, body = `Synthetic mail body for ${subject}.` } = {}) => ({
  uid,
  at: imapTime(at),
  raw: message({ From: from, To: USER, Subject: subject, 'Message-ID': `<m-${uid}-${subject.replace(/\W/g, '')}@harbour.example>`, ...headers }, body),
});

test('SORT_PROMPT returns target lane directly and treats bulk as a hint, not a force', () => {
  assert.match(SORT_PROMPT, /"lane"/);
  assert.match(SORT_PROMPT, /hint/i);
  assert.deepEqual(SORT_SCHEMA.properties.items.items.properties.lane.enum, [...MAIL_LANES]);

  const sent = [
    { from: 'School Office <office@school.example>', title: 'Trip consent form', at: T0, text: 'Please confirm by Friday.', isBulk: true },
    { from: 'Craft Essay <ed@craft.example>', title: 'On joinery', at: T0, text: 'Long essay on hand planes.', isBulk: true },
    { from: 'Deals <promo@shop.example>', title: 'Half price', at: T0, text: 'Sale ends tonight.', isBulk: true },
    { from: 'Nora <nora@harbour.example>', title: 'Ferry update', at: T0, text: 'Ferry leaves at 09:30.', isBulk: false },
    { from: 'Sam <sam@harbour.example>', title: 'Last week notes', at: T0, text: 'All settled now.', isBulk: false },
  ];
  const prompt = JSON.parse(buildMailPrompt(sent, T0));
  assert.equal(prompt.mails[0].bulk, true, 'bulk hint is still passed to the agent');

  const out = readSorting(JSON.stringify({
    items: [
      { n: 1, lane: 'matters', ask: 'Confirm by Friday', line: 'School trip needs consent.' },
      { n: 2, lane: 'reading', category: 'newsletter', line: 'Essay on hand planes.' },
      // Promotion cannot be placed into reading; safety guard keeps promotions out of Worth reading.
      { n: 3, lane: 'reading', category: 'promotion', line: 'Sale ends tonight.' },
      { n: 4, lane: 'recent', line: 'Ferry leaves at 09:30.' },
      { n: 5, lane: 'earlier', line: 'Last week notes settled.' },
    ],
  }), sent);

  assert.deepEqual(out[0], { lane: 'matters', group: 'reply', ask: 'Confirm by Friday', line: 'School trip needs consent.' });
  assert.deepEqual(out[1], { lane: 'reading', group: 'news', category: 'newsletter', worthReading: true, line: 'Essay on hand planes.' });
  assert.deepEqual(out[2], { lane: 'held', group: 'news', category: 'promotion', worthReading: false, line: 'Sale ends tonight.' });
  assert.deepEqual(out[3], { lane: 'recent', group: 'good', line: 'Ferry leaves at 09:30.' });
  assert.deepEqual(out[4], { lane: 'earlier', group: 'good', line: 'Last week notes settled.' });
});

test('list.js honours agent lanes directly and uses lane rules only as fallback when no agent lane is present', () => {
  const items = [
    // Older than 7 days, yet agent explicitly chose matters -> honoured directly!
    mailItem('agent-matters-old', { lane: 'matters', group: 'reply', at: NOW - 10 * DAY }),
    // Fresh mail, yet agent explicitly chose earlier -> honoured directly!
    mailItem('agent-earlier-fresh', { lane: 'earlier', group: 'good', at: NOW - 1 * HOUR }),
    // Agent chose reading -> Worth reading directly!
    mailItem('agent-reading', { lane: 'reading', group: 'news', category: 'newsletter', at: NOW - 2 * HOUR, author: 'Field Notes <ed@field.example>' }),
    // Agent chose held -> stays held back even if newsletter
    mailItem('agent-held', { lane: 'held', group: 'news', category: 'newsletter', worthReading: false, at: NOW - 2 * HOUR, author: 'Wire <wire@news.example>' }),
    // No agent lane (fallback rules): reply > 7d falls back to Earlier, fresh reply falls back to Matters now
    mailItem('fallback-old-reply', { group: 'reply', at: NOW - 9 * DAY }),
    mailItem('fallback-fresh-reply', { group: 'reply', at: NOW - 3 * HOUR }),
    // Private mail ignores any lane and uses fallback/neutral placement
    mailItem('private-mail', { lane: 'matters', group: 'good', private: { by: 'item' }, at: NOW - 4 * HOUR }),
  ];

  const groups = groupMail(makeState(items), items, NOW);
  const byTitle = Object.fromEntries(groups.map(({ title, items: list }) => [title, list.map(({ id }) => id)]));

  assert.deepEqual(byTitle['Needs a reply'], ['fallback-fresh-reply', 'agent-matters-old']);
  assert.deepEqual(byTitle['Updates'], ['private-mail']);
  assert.deepEqual(byTitle['Earlier'], ['agent-earlier-fresh', 'fallback-old-reply']);
  assert.deepEqual(byTitle['Worth reading'], ['agent-reading']);
  assert.deepEqual(byTitle['Newsletters'], ['agent-held']);
  assert.equal(countReplies(makeState(items), NOW), 2);
  assert.deepEqual(worthReadingOf(items, NOW).map(({ id }) => id), ['agent-reading']);

  // Fallback helper matches legacy lane rules when no agent answer exists.
  assert.equal(fallbackLaneOf({ group: 'reply' }, { isOlderThanWeek: false }), 'matters');
  assert.equal(fallbackLaneOf({ group: 'reply' }, { isOlderThanWeek: true }), 'earlier');
  assert.equal(fallbackLaneOf({ group: 'news', category: 'newsletter', worthReading: true }, { isOlderThanWeek: false }), 'reading');
  assert.equal(fallbackLaneOf({ group: 'news', category: 'promotion', worthReading: true }, { isOlderThanWeek: false }), 'held');
});

test('fake agent modes (fast, slow, absent, over-budget) and privacy gate via shared agent-first layer', async (t) => {
  const listHeaders = { 'List-Id': '<school.example>', 'List-Unsubscribe': '<https://school.example/off>' };

  // 1. Fast agent + privacy gate: private mail and No AI account never sent; bulk mail can still get lane "matters".
  const asked = [];
  const data = { agentSortingBudget: 4 };
  const agentFirst = createAgentFirst({ now: () => T0, data, timeoutMs: 200 });
  const fastAi = {
    id: 'ai',
    start: async () => ({
      agentFirst,
      askAs: async (job, request) => {
        asked.push({ job, ...request });
        const { mails } = JSON.parse(request.prompt);
        return {
          by: 'FakeFast',
          text: JSON.stringify({
            items: mails.map((m) => ({
              n: m.n,
              lane: m.subject.includes('Consent') ? 'matters' : 'recent',
              ask: m.subject.includes('Consent') ? 'Confirm by Friday' : undefined,
              line: `About ${m.subject}.`,
            })),
          }),
        };
      },
    }),
  };

  const imap = await startImap(t, {
    messages: [
      rawMsg(1, 'Trip Consent', { headers: listHeaders, body: 'Please confirm by Friday.' }),
      rawMsg(2, 'Secret Clinic Note', { body: 'PRIVATE-TOKEN-NEVER-SEND' }),
    ],
  });
  const app = await startModule(t, {
    dataDir: await tempDir(t),
    modules: [fastAi],
    sorting: { tickMs: 20, settleMs: 5, agentFirst },
  });
  const { accounts: [account] } = await app.call('accounts', {
    type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home',
  });
  await until(() => app.items().length === 2, 'mail synced');
  // Mark Secret Clinic Note private BEFORE opening the account to AI.
  const secretItem = app.items().find((i) => i.title === 'Secret Clinic Note');
  await app.choose('private', { id: secretItem.id, private: true });
  await app.choose('account', { account: account.id, ai: 'agent' });

  await until(() => app.items().find((i) => i.title === 'Trip Consent')?.mail?.lane === 'matters', 'fast agent sorted');
  assert.equal(asked.length, 1, 'one call per batch');
  assert.equal(agentFirst.callsToday(), 1, 'recorded in shared agentFirst metrics');
  assert.doesNotMatch(JSON.stringify(asked), /Secret Clinic Note|PRIVATE-TOKEN-NEVER-SEND/, 'private mail never sent to agent');
  assert.equal(app.items().find((i) => i.title === 'Secret Clinic Note').mail.lane, undefined, 'private mail has no agent lane');
  assert.equal(app.items().find((i) => i.title === 'Trip Consent').mail.lane, 'matters', 'bulk hint did not force Trip Consent out of matters');

  // 2. Slow agent -> timeout fallback immediately with FALLBACK_NOTE and deterministic rules.
  const slowRunner = createAgentFirst({ now: () => T0, data: { agentSortingBudget: 4 }, timeoutMs: 35 });
  const slowAi = {
    id: 'ai',
    start: async () => ({
      agentFirst: slowRunner,
      askAs: async (_job, { signal }) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve({ by: 'TooSlow', text: '{"items":[]}' }), 500);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        }, { once: true });
      }),
    }),
  };
  const imapSlow = await startImap(t, { messages: [rawMsg(1, 'Receipt #90', { from: 'Shop <billing@shop.example>', body: 'Paid £12.' })] });
  const slowApp = await startModule(t, { dataDir: await tempDir(t), modules: [slowAi], sorting: { tickMs: 20, settleMs: 5, agentFirst: slowRunner } });
  const { accounts: [slowAcc] } = await slowApp.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imapSlow.port, password: PASSWORD, label: 'Home' });
  await slowApp.choose('account', { account: slowAcc.id, ai: 'agent' });
  await until(() => slowRunner.fallbackFor('mail')?.active && slowApp.items()[0]?.mail?.category === 'receipt', 'slow fallback');
  assert.equal(slowRunner.fallbackFor('mail').reason, 'slow');
  assert.equal(slowRunner.fallbackFor('mail').note, FALLBACK_NOTE);
  assert.equal(slowApp.items()[0].mail.lane, undefined, 'fallback uses deterministic group/category without agent lane');

  // 3. Absent agent -> fallback immediately with FALLBACK_NOTE.
  const absentRunner = createAgentFirst({ now: () => T0, data: { agentSortingBudget: 4 }, hasAi: () => false });
  const absentAi = {
    id: 'ai',
    start: async () => ({
      agentFirst: absentRunner,
      askAs: async () => { throw new AiError('attention', 'No AI'); },
    }),
  };
  const imapAbsent = await startImap(t, { messages: [rawMsg(1, 'Parcel out for delivery', { from: 'Post <tracking@post.example>', body: 'Out for delivery.' })] });
  const absentApp = await startModule(t, { dataDir: await tempDir(t), modules: [absentAi], sorting: { tickMs: 20, settleMs: 5, agentFirst: absentRunner } });
  const { accounts: [absAcc] } = await absentApp.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imapAbsent.port, password: PASSWORD, label: 'Home' });
  await absentApp.choose('account', { account: absAcc.id, ai: 'agent' });
  await until(() => absentRunner.fallbackFor('mail')?.active && absentApp.items()[0]?.mail?.category === 'delivery', 'absent fallback');
  assert.equal(absentRunner.fallbackFor('mail').reason, 'absent');
  assert.equal(absentRunner.callsToday(), 0);

  // 4. Over-budget agent -> zero calls, falls back immediately.
  const overData = { agentSortingBudget: 1, agentSorting: { day: new Date(T0).toISOString().slice(0, 10), calls: 1, byJob: { mail: 1 }, byDay: {} } };
  const overRunner = createAgentFirst({ now: () => T0, data: overData });
  let overCalls = 0;
  const overAi = {
    id: 'ai',
    start: async () => ({
      agentFirst: overRunner,
      askAs: async () => { overCalls += 1; return { by: 'ShouldNotRun', text: '{"items":[]}' }; },
    }),
  };
  const imapOver = await startImap(t, { messages: [rawMsg(1, '50% off coats', { from: 'Shop <offers@shop.example>', body: 'Flash sale ends tonight.' })] });
  const overApp = await startModule(t, { dataDir: await tempDir(t), modules: [overAi], sorting: { tickMs: 20, settleMs: 5, agentFirst: overRunner } });
  const { accounts: [overAcc] } = await overApp.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imapOver.port, password: PASSWORD, label: 'Home' });
  await overApp.choose('account', { account: overAcc.id, ai: 'agent' });
  await until(() => overRunner.fallbackFor('mail')?.active && overApp.items()[0]?.mail?.category === 'promotion', 'over-budget fallback');
  assert.equal(overCalls, 0);
  assert.equal(overRunner.fallbackFor('mail').reason, 'budget');

  // Mail page renders Comms-approved fallback copy verbatim.
  const slowHtml = renderMailPage(makeState([mailItem('r1', { group: 'rest', category: 'receipt' })], { ai: { fallback: slowRunner.fallbackSummary() } }));
  assert.ok(slowHtml.includes(FALLBACK_NOTE));
  assert.ok(slowHtml.includes(FALLBACK_TOOLTIP));
  const overHtml = renderMailPage(makeState([mailItem('p1', { group: 'news', category: 'promotion' })], { ai: { fallback: overRunner.fallbackSummary() } }));
  assert.doesNotMatch(overHtml, /Daily limit|Change limit|open-ai-daily|feed-fallback-meta/);
});
