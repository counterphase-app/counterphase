/** Server integration tests for L2 people module: privacy, No AI, revocation purge, agents' door, routes, Pause/Off/Reset and decorate. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { createConfigFile } from '../server/config.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createPeopleModule } from '../server/modules/people/index.mjs';
import { DAY_MS } from '../server/modules/people/evidence.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { article, HOME, ok } from './server-choices-helpers.mjs';
import { until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const T0 = Date.now() - 60_000;
const FEED = { url: 'https://paper.example/feed', title: 'Harbour Paper' };

test('privacy & No AI: private/No AI accounts never enter people store, and revoking purges all dependent traces', async (t) => {
  let api = null;
  const people = createPeopleModule({ onStart: (a) => { api = a; } });
  const app = await openReaders(t, { feeds: [FEED], accounts: [HOME], modules: [people] });

  await app.store.upsertItems(`mail:${HOME.id}`, [
    { externalId: 'm1', kind: 'mail', sourceLabel: 'Home', title: 'Hello', author: 'Dr Nora <nora@clinic.example.com>', sender: 'nora@clinic.example.com', folder: 'INBOX', thread: ['th-1'], body: 'Secret text', publishedAt: T0 },
    { externalId: 'm2', kind: 'mail', sourceLabel: 'Home', title: 'Follow up', author: 'Dr Nora <nora@clinic.example.com>', sender: 'nora@clinic.example.com', folder: 'INBOX', thread: ['th-2'], body: 'More text', publishedAt: T0 },
  ]);
  const [m1, m2] = app.doors.person.listItems([FEED]).filter((i) => i.kind === 'mail');

  // Mail starts at No AI -> refused!
  const blockedNoAi = api.recordEvidence({ kind: 'email', address: 'nora@clinic.example.com', label: 'Dr Nora' }, 'replied', T0, { sourceId: `mail:${HOME.id}`, itemId: m1.id, refId: 'th-1' });
  assert.equal(blockedNoAi.recorded, false);
  assert.equal((await app.person('/api/people/list')).body.people.people.length, 0);

  // Person opens account to agent, marks m2 private -> m1 permitted, m2 & derived-from-m2 refused
  assert.equal((await app.person('/api/choices/account', { account: HOME.id, ai: 'agent' })).status, 200);
  assert.equal((await app.person('/api/choices/private', { id: m2.id, private: true })).status, 200);

  assert.equal(api.recordEvidence({ kind: 'email', address: 'nora@clinic.example.com', label: 'Dr Nora' }, 'replied', T0, { sourceId: `mail:${HOME.id}`, itemId: m2.id, refId: 'th-2' }).recorded, false);
  assert.equal(api.recordEvidence({ kind: 'email', address: 'nora@clinic.example.com', label: 'Dr Nora' }, 'replied', T0, { sourceId: `mail:${HOME.id}`, itemId: m1.id, basedOn: [m2.id], refId: 'th-3' }).recorded, false);

  // m1 is permitted
  const allowed = api.recordEvidence({ kind: 'email', address: 'nora@clinic.example.com', label: 'Dr Nora' }, 'replied', T0 - 2 * DAY_MS, { sourceId: `mail:${HOME.id}`, itemId: m1.id, refId: 'th-1' });
  assert.equal(allowed.recorded, true);
  assert.equal(api.recordEvidence({ kind: 'email', address: 'nora@clinic.example.com', label: 'Dr Nora' }, 'replied', T0 - DAY_MS, { sourceId: `mail:${HOME.id}`, itemId: m1.id, refId: 'th-1b' }).recorded, true);
  assert.equal(api.recordEvidence({ kind: 'email', address: 'nora@clinic.example.com', label: 'Dr Nora' }, 'replied', T0, { sourceId: `mail:${HOME.id}`, itemId: m1.id, refId: 'th-1c' }).recorded, true);
  await api.flush();

  const filePath = path.join(app.dataDir, 'modules', 'people.json');
  assert.ok((await fs.readFile(filePath, 'utf8')).includes('nora@clinic.example.com'));

  // Marking m1 private purges all dependent evidence from memory AND disk!
  assert.equal((await app.person('/api/choices/private', { id: m1.id, private: true })).status, 200);
  await api.flush();
  assert.equal((await app.person('/api/people/list')).body.people.people.length, 0);
  assert.ok(!(await fs.readFile(filePath, 'utf8')).includes('nora@clinic.example.com'), 'revoking privacy must purge disk record');
});

test('agents door is refused by default and respects explicit agentAccess setting', async (t) => {
  let api = null;
  const people = createPeopleModule({ onStart: (a) => { api = a; } });
  const app = await openReaders(t, { feeds: [FEED], accounts: [HOME], modules: [people] });
  await app.person('/api/choices/account', { account: HOME.id, ai: 'agent' });

  const jo = { kind: 'email', address: 'jo@example.com', label: 'Jo' };
  const r = api.recordEvidence(jo, 'replied', T0 - 2 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'c1', contactCardId: 'card-1' });
  api.recordEvidence(jo, 'replied', T0 - DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'c2' });
  api.recordEvidence(jo, 'replied', T0, { sourceId: `mail:${HOME.id}`, refId: 'c3' });
  api.recordEvidence({ kind: 'social', service: 'mastodon', server: 'mastodon.example', stableId: 'u1', handle: 'jo', label: 'Jo' }, 'follow', T0, { contactCardId: 'card-1' });
  await api.flush();

  // Default: agents' door refused on list and EVERY mutation route
  assert.equal((await app.agent('/api/people/list')).status, 403);
  assert.equal((await app.agent('/api/people/choice', { id: r.personId, important: true })).status, 403);
  assert.equal((await app.agent('/api/people/join', { suggestionId: 'sug-1' })).status, 403);
  assert.equal((await app.agent('/api/people/dismiss-suggestion', { suggestionId: 'sug-1' })).status, 403);
  assert.equal((await app.agent('/api/people/split', { id: r.personId, identityKey: 'email:jo@example.com' })).status, 403);
  assert.equal((await app.agent('/api/people/forget', { id: r.personId })).status, 403);
  assert.equal((await app.agent('/api/people/mode', { mode: 'off' })).status, 403);
  assert.equal((await app.agent('/api/people/reset', {})).status, 403);
  assert.equal((await app.agent('/api/people/settings', { agentAccess: 'summary' })).status, 403);

  // Agent snapshot leaks nothing about people
  const agentSnap = await app.agent(SERVER_API.items);
  assert.equal(agentSnap.body.modules?.people, undefined);
  assert.ok(!agentSnap.text.includes('jo@example.com'));

  // Person snapshot includes people status summary
  const personSnap = await app.person(SERVER_API.items);
  assert.equal(personSnap.body.modules.people.count, 2);
  assert.equal(personSnap.body.modules.people.suggestions, 1);
  assert.equal(personSnap.body.modules.people.agentAccess, 'none');

  // Person explicitly allows summary access -> agent sees opaque summary only (no email address, no suggestions, no raw evidence)
  assert.equal((await app.person('/api/people/settings', { agentAccess: 'summary' })).status, 200);
  const allowed = await app.agent('/api/people/list');
  assert.equal(allowed.status, 200);
  assert.ok(allowed.body.people.people.some((p) => p.name === 'Jo'));
  assert.ok(!allowed.text.includes('jo@example.com'), 'agent summary must never expose raw addresses');
  assert.ok(!allowed.text.includes('suggestions'), 'agent summary must never expose suggestions');

  // Person turns access back off -> refused immediately
  assert.equal((await app.person('/api/people/settings', { agentAccess: 'none' })).status, 200);
  assert.equal((await app.agent('/api/people/list')).status, 403);
});

test('person HTTP controls: Join, Split, Important/Not important, Family/Not family, Forget, Pause/Off/Reset and feed why-this', async (t) => {
  let api = null;
  const people = createPeopleModule({ onStart: (a) => { api = a; } });
  const ai = createAiModule({ askClaude: async () => { throw new Error('away'); }, tickMs: 50, settleMs: 0 });
  const app = await openReaders(t, { feeds: [FEED], accounts: [HOME], modules: [ai, people] });
  await app.person('/api/choices/account', { account: HOME.id, ai: 'agent' });

  await app.store.recordFetch(FEED.url, [
    article(1, { title: 'Harbour tides', author: 'Jo Example', body: 'Long text '.repeat(40), publishedAt: T0 }),
    article(2, { title: 'Bridge report', author: 'Other Writer', body: 'Long text '.repeat(40), publishedAt: T0 - 1000 }),
  ], ok);

  const joMail = { kind: 'email', address: 'jo@example.com', label: 'Jo' };
  const joByline = { kind: 'byline', source: FEED.url, sourceLabel: FEED.title, name: 'Jo Example' };

  const r1 = api.recordEvidence(joMail, 'replied', T0 - 4 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'm1', contactCardId: 'card-jo' });
  api.recordEvidence(joMail, 'replied', T0 - 3 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'm2' });
  api.recordEvidence(joMail, 'replied', T0 - 2 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'm3' });
  api.recordEvidence(joMail, 'replied', T0 - DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'm4' });

  api.recordEvidence(joByline, 'replied-post', T0 - 3 * DAY_MS, { sourceId: FEED.url, refId: 'p1', contactCardId: 'card-jo' });
  api.recordEvidence(joByline, 'replied-post', T0 - 2 * DAY_MS, { sourceId: FEED.url, refId: 'p2' });
  api.recordEvidence(joByline, 'replied-post', T0 - DAY_MS, { sourceId: FEED.url, refId: 'p3' });
  await api.flush();

  // Check feed item gets why-this and whyPersonId
  const snap1 = await app.person(SERVER_API.items);
  const joItem = snap1.body.items.find((i) => i.title === 'Harbour tides');
  assert.match(joItem.why, /You replied to three posts by Jo Example this month\./);
  assert.ok(joItem.whyPersonId);

  // Join via suggestion
  const list1 = (await app.person('/api/people/list')).body.people;
  assert.equal(list1.suggestions.length, 1);
  const joinedRes = await app.person('/api/people/join', { suggestionId: list1.suggestions[0].id });
  assert.equal(joinedRes.status, 200);
  assert.equal(joinedRes.body.people.people.length, 1);
  const personId = joinedRes.body.personId;

  // Choice controls: Family, Not family, Important, Not important
  let res = await app.person('/api/people/choice', { id: personId, family: true });
  assert.equal(res.body.people.people[0].choices.family, true);
  res = await app.person('/api/people/choice', { id: personId, notFamily: true });
  assert.equal(res.body.people.people[0].choices.family, false);
  assert.equal(res.body.people.people[0].choices.notFamily, true);
  res = await app.person('/api/people/choice', { id: personId, important: true });
  assert.equal(res.body.people.people[0].choices.important, true);
  res = await app.person('/api/people/choice', { id: personId, notImportant: true });
  assert.equal(res.body.people.people[0].choices.notImportant, true);
  assert.equal(res.body.people.people[0].scores.mail.score, 0);
  res = await app.person('/api/people/choice', { id: personId, clear: 'notImportant', important: true });
  assert.equal(res.body.people.people[0].choices.important, true);

  // Split restores both histories
  const bylineKey = res.body.people.people[0].identities.find((i) => i.kind === 'byline').key;
  const splitRes = await app.person('/api/people/split', { id: personId, identityKey: bylineKey });
  assert.equal(splitRes.status, 200);
  assert.equal(splitRes.body.people.people.length, 2);

  // AI Pause stops people collection automatically
  assert.equal((await app.person('/api/ai/learning/pause', { until: null })).status, 200);
  assert.equal(api.recordEvidence({ kind: 'email', address: 'paused@example.com' }, 'contact', T0, { sourceId: `mail:${HOME.id}` }).recorded, false);
  assert.equal((await app.person('/api/ai/learning/resume', {})).status, 200);

  // Off removes learned effects everywhere (including feed why-this)
  assert.equal((await app.person('/api/people/mode', { mode: 'off' })).status, 200);
  const snapOff = await app.person(SERVER_API.items);
  const joItemOff = snapOff.body.items.find((i) => i.title === 'Harbour tides');
  assert.equal(joItemOff.whyPersonId, undefined);
  assert.equal((await app.person('/api/people/mode', { mode: 'on' })).status, 200);

  // Reset clears behavioural evidence while keeping explicit Important choice
  const resetRes = await app.person('/api/people/reset', {});
  assert.equal(resetRes.status, 200);
  assert.equal(resetRes.body.people.people.length, 1);
  assert.equal(resetRes.body.people.people[0].choices.important, true);
  assert.equal(resetRes.body.people.people[0].scores.mail.items, 0);

  // Forget removes the person completely
  const forgetRes = await app.person('/api/people/forget', { id: resetRes.body.people.people[0].id });
  assert.equal(forgetRes.status, 200);
  assert.equal(forgetRes.body.people.people.length, 0);
});

test('order.mjs passes anonymous personSignal to the agent (never names, addresses or why-lines) and uses numeric lift only when unscored', async (t) => {
  let api = null;
  const cloudPrompts = [];
  const people = createPeopleModule({ onStart: (a) => { api = a; } });
  const ai = createAiModule({
    askClaude: async ({ systemPrompt, prompt }) => {
      cloudPrompts.push(`${systemPrompt}\n${prompt}`);
      const parsed = JSON.parse(prompt);
      return {
        text: JSON.stringify({
          items: (parsed.items || []).map(({ n, personSignal }) => ({
            n,
            importance: personSignal?.engagement === 'high' ? 75 : 50,
            summary: 'A neutral summary of the article.',
            subjects: ['harbour'],
          })),
        }),
      };
    },
    tickMs: 20,
    quietMs: 0,
    minBatch: 1,
    settleMs: 0,
  });
  const app = await openReaders(t, { feeds: [FEED], accounts: [HOME], modules: [ai, people] });
  await app.person('/api/choices/account', { account: HOME.id, ai: 'agent' });

  // Two articles in a multi-author feed: Barnaby Wren's is 4 hours OLDER than Other Writer's
  const HOUR_MS = 3_600_000;
  await app.store.recordFetch(FEED.url, [
    article(1, { title: 'Newer estuary notice', author: 'Other Writer', body: 'Ordinary harbour notice with enough text for a summary. '.repeat(8), publishedAt: T0 }),
    article(2, { title: 'Older tide study', author: 'Barnaby Wren', body: 'Detailed tide measurements along the northern pier. '.repeat(8), publishedAt: T0 - 4 * HOUR_MS }),
  ], ok);

  // Seed People store with:
  // 1) Confirmed family in Mail (Zinnia Kestrel) — must NEVER leak into cloud prompts
  const zinniaMail = { kind: 'email', address: 'zinnia.kestrel@example.com', label: 'Zinnia Kestrel' };
  api.recordEvidence(zinniaMail, 'family', T0 - 4 * DAY_MS, { sourceId: `mail:${HOME.id}`, confirmedByPerson: true });
  api.recordEvidence(zinniaMail, 'replied', T0 - 3 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'zk-1' });
  api.recordEvidence(zinniaMail, 'replied', T0 - 2 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'zk-2' });
  api.recordEvidence(zinniaMail, 'replied', T0 - 1 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'zk-3' });

  // 2) Replied feed author (Barnaby Wren) — lifts his older article above Newer estuary notice locally!
  const barnabyByline = { kind: 'byline', source: FEED.url, sourceLabel: FEED.title, name: 'Barnaby Wren' };
  api.recordEvidence(barnabyByline, 'replied-post', T0 - 4 * DAY_MS, { sourceId: FEED.url, refId: 'bw-1' });
  api.recordEvidence(barnabyByline, 'replied-post', T0 - 3 * DAY_MS, { sourceId: FEED.url, refId: 'bw-2' });
  api.recordEvidence(barnabyByline, 'replied-post', T0 - 2 * DAY_MS, { sourceId: FEED.url, refId: 'bw-3' });
  api.recordEvidence(barnabyByline, 'replied-post', T0 - 1 * DAY_MS, { sourceId: FEED.url, refId: 'bw-4' });
  await api.flush();

  // Enable cloud Claude model and trigger scoring
  const config = createConfigFile(app.dataDir);
  await config.write({ ...(await config.read()), ai: { type: 'cli', cli: 'claude', model: 'default', effort: 'low' } });
  await app.person(SERVER_API.items);
  await until(() => cloudPrompts.length > 0, 'cloud AI scoring call');

  // Prove ZERO people names, addresses, choices, why-lines or taste names entered the cloud prompt
  const combinedPrompt = cloudPrompts.join('\n');
  for (const forbidden of ['Zinnia', 'Kestrel', 'zinnia.kestrel@example.com', 'Barnaby', 'Wren', 'Confirmed family', 'You replied to', '"names"']) {
    assert.ok(!combinedPrompt.includes(forbidden), `cloud prompt must never include ${forbidden}`);
  }

  // Wait briefly for scoring result to land, then verify local order.mjs ranking lifts Barnaby's older article first!
  await until(async () => {
    const { body } = await app.person(SERVER_API.items);
    return body.items.some((i) => i.title === 'Older tide study' && i.gist);
  }, 'scored item');

  const ranked = (await app.person(SERVER_API.items)).body.items.filter((i) => i.kind === 'reading');
  assert.equal(ranked[0].title, 'Older tide study', 'local people feed lift should rank Barnaby Wren above the 4h newer article');
  assert.match(ranked[0].why, /You replied to four posts by Barnaby Wren this month\./);
  assert.ok(ranked[0].whyPersonId);
});

test('L1 Turn learning off and Reset learning hook into People (Off stops evidence & lift; Reset keeps explicit choices)', async (t) => {
  let api = null;
  const people = createPeopleModule({ onStart: (a) => { api = a; } });
  const ai = createAiModule({ askClaude: async () => { throw new Error('away'); }, tickMs: 50, settleMs: 0 });
  const app = await openReaders(t, { feeds: [FEED], accounts: [HOME], modules: [ai, people] });
  await app.person('/api/choices/account', { account: HOME.id, ai: 'agent' });

  const HOUR_MS = 3_600_000;
  await app.store.recordFetch(FEED.url, [
    article(1, { title: 'Newer plain piece', author: 'Other Writer', body: 'Plain text. '.repeat(30), publishedAt: T0 }),
    article(2, { title: 'Older friend piece', author: 'Clara Moss', body: 'Friend text. '.repeat(30), publishedAt: T0 - 4 * HOUR_MS }),
  ], ok);

  const claraByline = { kind: 'byline', source: FEED.url, sourceLabel: FEED.title, name: 'Clara Moss' };
  const rClara = api.recordEvidence(claraByline, 'replied-post', T0 - 4 * DAY_MS, { sourceId: FEED.url, refId: 'cm-1' });
  api.recordEvidence(claraByline, 'replied-post', T0 - 3 * DAY_MS, { sourceId: FEED.url, refId: 'cm-2' });
  api.recordEvidence(claraByline, 'replied-post', T0 - 2 * DAY_MS, { sourceId: FEED.url, refId: 'cm-3' });
  api.recordEvidence(claraByline, 'replied-post', T0 - 1 * DAY_MS, { sourceId: FEED.url, refId: 'cm-4' });

  const famMail = { kind: 'email', address: 'leo.moss@example.com', label: 'Leo Moss' };
  const rLeo = api.recordEvidence(famMail, 'replied', T0 - 3 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'lm-1' });
  api.recordEvidence(famMail, 'replied', T0 - 2 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'lm-2' });
  api.recordEvidence(famMail, 'replied', T0 - 1 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'lm-3' });
  await app.person('/api/people/choice', { id: rLeo.personId, family: true });
  await app.person('/api/people/choice', { id: rClara.personId, important: true });
  // One person with evidence ONLY (no explicit choice) — should be cleared by Reset
  const tempMail = { kind: 'email', address: 'temp@example.com', label: 'Temp Contact' };
  api.recordEvidence(tempMail, 'replied', T0 - 3 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'tm-1' });
  api.recordEvidence(tempMail, 'replied', T0 - 2 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'tm-2' });
  api.recordEvidence(tempMail, 'replied', T0 - 1 * DAY_MS, { sourceId: `mail:${HOME.id}`, refId: 'tm-3' });
  await api.flush();

  // Before Off: Clara's older article ranks first
  let ranked = (await app.person(SERVER_API.items)).body.items.filter((i) => i.kind === 'reading');
  assert.equal(ranked[0].title, 'Older friend piece');
  assert.ok(ranked[0].whyPersonId);

  // L1 Turn learning off -> stops People evidence AND removes People lift everywhere
  assert.equal((await app.person('/api/ai/learning/off', { off: true })).status, 200);
  const blocked = api.recordEvidence({ kind: 'email', address: 'new@example.com', label: 'New' }, 'replied', T0, { sourceId: `mail:${HOME.id}`, refId: 'n1' });
  assert.equal(blocked.recorded, false);
  assert.equal(blocked.reason, 'learning_off');
  assert.equal((await app.person('/api/people/list')).body.people.mode, 'off');

  ranked = (await app.person(SERVER_API.items)).body.items.filter((i) => i.kind === 'reading');
  assert.equal(ranked[0].title, 'Newer plain piece', 'when L1 learning is off, people lift is removed');
  assert.equal(ranked.find((i) => i.title === 'Older friend piece').whyPersonId, undefined);

  // Turn L1 learning back on -> People learning and lift resume
  assert.equal((await app.person('/api/ai/learning/off', { off: false })).status, 200);
  assert.equal((await app.person('/api/people/list')).body.people.mode, 'on');
  ranked = (await app.person(SERVER_API.items)).body.items.filter((i) => i.kind === 'reading');
  assert.equal(ranked[0].title, 'Older friend piece');

  // L1 Reset learning -> clears People behavioural evidence while keeping explicit Family / Important choices!
  assert.equal((await app.person('/api/ai/learning/reset', {})).status, 200);
  await api.flush();
  const afterReset = (await app.person('/api/people/list')).body.people.people;
  assert.equal(afterReset.length, 2, 'only people with explicit wishes survive reset');
  assert.ok(!afterReset.some((p) => p.name === 'Temp Contact'));
  const leo = afterReset.find((p) => p.name === 'Leo Moss');
  const clara = afterReset.find((p) => p.name === 'Clara Moss');
  assert.equal(leo.choices.family, true);
  assert.equal(leo.scores.mail.items, 0);
  assert.equal(leo.scores.mail.score, 12);
  assert.equal(clara.choices.important, true);
  assert.equal(clara.scores.feed.items, 0);
  assert.equal(clara.scores.feed.score, 15);
});
