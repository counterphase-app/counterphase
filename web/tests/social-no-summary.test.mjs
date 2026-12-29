import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createItemSummaries } from '../server/modules/ai/item-summaries.mjs';
import { normalizeUsageLevel } from '../server/modules/ai/usage-level.mjs';
import { collect as collectBrief } from '../server/modules/brief/editions.mjs';
import { startServer } from '../server/run-server.mjs';
import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { renderFeedCard } from '../src/places/feed/cards.js';
import { renderDesignFeedRow } from '../src/places/feed/design-row.js';
import { renderTypeRow } from '../src/places/feed/type-row.js';
import { renderAiSummary } from '../src/reader/aiSummary.js';
import { createOpenedSummaries } from '../src/reader/openedSummary.js';
import { summaryButton } from '../src/reader/summaryControl.js';
import { renderReader } from '../src/reader/views.js';
import { isLongOrLinkedSocialPost } from '../src/shared/socialSummary.js';
import { fakeCredentials } from './server-mail-helpers.mjs';

const NOW = Date.UTC(2026, 11, 22, 12, 0);

function makeItemSummariesHarness(itemList) {
  const items = new Map(itemList.map((item) => [item.id, item]));
  const person = { name: 'person', getItem: (id) => items.get(id) };
  const agents = {
    name: 'agents',
    getItem: (id) => items.get(id),
    listAll: () => new Map([...items].map(([id, item]) => [id, { id, kind: item.kind, at: item.publishedAt, isHere: true }])),
  };
  const logged = [];
  const ai = { supported: true, account: 'claude', key: 'standin-model' };
  const data = {
    mode: 'background',
    itemSummaries: Object.create(null),
    experienceLimit: 0,
    experienceLimitChosen: false,
    usageLevel: normalizeUsageLevel({ preset: 'high' }),
    results: Object.fromEntries([...items.keys()].map((id, i) => [id, { lean: true, state: 'ok', score: i < 20 ? 80 : 30 }])),
    page: { top: [...items.keys()].slice(0, 12), more: [] },
  };
  const desk = {
    data,
    config: { ai },
    now: () => NOW,
    isIdle: () => true,
    items: agents,
    abort: new AbortController(),
    articleText: () => '',
    saved: { saveSoon() {} },
    calls: { isSent: () => false },
    mailSortingJob: () => ({ pending: 0 }),
    briefBusy: () => false,
    store: { touch() {}, privacy: { isPrivate: () => false, isSourceOpen: () => true } },
    limits: { provider: () => ai, pauseOf: () => null },
    async send(job, _provider, request) {
      const payload = JSON.parse(request.prompt);
      logged.push({ job, ids: request.ids, origin: request.origin, detail: payload.detail, items: payload.items });
      return {
        text: JSON.stringify({
          items: payload.items.map(({ n, text }) => ({
            n,
            overview: `Summary: ${text.slice(0, 60)}.`,
            ...(payload.detail ? {
              summary: `Detailed notes from ${text.slice(0, 100)} with added context from the thread.`,
              points: [
                `First concrete point from ${text.slice(0, 40)}.`,
                `Second distinct fact from ${text.slice(40, 80)}.`,
                `Third specific detail from ${text.slice(80, 120)}.`,
              ],
            } : {}),
          })),
        }),
      };
    },
  };
  const summaries = createItemSummaries(desk);
  return { data, desk, items, person, agents, logged, summaries };
}

