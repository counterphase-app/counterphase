import test from 'node:test';
import assert from 'node:assert/strict';
import { DISCOVERY_INTERVAL } from '../server/modules/sources/discovery.mjs';
import { renderAppHtml } from '../src/ui/render.js';
import { renderPostDetail } from '../src/player/views.js';
import { daysAgo, launch } from './server-sources-helpers.mjs';

const endpoint = '/api/sources/discovery';
const refresh = '/api/sources/refresh';
const search = 'https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts';
const did = 'did:plc:juniper';
const author = { did, handle: 'ada.example', displayName: 'Ada Example' };
const post = {
  uri: `at://${did}/app.bsky.feed.post/abc`, author,
  record: { text: 'The Juniper Duo hinge felt sturdy.', createdAt: daysAgo(0.1) },
};
const approve = (query) => ({ action: 'add', provider: 'bluesky', publicTopic: true, query });

test('only approved public queries reach Bluesky, and attributed posts are cached in Feed', async (t) => {
  const pages = {
    [search]: {
      posts: [post, post, { ...post, uri: post.uri.replace('abc', 'private'),
        author: { ...author, labels: [{ val: '!no-unauthenticated' }] } }],
    },
  };
  const { ask, store, internet, dataDir, close } = await launch(t, { pages });
  await ask(refresh, {});
  assert.equal(internet.requests.length, 0);
  for (const input of [
    { ...approve('Juniper Duo'), publicTopic: false },
    { ...approve('Juniper Duo'), provider: 'x' },
    { ...approve('Juniper Duo'), mail: 'fictional private mail' },
    approve('Private note\nSent from my inbox'),
    approve('person@example.invalid'),
    approve('https://private.example/note'),
  ]) {
    await assert.rejects(ask(endpoint, input), /public topic/);
  }
  assert.equal(internet.requests.length, 0);
  const { topics: [first] } = await ask(endpoint, approve('Juniper Duo'));
  await Promise.all([ask(refresh, {}), ask(refresh, {})]);
  const { topics: [, second] } = await ask(endpoint, approve('Juniper hinge'));
  await ask(refresh, {});
  assert.deepEqual(internet.requests.map(({ url }) => new URL(url).searchParams.get('q')), ['Juniper Duo', 'Juniper hinge']);
  assert.ok(internet.requests.every(({ options }) => !options.headers.Authorization && !options.headers.Cookie && options.maxRedirects === 0));

  await store.syncServer();
  const [cached, ...duplicates] = store.getState().items;
  assert.equal(duplicates.length, 0);
  assert.equal(cached.author, 'Ada Example');
  assert.equal(cached.extra.network, 'Bluesky');
  assert.equal(cached.extra.discoveryProvider, 'bluesky');
  assert.ok([first.id, second.id].includes(cached.extra.discoveryTopicId));
  assert.equal(cached.sourceUrl, `https://bsky.app/profile/${did}/post/abc`);
  assert.deepEqual(cached.private, { by: 'account' }, 'discovery does not share the post or its query with agents');
  store.setSection('social');
  store.selectItem(cached.id);
  const socialHtml = renderAppHtml(store.getState());
  assert.match(socialHtml, /Ada Example|The Juniper Duo hinge/);
  assert.match(renderPostDetail(cached), /Found by searching Bluesky.*Juniper/);
  assert.match(socialHtml, new RegExp(`href="https://bsky\\.app/profile/${did}/post/abc"[^>]*>[\\s\\S]*Open on Bluesky`));
  assert.equal(internet.requests.length, 2, 'reading Feed makes no provider request');
  await close();

  const again = await launch(t, { pages, dataDir });
  await again.ask(refresh, {});
  await again.store.syncServer();
  assert.equal(again.store.getState().items[0].id, cached.id);
  assert.equal(again.internet.requests.length, 0);
  const { topics: restored } = await again.ask(endpoint);
  assert.ok(restored.every(({ resultCount, lastAttemptAt, lastSuccessAt }) =>
    resultCount === 1 && lastAttemptAt > 0 && lastAttemptAt === lastSuccessAt));
  const { topics: [paused] } = await again.ask(endpoint, { action: 'pause', id: first.id });
  assert.equal(paused.enabled, false);
  assert.equal(paused.resultCount, null);
  await again.ask(endpoint, { action: 'remove', id: second.id });
  await again.ask(refresh, {});
  await again.store.syncServer();
  assert.deepEqual(again.store.getState().items, []);
  assert.equal(again.internet.requests.length, 0);
});

