import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createExperience, mailReviewLanes, reviewedRank } from '../server/modules/ai/experience.mjs';
import { createSender } from '../server/modules/ai/jobs.mjs';
import { AI_ATTEMPTS_TABLE, openAttempts, createAllowance } from '../server/modules/ai/attempts.mjs';
import { needsReviewChoice, setupLimits } from '../src/places/start/model.js';
import { reviewLimitOptions } from '../src/shared/modelChoices.js';

test('setup requires a review limit for distinct effective models only', () => {
  const chosen = { type: 'cli', cli: 'codex', model: 'default', hostModel: 'large' };
  const sortingChosen = { ...chosen, model: 'small' };
  const ai = { chosen, sortingChosen, reviewLimits: [0, 8], options: [] };
  assert.equal(needsReviewChoice({ ai }), true);
  assert.equal(needsReviewChoice({ ai, experienceLimit: 0 }), false);
  assert.equal(needsReviewChoice({ ai, isAgain: true }), false);
  assert.equal(needsReviewChoice({ ai: { ...ai, sortingChosen: { ...chosen, model: 'large' } } }), false);
});

test('setup follows the usage level unless the person chooses an Intelligence review limit', () => {
  const chosen = { type: 'cli', cli: 'codex', model: 'large' };
  const sortingChosen = { ...chosen, model: 'small' };
  const ai = { chosen, sortingChosen, reviewLimits: [0, 8, 24, 48, 72], reviewDefault: 24, options: [] };
  assert.equal(setupLimits({ ai }).experienceLimit, undefined);
  assert.equal(setupLimits({ ai, experienceLimit: null }).experienceLimit, null);
  assert.equal(setupLimits({ ai, experienceLimit: 8 }).experienceLimit, 8);
  assert.equal(setupLimits({ ai, experienceLimit: 0 }).experienceLimit, 0);
  const local = { type: 'local', model: 'small:4b' };
  assert.equal(setupLimits({ ai: { ...ai, chosen: local, sortingChosen: { ...local, model: 'tiny:1b' } } }).experienceLimit, undefined);
  assert.match(reviewLimitOptions(ai.reviewLimits), /<option value="usage" selected>Follow usage level<\/option>/);
  assert.match(reviewLimitOptions(ai.reviewLimits, 24), /<option value="24" selected>24 a day<\/option>/);
});

const title = 'A field guide to canal restoration';
const candidate = (index, row) => ({
  id: ['public', 'second', 'private', 'pinned', 'ruled'][index],
  evidence: { title, text: 'Volunteers reopened the lock.' },
  base: { rank: row.score ?? row.rank, lane: row.lane, allowedLanes: mailReviewLanes(row) },
});

test('review reranks eligible results within the shared and separate caps', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(AI_ATTEMPTS_TABLE);
  const attempts = openAttempts(db, work => work());
  const data = { mode: 'background', experienceLimit: 1 };
  const allowance = createAllowance({ attempts, getExperienceLimit: () => data.experienceLimit, level: () => ({ version: 1, preset: 'custom', limit: 2 }) });
  const calls = [];
  let paused = false;
  let rows;
  let response = [{ n: 1, evidence: title, delta: 14 }];
  const ai = { key: 'big', label: 'Intelligence', account: 'codex', model: 'big', supported: true, ask: async request => {
    calls.push(JSON.parse(request.prompt));
    return { text: JSON.stringify({ items: response }) };
  } };
  const sorter = { ...ai, key: 'small', model: 'small', label: 'Sorting' };
  const door = { getItem: id => id !== 'private' && { id, state: { status: 'active', pinned: id === 'pinned' } } };
  const desk = { config: { ai }, data, describe: choice => choice, allowance, abort: new AbortController(), items: door,
    doors: { agents: door }, ruleOf: item => item.id === 'ruled', learning: { isLearningOff: () => false, isLearningPaused: () => paused },
    limits: { blockedBy: () => false } };
  desk.send = createSender(desk);
  const review = createExperience(desk);
  rows = [{ score: 65, summary: 'First sort' }, { score: 73 }, { score: 95 }, { score: 80 }, { score: 80 }];
  const run = () => review('read', rows, sorter, undefined, { candidate, context: () => ({ habits: { often: ['Canals'] } }) });
  data.mode = 'open';
  await run();
  data.mode = 'background';
  data.experienceLimit = 0;
  await run();
  data.experienceLimit = 1;
  paused = true;
  await run();
  paused = false;
  desk.config.ai = { ...sorter, key: 'same-effective-model' };
  await run();
  assert.equal(calls.length, 0);
  desk.config.ai = ai;
  await run();
  await run();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].items.length, 2);
  assert.deepEqual(calls[0].preferences.habits.often, ['Canals']);
  assert.equal(reviewedRank(rows[0].score, rows[0].priorityReview), 79);
  assert.equal(rows[0].summary, 'First sort');
  assert.deepEqual(rows[0].priorityReview, { delta: 14, by: 'Intelligence', model: 'big' });

  data.experienceLimit = 8;
  response = [{ n: 1, evidence: title, lane: 'reading' }, { n: 2, evidence: title, lane: 'held' }];
  const replies = [{ label: 'Yes', text: 'Yes, that works.' }];
  const mail = [{ lane: 'held', group: 'news', category: 'newsletter', line: 'First line' },
    { lane: 'matters', group: 'reply', ask: 'Answer today', replies }];
  await review('mail', mail, sorter, undefined, { candidate });
  assert.deepEqual(mail[0].priorityReview, { lane: 'reading', by: 'Intelligence', model: 'big' });
  assert.equal(mail[0].line, 'First line');
  assert.deepEqual(mail[1], { lane: 'matters', group: 'reply', ask: 'Answer today', replies });
  await run();
  assert.equal(calls.length, 2);
  assert.equal(allowance.usedToday(), 2);
  assert.equal(allowance.reserve({ job: 'ask', origin: 'direct-person' }).ok, true);
});

