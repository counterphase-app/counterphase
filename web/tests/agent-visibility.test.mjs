/**
 * What a connected agent can see: the questions a person asks their agent, each answered over MCP on an invented profile.
 * What is private is in none of the answers, and neither is what the person starred.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { NOT_APPROVED } from '../server/agents/current.mjs';
import { ownKey } from '../server/agents/own-key.mjs';
import { whoIsThis } from '../server/agents/programs.mjs';
import { AGENT_HEADER } from '../server/live-server.mjs';
import { createServerClient } from '../server/mcp/client.mjs';
import { filterItems, isoDay, sortItems } from '../server/mcp/item-view.mjs';
import { createLocalClient } from '../server/mcp/local-client.mjs';
import { createTools } from '../server/mcp/tools.mjs';
import { MODULES } from '../server/modules/index.mjs';
import { createPhoneModule } from '../server/modules/phone/index.mjs';
import { createSessionsModule } from '../server/modules/sessions/index.mjs';
import { createUpdatesModule } from '../server/modules/updates/index.mjs';
import { openProfile, SECRET } from './agent-visibility-fixture.mjs';
import { KNOWN_ROUTES, KNOWN_TOOLS } from './server-guard-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';
import { connect } from './server-tell-agent-helpers.mjs';

const OFFSET_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;
const titles = (items) => items.map(({ title }) => title);

/** The routes that answer before approval: the guided setup, which ends with the approval. They say nothing about the person. */
const SETUP_ROUTES = ['GET /api/start/agent-state', 'POST /api/start/agent-prepare', 'POST /api/start/suggested'];
/** These have a key of their own, so the key of the local door opens neither. See remote-mcp.test.mjs and server-agent-events.test.mjs. */
const OWN_KEY = ['POST /api/remote-mcp', 'POST /api/agent-events'];

test('before the person approves it, an agent reads nothing and changes nothing', { timeout: 60_000 }, async (t) => {
  // Also the features that the shipped edition leaves out, so that no route is missing.
  const empty = await tempDir(t);
  const more = [
    ...MODULES.filter(({ id }) => ['journal', 'projects', 'progress'].includes(id)), createSessionsModule({ claudeDir: empty, codexDir: empty, t3Dir: empty }),
    createPhoneModule({ addresses: () => [] }), createUpdatesModule({ currentVersion: '0.4.1', autoStart: false }),
  ];
  const app = await openProfile(t, { more });
  const agent = connect(t, app.dataDir, { clientName: 'claude-code', isApproved: false });
  const ids = [app.ids.ferry, app.ids.key];
  const tools = createTools({ client: /** @type {any} */ ({}) }).map(({ definition }) => definition.name);
  const eachTool = async (look) => {
    for (const name of tools) {
      const { requests = () => [{}] } = KNOWN_TOOLS[name];
      for (const args of requests(ids)) look(name, await agent.call(name, args));
    }
  };
  const theirs = async () => {
    const { items, modules } = (await app.person('/api/items')).body;
    return { items: items.map(({ id, status, saved, pinned, read, userNote }) => ({ id, status, saved, pinned, read, userNote })), seq: modules.layout.seq, suggestions: modules.layout.suggestions, rules: modules.rules, reminders: (await app.person('/api/reminders/list')).body };
  };
  const listed = async () => (await app.person('/api/items')).body.modules.agents.list;
  const before = await theirs();

  await t.test('every tool says only that the person has not approved it', async () => {
    assert.ok(tools.length > 40, `${tools.length} tools`);
    await eachTool((name, { isError, text }) => assert.deepEqual([name, isError, text], [name, true, NOT_APPROVED]));
  });

  await t.test('so does every route, for an agent that waits and for one without a name', async () => {
    const key = await ownKey({ dataDir: app.dataDir, who: whoIsThis({ clientName: 'claude-code', env: {} }) });
    assert.deepEqual((await listed()).map(({ state }) => state), ['waiting']);
    for (const headers of [{ [AGENT_HEADER]: key }, {}]) {
      for (const [name, { requests = () => [{}] }] of Object.entries(KNOWN_ROUTES)) {
        const [method, pathname] = name.split(' ');
        for (const request of requests(ids).slice(0, 3)) {
          const { status, body, text } = method === 'GET' ? await app.nameless(`${pathname}?${new URLSearchParams(request)}`, undefined, headers) : await app.nameless(pathname, request, headers);
          if (OWN_KEY.includes(name)) assert.ok(status >= 400 && text.length < 200, `${name} ${status} ${text}`);
          else if (SETUP_ROUTES.includes(name)) {
            assert.doesNotMatch(text, new RegExp(`${SECRET}|ferry|key|Quay|Home|Marlow|"(?:waiting|sorting|count)`, 'i'), name);
          } else assert.deepEqual([name, status, body], [name, 409, { ok: false, code: 'agent_not_approved', message: NOT_APPROVED }]);
        }
      }
    }
  });

  await t.test('nothing changed, and Counterphase’s own AI worked all the time', async () => {
    assert.deepEqual(await theirs(), before);
    assert.ok(app.edition.paragraphs.length, 'the Brief was written');
    assert.ok((await createLocalClient(app.inside).readFeed()).items.length, 'Ask reads through its own door');
  });

  await t.test('after approval it reads. Muted it still reads, and sends and changes no more. Removed it gets nothing', async () => {
    const [{ id }] = await listed();
    const open = async () => (await agent.call('open_item', { id: app.ids.ferry })).isError;
    await app.must('/api/agents/approve', { id });
    assert.equal(await open(), false);
    await app.must('/api/agents/mute', { id, isMuted: true });
    assert.equal(await open(), false);
    for (const [name, args] of [['send_message', { id: 'a', kind: 'alert', title: 'Hello' }], ['get_replies'], ['list_work'], ['change_page', { theme: 'paper' }], ['suggest_rule', { rule: 'Show me less about rowing' }]]) {
      const answer = await agent.call(name, args);
      assert.deepEqual([name, answer.isError], [name, true]);
      assert.match(answer.text, /muted/, name);
    }
    await app.must('/api/agents/remove', { id });
    await eachTool((name, { isError, text }) => {
      assert.equal(isError, true, name);
      assert.match(text, /^The person removed this agent/, name);
    });
  });
});

