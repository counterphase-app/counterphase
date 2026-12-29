/**
 * Run 4 acceptance (people-centred learning): guarded agent JSONC customisation with Undo.
 *
 * Verifies that saving/undoing/removing `people.jsonc` preferences reconciles with the local people
 * store's explicit choices — a JSONC override applies on save, and its Undo/removal restores the
 * choices that were in place before the override (including empty preferences and across a restart),
 * while a newer independent person choice is respected. Also confirms the guarded routes are
 * person-only for apply/Undo, that agent proposals never auto-apply, and that privacy and Pause/Off
 * are honoured. No cloud call is made anywhere in this path.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createAiModule } from '../server/modules/ai/index.mjs';
import { createPeopleModule } from '../server/modules/people/index.mjs';
import { createPeopleStore } from '../server/modules/people/store.mjs';
import { ok } from './server-choices-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const FEED = { url: 'https://paper.example/feed', title: 'Harbour Paper' };
const T0 = Date.now() - 60_000;

/** Create a local person (byline identity) in a people store and return its opaque ID. */
function seedPerson(store, name, at = T0) {
  const res = store.recordEvidence(
    { kind: 'byline', source: FEED.url, sourceLabel: FEED.title, name },
    'read-post', at, { refId: `ref-${name}`, sourceId: FEED.url },
  );
  assert.equal(res.recorded, true);
  return res.personId;
}

// ---- Store-level: the applyOverridePreferences reconcile ------------------------------------------

test('applyChoiceOverrides applies a people.jsonc override and restores prior choices on removal', () => {
  const store = createPeopleStore({ now: () => T0 });
  const personId = seedPerson(store, 'Jo Example');
  store.setPersonChoice(personId, { notImportant: true });
  assert.equal(store.getPerson(personId).choices.notImportant, true);

  // Saving people.jsonc { family: true, notImportant: false } applies it.
  store.applyChoiceOverrides({ [personId]: { family: true, notImportant: false } });
  assert.equal(store.getPerson(personId).choices.family, true);
  assert.equal(store.getPerson(personId).choices.notImportant, undefined);

  // Undo/removal (empty preferences) restores the choices captured before the override.
  store.applyChoiceOverrides({});
  assert.equal(store.getPerson(personId).choices.notImportant, true);
  assert.equal(store.getPerson(personId).choices.family, undefined);
});

test('applyChoiceOverrides keeps the original baseline across a restart and re-applies idempotently', () => {
  const store1 = createPeopleStore({ now: () => T0 });
  const personId = seedPerson(store1, 'Jo Example');
  store1.setPersonChoice(personId, { notImportant: true });
  store1.applyChoiceOverrides({ [personId]: { family: true, notImportant: false } });
  assert.equal(store1.getPerson(personId).choices.family, true);

  // Simulate a restart: a fresh store reads the persisted record (baseline retained).
  const store2 = createPeopleStore({ initial: store1.getData(), now: () => T0 });
  // Startup re-application with the same spec is a no-op, never re-baselining.
  store2.applyChoiceOverrides({ [personId]: { family: true, notImportant: false } });
  assert.equal(store2.getPerson(personId).choices.family, true);

  // Undo after the restart still restores the pre-override choices.
  store2.applyChoiceOverrides({});
  assert.equal(store2.getPerson(personId).choices.notImportant, true);
  assert.equal(store2.getPerson(personId).choices.family, undefined);
});

test('applyChoiceOverrides respects a newer independent person choice made while the override is active', () => {
  const store = createPeopleStore({ now: () => T0 });
  const personId = seedPerson(store, 'Jo Example');
  store.applyChoiceOverrides({ [personId]: { family: true } });
  assert.equal(store.getPerson(personId).choices.family, true);

  // The person independently marks the same person important (a field the override does not control).
  store.setPersonChoice(personId, { important: true });

  // Removal reverts the override's own effect (family) and keeps the independent choice (important).
  store.applyChoiceOverrides({});
  assert.equal(store.getPerson(personId).choices.family, undefined);
  assert.equal(store.getPerson(personId).choices.important, true);
});

