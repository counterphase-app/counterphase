import test from 'node:test';
import assert from 'node:assert/strict';

import { startServer } from '../server/run-server.mjs';
import journal from '../server/modules/journal/index.mjs';
import reading from '../server/modules/reading/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { createTools } from '../server/mcp/tools.mjs';
import { createDemoAdapter } from '../src/adapter/demoAdapter.js';
import { mediaOf, renderMediaTile } from '../src/places/brief/board.js';
import { savedActions } from '../src/places/saved/actions.js';
import { continueItem, inProgressItems, progressLabel } from '../src/places/saved/inProgress.js';
import { renderInProgressList } from '../src/places/saved/views.js';
import { createStore } from '../src/state/store.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { WORK } from './server-choices-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const inBrowser = { skip: NO_BROWSER, timeout: 60_000 };
const NOW = Date.now();
const DAY_MS = 86_400_000;

test('in-progress list orders newest first, formats progress labels verbatim, drops done/finished, and renders empty state copy', () => {
  const items = [
    { id: 'pod-1', kind: 'podcast', title: 'Old episode', sourceLabel: 'Harbour Radio', status: 'active', positionSec: 600, durationSec: 1800, positionAt: NOW - 300_000 },
    { id: 'vid-1', kind: 'video', title: 'Almost done clip', sourceLabel: 'Field Notes', status: 'active', positionSec: 560, durationSec: 600, positionAt: NOW - 100_000 },
    { id: 'art-1', kind: 'reading', title: 'Long essay', sourceLabel: 'Alder Weekly', status: 'active', readMinutes: 10, readPlace: { block: 4, progress: 0.4 }, readPlaceAt: NOW - 200_000 },
    { id: 'art-pct', kind: 'reading', title: 'No minutes essay', sourceLabel: 'Alder Weekly', status: 'active', readPlace: { block: 2, progress: 0.35 }, readPlaceAt: NOW - 400_000 },
    { id: 'pod-done', kind: 'podcast', title: 'Done episode', sourceLabel: 'Harbour Radio', status: 'done', positionSec: 400, durationSec: 1800, positionAt: NOW },
    { id: 'pod-finished', kind: 'podcast', title: '96% finished', sourceLabel: 'Harbour Radio', status: 'active', positionSec: 1730, durationSec: 1800, positionAt: NOW },
    { id: 'art-unstarted', kind: 'reading', title: 'Fresh article', sourceLabel: 'Alder Weekly', status: 'active', readPlace: { block: 0, progress: 0.02 }, readPlaceAt: NOW },
  ];

  const list = inProgressItems(items);
  assert.deepEqual(list.map((i) => i.id), ['vid-1', 'art-1', 'pod-1', 'art-pct']);

  assert.equal(progressLabel(items[0]), '20 min left');
  assert.equal(progressLabel(items[1]), 'Almost done');
  assert.equal(progressLabel(items[2]), '6 min left');
  assert.equal(progressLabel(items[3]), '35% read');
  assert.equal(progressLabel({ kind: 'video', positionSec: 30, durationSec: 0 }), '');
  assert.equal(progressLabel({ kind: 'reading', readMinutes: 1, readPlace: { block: 3, progress: 0.5 } }), 'Almost done');
  assert.equal(progressLabel({ kind: 'reading', readPlace: { block: 9, progress: 0.95 } }), 'Almost done');

  const html = renderInProgressList({ items, selectedId: null, isServerMode: true, query: '' });
  assert.match(html, />Resume</);
  assert.match(html, />Open</);
  assert.match(html, /20 min left/);
  assert.match(html, /Almost done/);
  assert.match(html, /35% read/);
  assert.match(html, /data-menu="in-progress-item"/);
  assert.doesNotMatch(html, /Done episode/);
  assert.doesNotMatch(html, /96% finished/);

  // Empty state renders Comms' final empty copy.
  const emptyHtml = renderInProgressList({ items: [items[4], items[5], items[6]], selectedId: null, isServerMode: true, query: '' });
  assert.match(emptyHtml, /Podcasts, videos and articles you start appear here\./);
});

test('resume-item starts playback from saved spot for podcasts and opens articles', async () => {
  const store = createStore(createDemoAdapter());
  await store.init();
  const pod = store.getState().items.find((i) => i.kind === 'podcast');
  const art = store.getState().items.find((i) => i.kind === 'reading');
  assert.ok(pod && art);

  store.seekPodcast(pod.id, 185);
  assert.equal(store.getState().podcast.playingId, null);

  savedActions['resume-item']({ store, id: pod.id });
  assert.equal(store.getState().podcast.playingId, pod.id);
  assert.equal(store.getState().podcast.currentId, pod.id);
  assert.equal(store.getState().items.find((i) => i.id === pod.id).positionSec, 185);

  savedActions['resume-item']({ store, id: art.id });
  assert.equal(store.getState().selectedId, art.id);

  // Mark done toast uses Comms' exact wording with Undo.
  store.toggleDone(pod.id, { toast: 'Marked done.' });
  assert.equal(store.getState().toast?.message, 'Marked done.');
  assert.equal(store.getState().toast?.canUndo, true);
});