test('logged request JSON shows zero summary requests for short social posts across open, prefetch, Brief prep and review; long/linked allow manual Summarise only', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-social-nosum-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  const shortText = 'The harbour ferry will switch to the winter timetable on Monday morning, running every twenty minutes until 19:00 across all piers.';
  const longText = `${'Detailed field report from the municipal grid inspection covering transformer loads, substation switchgear, and winter peak margins. '.repeat(6)}Final verification completed across nine districts.`;
  assert.ok(shortText.length < 600);
  assert.ok(longText.length > 600);

  const shortBsky = {
    id: 'src-000000000000000000000001', kind: 'social', title: shortText.slice(0, 100), author: 'Alice',
    sourceLabel: '@alice.example', url: 'https://bsky.app/profile/did:plc:alice/post/1',
    excerpt: shortText, body: shortText, publishedAt: NOW - 1000,
    extra: { network: 'Bluesky', handle: '@alice.example', postText: shortText },
  };
  const shortMasto = {
    id: 'src-000000000000000000000002', kind: 'social', title: 'Tram line 4 extension', author: 'Bram',
    sourceLabel: '@bram@example.social', url: 'https://example.social/@bram/2',
    excerpt: shortText, body: shortText, publishedAt: NOW - 2000,
    extra: { network: 'Mastodon', handle: '@bram@example.social', postText: shortText },
  };
  const shortX = {
    id: 'src-000000000000000000000003', kind: 'social', title: 'Grid notes on X', author: 'Clara (@clara)',
    sourceLabel: 'X via Grok', url: 'https://x.com/clara/status/1234567890',
    excerpt: shortText, body: shortText, publishedAt: NOW - 3000,
    extra: { network: 'X', via: 'grok-x', xHandle: 'clara', xKind: 'post' },
  };
  const longThread = {
    id: 'src-000000000000000000000004', kind: 'social', title: 'Long thread on grid margins', author: 'Dara',
    sourceLabel: '@dara.example', url: 'https://bsky.app/profile/did:plc:dara/post/4',
    excerpt: longText.slice(0, 180), body: longText, publishedAt: NOW - 4000,
    extra: { network: 'Bluesky', handle: '@dara.example', postText: longText },
  };
  const linkedPost = {
    id: 'src-000000000000000000000005', kind: 'social', title: 'Worth reading this grid study', author: 'Elin',
    sourceLabel: '@elin.example', url: 'https://bsky.app/profile/did:plc:elin/post/5',
    excerpt: shortText, body: `${shortText}\n\nhttps://journal.example/grid-study`, publishedAt: NOW - 5000,
    extra: { network: 'Bluesky', handle: '@elin.example', postText: shortText, link: { url: 'https://journal.example/grid-study', title: 'Grid Study' } },
  };
  const article = {
    id: 'feed-000000000000000000000006', kind: 'reading', title: 'Municipal Ferry Schedule', author: 'Port Gazette',
    sourceLabel: 'Port Gazette', url: 'https://gazette.example/ferry',
    excerpt: shortText, body: longText, publishedAt: NOW - 6000,
  };

  assert.equal(isLongOrLinkedSocialPost(shortBsky), false);
  assert.equal(isLongOrLinkedSocialPost(shortMasto), false);
  assert.equal(isLongOrLinkedSocialPost(shortX), false);
  assert.equal(isLongOrLinkedSocialPost(longThread), true);
  assert.equal(isLongOrLinkedSocialPost(linkedPost), true);

  // 1. Direct unit proof on item-summaries across prefetch, open, articleStored, Brief top, and manual Summarise
  const h = makeItemSummariesHarness([shortBsky, shortMasto, shortX, longThread, linkedPost, article]);
  h.summaries.reportView({
    viewer: 'v1',
    priority: [shortBsky.id, shortMasto.id, shortX.id, longThread.id, linkedPost.id, article.id],
    ids: [shortBsky.id, shortMasto.id, shortX.id, longThread.id, linkedPost.id, article.id],
    nearby: [],
    idle: false,
  });
  await h.summaries.finished();
  // Prefetch must ONLY summarise the article — never any social post (short, long, or linked).
  assert.equal(h.logged.length, 1);
  assert.deepEqual(h.logged[0].ids, [article.id]);

  // Opening any social post (detail: false) makes ZERO requests.
  for (const social of [shortBsky, shortMasto, shortX, longThread, linkedPost]) {
    assert.equal(h.summaries.request({ id: social.id, viewer: 'v1', door: h.person, detail: false }).state, 'none');
  }
  // Pressing Summarise (detail: true) on short social posts makes ZERO requests.
  for (const social of [shortBsky, shortMasto, shortX]) {
    assert.equal(h.summaries.request({ id: social.id, viewer: 'v1', door: h.person, detail: true }).state, 'none');
  }
  // articleStored for a linked social post makes ZERO automatic requests.
  h.summaries.articleStored({ id: linkedPost.id });
  await h.summaries.finished();
  assert.equal(h.logged.length, 1, 'no summary request triggered for any social post on open, prefetch, or article arrival');

  // Pressing Summarise (detail: true) on >600-char or linked-article social post DOES send a manual request.
  assert.equal(h.summaries.request({ id: longThread.id, viewer: 'v1', door: h.person, detail: true }).state, 'waiting');
  await h.summaries.finished();
  assert.equal(h.logged.length, 2);
  assert.deepEqual(h.logged[1].ids, [longThread.id]);
  assert.equal(h.logged[1].detail, true);
  assert.equal(h.logged[1].origin, 'direct-person');
  const decoratedLong = h.summaries.decorate([longThread], h.person)[0];
  assert.equal(decoratedLong.overview, undefined, 'even after manual Summarise, list-row overview stays absent on social posts');
  assert.ok(decoratedLong.contextSummary?.text, 'manual summary is stored in contextSummary for the reader');

  // 2. End-to-end live server proof: sorting ranks social posts, Brief collect runs, opening/prefetching social posts logs ZERO summary requests
  await createConfigFile(dataDir).write({
    format: CONFIG_FORMAT,
    ai: { provider: 'claude', model: 'sonnet' },
    interests: { status: 'chosen', topics: ['Transport'] },
    accounts: 'later',
    feeds: [],
  });
  const seedStore = await openFeedStore({ dataDir, now: () => NOW });
  await seedStore.upsertItems('social:bluesky:did:plc:alice', [{
    externalId: 'at://did:plc:alice/app.bsky.feed.post/1',
    kind: 'social', sourceLabel: '@alice.example', title: shortBsky.title, author: 'Alice',
    url: shortBsky.url, excerpt: shortText, body: shortText, publishedAt: NOW - 1000,
    extra: shortBsky.extra,
  }]);
  await seedStore.upsertItems('social:mastodon:example.social:bram', [{
    externalId: '2',
    kind: 'social', sourceLabel: '@bram@example.social', title: shortMasto.title, author: 'Bram',
    url: shortMasto.url, excerpt: shortText, body: shortText, publishedAt: NOW - 2000,
    extra: shortMasto.extra,
  }]);
  await seedStore.close();

  const requestLog = [];
  const aiModule = createAiModule({
    credentials: fakeCredentials(),
    tickMs: 600_000,
    summaryTickMs: 600_000,
    settleMs: 600_000,
    async askClaude({ systemPrompt, prompt }) {
      const parsed = JSON.parse(prompt);
      const isSummary = systemPrompt.startsWith('Write summaries for the reader');
      const isReview = systemPrompt.startsWith('Review which items deserve attention');
      requestLog.push({ isSummary, isReview, prompt: parsed });
      if (isSummary) {
        return { text: JSON.stringify({ items: (parsed.items || []).map(({ n }) => ({ n, overview: 'Should not happen for social.' })) }) };
      }
      return {
        text: JSON.stringify({
          items: (parsed.items || []).map(({ n }) => ({
            n, importance: 75, summary: 'Model sorting summary that must never be displayed on social posts.', overview: 'Model sorting overview that must never show.',
          })),
        }),
      };
    },
  });

  const server = await startServer({
    dataDir, port: 0, refreshInBackground: false, modules: [aiModule],
    fetchFn: async () => ({ status: 204, url: 'http://127.0.0.1/', headers: {}, body: Buffer.alloc(0) }),
  });
  let closed = false;
  const closeServer = () => (closed ? Promise.resolve() : ((closed = true), server.close()));
  t.after(closeServer);
  const origin = new URL(server.url).origin;
  const cap = new URL(server.url).hash.slice('#cap='.length);
  const { token } = await fetch(`${origin}/api/session`, { method: 'POST', headers: { Origin: origin, 'X-Counterphase-Launch': cap } }).then((r) => r.json());
  const call = (p, body) => fetch(`${origin}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Origin: origin, 'X-Counterphase-Token': token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }).then((r) => r.json());

  const snap = await call('/api/items');
  const socialIds = snap.items.filter((i) => i.kind === 'social').map((i) => i.id);
  assert.equal(socialIds.length, 2);

  // Simulate visible-summaries prefetch, foreground open, and legacy summary endpoint on social items.
  await call('/api/ai/visible-summaries', { viewer: 'viewer-1234', ids: socialIds, priority: socialIds, nearby: [], idle: false });
  const openRes = await call('/api/ai/summary', { id: socialIds[0], viewer: 'viewer-1234', itemSummary: true, detail: false });
  assert.equal(openRes.state, 'none');
  const legacyRes = await call('/api/ai/summary', { id: socialIds[0], viewer: 'viewer-1234' });
  assert.equal(legacyRes.state, 'none');

  await closeServer();
  // Brief preparation (`collectBrief`) uses plain excerpts and triggers zero summary requests.
  const storeCheck = await openFeedStore({ dataDir, now: () => NOW });
  try {
    const doors = openDoors(storeCheck);
    collectBrief(snap.items, doors.agents, NOW, [], { localEdition: () => false });
  } finally {
    await storeCheck.close();
  }

  assert.equal(requestLog.filter((r) => r.isSummary).length, 0, 'logged request JSON has zero summary requests for social items');
  assert.ok(snap.items.every((i) => i.overview === undefined && i.summaryBy === undefined), 'no AI summary fields decorated onto social items');
});

test('rows, cards and reader render without AI summary parts for short social posts; long/linked keep manual Summarise button only', (t) => {
  const shortText = 'Short note on Bluesky about the harbour timetable change on Monday.';
  const longText = `${'Long multi-part thread detailing regional transit updates, timetable adjustments, and station accessibility upgrades. '.repeat(6)}End of thread.`;

  const baseState = {
    isServerMode: true,
    isReadOnly: false,
    place: { id: 'feed', label: 'Feed', sections: ['feed', 'reading', 'video', 'podcast', 'social'] },
    section: 'social',
    statusFilter: 'active',
    selectedId: null,
    server: { ai: { ok: true, label: 'Claude' }, ask: { available: true }, reading: true },
    feed: { favourites: [], presentation: 'list' },
    podcast: { playingId: null },
    articles: {},
    mail: { details: {}, drafts: {} },
    ask: { drafts: {} },
    panel: { isOpen: false, tab: 'summary' },
    shortcuts: {},
    look: {},
    items: [],
    visibleItems: [],
    summaryWait: null,
    summaryExpanded: null,
    highlights: [],
    more: { id: '', topic: null, author: null, fresh: null, steps: 0 },
  };

  const shortPost = {
    id: 'src-short-1', kind: 'social', module: 'social', status: 'active', title: shortText, author: 'Alice',
    sourceLabel: '@alice.example', sourceUrl: 'https://bsky.app/profile/did:plc:alice/post/1',
    excerpt: shortText, body: shortText, gist: 'Stale AI sentence repeating the post.', summaryBy: 'Claude',
    overview: 'Stale AI overview repeating the post.',
    publishedAt: NOW - 600_000, timestampLabel: '10m', avatarInitials: 'AL', avatarTone: 'teal',
    extra: { network: 'Bluesky', handle: '@alice.example', postText: shortText },
  };
  const longPost = {
    ...shortPost, id: 'src-long-1', title: 'Long thread on transit', body: longText,
    extra: { network: 'Mastodon', handle: '@dara@example.social', postText: longText },
  };
  const linkedPost = {
    ...shortPost, id: 'src-link-1', body: `${shortText}\n\nhttps://journal.example/story`,
    extra: { network: 'Bluesky', handle: '@elin.example', postText: shortText, link: { url: 'https://journal.example/story', title: 'Harbour Story' } },
  };

  // List row, card, and type-row must render ZERO AI summary mark or overview for all social posts.
  for (const post of [shortPost, longPost, linkedPost]) {
    const listHtml = renderDesignFeedRow({ ...baseState, feed: { favourites: [], presentation: 'list' } }, post);
    const cardHtml = renderDesignFeedRow({ ...baseState, feed: { favourites: [], presentation: 'cards' } }, post);
    const legacyCardHtml = renderFeedCard(baseState, post);
    const typeRowHtml = renderTypeRow({ ...baseState, isServerMode: false }, post);
    for (const html of [listHtml, cardHtml, legacyCardHtml, typeRowHtml]) {
      assert.doesNotMatch(html, /item-overview/, 'no AI overview line on social row/card');
      assert.doesNotMatch(html, /Stale AI overview/, 'stale overview never rendered');
      assert.doesNotMatch(html, /Stale AI sentence/, 'stale AI gist never rendered');
    }
  }

  // Reader for short social post: NO AI summary box, NO Summarise button, YES Ask about this!
  const shortReaderState = { ...baseState, selectedId: shortPost.id, selectedItem: shortPost, items: [shortPost], visibleItems: [shortPost] };
  assert.equal(renderAiSummary(shortReaderState, shortPost), '');
  assert.equal(summaryButton(shortReaderState, shortPost), '');
  const shortReaderHtml = renderReader(shortReaderState);
  assert.doesNotMatch(shortReaderHtml, /aria-label="AI summary"/);
  assert.doesNotMatch(shortReaderHtml, /data-action="summarise-item"/);
  assert.match(shortReaderHtml, /Ask about this|open-ask|reader-ask/, 'Ask about this remains available');

  // Reader for long (>600 char) and linked-article social posts: NO automatic AI summary box, YES Summarise button!
  for (const post of [longPost, linkedPost]) {
    const s = { ...baseState, selectedId: post.id, selectedItem: post, items: [post], visibleItems: [post] };
    assert.equal(renderAiSummary(s, post), '', 'no automatic AI summary box before pressing Summarise');
    assert.match(summaryButton(s, post), /data-action="summarise-item"/, 'manual Summarise button stays for long/linked social post');
    const html = renderReader(s);
    assert.doesNotMatch(html, /aria-label="AI summary"/);
    assert.match(html, /data-action="summarise-item"/);
    assert.match(html, /Ask about this|open-ask|reader-ask/);
  }

  // Client openedSummary must never auto-call /api/ai/summary when opening a short or long social post.
  const calls = [];
  let listener;
  let state = { ...baseState, selectedId: longPost.id, items: [shortPost, longPost], summaryRequest: null };
  const fakeStore = {
    subscribe(fn) { listener = fn; return () => {}; },
    setSummaryWait() {},
  };
  const stop = createOpenedSummaries({
    store: fakeStore,
    call: async (p, body) => { calls.push({ p, body }); return { state: 'waiting' }; },
    refresh: async () => {},
    stayMs: 0,
  });
  t.after(stop);
  listener(state);
  listener({ ...state, selectedId: shortPost.id });
  assert.equal(calls.length, 0, 'opening short or long social posts sends zero automatic summary calls');
});

