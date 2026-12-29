/**
 * Step 5: Mail by person (agent-first) — passes compact, anonymous relationship cues
 * (important, family, notImportant, replyFrequency — never names, addresses or person IDs)
 * to SORT_PROMPT so the agent can use them when classifying mail. The inbox uses
 * chronological display whether or not the agent supplies a rank.
 * Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createAgentFirst, FALLBACK_NOTE } from '../server/modules/ai/agent-first.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { DAY_MS } from '../server/modules/people/evidence.mjs';
import { createPeopleModule } from '../server/modules/people/index.mjs';
import { buildMailPrompt, SORT_PROMPT } from '../server/modules/mail/sort-prompt.mjs';
import { groupMail } from '../src/places/mail/list.js';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const MINUTE = 60_000;
const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 15, 12, 0).getTime();

const HOME = { source: 'mail:home', label: 'Home', ai: 'agent', aiAnswered: true, state: 'ok' };
const makeState = (items) => ({
  section: 'mail',
  statusFilter: 'active',
  query: '',
  items,
  visibleItems: items,
  place: { id: 'mail' },
  view: { density: { mail: 'balanced' }, folded: [], whole: [], batches: {} },
  server: { mail: { list: [HOME] } },
  mail: { isOn: true, account: '', lists: {}, folder: null },
});

const mailItem = (id, { lane = 'matters', group = 'reply', agentRank, personTier, personScore, at = NOW - HOUR, author = 'Mina <mina@harbour.example>', ...more } = {}) => ({
  id,
  kind: 'mail',
  title: `Note ${id}`,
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
    ...(group === 'reply' ? { canFeatureReply: true, sourceQuestion: 'Can you review this?' } : {}),
    ...(agentRank !== undefined && { agentRank }),
    ...(personTier !== undefined && { personTier }),
    ...(personScore !== undefined && { personScore }),
  },
  ...more,
});

const rawMsg = (uid, subject, { at = T0 - uid * MINUTE, from, body = `Synthetic body for ${subject}.` } = {}) => ({
  uid,
  at: imapTime(at),
  raw: message({ From: from, To: USER, Subject: subject, 'Message-ID': `<mp-${uid}-${subject.replace(/\W/g, '')}@example.com>` }, body),
});

test('SORT_PROMPT accepts compact anonymous relationship cues and inbox groups display newest first', () => {
  assert.match(SORT_PROMPT, /relationship/);

  const prompt = JSON.parse(buildMailPrompt([
    { from: 'Clara <clara@family.example>', title: 'Sunday lunch', at: T0, text: 'Can you come?', relationship: { family: true, important: true, replyFrequency: 'often' } },
    { from: 'Dan <dan@office.example>', title: 'Status note', at: T0, text: 'FYI update.' },
  ], T0));
  assert.deepEqual(prompt.mails[0].relationship, { family: true, important: true, replyFrequency: 'often' });
  assert.equal(prompt.mails[1].relationship, undefined);

  // Agent rank and relationship cues do not change chronological display.
  const itemsWithAgent = [
    mailItem('high-person-low-agent', { personTier: 'explicit', personScore: 20, agentRank: 40, at: NOW - 1 * HOUR }),
    mailItem('normal-person-high-agent', { personTier: 'normal', personScore: 0, agentRank: 95, at: NOW - 3 * HOUR }),
    mailItem('ruled-more', { personTier: 'normal', personScore: 0, agentRank: 10, ruledBy: 'r1', at: NOW - 4 * HOUR }),
  ];
  const agentMatters = groupMail(makeState(itemsWithAgent), itemsWithAgent, NOW).find((g) => g.id === 'matters');
  assert.deepEqual(agentMatters.items.map(({ id }) => id), ['high-person-low-agent', 'normal-person-high-agent', 'ruled-more']);

  // Chronological display also applies when agent rank is absent.
  const itemsFallback = [
    mailItem('stranger-new', { lane: undefined, personTier: 'normal', personScore: 0, at: NOW - 1 * HOUR }),
    mailItem('colleague-mid', { lane: undefined, personTier: 'normal', personScore: 10, at: NOW - 2 * HOUR }),
    mailItem('family-old', { lane: undefined, personTier: 'explicit', personScore: 12, at: NOW - 4 * HOUR }),
  ];
  const fallbackMatters = groupMail(makeState(itemsFallback), itemsFallback, NOW).find((g) => g.id === 'matters');
  assert.deepEqual(fallbackMatters.items.map(({ id }) => id), ['stranger-new', 'colleague-mid', 'family-old']);
});

test('end-to-end Mail by person: anonymous relationship cues reach SORT_PROMPT without names/IDs; private items excluded; fallback works', async (t) => {
  let peopleApi = null;
  const people = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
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
              lane: 'matters',
              rank: m.relationship?.family ? 96 : m.relationship?.replyFrequency === 'often' ? 75 : 30,
              ask: 'Reply soon',
              line: `About ${m.subject}.`,
            })),
          }),
        };
      },
    }),
  };

  const imap = await startImap(t, {
    messages: [
      rawMsg(1, 'Initial ping', { at: T0 - 2 * HOUR, from: 'Stranger <stranger@example.com>' }),
      rawMsg(2, 'Secret medical mail', { at: T0 - 2 * HOUR, from: 'Dr Vera <vera@clinic.example>', body: 'PRIVATE-CLINIC-TOKEN' }),
    ],
  });
  const app = await startModule(t, { dataDir: await tempDir(t), modules: [people, ai], sorting: { tickMs: 20, settleMs: 5, agentFirst } });
  const { accounts: [account] } = await app.call('accounts', {
    type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Home',
  });
  await until(() => app.items().length === 2, 'initial mail synced');
  const secretItem = app.items().find((i) => i.title === 'Secret medical mail');
  await app.choose('private', { id: secretItem.id, private: true });
  await app.choose('account', { account: account.id, ai: 'agent' });
  await until(() => app.items().find((i) => i.title === 'Initial ping')?.mail?.lane === 'matters', 'initial sorted');

  const sourceId = `mail:${account.id}`;
  // Record permitted people evidence for Clara (family + frequent replies) and denied evidence for private Vera
  const claraRec = peopleApi.recordEvidence({ kind: 'email', address: 'clara@family.example', label: 'Clara Vance' }, 'replied', T0 - 4 * DAY_MS, { sourceId, refId: 'c1' });
  peopleApi.recordEvidence({ kind: 'email', address: 'clara@family.example', label: 'Clara Vance' }, 'replied', T0 - 3 * DAY_MS, { sourceId, refId: 'c2' });
  peopleApi.recordEvidence({ kind: 'email', address: 'clara@family.example', label: 'Clara Vance' }, 'replied', T0 - 2 * DAY_MS, { sourceId, refId: 'c3' });
  peopleApi.recordEvidence({ kind: 'email', address: 'clara@family.example', label: 'Clara Vance' }, 'replied', T0 - 1 * DAY_MS, { sourceId, refId: 'c4' });
  peopleApi.setPersonChoice(claraRec.personId, { family: true, important: true });
  // Private item evidence must be rejected by privacy gate
  assert.equal(peopleApi.recordEvidence({ kind: 'email', address: 'vera@clinic.example', label: 'Dr Vera' }, 'replied', T0 - DAY_MS, { sourceId, itemId: secretItem.id, refId: 'v1' }).recorded, false);
  await peopleApi.flush();

  // Verify mailSenderCue contains ONLY anonymous cue flags (zero names, zero addresses, zero person IDs, zero why-lines)
  const cue = peopleApi.mailSenderCue('clara@family.example', T0);
  assert.deepEqual(cue, { important: true, family: true, replyFrequency: 'often' });
  assert.doesNotMatch(JSON.stringify(cue), new RegExp(`${claraRec.personId}|Clara|family\\.example|Confirmed family|You replied`, 'i'));
  assert.equal(peopleApi.mailSenderCue('vera@clinic.example', T0), null, 'private sender has no cue');

  // New mail arrives from Clara (older) and Stranger (newer)
  imap.messages.push(
    rawMsg(3, 'Vendor quote', { at: T0 - 1 * MINUTE, from: 'Vendor <vendor@example.com>', body: 'Can you review the quote?' }),
    rawMsg(4, 'Sunday dinner', { at: T0 - 5 * MINUTE, from: 'Clara <clara@family.example>', body: 'Can you come for dinner?' }),
  );
  await app.call('check', {});
  await until(() => app.items().find((i) => i.title === 'Sunday dinner')?.mail?.agentRank === 96, 'Clara mail ranked by agent');

  const lastPrompt = asked.at(-1);
  const claraPrompt = lastPrompt.mails.find((m) => m.subject === 'Sunday dinner');
  const vendorPrompt = lastPrompt.mails.find((m) => m.subject === 'Vendor quote');
  assert.deepEqual(claraPrompt.relationship, { important: true, family: true, replyFrequency: 'often' });
  assert.equal(vendorPrompt.relationship, undefined);
  assert.doesNotMatch(JSON.stringify(asked), new RegExp(`${claraRec.personId}|PRIVATE-CLINIC-TOKEN|Secret medical mail`), 'no personId or private mail in prompts');

  // Both messages are in Needs you and display newest first.
  const mailItems = app.items().filter((i) => i.title === 'Sunday dinner' || i.title === 'Vendor quote');
  const grouped = groupMail(makeState(mailItems), mailItems, T0).find((g) => g.id === 'matters');
  assert.deepEqual(grouped.items.map((i) => i.title), ['Vendor quote', 'Sunday dinner']);

  // Over-budget fallback makes zero calls.
  const overData = { agentSortingBudget: 1, agentSorting: { day: new Date(T0).toISOString().slice(0, 10), calls: 1, byJob: { mail: 1 }, byDay: {} } };
  const overRunner = createAgentFirst({ now: () => T0, data: overData });
  let overPeople = null;
  const overAi = { id: 'ai', start: async () => ({ agentFirst: overRunner, askAs: async () => { throw new Error('should not be called over budget'); } }) };
  const imapOver = await startImap(t, {
    messages: [
      rawMsg(1, 'Newer stranger', { at: T0 - 1 * MINUTE, from: 'Stranger <s@example.com>' }),
      rawMsg(2, 'Older family', { at: T0 - 5 * MINUTE, from: 'Clara <clara@family.example>' }),
    ],
  });
  const overApp = await startModule(t, {
    dataDir: await tempDir(t),
    modules: [createPeopleModule({ onStart: (api) => { overPeople = api; } }), overAi],
    sorting: { tickMs: 20, settleMs: 5, agentFirst: overRunner },
  });
  const { accounts: [overAcc] } = await overApp.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imapOver.port, password: PASSWORD, label: 'Home' });
  await overApp.choose('account', { account: overAcc.id, ai: 'agent' });
  await until(() => overRunner.fallbackFor('mail')?.active && overApp.items().length === 2, 'over-budget fallback');
  assert.equal(overRunner.fallbackFor('mail').note, FALLBACK_NOTE);
  const c2 = overPeople.recordEvidence({ kind: 'email', address: 'clara@family.example', label: 'Clara' }, 'contact', T0, { sourceId: `mail:${overAcc.id}` });
  overPeople.setPersonChoice(c2.personId, { family: true });
  await overPeople.flush();
  const overItems = overApp.items();
  assert.ok(overItems.every((i) => i.mail.agentRank === undefined));
  const recentGroup = groupMail(makeState(overItems), overItems, T0).find((g) => g.id === 'recent');
  assert.deepEqual(recentGroup.items.map((i) => i.title), ['Newer stranger', 'Older family']);
});
