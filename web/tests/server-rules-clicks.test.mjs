import test from 'node:test';
import assert from 'node:assert/strict';

import { HOME } from './server-choices-helpers.mjs';
import { HARBOUR, article, letter, openRules, standIn, video } from './server-rules-helpers.mjs';

const names = (said) => said.reasons.map(({ label }) => label);

test('one click on less acts at once with a plain guess, says the other reasons, and one Undo takes it back', async (t) => {
  const app = await openRules(t);
  const before = (await app.list()).items.map(({ title }) => title);
  const { 'Video 2': clicked } = await app.items();
  const { said, rules } = await app.call('feel', { id: clicked.id, wish: 'less' });
  assert.equal(said.label, 'Less of Harbour Lab');
  assert.deepEqual(names(said), ['Harbour Lab', 'videos', 'I knew this already']);
  assert.equal(said.count, 2, 'the two other videos');
  assert.equal(rules.felt[clicked.id], 'less');
  assert.deepEqual(await app.lowered(), ['Video 1', 'Video 2', 'Video 3']);
  assert.match((await app.items())['Video 1'].why, /^Shown lower, because you asked for less of Harbour Lab\.$/);
  assert.deepEqual((await app.list()).items.slice(0, 3).map(({ kind }) => kind), ['reading', 'reading', 'reading']);

  // Another reason is part of the same click.
  const other = await app.call('feel', { id: clicked.id, wish: 'less', reason: 'known' });
  assert.equal(other.said.change, said.change);
  assert.deepEqual(await app.lowered(), ['Video 2']);
  assert.equal((await app.rules()).list.length, 1);
  assert.equal((await app.call('undo', { change: said.change })).status, 200);
  assert.deepEqual([(await app.rules()).list, (await app.rules()).felt], [[], {}]);
  assert.deepEqual((await app.list()).items.map(({ title }) => title), before);
});

test('more puts what is like it higher, and the latest wish about the same thing wins', async (t) => {
  const app = await openRules(t, { videos: [video(1), video(2)], articles: [article(1), article(2, { title: 'Late', publishedAt: Date.now() - 20 * 3_600_000 })] });
  const { 'Video 1': one, Late: late } = await app.items();
  assert.equal((await app.call('feel', { id: late.id, wish: 'more' })).said.label, 'More of Sam Reed');
  assert.deepEqual((await app.list()).items.map(({ title }) => title), ['Article 1', 'Late', 'Video 1', 'Video 2']);
  assert.match((await app.items()).Late.why, /more of Sam Reed/);
  await app.call('feel', { id: one.id, wish: 'less' });
  await app.call('feel', { id: (await app.items())['Video 2'].id, wish: 'more' });
  assert.deepEqual((await app.rules()).list.map(({ label }) => label).sort(), ['More of Harbour Lab', 'More of Sam Reed']);
  assert.deepEqual(await app.lowered(), []);
});

test('two clicks with one reason are one rule, and each can be taken back', async (t) => {
  const app = await openRules(t);
  const { 'Video 1': one, 'Video 2': two } = await app.items();
  await app.call('feel', { id: one.id, wish: 'less' });
  const second = await app.call('feel', { id: two.id, wish: 'less' });
  assert.equal(second.rules.list.length, 1);
  await app.call('forget', { id: one.id });
  assert.equal((await app.lowered()).length, 3, 'the other click still says it');
  await app.call('forget', { id: two.id });
  assert.deepEqual(await app.lowered(), []);
  assert.equal((await app.call('forget', { id: two.id })).status, 409);
});

test('an AI refines the guess, and only in the same direction, about this item, and not much wider', async (t) => {
  let answer = { n: 0, subject: '', style: 'promotion' };
  // An AI that answers at once can be done before the click itself is answered.
  const clicked = Promise.withResolvers();
  const ai = standIn({ reason: () => clicked.promise.then(() => answer), judge: ({ items }) => ({ answers: items.map(({ n, title }) => ({ n, answer: title === 'Buy now' ? 'yes' : 'no', why: 'It sells something' })) }) });
  const app = await openRules(t, { ai, videos: [video(1, { title: 'Buy now' }), video(2), video(3)], articles: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => article(n)) });
  const { 'Buy now': advert, 'Article 1': first } = await app.items();
  const { said } = await app.call('feel', { id: advert.id, wish: 'less' });
  assert.deepEqual([said.label, said.isRefining], ['Less of Harbour Lab', true]);
  clicked.resolve();
  const refined = (await app.call('refined', { id: advert.id })).said;
  assert.equal(refined.label, 'Less of advertising (videos)');
  assert.equal(refined.change, said.change, 'one Undo takes back both');
  assert.ok(names(refined).includes('Harbour Lab'), 'the guess is still offered');
  assert.deepEqual(ai.of('reason')[0].wish, 'less');
  await app.settled();
  assert.deepEqual(await app.lowered(), ['Buy now']);
  await app.call('undo', { change: said.change });
  assert.deepEqual((await app.rules()).list, []);

  // A subject that is not in the text, or that covers nearly everything, is no reason.
  for (const subject of ['Sourdough', 'text']) {
    answer = { n: 0, subject, style: '' };
    await app.call('feel', { id: first.id, wish: 'less' });
    const same = (await app.call('refined', { id: first.id })).said;
    assert.equal(same.label, 'Less of Sam Reed', subject);
    await app.call('undo', { change: same.change });
  }
  answer = { n: 9, effect: 'never', subject: 'gardens' };
  await app.call('feel', { id: first.id, wish: 'more' });
  assert.equal((await app.call('refined', { id: first.id })).said.label, 'More of Sam Reed');
});