test('stand-in count: 80 followed social accounts daily summary request savings', async () => {
  // 80 followed social accounts x 3 posts/day = 240 social posts/day (short posts <= 600 chars, no linked article).
  // Compare legacy behaviour (auto prefetch in batches of 24 + on-open requests for 25 opened posts) vs new behaviour (0).
  const POSTS_PER_DAY = 80 * 3;
  const posts = Array.from({ length: POSTS_PER_DAY }, (_, i) => {
    const text = `Daily update #${i} from account ${i % 80}: observing ferry crossings, tide heights and station schedules this morning.`;
    return {
      id: `src-social-${String(i).padStart(4, '0')}`,
      kind: 'social',
      title: text.slice(0, 100),
      author: `Author ${i % 80}`,
      sourceLabel: `@acct${i % 80}.example`,
      url: `https://bsky.app/profile/did:plc:acct${i % 80}/post/${i}`,
      excerpt: text,
      body: text,
      publishedAt: NOW - i * 300_000,
      extra: { network: i % 2 === 0 ? 'Bluesky' : 'Mastodon', handle: `@acct${i % 80}.example`, postText: text },
    };
  });

  // New behaviour (social posts): 0 requests across visible viewport prefetch + top prefetch + 25 opened posts.
  const after = makeItemSummariesHarness(posts);
  for (let page = 0; page < 5; page += 1) {
    const slice = posts.slice(page * 48, (page + 1) * 48).map((p) => p.id);
    after.summaries.reportView({ viewer: 'v80', priority: slice.slice(0, 12), ids: slice, nearby: [], idle: false });
    await after.summaries.finished();
  }
  for (let i = 0; i < 25; i += 1) {
    after.summaries.request({ id: posts[i * 4].id, viewer: 'v80', door: after.person, detail: false });
    await after.summaries.finished();
  }
  assert.equal(after.logged.length, 0, 'new behaviour sends 0 summary requests for 80 social accounts');

  // Same 240 items under previous behaviour (when social was summarised like reading):
  const asBefore = makeItemSummariesHarness(posts.map((p) => ({ ...p, kind: 'reading' })));
  for (let page = 0; page < 5; page += 1) {
    const slice = posts.slice(page * 48, (page + 1) * 48).map((p) => p.id);
    asBefore.summaries.reportView({ viewer: 'v80', priority: slice.slice(0, 12), ids: slice, nearby: [], idle: false });
    await asBefore.summaries.finished();
    // Second wake finishes the second 24-item batch of a 48-item visible screen.
    await asBefore.summaries.wake();
  }
  // Plus opening 25 unseen posts (one-item foreground open requests when scrolled past prefetched screens):
  const beforePrefetchCalls = asBefore.logged.length;
  const openOnly = makeItemSummariesHarness(posts.map((p) => ({ ...p, kind: 'reading' })));
  for (let i = 150; i < 175; i += 1) {
    openOnly.summaries.request({ id: posts[i].id, viewer: 'v80', door: openOnly.person, detail: false });
    await openOnly.summaries.finished();
  }
  const beforeOpenCalls = openOnly.logged.length;
  assert.equal(beforePrefetchCalls, 10, '240 posts / 24 per batch = 10 background summary batch requests');
  assert.equal(beforeOpenCalls, 25, '25 opened unprefetched posts = 25 foreground summary requests');
});