test('Bluesky sign-in, missing search and failures are visible without interrupting followed sources', async (t) => {
  const feed = 'https://example.invalid/feed';
  const { ask, internet, store } = await launch(t, {
    pages: {
      [search]: (url) => {
        const q = new URL(url).searchParams.get('q');
        if (q === 'Sign in') return { status: 401 };
        if (q === 'Missing') return { status: 404 };
        throw new Error('Synthetic provider failure');
      },
      [feed]: '<rss version="2.0"><channel><title>Weekly</title><item><title>From the followed feed</title><guid>entry</guid></item></channel></rss>',
    },
    feeds: [{ url: feed, title: 'Weekly' }],
  });
  for (const query of ['Sign in', 'Missing', 'Failure']) {
    await ask(endpoint, approve(query));
    await ask(refresh, {});
  }
  const { topics } = await ask(endpoint);
  assert.deepEqual(topics.map(({ problem }) => problem), [
    'Bluesky requires sign-in for this search.',
    'Public search is unavailable on Bluesky.',
    'Bluesky search could not refresh. Counterphase will try again later.',
  ]);
  await store.syncServer({ requestRefresh: true });
  await store.syncServer();
  assert.deepEqual(store.getState().items.map(({ title }) => title), ['From the followed feed']);
  assert.equal(internet.requests.filter(({ url }) => url.startsWith(search)).length, 3);
});

test('pausing while a result is in flight discards it', async (t) => {
  let finish;
  let started;
  const pending = new Promise((resolve) => { finish = resolve; });
  const sent = new Promise((resolve) => { started = resolve; });
  const { ask, store } = await launch(t, {
    pages: { [search]: () => { started(); return pending; } },
  });
  try {
    const { topics: [topic] } = await ask(endpoint, approve('Juniper Duo'));
    await sent;
    assert.equal(topic.lastAttemptAt, null);
    assert.equal(topic.resultCount, null);
    assert.deepEqual((await ask(endpoint)).topics, [topic]);
    await ask(endpoint, { action: 'pause', id: topic.id });
  } finally {
    finish({ posts: [post] });
  }
  await ask(refresh, {});
  await store.syncServer();
  assert.deepEqual(store.getState().items, []);
});

test('an empty check is recorded and a later failure keeps the last successful count', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let fail = false;
  const { ask, internet } = await launch(t, {
    pages: {
      [search]: (url) => {
        if (fail) throw new Error('Synthetic private diagnostic');
        return { posts: new URL(url).searchParams.get('q') === 'Empty' ? [] : [post] };
      },
    },
  });
  for (const query of ['Empty', 'Juniper Duo']) {
    await ask(endpoint, approve(query));
    await ask(refresh, {});
  }
  const { topics: before } = await ask(endpoint);
  assert.deepEqual(before.map(({ resultCount }) => resultCount), [0, 1]);
  assert.ok(before.every(({ lastAttemptAt, lastSuccessAt, problem }) =>
    lastAttemptAt === now && lastSuccessAt === now && !problem));

  fail = true;
  now += DISCOVERY_INTERVAL;
  await ask(refresh, {});
  const requestCount = internet.requests.length;
  const { topics: after } = await ask(endpoint);
  assert.deepEqual(after, before.map((topic) => ({
    ...topic, lastAttemptAt: now,
    problem: 'Bluesky search could not refresh. Counterphase will try again later.',
  })));
  assert.equal(internet.requests.length, requestCount, 'reading Settings makes no provider request');
});
