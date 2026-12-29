// Test 8 runs 4 and 5: Mail ranking (the review after the first sort) was told the topics of the Setup catalogue's
// sources ("World news, Science, Design") on top of what the person chose. It now gets the rule approved for Feed
// sorting: only the topics the person chose, and none when none were chosen.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { CLAUDE, setUp } from './server-ai-helpers.mjs';

const SOURCES = [
  { url: 'https://world.example/feed', title: 'World Desk', topic: 'World news' },
  { url: 'https://science.example/feed', title: 'Science Desk', topic: 'Science' },
  { url: 'https://design.example/feed', title: 'Design Desk', topic: 'Design' },
];

test('Mail ranking receives only the topics the person chose, and none when none were chosen', async (t) => {
  for (const [chosen, wanted] of [[[], []], [['Astronomy', 'Science'], ['Astronomy', 'Science']]]) {
    await t.test(chosen.length ? 'topics chosen' : 'none chosen', async (t) => {
      const env = await setUp(t, { config: { ai: CLAUDE, feeds: SOURCES, interests: { status: 'chosen', topics: [] } }, context: { getFeeds: async () => SOURCES } });
      const running = await env.start();
      if (chosen.length) env.store.events.emit('topics-changed', { by: 'person', interests: chosen, less: [] });
      const preferences = running.agentFirst.reviewContext();
      t.diagnostic(`Mail ranking preferences: ${JSON.stringify(preferences)}`);
      assert.deepEqual(preferences.interests, wanted);
    });
  }
});

test('the Mail ranking request as sent, with its instruction text unchanged', async (t) => {
  for (const chosen of [[], ['Astronomy', 'Science']]) {
    await t.test(chosen.length ? 'topics chosen' : 'none chosen', async (t) => {
      const sent = [];
      const env = await setUp(t, {
        config: { ai: CLAUDE, feeds: SOURCES, interests: { status: 'chosen', topics: [] } }, context: { getFeeds: async () => SOURCES },
        replies: { claude: (request) => { if (/^Review which items deserve attention/.test(request.systemPrompt || '')) { sent.push(request); return { text: '{"items":[]}' }; } return null; } },
      });
      const running = await env.start();
      if (chosen.length) env.store.events.emit('topics-changed', { by: 'person', interests: chosen, less: [] });
      await running.add(1);
      const [item] = env.store.listItems([SOURCES[0], { url: 'https://a.example/feed' }]);
      const evidence = { from: 'Cora Alder', title: 'Need your decision on the rehearsal', text: 'The hall can give us Tuesday at six or Saturday at ten. Please choose by 5 pm tomorrow so I can book it.', at: Date.UTC(2026, 11, 21, 21, 48), isBulk: false };
      await running.agentFirst.enrich('mail', [{ rank: 60, lane: 'matters', group: 'reply' }], null, new AbortController().signal, {
        context: running.agentFirst.reviewContext, isWanted: () => true,
        candidate: () => ({ id: item.id, evidence, signals: {}, base: { rank: 60, lane: 'matters', category: 'other', allowedLanes: ['matters', 'recent'] } }),
      });
      assert.equal(sent.length, 1, 'one Mail ranking request');
      const input = JSON.parse(sent[0].prompt);
      t.diagnostic(`request JSON: ${JSON.stringify(input)}`);
      t.diagnostic(`instruction text sha256: ${createHash('sha256').update(sent[0].systemPrompt).digest('hex')} (${sent[0].systemPrompt.length} characters)`);
      assert.deepEqual(input.preferences.interests, chosen);
    });
  }
});
