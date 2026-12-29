/** An opened edition does not change by itself, and the origin of a change decides when it shows. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { feedPages } from './server-edition-pages.mjs';
import { openDoors } from '../server/door.mjs';
import { dayOf, readTimeZone } from '../server/modules/ai/day.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { openAgentRegister } from '../server/agents/register.mjs';
import { AGENT_HEADER, createLiveServer } from '../server/live-server.mjs';
import { startModules } from '../server/module-host.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { DAY, feedNamed, HOUR, post, setUp, T0, until } from './server-edition-helpers.mjs';
import { BETA, connect, launch } from './server-tell-agent-helpers.mjs';

const MINUTE = 60_000;
const at = (hour, day = 13) => new Date(2026, 11, day, hour).getTime();

/** A page of ten items of two feeds, and a way to let something new arrive. */
async function withPage(t, { clock = { at: T0 }, ...options } = {}) {
  const app = await setUp(t, { clock, ...options });
  const [alpha, beta] = app.feeds;
  for (const feed of [alpha, beta]) await app.publish(feed, Array.from({ length: 5 }, (_, n) => post(feed, n, 0, { publishedAt: clock.at - (n + 1) * HOUR })));
  let serial = 10;
  const arrive = () => {
    serial += 1;
    return app.publish(beta, [post(beta, serial, 0, { publishedAt: clock.at })]);
  };
  const running = await app.start();
  const { id } = running.page();
  const use = (index = 0, change = { read: true }) => app.store.applyChanges({ changes: [{ id: running.shown()[index], ...change }] });
  return { ...app, running, id, arrive, use };
}

test('an untouched edition may be replaced when Counterphase is opened, a used one may not', async (t) => {
  for (const change of [null, { read: true }, { status: 'done' }, { status: 'later' }, { saved: true }]) {
    const { running, clock, arrive, use, id } = await withPage(t);
    if (change) await use(0, change);
    clock.at += 45 * MINUTE;
    await arrive();
    assert.equal(running.page().newCount, 1);
    await running.open();
    assert.equal(running.page().id === id, Boolean(change), JSON.stringify(change));
    if (!change) continue;
    assert.equal(running.page().newCount, 1, 'it is announced');
    await running.call('POST /api/ai/front-page', { reason: 'new', from: id });
    assert.notEqual(running.page().id, id, 'and comes when the person asks');
  }
});

test('a used edition makes way when it is finished, and after twelve hours', async (t) => {
  const first = await withPage(t);
  const ids = first.running.shown();
  await first.store.applyChanges({ changes: ids.slice(1).map((id) => ({ id, status: 'done' })) });
  await first.arrive();
  await first.running.open();
  assert.equal(first.running.page().id, first.id, 'one item is left');
  await first.store.applyChanges({ changes: [{ id: ids[0], status: 'done' }] });
  await first.running.open();
  assert.notEqual(first.running.page().id, first.id);

  const second = await withPage(t, { clock: { at: at(9) } });
  await second.use();
  second.clock.at = at(21) - 1;
  await second.arrive();
  await second.running.open();
  assert.equal(second.running.page().id, second.id);
  second.clock.at = at(21);
  await second.running.open();
  assert.notEqual(second.running.page().id, second.id);
});

test('what is left unfinished stays findable and can be chosen again', async (t) => {
  const { running, clock, arrive, use, store } = await withPage(t, { clock: { at: at(23) } });
  const before = running.shown();
  await use(0, { status: 'done' });
  clock.at = at(7, 14);
  await arrive();
  await running.open();
  const after = running.shown();
  assert.equal(after.length, 10);
  assert.deepEqual(before.slice(1).filter((id) => !after.includes(id)), [], 'there was room for all');
  assert.ok(store.listItems([feedNamed('Alpha'), feedNamed('Beta')]).length >= 11);
});

