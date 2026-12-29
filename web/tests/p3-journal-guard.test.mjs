/** P3 B guard tests (written first): Journal is off and private by default — never to AI, agents, phone or notices. */
import assert from 'node:assert/strict';
import test from 'node:test';

import journal from '../server/modules/journal/index.mjs';
import { JOURNAL_PROMPTS, promptForDay } from '../server/modules/journal/prompts.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { openReaders } from './server-readers-helpers.mjs';

const FORBIDDEN_TOPICS = /\b(health|weight|calorie|calories|symptom|medicine|doctor|sleep|workout|exercise|money|salary|budget|debt|invest|savings|income|spend|therapy|therapist|trauma|anxiety|depression|mental health|medication|streak|score)\b/i;

test('journal prompts: at least 60, unique, calm, and never about health, money or therapy', () => {
  assert.ok(JOURNAL_PROMPTS.length >= 60, `expected >= 60 prompts, got ${JOURNAL_PROMPTS.length}`);
  assert.equal(new Set(JOURNAL_PROMPTS).size, JOURNAL_PROMPTS.length, 'all prompts are unique');
  for (const prompt of JOURNAL_PROMPTS) {
    assert.ok(prompt.length >= 10 && prompt.length <= 120, `reasonable prompt length: ${prompt}`);
    assert.doesNotMatch(prompt, FORBIDDEN_TOPICS, `prompt must not touch health/money/therapy: ${prompt}`);
  }
  assert.equal(promptForDay('2026-12-14'), promptForDay('2026-12-14'));
  assert.notEqual(promptForDay('2026-12-14'), promptForDay('2026-12-15'));
});

test('journal is off and private by default: invisible to agents, AI, phone and notices', async (t) => {
  const app = await openReaders(t, { accounts: [], modules: [journal] });
  const initial = await app.person('/api/journal/list');
  assert.equal(initial.status, 200);
  assert.equal(initial.body.enabled, false);
  assert.equal(initial.body.shareWithAgent, false);
  assert.deepEqual(initial.body.entries, []);

  // Person enables journal and writes a private entry
  assert.equal((await app.person('/api/journal/settings', { enabled: true, window: 'all' })).status, 200);
  const secret = 'Quiet walk along the canal before rain started.';
  const added = await app.person('/api/journal/add', { text: secret, day: '2026-12-14', time: '08:15' });
  assert.equal(added.status, 200);
  assert.ok(added.body.entry.id);

  // 1. Agent cannot read /api/journal/list while private
  const agentList = await app.agent('/api/journal/list');
  assert.equal(agentList.status, 403);
  assert.doesNotMatch(agentList.text, /Quiet walk along the canal/);

  // 2. Agent cannot write, edit, delete, export or change settings
  assert.notEqual((await app.agent('/api/journal/settings', { shareWithAgent: true })).status, 200);
  assert.notEqual((await app.agent('/api/journal/add', { text: 'Injected' })).status, 200);
  assert.notEqual((await app.agent('/api/journal/edit', { id: added.body.entry.id, text: 'Tampered' })).status, 200);
  assert.notEqual((await app.agent('/api/journal/delete', { id: added.body.entry.id })).status, 200);
  assert.notEqual((await app.agent('/api/journal/export')).status, 200);

  // 3. Never leaks into agent snapshot, items or needs (and phone/AI doors see nothing)
  const agentSnap = await app.agent(SERVER_API.items);
  assert.equal(agentSnap.status, 200);
  assert.doesNotMatch(agentSnap.text, /Quiet walk along the canal/);
  assert.equal(agentSnap.body.modules?.journal, undefined);
  assert.deepEqual(agentSnap.body.needs, []);

  // 4. Person snapshot has no journal notices/reminders in needs
  const personSnap = await app.person(SERVER_API.items);
  assert.deepEqual(personSnap.body.needs, []);
  assert.equal(personSnap.body.modules.journal.entries.length, 1);

  // 5. Explicitly opening to the agent allows read-only access, and closing revokes it immediately
  assert.equal((await app.person('/api/journal/settings', { shareWithAgent: true })).status, 200);
  const sharedList = await app.agent('/api/journal/list');
  assert.equal(sharedList.status, 200);
  assert.equal(sharedList.body.entries.length, 1);
  assert.equal(sharedList.body.entries[0].text, secret);
  // Still read-only for agent
  assert.notEqual((await app.agent('/api/journal/add', { text: 'Nope' })).status, 200);

  assert.equal((await app.person('/api/journal/settings', { shareWithAgent: false })).status, 200);
  assert.equal((await app.agent('/api/journal/list')).status, 403);
});

