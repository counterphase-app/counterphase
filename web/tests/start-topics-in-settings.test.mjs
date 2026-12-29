// Test 6 walkthrough: topics chosen during the start reached sorting, but Settings, "Your topics", said there were none.
// They are now also the person's topics there, after any that were set before.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CATALOGUE, openNew } from './start-helpers.mjs';
import { rss } from './server-sources-helpers.mjs';
import { CLAUDE, until } from './server-ai-helpers.mjs';
import { LABEL_SYSTEM_PROMPT, LEAN_SYSTEM_PROMPT, SYSTEM_PROMPT } from '../server/modules/ai/prompt.mjs';
import { FOR_YOU_SYSTEM_PROMPT } from '../server/modules/ai/for-you-refill.mjs';
import { createConfigFile } from '../server/config.mjs';

const local = { type: 'local', server: 'ollama', model: 'small:4b' };

test('topics chosen in the start are Your topics in Settings', async (t) => {
  const { person } = await openNew(t);
  assert.equal((await person('/api/layout/change', { interests: ['Bridges'] })).status, 200);
  const started = await person('/api/start/begin', { ai: local, sortingAi: local, topics: ['Gardens', 'bridges', 'Slow travel'] });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const { body } = await person('/api/layout/state');
  assert.deepEqual(body.layout.interests, ['Bridges', 'Gardens', 'Slow travel']);
});

test('Feed sorting, labels and For you only receive explicitly chosen topics after importing sources', { timeout: 60_000 }, async (t) => {
  const catalogueSource = CATALOGUE.topics[0].feeds[0];
  const imported = 'https://bridges.example/feed';
  const posts = Array.from({ length: 30 }, (_, index) => `<guid>garden-${index}</guid>
    <title>Garden report ${index}</title><link>https://garden.example/report/${index}</link>
    <description>The village is planting a new community orchard this week. Volunteers will plant twelve trees.</description>
    <pubDate>${new Date(Date.now() - index * 60_000).toUTCString()}</pubDate>`);
  const pages = { [catalogueSource.url]: rss(catalogueSource.title, ...posts), [imported]: rss('Bridge Notes') };
  for (const [scenario, declared] of [['none chosen', []], ['topics chosen in Settings and Setup', ['Bridges', 'Slow travel']]]) {
    await t.test(scenario, async (t) => {
      const received = new Map();
      const collect = (job, interests) => {
        if (!received.has(job)) received.set(job, []);
        received.get(job).push(interests);
      };
      const { person, refresh, close, dataDir } = await openNew(t, { pages, reply(request) {
        const input = JSON.parse(request.prompt);
        const answer = value => ({ text: JSON.stringify(value) });
        const items = input.items || [];
        if (request.systemPrompt === LEAN_SYSTEM_PROMPT || request.systemPrompt === SYSTEM_PROMPT) {
          collect('sorting', input.interests);
          return answer({ items: items.map(({ n }) => ({ n, importance: 52, why: 'A new community orchard opens.' })) });
        }
        if (request.systemPrompt === LABEL_SYSTEM_PROMPT) {
          collect('labels', input.interests);
          return answer({ items: items.map(({ n }) => ({ n, subjects: ['orchard'], angle: 'event' })) });
        }
        if (request.systemPrompt === FOR_YOU_SYSTEM_PROMPT) {
          received.set('For you', [input.interests]);
          return answer({ picks: items.slice(0, 2).map(({ n }) => ({ n, why: 'A new community orchard opens.' })) });
        }
        return answer({ items: [] });
      } });
      try {
        const list = await person('/api/start/import', { text: `<opml version="2.0"><body><outline text="Bridge Notes" xmlUrl="${imported}"/></body></opml>` });
        assert.equal(list.body.sources.length, 1);
        if (declared.length) assert.equal((await person('/api/layout/change', { interests: [declared[0]] })).status, 200);
        const started = await person('/api/start/begin', {
          ai: CLAUDE, sortingAi: CLAUDE, feeds: [imported, catalogueSource.url], topics: declared.slice(1),
        });
        assert.equal(started.status, 200, JSON.stringify(started.body));
        const { feeds } = await createConfigFile(dataDir).read();
        assert.equal(feeds.find(feed => feed.url === catalogueSource.url)?.topic, 'Gardens');
        const { body: { layout } } = await person('/api/layout/state');
        assert.deepEqual(layout.interests, declared);
        // Exercise the labelling pass independently of the first written Brief.
        assert.equal((await person('/api/layout/change', { sections: layout.sections.filter(section => section !== 'today') })).status, 200);
        await refresh();
        await until(() => received.has('sorting') && received.has('labels'), 'Feed sorting and labelling requests').catch(async error => {
          const { body } = await person('/api/items');
          const states = body.modules?.ai?.sortingJobs;
          throw new Error(`${error.message} (${[...received.keys()].join(', ')}) [${states?.feed?.state}, ${states?.labels?.state} ${states?.labels?.reason || ''}]`);
        });
        const refill = await person('/api/ai/for-you/refill', { count: 2 });
        assert.equal(refill.body.source, 'agent', refill.body.reason);
        const jobs = ['sorting', 'labels', 'For you'];
        const interestsByJob = Object.fromEntries(jobs.map(job => [
          job,
          new Set(received.get(job)?.map(interests => JSON.stringify(interests))),
        ]));
        const expected = Object.fromEntries(jobs.map(job => [job, new Set([JSON.stringify(declared)])]));
        assert.deepEqual(interestsByJob, expected);
      } finally {
        await close();
      }
    });
  }
});
