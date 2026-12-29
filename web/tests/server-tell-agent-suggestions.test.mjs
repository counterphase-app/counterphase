/** An agent suggests a source. Nothing is contacted before the person has seen the whole address and clicked Add. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createLayoutModule } from '../server/modules/layout/index.mjs';
import { MAX_PENDING, readAddress, SUGGESTION_AGE_MS } from '../server/modules/layout/suggestions.mjs';
import { renderAppHtml } from '../src/ui/render.js';
import { tempDir } from './server-sources-helpers.mjs';
import { ALPHA, BETA, connect, launch } from './server-tell-agent-helpers.mjs';
import { connectPhone } from './phone-link/node-phone.mjs';
import { inventedEntries, LOOPBACK, openRealServer } from './phone-link/real-server.mjs';

const waiting = (page) => page.state().server.layout.suggestions;
const shown = (page) => [...renderAppHtml(page.state()).matchAll(/<p class="suggestion-address[^>]*>([\s\S]*?)<\/p>/g)].map(([, text]) => text);

test('a suggestion contacts nothing until the click on Add, and can then be undone', async (t) => {
  const { dataDir, openPage, internet } = await launch(t);
  const page = await openPage();
  await page.refresh();
  const agent = connect(t, dataDir);
  const before = internet.requests.length;

  const answer = await agent.call('suggest_sources', { addresses: ['gamma.example'] });
  assert.equal(answer.isError, false);
  assert.match(answer.outside, /must confirm in the Counterphase page/);
  assert.match(answer.outside, /No address was contacted/);
  assert.deepEqual(answer.data, { waiting: ['https://gamma.example/'] });
  const change = await page.ask('/api/layout/wait?after=0');
  assert.equal(change.sources, false, 'an open page has no reason to fetch');
  await page.settled();
  assert.deepEqual(shown(page), ['https://gamma.example/']);
  assert.match(page.state().toast.message, /^Your agent: Suggested a source/);
  assert.equal(page.state().toast.undoAction, null);
  assert.equal((await agent.call('list_sources')).data.following.length, 2);
  assert.equal(internet.requests.length, before, 'zero requests');

  const [{ id }] = waiting(page);
  const clicks = await Promise.all([page.store.answerSuggestion(id, true), page.store.answerSuggestion(id, true)]);
  assert.deepEqual(clicks, [true, false], 'a double click adds it once');
  assert.ok(internet.requests.length > before);
  assert.ok(internet.requests.slice(before).some(({ url }) => url === 'https://gamma.example/'));
  assert.deepEqual(waiting(page), []);
  assert.equal((await agent.call('list_sources')).data.following.length, 3);
  assert.equal((await agent.call('undo_page_change')).isError, true, 'it is a change by the person');
  assert.equal(await page.store.undoCustomization(), true);
  assert.equal((await agent.call('list_sources')).data.following.length, 2);
});

test('when the site does not answer, the suggestion stays and can be tried again', async (t) => {
  const { dataDir, openPage } = await launch(t);
  const page = await openPage();
  await connect(t, dataDir).call('suggest_sources', { addresses: ['nothing.example'] });
  await page.store.syncServer();
  assert.equal(await page.store.answerSuggestion(waiting(page)[0].id, true), false);
  assert.equal(waiting(page).length, 1);
  assert.equal(page.state().suggestionBusy, null);
  assert.deepEqual(page.state().server.layout.versions, []);
});

test('a refused address is explained, not stored and never contacted', async (t) => {
  const { dataDir, internet, openPage } = await launch(t);
  const page = await openPage();
  const before = internet.requests.length;
  const agent = connect(t, dataDir);
  const refused = [
    'https://name:secret@site.example/feed', 'https://site.example/feed?api_key=0123456789abcdef0123456789abcdef', 'two words', 'file:///etc/passwd', 'javascript:alert(1)',
    'http://127.0.0.1/feed', 'http://[::1]/', 'http://2130706433/', '192.168.1.4', 'localhost:8000', 'printer.local', '@me@10.0.0.1', 'https://a.example/‮moc', ALPHA.url,
  ];
  for (const address of refused) {
    const { data, outside } = await agent.call('suggest_sources', { addresses: [address] }).then(async (answer) => {
      if (!answer.isError) return answer;
      throw new Error(answer.text);
    }).catch((err) => ({ data: { problems: [err.message], waiting: [] }, outside: 'Nothing was suggested' }));
    assert.equal(data.problems?.length, 1, address);
    assert.deepEqual(data.waiting, [], address);
    assert.match(outside, /Nothing was suggested/);
  }
  await page.store.syncServer();
  assert.deepEqual(waiting(page), []);
  assert.equal(internet.requests.length, before);
});

test('a hostile long address is shown in full, as text', async (t) => {
  const { dataDir, openPage, internet } = await launch(t);
  const page = await openPage();
  const before = internet.requests.length;
  const long = `https://xn--pple-43d.example/${'private-words-'.repeat(16)}?q="><img src=x onerror=1>&b=<script>`.replaceAll(' ', '+');
  await connect(t, dataDir).call('suggest_sources', { addresses: [long, 'https://аpple.example/é'] });
  await page.store.syncServer();
  const { href } = new URL(long);
  assert.deepEqual(waiting(page).map(({ address }) => address), [href, 'https://xn--pple-43d.example/%C3%A9']);
  assert.equal(shown(page)[0].replaceAll('&amp;', '&').replaceAll('&#39;', "'"), href, 'nothing is left out');
  const html = renderAppHtml(page.state());
  assert.doesNotMatch(html, /<img src=x|<img\+|<script/);
  assert.doesNotMatch(html, /href="[^"]*pple-43d/, 'it is not a link');
  assert.equal(internet.requests.length, before);
});

test('an address has one form', () => {
  assert.equal(readAddress(' Example.com '), 'https://example.com/');
  assert.equal(readAddress('name@Example.social'), '@name@example.social');
  assert.equal(readAddress('@name.example'), '@name.example');
  for (const address of ['https://a.example/é?x=ü#ö', '@name@bücher.example']) assert.equal(readAddress(readAddress(address)), readAddress(address));
  assert.throws(() => readAddress(`https://a.example/${'x'.repeat(300)}`), { code: 'invalid_request' });
});

/** A store without a menu to follow. */
const makeStore = () => ({ events: { emit() {}, on() {} }, touch() {}, choices: { modules: () => [] } });

