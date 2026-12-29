import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createServerClient } from '../server/mcp/client.mjs';
import { createTools } from '../server/mcp/tools.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { CONSENT_STATEMENT, createXModule } from '../server/modules/x/index.mjs';
import { grokPostOf, X_POST_CONSENT } from '../src/shared/xPost.js';
import { approveAgent, testAgent } from './approved-agent.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { sortFeed } from './page-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { daysAgo, rss } from './server-sources-helpers.mjs';

const original = 'https://x.com/ada/status/701';
const reply = 'https://x.com/ada/status/702';
const quote = 'https://x.com/ada/status/703';
const repost = 'https://x.com/ellis/status/704';
const parent = 'https://x.com/ellis/status/705';
const discovered = 'https://x.com/nora/status/706';
const blueSearch = 'https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts';
const blueTopic = 'Northbank flood barrier';
const blueText = 'The trial began on Tuesday with three gates closed. Our volunteers measured unusual spray.';
const bluePost = (key, text, labels = []) => ({
  uri: `at://did:plc:${key}/app.bsky.feed.post/post`,
  author: { did: `did:plc:${key}`, handle: `${key}.example`, displayName: `${key} observer` },
  record: { text, createdAt: daysAgo(key === 'marsh' || key === 'copy' ? 0.009 : 0.01) },
  labels,
});
const mismatchedTopicOriginal = 'https://x.com/ellis/status/707';
const discoveryWording = 'Gauges were checked before dawn.';
const news = 'https://harbour.example/trial';
const feed = 'https://harbour.example/rss';
const embed = 'https://publish.x.com/oembed';
const similar = 'The Northbank flood barrier trial began on Tuesday with three gates closed. Water stayed below the marked line throughout the morning.';
const topicTitle = 'Harbour monitoring roundup';
const replyTitle = 'Volunteers will check the water level again at dawn.';

function envelope(answer, citations, id) {
  return JSON.stringify({
    id, model: 'grok-4.3', status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer),
      annotations: citations.map((url) => ({ type: 'url_citation', url })) }] }],
    usage: { input_tokens: 80, output_tokens: 40, cost_in_usd_ticks: 1_000_000_000 },
  });
}