test('from 23:00 to 07:00: the same evening keeps the edition, the first visit of the morning brings a new one', async (t) => {
  const { running, clock, arrive, use, id } = await withPage(t, { clock: { at: at(23) } });
  await use();
  await arrive();
  for (const time of [at(23) + 40 * MINUTE, at(2, 14), at(4, 14) - 1]) {
    clock.at = time;
    await running.open();
    assert.equal(running.page().id, id, new Date(time).toString());
  }
  assert.equal(running.page().id, id, 'nothing happens without a visit');
  clock.at = at(7, 14);
  running.items();
  assert.equal(running.page().id, id);
  await running.open();
  const { id: next } = running.page();
  assert.notEqual(next, id);
  // Once per morning.
  await use();
  clock.at += HOUR;
  await arrive();
  await running.open();
  assert.equal(running.page().id, next);
});

test('nobody loses the page that they are reading at four in the morning', async (t) => {
  const { running, clock, arrive, use, id } = await withPage(t, { clock: { at: at(23) } });
  await use(0);
  clock.at = at(3, 14) + 50 * MINUTE;
  await running.call('POST /api/ai/visit', { id: running.shown()[1], opened: true, original: false, focus: true, readRatio: 0.5, seenRatio: 0.5, endReached: false });
  await arrive();
  clock.at = at(4, 14) + 5 * MINUTE;
  await running.open();
  assert.equal(running.page().id, id, 'a reload while reading');
  await running.open({ reason: 'return', from: id });
  assert.equal(running.page().id, id);
  clock.at += 30 * MINUTE;
  await running.open({ reason: 'return', from: id });
  assert.notEqual(running.page().id, id, 'after being away');
});

test('an item that stayed open all night is not being read in the morning', async (t) => {
  const { running, clock, arrive, use, id } = await withPage(t, { clock: { at: at(23) } });
  await use(0);
  clock.at = at(7, 14);
  await arrive();
  // The browser sends what it has when the page is loaded again.
  const report = { id: running.shown()[0], opened: true, original: false, focus: true, readRatio: 0.5, seenRatio: 0.5, endReached: false };
  await running.call('POST /api/ai/visit', { ...report, idle: 8 * 3600 - 60 });
  await running.open();
  assert.notEqual(running.page().id, id);
  for (const idle of [-1, 'x', NaN, 1e9]) await assert.rejects(running.call('POST /api/ai/visit', { ...report, idle }), { code: 'invalid_request' });
});

test('coming back to an open tab replaces the edition only when its time is up', async (t) => {
  const { running, clock, arrive, id } = await withPage(t, { clock: { at: at(20) } });
  clock.at = at(22);
  await arrive();
  const back = (from) => running.open({ reason: 'return', from });
  assert.equal((await back(id)).id, id);
  assert.equal(running.page().id, id, 'also an untouched one');
  clock.at = at(23);
  await running.call('POST /api/ai/front-page', { reason: 'new', from: id });
  const { id: second } = running.page();
  assert.equal((await back(id)).id, id, 'another browser went on, and this tab keeps its own page');
  clock.at = at(8, 14);
  assert.equal((await back(second)).id, second, 'nothing new came, so there is nothing to change');
  assert.equal((await back(id)).id, second, 'the old tab gets the page that there is');
});

test('the morning is that of the browser, and an unknown place is that of the server', async (t) => {
  // 13 December: in Auckland it is thirteen hours later than in London.
  const start = Date.UTC(2026, 11, 13, 12);
  for (const [timeZone, isNew] of [['Pacific/Auckland', true], ['Europe/London', false], ['America/Los_Angeles', false]]) {
    const { running, clock, arrive, use, id } = await withPage(t, { clock: { at: start } });
    await use();
    clock.at = start + 3.5 * HOUR;
    await arrive();
    await running.open({ timeZone });
    assert.equal(running.page().id !== id, isNew, timeZone);
  }
  const { running } = await withPage(t);
  for (const timeZone of [5, {}, 'x'.repeat(101)]) await assert.rejects(running.open({ timeZone }), { code: 'invalid_request' });
  assert.equal((await running.open({ timeZone: 'Mars/Olympus' })).ok, true);
  for (const name of ['Mars/Olympus', '', null, 3, '../../etc', 'x'.repeat(65)]) assert.equal(readTimeZone(name), undefined);
  assert.equal(readTimeZone('Europe/Amsterdam'), 'Europe/Amsterdam');
});

