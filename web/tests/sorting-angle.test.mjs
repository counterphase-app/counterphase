/** What kind of story an item is, in both request shapes, and what learning makes of it. Synthetic data only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { ANGLE_WORDS, forgetLesson, learn, lessonId } from '../server/modules/ai/habits.mjs';
import { ANGLES, ANSWER_SCHEMA, LEAN_ANSWER_SCHEMA, LEAN_SYSTEM_PROMPT, leanAnswerTokens, readAnswer, SYSTEM_PROMPT } from '../server/modules/ai/prompt.mjs';
import { CLAUDE, entry, FEED, ok, setUp, until } from './server-ai-helpers.mjs';

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 20, 12).getTime();

test('the full Feed shape asks for topic, subjects and one angle from a fixed list; the lean one for a rank, a preference match and a reason', () => {
  assert.match(SYSTEM_PROMPT, /- topic: optional\. Exactly one entry from the interests/);
  assert.match(SYSTEM_PROMPT, /- subjects: one to three things that the item is mainly about/);
  assert.match(SYSTEM_PROMPT, /- angle: optional\. What kind of story it is: rumour \(rumour or leak\), announcement, release/);
  assert.match(SYSTEM_PROMPT, /"angle":"…"/);
  assert.deepEqual(ANGLES, ['rumour', 'announcement', 'release', 'review', 'guide', 'analysis', 'opinion', 'deal', 'finance', 'event', 'personal']);
  assert.deepEqual(ANSWER_SCHEMA.properties.items.items.properties.angle, { type: 'string', enum: ANGLES });
  // Speed while a backlog waits: labels come later from the labelling pass, only where learning needs them.
  assert.doesNotMatch(LEAN_SYSTEM_PROMPT, /- (topic|subjects|angle|personal):/);
  assert.deepEqual(Object.keys(LEAN_ANSWER_SCHEMA.properties.items.items.properties), ['n', 'importance', 'match', 'why']);
  assert.equal(leanAnswerTokens(10), 544);
});

test('an angle in an answer is kept only when it is one of the list, and a wrong one costs nothing else', () => {
  const batch = [{ title: 'A phone is rumoured', text: 'Suppliers say a folding phone is being tested.' }, { title: 'Two', text: 'Other text here.' }];
  const answer = JSON.stringify({ items: [
    { n: 1, importance: 55, topic: 'Phones', subjects: ['folding phone'], angle: 'rumour' },
    { n: 2, importance: 20, angle: 'gossip' },
  ] });
  const [one, two] = readAnswer(answer, batch, ['Phones']);
  assert.deepEqual(one, { score: 55, topic: 'Phones', subjects: ['folding phone'], angle: 'rumour' });
  assert.deepEqual(two, { score: 20 });
});

const signal = (n, did, extra = {}) => ({ sourceKey: 'https://w.example/feed', source: 'Daily Tech', did, at: NOW - (n % 6) * DAY, ...extra });

/** Rumours about phones read, deals about phones dismissed: the topic alone is neutral, the kinds of story are not. */
function phoneSignals(extra = {}) {
  const signals = {};
  for (let n = 0; n < 8; n += 1) signals[`r${n}`] = signal(n, 'finished', { topic: 'Phones', subjects: ['folding phone'], angle: 'rumour', ...extra });
  for (let n = 0; n < 8; n += 1) signals[`d${n}`] = signal(n, 'dismissed', { topic: 'Phones', subjects: ['folding phone'], angle: 'deal', ...extra });
  return signals;
}

test('learning counts a kind of story with its topic and subject, only for how it differs from them', () => {
  const lessons = learn(phoneSignals(), NOW);
  const all = lessons.all();
  const line = (type, name) => all.find((one) => one.type === type && one.name === name);
  assert.ok(line('topicAngle', `Phones: ${ANGLE_WORDS.rumour}`)?.points > 0, 'rumours about phones higher');
  assert.ok(line('topicAngle', `Phones: ${ANGLE_WORDS.deal}`)?.points < 0, 'deals about phones lower');
  assert.ok(line('subjectAngle', `folding phone: ${ANGLE_WORDS.rumour}`)?.points > 0);
  // The difference from the topic: rumours are above what is usual for the topic by as much as deals are below it.
  const topic = lessons.points('https://w.example/feed', 'Phones');
  const rumour = lessons.points('https://w.example/feed', 'Phones', { subjects: ['folding phone'], angle: 'rumour' });
  const deal = lessons.points('https://w.example/feed', 'Phones', { subjects: ['folding phone'], angle: 'deal' });
  assert.ok(rumour > topic && deal < topic, `${deal} < ${topic} < ${rumour}`);
  assert.equal(lessons.points('https://w.example/feed', 'Phones', { subjects: ['folding phone'], angle: 'nonsense' }), lessons.points('https://w.example/feed', 'Phones', { subjects: ['folding phone'] }));
  // A kind of story about a topic goes in the summary for the model, within its cap; subjects never do.
  const { often, seldom } = lessons.habits();
  assert.ok(often.includes(`Phones: ${ANGLE_WORDS.rumour}`), JSON.stringify({ often, seldom }));
  assert.ok(![...often, ...seldom].some((name) => name.includes('folding phone')));
  assert.ok(often.length <= 10 && seldom.length <= 10);
});

