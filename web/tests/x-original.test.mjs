import assert from 'node:assert/strict';
import test from 'node:test';
import { guardRoute } from '../server/door.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createXModule } from '../server/modules/x/index.mjs';
import { startServer } from '../server/run-server.mjs';
import { originalPostRoute } from '../server/modules/x/original.mjs';
import { readerActions } from '../src/reader/actions.js';
import { readerSlice } from '../src/reader/state.js';
import { renderReader } from '../src/reader/views.js';
import { renderFeedCard } from '../src/places/feed/cards.js';
import { canBeSummarised } from '../src/shared/lists.js';
import { renderItemRow } from '../src/shared/row.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { X_POST_CONSENT } from '../src/shared/xPost.js';

const id = 'src-012345678901234567890123';
const url = 'https://x.com/writer/status/123';
const footer = "Grok's wording — not the exact post from X.";
const raw = { id, url, kind: 'social', guid: 'x-post-123', sourceId: 'social:x:favourites', extra: { via: 'grok-x', xHandle: 'writer', grokNotice: footer } };
const item = {
  ...raw, sourceUrl: url, sourceLabel: 'X via Grok', author: 'Example Writer (@writer)', avatarInitials: 'EW',
  avatarTone: 'world', timestampLabel: 'Today, 13:00', title: 'Duplicate headline', summaryBy: 'AI',
  gist: 'Second AI summary', why: 'Generic AI explanation', body: `A paraphrase from Grok.\n\n${footer}`, status: 'active',
};
const response = (html, status = 200) => ({ status, body: Buffer.from(JSON.stringify({ html, author_name: 'Another name', author_url: 'https://x.com/writer' })) });
const embed = (status = '123') => response(`<blockquote class="twitter-tweet"><p lang="ja" dir="ltr">こんにちは &amp;  café ☕<br><br>続き <a href="https://elsewhere.invalid">visible link</a> &lt;img src=x&gt;</p>&mdash; 例の人 (@writer) <a href="https://twitter.com/writer/status/${status}?ref_src=widget">December 16, 2026</a></blockquote><script src="https://platform.twitter.com/widgets.js"></script>`);

test('original route sends only the public permalink to the fixed oEmbed endpoint on a consented person request', async () => {
  const fetches = [];
  let current = raw;
  let isPrivate = false;
  let reply = embed();
  const person = { getItem: (key) => key === id ? current : null };
  const route = guardRoute(originalPostRoute({
    store: { privacy: { isPrivate: () => isPrivate } },
    fetchFn: async (...args) => { fetches.push(args); return reply; },
  }), { of: () => person });
  const request = (body, by = 'person') => route.handle({ body, by });
  const click = { id, consent: X_POST_CONSENT };

  await assert.rejects(request(click, 'agent'), { code: 'not_allowed' });
  await assert.rejects(request(click, 'ask'), { code: 'not_allowed' });
  await assert.rejects(request({ id }), { code: 'invalid_request' });
  await assert.rejects(request({ ...click, id: url }), { code: 'invalid_request' });
  for (const candidate of [null, { ...raw, kind: 'mail' }, { ...raw, guid: 'x-post-124' }, { ...raw, sourceId: 'another-source' },
    ...['https://x.com.evil.invalid/writer/status/123', 'http://x.com/writer/status/123', 'https://a:b@x.com/writer/status/123', 'https://x.com/writer/status/123abc'].map((url) => ({ ...raw, url }))]) {
    current = candidate;
    assert.equal((await request(click)).body.state, 'unavailable');
  }
  current = raw;
  isPrivate = true;
  assert.equal((await request(click)).body.state, 'unavailable');
  assert.equal(fetches.length, 0);

  isPrivate = false;
  const shown = (await request({ ...click, url: 'https://another-service.invalid' })).body;
  assert.deepEqual(shown, { state: 'shown', post: {
    text: 'こんにちは &  café ☕\n\n続き visible link <img src=x>', author: '例の人', handle: 'writer', date: 'December 16, 2026', lang: 'ja',
  } });
  assert.equal(fetches.length, 1);
  const [address, options] = fetches[0];
  const endpoint = new URL(address);
  assert.equal(endpoint.origin + endpoint.pathname, 'https://publish.x.com/oembed');
  assert.deepEqual(Object.fromEntries(endpoint.searchParams), {
    url: 'https://twitter.com/writer/status/123', omit_script: 'true', dnt: 'true', hide_thread: 'true', lang: 'en',
  });
  const { isAllowedRedirect, ...rest } = options;
  assert.equal(typeof isAllowedRedirect, 'function');
  assert.deepEqual(rest, { headers: { Accept: 'application/json' }, maxBytes: 262_144, maxRedirects: 1, httpsOnly: true, timeoutMs: 15_000 });

  const topicId = 'g123456789abc';
  current = { ...raw, sourceId: `social:x:topic:${topicId}`, guid: `x-topic-${topicId}-123`, extra: { ...raw.extra, topicId } };
  assert.equal((await request(click)).body.state, 'shown');
  for (reply of [embed('124'), response('', 404), response('', 302), response('<p>No post</p>'),
    response('x'.repeat(262_144)), { status: 200, body: Buffer.from('invalid JSON') }]) {
    assert.deepEqual((await request(click)).body, { state: 'unavailable' });
  }
  reply = { get status() { isPrivate = true; return 200; }, body: embed().body };
  assert.equal((await request(click)).body.state, 'unavailable');
});