test('the day starts at four by the clock, also in the nights when the clocks change', () => {
  const day = (iso, zone = 'Europe/Amsterdam') => dayOf(Date.parse(iso), zone);
  // Back: 02:00 to 03:00 comes twice.
  assert.deepEqual(['2026-10-24T21:00Z', '2026-10-25T00:30Z', '2026-10-25T01:30Z', '2026-10-25T02:59Z', '2026-10-25T03:00Z'].map((iso) => day(iso)), ['2026-10-24', '2026-10-24', '2026-10-24', '2026-10-24', '2026-10-25']);
  // Forward: 02:00 to 03:00 does not exist.
  assert.deepEqual(['2026-03-28T22:00Z', '2026-03-29T01:59Z', '2026-03-29T02:00Z'].map((iso) => day(iso)), ['2026-03-28', '2026-03-28', '2026-03-29']);
  assert.equal(day('2027-01-01T02:00Z'), '2026-12-31');
  assert.equal(day('2026-12-13T12:00Z', 'Pacific/Kiritimati'), '2026-12-13');
});

test('a used edition outlives a restart of the server', async (t) => {
  const { running, start, clock, arrive, use, id } = await withPage(t);
  await use();
  await running.stop();
  clock.at += 2 * HOUR;
  const again = await start();
  await arrive();
  await again.open();
  assert.equal(again.page().id, id);
});

test('an AI that has read everything offers its order, and changes a used edition only on request', async (t) => {
  const score = (title) => (title.startsWith('ember') ? 95 : 40);
  const { running, use, model, id, clock } = await withPage(t, { ai: { type: 'cli', cli: 'claude', model: 'default' }, score, feeds: ['Alpha', 'Beta'].map((name) => feedNamed(name)) });
  model.isOn = false;
  const before = running.shown();
  await use(0);
  model.isOn = true;
  await until(() => running.status().state === 'ready' && running.page().hasSorted, 'the AI');
  assert.deepEqual(running.shown(), before);
  clock.at += HOUR;
  await running.open();
  assert.equal(running.page().id, id);
});

// ---- Where a change comes from -------------------------------------------------------------------

test('less of something: at once from the person and from Ask, and for the next edition from another agent', async (t) => {
  for (const by of ['person', 'ask', 'agent']) {
    const { running, setTopics, store, arrive, clock, id } = await withPage(t);
    const before = running.shown();
    const [first] = before;
    const word = store.getItem(first).title.split(' ')[1];
    setTopics({ less: [word] }, by);
    assert.equal(running.shown().includes(first), by === 'agent', by);
    assert.equal(running.page().id, id);
    assert.equal(running.shown().length, by === 'agent' ? 10 : 9);
    if (by !== 'agent') {
      setTopics({ less: [] }, by);
      assert.deepEqual(running.shown(), before, 'undo');
      continue;
    }
    clock.at += HOUR;
    await arrive();
    await running.call('POST /api/ai/front-page', { reason: 'new', from: id });
    assert.ok(!running.shown().includes(first));
  }
});