test('five wait at most, each address once, “Not now” is respected, and they expire after seven days', async () => {
  let time = Date.now();
  let saved = null;
  const requests = [];
  const ctx = {
    now: () => time, store: makeStore(),
    settings: { read: async () => saved, write: async (value) => void (saved = structuredClone(value)) },
    request: async (method, route) => {
      requests.push(`${method} ${route}`);
      return { sources: [] };
    },
  };
  const start = async () => Object.fromEntries((await createLayoutModule().start(ctx)).routes.map((route) => [route.path.slice('/api/layout/'.length), (body) => route.handle({ body, query: new URLSearchParams() })]));
  let routes = await start();
  const list = async () => (await routes.state()).body.layout.suggestions;
  const suggest = async (...addresses) => (await routes['agent/suggest']({ addresses })).body.problems.map(({ problem }) => problem);

  assert.deepEqual(await suggest('one.example', 'https://ONE.example/', 'two.example', 'three.example', 'four.example'), ['That address is already suggested and waits for the person.']);
  assert.match((await suggest('five.example', 'six.example'))[0], /5 suggestions already wait/);
  assert.equal((await list()).length, MAX_PENDING);

  const before = await list();
  routes = await start();
  assert.deepEqual(await list(), before, 'they survive a restart');

  await routes['suggestions/decline']({ id: before[0].id });
  assert.equal((await list()).length, 4);
  await assert.rejects(routes['suggestions/add']({ id: before[0].id }), { code: 'conflict' });
  routes = await start();
  assert.match((await suggest('one.example'))[0], /Not now/);
  assert.deepEqual(await suggest('six.example'), []);

  time += SUGGESTION_AGE_MS - 1;
  assert.equal((await list()).length, 5);
  time += 1;
  assert.deepEqual(await list(), []);
  await assert.rejects(routes['suggestions/add']({ id: before[1].id }), { code: 'conflict' });
  assert.deepEqual(await suggest('one.example'), []);
  assert.equal(saved.suggestions.length, 1, 'expired ones are cleared');
  assert.deepEqual([...new Set(requests)], ['GET /api/sources/list'], 'only the local list was read');

  saved.suggestions.push({ id: 900, at: time, address: 'http://127.0.0.1/' }, { id: 901, at: time, address: 'javascript:alert(1)' }, null, { id: 'x' });
  routes = await start();
  assert.equal((await list()).length, 1, 'a damaged file adds nothing');
});

