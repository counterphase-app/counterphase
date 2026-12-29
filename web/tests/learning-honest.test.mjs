/** L1 Honest signals: This mattered, zero-credit passive signals, clean cloud prompts, Pause/Off/Reset, and Brief discovery places (0-4). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CONFIG_FORMAT } from '../server/config.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { pickVaried } from '../server/modules/ai/front-page.mjs';
import { createGlance } from '../server/modules/brief/glance.mjs';
import { JsonFile } from '../server/storage.mjs';
import { CHOICES, PRESS } from '../src/agent/table.js';
import { ownerOf } from '../src/agent/owner.js';
import { createVisits } from '../src/places/algorithm/visits.js';
import { renderBrief } from '../src/places/brief/views.js';
import { renderFeedCard } from '../src/places/feed/cards.js';
import { renderFlow } from '../src/places/feed/flow/views.js';
import { MENUS } from '../src/frame/menus.js';
import { renderCommands } from '../src/reader/commands.js';
import { renderSettings } from '../src/places/settings/views.js';
import { renderItemRow } from '../src/shared/row.js';
import { createStore } from '../src/state/store.js';
import { startFeature } from './server-door-helpers.mjs';
import { allEntries } from './menu-helpers.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = new Date(2026, 11, 15, 10).getTime();
const ALPHA = { url: 'https://alpha-learned.example/feed', title: 'AlphaLearned', topic: 'Crafts' };
const BETA = { url: 'https://beta-plain.example/feed', title: 'BetaPlain' };
const GAMMA = { url: 'https://gamma-ignored.example/feed', title: 'GammaIgnored', topic: 'Gossip' };
const CLAUDE = { type: 'cli', cli: 'claude', model: 'default' };
const LONG = 'A detailed report about coastal ferry engineering and harbour turbines written in plain prose for testing reading signals.';
const ok = { lastAttemptAt: T0, lastSuccessAt: T0, nextAttemptAt: T0 + 1, failures: 0, error: null };
const words = (n) => 'word '.repeat(n).trim();

const entry = (feed, n, extra = {}) => ({
  guid: `${feed.title}-${n}`,
  url: `${new URL(feed.url).origin}/${n}`,
  title: `${feed.title} story ${n}`,
  author: '',
  excerpt: LONG,
  body: words(460),
  publishedAt: T0 - n * HOUR,
  ...extra,
});

async function tempDir(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-l1-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

async function until(check, message = 'condition') {
  for (let i = 0; i < 400; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`Timed out: ${message}`);
}

async function setUpAi(t, { feeds = [ALPHA, BETA, GAMMA], ai = { type: 'none' }, reply, clock = { at: T0 } } = {}) {
  const dataDir = await tempDir(t);
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  const config = { format: CONFIG_FORMAT, ai, interests: { status: 'chosen', topics: ['Sailing'] }, accounts: null, feeds };
  const requests = [];
  const ask = async (request) => {
    requests.push(request);
    const input = JSON.parse(request.prompt);
    const items = reply ? await reply(input.items, request) : input.items.map(({ n }) => ({ n, importance: 50, summary: `Summary ${n}.` }));
    return { text: JSON.stringify({ items }) };
  };
  const open = [];
  t.after(async () => {
    for (const running of open) await running.stop();
    await store.close();
  });
  const start = async () => {
    const running = await startFeature(createAiModule({ askClaude: ask, askLocal: ask, tickMs: 5, quietMs: 0, minBatch: 1, settleMs: 0 }), {
      dataDir, store, readConfig: async () => structuredClone(config), getFeeds: async () => [...feeds], now,
      settings: new JsonFile(path.join(dataDir, 'ai.json'), { now }), onWarning: assert.fail,
    });
    open.push(running);
    const call = (route, body, by = 'person') => running.routes.find((one) => `${one.method} ${one.path}` === route).handle({ body, by }).then((res) => res.body);
    return {
      ...running, call,
      items: () => running.decorate(store.listItems(feeds)),
      learnt: async () => (await call('GET /api/ai/status')).learnt,
    };
  };
  const ids = (feed) => store.listItems(feeds).filter(({ sourceLabel }) => sourceLabel === feed.title).map(({ id }) => id);
  return { dataDir, store, config, clock, requests, start, ids };
}

function makeClientStore(getItems, callFeature, getAi = () => ({ state: 'ready', mode: 'background', explorePlaces: 2, learningOff: false })) {
  const snapshot = () => ({
    greeting: 'Good morning',
    briefDateLabel: 'Tuesday 15 December',
    atAGlance: '',
    items: getItems(),
    ai: getAi(),
  });
  const adapter = {
    getInfo: () => ({ mode: 'server', label: 'Test', capabilities: { writable: true } }),
    load: async () => snapshot(),
    sync: async () => snapshot(),
    saveItems: async () => {},
    reset: async () => snapshot(),
    callFeature,
  };
  return createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
}

// ---- 1. "This mattered" from every place, undoable, works on missed items --------------------------

test('This mattered renders in reader toolbar, Feed Cards, Feed Flow, Brief rows, and Done/Saved rows, and sends + undoes', async (t) => {
  const { store, start, ids } = await setUpAi(t, { feeds: [ALPHA, BETA] });
  await store.recordFetch(ALPHA.url, [entry(ALPHA, 1), entry(ALPHA, 2)], ok);
  await store.recordFetch(BETA.url, [entry(BETA, 0)], ok);
  const running = await start();
  const [missedId, savedId] = ids(ALPHA);
  await store.applyChanges({ changes: [{ id: missedId, status: 'done' }, { id: savedId, saved: true }] });

  const sent = [];
  const callFeature = async (route, body) => {
    sent.push([route, body]);
    return running.call(`POST ${route}`, body);
  };
  const decorated = running.items();
  const activeItem = decorated.find((one) => one.status === 'active');
  const client = makeClientStore(() => running.items(), callFeature, () => ({
    state: 'ready', mode: 'background', explorePlaces: 2, learningOff: false,
    frontPage: { id: 'feedback-edition', preparing: false, top: [activeItem.id], more: [] },
  }));
  await client.init();
  const state = {
    ...client.getState(),
    isServerMode: true,
    isReadOnly: false,
    place: { id: 'feed', label: 'Feed', tone: 'world' },
  };
  const missedItem = decorated.find((one) => one.id === missedId);
  const savedItem = decorated.find((one) => one.id === savedId);
  const privateItem = { ...activeItem, id: 'priv-1', private: { by: 'item' } };
  const mailItem = { ...activeItem, id: 'mail-1', kind: 'mail' };

  // Reader item menu (active, done/missed, saved)
  const itemMenuLabels = (one) => allEntries(MENUS.item({ store: client, state: { ...state, items: [...state.items, one] }, id: one.id, el: { closest: () => null } }).entries).map((entry) => entry.label);
  for (const one of [activeItem, missedItem, savedItem]) {
    assert.ok(itemMenuLabels(one).includes('This mattered'), `reader item menu for ${one.status}/${one.saved}`);
  }
  assert.equal(itemMenuLabels(privateItem).includes('This mattered'), false);
  assert.equal(itemMenuLabels(mailItem).includes('This mattered'), false);
  assert.doesNotMatch(renderCommands(state, privateItem), /data-action="mattered"/);
  assert.doesNotMatch(renderCommands(state, mailItem), /data-action="mattered"/);

  // Feed Cards
  assert.match(renderFeedCard(state, activeItem), /data-action="mattered"[^>]*>.*This mattered/);
  assert.match(renderFeedCard(state, missedItem), /data-action="mattered"/);

  // Feed Flow
  assert.match(renderFlow(state, [{ items: [activeItem] }]), /data-action="mattered"[^>]*>.*This mattered/);

  // Brief rows and generic list rows (Feed List / Done / Saved)
  const briefHtml = renderBrief(client.getState());
  assert.match(briefHtml, /From your feed/);
  assert.ok(briefHtml.includes(`data-action="mattered" data-id="${activeItem.id}" aria-pressed="false" aria-label="This mattered"`));
  assert.match(renderItemRow(state, missedItem), /data-action="mattered"/);
  assert.match(renderItemRow(state, savedItem), /data-action="mattered"/);

  // Toggle "This mattered" on a missed (done) item: bypasses minimum-evidence rule (+3 beats dismissed -1)
  assert.equal(await client.toggleMattered(missedId), true);
  assert.deepEqual(sent.at(-1), ['/api/ai/mattered', { id: missedId }]);
  assert.equal(client.getState().items.find((one) => one.id === missedId).mattered, true);
  assert.equal(running.items().find((one) => one.id === missedId).mattered, true);
  assert.ok((await running.learnt()).some(({ name, effect }) => name === 'AlphaLearned' && effect === 'higher'), 'single mattered item bypasses minimum-evidence rule');
  const updatedMissed = client.getState().items.find((one) => one.id === missedId);
  assert.ok(allEntries(MENUS.item({ store: client, state: { ...state, items: client.getState().items }, id: missedId, el: { closest: () => null } }).entries).some((entry) => entry.label === 'Remove This mattered'));
  assert.match(renderItemRow(client.getState(), updatedMissed), /aria-pressed="true"[^>]*>.*Mattered/);

  // Undo via Undo stack takes it back (restores dismissed signal on done item)
  assert.equal(client.undo(), true);
  await until(() => running.items().find((one) => one.id === missedId).mattered === undefined, 'server reverts This mattered');
  assert.deepEqual(sent.at(-1), ['/api/ai/mattered', { id: missedId, undo: true }]);
  assert.equal(client.getState().items.find((one) => one.id === missedId).mattered, undefined);
  assert.deepEqual(await running.learnt(), [], 'undone mattered leaves no positive lesson');

  // Strongest signal once per item on a saved item (+3 replaces +2, undo restores +2)
  assert.equal(await client.toggleMattered(savedId), true);
  assert.equal(store.readRecords('ai_signals')[savedId].did, 'mattered');
  // Clicking again toggles off directly
  assert.equal(await client.toggleMattered(savedId), true);
  assert.equal(store.readRecords('ai_signals')[savedId].did, 'saved');
});

test('agent/table.js and owner.js classify mattered as do (reversible) and Off/Reset/explore as person', () => {
  assert.equal(PRESS.mattered, 'do');
  assert.equal(PRESS['reset-learning'], 'person');
  assert.equal(PRESS['switch-setting'], 'person');
  assert.equal(CHOICES['change-setting'], 'person');

  const state = { items: [{ id: 'feed-1', kind: 'reading' }, { id: 'feed-priv', kind: 'reading', private: { by: 'item' } }], visibleItems: [], mail: { drafts: {} } };
  const fakeEl = (id) => ({
    dataset: { id },
    parentElement: null,
    closest(selector) { return selector === '[data-id]' ? this : null; },
  });
  assert.deepEqual(ownerOf(fakeEl('feed-1'), state), { is: 'item', id: 'feed-1' });
  assert.deepEqual(ownerOf(fakeEl('feed-priv'), state), { is: 'private' });
});

// ---- 2. Passive signals earn zero (pane open, Flow scroll, autoplay) -------------------------------

test('plain pane opens earn zero learning while real reading, passed, and dismissed still count', async (t) => {
  const { store, start, ids } = await setUpAi(t, { feeds: [ALPHA, BETA] });
  await store.recordFetch(ALPHA.url, Array.from({ length: 6 }, (_, n) => entry(ALPHA, n + 1)), ok);
  await store.recordFetch(BETA.url, Array.from({ length: 6 }, (_, n) => entry(BETA, n)), ok);
  const running = await start();
  const alphaIds = ids(ALPHA);

  // Plain pane opens (marking read + pane-only visit reports) earn nothing.
  await store.applyChanges({ changes: alphaIds.slice(0, 4).map((id) => ({ id, read: true })) });
  for (const id of alphaIds.slice(0, 4)) {
    await running.call('POST /api/ai/visit', { id, opened: true, original: false });
  }
  assert.deepEqual(await running.learnt(), [], 'plain pane opens earn nothing');

  // Marking one already-opened item done counts as a dismissal, and one dismissal changes nothing yet.
  await store.applyChanges({ changes: [{ id: alphaIds[0], status: 'done' }] });
  assert.deepEqual(await running.learnt(), [], 'one dismissal alone teaches nothing');

  // Dismissing unread items still earns negative learning.
  await store.applyChanges({ changes: ids(BETA).slice(0, 4).map((id) => ({ id, status: 'done' })) });
  assert.equal((await running.learnt()).find(({ name }) => name === 'BetaPlain')?.effect, 'lower');

  // Real reading (Focus read/finished) still earns positive learning.
  for (const id of alphaIds.slice(0, 3)) {
    await running.call('POST /api/ai/visit', { id, opened: true, original: false, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true });
  }
  assert.equal((await running.learnt()).find(({ name }) => name === 'AlphaLearned')?.effect, 'higher');
});

test('Flow scrolling (lookAt) and podcast autoplay send zero visit or playback learning reports', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const clock = { at: 0 };
  const items = [
    { id: 'f1', kind: 'reading', status: 'active' },
    { id: 'f2', kind: 'reading', status: 'active' },
    { id: 'p1', kind: 'podcast', status: 'active', media: { url: 'https://a.example/1.mp3', durationSec: 600 } },
    { id: 'p2', kind: 'podcast', status: 'active', media: { url: 'https://a.example/2.mp3', durationSec: 600 } },
  ];
  const state = {
    server: { ai: { measure: { idleSeconds: 60, seenShare: 0.5, seenSeconds: 1 } } },
    frontPage: null,
    place: { id: 'feed' },
    flow: { isPhone: false, desktopLook: 'flow', phoneLook: 'flow' },
    statusFilter: 'active',
    query: '',
    view: { hasFilter: false },
    podcast: { playingId: null, autoPlayed: false },
    mobileDetailOpen: false,
    items,
    selectedItem: items[0],
    openedId: null,
  };
  let notify;
  let on;
  const sent = [];
  const visits = createVisits({
    store: { getState: () => state, subscribe: (fn) => { notify = fn; return () => {}; } },
    send: (report) => sent.push(report),
    view: { isNarrow: () => false, isInUse: () => true, depth: () => 0.8, cards: () => [], listen: (h) => { on = h; }, stopListening() {} },
    now: () => clock.at,
  });
  t.after(() => visits.stop());
  const pass = (sec) => {
    for (let i = 0; i < sec; i += 1) {
      clock.at += 1000;
      on.onInput();
      t.mock.timers.tick(1000);
    }
  };

  // Scroll through Flow (lookAt updates selectedItem without opening mobileDetailOpen): sends nothing.
  on.onInput();
  state.selectedItem = items[1];
  notify(state);
  pass(40);
  // Even after marking f1 done and moving to f2 in Flow, nothing is sent.
  items[0].status = 'done';
  state.selectedItem = items[0];
  notify(state);
  pass(30);
  state.selectedItem = items[1];
  notify(state);
  pass(30);
  on.onHide();
  assert.deepEqual(sent, [], 'Flow scrolling sends zero visit reports');

  // Autoplay: podcast auto-advanced via endedPlaying() has autoPlayed: true -> records nothing.
  state.podcast = { playingId: 'p2', playOrigin: 'auto', autoPlayed: true };
  notify(state);
  for (let sec = 1; sec <= 120; sec += 1) {
    clock.at += 1000;
    visits.onProgress('p2', sec);
  }
  state.podcast = { playingId: null, playOrigin: null, autoPlayed: false };
  notify(state);
  assert.deepEqual(sent, [], 'autoplay sends zero playback reports');

  // Manual play (playOrigin: 'person', autoPlayed: false) still records playback ratio.
  state.podcast = { playingId: 'p1', playOrigin: 'person', autoPlayed: false };
  notify(state);
  visits.onProgress('p1', 1);
  for (let sec = 2; sec <= 60; sec += 1) {
    clock.at += 1000;
    visits.onProgress('p1', sec);
  }
  state.podcast = { playingId: null, playOrigin: null, autoPlayed: false };
  notify(state);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, 'p1');
  assert.equal(sent[0].userInitiated, true);
  assert.ok(sent[0].playedRatio >= 0.09);
});

// ---- 3. Public learnt habits go to the agent; private items, No AI sources and accounts without AI never do ----

test('cloud ranking prompt sends public learnt habits to the agent and excludes private items, No AI sources, and accounts without AI', async (t) => {
  const NO_AI_FEED = { url: 'https://noai-vault.example/feed', title: 'NoAiVaultFeed', topic: 'VaultLedgerTopic' };
  const { store, config, requests, start, ids } = await setUpAi(t, {
    feeds: [ALPHA, BETA, GAMMA, NO_AI_FEED],
    ai: { type: 'none' },
    reply: (items) => items.map(({ n, title }) => ({
      n,
      importance: title.includes('BetaPlain') ? 65 : 50,
      summary: `Summary ${n}.`,
      subjects: ['harbour oak'],
    })),
  });
  await store.recordFetch(ALPHA.url, Array.from({ length: 5 }, (_, n) => entry(ALPHA, n + 5)), ok);
  await store.recordFetch(GAMMA.url, Array.from({ length: 5 }, (_, n) => entry(GAMMA, n + 10)), ok);
  await store.recordFetch(NO_AI_FEED.url, Array.from({ length: 5 }, (_, n) => entry(NO_AI_FEED, n + 3, {
    title: `NoAiVaultStory ${n}`,
    author: 'NoAiVaultAuthor',
    excerpt: 'VaultOnlyExcerptToken',
    body: 'VaultOnlyBodyToken '.repeat(60),
  })), ok);
  await store.recordFetch(BETA.url, [
    entry(BETA, 8, {
      title: 'PrivateItemSecretTitle',
      author: 'Dr QuietVault',
      excerpt: 'PrivateItemSecretExcerpt',
      body: 'PrivateItemSecretBody '.repeat(60),
    }),
  ], ok);
  await store.upsertItems('mail:noai-office', Array.from({ length: 5 }, (_, n) => ({
    externalId: `office-${n}`,
    kind: 'mail',
    sourceLabel: 'OfficeNoAiMail',
    title: `PayrollLedgerSecret ${n}`,
    author: 'Vera Vault <vera@vault-office.example>',
    excerpt: 'OfficeNoAiExcerptToken',
    publishedAt: T0 - (n + 1) * HOUR,
  })));
  await store.choose([['account', 'mail:noai-office', { ai: 'none', at: T0, by: 'person' }]]);

  const running = await start();

  // Mark one Beta item private, and save items across public feeds, the No AI feed, the private item, and the No AI mail account.
  const privateBetaId = store.listItems([ALPHA, BETA, GAMMA, NO_AI_FEED]).find(({ title }) => title === 'PrivateItemSecretTitle').id;
  const noAiMailIds = store.listItems([ALPHA, BETA, GAMMA, NO_AI_FEED]).filter(({ sourceLabel }) => sourceLabel === 'OfficeNoAiMail').map(({ id }) => id);
  assert.equal(noAiMailIds.length, 5);
  await store.applyChanges({
    changes: [
      ...ids(ALPHA).slice(0, 4).map((id) => ({ id, saved: true })),
      ...ids(GAMMA).slice(0, 4).map((id) => ({ id, status: 'done' })),
      ...ids(NO_AI_FEED).slice(0, 4).map((id) => ({ id, saved: true })),
      ...noAiMailIds.map((id) => ({ id, saved: true })),
      { id: privateBetaId, saved: true },
    ],
  });
  // Mark the private item and mark NO_AI_FEED as a No AI source (even after saving, all traces must stay out of prompts).
  await store.choose([
    ['mark', privateBetaId, { at: T0, by: 'person' }],
    ['rule', `sender:${NO_AI_FEED.url}`, { type: 'sender', value: NO_AI_FEED.url, label: NO_AI_FEED.title, at: T0, by: 'person' }],
  ]);
  store.events.emit('topics-changed', { by: 'person', interests: ['Sailing'], less: ['Gossip'] });

  // While unscored (no AI yet), local learnt habits lift AlphaLearned above BetaPlain.
  const beforeAi = running.items().filter(({ status, private: isPriv }) => status === 'active' && !isPriv);
  assert.equal(beforeAi[0].sourceLabel, 'AlphaLearned', 'fallback uses local learnt habits while unscored');

  // Turn on cloud AI and publish fresh public Beta items.
  config.ai = CLAUDE;
  await store.recordFetch(BETA.url, [entry(BETA, 0), entry(BETA, 1)], ok);
  await until(() => requests.length > 0);

  const req = requests[0];
  const body = JSON.parse(req.prompt);
  // Half 1: public learnt habits DO go to the agent, along with explicit interests/less.
  assert.ok(body.habits?.often?.includes('AlphaLearned'), `expected AlphaLearned in habits.often: ${JSON.stringify(body.habits)}`);
  assert.ok(body.habits?.often?.includes('Crafts'), `expected Crafts in habits.often: ${JSON.stringify(body.habits)}`);
  assert.ok(body.habits?.seldom?.includes('GammaIgnored'), `expected GammaIgnored in habits.seldom: ${JSON.stringify(body.habits)}`);
  assert.match(req.systemPrompt, /\bhabits\b/i, 'system prompt instructs the agent how to use habits');
  assert.equal(body.names, undefined, 'learned taste subject names still stay local for cloud AI');
  assert.deepEqual(body.interests, ['Sailing', 'Crafts']);
  assert.deepEqual(body.less, ['Gossip']);

  // Half 2: NOTHING from private items, No AI sources, or accounts without AI may appear anywhere in the prompt.
  const allPrompts = requests.map(({ prompt, systemPrompt }) => `${systemPrompt}\n${prompt}`).join('\n');
  const forbidden = /NoAiVaultFeed|VaultLedgerTopic|NoAiVaultStory|NoAiVaultAuthor|VaultOnlyExcerptToken|VaultOnlyBodyToken|PrivateItemSecretTitle|QuietVault|PrivateItemSecretExcerpt|PrivateItemSecretBody|OfficeNoAiMail|PayrollLedgerSecret|Vera Vault|vault-office\.example|OfficeNoAiExcerptToken/i;
  assert.doesNotMatch(allPrompts, forbidden, 'private items, No AI sources, and accounts without AI never appear in ranking prompts');
});

test('Brief At a glance cloud prompt omits learned why lines while keeping AI why lines', async () => {
  const asked = [];
  const items = [
    { id: 'a1', kind: 'reading', title: 'Alpha piece', gist: 'Summary A.', author: 'Ines', sourceLabel: 'AlphaLearned', status: 'active', read: false, pagePlace: 0, why: 'You often save items from AlphaLearned.', whyLearnt: true },
    { id: 'b1', kind: 'reading', title: 'Beta piece', gist: 'Summary B.', author: 'Noor', sourceLabel: 'BetaPlain', status: 'active', read: false, pagePlace: 1, why: 'Covers the new ferry schedule.' },
  ];
  const agents = { name: 'agents', getItem: (id) => ({ state: { status: items.find((x) => x.id === id)?.status || 'active' } }) };
  const glance = createGlance(/** @type {any} */ ({
    doors: { agents },
    store: { touch() {} },
    now: () => T0,
    onWarning: (msg) => assert.fail(msg),
    listView: async () => items,
    listNeeds: async () => [],
    askAi: async (_job, request) => {
      asked.push(JSON.parse(request.prompt));
      return { text: JSON.stringify({ glance: [{ text: 'Ines wrote Alpha piece.', items: [1] }], greeting: 'Good morning', mood: 'usual' }), by: 'AI' };
    },
  }), { saved: { name: '', greeting: 'warm', days: [], birthday: '', recent: [], seenAt: 0, shown: null, runs: null }, onGreeting() {}, onRun() {} });

  glance.wake();
  await glance.finished();
  assert.equal(asked.length, 1);
  assert.equal(asked[0].items[0].why, undefined, 'learned why is stripped from Brief cloud prompt');
  assert.equal(asked[0].items[1].why, 'Covers the new ferry schedule.', 'AI article why stays');
});