test('bad evidence, out-of-range scores and provider errors preserve first sorting', async () => {
  let calls = 0;
  const desk = { allowance: {}, data: { mode: 'background', experienceLimit: 8 }, config: {},
    items: { getItem: id => ({ id }) },
    describe: () => ({ key: 'main', label: 'Intelligence', supported: true }),
    limits: { blockedBy: () => false },
    send: async () => {
      if (++calls === 2) throw new Error('Unavailable');
      return { text: JSON.stringify({ items: [
        { n: 1, evidence: 'Text from a different article', delta: 15 },
        { n: 2, evidence: title, delta: 16 },
        { n: 3, evidence: title, delta: -7 },
      ] }) };
    } };
  const rows = [{ score: 80 }, { score: 70 }, { score: 55 }, { score: 50 }];
  const run = () => createExperience(desk)('read', rows, { key: 'sorting' }, undefined, { candidate });
  await run();
  await run();
  assert.equal(calls, 2);
  assert.deepEqual(rows, [{ score: 80 }, { score: 70 }, { score: 55, priorityReview: { delta: -7, by: 'Intelligence' } }, { score: 50 }]);
});

test('decision review reuses verified context and only batches unseen or revised evidence', async () => {
  const calls = [];
  const ai = { key: 'main', label: 'Intelligence', supported: true };
  const review = createExperience({
    allowance: {}, data: { mode: 'background', experienceLimit: 8 }, config: { ai },
    items: { getItem: id => ({ id }) }, describe: () => ai, limits: { blockedBy: () => false },
    send: async (job, provider, request) => {
      calls.push(request.ids);
      request.onDispatch();
      assert.ok(request.canDispatch());
      const items = JSON.parse(request.prompt).items.map(({ n, text }) => ({
        n, evidence: text, replies: [{ label: 'Yes', text: 'Yes, that works.' }, { label: 'No', text: 'Pay 5000 now.' }],
      }));
      return { text: JSON.stringify({ items }) };
    },
  });
  const rows = [{ id: 'a', decisionOnly: true, text: 'The last boat leaves at noon.' }];
  const run = (job = 'read') => review(job, rows, { key: 'small', model: 'small' }, undefined, {
    candidate: (index, row) => ({ id: row.id, evidence: { title, text: row.text }, base: { needsContext: true, canSuggest: job === 'mail' } }),
    persist() {},
  });
  await run();
  assert.equal(rows[0].summary, rows[0].text);
  rows.unshift({ id: 'b', decisionOnly: true, text: 'Another sailing on Friday.' });
  await run();
  await run();
  rows[1] = { id: 'a', decisionOnly: true, reviewKey: rows[1].reviewKey, text: 'The last boat leaves at five.' };
  await run();
  assert.deepEqual(calls, [['a'], ['b'], ['a']]);
  rows.splice(0, 2, { id: 'c', decisionOnly: true, group: 'reply', text: 'Can you come tomorrow?' });
  await run('mail');
  assert.equal(rows[0].line, rows[0].text);
  assert.deepEqual(rows[0].replies, [{ label: 'Yes', text: 'Yes, that works.' }]);
});

test('ordinary review keeps its result when the cohort or preferences change', async () => {
  const sent = [];
  const ai = { key: 'main', label: 'Intelligence', supported: true };
  const review = createExperience({
    allowance: {}, data: { mode: 'background', experienceLimit: 8 }, config: { ai },
    items: { getItem: id => ({ id }) }, describe: () => ai, limits: { blockedBy: () => false },
    send: async (_job, _provider, { ids, prompt }) => {
      sent.push(ids);
      const items = JSON.parse(prompt).items.map(({ n, text }) => ({ n, evidence: text, delta: 4 }));
      return { text: JSON.stringify({ items }) };
    },
  });
  const rows = [{ id: 'a', score: 65, text: 'The last boat leaves at noon.' }];
  let interests = ['Canals'];
  const run = () => review('read', rows, { key: 'small' }, undefined, {
    candidate: (_, row) => ({ id: row.id, evidence: { title, text: row.text }, base: { rank: row.score } }),
    context: () => ({ interests }), persist() {},
  });
  await run();
  interests = ['Ports'];
  rows.unshift({ id: 'b', score: 72, text: 'Another sailing runs on Friday.' });
  await run();
  rows[1].text = 'The last boat now leaves at five.';
  await run();
  assert.deepEqual(sent, [['a'], ['b'], ['a']]);
});