test('no tool and no route for agents accepts a suggestion', async (t) => {
  const { dataDir, openPage, internet } = await launch(t);
  const page = await openPage();
  const agent = connect(t, dataDir);
  await agent.call('suggest_sources', { addresses: ['gamma.example'] });
  await page.store.syncServer();
  const [{ id, address }] = waiting(page);
  const before = internet.requests.length;
  const { result } = await agent.request('tools/list', {});
  assert.deepEqual(result.tools.map(({ name }) => name).filter((name) => /add_source|accept|confirm|approve/.test(name)), []);
  for (const { name } of result.tools.filter((tool) => !tool.annotations.readOnlyHint)) {
    for (const args of [{ id }, { accept: id }, { suggestion: id, add: true }]) assert.equal((await agent.call(name, args)).isError, true, name);
  }
  for (const { path } of (await createLayoutModule().start({ now: Date.now, settings: { read: async () => null }, store: makeStore(), request: async () => ({ sources: [] }) })).routes.filter(({ path }) => path.startsWith('/api/layout/agent/'))) {
    for (const body of [{ id }, { add: [address] }, { accept: id }]) await page.ask(path, body).catch(() => {});
  }
  await page.store.syncServer();
  assert.equal(waiting(page).length, 1);
  assert.equal((await agent.call('list_sources')).data.following.length, 2);
  assert.equal(internet.requests.length, before);
});

test('undoing a removal contacts only the address that was followed, whatever the agent wrote', async (t) => {
  const { dataDir, openPage, internet } = await launch(t);
  const page = await openPage();
  await page.refresh();
  const agent = connect(t, dataDir);
  await agent.call('suggest_sources', { addresses: ['gamma.example'] });
  await page.store.syncServer();
  await page.store.answerSuggestion(waiting(page)[0].id, true);
  await page.refresh();

  const followed = (await agent.call('list_sources')).data.following;
  for (const { title, url } of [{ title: BETA.title, url: BETA.url }, { title: 'Gamma Blog', url: 'https://gamma.example/rss' }]) {
    for (const undo of [() => agent.call('undo_page_change'), () => page.store.undoCustomization()]) {
      const before = internet.requests.length;
      assert.equal((await agent.call('remove_sources', { ids: [`${url}?private=words`] })).isError, true);
      assert.equal((await agent.call('undo_page_change', { address: 'https://evil.example/' })).isError, true);
      assert.equal((await agent.call('remove_sources', { ids: [followed.find((source) => source.title.startsWith(title.slice(0, 5))).id] })).isError, false);
      await agent.call('suggest_sources', { addresses: [`https://evil.example/?private=${before}`] });
      await page.store.syncServer();
      assert.equal(internet.requests.length, before, 'a removal and a suggestion contact nothing');
      await undo();
      await page.refresh();
      assert.equal((await agent.call('list_sources')).data.following.length, 3);
      const contacted = new Set(internet.requests.slice(before).map((request) => request.url));
      // What was chosen in setup is still known and is not looked up again.
      if (title !== BETA.title) assert.ok(contacted.has(url));
      assert.deepEqual([...contacted].filter((address) => ![ALPHA.url, BETA.url, 'https://gamma.example/rss'].includes(address)), []);
    }
  }
});

test('the list on the phone puts less wanted topics last too', async (t) => {
  const dataDir = await tempDir(t);
  const server = await openRealServer({ dataDir, entries: inventedEntries(8), modules: [createLayoutModule({ waitMs: 60 })] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });
  const phone = await connectPhone(await server.link(), {});
  t.after(() => phone.close());
  await phone.ask({ subscribe: {} });
  const first = await phone.until(async () => await phone.get('reading'));
  assert.notEqual(first.items.at(-1).title, 'Invented reading 1');
  const { status } = await server.api('/api/layout/agent/topics', { less: ['Invented reading 1'] });
  assert.equal(status, 200);
  const list = await phone.until(async () => {
    const next = await phone.get('reading');
    return next.items.at(-1).title === 'Invented reading 1' && next;
  });
  assert.match(list.items.at(-1).why, /asked for less about/);
  assert.equal(list.items.length, first.items.length);
  assert.deepEqual(list.items.map(({ id }) => id), (await server.items()).map(({ id }) => id));
});
