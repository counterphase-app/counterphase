/**
 * Release-readiness pruning and log rotation tests:
 * 1. AI attempts older than 90 days are pruned via existing `aiAttempts.prune()`.
 * 2. `itemSummaries` older than 60 days for gone items are pruned, while saved items, notes and visible mail stay untouched.
 * 3. Settled sent tombstones in `mail_outgoing` older than 365 days are cleared, while drafts, unsettled sends and recent sent stay untouched.
 * 4. `uncertainSenders` in `mail-learning.json` is capped by age (180d) and count (1,000 newest).
 * 5. `logs/server.log` rotates at 5 MB keeping at most one `.old` file (both offline and in-place on server start).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { rotateServerLog, SERVER_LOG_MAX_BYTES } from '../server/commands/service.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { createResults } from '../server/modules/ai/results.mjs';
import { openMailLearning } from '../server/modules/mail/learning-state.mjs';
import { startServer } from '../server/run-server.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const DAY_MS = 86_400_000;

test('results.prune prunes old ai_attempts and gone itemSummaries while keeping saved items, notes and visible mail', async (t) => {
  const dir = await tempDir(t);
  const nowMs = Date.UTC(2026, 11, 22, 12, 0, 0);
  const oldAt = nowMs - 75 * DAY_MS;
  const recentAt = nowMs - 10 * DAY_MS;
  const store = await openFeedStore({ dataDir: dir, now: () => nowMs });
  t.after(() => store.close());

  // Seed one saved feed item, one user note, and one archived mail row (all > 60d old).
  await store.recordFetch('https://prune-test.example/rss', [{
    guid: 'saved-old-1',
    url: 'https://prune-test.example/saved-old-1',
    title: 'Saved old story',
    publishedAt: oldAt,
    excerpt: 'Saved excerpt',
  }], { lastSuccessAt: nowMs });
  const savedItem = store.listItems([{ url: 'https://prune-test.example/rss', title: 'Prune Test' }])[0];
  assert.ok(savedItem);
  await store.applyChanges({
    changes: [{ id: savedItem.id, saved: true }],
    notes: [{ id: 'note-local-old1', title: 'My old note', body: 'Written by the person' }],
  });

  const mailSource = 'mail:aaaa11110001';
  store.mail.saveFolders(mailSource, [{ path: 'Archive', name: 'Archive', role: 'archive' }]);
  store.mail.add(mailSource, 'Archive', [{
    uid: 1,
    id: 'src-old-archived-mail',
    at: oldAt,
    isSeen: true,
    isAnswered: false,
    thread: ['t1'],
    data: { externalId: 'ext-1', title: 'Old archived mail', author: 'a@example.com', from: { name: 'A', address: 'a@example.com' }, to: [], cc: [], excerpt: 'Hi', files: [] },
  }]);

  // Seed old (>90d) and recent ai_attempts rows.
  const oldDay = new Date(nowMs - 120 * DAY_MS).toISOString().slice(0, 10);
  const recentDay = new Date(nowMs - 5 * DAY_MS).toISOString().slice(0, 10);
  store.aiAttempts.reserve({ id: 'att-old', day: oldDay, at: nowMs - 120 * DAY_MS, limit: null, automatic: true, job: 'feed', role: 'sorter', origin: 'auto' });
  store.aiAttempts.settle('att-old', { outcome: 'ok', at: nowMs - 120 * DAY_MS + 100 });
  store.aiAttempts.reserve({ id: 'att-recent', day: recentDay, at: nowMs - 5 * DAY_MS, limit: null, automatic: true, job: 'feed', role: 'sorter', origin: 'auto' });
  store.aiAttempts.settle('att-recent', { outcome: 'ok', at: nowMs - 5 * DAY_MS + 100 });
  assert.equal(store.aiAttempts.usedOn(oldDay).automatic, 1);
  assert.equal(store.aiAttempts.usedOn(recentDay).automatic, 1);

  const data = {
    results: {
      'feed-gone-old': { at: oldAt, state: 'ok', score: 50 },
      'feed-gone-recent': { at: recentAt, state: 'ok', score: 50 },
      [savedItem.id]: { at: oldAt, state: 'ok', score: 80 },
    },
    itemSummaries: {
      'feed-gone-old': { at: oldAt, overview: 'Old gone story' },
      'feed-gone-recent': { at: recentAt, overview: 'Recent gone story' },
      [savedItem.id]: { at: oldAt, overview: 'Saved story summary' },
      'note-local-old1': { at: oldAt, overview: 'Note summary' },
      'src-old-archived-mail': { at: oldAt, overview: 'Archived mail summary' },
    },
  };
  const results = createResults({ store, now: () => nowMs, data, items: { getItem: () => null }, limits: {}, calls: { wake: () => {} }, itemSummaries: { forget: () => {} }, saved: { save: async () => {} } });

  const removed = results.prune();
  assert.equal(removed, 2, 'Should prune only the 1 gone old result and 1 gone old itemSummary');

  // Gone old entries removed; recent, saved, note, and archived mail all preserved.
  assert.equal(data.results['feed-gone-old'], undefined);
  assert.ok(data.results['feed-gone-recent']);
  assert.ok(data.results[savedItem.id]);

  assert.equal(data.itemSummaries['feed-gone-old'], undefined);
  assert.ok(data.itemSummaries['feed-gone-recent']);
  assert.ok(data.itemSummaries[savedItem.id]);
  assert.ok(data.itemSummaries['note-local-old1']);
  assert.ok(data.itemSummaries['src-old-archived-mail']);

  // Old ai_attempts pruned; recent kept.
  assert.equal(store.aiAttempts.usedOn(oldDay).automatic, 0);
  assert.equal(store.aiAttempts.usedOn(recentDay).automatic, 1);
});

test('outgoing.dropSettled clears only settled sent tombstones older than 365 days', async (t) => {
  const dir = await tempDir(t);
  const nowMs = Date.UTC(2026, 11, 22, 12, 0, 0);
  const store = await openFeedStore({ dataDir: dir, now: () => nowMs });
  t.after(() => store.close());

  const { outgoing } = store.mail;
  const source = 'mail:aaaa11110001';
  const oldAt = nowMs - 400 * DAY_MS;
  const recentAt = nowMs - 200 * DAY_MS;

  const seed = (id, state, at, extra = {}) => {
    outgoing.add({ id, source, at, data: { to: 'a@example.com', cc: '', subject: id, text: 'hello', hasQuote: false, createdAt: at, messageId: `<${id}@example.com>` } });
    if (state !== 'draft') outgoing.step(id, { from: ['draft'] }, { state, data: extra }, at);
  };

  seed('out-settled-old', 'sent', oldAt, { copy: 'done', raw: undefined, text: '' });
  seed('out-settled-recent', 'sent', recentAt, { copy: 'done', raw: undefined, text: '' });
  seed('out-waiting-copy-old', 'sent', oldAt, { copy: 'waiting' });
  seed('out-draft-old', 'draft', oldAt);
  seed('out-refused-old', 'refused', oldAt);
  seed('out-unsure-old', 'unsure', oldAt);

  const dropped = outgoing.dropSettled(nowMs - 365 * DAY_MS);
  assert.equal(dropped, 1);
  assert.equal(outgoing.get('out-settled-old'), null, 'Settled sent tombstone > 365d should be cleared');
  assert.ok(outgoing.get('out-settled-recent'), 'Recent settled sent tombstone < 365d should remain');
  assert.ok(outgoing.get('out-waiting-copy-old'), 'Unsettled sent mail waiting for mailbox copy must remain');
  assert.ok(outgoing.get('out-draft-old'), 'Old user draft must remain');
  assert.ok(outgoing.get('out-refused-old'), 'Old refused mail must remain');
  assert.ok(outgoing.get('out-unsure-old'), 'Old unsure mail must remain');
});

test('mail learning caps uncertainSenders by age (180d) and count (1000 newest)', async (t) => {
  const dir = await tempDir(t);
  await fs.mkdir(path.join(dir, 'modules'), { recursive: true });
  const nowMs = Date.UTC(2026, 11, 22, 12, 0, 0);
  const learning = await openMailLearning({ dataDir: dir, now: () => nowMs });

  // Add one expired uncertain sender (>180d) and 1,050 recent ones.
  learning.markSenderUncertain('ancient@example.com', { at: nowMs - 200 * DAY_MS });
  assert.equal(learning.isSenderUncertain('ancient@example.com'), false);

  for (let i = 0; i < 1050; i += 1) {
    learning.markSenderUncertain(`sender-${i}@example.com`, { at: nowMs - (1050 - i) * 1000 });
  }
  await learning.flush();

  const saved = JSON.parse(await fs.readFile(path.join(dir, 'modules', 'mail-learning.json'), 'utf8'));
  const keys = Object.keys(saved.uncertainSenders);
  assert.equal(keys.length, 1000, 'uncertainSenders must be capped at 1,000 entries');
  assert.equal(learning.isSenderUncertain('sender-0@example.com'), false, 'Oldest entries above cap should be dropped');
  assert.equal(learning.isSenderUncertain('sender-1049@example.com'), true, 'Newest entries should stay');
});

test('server log rotates at 5 MB keeping at most one old file (offline and live server start)', async (t) => {
  assert.equal(SERVER_LOG_MAX_BYTES, 5 * 1024 * 1024);
  const dir = await tempDir(t);
  const logFile = path.join(dir, 'logs', 'server.log');
  await fs.mkdir(path.dirname(logFile), { recursive: true });

  // Below threshold: untouched.
  await fs.writeFile(logFile, 'small log\n');
  assert.equal(await rotateServerLog(logFile, { maxBytes: 1024, inPlace: true }), false);
  assert.equal(await fs.readFile(logFile, 'utf8'), 'small log\n');

  // At/over threshold in-place: copied to .old and active file truncated to 0.
  await fs.writeFile(logFile, 'A'.repeat(2048));
  assert.equal(await rotateServerLog(logFile, { maxBytes: 1024, inPlace: true }), true);
  assert.equal((await fs.stat(logFile)).size, 0);
  assert.equal((await fs.readFile(`${logFile}.old`, 'utf8')).length, 2048);

  // Second rotation replaces .old so strictly one old file stays.
  await fs.writeFile(logFile, 'B'.repeat(1500));
  assert.equal(await rotateServerLog(logFile, { maxBytes: 1024, inPlace: true }), true);
  assert.equal((await fs.stat(logFile)).size, 0);
  assert.equal(await fs.readFile(`${logFile}.old`, 'utf8'), 'B'.repeat(1500));
  const files = (await fs.readdir(path.dirname(logFile))).sort();
  assert.deepEqual(files, ['server.log', 'server.log.old']);

  // Live startServer rotates an oversized 5 MB log on startup.
  await fs.writeFile(logFile, Buffer.alloc(SERVER_LOG_MAX_BYTES + 16, 0x78));
  const srv = await startServer({ dataDir: path.join(dir, 'data'), port: 0, refreshInBackground: false, modules: [], logFile });
  t.after(() => srv.close());
  assert.equal((await fs.stat(logFile)).size, 0);
  assert.equal((await fs.stat(`${logFile}.old`)).size, SERVER_LOG_MAX_BYTES + 16);
});
