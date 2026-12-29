/** Three ways to items: the person's, the agents' and the phone's. What a door does not show is not there. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { guardRoute } from '../server/door.mjs';
import { checkDoors } from '../server/mcp/tools.mjs';
import layout from '../server/modules/layout/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { connectPhone } from './phone-link/node-phone.mjs';
import { LOOPBACK, openRealServer } from './phone-link/real-server.mjs';
import { HOME, mail } from './server-choices-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { rss, tempDir } from './server-sources-helpers.mjs';
import { connect } from './server-tell-agent-helpers.mjs';

const T0 = Date.now() - 3_600_000;
const FEED = { url: 'https://site.example/feed', title: 'Site' };
const CAST = { url: 'https://cast.example/feed', title: 'Cast', module: 'podcasts' };
const entry = (id, minutes) => `<guid>${id}</guid><title>Article ${id}</title><link>https://site.example/${id}</link><description>About ${id}</description><pubDate>${new Date(T0 - minutes * 60_000).toUTCString()}</pubDate>`;
const PAGES = () => ({ [FEED.url]: rss('Site', entry('a', 1), entry('b', 2)), [CAST.url]: rss('Cast', `${entry('c', 3)}<enclosure url="https://cast.example/c.mp3" type="audio/mpeg"/>`) });
const letters = (account, ...entries) => async (store) => store.upsertItems(`mail:${account.id}`, entries.map((one) => ({ ...one, publishedAt: T0 })));
const note = (n, more = {}) => ({ id: `note-local-${n}`, title: `Note ${n}`, body: 'Text', status: 'active', ...more });

test('the person sees everything, an agent nothing private, and nothing tells it that there is more', async (t) => {
  const app = await openReaders(t, { feeds: [FEED], pages: PAGES(), modules: [sources, layout] });
  await app.refresh();
  const before = (await app.agent(SERVER_API.items)).text;
  await letters(HOME, mail('one'), mail('two', { sender: 'bo@two.example' }))(app.store);
  await app.doors.person.applyChanges({ notes: [note(1, { basedOn: [await app.idOf('Letter one')] })] }, { by: 'person' });
  assert.deepEqual(await app.titles(app.person), ['Article a', 'Article b', 'Letter one', 'Letter two', 'Note 1']);
  assert.deepEqual(await app.titles(app.agent), ['Article a', 'Article b']);
  assert.equal((await app.agent(SERVER_API.items)).text, before, 'the same answer to the letter, the revision included');

  await app.person('/api/choices/account', { account: HOME.id, ai: 'agent' });
  assert.deepEqual(await app.titles(app.agent), ['Article a', 'Article b', 'Letter one', 'Letter two', 'Note 1']);
  const marked = await app.person('/api/choices/private', { id: await app.idOf('Letter one'), private: true });
  assert.match(marked.body.message, /can’t be taken back/);
  const taken = await app.person('/api/choices/private', { id: await app.idOf('Letter two'), private: false });
  assert.ok(!('message' in taken.body), 'nothing became private');
  assert.deepEqual(await app.titles(app.agent), ['Article a', 'Article b', 'Letter two'], 'the note goes with the mail it was made from');
  assert.deepEqual(app.doors.agents.search('letter').length, 1);
  assert.deepEqual(app.doors.person.search('letter').length, 2);
});

test('a private item answers an agent exactly like one that never existed', async (t) => {
  const app = await openReaders(t, { feeds: [FEED], pages: PAGES(), modules: [sources, layout], seed: letters(HOME, mail('one')) });
  await app.refresh();
  const [id, open] = [await app.idOf('Letter one'), await app.idOf('Article a')];
  const unknown = `src-${'0'.repeat(24)}`;
  const same = async (pathname, bodyFor) => {
    const answers = [];
    for (const one of [id, unknown]) {
      const { status, text } = await app.agent(pathname, bodyFor(one));
      assert.notEqual(status, 500, text);
      answers.push(text.replaceAll(one, 'ID'));
    }
    assert.equal(answers[0], answers[1], pathname);
    return answers[0];
  };
  await same(SERVER_API.state, (one) => ({ changes: [{ id: one, saved: true }, { id: open, read: true }] }));
  await same(SERVER_API.state, (one) => ({ notes: [note(2, { basedOn: [one] })] }));
  assert.equal(app.store.hasItem('note-local-2'), false, 'nobody can find out by a note whether an item is there');
  await same('/api/choices/private', (one) => ({ id: one, private: true }));
  await same('/api/choices/private', (one) => ({ id: one, private: false }));
  assert.equal(app.doors.person.getItem(id).state.saved, false);

  const agent = connect(t, app.dataDir);
  for (const [name, args] of [['open_item', { id }], ['update_items', { ids: [id, open], action: 'done' }], ['add_to_item_note', { id, text: 'x' }], ['create_note', { title: 'x', text: 'x', based_on: [id] }]]) {
    const [hidden, missing] = [await agent.call(name, args), await agent.call(name, JSON.parse(JSON.stringify(args).replaceAll(id, unknown)))];
    assert.equal(hidden.isError, true, name);
    assert.equal(hidden.text.replaceAll(id, 'ID'), missing.text.replaceAll(unknown, 'ID'), name);
  }
});

test('a command over several items leaves the private ones alone, and only the person sees how many', async (t) => {
  const app = await openReaders(t, { feeds: [FEED], pages: PAGES(), seed: letters(HOME, mail('one'), mail('two')) });
  await app.refresh();
  const ids = await Promise.all(['Letter one', 'Letter two', 'Article a'].map(app.idOf));
  const answer = await app.agent(SERVER_API.state, { changes: [...ids, `feed-${'0'.repeat(24)}`].map((id) => ({ id, status: 'done' })) });
  assert.deepEqual([answer.status, Object.keys(answer.body).sort(), answer.body.ignored.length], [200, ['ignored', 'ok'], 3]);
  assert.deepEqual(ids.map((id) => app.doors.person.getItem(id).state.status), ['active', 'active', 'done']);
  assert.equal((await app.person(SERVER_API.items)).body.chosen.leftAlone.count, 2);
  assert.ok(!('leftAlone' in (await app.agent(SERVER_API.items)).body.chosen));
});

test('off means off: not on the page, not found, not fetched, and everything comes back', async (t) => {
  const app = await openReaders(t, { feeds: [FEED, CAST], pages: PAGES(), modules: [sources, layout], seed: letters(HOME, mail('one')) });
  await app.person('/api/choices/account', { account: HOME.id, ai: 'agent' });
  await app.refresh();
  const all = ['Article a', 'Article b', 'Article c', 'Letter one'];
  assert.deepEqual(await app.titles(app.person), all);
  const cast = await app.idOf('Article c');
  await app.person(SERVER_API.state, { changes: [{ id: cast, saved: true }] });

  await app.switchOff('podcasts', 'mail', 'notes');
  for (const ask of [app.person, app.agent]) {
    const { text, body } = await ask(SERVER_API.items);
    assert.deepEqual(body.items.map(({ title }) => title).sort(), ['Article a', 'Article b']);
    assert.ok(!/cast\.example|Letter one/.test(text), 'also not as a checked source');
  }
  assert.deepEqual([app.doors.person.search('article c'), app.doors.person.getItem(cast), app.doors.phone(true).getItem(cast)], [[], null, null]);
  assert.equal((await app.person(SERVER_API.state, { notes: [note(1)] })).status, 409);
  // The person still finds the feed in the list of sources, to switch it on or remove it. An agent does not.
  assert.equal((await app.person('/api/sources/list')).body.sources.find(({ id }) => id === CAST.url).off, true);
  assert.ok(!(await app.agent('/api/sources/list')).text.includes(CAST.url));

  await app.switchOff();
  assert.deepEqual(await app.titles(app.person), all);
  assert.equal(app.doors.person.getItem(cast).state.saved, true);
});

test('a feed of a module that is off is not fetched, and is as soon as it is on', async (t) => {
  const app = await openReaders(t, { feeds: [FEED, CAST], pages: PAGES(), modules: [sources, layout] });
  const fetched = () => [FEED, CAST].map((feed) => app.internet.requests.filter(({ url }) => url === feed.url).length);
  await app.switchOff('podcasts');
  await app.refresh();
  assert.deepEqual(fetched(), [1, 0]);
  await app.switchOff();
  await app.refresh();
  assert.equal(fetched()[1], 1);
  assert.ok((await app.titles(app.person)).includes('Article c'));
});

test('a phone gets private items only when it says that it knows the mark', async (t) => {
  const dataDir = await tempDir(t);
  const article = (n) => ({ externalId: `x${n}`, kind: 'reading', sourceLabel: 'Site', title: `Article ${n}`, publishedAt: T0 - n, body: 'Text' });
  let doors;
  const inside = { id: 'inside', start: async (ctx) => { doors = ctx.doors; await ctx.store.choose([['rule', 'sender:social:secret', { type: 'sender', value: 'social:secret', label: 'Secret', at: T0, by: 'person' }]]); await ctx.store.upsertItems('social:open', [article(1)]); await ctx.store.upsertItems('social:secret', [article(2)]); return {}; } };
  const server = await openRealServer({ dataDir, modules: [inside] });
  t.after(() => server.close());
  assert.deepEqual([false, true].map((knows) => doors.phone(knows).listItems([]).length), [1, 2]);
  await server.api('/api/phone/start', { address: LOOPBACK });
  const titles = async (phone) => (await phone.get('reading'))?.items.map(({ title, private: mark }) => `${title}${mark ? ' private' : ''}`).sort().join();
  const pair = async (deviceID, abilities) => {
    const phone = await connectPhone(await server.link(), { deviceID });
    t.after(() => phone.close());
    const first = await titles(phone);
    await phone.ask({ subscribe: {} });
    if (abilities) await phone.put('device', deviceID, { id: deviceID, name: deviceID, platform: 'ios', appVersion: '9', abilities });
    return { phone, first };
  };
  const { phone: modern } = await pair('modern', ['private']);
  await modern.until(async () => await titles(modern) === 'Article 1,Article 2 private');
  // One list goes to all phones. An older one takes the private item away from it, before it can read it.
  const { phone: older, first } = await pair('older');
  assert.ok(!String(first).includes('Article 2'), first);
  await older.until(async () => await titles(older) === 'Article 1');
});

test('a route or a tool that does not say which door it uses does not start', async (t) => {
  const route = { method: 'GET', path: '/api/extra/all', handle: async () => ({ body: {} }) };
  assert.throws(() => guardRoute(route, {}), /does not say which door/);
  const app = await openReaders(t, { modules: [{ id: 'extra', start: async () => ({ routes: [route] }) }] });
  assert.equal((await app.person('/api/extra/all')).status, 404);
  assert.deepEqual(app.warnings, ['The extra part of Counterphase could not start. Everything else keeps working.']);
  assert.throws(() => checkDoors([{ definition: { name: 'extra' }, run() {} }]), /extra does not say which door/);
});

test('a feature gets the store without the ways to items', async (t) => {
  const { store, doors } = await openReaders(t);
  for (const name of ['getItem', 'findByLink', 'listItems', 'search', 'applyChanges', 'noteLeftAlone']) assert.ok(!(name in store), name);
  assert.deepEqual(Object.keys(doors), ['person', 'agents', 'phone', 'of']);
});