async function fixture(t, { withRss = true, topicDiscovery = false } = {}) {
  const calls = [];
  const credentials = fakeCredentials();
  const time = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const context = { url: parent, handle: 'ellis', text: 'The harbour team posted a gauge reading.' };
  const posts = [
    { url: reply, time: time(2), kind: 'reply', text: replyTitle, in_reply_to: context },
    { url: quote, time: time(3), kind: 'quote', text: 'The tide chart explains the delay.', quoted: context },
    { url: original, time: time(4), kind: 'post', text: similar },
    { url: repost, time: time(5), kind: 'repost', text: 'Crews have reopened the eastern walkway.' },
  ];
  const app = await openReaders(t, {
    accounts: [],
    feeds: withRss ? [{ url: feed, title: 'Harbour Gazette' }] : [],
    pages: {
      [feed]: rss('Harbour Gazette', `<guid>barrier</guid><title>Flood barrier holds in trial</title><link>${news}</link>
        <pubDate>${new Date(time(6)).toUTCString()}</pubDate><content:encoded xmlns:content="http://purl.org/rss/1.0/modules/content/"><![CDATA[<p>${similar}</p>]]></content:encoded>`),
      [blueSearch]: { posts: [
        bluePost('marsh', blueText), bluePost('copy', blueText),
        bluePost('query-only', 'Northbank flood barrier sculpture is going on sale at the winter fair.'),
        bluePost('warning', 'On Tuesday, three gates closed. A photographer recorded unusual wildlife near the sluice.', [{ val: 'graphic-media' }]),
        bluePost('third', 'On Tuesday, three gates closed. Engineers reported a strong undertow beside the eastern walkway.'),
        bluePost('fourth', 'On Tuesday, three gates closed. Rowers spotted swirling eddies under the bridge.'),
        bluePost('hidden', 'On Tuesday, three gates closed. Surveyors tracked erosion along the floodplain.'),
      ] },
      [embed]: (address) => {
        const url = new URL(address).searchParams.get('url');
        if (url === original.replace('x.com', 'twitter.com')) return {
          body: JSON.stringify({ author_name: 'Ada', author_url: 'https://x.com/ada', html: `<blockquote class="twitter-tweet"><p>We closed three gates for the trial.</p>
            &mdash; Ada (@ada) <a href="${url}">18 December</a></blockquote>` }),
        };
        assert.equal(url, reply.replace('x.com', 'twitter.com'));
        return { status: 404 };
      },
    },
    modules: [sources, ...(topicDiscovery ? [{
      id: 'fixture-visibility',
      start: async () => ({ decorate: (items) => items.map((item) => item.extra?.handle === '@hidden.example'
        ? { ...item, hiddenBy: { id: 'fixture-rule', label: 'Hidden in fixture' } } : item) }),
    }] : []), createAiModule({ credentials: fakeCredentials(), detect: async () => ({ clis: [], local: [] }) }), createXModule({
      credentials, tickMs: 60_000,
      sendRequest: async ({ kind, topic, batch }) => {
        calls.push(kind === 'people' ? kind : topic.query);
        if (kind === 'people') {
          assert.deepEqual(batch, ['ada', 'bea']);
          return envelope({ people: [{ handle: 'ada', posts: posts.slice(0, 3) }, { handle: 'bea', posts: posts.slice(3) }] }, [...posts.map(({ url }) => url), parent], 'people');
        }
        if (topic.query === 'Harbour monitoring') {
          return envelope({ headline: topicTitle, summary: 'Grok found general discussion about river gauges.',
            notable_posts: [{ author_handle: 'invented', gist: 'A purported remark without a link.', time: time(1) }] }, [], topic.id);
        }
        const url = ['Northbank trial', blueTopic].includes(topic.query) ? original : topicDiscovery ? mismatchedTopicOriginal : 'https://x.com/i/web/status/701';
        return envelope({ headline: topic.query, summary: similar,
          notable_posts: [{ url, author_handle: 'ada', gist: url === mismatchedTopicOriginal ? similar : 'A duplicate topic description.', time: time(1) },
            ...(['Northbank trial', blueTopic].includes(topic.query) ? [{ url: discovered, author_handle: 'nora', gist: discoveryWording, time: time(1) }] : [])] },
        [url, discovered], topic.id);
      },
    })],
  });
  const x = async (route, body) => {
    const response = await app.person(`/api/x/${route}`, body);
    assert.equal(response.status, 200, response.text);
    return response.body;
  };
  // These are about Grok's wording. x-posts-exact.test.mjs has the exact posts.
  await x('exact', { on: false });
  await x('people', { handles: ['ada', 'bea'] });
  for (const query of [topicDiscovery ? blueTopic : 'Northbank trial', 'Barrier work', 'Harbour monitoring']) {
    await x('topic-add', { query, ...(topicDiscovery && { publicTopic: true }) });
  }
  if (topicDiscovery) {
    const result = await app.person('/api/sources/discovery', { action: 'add', provider: 'bluesky', publicTopic: true, query: blueTopic });
    assert.equal(result.status, 200, result.text);
    await app.person('/api/sources/refresh', {});
  }
  await x('enable', { key: 'xai-synthetic-fixture', agreedStatement: CONSENT_STATEMENT, monthlyLimitUsd: 5 });
  assert.equal((await x('refresh', { force: true })).ran, 4);
  await app.refresh();
  await approveAgent(app.dataDir);
  const client = createServerClient({ dataDir: app.dataDir, whoIsIt: testAgent });
  const tool = createTools({ client }).find(({ definition }) => definition.name === 'list_feed_stories');
  const stories = async (args = {}) => {
    const [marked] = await tool.run(args);
    return JSON.parse(marked.split('\n').slice(2, -1).join('\n'));
  };
  const embeds = () => app.internet.requests.filter(({ url }) => url.startsWith(embed));
  return { ...app, calls, credentials, embeds, stories, x };
}

test('legacy Grok headlines have their former attribution prefix removed', () => {
  assert.equal(grokPostOf({ kind: 'social', sourceUrl: repost, title: '@ada reposted @ellis: Old wording',
    extra: { via: 'grok-x', xHandle: 'ellis', repostedBy: 'ada' } }).title, 'Old wording');
});