test('journal media routes refuse the agents door, and shared view never leaks pictures or audio', async (t) => {
  const app = await openReaders(t, {
    accounts: [],
    pages: { 'https://parks.example/walk': '<html><head><title>Canal Walk</title></head></html>' },
    modules: [journal],
  });
  await app.person('/api/journal/settings', { enabled: true, window: 'all' });

  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
  const tinyWav = (() => {
    const b = Buffer.alloc(60);
    b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(52, 4); b.write('WAVEfmt ', 8, 'latin1');
    b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
    b.write('data', 36, 'latin1'); b.writeUInt32LE(16, 40);
    return b;
  })();

  const upPic = await app.person('/api/journal/upload', { kind: 'picture', name: 'canal.png', data: tinyPng.toString('base64') });
  const upAud = await app.person('/api/journal/upload', { kind: 'audio', name: 'memo.wav', durationSec: 4, data: tinyWav.toString('base64') });
  assert.equal(upPic.status, 200);
  assert.equal(upAud.status, 200);

  const added = await app.person('/api/journal/add', {
    text: 'Quiet morning by the lock.',
    day: '2026-12-15',
    time: '08:00',
    pictureIds: [upPic.body.attachment.id],
    audioIds: [upAud.body.attachment.id],
    audioTranscripts: { [upAud.body.attachment.id]: 'Spotted a heron on the far bank.' },
    links: [{ url: 'https://parks.example/walk', title: 'Canal Walk' }],
  });
  assert.equal(added.status, 200);
  const entry = added.body.entry;

  // Every new journal route refuses the agents' door
  assert.equal((await app.agent(`/api/journal/media?id=${entry.pictures[0].id}&size=full`)).status, 403);
  assert.equal((await app.agent(`/api/journal/media?id=${entry.audio[0].id}&size=full`)).status, 403);
  assert.equal((await app.agent('/api/journal/upload', { kind: 'picture', name: 'x.png', data: tinyPng.toString('base64') })).status, 403);
  assert.equal((await app.agent('/api/journal/link-preview', { url: 'https://parks.example/walk' })).status, 403);
  assert.equal((await app.agent('/api/journal/attachment/delete', { entryId: entry.id, kind: 'picture', attachmentId: entry.pictures[0].id })).status, 403);
  assert.equal((await app.agent('/api/journal/stage/remove', { id: 'jp-000000000000' })).status, 403);
  assert.equal((await app.agent('/api/journal/transcript', { entryId: entry.id, attachmentId: entry.audio[0].id, transcript: 'Tampered' })).status, 403);
  assert.equal((await app.agent('/api/journal/open-folder', {})).status, 403);

  // Even when shareWithAgent is explicitly ON: agent sees ONLY text, links and transcripts — NEVER pictures or audio!
  await app.person('/api/journal/settings', { shareWithAgent: true });
  const shared = await app.agent('/api/journal/list');
  assert.equal(shared.status, 200);
  assert.equal(shared.body.entries.length, 1);
  const sharedEntry = shared.body.entries[0];
  assert.equal(sharedEntry.text, 'Quiet morning by the lock.');
  assert.deepEqual(sharedEntry.links, [{ url: 'https://parks.example/walk', title: 'Canal Walk' }]);
  assert.deepEqual(sharedEntry.transcripts, ['Spotted a heron on the far bank.']);
  assert.equal(sharedEntry.pictures, undefined, 'pictures must NEVER be sent to agent');
  assert.equal(sharedEntry.audio, undefined, 'audio must NEVER be sent to agent');
  assert.doesNotMatch(shared.text, /canal\.png|memo\.wav|jp-|ja-|copyFolder/);

  // Media endpoint stays refused to the agents' door even when shareWithAgent is ON
  assert.equal((await app.agent(`/api/journal/media?id=${entry.pictures[0].id}&size=full`)).status, 403);
  assert.equal((await app.agent(`/api/journal/media?id=${entry.audio[0].id}&size=full`)).status, 403);

  // Agent snapshot never includes journal data or attachments
  const agentSnap = await app.agent(SERVER_API.items);
  assert.equal(agentSnap.body.modules?.journal, undefined);
  assert.doesNotMatch(agentSnap.text, /Quiet morning by the lock|Spotted a heron|Canal Walk|canal\.png|memo\.wav/);
});
