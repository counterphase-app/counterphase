import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { AGENT_CHANGES_PER_HOUR, createLayoutModule, MAX_VERSIONS } from '../server/modules/layout/index.mjs';
import { SERVER_DEFAULT_SECTION_IDS as ALL } from '../src/state/customization.js';
import { groupVisibleItems } from '../src/state/store.js';
import { renderAppHtml } from '../src/ui/render.js';
import { ALPHA, BETA, connect, launch, memoryStorage } from './server-tell-agent-helpers.mjs';

const following = async (agent) => (await agent.call('list_sources')).data.following.map(({ title }) => title);
const titles = (page) => page.state().visibleItems.map((item) => item.title);

test('an agent arranges the page, and every open browser follows with Undo', async (t) => {
  const { dataDir, openPage } = await launch(t);
  const [page, other] = [await openPage(), await openPage()];
  const agent = connect(t, dataDir);

  const answer = await agent.call('change_page', { first: ['podcast'], hide: ['social'], theme: 'black', text_size: 'large' });
  assert.equal(answer.isError, false);
  assert.equal(answer.data.change, 'Hid Social, put Podcasts first, switched to the Ink theme, made article text larger');
  assert.deepEqual(answer.data.now.hidden, ['social']);

  for (const browser of [page, other]) {
    await browser.store.syncServer();
    const state = browser.state();
    assert.deepEqual(state.visibleSectionIds, ['podcast', ...ALL.filter((id) => !['podcast', 'social'].includes(id))]);
    assert.deepEqual([state.theme, state.readerScale, state.section], ['black', 'large', 'today']);
    assert.match(state.toast.message, /^Your agent: Hid Social, put Podcasts first/);
    assert.equal(state.toast.undoAction, 'undo-customization');
  }
  assert.equal((await agent.call('change_page', { theme: 'black' })).outside.includes('already like that'), true);

  await page.store.undoCustomization();
  assert.deepEqual([page.state().visibleSectionIds, page.state().theme, page.state().readerScale], [[...ALL], 'computer', 'normal']);
  await other.store.syncServer();
  assert.equal(other.state().theme, 'computer', 'the other browser follows');
  assert.equal(await other.store.undoCustomization(), false, 'nothing is left');

  const late = await openPage();
  assert.equal(late.state().toast, null, 'an undone change is not announced');
});

test('a person and their agent do not overwrite each other', async (t) => {
  const { dataDir, openPage } = await launch(t);
  const page = await openPage();
  await page.settled();
  const agent = connect(t, dataDir);
  await agent.call('change_page', { hide: ['social'] });
  page.store.setTheme('graphite', { recordUndo: true });
  await page.settled();
  page.store.addInterest('gardens');
  await page.settled();
  const { data } = await agent.call('page_settings');
  assert.deepEqual([data.theme, data.hidden, data.more], ['graphite', ['social'], ['gardens']]);
  assert.deepEqual(data.latestChanges.map(({ by }) => by).includes('the person'), true);
  assert.equal(page.state().visibleSectionIds.includes('social'), false);

  const undo = await agent.call('undo_page_change');
  assert.equal(undo.isError, true);
  assert.match(undo.text, /made the last change themselves/);
  assert.equal(page.state().canUndoInterests, true);
  await page.store.undoInterests();
  assert.deepEqual([page.state().interests, page.state().theme], [[], 'graphite']);

  // Shown and undone by the same id, or not at all.
  await agent.call('change_page', { theme: 'black' });
  await page.store.undoCustomization();
  assert.match(page.state().toast.message, /Something else changed/);
  await page.store.syncServer();
  assert.equal(page.state().theme, 'black');
  await agent.call('undo_page_change');
  await page.store.syncServer();
  assert.equal(page.state().theme, 'graphite');
  assert.match(page.state().toast.message, /^Your agent: Undid: Switched to the Ink theme/);
});