test('the X worker supplies attributed, deduplicated stories to MCP with no Grok evidence', async (t) => {
  const app = await fixture(t);
  const { stories, xCommentary: items, xCommentaryTotal } = await app.stories();
  assert.deepEqual(stories.map((group) => group.map(({ url }) => url)), [[news]], 'shared wording must not merge X with RSS');
  assert.equal(stories[0][0].evidence.quote, similar.split('. ', 1)[0] + '.');
  assert.deepEqual(items.map(({ url }) => url).sort(), [original, reply, quote, repost, discovered].sort());
  assert.equal(xCommentaryTotal, 5);
  const byUrl = (url) => items.find((item) => item.url === url);
  for (const [url, role, handle] of [[original, 'post', 'ada'], [reply, 'reply', 'ada'],
    [quote, 'quote', 'ada'], [repost, 'repost', 'ellis'], [discovered, 'post', 'nora']]) {
    const { title, wording, provenance, evidence, author } = byUrl(url);
    assert.equal(provenance.generatedBy, 'Grok');
    assert.equal(provenance.role, role);
    assert.equal(provenance.postAuthorHandle, handle);
    assert.equal(author, undefined);
    assert.equal(title, undefined);
    assert.equal(evidence, null);
    assert.doesNotMatch(wording, /^@|duplicate topic/);
  }
  assert.equal(byUrl(discovered).wording, discoveryWording);
  assert.match(byUrl(discovered).source, /Northbank trial/);
  const paged = await app.stories({ limit: 1, offset: 1 });
  assert.deepEqual(paged.stories, []);
  assert.deepEqual(paged.xCommentary, items.slice(1, 2));
  const newsId = stories[0][0].id;
  assert.equal((await app.person('/api/choices/private', { id: newsId, private: true })).status, 200);
  const xOnly = await app.stories();
  assert.deepEqual(xOnly.stories, []);
  assert.deepEqual(xOnly.xCommentary, items);
  assert.equal((await app.person('/api/choices/private', { id: newsId, private: false })).status, 200);
  assert.equal(byUrl(reply).provenance.context.url, parent);
  assert.equal(byUrl(quote).provenance.context.handle, 'ellis');
  assert.equal(byUrl(repost).provenance.repostedBy, 'bea');

  const id = byUrl(quote).id;
  assert.equal((await app.person('/api/choices/private', { id, private: true })).status, 200);
  assert.ok(!(await app.stories()).xCommentary.some((item) => item.id === id));
  assert.equal((await app.agent('/api/x/original', { id, consent: X_POST_CONSENT })).status, 403);
  assert.equal((await app.x('original', { id, consent: X_POST_CONSENT })).state, 'unavailable');
  assert.deepEqual(app.embeds(), []);
  const budget = (await app.x('status')).budget;
  assert.equal(budget.runs, 4);
  assert.equal(budget.reportedUsd, 0.4);
  assert.deepEqual((await app.x('status')).budget, budget);

  const removed = await app.x('remove', {});
  assert.deepEqual([removed.enabled, removed.hasKey, removed.hasConsent, removed.people, removed.topics], [false, false, false, [], []]);
  assert.equal(app.credentials.secrets.size, 0);
  assert.deepEqual((await app.stories()).stories.flat().map(({ url }) => url), [news]);
  assert.deepEqual((await app.stories()).xCommentary, []);
  assert.equal(app.calls.length, 4);
});

async function openFeedOverview(page) {
  await page.click('[data-menu="feedOptions"]');
  const index = await page.until(() => [...document.querySelectorAll('[role^="menuitem"]')]
    .find((button) => button.textContent.trim() === 'Overview')?.dataset.index);
  await page.click(`[role^="menuitem"][data-index="${index}"]`);
}