test('what the person chooses while the AI thinks stays', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const app = await openRules(t, { ai: standIn({ reason: async () => { await gate; return { n: 2, subject: '', style: '' }; } }) });
  const { 'Video 1': one, 'Video 2': two } = await app.items();
  await app.call('feel', { id: one.id, wish: 'less' });
  await app.call('feel', { id: one.id, wish: 'less', reason: 'known' });
  const taken = await app.call('feel', { id: two.id, wish: 'less' });
  await app.call('undo', { change: taken.said.change });
  release();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual((await app.rules()).list.map(({ label }) => label), ['Less of this story']);
});

test('mail: the sender, and no AI for a private one', async (t) => {
  const ai = standIn({ reason: () => ({ n: 2, subject: '', style: '' }) });
  const app = await openRules(t, { ai, mails: [[HOME, [letter('1', { title: 'Sale', sender: 'offers@shop.example', author: 'Shop <offers@shop.example>' }), letter('2', { title: 'Parcel', sender: 'post@shop.example', author: 'Shop post <post@shop.example>' })]]] });
  const { Sale: sale } = await app.items();
  const { said } = await app.call('feel', { id: sale.id, wish: 'less' });
  assert.deepEqual([said.label, said.isRefining], ['Less of email from Shop', false]);
  assert.deepEqual(names(said), ['Shop', 'everything from shop.example', 'I knew this already']);
  assert.deepEqual(await app.lowered(), ['Sale']);
  await app.call('feel', { id: sale.id, wish: 'less', reason: 'domain' });
  assert.deepEqual(await app.lowered(), ['Parcel', 'Sale']);
  assert.equal(ai.of('reason').length, 0);
});

test('only the person can click, and what they kept stays where it is', async (t) => {
  const app = await openRules(t);
  const { 'Video 1': one, 'Video 2': two } = await app.items();
  assert.equal((await app.agent('/api/rules/feel', { id: one.id, wish: 'less' })).status, 403);
  await app.person('/api/items/state', { changes: [{ id: two.id, saved: true }] });
  await app.call('feel', { id: one.id, wish: 'less' });
  assert.deepEqual(await app.lowered(), ['Video 1', 'Video 3']);
  assert.equal((await app.call('feel', { id: 'nothing', wish: 'less' })).status, 404);
  assert.equal((await app.call('feel', { id: one.id, wish: 'never' })).status, 400);
  assert.equal((await app.call('feel', { id: one.id, wish: 'less', reason: 'creator' })).status, 400);
});

test('less of something that was learnt is a rule as after a click, and replaces the opposite wish', async (t) => {
  const app = await openRules(t);
  const { 'Video 1': one, 'Article 1': written } = await app.items();
  await app.call('feel', { id: one.id, wish: 'more' });
  const what = [{ by: 'source', value: HARBOUR.url, label: HARBOUR.title }];
  const answer = await app.call('want', { what });
  assert.deepEqual([answer.label, answer.rules.list.map(({ label }) => label)], ['Less of Harbour Lab', ['Less of Harbour Lab']]);
  assert.deepEqual(await app.lowered(), ['Video 1', 'Video 2', 'Video 3']);
  assert.equal((await app.call('want', { what })).rules.list.length, 1, 'asked twice is one rule');
  assert.equal((await app.call('want', { what: [{ by: 'creator', value: written.author }] })).status, 200);
  assert.ok((await app.lowered()).includes('Article 1'));
  for (const wrong of [undefined, [], 'all', [{ by: 'words', value: 'x' }], [{ by: 'creator', value: ' ' }], [{ by: 'source', value: 'x' }], [what[0], what[0]], [{ by: 'topic', value: 'x'.repeat(3000) }]]) {
    assert.equal((await app.call('want', { what: wrong })).status, 400, JSON.stringify(wrong)?.slice(0, 60));
  }
});