test('forgetting a kind of story leaves its topic, and forgetting the topic takes its kinds of story with it', () => {
  const signals = phoneSignals();
  const id = lessonId('topicAngle', 'Phones | rumour');
  assert.ok(forgetLesson(signals, id));
  let all = learn(signals, NOW).all();
  assert.ok(!all.some(({ type, name }) => type === 'topicAngle' && name.endsWith(ANGLE_WORDS.rumour)));
  assert.ok(all.some(({ type, name }) => type === 'subjectAngle' && name.endsWith(ANGLE_WORDS.rumour)), 'the subject line stays');
  const again = phoneSignals();
  forgetLesson(again, lessonId('topic', 'Phones'));
  all = learn(again, NOW).all();
  assert.ok(!all.some(({ type }) => type === 'topicAngle'));
});

test('privacy: nothing about health, religion, politics, money or relationships beyond the source', () => {
  // A personal topic or subject, or a money or personal kind of story, makes no combination at all.
  for (const extra of [{ topic: 'health', subjects: ['diabetes'] }, { topic: 'Phones', subjects: ['folding phone'], angle: 'finance' }, { topic: 'Phones', subjects: ['folding phone'], angle: 'personal' }]) {
    const signals = {};
    for (let n = 0; n < 8; n += 1) signals[`a${n}`] = signal(n, 'finished', { ...extra, angle: extra.angle || 'rumour' });
    for (let n = 0; n < 8; n += 1) signals[`b${n}`] = signal(n, 'dismissed', { ...extra, angle: extra.angle === 'finance' || extra.angle === 'personal' ? extra.angle : 'deal' });
    const lessons = learn(signals, NOW);
    assert.ok(!lessons.all().some(({ type }) => type === 'topicAngle' || type === 'subjectAngle'), JSON.stringify(extra));
    const { often, seldom } = lessons.habits();
    assert.ok(![...often, ...seldom].some((name) => /health|diabetes|finance|business/i.test(name)));
  }
});

test('a lean answer gives a rank only, and asks no labels', { timeout: 60_000 }, async (t) => {
  const env = await setUp(t, {
    config: { ai: CLAUDE, interests: { topics: ['Phones'] } },
    replies: {
      async claude(request) {
        if (request.systemPrompt.startsWith('Review which items')) return { text: '{"items":[]}' };
        const { items } = JSON.parse(request.prompt);
        const isLean = request.systemPrompt.includes('Write no summary');
        return { text: JSON.stringify({ items: items.map(({ n }) => ({ n, importance: 30, ...(isLean ? {} : { topic: 'Phones', subjects: ['folding phone'], angle: 'rumour' }) })) }) };
      },
    },
  });
  const running = await env.start();
  await running.add(...Array.from({ length: 24 }, (_, i) => i + 1));
  await running.add(...Array.from({ length: 36 }, (_, i) => i + 25));
  await until(() => running.status({ name: 'person' }).sortingJobs.feed.state === 'done', 'the backlog');
  await running.drain();
  const results = Object.values(env.store.readRecords('ai_results'));
  const lean = results.filter((result) => result.lean);
  assert.ok(lean.length > 0, 'some items were sorted with the lean request');
  assert.ok(lean.every((result) => result.score === 30 && !result.angle && !result.subjects && !result.topic), JSON.stringify(lean[0]));
});

test('lean answer matches refer to an actual preference or habit and require a specific reason', () => {
  const batch = Array.from({ length: 6 }, () => ({ title: 'An observatory chooses a launch date', text: 'The observatory plans to launch in May.' }));
  const goals = ['Follow launches of space missions.'];
  const habits = { often: ['space: release', 'World news'] };
  const [goal, absent, outOfRange, noReason, habit, broadHabit] = readAnswer(JSON.stringify({ items: [
    { n: 1, importance: 59, match: 'g1', why: 'The observatory plans to launch in May.' },
    { n: 2, importance: 59, match: { label: 'i1' }, why: 'The observatory plans to launch in May.' },
    { n: 3, importance: 59, match: 'g2', why: 'The observatory plans to launch in May.' },
    { n: 4, importance: 59, match: 'g1' },
    { n: 5, importance: 44, match: 'h1', why: 'The observatory plans to launch in May.' },
    { n: 6, importance: 64, match: 'h2', why: 'The observatory plans to launch in May.' },
  ] }), batch, [], { goals, habits });
  assert.deepEqual(goal.priorityMatch, { kind: 'goal', value: goals[0] });
  assert.deepEqual(habit.priorityMatch, { kind: 'habit', value: habits.often[0] });
  for (const result of [absent, outOfRange, noReason, broadHabit]) assert.equal(result.priorityMatch, undefined);
});