test('less and more about a topic change the order, and nothing disappears', async (t) => {
  const { dataDir, openPage } = await launch(t);
  const page = await openPage();
  await page.refresh();
  const before = titles(page);
  assert.equal(before.length, 5);
  const agent = connect(t, dataDir);
  const { data } = await agent.call('change_topics', { more: ['architecture'], less: ['crypto'] });
  assert.equal(data.change, 'More about “architecture”, less about “crypto”');
  await page.store.syncServer();
  assert.equal(titles(page)[0], 'A library in timber');
  assert.deepEqual(titles(page).slice(-2).sort(), ['Bitcoin and crypto prices', 'Crypto in architecture'], 'less wins over more');
  assert.deepEqual([...titles(page)].sort(), [...before].sort());
  const groups = groupVisibleItems('today', 'active', page.state().visibleItems, page.state().interestMatchesById);
  assert.deepEqual(groups.map((group) => [group.id, group.items.length]), [['interests', 1], ['queue', 4]]);
  assert.match(page.state().items.find((item) => item.lowered).why, /less about “crypto”/);

  await agent.call('change_topics', { less: ['Architecture'], forget: ['crypto'] });
  assert.deepEqual(((settings) => [settings.more, settings.less])((await agent.call('page_settings')).data), [[], ['Architecture']], 'a topic is in one list only');
  await page.store.syncServer();
  page.store.openSetting('you.less');
  assert.match(renderAppHtml(page.state()), /data-action="remove-less" data-topic="Architecture"/);
  page.store.removeLess('Architecture');
  await page.settled();
  assert.deepEqual((await agent.call('page_settings')).data.less, []);

  await agent.call('change_topics', { more: ['a', 'b', 'c', 'd', 'e', 'f'] });
  const full = await agent.call('change_topics', { more: ['g'] });
  assert.equal(full.isError, true);
  assert.match(full.text, /Up to 6 topics fit/);
});

test('a suggested source is added by the person, an agent removes sources, saved items stay, and all of it can be undone', async (t) => {
  const { dataDir, openPage, internet } = await launch(t);
  const page = await openPage();
  await page.refresh();
  const saved = page.state().items.find((item) => item.title === 'Gardens');
  page.store.toggleSave(saved.id);
  await page.settled();
  const agent = connect(t, dataDir);

  await agent.call('suggest_sources', { addresses: ['gamma.example'] });
  await page.store.syncServer();
  assert.equal(await page.store.answerSuggestion(page.state().server.layout.suggestions[0].id, true), true);
  assert.match(page.state().toast.message, /^Added Gamma/);
  await page.refresh();
  assert.ok(titles(page).includes('Hello'), 'its items arrive');
  assert.equal((await following(agent)).length, 3);

  const { data } = await agent.call('list_sources');
  const ids = data.following.filter(({ title }) => title !== 'Alpha Daily').map(({ id }) => id);
  const removed = await agent.call('remove_sources', { ids });
  assert.equal(removed.isError, false);
  assert.deepEqual(await following(agent), ['Alpha Daily']);
  await page.store.syncServer();
  assert.match(page.state().toast.message, /Removed Beta Weekly and Gamma/);
  assert.ok(page.state().items.some((item) => item.id === saved.id && item.saved), 'the saved item stays');
  assert.ok(!titles(page).includes('Hello'));

  // The site is away for a moment: what cannot come back yet can be tried again.
  const feed = internet.pages['https://gamma.example/rss'];
  internet.pages['https://gamma.example/rss'] = { status: 500, body: 'x' };
  await page.store.undoCustomization();
  assert.match(page.state().toast.message, /could not be added back.*try again/);
  internet.pages['https://gamma.example/rss'] = feed;
  assert.equal(await page.store.undoCustomization(), true);
  assert.equal((await following(agent)).length, 3);
  assert.ok((await following(agent)).includes('Beta Weekly'));

  await page.store.undoCustomization();
  assert.deepEqual(await following(agent), ['Alpha Daily', 'Beta Weekly'], 'the addition is undone too');

  const wrong = await agent.call('remove_sources', { ids: [ALPHA.url, 'https://unknown.example/'] });
  assert.equal(wrong.isError, true);
  assert.equal((await following(agent)).length, 2);
});