// ---- 4. Pause, Off, and Reset ----------------------------------------------------------------------

test('Pause stops collection, Off removes learned effects everywhere while keeping rules, and Reset clears evidence keeping wishes', async (t) => {
  const { store, start, ids } = await setUpAi(t, { feeds: [ALPHA, BETA] });
  await store.recordFetch(ALPHA.url, Array.from({ length: 6 }, (_, n) => entry(ALPHA, n + 10)), ok);
  await store.recordFetch(BETA.url, Array.from({ length: 6 }, (_, n) => entry(BETA, n)), ok);
  let running = await start();
  const alphaIds = ids(ALPHA);
  const betaIds = ids(BETA);

  // Explicit rule: boost betaIds[2] ("more"), lower betaIds[1] ("less").
  store.events.emit('rules-changed', {
    ruleOf: (item) => (item.id === betaIds[2] ? { id: 'r1', effect: 'more', madeAt: T0 - DAY, since: T0 - DAY }
      : item.id === betaIds[1] ? { id: 'r2', effect: 'less', madeAt: T0 - DAY, since: T0 - DAY } : null),
  });
  store.events.emit('topics-changed', { by: 'person', interests: ['Crafts'], less: [] });

  // Teach strong Alpha habit -> Alpha active item ranks above Beta (except ruled-more betaIds[2]).
  await store.applyChanges({ changes: alphaIds.slice(0, 4).map((id) => ({ id, saved: true })) });
  assert.ok((await running.learnt()).some(({ name }) => name === 'AlphaLearned'));
  const alphaActive = alphaIds[4];
  assert.ok(running.items().find((x) => x.id === alphaActive).why?.includes('AlphaLearned'));

  // Pause stops collection while keeping existing learned effect.
  await running.call('POST /api/ai/learning/pause', { until: null });
  await running.call('POST /api/ai/visit', { id: betaIds[3], opened: true, original: false, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true });
  assert.equal(store.readRecords('ai_signals')[betaIds[3]], undefined, 'Pause stops collection');
  assert.ok((await running.learnt()).some(({ name }) => name === 'AlphaLearned'), 'Pause keeps existing lessons');

  // Off is person-only and removes learned effects everywhere while keeping explicit rules & topics.
  for (const by of ['agent', 'ask']) {
    await assert.rejects(running.call('POST /api/ai/learning/off', { off: true }, by), { code: 'not_allowed' });
    await assert.rejects(running.call('POST /api/ai/learning/reset', {}, by), { code: 'not_allowed' });
  }
  const offRes = await running.call('POST /api/ai/learning/off', { off: true });
  assert.equal(offRes.status.learningOff, true);
  assert.equal(offRes.status.measure, undefined, 'Off stops browser measurement');
  assert.deepEqual(offRes.learnt, [], 'Off removes learned effects');
  assert.equal((await running.call('GET /api/ai/taste')).taste.off, true);
  // While Off, Alpha loses its learned boost & why; explicit rules still apply (betaIds[2] boosted first, betaIds[1] lowered).
  const offActive = running.items().filter(({ status }) => status === 'active');
  assert.equal(offActive.find((x) => x.id === alphaActive).why, undefined, 'learned why removed when Off');
  assert.equal(offActive[0].id, betaIds[2], 'explicit more rule still applies when Off');
  // Recording attempts while Off are ignored (and marked untaught so no silent backfill).
  await running.call('POST /api/ai/visit', { id: betaIds[4], opened: true, original: false, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true });
  const matteredOff = await running.call('POST /api/ai/mattered', { id: betaIds[4] });
  assert.equal(matteredOff.mattered, false);
  assert.match(matteredOff.text, /Learning is off/);
  assert.equal(store.readRecords('ai_signals')[betaIds[4]], undefined);

  // Off persists across restart; turning Off back to false restores existing lessons without backfilling betaIds[4].
  await running.stop();
  running = await start();
  assert.equal(running.status().learningOff, true);
  assert.deepEqual(await running.learnt(), []);
  await running.call('POST /api/ai/learning/off', { off: false });
  assert.equal(running.status().learningOff, false);
  assert.ok(running.status().measure);
  assert.ok((await running.learnt()).some(({ name }) => name === 'AlphaLearned'), 'prior lessons return when turned back on');
  await store.applyChanges({ changes: [{ id: betaIds[4], saved: true }] });
  assert.equal(store.readRecords('ai_signals')[betaIds[4]], undefined, 'item touched while Off is not backfilled');

  // Reset clears learned evidence and derived results, keeping explicit wishes and rules.
  store.events.emit('rules-changed', {
    ruleOf: (item) => (item.id === betaIds[2] ? { id: 'r1', effect: 'more', madeAt: T0 - DAY, since: T0 - DAY } : null),
  });
  store.events.emit('topics-changed', { by: 'person', interests: ['Crafts'], less: ['Gossip'] });
  const resetRes = await running.call('POST /api/ai/learning/reset', {});
  assert.deepEqual(resetRes.learnt, []);
  assert.deepEqual(store.readRecords('ai_signals'), {});
  assert.deepEqual(store.readRecords('taste_choices'), {});
  // Explicit more rule still ranks betaIds[2] at the top after Reset.
  assert.equal(running.items().filter(({ status }) => status === 'active')[0].id, betaIds[2], 'explicit rule survives Reset');
});