test('done and pinned by another agent stay as they were on the open edition, and Ask shows at once', async (t) => {
  const { running, store, arrive, clock, id } = await withPage(t);
  const [a, b, c] = running.shown();
  const view = (itemId) => running.items().find((item) => item.id === itemId);
  await store.applyChanges({ changes: [{ id: a, status: 'done' }, { id: b, pinned: true }] }, { by: 'agent' });
  await store.applyChanges({ changes: [{ id: c, status: 'done' }] }, { by: 'ask' });
  assert.deepEqual([view(a).status, view(a).pageView, view(a).pageKeeps], ['done', { status: 'active' }, true]);
  assert.deepEqual([view(b).pinned, view(b).pageView], [true, { pinned: false }]);
  assert.equal(view(c).pageView, undefined);
  // The person has the last word.
  await store.applyChanges({ changes: [{ id: a, status: 'active' }] });
  assert.equal(view(a).pageView, undefined);
  // Neither of the two teaches anything.
  assert.deepEqual(await running.learnt(), {});
  await running.call('POST /api/ai/settings', { dailyItems: 60 });
  assert.deepEqual(store.readRecords('ai_signals'), {});
  clock.at += HOUR;
  await arrive();
  await running.call('POST /api/ai/front-page', { reason: 'new', from: id });
  assert.equal(view(b).pageView, undefined);
  assert.ok(!running.shown().includes(b), 'now it is pinned');
});

test('more of something through Ask brings a page that takes the place of the open one', async (t) => {
  const { running, setTopics, id, publish, feeds } = await withPage(t);
  await publish(feeds[0], [post(feeds[0], 12, 40)]);
  setTopics({ interests: ['orchid'] }, 'agent');
  assert.equal(running.page().id, id);
  setTopics({ interests: ['orchid', 'amber'] }, 'ask');
  assert.notEqual(running.page().id, id);
  assert.deepEqual(running.page().replaces, [id]);
  for (const by of ['agent']) await assert.rejects(running.call('POST /api/ai/front-page', { reason: 'new' }, by), { code: 'not_allowed' });
});

/** A whole server with two feeds, an account and a page. */
async function openAll(t) {
  const { dataDir, openPage } = await launch(t, { pages: feedPages(), modules: [sources, createAiModule({ settleMs: 0 }), createLayoutModule({ waitMs: 60 })] });
  const page = await openPage();
  await page.refresh();
  await until(async () => {
    await page.store.syncServer();
    return page.state().frontPage?.preparing === false;
  });
  const shown = () => ['pinned', 'top', 'more'].flatMap((name) => page.state().page.groups[name]).map(({ title }) => title);
  return { openPage, page, shown, agent: connect(t, dataDir) };
}

test('a source that an agent removes keeps its place on the open page, and goes with the next one', async (t) => {
  const { page, agent, shown, openPage } = await openAll(t);
  const before = shown();
  assert.ok(before.some((title) => title.startsWith('Beta')));
  await agent.call('remove_sources', { ids: [BETA.url] });
  await page.store.syncServer();
  assert.deepEqual(shown(), before);
  assert.equal(page.state().items.find(({ title }) => title.startsWith('Beta')).sourceLabel, 'Beta Weekly', 'with its name');
  assert.ok(page.state().items.filter(({ sourceLabel }) => sourceLabel === 'Beta Weekly').length < 18, 'the rest is gone');
  const other = await openPage();
  assert.deepEqual(other.state().frontPage.top, page.state().frontPage.top, 'also in another browser');

  await page.ask('/api/layout/change', { interests: ['Alpha 17'] });
  await page.ask('/api/ai/front-page', { reason: 'topics' });
  const next = await openPage();
  assert.ok(next.state().page.left > 0 && !next.state().items.some(({ title }) => title.startsWith('Beta')));
});

test('a source that the person removes goes at once', async (t) => {
  const { page, shown } = await openAll(t);
  await page.ask('/api/sources/remove', { id: BETA.url });
  await page.store.syncServer();
  assert.ok(shown().length && !shown().some((title) => title.startsWith('Beta')));
});