test('only known values get through, and nothing an agent writes becomes markup', async (t) => {
  const { dataDir, openPage } = await launch(t);
  const page = await openPage();
  const agent = connect(t, dataDir);
  for (const [name, args] of [
    ['change_page', { theme: 'neon' }], ['change_page', { css: 'body{}' }], ['change_page', { hide: ['settings'] }], ['change_page', { hide: ['__proto__'] }], ['change_page', {}],
    ['change_page', { hide: [...ALL] }], ['change_page', { hide: ['mail'], first: ['mail'] }], ['change_page', { first: ['mail', 'mail'] }],
    ['change_topics', {}], ['change_topics', { more: ['x'.repeat(41)] }], ['change_topics', { more: ['<>'] }], ['change_topics', { more: ['a'], less: ['A'] }],
    ['suggest_sources', { addresses: [] }], ['suggest_sources', { addresses: ['a', 'b', 'c', 'd', 'e', 'f'] }], ['suggest_sources', { addresses: [`https://a.example/${'x'.repeat(300)}`] }],
    ['remove_sources', { ids: ['x'] }], ['undo_page_change', { id: 1 }], ['undo_page_change', {}],
  ]) {
    assert.equal((await agent.call(name, args)).isError, true, `${name} ${JSON.stringify(args)}`);
  }
  for (const [route, body] of [
    ['change', { sections: ['today'], style: 'x' }], ['change', { sections: [] }], ['change', { less: 'x' }], ['change', { interests: [{}] }], ['change', []], ['change', { textSize: 'huge' }],
    ['agent/page', { sections: ['today'] }], ['agent/topics', { more: 'x' }], ['agent/sources', { add: ['a'], remove: ['b'] }], ['agent/sources', { add: ['a.example'] }], ['agent/suggest', { addresses: [{}] }], ['agent/suggest', { addresses: ['a.example'], accept: true }], ['undo', { id: 99 }],
  ]) {
    await assert.rejects(page.ask(`/api/layout/${route}`, body), { code: 'rejected' }, `${route} ${JSON.stringify(body)}`);
  }
  assert.deepEqual((await agent.call('page_settings')).data.latestChanges, []);

  await agent.call('change_topics', { more: ['<img src=x onerror=1>'], less: ['"><script>x</script>'] });
  await page.store.syncServer();
  page.store.openSetting('you.less');
  const html = renderAppHtml(page.state());
  assert.ok(html.includes('&lt;script&gt;'));
  assert.doesNotMatch(html, /<script|<img src=x/);
});

test('changes by an agent are limited, and all of an hour can be undone', async (t) => {
  let time = Date.now();
  const files = { value: null };
  const ctx = {
    now: () => time, store: { events: { emit() {}, on() {} }, choices: { modules: () => [] }, recordChange: () => {}, touch() {} },
    settings: { read: async () => files.value, write: async (value) => void (files.value = structuredClone(value)) },
    request: async () => ({ sources: [] }),
  };
  const start = async () => Object.fromEntries((await createLayoutModule().start(ctx)).routes.map((route) => [route.path.slice('/api/layout/'.length), (body) => route.handle({ body, query: new URLSearchParams() })]));
  let routes = await start();
  const layout = async () => (await routes.state()).body.layout;
  await routes.change({ interests: ['mine'] });
  const mine = await layout();
  for (let i = 0; i < AGENT_CHANGES_PER_HOUR; i += 1) {
    time += 1000;
    await routes['agent/page']({ theme: i % 2 ? 'light' : 'black', first: [i % 2 ? 'mail' : 'reading'] });
  }
  await assert.rejects(routes['agent/page']({ theme: 'mocha' }), { code: 'conflict', message: /10 times an hour.*Try again in 60 minutes/ });
  await assert.rejects(routes['agent/undo']({}), { code: 'conflict' });
  assert.equal((await layout()).versions.length, MAX_VERSIONS);

  routes = await start();
  assert.equal((await layout()).versions.length, MAX_VERSIONS, 'versions survive a restart');
  for (let i = 0; i < AGENT_CHANGES_PER_HOUR; i += 1) await routes.undo({ id: (await layout()).versions[0].id });
  const back = await layout();
  assert.deepEqual([back.sections, back.theme, back.interests], [mine.sections, mine.theme, ['mine']]);

});

test('moving a section several places is one version, and moving it back is none', async (t) => {
  const { openPage } = await launch(t);
  const page = await openPage();
  const rest = ALL.filter((id) => id !== 'saved');
  const savedAt = (place) => page.store.setLayoutSections([...rest.slice(0, place), 'saved', ...rest.slice(place)]);
  for (const place of [7, 6, 5]) {
    savedAt(place);
    await page.settled();
  }
  assert.equal(page.state().server.layout.versions.length, 1);
  for (const place of [6, 7, 8]) savedAt(place);
  await page.settled();
  assert.deepEqual(page.state().server.layout.versions, []);
  assert.deepEqual(page.state().visibleSectionIds, [...ALL]);
});