test('the override reconcile is synchronous and never calls fetch', (t) => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = (...args) => { calls.push(args); throw new Error('no fetch'); };
  t.after(() => { globalThis.fetch = realFetch; });

  const store = createPeopleStore({ now: () => T0 });
  const personId = seedPerson(store, 'Jo Example');
  store.setPersonChoice(personId, { notImportant: true });
  store.applyChoiceOverrides({ [personId]: { family: true, notImportant: false } });
  store.applyChoiceOverrides({});

  assert.equal(calls.length, 0, 'no fetch call anywhere in the override path');
  assert.equal(store.getPerson(personId).choices.notImportant, true);
});

// ---- Server routes: save applies, undo/empty removal restores ------------------------------------

test('people.jsonc save applies to choices; undo and empty preferences restore the prior choices', async (t) => {
  let peopleApi = null;
  const ai = createAiModule({ askCloud: async () => { throw new Error('no cloud'); } });
  const people = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
  const app = await openReaders(t, { feeds: [FEED], modules: [ai, people] });

  const jo = peopleApi.recordEvidence(
    { kind: 'byline', source: FEED.url, sourceLabel: FEED.title, name: 'Jo Example' },
    'read-post', T0, { refId: 'r1', sourceId: FEED.url },
  );
  peopleApi.setPersonChoice(jo.personId, { notImportant: true });
  await peopleApi.flush();

  const choicesOf = async () => (await app.person('/api/people/list')).body.people.people.find((p) => p.id === jo.personId).choices;
  assert.equal((await choicesOf()).notImportant, true);

  const overrideText = JSON.stringify({ counterphase: 1, preferences: { [jo.personId]: { family: true, notImportant: false } } });

  // Person save applies.
  assert.equal((await app.person('/api/ai/overrides/save', { file: 'people.jsonc', text: overrideText })).status, 200);
  assert.equal((await choicesOf()).family, true);
  assert.equal((await choicesOf()).notImportant, false);

  // Undo restores the previous file and the previous person choices.
  assert.equal((await app.person('/api/ai/overrides/undo', {})).status, 200);
  assert.equal((await choicesOf()).family, false);
  assert.equal((await choicesOf()).notImportant, true);

  // Re-apply, then remove by saving empty preferences: prior choices are restored again.
  assert.equal((await app.person('/api/ai/overrides/save', { file: 'people.jsonc', text: overrideText })).status, 200);
  assert.equal((await choicesOf()).family, true);
  assert.equal((await app.person('/api/ai/overrides/save', { file: 'people.jsonc', text: '{"counterphase":1,"preferences":{}}' })).status, 200);
  assert.equal((await choicesOf()).family, false);
  assert.equal((await choicesOf()).notImportant, true);
});

test('guarded override routes: agent propose queues without applying, person confirm applies, forbidden keys and name/address keys are rejected', async (t) => {
  let peopleApi = null;
  const ai = createAiModule({ askCloud: async () => { throw new Error('no cloud'); } });
  const people = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
  const app = await openReaders(t, { feeds: [FEED], modules: [ai, people] });

  const jo = peopleApi.recordEvidence(
    { kind: 'byline', source: FEED.url, sourceLabel: FEED.title, name: 'Jo Example' },
    'read-post', T0, { refId: 'r1', sourceId: FEED.url },
  );
  await peopleApi.flush();

  const choicesOf = async () => (await app.person('/api/people/list')).body.people.people.find((p) => p.id === jo.personId).choices;

  // Agent propose validates and queues, but is NEVER applied.
  const propose = await app.agent('/api/ai/overrides/propose', {
    file: 'people.jsonc',
    text: JSON.stringify({ counterphase: 1, preferences: { [jo.personId]: { important: true } } }),
  });
  assert.equal(propose.status, 200);
  assert.equal(propose.body.proposed, true);
  assert.equal(propose.body.requiresConfirmation, true);
  assert.equal((await choicesOf()).important, false, 'agent proposal must not apply');

  // Agents can never save or undo.
  assert.equal((await app.agent('/api/ai/overrides/save', { file: 'people.jsonc', text: '{"counterphase":1,"preferences":{}}' })).status, 403);
  assert.equal((await app.agent('/api/ai/overrides/undo', {})).status, 403);

  // Person confirms the proposal: now it applies.
  assert.equal((await app.person('/api/ai/overrides/confirm', { proposalId: propose.body.proposalId })).status, 200);
  assert.equal((await choicesOf()).important, true);

  // Forbidden keys are rejected on the guarded propose door (not_allowed → 403).
  const forbidden = await app.agent('/api/ai/overrides/propose', { file: 'people.jsonc', text: '{"counterphase":1,"private":true}' });
  assert.equal(forbidden.status, 403);
  assert.match(forbidden.body.message, /widen access or raise spending limits/i);

  // people.jsonc keyed by a name or email address is rejected (person save door).
  const nameKey = await app.person('/api/ai/overrides/save', {
    file: 'people.jsonc',
    text: '{"counterphase":1,"preferences":{"jo@example.com":{"important":true}}}',
  });
  assert.equal(nameKey.status, 400);
  assert.match(nameKey.body.message, /never names or addresses/i);
});

