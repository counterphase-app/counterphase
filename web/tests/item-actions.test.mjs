import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { algorithm } from '../server/modules/ai/algorithm.mjs';
import { learn } from '../server/modules/ai/habits.mjs';
import { feedContentHash } from '../server/modules/ai/order.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { openMailLearning } from '../server/modules/mail/learning-state.mjs';
import { createRulesModule } from '../server/modules/rules/index.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const NOW = Date.now();
const SOURCE = 'https://paper.example/feed';
const LABELS = { topic: 'Technology', subjects: ['Apple'], angle: 'rumour' };

test('strong explicit feedback teaches a subject and story kind from one item', () => {
  const source = { sourceKey: SOURCE, source: 'The Paper', ...LABELS, at: NOW };
  const weights = algorithm().evidence;
  assert.ok(Math.abs(weights.lessLikeThis) > Math.abs(weights.opened));
  assert.ok(weights.moreLikeThis > weights.read);
  for (const wish of ['more', 'less']) {
    const lessons = learn({ first: { ...source, did: 'opened', feedback: { wish, at: NOW } } }, NOW);
    assert.equal(Math.sign(lessons.points('other source', LABELS.topic, LABELS)), wish === 'more' ? 1 : -1);
    assert.equal(lessons.points(SOURCE, LABELS.topic, { ...LABELS, angle: 'review' }), 0);
    assert.equal(lessons.points(SOURCE, LABELS.topic, { ...LABELS, subjects: ['Other company'] }), 0);
    assert.equal(lessons.points(SOURCE, LABELS.topic), 0);
  }
});

test('Less lowers similar rumours across sources, leaves the review alone and is reversible', async (t) => {
  const otherSource = 'https://journal.example/feed';
  const feeds = [{ url: SOURCE, title: 'The Paper' }, { url: otherSource, title: 'The Journal' }];
  const fixture = await openReaders(t, {
    feeds, accounts: [], modules: [createAiModule(), createRulesModule()],
    async seed(store, doors) {
      const article = (title, number, url) => ({ title, guid: String(number), url: url.replace('/feed', '/' + number), body: title, publishedAt: NOW - 3_600_000 });
      const ok = { lastSuccessAt: NOW, nextAttemptAt: NOW + 3_600_000 };
      await store.recordFetch(SOURCE, [article('Rumour about a new Apple device', 1, SOURCE), article('Apple product review', 2, SOURCE)], ok);
      await store.recordFetch(otherSource, [article('Rumour about Apple software', 3, otherSource)], ok);
      store.saveRecords({ ai_state: { settings: {}, progress: {} }, ai_results: Object.fromEntries(doors.person.listItems(feeds).map((item) => [item.id, {
        state: 'ok', at: NOW, score: 55, ...LABELS, angle: item.title.includes('review') ? 'review' : 'rumour', contentHash: feedContentHash(item),
      }])) });
    },
  });
  const list = async () => (await fixture.person('/api/items')).body.items;
  const before = await list();
  const first = before.find(({ title }) => title.includes('device'));
  assert.equal(first.angle, 'rumour', JSON.stringify({ first: { topic: first.topic, subjects: first.subjects, angle: first.angle, sortState: first.sortState }, warnings: fixture.warnings, labels: Object.keys(fixture.store.readRecords('ai_results')) }));
  const section = '/api/rules/';
  const { body: { said } } = await fixture.person(section + 'feel', { id: first.id, wish: 'less' });
  assert.equal(said.label, 'Less of rumours and leaks about Apple');
  assert.deepEqual(said.reasons.map(({ id }) => id), ['story', 'subject', 'labelTopic', 'source']);
  const after = await list();
  assert.deepEqual(after.filter(({ lowered }) => lowered).map(({ title }) => title).sort(), ['Rumour about Apple software', 'Rumour about a new Apple device']);
  assert.ok(after.every(({ hiddenBy }) => !hiddenBy));
  assert.equal(after.find(({ title }) => title.includes('review')).why, before.find(({ title }) => title.includes('review')).why);
  // Learning is written by the same batched saver as other Feed actions.
  let recorded;
  for (let attempt = 0; attempt < 40 && !recorded; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    recorded = fixture.store.readRecords('ai_signals')[first.id]?.feedback;
  }
  assert.equal(recorded?.wish, 'less');
  await fixture.person(section + 'forget', { id: first.id });
  assert.ok((await list()).every(({ lowered }) => !lowered));
  const explicit = await fixture.person(section + 'feel', { id: first.id, wish: 'less', reason: 'source' });
  assert.deepEqual((await list()).filter(({ ruledBy }) => ruledBy).map(({ title }) => title).sort(), ['Apple product review', 'Rumour about a new Apple device']);
  await fixture.person(section + 'undo', { change: explicit.body.said.change });
  assert.ok((await list()).every(({ lowered }) => !lowered));
});

test('Mail sender feedback is strong, survives a restart and can be taken back', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-mail-feedback-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dataDir, 'modules'));
  const privacy = { isSourceOpen: (source) => source !== 'mail:closed', isPrivate: (id) => id === 'private' };
  const options = { dataDir, privacy, now: () => NOW };
  const learning = await openMailLearning(options);
  const sender = 'newsletter@harbour.example';
  const signal = { sender, sourceId: 'mail:open', folder: 'INBOX', thread: [], at: NOW, wish: 'more' };
  learning.recordSenderFeedback('public', signal);
  learning.recordSenderFeedback('private', signal);
  learning.recordSenderFeedback('closed', { ...signal, sourceId: 'mail:closed' });
  const { moreLikeThis, lessLikeThis } = algorithm().evidence;
  assert.equal(learning.senderFeedbackScoreOf(sender), moreLikeThis);
  assert.equal(learning.senderFeedbackScoreOf('someone-else@harbour.example'), 0);
  await learning.flush();
  const reopened = await openMailLearning(options);
  assert.equal(reopened.senderFeedbackScoreOf(sender), moreLikeThis);
  reopened.recordSenderFeedback('public', { ...signal, wish: 'less' });
  assert.equal(reopened.senderFeedbackScoreOf(sender), lessLikeThis);
  reopened.recordSenderFeedback('public', null);
  assert.equal(reopened.senderFeedbackScoreOf(sender), 0);
  await reopened.flush();
});