test('re-sort sends an already settled item again with the new topics and keeps its reader text', async (t) => {
  const received = [];
  const summary = 'Something really happened in a town by the sea last week, says report number 1 of many.';
  const h = await setUp(t, {
    config: { ai: CLAUDE, interests: { topics: ['First choice'] } },
    options: { labelTickMs: 60_000, summaryTickMs: 60_000 },
    replies: { claude: ({ prompt }) => {
      const input = JSON.parse(prompt);
      received.push(input);
      return { text: JSON.stringify({ items: (input.items || []).map(({ n }) => ({
        n, importance: 58, ...(input.interests?.includes('Town by the sea') ? { match: 'i1', why: 'A new development in a town by the sea.' } : { summary }),
      })) }) };
    } },
  });
  const app = await h.start();
  await app.add(1);
  const result = () => Object.values(h.store.readRecords('ai_results')).find(r => r.state === 'ok');
  await until(() => result(), 'first sorting pass');
  assert.ok(received.some(a => a.interests?.includes('First choice')));
  await h.change({ interests: { topics: ['Town by the sea'] } });
  h.store.events.emit('topics-changed', { interests: ['Town by the sea'], less: [], by: 'person' });
  h.clock.at += 5_000;
  await until(() => app.status(app.doors.person).sortingJobs.feed.state === 'done', 'prior result settled');
  assert.deepEqual(await app.call('POST /api/ai/resort', {}), { ok: true });
  await until(() => result()?.sortGeneration === 1 && received.some(a => a.interests?.includes('Town by the sea')), 're-sort with current preferences');
  assert.equal(result().score, 58);
  assert.ok(result().priorityMatch);
  assert.equal(result().summary, summary);
});

test('a chosen subject carries its More boost into Feed Priority for main coverage', async (t) => {
  const h = await setUp(t, {
    config: { ai: CLAUDE },
    options: { labelTickMs: 60_000, summaryTickMs: 60_000 },
    replies: { claude: ({ prompt }) => ({ text: JSON.stringify({ items: (JSON.parse(prompt).items || []).map(({ n, title }) => ({
      n, importance: title === 'Post 3' ? 15 : 30, why: 'A report about a coastal restoration project.',
      subjects: title === 'Post 2' ? ['housing policy', 'dune restoration'] : ['dune restoration'],
    })) }) }) },
  });
  const app = await h.start();
  await app.add(1, 2, 3);
  await until(() => Object.values(h.store.readRecords('ai_results')).filter(r => r.state === 'ok').length === 3, 'the first sort');
  const displayed = () => app.decorate(h.store.listItems([FEED]), app.doors.person)
    .sort((a, b) => a.title.localeCompare(b.title));
  assert.ok(displayed().every(item => !item.priorityEvidence));
  h.store.events.emit('rules-changed', {
    ruleOf: () => ({ effect: 'more', rule: { what: [{ by: 'subject', value: 'Dune Restoration' }] } }),
  });
  const [primary, secondary, advertisement] = displayed().map(item => item.priorityEvidence);
  assert.ok(primary.score >= 40, 'the main subject crosses Standard’s threshold');
  assert.equal(primary.why, 'You asked for more of Dune Restoration.');
  assert.equal(secondary.score, 30, 'a secondary subject does not get the extra tier boost');
  assert.equal(advertisement.score, 15, 'a low-scored promotion stays below the thresholds');
  h.store.events.emit('rules-changed', { ruleOf: () => null });
  assert.ok(displayed().every(item => !item.priorityEvidence));
});

test('a stray numbered interest cannot qualify an unrelated headline for Feed Priority', async (t) => {
  const topic = 'Home automation';
  const h = await setUp(t, {
    config: { ai: CLAUDE, interests: { topics: [topic] } },
    options: { labelTickMs: 60_000, summaryTickMs: 60_000 },
    replies: { claude: ({ prompt }) => ({ text: JSON.stringify({ items: (JSON.parse(prompt).items || []).map(({ n }) => ({
      n, importance: 65, match: 'i1', why: 'A new home automation tool can run on a local hub.',
    })) }) }) },
  });
  const app = await h.start();
  await h.store.recordFetch(FEED.url, [{ ...entry(1), body: 'A new home automation tool can now run on a local hub without an account.' }, entry(2)], ok);
  await until(() => Object.values(h.store.readRecords('ai_results')).filter(r => r.state === 'ok').length === 2, 'the first sort');
  const displayed = app.decorate(h.store.listItems([FEED]), app.doors.person);
  assert.equal(displayed.find(item => item.title === 'Post 1').priorityEvidence?.kind, 'interest');
  assert.equal(displayed.find(item => item.title === 'Post 2').priorityEvidence, undefined);
});