test('the reader and both Feed list modes show one labelled text and keep original markup inert', async () => {
  const calls = [];
  let finish;
  const view = {
    isServerMode: true, items: [item], selectedItem: item, section: 'feed', place: { label: 'Feed' },
    visibleItems: [item], podcast: {}, felt: {}, server: {}, mail: { drafts: {} },
  };
  const core = {
    state: view, prefs: { get: (_, fallback) => fallback }, getState: () => view,
    own: { activeAdapter: { callFeature: (...args) => { calls.push(args); return new Promise((resolve) => { finish = resolve; }); } } },
    notify() {}, isReadOnly: () => Boolean(view.isReadOnly),
  };
  const store = readerSlice(core);
  const fallback = renderReader(view);
  assert.match(fallback, /Show the post here/);
  assert.match(fallback, /Open on X/);
  assert.match(fallback, /noopener noreferrer/);
  assert.match(fallback, /Grok’s wording/);
  assert.doesNotMatch(fallback, /Counterphase summary|Second AI summary|Generic AI explanation/);
  assert.equal(canBeSummarised({ ...item, body: item.body.repeat(8) }), false);
  for (const render of [renderItemRow, renderFeedCard]) {
    const markup = render(view, item);
    assert.match(markup, /A paraphrase from Grok\./);
    assert.match(markup, /Grok’s wording/);
    assert.doesNotMatch(markup, />Duplicate headline<|Second AI summary|Generic AI explanation|show-x-post/);
  }
  assert.equal(calls.length, 0);

  view.isReadOnly = true;
  assert.doesNotMatch(renderReader(view), /Show the post here/);
  await store.showXPost(id);
  view.isReadOnly = false;
  item.private = true;
  assert.doesNotMatch(renderReader(view), /Show the post here/);
  await store.showXPost(id);
  delete item.private;
  assert.equal(calls.length, 0);

  readerActions['show-x-post']({ store, id });
  await store.showXPost(id);
  assert.deepEqual(calls, [['/api/x/original', { id, consent: X_POST_CONSENT }]]);
  assert.match(renderReader(view), /Loading from X/);
  finish({ state: 'unavailable' });
  await new Promise(setImmediate);
  assert.match(renderReader(view), /X couldn’t show this post/);
  assert.match(renderReader(view), /A paraphrase from Grok/);

  const loading = store.showXPost(id);
  finish({ state: 'shown', post: {
    author: '例の人', handle: 'writer', date: 'December 16, 2026', lang: 'ja',
    text: 'こんにちは\n<img src=x onerror=alert(1)>',
  } });
  await loading;
  const shown = renderReader(view);
  assert.match(shown, /例の人/);
  assert.match(shown, /@writer/);
  assert.match(shown, /December 16, 2026/);
  assert.match(shown, /lang="ja" dir="auto">こんにちは\n&lt;img/);
  assert.match(shown, /From X/);
  assert.doesNotMatch(shown, /<img|A paraphrase|Show the post here/);
  assert.match(renderItemRow(view, item), /こんにちは/);

  const topic = { ...item, sourceUrl: 'https://x.com.evil.invalid/writer/status/123', extra: { via: 'grok-x' } };
  const summary = renderReader({ ...view, selectedItem: topic });
  assert.match(summary, /Topic summary by Grok/);
  assert.doesNotMatch(summary, /Open on X|Show the post here|x.com.evil.invalid/);
});

const routePath = '/api/x/original';
const endpoint = 'https://publish.x.com/oembed';
const expectedRequest = endpoint + '?' + new URLSearchParams({
  url: 'https://twitter.com/writer/status/123', omit_script: 'true', dnt: 'true', hide_thread: 'true', lang: 'en',
});