test('a connected agent can answer what the person asks about their own Counterphase', { timeout: 60_000 }, async (t) => {
  const app = await openProfile(t);
  const agent = connect(t, app.dataDir, { clientName: 'claude-code', isApproved: false });
  const said = [];
  const call = async (name, args) => {
    const answer = await agent.call(name, args);
    said.push(`${name} ${answer.text}`);
    return answer;
  };
  assert.equal((await call('feed_overview')).text, NOT_APPROVED);
  const [one] = (await app.person('/api/items')).body.modules.agents.list;
  await app.must('/api/agents/approve', { id: one.id });
  const ask = async (name, args) => {
    const answer = await call(name, args);
    assert.equal(answer.isError, false, `${name}: ${answer.text}`);
    return answer.data;
  };

  await t.test('the last items from an author and from a source', async () => {
    const { items } = await ask('list_items', { author: 'rosa bell', sort: 'newest' });
    assert.deepEqual(titles(items), ['Night buses return', 'Snow on the pass', 'A longer pier', 'The oldest lamp', 'Winter swimming']);
    for (const { published, link } of items) assert.ok(OFFSET_TIME.test(published) && link.startsWith('https://'), published);
    assert.deepEqual(titles((await ask('list_items', { author: 'Rosa', since: isoDay(Date.now() - 86_400_000 * 9), sort: 'newest', limit: 2, offset: 1 })).items), ['Snow on the pass', 'A longer pier']);
    assert.deepEqual(titles((await ask('list_items', { source: 'tideline', sort: 'newest' })).items), ['Electric harbour ferry chargers arrive without training', 'A kelp harvest']);
  });

  await t.test('what is trending', async () => {
    const { topics } = await ask('list_trending');
    assert.ok(['Quay Courier', 'Tideline', 'Northern Dispatch'].every((source) => topics[0].sources.includes(source)));
    assert.ok(topics[0].items.every(({ id, published, link }) => id && published && link));
  });

  await t.test('what is in the Brief, without what the person starred', async () => {
    assert.ok(app.edition.paragraphs.some(({ section }) => section === 'favourites'), 'the person has that part');
    const brief = await ask('read_brief');
    assert.ok(brief.edition.some(({ part, text, items }) => part === 'Mail' && text && items[0] === app.ids.key));
    assert.ok(!JSON.stringify(brief.edition).includes('Three stages'));
    assert.match(said.at(-1), /part about favourites is left out/);
    assert.deepEqual(titles(brief.waitingForYou.items), ['Boat house key', 'Rota for January']);
    assert.deepEqual(titles(brief.today.items), ['Dinner with Noor']);
    assert.equal(brief.social.length, 2);
    assert.deepEqual([brief.reminders.total, titles(brief.reminders.items)], [1, ['Call the harbour office']], 'due and overdue only, and none about a private item');
    assert.ok(brief.worthOpening.length && Array.isArray(brief.listenAndWatch));
  });

  await t.test('mail that waits, and what someone said', async () => {
    const { items } = await ask('list_items', { kind: 'mail', waiting: true });
    assert.deepEqual(titles(items), ['Boat house key', 'Rota for January']);
    assert.ok(items.every(({ box, answered, asks, answerBy }) => box === 'inbox' && answered === false && asks && OFFSET_TIME.test(answerBy)));
    assert.deepEqual(titles((await ask('search_items', { query: 'key', author: 'ines' })).items), ['Boat house key']);
    assert.match((await ask('open_item', { id: app.ids.key })).text, /Saturday morning/);
    assert.ok(!JSON.stringify(await ask('open_item', { id: app.ids.code })).includes('482913'));
  });

  await t.test('the calendar and reminders', async () => {
    const { items } = await ask('list_items', { kind: 'event', since: 'today', until: 'tomorrow' });
    assert.deepEqual(titles(items), ['Dinner with Noor', 'Dentist']);
    assert.ok(OFFSET_TIME.test(items[0].starts) && OFFSET_TIME.test(items[0].ends));
    assert.equal(items[0].place, 'Pier 4');
    const { reminders } = await ask('list_reminders', { due: true });
    assert.deepEqual(reminders.map(({ title, dueDay, isOverdue }) => [title, dueDay, isOverdue]), [['Call the harbour office', isoDay(Date.now() - 86_400_000), true]]);
    assert.deepEqual(titles((await ask('list_reminders', { due: false })).reminders), ['Renew the boat licence']);
  });

  await t.test('parcels on the way, only from open mail', async () => {
    const { parcels } = await ask('list_parcels');
    assert.deepEqual(parcels.map(({ carrier, order }) => [carrier, order]), [['DPD', 'HG-20417'], ['Royal Mail', 'CB-48213']]);
    assert.ok(parcels.every(({ expected, trackingNumber, mails }) => expected === isoDay(Date.now() + 86_400_000) && trackingNumber && mails.length === 1));
    assert.doesNotMatch(said.at(-1), /15509999999999|15508888888888/);
  });

  await t.test('saved, pinned and noted, podcasts and videos, and posts', async () => {
    assert.deepEqual(titles((await ask('list_items', { saved: true })).items), ['A longer pier']);
    assert.deepEqual(titles((await ask('list_items', { pinned: true })).items), ['The oldest lamp']);
    const noted = (await ask('list_items', { hasNote: true, sort: 'newest' })).items;
    assert.deepEqual(titles(noted).sort(), ['Ferry idea', 'The oldest lamp']);
    assert.ok(noted.every(({ noteChanged }) => OFFSET_TIME.test(noteChanged)));
    assert.equal((await ask('open_item', { id: app.ids.lamp })).personsNote, 'Show this to Noor.');
    assert.equal((await ask('list_items', { kind: 'podcast', sort: 'newest' })).items[0].title, 'Harbour hour 1: how a lock works');
    const playing = (await ask('list_in_progress')).items;
    assert.deepEqual(playing.map(({ kind, positionSec, percentDone }) => [kind, positionSec, percentDone]).sort(), [['podcast', 600, 25], ['video', 540, 50]]);
    const [post] = (await ask('list_items', { network: 'bluesky' })).items;
    assert.deepEqual([post.network, post.handle], ['Bluesky', '@tom@pier.example']);
  });

  await t.test('a word in everything, the sources, interests, settings and a whole text', async () => {
    assert.match((await call('search_items', { query: 'harbour office' })).text, /Ferry idea[\s\S]*Reminders that match: 1[\s\S]*Call the harbour office/);
    const sources = await ask('list_sources');
    assert.ok(sources.sources.some(({ source }) => source === 'Quay Courier'));
    assert.doesNotMatch(JSON.stringify(sources), /favourit|starred/i);
    for (const name of ['list_rules', 'page_settings', 'list_settings', 'list_tasks']) assert.equal((await call(name)).isError, false, name);
    const first = await call('open_item', { id: app.ids.ferry });
    assert.match(first.text, /"from": 20000/);
    assert.equal(first.data.textFrom, 'source');
    assert.ok((await ask('open_item', { id: app.ids.ferry, from: 20_000 })).text.length > 10_000);
  });

  await t.test('what is wrong is said, and nothing outside the table can be done', async () => {
    assert.match((await call('list_items', { since: '2026-02-31' })).text, /"since" must be today/);
    assert.match(JSON.stringify(await agent.request('tools/call', { name: 'add_reminder', arguments: { title: 'x' } })), /-32602|unknown/i);
    assert.equal((await call('update_items', { ids: [app.ids.theatres], action: 'save' })).isError, false);
    for (const [path, body] of [['/api/reminders/add', { title: 'x' }], ['/api/mail/asked', { ids: [app.ids.key], to: 'archive' }]]) assert.ok((await app.agent(path, body)).status >= 400, path);
  });

  await t.test('private things are in no answer, also by id, by word and after they become private', async () => {
    for (const id of [app.ids.results, app.ids.hiddenReport, app.ids.visit, app.ids.budget, 'note-local-2']) assert.equal((await call('open_item', { id })).isError, true);
    const empty = await agent.call('search_items', { query: SECRET, status: 'any' });
    assert.match(empty.text, /0 match in total/);
    for (const filter of [{ author: SECRET }, { kind: 'mail', source: 'Work' }]) assert.match((await agent.call('list_items', { ...filter, status: 'any' })).text, /0 match in total/);
    const parcel = (await ask('list_parcels')).parcels[0].mails[0];
    for (const id of [app.ids.key, parcel]) await app.must('/api/choices/private', { id, private: true });
    const brief = await ask('read_brief');
    assert.ok(!brief.edition.some(({ part }) => part === 'Mail'));
    assert.deepEqual([brief.waitingForYou.total, titles(brief.waitingForYou.items)], [1, ['Rota for January']]);
    assert.deepEqual((await ask('list_parcels')).parcels.map(({ carrier }) => carrier), ['Royal Mail']);
    for (const text of said) assert.ok(!text.toLowerCase().includes(SECRET), text.slice(0, 300));
  });
});

