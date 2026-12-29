/** A summary spends the person's AI allowance, so an agent cannot ask for one. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createAiModule } from '../server/modules/ai/index.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

test('only the person can ask for a summary', async (t) => {
  const ai = createAiModule({ credentials: fakeCredentials(), detect: async () => ({ clis: [], local: [] }) });
  const post = { externalId: 'p1', kind: 'social', sourceLabel: 'Example', title: 'An invented post', publishedAt: Date.now() - 60_000, body: 'Some invented words.' };
  const app = await openReaders(t, { modules: [ai], seed: (store) => store.upsertItems('social:open', [post]) });
  const body = { id: await app.idOf('An invented post'), viewer: 'viewer-12345678' };
  for (const ask of [body, { ...body, itemSummary: true }]) {
    assert.equal((await app.agent('/api/ai/summary', ask)).status, 403, JSON.stringify(ask));
    assert.equal((await app.person('/api/ai/summary', ask)).status, 200, JSON.stringify(ask));
  }
});