test('dismissing the player leaves a Resume tile in the Brief for recent items (<=7 days), which resumes on click', async () => {
  // The Brief board gave up the separate Continue line: what was started has its tile in Listen & watch (board.js).
  const store = createStore(createDemoAdapter());
  await store.init();
  const pod = store.getState().items.find((i) => i.kind === 'podcast');
  assert.ok(pod);
  const tile = () => {
    const state = store.getState();
    const media = mediaOf(state, []);
    return media[0]?.id === pod.id ? renderMediaTile(state, media[0], 0) : '';
  };

  store.togglePodcastPlay(pod.id);
  store.seekPodcast(pod.id, 240);
  assert.equal(continueItem(store.getState()), null);
  assert.match(tile(), />Pause</, 'what plays keeps its tile and says Pause');

  store.closePodcast();
  const cont = continueItem(store.getState());
  assert.equal(cont?.id, pod.id);
  assert.match(tile(), /Resume · \d+ min left/, 'the started episode comes first, with what is left');

  savedActions['resume-item']({ store, id: pod.id });
  assert.equal(store.getState().podcast.playingId, pod.id);
  assert.equal(continueItem(store.getState()), null);

  store.closePodcast();
  const aged = store.getState().items.find((i) => i.id === pod.id);
  aged.positionAt = Date.now() - 8 * DAY_MS;
  aged.lastPlayedAt = Date.now() - 8 * DAY_MS;
  assert.equal(continueItem(store.getState()), null);
});

test('MCP list_in_progress returns unfinished items newest first, filters by kind, and excludes private and No AI items', async (t) => {
  const now = Date.now();
  const seed = [
    { externalId: 'pub-pod', kind: 'podcast', sourceLabel: 'Open Radio', title: 'Public episode', excerpt: 'About boats', body: 'About boats', publishedAt: now - 10_000, media: { url: 'https://a.example/pub.mp3', mimeType: 'audio/mpeg', durationSec: 1800 } },
    { externalId: 'pub-art', kind: 'reading', sourceLabel: 'Open Press', title: 'Public essay', excerpt: 'Long read', body: 'Word '.repeat(300), publishedAt: now - 20_000 },
    { externalId: 'priv-pod', kind: 'podcast', sourceLabel: 'Open Radio', title: 'Secret episode quillwort', excerpt: 'Private', body: 'Private', publishedAt: now - 5_000, media: { url: 'https://a.example/priv.mp3', mimeType: 'audio/mpeg', durationSec: 1200 } },
    { externalId: 'noai-pod', kind: 'podcast', sourceLabel: 'No AI Account', title: 'No AI episode quillwort', excerpt: 'No AI', body: 'No AI', publishedAt: now - 4_000, media: { url: 'https://a.example/noai.mp3', mimeType: 'audio/mpeg', durationSec: 1200 } },
  ];

  const { person, agent } = await openReaders(t, {
    feeds: [{ url: 'https://a.example/feed', title: 'Alpha', topic: 'Design' }],
    modules: [sources, reading],
    seed: async (store) => {
      await store.upsertItems('social:test', seed.slice(0, 3));
      await store.upsertItems(`mail:${WORK.id}`, [seed[3]]);
    },
  });

  // WORK account is set to No AI (ai: 'none').
  const accRes = await person('/api/choices/account', { account: `mail:${WORK.id}`, ai: 'none' });
  assert.equal(accRes.status, 200);

  const allItems = (await person('/api/items')).body.items;
  const pubPod = allItems.find((i) => i.title === 'Public episode');
  const pubArt = allItems.find((i) => i.title === 'Public essay');
  const privPod = allItems.find((i) => i.title === 'Secret episode quillwort');
  const noAiPod = allItems.find((i) => i.title === 'No AI episode quillwort');
  assert.ok(pubPod && pubArt && privPod && noAiPod, `missing items in: ${JSON.stringify(allItems.map((i) => i.title))}`);

  await person('/api/choices/private', { id: privPod.id, private: true });

  assert.equal((await person('/api/sources/position', { id: pubPod.id, positionSec: 600 })).status, 200);
  assert.equal((await person('/api/sources/position', { id: privPod.id, positionSec: 300 })).status, 200);
  assert.equal((await person('/api/sources/position', { id: noAiPod.id, positionSec: 300 })).status, 200);
  assert.equal((await person('/api/reading/place', { id: pubArt.id, block: 3, progress: 0.4 })).status, 200);

  const tools = createTools({
    client: {
      readFeed: async () => (await agent('/api/items')).body,
    },
  });
  const tool = tools.find((entry) => entry.definition.name === 'list_in_progress');
  assert.ok(tool);
  assert.equal(tool.door, 'agents');
  assert.equal(tool.definition.annotations.readOnlyHint, true);

  const [facts, marked] = await tool.run({});
  assert.match(facts, /Items 1 to 2 of 2/);
  assert.doesNotMatch(marked, /quillwort/);
  assert.doesNotMatch(marked, /Secret episode/);
  assert.doesNotMatch(marked, /No AI episode/);
  assert.match(marked, /Public episode/);
  assert.match(marked, /Public essay/);
  assert.match(marked, /20 min left/);
  assert.match(marked, /40% read/);

  const [podFacts, podMarked] = await tool.run({ kind: 'podcast' });
  assert.match(podFacts, /Items 1 to 1 of 1/);
  assert.match(podMarked, /Public episode/);
  assert.doesNotMatch(podMarked, /Public essay/);
});
