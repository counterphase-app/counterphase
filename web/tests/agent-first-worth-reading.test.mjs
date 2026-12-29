/**
 * Step 4: Newsletter order in Worth reading (agent-first) — passes anonymous per-sender
 * read-ratio summary to SORT_PROMPT so the agent ranks Worth reading directly; readingScore
 * remains the fallback when there is no agent rank (absent, slow, over-budget, or legacy).
 * Private and No AI newsletters never contribute to readRatio and never reach the agent.
 * Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createAgentFirst, FALLBACK_NOTE } from '../server/modules/ai/agent-first.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { openMailLearning } from '../server/modules/mail/learning-state.mjs';
import { buildMailPrompt, readSorting, SORT_PROMPT, SORT_SCHEMA } from '../server/modules/mail/sort-prompt.mjs';
import { worthReadingOf } from '../src/places/mail/list.js';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 11, 15, 12, 0).getTime();

const listHeaders = (id) => ({
  'List-Id': `<${id}.example>`,
  'List-Unsubscribe': `<https://${id}.example/off>`,
  'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
});

const rawMsg = (uid, subject, { at = T0 - uid * MINUTE, from, idTag, body } = {}) => ({
  uid,
  at: imapTime(at),
  raw: message({
    From: from,
    To: USER,
    Subject: subject,
    'Message-ID': `<nl-${uid}-${idTag}@example.org>`,
    ...listHeaders(idTag),
  }, body),
});

const nlItem = (id, { lane = 'reading', group = 'news', category = 'newsletter', worthReading = true, agentRank, readingScore, at = NOW - HOUR, author, ...more } = {}) => ({
  id,
  kind: 'mail',
  title: `Essay ${id}`,
  author,
  status: 'active',
  publishedAt: at,
  mail: {
    account: 'mail:home',
    box: 'inbox',
    conversation: id,
    count: 1,
    ...(lane && { lane }),
    group,
    category,
    worthReading,
    ...(agentRank !== undefined && { agentRank }),
    ...(readingScore !== undefined && { readingScore }),
  },
  ...more,
});

test('readRatioSummaryOf builds an anonymous summary and enforces privacy gate on private / No AI records', async (t) => {
  const dir = await tempDir(t);
  const privateIds = new Set(['nl-priv']);
  const closedSources = new Set(['mail:closed']);
  const privacy = {
    isSourceOpen: (src) => !closedSources.has(src),
    isPrivate: (id) => privateIds.has(id),
    causeOfMail: () => null,
  };
  const learning = await openMailLearning({ dataDir: dir, now: () => T0, privacy });
  const essay = 'A thoughtful long-form essay on wooden boatbuilding and copper rivets. '.repeat(25);

  // Permitted finished + read visits
  learning.recordNewsletterVisit({
    id: 'nl-open-1', sender: 'Slow Craft <ed@slowcraft.example>', sourceId: 'mail:open', body: essay,
    report: { opened: true, focus: true, fullText: true, readRatio: 0.92, seenRatio: 1, endReached: true }, at: T0 - 2 * DAY,
  });
  learning.recordNewsletterVisit({
    id: 'nl-open-2', sender: 'Slow Craft <ed@slowcraft.example>', sourceId: 'mail:open', body: essay,
    report: { opened: true, focus: true, fullText: true, readRatio: 0.88, seenRatio: 1, endReached: true }, at: T0 - DAY,
  });
  // Private item & No AI source must be rejected
  assert.equal(learning.recordNewsletterVisit({
    id: 'nl-priv', sender: 'Clinic Letter <ed@clinic.example>', sourceId: 'mail:open', body: essay,
    report: { opened: true, focus: true, fullText: true, readRatio: 0.95, seenRatio: 1, endReached: true }, at: T0 - DAY,
  }).recorded, false);
  assert.equal(learning.recordNewsletterVisit({
    id: 'nl-closed', sender: 'Closed Letter <ed@closed.example>', sourceId: 'mail:closed', body: essay,
    report: { opened: true, focus: true, fullText: true, readRatio: 0.95, seenRatio: 1, endReached: true }, at: T0 - DAY,
  }).recorded, false);

  const summary = learning.readRatioSummaryOf('ed@slowcraft.example', { at: T0 });
  assert.deepEqual(summary, { read: 0, finished: 2, avgRatio: 0.9, level: 'high' });
  assert.doesNotMatch(JSON.stringify(summary), /slowcraft|Slow Craft|nl-open/i, 'summary contains zero names, addresses or IDs');
  assert.equal(learning.readRatioSummaryOf('ed@clinic.example', { at: T0 }), null);
  assert.equal(learning.readRatioSummaryOf('ed@closed.example', { at: T0 }), null);
  assert.equal(learning.readRatioSummaryOf('ed@slowcraft.example', { at: T0, learningOff: true }), null, 'learning off suppresses summary');

  // Revoking privacy immediately hides previously recorded summaries too
  privateIds.add('nl-open-1');
  privateIds.add('nl-open-2');
  assert.equal(learning.readRatioSummaryOf('ed@slowcraft.example', { at: T0 }), null);
});

test('SORT_PROMPT passes readRatio and parses rank; list.js ranks by agentRank with readingScore fallback', () => {
  assert.match(SORT_PROMPT, /readRatio/);
  assert.match(SORT_PROMPT, /"rank"/);
  assert.equal(SORT_SCHEMA.properties.items.items.properties.rank.type, 'integer');

  const prompt = JSON.parse(buildMailPrompt([
    { from: 'Slow Craft <ed@slow.example>', title: 'Joinery', at: T0, text: 'Essay on planes.', isBulk: true, readRatio: { read: 0, finished: 3, avgRatio: 0.9, level: 'high' } },
    { from: 'Daily Digest <ed@daily.example>', title: 'Links', at: T0, text: 'Short links.', isBulk: true },
  ], T0));
  assert.deepEqual(prompt.mails[0].readRatio, { read: 0, finished: 3, avgRatio: 0.9, level: 'high' });
  assert.equal(prompt.mails[1].readRatio, undefined);

  const parsed = readSorting(JSON.stringify({
    items: [
      { n: 1, lane: 'reading', rank: 92, category: 'newsletter', line: 'Essay on planes.' },
      { n: 2, lane: 'reading', rank: 40, category: 'newsletter', line: 'Short links.' },
    ],
  }), [
    { from: 'Slow Craft <ed@slow.example>', title: 'Joinery', at: T0, text: 'Essay on planes.', isBulk: true },
    { from: 'Daily Digest <ed@daily.example>', title: 'Links', at: T0, text: 'Short links.', isBulk: true },
  ]);
  assert.equal(parsed[0].rank, 92);
  assert.equal(parsed[1].rank, 40);

  // Agent rank overrides numeric readingScore in Worth reading.
  const rankedByAgent = worthReadingOf([
    nlItem('higher-score-lower-agent', { author: 'A <a@one.example>', readingScore: 9.5, agentRank: 30, at: NOW - 1 * HOUR }),
    nlItem('lower-score-higher-agent', { author: 'B <b@two.example>', readingScore: 1.0, agentRank: 95, at: NOW - 5 * HOUR }),
  ], NOW);
  assert.deepEqual(rankedByAgent.map(({ id }) => id), ['lower-score-higher-agent', 'higher-score-lower-agent']);

  // Fallback: without agentRank, readingScore ranks Worth reading.
  const rankedByFallback = worthReadingOf([
    nlItem('unread-newer', { lane: undefined, author: 'A <a@one.example>', readingScore: 0, at: NOW - 1 * HOUR }),
    nlItem('read-older', { lane: undefined, author: 'B <b@two.example>', readingScore: 4.5, at: NOW - 5 * HOUR }),
  ], NOW);
  assert.deepEqual(rankedByFallback.map(({ id }) => id), ['read-older', 'unread-newer']);
});

test('end-to-end Worth reading: fast agent gets anonymous readRatio and sets order; absent/slow/over-budget falls back to readingScore', async (t) => {
  const essay = 'A thoughtful long-form essay on wooden boatbuilding and copper rivets. '.repeat(25);
  const asked = [];
  const agentFirst = createAgentFirst({ now: () => T0, data: { agentSortingBudget: 6 }, timeoutMs: 200 });
  const ai = {
    id: 'ai',
    start: async () => ({
      agentFirst,
      askAs: async (_job, request) => {
        const parsed = JSON.parse(request.prompt);
        asked.push(parsed);
        return {
          by: 'FakeAgent',
          text: JSON.stringify({
            items: parsed.mails.map((m) => ({
              n: m.n,
              lane: 'reading',
              category: 'newsletter',
              rank: m.readRatio?.level === 'high' ? 90 : 35,
              line: `About ${m.subject}.`,
            })),
          }),
        };
      },
    }),
  };

  const imap = await startImap(t, {
    messages: [
      rawMsg(1, 'Earlier Slow Issue', { at: T0 - 3 * DAY, from: 'Slow Craft <ed@slowcraft.example>', idTag: 'slow-old', body: essay }),
      rawMsg(2, 'Secret Private Issue', { at: T0 - 2 * DAY, from: 'Secret Club <ed@secret.example>', idTag: 'secret-old', body: essay }),
    ],
  });
  const app = await startModule(t, { dataDir: await tempDir(t), modules: [ai], sorting: { tickMs: 20, settleMs: 5, agentFirst } });
  const { accounts: [account] } = await app.call('accounts', {
    type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home',
  });
  await until(() => app.items().length === 2, 'initial mail');
  const secretOld = app.items().find((i) => i.title === 'Secret Private Issue');
  await app.choose('private', { id: secretOld.id, private: true });
  await app.choose('account', { account: account.id, ai: 'agent' });
  await until(() => app.items().find((i) => i.title === 'Earlier Slow Issue')?.mail?.lane === 'reading', 'initial sorted');

  // Record L4 Focus reading visits on both the permitted and private newsletter
  const slowOld = app.items().find((i) => i.title === 'Earlier Slow Issue');
  app.store.events.emit('mail-visit', {
    id: slowOld.id,
    report: { opened: true, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true },
    at: T0 - DAY,
  });
  app.store.events.emit('mail-visit', {
    id: secretOld.id,
    report: { opened: true, focus: true, fullText: true, readRatio: 0.95, seenRatio: 1, endReached: true },
    at: T0 - DAY,
  });

  // Two fresh issues arrive: Fast Digest (newer, unread) and Slow Craft (older, high readRatio), plus a second private issue.
  imap.messages.push(
    rawMsg(3, 'Fast Digest Today', { at: T0 - 1 * MINUTE, from: 'Fast Digest <ed@fastdigest.example>', idTag: 'fast-new', body: essay }),
    rawMsg(4, 'Slow Craft Today', { at: T0 - 2 * MINUTE, from: 'Slow Craft <ed@slowcraft.example>', idTag: 'slow-new', body: essay }),
  );
  await app.call('check', {});
  await until(() => app.items().find((i) => i.title === 'Slow Craft Today')?.mail?.agentRank === 90, 'new issues ranked by agent');

  const secondCall = asked.at(-1);
  const slowPromptMail = secondCall.mails.find((m) => m.subject === 'Slow Craft Today');
  const fastPromptMail = secondCall.mails.find((m) => m.subject === 'Fast Digest Today');
  assert.deepEqual(slowPromptMail.readRatio, { read: 0, finished: 1, avgRatio: 0.9, level: 'high' });
  assert.equal(fastPromptMail.readRatio, undefined);
  assert.doesNotMatch(JSON.stringify(asked), /Secret Private Issue|secret\.example/, 'private newsletter never sent');

  // Worth reading orders Slow Craft Today ahead of newer Fast Digest Today via agentRank.
  const ordered = worthReadingOf(app.items(), T0);
  assert.deepEqual(ordered.map((i) => i.title), ['Slow Craft Today', 'Fast Digest Today']);

  // Absent agent fallback: readingScore still lifts and orders Worth reading.
  const absentRunner = createAgentFirst({ now: () => T0, data: { agentSortingBudget: 4 }, hasAi: () => false });
  const absentAi = { id: 'ai', start: async () => ({ agentFirst: absentRunner, askAs: async () => { throw new AiError('attention', 'No AI'); } }) };
  const imapFb = await startImap(t, {
    messages: [
      rawMsg(1, 'Slow Old', { at: T0 - 3 * DAY, from: 'Slow Craft <ed@slowcraft.example>', idTag: 'fb-slow-old', body: essay }),
      rawMsg(2, 'Slow New', { at: T0 - 2 * MINUTE, from: 'Slow Craft <ed@slowcraft.example>', idTag: 'fb-slow-new', body: essay }),
      rawMsg(3, 'Other New', { at: T0 - 1 * MINUTE, from: 'Other <ed@other.example>', idTag: 'fb-other-new', body: essay }),
    ],
  });
  const fbApp = await startModule(t, { dataDir: await tempDir(t), modules: [absentAi], sorting: { tickMs: 20, settleMs: 5, agentFirst: absentRunner } });
  const { accounts: [fbAcc] } = await fbApp.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imapFb.port, password: PASSWORD, label: 'Home' });
  await fbApp.choose('account', { account: fbAcc.id, ai: 'agent' });
  await until(() => absentRunner.fallbackFor('mail')?.active && fbApp.items().length === 3, 'fallback active');
  assert.equal(absentRunner.fallbackFor('mail').note, FALLBACK_NOTE);
  fbApp.store.events.emit('mail-visit', {
    id: fbApp.items().find((i) => i.title === 'Slow Old').id,
    report: { opened: true, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true },
    at: T0 - DAY,
  });
  const fbOrdered = worthReadingOf(fbApp.items(), T0);
  assert.deepEqual(fbOrdered.map((i) => i.title), ['Slow New'], 'fallback uses readingScore when agent is absent');
});