test('an update keeps the place, the open item, playback and what is not sent yet', async (t) => {
  const { dataDir, openPage } = await launch(t);
  const page = await openPage();
  await page.refresh();
  page.store.setSection('reading');
  page.store.setQuery('a');
  page.store.selectItem(page.state().items[1].id);
  await page.settled();
  const before = page.state();
  const agent = connect(t, dataDir);
  await agent.call('change_page', { hide: ['reading'], theme: 'graphite' });
  await page.store.syncServer();
  const after = page.state();
  assert.deepEqual([after.section, after.selectedId, after.query], ['reading', before.selectedId, 'a']);
  assert.match(after.toast.message, /Reading stays until you leave it/);
  page.store.setSection('today');
  assert.ok(!page.state().visibleSections.some(({ id }) => id === 'reading'));
});

test('a layout from before moves to the server once, and unsent changes are tried again', async (t) => {
  const { openPage, dataDir } = await launch(t);
  const old = memoryStorage({ 'counterphase.web.theme.v1': 'mocha', 'counterphase.web.demo.sections.v1': '["reading","today"]' });
  const first = await openPage({ storage: old });
  await first.settled();
  assert.equal(first.state().server.layout.saved, true);
  const second = await openPage({ storage: memoryStorage({ 'counterphase.web.theme.v1': 'black' }) });
  assert.deepEqual([second.state().theme, second.state().visibleSectionIds], ['mocha', ['reading', 'today']], 'the server wins from then on');

  const { callFeature } = second.adapter;
  second.adapter.callFeature = async () => {
    throw Object.assign(new Error('Counterphase is not running on this computer.'), { code: 'unreachable' });
  };
  second.store.setTheme('graphite');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(second.state().theme, 'graphite', 'it stays on the page');
  second.adapter.callFeature = callFeature;
  await second.settled();
  const saved = JSON.parse(await fs.readFile(path.join(dataDir, 'modules', 'layout.json'), 'utf8'));
  assert.equal(saved.layout.theme, 'graphite');
});

test('a waiting page hears about a change at once', async (t) => {
  const { dataDir, openPage } = await launch(t, { modules: [(await import('../server/modules/sources/index.mjs')).default, createLayoutModule({ waitMs: 20_000 })] });
  const page = await openPage();
  const agent = connect(t, dataDir);
  await agent.call('page_settings');
  const { seq } = page.state().server.layout;
  const waiting = page.ask(`/api/layout/wait?after=${seq}`);
  await agent.call('change_page', { theme: 'graphite' });
  // The new agent itself was news. Another look is none, because `seq` says that.
  // `mail` counts arrivals of new mail (Just in): none here.
  assert.deepEqual(await waiting, { ok: true, seq: seq + 1, news: 1, mail: 0, sources: false });
  assert.equal((await page.ask(`/api/layout/wait?after=${seq + 1}&news=0`)).news, 1, 'a page that missed it hears it at once');
  const quiet = await launch(t);
  const other = await quiet.openPage();
  await other.settled();
  const quietSeq = other.state().server.layout.seq;
  assert.equal((await other.ask(`/api/layout/wait?after=${quietSeq}`)).seq, quietSeq, 'it answers in time without a change');
});

test('a change made while no page was open is announced later, once per browser', async (t) => {
  const { dataDir, openPage } = await launch(t);
  const agent = connect(t, dataDir);
  await agent.call('change_page', { theme: 'graphite' });
  await agent.call('change_page', { hide: ['social'] });
  const page = await openPage();
  assert.equal(page.state().toast.message, 'Your agent: Switched to the Harbour theme. Hid Social. Undo takes back the last one');
  const again = await openPage({ storage: page.storage });
  assert.equal(again.state().toast, null);
});

test('a damaged settings file does not stop Counterphase', async (t) => {
  const { dataDir, openPage, close } = await launch(t);
  await openPage();
  await close();
  await fs.writeFile(path.join(dataDir, 'modules', 'layout.json'), JSON.stringify({
    format: 'counterphase-layout-1', saved: true, seq: 'x', layout: { theme: 'mocha', sections: ['nowhere'], less: [5] }, versions: [null, { id: 1 }, { id: 2, label: 'x', fields: [], before: { theme: 'x' } }],
  }));
  const again = await launch(t, { dataDir });
  const page = await again.openPage();
  assert.deepEqual([page.state().theme, page.state().visibleSectionIds, page.state().less, page.state().server.layout.versions], ['mocha', [...ALL], [], []]);
});