test('connected Feed shows Grok provenance and opens originals only on request', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const app = await fixture(t);
  const budget = (await app.x('status')).budget;
  const browser = await openBrowser({ flags: [
    '--disable-background-networking',
    '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND',
    '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost',
  ] });
  t.after(() => browser.close());
  const openFeed = ({ origin, token }) => browser.page(origin + '/feed', { width: 1440, height: 1320, isDark: true,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)})`,
  });
  const page = await openFeed(app);
  const view = () => page.run(() => [...document.querySelectorAll('.story-perspective')].map((el) => ({
    title: el.querySelector('h2, h3, h4')?.textContent, url: el.querySelector('.story-original')?.href ?? null,
    byline: el.querySelector('.story-byline')?.textContent,
    context: [...el.querySelectorAll('.story-byline')].slice(1).map(({ textContent }) => textContent),
    quotes: el.querySelectorAll('blockquote').length,
    wording: el.querySelector('.story-grok-wording')?.textContent,
    commentary: Boolean(el.closest('.story-commentary')),
  })));
  await openFeedOverview(page);
  await page.until(() => document.querySelectorAll('.story-perspective').length === 6);
  const grouped = await view();
  assert.deepEqual(grouped.map(({ url }) => url).sort(), [original, reply, quote, repost, discovered, news].sort());
  assert.equal(grouped[0].url, news);
  assert.equal(grouped[0].quotes, 1);
  assert.ok(grouped.slice(1).every(({ commentary }) => commentary));
  assert.ok(grouped.filter(({ url }) => url !== news).every(({ quotes }) => quotes === 0));
  assert.equal(grouped.find(({ url }) => url === reply).title, '@ada · Reply');
  assert.match(grouped.find(({ url }) => url === reply).wording, /^Grok’s wording · Volunteers/);
  assert.match(grouped.find(({ url }) => url === discovered).byline, /X via Grok · Northbank trial/);
  assert.ok(await page.run(() => [...document.querySelectorAll('.story-commentary .story-grok')].every((row) =>
    row.querySelector('.story-original').compareDocumentPosition(row.querySelector('.story-grok-wording')) & Node.DOCUMENT_POSITION_FOLLOWING)));
  assert.match(grouped.find(({ url }) => url === reply).context[0], /Replying to @ellis/);
  assert.match(grouped.find(({ url }) => url === quote).context[0], /Quoting @ellis/);
  assert.match(grouped.find(({ url }) => url === repost).byline, /X via Grok · Reposted by @bea/);
  assert.doesNotMatch(await page.run(() => document.querySelector('.story-feed').textContent), /Harbour monitoring roundup|general discussion about river gauges/);
  assert.ok(await page.run((url) => [...document.querySelectorAll('.story-perspective a')].some((link) => link.href === url), parent));
  assert.deepEqual(app.embeds(), []);
  if (process.env.COUNTERPHASE_BROWSER_SCREENSHOTS) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-x-review-'));
    const screenshot = path.join(directory, 'x-stories.png');
    await page.picture(screenshot);
    t.diagnostic(screenshot);
  }

  const listIds = () => page.run(() => [...document.querySelectorAll('.priority-list [data-story-id]')].map((el) => el.dataset.storyId));
  const itemsById = () => app.person('/api/items').then(({ body: { items } }) => new Map(items.map((item) => [item.id, item])));
  await sortFeed(page, 'list');
  await page.until(() => document.querySelectorAll('.priority-list [data-story-id]').length === 6);
  const byId = await itemsById();
  const chronological = (await listIds()).map((id) => byId.get(id)?.sourceUrl ?? null);
  assert.deepEqual(chronological, [discovered, reply, quote, original, repost, news]);
  assert.doesNotMatch(await page.run(() => document.querySelector('.priority-list').textContent), /general discussion about river gauges/);
  await page.reload();
  await page.until(() => document.querySelectorAll('.priority-list [data-story-id]').length === 6);
  assert.deepEqual((await listIds()).map((id) => byId.get(id)?.sourceUrl ?? null), chronological);
  assert.deepEqual(app.embeds(), []);

  const open = async (url) => {
    const visible = await listIds();
    const id = visible.find((itemId) => byId.get(itemId)?.sourceUrl === url);
    await page.click(`.priority-list .open[data-action="select-item"][data-id="${id}"]`);
    await page.until(() => document.querySelector('.x-post [data-action="show-x-post"]'));
  };
  const button = '.x-post [data-action="show-x-post"]';
  await open(reply);
  assert.deepEqual(app.embeds(), []);
  await page.click(button);
  await page.until(() => document.querySelector('.x-post [role="status"]')?.textContent === 'X couldn’t show this post.');
  assert.match(await page.run(() => document.querySelector('.x-post-text').textContent), /Volunteers will check/);
  await open(original);
  assert.equal(app.embeds().length, 1);
  await page.click(button);
  await page.until(() => document.querySelector('.x-post .x-post-credit')?.textContent === 'From X');
  assert.equal(await page.run(() => document.querySelector('.x-post-text').textContent), 'We closed three gates for the trial.');
  assert.equal(app.embeds().length, 2);
  assert.deepEqual((await app.x('status')).budget, budget);
  assert.deepEqual(page.problems, []);

  await app.x('remove', {});
  await page.reload();
  await page.until(() => document.querySelectorAll('.priority-list [data-story-id]').length === 1);
  const afterRemove = await itemsById();
  assert.deepEqual((await listIds()).map((id) => afterRemove.get(id)?.sourceUrl ?? null), [news]);
  assert.equal(app.calls.length, 4);
  assert.equal(app.embeds().length, 2);
  assert.deepEqual(page.problems, []);

  const xOnly = await fixture(t, { withRss: false });
  const social = await openFeed(xOnly);
  await openFeedOverview(social);
  await social.until(() => document.querySelectorAll('.story-commentary .story-grok').length === 5);
  assert.deepEqual(await social.run(() => [...document.querySelectorAll('.story-feed .story-original')].map((link) => link.href)),
    grouped.slice(1).map(({ url }) => url));
  assert.equal(await social.run(() => Boolean(document.querySelector('.story-entry'))), false);
  await sortFeed(social, 'list');
  await social.until(() => document.querySelectorAll('.priority-list [data-story-id]').length === 5);
  assert.doesNotMatch(await social.run(() => document.querySelector('.priority-list').textContent), /general discussion about river gauges/);
  assert.deepEqual(xOnly.embeds(), []);
  assert.deepEqual(social.problems, []);
});

test('cached topic discoveries appear beside public stories only for the person', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const app = await fixture(t, { topicDiscovery: true });
  const endpoint = '/api/sources/discovery';
  const { body: { topics: [topic] } } = await app.person(endpoint);
  const items = (await app.person('/api/items')).body.items;
  const blue = items.filter((item) => item.extra?.discoveryProvider === 'bluesky');
  assert.equal(blue.length, 7);
  assert.ok(blue.every((item) => item.private?.by === 'account' && !item.storyEvidence));
  const agent = await app.agent('/api/items');
  assert.doesNotMatch(agent.text, /bluesky-search|query-only\.example|measured unusual|discoveryQuery/);
  const mcp = await app.stories();
  assert.deepEqual(mcp.stories.flat().map(({ url }) => url), [news]);
  assert.doesNotMatch(JSON.stringify(mcp), /bsky\.app|measured unusual|relatedTopics/);

  const browser = await openBrowser({ flags: [
    '--disable-background-networking',
    '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND',
    '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost',
  ] });
  t.after(() => browser.close());
  const page = await browser.page(app.origin + '/feed', { width: 1440, height: 1050, isDark: true,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
  });
  const requests = app.internet.requests.length;
  const xStatus = await app.x('status');
  const xTopic = xStatus.topics.find(({ query }) => query === blueTopic);
  assert.equal((await app.agent('/api/x/topic-links', { id: xTopic.id, publicTopic: false })).status, 403);
  await app.x('topic-links', { id: xTopic.id, publicTopic: false });
  await page.reload();
  await openFeedOverview(page);
  await page.until(() => document.querySelector('.story-entry .story-bluesky'));
  assert.equal(await page.run(() => Boolean(document.querySelector('.story-x-topics'))), false);
  await page.until((url) => [...document.querySelectorAll('.story-commentary a')].some((link) => link.href === url), discovered);
  assert.deepEqual(await app.x('topic-links', { id: xTopic.id, publicTopic: true }), xStatus);
  assert.deepEqual((await app.person('/api/items')).body.items.map(({ id, saved }) => [id, saved]),
    items.map(({ id, saved }) => [id, saved]));
  await page.reload();
  await page.until(() => document.querySelector('.story-entry .story-bluesky'));
  const links = await page.run(() => ({
    bluesky: [...document.querySelectorAll('.story-entry .story-bluesky a')].map((link) => link.href),
    x: [...document.querySelectorAll('.story-entry .story-x-topics a')].map((link) => link.href),
    body: document.querySelector('.story-feed').textContent,
  }));
  assert.equal(links.bluesky.length, 2, 'matching posts are bounded');
  assert.equal(links.bluesky.filter((url) => /did:plc:(?:copy|marsh)\//.test(url)).length, 1);
  assert.ok(links.bluesky.every((url) => !/query-only|warning|hidden/.test(url)));
  assert.deepEqual(links.x, [discovered], 'the followed duplicate stays in the separate commentary');
  assert.match(links.body, /From Bluesky search/);
  assert.match(links.body, /observer · @/);
  assert.match(links.body, /Related topics on X/);
  assert.doesNotMatch(links.body, /Gauges were checked before dawn|winter fair|unusual wildlife|tracked erosion/);
  assert.equal(app.internet.requests.length, requests);
  assert.equal(app.calls.length, 4);

  if (process.env.COUNTERPHASE_BROWSER_SCREENSHOTS) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-topic-review-'));
    const screenshot = path.join(directory, 'topic-discovery.png');
    await page.picture(screenshot);
    t.diagnostic(screenshot);
  }

  await sortFeed(page, 'list');
  await page.until(() => document.querySelector('.priority-list')?.textContent.includes('winter fair'));
  await openFeedOverview(page);

  for (const item of blue.filter(({ sourceUrl }) => !sourceUrl.includes('fourth'))) {
    assert.equal((await app.person('/api/choices/private', { id: item.id, private: true })).status, 200);
  }
  await page.until(() => document.querySelectorAll('.story-bluesky a').length === 1);
  assert.match(await page.run(() => document.querySelector('.story-bluesky a').href), /did:plc:fourth/);
  const fourth = blue.find(({ sourceUrl }) => sourceUrl.includes('fourth'));
  const state = '/api/items/state';
  assert.equal((await app.person(state, { changes: [{ id: fourth.id, saved: true }] })).status, 200);
  const finished = await app.person(state, { changes: [{ id: fourth.id, status: 'done' }] });
  assert.equal(finished.status, 200);
  assert.deepEqual(finished.body.ignored, []);
  // Use the page's resume poll to pick up the API write.
  await page.run(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.until(() => !document.querySelector('.story-bluesky'));
  const restored = await app.person(state, { changes: [{ id: fourth.id, status: 'active' }] });
  assert.deepEqual(restored.body.ignored, []);
  const active = (await app.person('/api/items')).body.items.find(({ id }) => id === fourth.id);
  assert.deepEqual([active?.status, active?.saved, active?.private?.by], ['active', true, 'account']);
  assert.equal((await app.person(state, { changes: [{ id: fourth.id, saved: false }] })).status, 200);
  await page.reload();
  await page.until(() => Boolean(document.querySelector('.story-bluesky')));
  await app.x('disable', {});
  await page.reload();
  await page.until(() => document.querySelector('.story-entry') && !document.querySelector('.story-x-topics'));
  assert.equal((await app.person(state, { changes: [{ id: fourth.id, saved: true }] })).status, 200);
  await app.person(endpoint, { action: 'pause', id: topic.id });
  await page.reload();
  await page.until(() => document.querySelector('.story-entry') && !document.querySelector('.story-bluesky'));
  assert.ok((await app.person('/api/items')).body.items.some(({ id }) => id === fourth.id), 'paused and saved is still cached');

  const disabled = await app.switchOff('social');
  assert.equal(disabled.status, 200, disabled.text);
  assert.equal(disabled.body.modules.find(({ id }) => id === 'social').on, false);
  await page.reload();
  await page.until(() => document.querySelector('.story-entry') && !document.querySelector('.story-x-topics, .story-commentary'));
  assert.equal(app.internet.requests.length, requests);
});