test('an all-day event covers its whole day, and a filter or a sort keeps what it cannot date in its place', () => {
  const day = new Date(2026, 11, 18).getTime();
  const event = { id: 'e', kind: 'event', status: 'active', sourceLabel: 'C', extra: { startsAt: day, endsAt: day + 86_400_000, allDay: true } };
  const undated = { id: 'n', kind: 'note', status: 'active', sourceLabel: 'Notes' };
  const list = (since, until) => filterItems([event, undated], { status: 'active', since, until }).map(({ id }) => id);
  assert.deepEqual(list('2026-12-18', '2026-12-18'), ['e']);
  assert.deepEqual(list('2026-12-19', undefined), []);
  assert.deepEqual(sortItems([undated, event], { sort: 'soonest' }).map(({ id }) => id), ['e', 'n']);
});

test('the whole stored article is read when there is one, and both clients can read the same', async () => {
  const item = { id: 'a', kind: 'reading', title: 'A', body: 'Short.', gist: 'In short.', summaryBy: 'Model', sourceLabel: 'S', status: 'active' };
  const client = { readFeed: async () => ({ items: [item] }), readStoredText: async () => ({ text: 'The whole article, much longer.' }) };
  const open = createTools({ client: /** @type {any} */ (client) }).find(({ definition }) => definition.name === 'open_item');
  const answer = (await open.run({ id: 'a' })).join('\n');
  assert.match(answer, /whole article[\s\S]*The whole article, much longer/);
  assert.match(answer, /"summaryBy": "AI"/);
  const local = createLocalClient(/** @type {any} */ ({ doors: { agents: {} } }));
  const missing = Object.keys(createServerClient({ dataDir: '/none', startCommand: '' })).filter((name) => /^(?:list|read|find)/.test(name) && !(name in local));
  assert.deepEqual(missing, []);
});

test('a task can be proposed over the remote address too, as an agent', async () => {
  const asked = [];
  const client = createLocalClient(/** @type {any} */ ({ doors: { agents: {} }, request: async (...args) => { asked.push(args); return { body: {} }; } }));
  await createTools({ client }).find(({ definition }) => definition.name === 'propose_task').run({ title: 'Buy invented stamps' });
  assert.deepEqual(asked, [['POST', '/api/task-apps/propose', { title: 'Buy invented stamps' }, 'agent']]);
});