// ---- 5. Explore control (0..4, default 2) ----------------------------------------------------------

test('explore control 0..4 changes reserved discovery places on the 15-item Brief and persists in choices', async (t) => {
  const liked = Array.from({ length: 15 }, (_, n) => ({
    id: `liked-${n}`, title: `Liked ${n}`, kind: 'reading', source: `s-liked-${n}`,
    rank: 80 - n, rankWithout: 40 - n, learnt: 40, publishedAt: T0 - n * HOUR, sources: 1, isActive: true, isOpen: true,
  }));
  const fresh = Array.from({ length: 6 }, (_, n) => ({
    id: `new-${n}`, title: `New ${n}`, kind: 'reading', source: `s-new-${n}`,
    rank: 55 - n, rankWithout: 55 - n, learnt: 0, publishedAt: T0 - n * HOUR, sources: 1, isActive: true, isOpen: true,
  }));

  for (const n of [0, 1, 2, 3, 4]) {
    const chosen = pickVaried([...liked, ...fresh], 15, T0, { newPlaces: n });
    const newCount = chosen.filter(({ id }) => id.startsWith('new-')).length;
    assert.equal(newCount, n, `explorePlaces=${n} reserves ${n} places for new things`);
  }

  // Server setting validation, person-only guard, persistence, and live front-page usage.
  const { store, start } = await setUpAi(t, { feeds: [ALPHA, BETA] });
  await store.recordFetch(ALPHA.url, [entry(ALPHA, 0)], ok);
  let running = await start();
  assert.equal(running.status().explorePlaces, 2, 'default is 2');

  for (const bad of [-1, 5, 1.5, '2', null]) {
    await assert.rejects(running.call('POST /api/ai/settings', { explorePlaces: bad }), { code: 'invalid_request' }, String(bad));
  }
  for (const by of ['agent', 'ask']) {
    await assert.rejects(running.call('POST /api/ai/settings', { explorePlaces: 4 }, by), { code: 'not_allowed' });
  }

  const updated = await running.call('POST /api/ai/settings', { explorePlaces: 4 });
  assert.equal(updated.status.explorePlaces, 4);
  await running.stop();
  running = await start();
  assert.equal(running.status().explorePlaces, 4, 'explorePlaces persists across restart');

  // Verify Settings → "Your algorithm & you" renders Discovery (0-4), Off switch, and Reset button.
  const client = makeClientStore(() => running.items(), (route, body) => running.call(`POST ${route}`, body));
  await client.init();
  client.openSetting('you');
  const html = renderSettings(client.getState());
  assert.match(html, /id="setting-you\.explore"[\s\S]*Discovery in the Brief[\s\S]*0 of 15[\s\S]*4 of 15/);
  assert.match(html, /id="setting-you\.learningOff"[\s\S]*Turn learning off[\s\S]*data-action="switch-setting"/);
  assert.match(html, /id="setting-you\.learningReset"[\s\S]*Reset learning[\s\S]*data-action="reset-learning"/);
});
