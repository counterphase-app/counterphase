/** How things are shown went from the browser to the server. Nothing may get lost with more than one browser, or with an older server. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createServerAdapter, SERVER_API, SERVER_SNAPSHOT_FORMAT } from '../src/adapter/serverAdapter.js';
import { createStore } from '../src/state/store.js';
import { VIEW_FIELDS } from '../src/state/viewSettings.js';
import { openSettings } from './agent-settings-helpers.mjs';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const KEY = 'counterphase.web.view.v1';
const OWN = { speed: 1.5, density: { brief: 'calm', mail: 'more' }, showsTrending: false, panel: { isOpen: false } };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The answers of a server that can go back to the version from before and forward again. */
function pretendServer() {
  const base = { saved: true, seq: 1, sections: ['today', 'mail', 'reading', 'saved'], theme: 'light', looks: { light: 'light', dark: 'black' }, textSize: 'normal', interests: [], less: [], last: null, versions: [], suggestions: [] };
  const view = { letters: '', lineLength: 'normal', briefAmount: 'balanced', mailAmount: 'balanced', feedAmount: 'balanced', opensPanel: true, focusMinutes: 25, playSpeed: 1, feedLook: 'list', feedLookDesktop: 'list', showsTrending: true, wholeArticles: true };
  const server = { isOld: false, isDown: false, layout: base, view: { ...view }, chosenView: [], calls: [] };
  const answer = () => structuredClone(server.isOld ? server.layout : { ...server.layout, ...server.view, chosenView: server.chosenView });
  const refusal = (status) => Response.json({ ok: false, message: 'No.' }, { status });
  server.goBack = () => { server.isOld = true; server.view = { ...view }; server.chosenView = []; };
  server.fetchFn = async (path, { body: text } = {}) => {
    await pause(1);
    if (path === SERVER_API.items) {
      return Response.json({ format: SERVER_SNAPSHOT_FORMAT, door: 'person', revision: `${server.isOld} ${server.layout.seq}`, greeting: '', briefDateLabel: '', atAGlance: [], refreshing: false, checks: [], feeds: { total: 0, list: [] }, chosen: { modules: [] }, needs: [], items: [], modules: { layout: answer() } });
    }
    const body = text ? JSON.parse(text) : {};
    if (path.startsWith('/api/layout/')) server.calls.push([path, body]);
    if (server.isDown) throw new Error('down');
    if (path === '/api/layout/carry' && !server.isOld) {
      for (const [field, value] of Object.entries(body)) if (!server.chosenView.includes(field)) { server.view[field] = value; server.chosenView.push(field); }
    } else if (path === '/api/layout/change') {
      const names = Object.keys(body).filter((field) => VIEW_FIELDS.includes(field));
      if (server.isOld && names.length) return refusal(400);
      for (const [field, value] of Object.entries(body)) (names.includes(field) ? server.view : server.layout)[field] = value;
      server.chosenView.push(...names);
    } else return refusal(404);
    server.layout = { ...server.layout, seq: server.layout.seq + 1 };
    return Response.json({ ok: true, layout: answer() });
  };
  return server;
}
const openStore = async ({ fetchFn }, storage) => {
  const store = createStore(createServerAdapter({ token: 'x', fetchFn }), { themeStorage: storage, interestStorage: storage, customizationStorage: storage, proposalSessionStorage: null });
  await store.init();
  return store;
};
const seen = (store) => { const s = store.getState(); return [s.podcast.speed, s.view.density.brief, s.view.density.mail, s.feed.showsTrending, s.panel.opensByItself]; };
const MINE = [1.5, 'calm', 'more', false, false];
const kept = (storage) => { const { speed, density, showsTrending, panel } = JSON.parse(storage.getItem(KEY)); return [speed, density.brief, density.mail, showsTrending, panel.isOpen]; };

test('an open page keeps its own values when the server goes back a version, asks once at most, and brings them along again', async () => {
  const server = pretendServer();
  const storage = memoryStorage({ [KEY]: JSON.stringify(OWN) });
  const store = await openStore(server, storage);
  await store.syncServer();
  assert.deepEqual([server.view.playSpeed, server.view.briefAmount, server.view.opensPanel], [1.5, 'calm', true]);

  server.goBack();
  server.calls.length = 0;
  store.setPodcastSpeed(2);
  await pause(60);
  await store.syncServer();
  await store.syncServer();
  await pause(60);
  assert.ok(server.calls.filter(([path]) => path === '/api/layout/change').length <= 1, `${server.calls.length} requests`);
  assert.deepEqual(seen(store), [2, ...MINE.slice(1)]);
  assert.deepEqual(kept(storage), [2, ...MINE.slice(1)]);
  assert.equal(store.getState().toast, null, 'quietly');

  // What the old server knows still goes there, and what it does not know stays here.
  store.setTheme('mocha');
  store.setPodcastSpeed(1.25);
  await store.syncServer();
  assert.equal(server.layout.theme, 'mocha');
  assert.deepEqual(seen(store), [1.25, ...MINE.slice(1)]);

  server.isOld = false;
  await store.syncServer();
  await store.syncServer();
  assert.deepEqual([server.view.playSpeed, server.view.briefAmount, server.view.mailAmount, server.view.showsTrending, server.view.opensPanel], [1.25, 'calm', 'more', false, true]);
  assert.deepEqual(seen(store), [1.25, ...MINE.slice(1)]);
});

test('a new page that meets an old server first loses nothing either', async () => {
  const server = pretendServer();
  server.goBack();
  const storage = memoryStorage({ [KEY]: JSON.stringify(OWN) });
  const store = await openStore(server, storage);
  for (let n = 0; n < 3; n += 1) await store.syncServer();
  assert.deepEqual([server.calls.length, seen(store), kept(storage)], [0, MINE, MINE]);
});

test('the second old browser takes over what the first one brought, also when its first try did not arrive', async () => {
  const server = pretendServer();
  const first = memoryStorage({ [KEY]: JSON.stringify({ speed: 1.5 }) });
  const second = memoryStorage({ [KEY]: JSON.stringify({ speed: 2, focusMinutes: 45 }) });
  server.isDown = true;
  const late = await openStore(server, second);
  await pause(20);
  server.isDown = false;
  await openStore(server, first);
  await pause(20);
  assert.equal(server.view.playSpeed, 1.5);
  await late.syncServer();
  await late.syncServer();
  assert.deepEqual([server.view.playSpeed, late.getState().podcast.speed, server.view.focusMinutes], [1.5, 1.5, 45]);
});

test('two old browsers with a real server on which nobody chose anything yet', async (t) => {
  const app = await openSettings(t);
  const one = await app.openPage({ storage: memoryStorage({ [KEY]: JSON.stringify({ speed: 1.5 }) }) });
  await one.settled();
  const two = await app.openPage({ storage: memoryStorage({ [KEY]: JSON.stringify({ speed: 2 }) }) });
  await two.settled();
  assert.deepEqual([(await app.sync()).server.layout.playSpeed, two.state().podcast.speed], [1.5, 1.5]);
});