test('an account that an agent removes: its items leave for good with the next edition, or stay when it is followed again', async (t) => {
  for (const isBack of [false, true]) {
    const { store, start, clock, publish, feeds } = await setUp(t, { feeds: [feedNamed('Alpha')] });
    await publish(feeds[0], [post(feeds[0], 1)]);
    const social = 'social:bluesky:did:plc:abc';
    await store.upsertItems(social, [1, 2].map((n) => ({ externalId: `p${n}`, kind: 'social', sourceLabel: 'Ada', title: `Post ${n}`, body: `Words of their own ${n}`, publishedAt: T0 - n })));
    const followed = isBack ? [social] : [];
    const running = await start({ getFollowed: async () => followed });
    const before = running.shown();
    assert.equal(before.length, 3);
    store.events.emit('source-leaving', { id: social, title: 'Ada', by: 'agent' });
    await store.removeSource(social);
    assert.deepEqual(running.shown(), before);
    assert.equal(running.items().length, 3);
    const { id } = running.page();
    clock.at += HOUR;
    await publish(feeds[0], [post(feeds[0], 3, -1)]);
    await running.call('POST /api/ai/front-page', { reason: 'new', from: id });
    await until(() => running.items().length === (isBack ? 4 : 2), 'the items of the account');
  }
});

test('the server tells the three origins apart by their access, never by what they say', async (t) => {
  const seen = [];
  const { store, feeds, dataDir } = await setUp(t);
  const probe = { id: 'probe', start: async () => ({ routes: [{ method: 'POST', path: '/api/probe/who', door: 'none', handle: async ({ by, body }) => { seen.push([by, body.by]); return { body: {} }; } }] }) };
  const modules = await startModules([probe], { dataDir, store, doors: openDoors(store), now: Date.now, readConfig: async () => ({}), getFeeds: async () => feeds, fetchFn: async () => {}, onWarning: assert.fail });
  const register = await openAgentRegister({ dataDir });
  const key = 'k'.repeat(43);
  await register.introduce({ key, program: 'Codex', place: '~/.codex' });
  await register.approve(register.identify(key).id);
  const live = createLiveServer({ store, refresher: { isRefreshing: () => false, refresh: async () => {} }, getFeeds: async () => feeds, modules, agents: register });
  const port = await live.listen(0);
  t.after(() => live.close());
  const origin = `http://127.0.0.1:${port}`;
  const ask = (path, headers, body = {}) => fetch(origin + path, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const { token: person } = await (await ask(SERVER_API.session, { [SERVER_API.launchHeader]: new URL(live.launchUrl()).hash.slice(5) })).json();
  const { token: agent } = await (await fetch(`${origin}/api/control/session`, { method: 'POST', headers: { 'X-Counterphase-Control': live.controlToken } })).json();
  for (const token of [person, agent, live.askToken]) await ask('/api/probe/who', { [SERVER_API.tokenHeader]: token, [AGENT_HEADER]: key }, { by: 'person' });
  assert.deepEqual(seen, [['person', 'person'], ['agent', 'person'], ['ask', 'person']]);
  assert.equal((await ask('/api/browser/remember', { [SERVER_API.tokenHeader]: live.askToken })).ok, false);
});

test('changes to the page through Ask are named so, can be undone, and another agent cannot undo them', async (t) => {
  const emitted = [];
  const ctx = { now: () => T0 + DAY, store: { events: { emit: (_name, detail) => emitted.push(detail.by), on() {} }, touch() {}, recordChange() {}, choices: { modules: () => [] } }, settings: { read: async () => null, write: async () => {} }, request: async () => ({ sources: [] }) };
  const { routes, status } = await createLayoutModule().start(ctx);
  const call = (name, body, by) => routes.find(({ path }) => path === `/api/layout/${name}`).handle({ body, by });
  await call('agent/topics', { less: ['tennis'] }, 'ask');
  assert.deepEqual([status().versions[0].by, status().less], ['ask', ['tennis']]);
  await assert.rejects(call('agent/undo', {}, 'agent'), { code: 'conflict' });
  await call('agent/topics', { less: ['golf'] }, 'agent');
  await call('agent/undo', {}, 'ask');
  await call('undo', { id: status().versions[0].id }, 'person');
  assert.deepEqual(status().less, []);
  assert.deepEqual(emitted, [undefined, 'ask', 'agent', 'ask', 'person']);
});
