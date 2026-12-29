/**
 * `counterphase resort` sorts the items of an existing profile again once, visibly and within the usual rules, without
 * losing what the person did. A newer build alone never does (Astra's review, 21 Dec 2026: changed on purpose in Test 6).
 * Synthetic data; the model is a stand-in.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { run as resortCommand, usage } from '../server/commands/resort.mjs';
import { RESORT_FILE, resortIfDue, SORTING_VERSION } from '../server/modules/ai/resort-upgrade.mjs';
import { CLAUDE, setUp, tempDir, until } from './server-ai-helpers.mjs';

const exists = (file) => fs.access(file).then(() => true, () => false);

test('only when asked, never on a new profile or by a newer build alone, and only when sorting can run', async (t) => {
  const dataDir = await tempDir(t);
  const at = () => 1_000;
  const check = (data, { canSort = true, hasSorted = true } = {}) => resortIfDue({ data, dataDir, now: at, canSort: () => canSort, hasSorted: () => hasSorted });

  const fresh = { sortGeneration: 0 };
  assert.equal(await check(fresh, { hasSorted: false }), null);
  assert.deepEqual(fresh, { sortGeneration: 0, sortedForVersion: SORTING_VERSION }, 'a new profile sorts for this build anyway');

  const older = { sortGeneration: 3 };
  assert.equal(await check(older), null, 'a newer build alone does not sort again');
  assert.deepEqual(older, { sortGeneration: 3, sortedForVersion: SORTING_VERSION }, 'it only records the version');
  older.sortGeneration = 4;

  await fs.writeFile(path.join(dataDir, RESORT_FILE), '{"requestedAt":1}\n');
  assert.equal(await check(older, { canSort: false }), null);
  assert.ok(await exists(path.join(dataDir, RESORT_FILE)), 'a request waits until sorting can run');
  assert.equal(await check(older), 'requested');
  assert.equal(older.sortGeneration, 5);
  assert.equal(await exists(path.join(dataDir, RESORT_FILE)), false, 'and is used once');
});

const summary = (n) => `Something really happened in a town by the sea last week, says report number ${n} of many.`;

async function profile(t) {
  const asked = [];
  const h = await setUp(t, {
    config: { ai: CLAUDE },
    options: { labelTickMs: 60_000, summaryTickMs: 60_000 },
    replies: { claude: ({ prompt }) => {
      const input = JSON.parse(prompt);
      asked.push(input.items?.length || 0);
      return { text: JSON.stringify({ items: (input.items || []).map(({ n, title }) => ({ n, importance: 48, summary: summary(Number(title.split(' ')[1])) })) }) };
    } },
  });
  return { h, asked };
}

const results = (h) => Object.values(h.store.readRecords('ai_results')).filter((result) => result.state === 'ok');

/** As a build before this one left the profile. */
function asOlderBuild(h) {
  const state = h.store.readRecords('ai_state');
  const { sortedForVersion: _version, lastResort: _last, ...progress } = state.progress;
  h.store.saveRecords({ ai_state: { ...state, progress } });
}

test('asked to re-sort, an older profile is sorted again once, with progress shown, keeping what the person did and the summaries', async (t) => {
  const { h, asked } = await profile(t);
  let app = await h.start();
  await app.add(1, 2, 3);
  await until(() => results(h).length === 3, 'the first sort');
  const generation = app.sortGeneration();
  const [saved, pinned, rest] = h.store.listItems([{ url: 'https://a.example/feed' }]).map(({ id }) => id);
  await h.store.applyChanges({ changes: [{ id: saved, saved: true }, { id: pinned, pinned: true }] });
  await app.stop();
  asOlderBuild(h);
  app = await h.start();
  assert.equal(app.sortGeneration(), generation, 'a newer build alone does not sort again');
  await app.stop();
  await fs.writeFile(path.join(h.dataDir, RESORT_FILE), '{"requestedAt":1}\n');
  const requestsBefore = asked.length;

  h.replies.claude = (() => {
    const original = h.replies.claude;
    let held = true;
    h.release = () => { held = false; };
    return async (request) => {
      while (held) await new Promise((resolve) => setTimeout(resolve, 5));
      return original(request);
    };
  })();
  app = await h.start();
  assert.equal(app.sortGeneration(), generation + 1, 'one new generation');
  await until(() => app.status(app.doors.person).sortingJobs.feed.pending > 0, 'shown as waiting to be sorted');
  const during = app.status(app.doors.person).sortingJobs.feed;
  assert.equal(during.total, 3);
  assert.ok(during.sorted < 3, 'sorted of total, as for any sorting');
  h.release();
  await until(() => results(h).every((result) => result.sortGeneration === generation + 1) && app.status(app.doors.person).sortingJobs.feed.state === 'done', 'sorted again');
  assert.ok(asked.length > requestsBefore, 'through the ordinary queue');
  const done = app.status(app.doors.person).sortingJobs.feed;
  assert.deepEqual([done.sorted, done.total], [3, 3]);

  const items = h.store.listItems([{ url: 'https://a.example/feed' }]);
  assert.equal(items.find(({ id }) => id === saved).saved, true);
  assert.equal(items.find(({ id }) => id === pinned).pinned, true);
  assert.equal(items.find(({ id }) => id === rest).status, 'active');
  assert.ok(results(h).every((result) => result.summary?.startsWith('Something really happened')), 'summaries kept');
  assert.deepEqual(h.store.readRecords('ai_state').progress.lastResort.reason, 'requested');

  await app.stop();
  app = await h.start();
  assert.equal(app.sortGeneration(), generation + 1, 'not again at the next start');
});

test('`counterphase resort` with Counterphase stopped sorts again once at the next start', async (t) => {
  const { h } = await profile(t);
  let app = await h.start();
  await app.add(1, 2);
  await until(() => results(h).length === 2, 'the first sort');
  const generation = app.sortGeneration();
  await app.stop();

  const printed = [];
  // An agent that runs the command queues nothing: sorting again is paid work.
  await assert.rejects(resortCommand({ argv: [], dataDir: h.dataDir, print: () => {}, terminal: { isWindow: true }, env: { CLAUDECODE: '1' } }), { code: 'needs_terminal' });
  await assert.rejects(resortCommand({ argv: [], dataDir: h.dataDir, print: () => {}, terminal: { isWindow: false }, env: {} }), { code: 'needs_terminal' });
  await resortCommand({ argv: [], dataDir: h.dataDir, print: (text) => printed.push(text), now: () => 5, terminal: { isWindow: true }, env: {} });
  assert.deepEqual(printed, ['Counterphase will sort Feed and Mail again once when it next starts.']);
  assert.ok(await exists(path.join(h.dataDir, RESORT_FILE)));

  app = await h.start();
  assert.equal(app.sortGeneration(), generation + 1);
  assert.equal(h.store.readRecords('ai_state').progress.lastResort.reason, 'requested');
  assert.equal(await exists(path.join(h.dataDir, RESORT_FILE)), false);
  await until(() => results(h).every((result) => result.sortGeneration === generation + 1), 'sorted again');

  await assert.rejects(resortCommand({ argv: ['--all'], dataDir: h.dataDir, print: () => {} }), { code: 'usage' });
  await assert.rejects(resortCommand({ argv: [], dataDir: path.join(h.dataDir, 'missing'), print: () => {} }), { code: 'not_found' });
  assert.match(usage, /^counterphase resort {13}Sort Feed and Mail again once, with your current preferences$/);
});