test('privacy, Pause/Off and Reset: private purges, paused/off suppress, Reset keeps explicit choices', async (t) => {
  let peopleApi = null;
  const ai = createAiModule({ askCloud: async () => { throw new Error('no cloud'); } });
  const people = createPeopleModule({ onStart: (api) => { peopleApi = api; } });
  const app = await openReaders(t, { feeds: [FEED], modules: [ai, people] });

  await app.store.recordFetch(FEED.url, [
    { guid: 'p1', url: 'https://paper.example/p1', title: 'Private note', author: 'Jo Example', excerpt: 'x', body: 'Text '.repeat(20), publishedAt: T0 },
  ], ok);
  const item = app.doors.person.listItems([FEED]).find((i) => i.title === 'Private note');

  const jo = peopleApi.recordEvidence({ kind: 'byline', source: FEED.url, sourceLabel: FEED.title, name: 'Jo Example' }, 'read-post', T0, { refId: 'p1', itemId: item.id, sourceId: FEED.url });
  assert.equal(jo.recorded, true);
  await peopleApi.flush();
  assert.equal((await app.person('/api/people/list')).body.people.people.length, 1);

  // Revoking an item to private purges every dependent people trace.
  await app.person('/api/choices/private', { id: item.id, private: true });
  await peopleApi.flush();
  assert.equal((await app.person('/api/people/list')).body.people.people.length, 0);

  const sam = { kind: 'byline', source: FEED.url, sourceLabel: FEED.title, name: 'Sam Vale' };

  // Paused then Off suppress new behavioural evidence.
  await app.person('/api/people/mode', { mode: 'paused' });
  assert.equal(peopleApi.recordEvidence(sam, 'read-post', T0, { refId: 'p2' }).recorded, false);
  await app.person('/api/people/mode', { mode: 'off' });
  assert.equal(peopleApi.recordEvidence(sam, 'read-post', T0, { refId: 'p3' }).recorded, false);
  await app.person('/api/people/mode', { mode: 'on' });

  // Reset keeps explicit choices while clearing behavioural evidence.
  const samRec = peopleApi.recordEvidence(sam, 'read-post', T0, { refId: 'p4' });
  peopleApi.setPersonChoice(samRec.personId, { important: true });
  await peopleApi.flush();
  const reset = await app.person('/api/people/reset', {});
  const samAfter = reset.body.people.people.find((p) => p.id === samRec.personId);
  assert.equal(samAfter.choices.important, true);
  assert.equal(samAfter.scores.feed.items, 0);
});

test('removing one override restores its opposite even when another override stays active', () => {
  const store = createPeopleStore({ now: () => T0 });
  const id = seedPerson(store, 'Ada Example');
  store.setPersonChoice(id, { notImportant: true, notFamily: true });
  store.applyChoiceOverrides({ [id]: { important: true, family: true } });
  assert.deepEqual(store.getPerson(id).choices, { updatedAt: T0, important: true, family: true });
  store.applyChoiceOverrides({ [id]: { family: true } });
  assert.deepEqual(store.getPerson(id).choices, { updatedAt: T0, notImportant: true, family: true });
  store.applyChoiceOverrides({});
  assert.deepEqual(store.getPerson(id).choices, { updatedAt: T0, notImportant: true, notFamily: true });
});

test('explicit choices survive unrelated edits, restart and removal even when they match the override', () => {
  const store = createPeopleStore({ now: () => T0 });
  const id = seedPerson(store, 'Lin Example');
  store.applyChoiceOverrides({ [id]: { important: true, family: true } });
  store.setPersonChoice(id, { important: true, notFamily: true });
  store.applyChoiceOverrides({ [id]: { important: true } });
  const reopened = createPeopleStore({ initial: store.getData(), now: () => T0 });
  reopened.applyChoiceOverrides({});
  assert.deepEqual(reopened.getPerson(id).choices, { updatedAt: T0, important: true, notFamily: true });
});
