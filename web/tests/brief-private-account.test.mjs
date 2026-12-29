/**
 * Test 8.1, tester run 7: marking a mail account private takes its paragraphs out of the written Brief at once, on the
 * server and without a model request; the rest stays and the Brief says why. Sharing it again brings nothing back by
 * itself. Synthetic mail and a stand-in writer only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { aiStandIn, SORTED, startMailPage, HOUR } from './mail-page-helpers.mjs';

const stamp = (at) => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

test('a mail account made private leaves the Brief without its paragraphs, says so, and asks no model', { timeout: 300_000 }, async (t) => {
  let writes = 0;
  const ai = aiStandIn(async ({ systemPrompt, prompt }) => {
    if (systemPrompt.startsWith('Write a personal English briefing')) {
      writes += 1;
      const { items } = JSON.parse(prompt);
      return { tokens: [100, 50], text: JSON.stringify({ sections: [...new Set(items.map((row) => row.section))].map((section) => {
        const rows = items.filter((row) => row.section === section);
        // Written words that exist only in the edition: the mail's own words stay on the mail, which stays the person's.
        return { section, text: `Today, there is this to read: ${rows[0].title}.`, items: rows.map((row) => row.n), action: 'none', target: 0 };
      }) }) };
    }
    const { mails } = JSON.parse(prompt);
    if (!mails) return { tokens: [10, 10], text: '{"items":[]}' };
    return { tokens: [900, 300], text: JSON.stringify({ items: mails.map(({ n, subject }) => {
      const { hours, ...made } = SORTED[subject] || { group: 'good', line: 'An ordinary mail.' };
      return { n, ...made, ...(hours ? { due: stamp(Date.now() + hours * HOUR) } : {}) };
    }) }) };
  });
  const app = await startMailPage({ modules: [ai], withOffice: false });
  t.after(() => app.close());
  const edition = async () => (await app.call('items')).modules.brief.edition;
  await app.until(async () => (await edition()).paragraphs?.some((p) => p.section === 'mail'), 240_000);
  const before = await edition();
  assert.equal(writes, 1);
  const { accounts: [home] } = await app.call('mail/accounts');

  // Every paragraph here comes from this one account (its mail and its newsletter).
  // The snapshot asked for as soon as the change is answered, with no wait: there is no moment in which it still has them.
  const snapshot = await app.call('choices/account', { account: home.id, ai: 'none' }).then(() => app.call('items'));
  const served = JSON.stringify(snapshot);
  assert.ok(before.paragraphs.length);
  for (const { text } of before.paragraphs) assert.ok(!served.includes(text), 'its text is nowhere in the snapshot');
  assert.deepEqual(snapshot.modules.brief.edition.paragraphs, []);
  assert.equal(snapshot.modules.brief.edition.withdrawn, 'all');
  await app.until(async () => (await edition()).state === 'withdrawn', 20_000);
  const after = await edition();
  assert.deepEqual(after.paragraphs, []);
  assert.equal(after.withdrawn, 'all');
  assert.equal(after.canRetry, true, 'Try again, as this slot has a try left');
  assert.ok(Number.isFinite(after.nextAt));
  assert.equal(writes, 1, 'removing it asks no model');

  // Shared again: nothing comes back by itself, and nothing is written by itself.
  await app.call('choices/account', { account: home.id, ai: 'agent' });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.deepEqual([(await edition()).state, (await edition()).paragraphs.length, writes], ['withdrawn', 0, 1]);
  // Try again writes the edition, which includes the account again.
  await app.call('brief/edition/retry', {});
  await app.until(async () => (await edition()).paragraphs?.some((p) => p.section === 'mail'), 30_000);
  assert.equal(writes, 2);
  assert.equal((await edition()).state, 'ready');
});