async function openXReader(t, reply) {
  const app = await openReaders(t, {
    accounts: [],
    modules: [
      createXModule({ credentials: fakeCredentials() }),
      createAiModule({ credentials: fakeCredentials(), detect: async () => ({ clis: [], local: [] }) }),
    ],
    pages: { [endpoint]: reply },
    seed: async (store) => {
      await store.upsertItems(raw.sourceId, [{
        externalId: raw.guid, kind: raw.kind, url, sourceLabel: item.sourceLabel, author: item.author,
        title: item.title, body: item.body, publishedAt: Date.now() - 60_000, extra: raw.extra,
      }]);
    },
  });
  const itemId = await app.idOf(item.title);
  assert.match(itemId, /^src-[a-f0-9]{24}$/);
  return { ...app, itemId };
}

test('the running server refuses agent, missing consent and private post requests before any outbound fetch', async (t) => {
  const app = await openXReader(t, () => embed());
  const { itemId: id, person, agent, internet } = app;
  assert.equal(app.doors.agents.getItem(id)?.url, url, 'the public fixture is visible to the agent');

  const click = { id, consent: X_POST_CONSENT };
  const refused = await agent(routePath, click);
  assert.equal(refused.status, 403);
  assert.equal(refused.body.code, 'not_allowed');
  assert.deepEqual(internet.requests, []);

  for (const body of [{ id }, { id, consent: true }, { id, consent: 'other-consent' }]) {
    const reply = await person(routePath, body);
    assert.equal(reply.status, 400);
    assert.equal(reply.body.code, 'invalid_request');
    assert.deepEqual(internet.requests, []);
  }

  assert.equal((await person('/api/choices/private', { id, private: true })).status, 200);
  const privateReply = await person(routePath, click);
  assert.equal(privateReply.status, 200);
  assert.deepEqual(privateReply.body, { state: 'unavailable' });
  assert.deepEqual(internet.requests, []);

  assert.equal((await person('/api/choices/private', { id, private: false })).status, 200);
  const shown = await person(routePath, click);
  assert.equal(shown.status, 200);
  assert.equal(shown.body.state, 'shown');
  assert.deepEqual(internet.requests.map(({ url }) => url), [expectedRequest]);
});

test('clicking Show the post here in Chrome displays the fallback and then the original at narrow and wide widths', { skip: NO_BROWSER }, async (t) => {
  let reply;
  const { dataDir, internet, itemId } = await openXReader(t, () => reply);
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(() => browser.close());
  const button = '.x-post [data-action="show-x-post"]';

  for (const width of [1280, 390]) {
    const count = internet.requests.length;
    const { url: launchUrl } = await startServer({ dataDir });
    const { origin, hash } = new URL(launchUrl);
    const page = await browser.page(`${origin}/feed/social?item=${itemId}${hash}`, { width, height: 844 });

    assert.equal(await page.until(() => document.querySelector('.x-post .x-post-credit')?.textContent), 'Grok’s wording');
    assert.equal(await page.run((selector) => document.querySelector(selector).textContent, button), 'Show the post here');
    assert.equal(internet.requests.length, count, 'opening the reader does not contact X');

    reply = response('', 404);
    await page.click(button);
    await page.until(() => document.querySelector('.x-post [role="status"]')?.textContent === 'X couldn’t show this post.');
    assert.equal(await page.run(() => document.querySelector('.x-post-text').textContent), 'A paraphrase from Grok.');
    assert.equal(await page.run(() => document.querySelector('.x-post .x-post-credit').textContent), 'Grok’s wording');
    assert.equal(await page.run(() => document.querySelector('.x-post a').href), url);
    assert.deepEqual(internet.requests.slice(count).map(({ url }) => url), [expectedRequest]);

    reply = embed();
    await page.click(button);
    await page.until(() => document.querySelector('.x-post .x-post-credit')?.textContent === 'From X');
    const shown = await page.run(() => {
      const post = document.querySelector('.x-post');
      const text = post.querySelector('.x-post-text');
      const box = post.getBoundingClientRect();
      return {
        text: text.textContent,
        lang: text.lang,
        dir: text.dir,
        author: post.querySelector('.x-post-author strong').textContent,
        handle: post.querySelector('bdi').textContent,
        date: post.querySelector('time').textContent,
        hasRemoteMarkup: Boolean(post.querySelector('iframe, img, script')),
        canRetry: Boolean(post.querySelector('[data-action="show-x-post"]')),
        fits: box.width > 0 && box.left >= 0 && box.right <= innerWidth + 1 && post.scrollWidth <= post.clientWidth + 1,
        width: innerWidth,
      };
    });
    assert.deepEqual(shown, {
      text: 'こんにちは &  café ☕\n\n続き visible link <img src=x>',
      lang: 'ja', dir: 'auto', author: '例の人', handle: '@writer', date: 'December 16, 2026',
      hasRemoteMarkup: false, canRetry: false, fits: true, width,
    });
    assert.deepEqual(internet.requests.slice(count).map(({ url }) => url), [expectedRequest, expectedRequest]);
    assert.deepEqual(page.problems, []);
    await page.close();
  }
});
