/** The side panel: kept on the server, with weather, clocks and countdowns. Invented data and no network. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createServerAdapter, SERVER_API } from '../src/adapter/serverAdapter.js';
import { renderAppHtml } from '../src/frame/app.js';
import { renderClocks, renderCountdowns } from '../src/panel/dayWidgets.js';
import { createStore } from '../src/state/store.js';
import { openSaved } from '../server/modules/brief/saved.mjs';
import { createWeather, readForecast, readPlace } from '../server/modules/brief/weather.mjs';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-14T09:20:00Z');
const START = Date.parse('2026-12-14T00:00:00Z');
const forecast = (from = START) => ({ hourly: { time: Array.from({ length: 72 }, (_, n) => (from + n * HOUR) / 1000), temperature_2m: Array.from({ length: 72 }, (_, n) => n / 2), weather_code: Array.from({ length: 72 }, (_, n) => [0, 3, 61][n % 3]), is_day: Array(72).fill(1), wind_speed_10m: Array(72).fill(10) } });

function weatherDesk() {
  const desk = { time: NOW, asked: [], changed: 0, place: /** @type {any} */ (readPlace({ name: 'Bergen', latitude: 60.39299, longitude: 5.32415 })), status: 200, answer: /** @type {any} */ (forecast()) };
  const fetchFn = async (url, options) => (desk.asked.push({ url: new URL(url), options }), { status: desk.status, body: Buffer.from(JSON.stringify(desk.answer)), headers: {}, url });
  const weather = createWeather(/** @type {any} */ ({ fetchFn, now: () => desk.time }), { place: () => desk.place, onChange: () => (desk.changed += 1) });
  const look = async () => {
    weather.wake();
    await new Promise((resolve) => setTimeout(resolve, 5));
    return weather.read(desk.time);
  };
  return Object.assign(desk, { weather, look });
}

test('weather asks nobody before there is a place, then sends rounded coordinates and nothing else', async () => {
  const desk = weatherDesk();
  const { place } = desk;
  desk.place = null;
  assert.equal(await desk.look(), null);
  assert.equal(desk.asked.length, 0);
  desk.place = place;
  const shown = await desk.look();
  assert.deepEqual([shown.place, shown.hours.map(({ at }) => new Date(at).getUTCHours()), shown.hours[0].degrees, shown.hours[0].sky], ['Bergen', [9, 12, 15, 18, 21], 4.5, 'clear']);
  const [{ url, options }] = desk.asked;
  assert.equal(url.host, 'api.open-meteo.com');
  assert.deepEqual([url.searchParams.get('latitude'), url.searchParams.get('longitude')], ['60.4', '5.3']);
  assert.doesNotMatch(url.href + JSON.stringify(options.headers), /Bergen/);
});

test('a forecast is kept for an hour, and stays while it is true when nobody answers', async () => {
  const desk = weatherDesk();
  await desk.look();
  desk.time += 50 * 60_000;
  await desk.look();
  assert.equal(desk.asked.length, 1);
  desk.status = 500;
  desk.time += 20 * 60_000;
  assert.equal((await desk.look()).hours[0].at, START + 10 * HOUR, 'the hour moves on');
  await desk.look();
  assert.equal(desk.asked.length, 2, 'a failure is not tried again at once');
  desk.time += 11 * 60_000;
  await desk.look();
  assert.equal(desk.asked.length, 3);
  desk.time = NOW + 13 * HOUR;
  assert.equal(await desk.look(), null, 'too old');
  desk.place = readPlace({ name: 'Oslo', latitude: 59.9, longitude: 10.7 });
  assert.equal(desk.weather.read(desk.time), null, 'never the weather of another place');
});

test('what Open-Meteo answers is not trusted', async () => {
  for (const wrong of [null, {}, { hourly: { time: 'x' } }, { hourly: { time: [1], temperature_2m: ['<b>'], weather_code: [0] } }]) assert.deepEqual(readForecast(wrong), []);
  for (const wrong of [null, {}, { name: 'A', latitude: '1', longitude: 2 }, { name: 'A', latitude: 91, longitude: 2 }, { name: 'A', latitude: NaN, longitude: 2 }]) assert.equal(readPlace(wrong), null);
  const desk = weatherDesk();
  desk.answer = { results: [{ name: 'Bergen', admin1: 'Vestland', country: 'Norway', latitude: 60.39299, longitude: 5.32415, population: 1 }, { name: 4 }] };
  assert.deepEqual(await desk.weather.findPlaces('Bergen'), [{ name: 'Bergen', region: 'Vestland, Norway', latitude: 60.4, longitude: 5.3 }]);
  await assert.rejects(desk.weather.findPlaces(' '), /name of a place/);
  desk.answer = { places: [{ 'place name': 'Old Town (Edinburgh)', state: 'Scotland', latitude: '55.95', longitude: '-3.19' }, { 'place name': 'Old Town', latitude: '55.95', longitude: '-3.19' }, { 'place name': 'Mound', latitude: '55.95', longitude: '-3.2' }, { latitude: 'x' }] };
  assert.deepEqual((await desk.weather.findPlaces('eh1 1aa')).map(({ name, region }) => [name, region]), [['Old Town', 'EH1, United Kingdom'], ['Mound', 'EH1, United Kingdom']]);
  desk.status = 503;
  await assert.rejects(desk.weather.findPlaces('Bergen'), /cannot be reached/);
});

test('the server keeps what is in the panel, and refuses what it cannot read', async () => {
  let stored = null;
  const ctx = /** @type {any} */ ({ settings: { read: async () => stored, write: async (value) => (stored = value) }, onWarning: assert.fail });
  const first = await openSaved(ctx);
  await first.choose({ panel: { order: ['note', 'month', 'note', 'future'], folded: ['month'] }, clocks: [{ name: 'Toronto', zone: 'America/Toronto' }], countdowns: [{ name: 'Cabin week', day: '2026-12-26' }], place: { name: 'Bergen', latitude: 60.39299, longitude: 5.3 }, unit: 'f' });
  const { saved, choose } = await openSaved(ctx);
  assert.deepEqual([saved.panel, saved.clocks[0].zone, saved.countdowns[0].day, saved.place.latitude, saved.unit], [{ order: ['note', 'month', 'future'], folded: ['month'] }, 'America/Toronto', '2026-12-26', 60.4, 'f']);
  for (const wrong of [{ panel: { order: ['<b>'], folded: [] } }, { panel: {} }, { clocks: [{ name: 'X', zone: 'Nowhere/X' }] }, { clocks: 'x' }, { countdowns: [{ name: 'X', day: '2026-02-31' }] }, { countdowns: [{ name: '', day: '2026-02-01' }] }, { place: { name: 'X' } }, { unit: 'k' }]) await assert.rejects(choose(wrong), /cannot be used/, JSON.stringify(wrong));
  await choose({ place: null });
  assert.equal(saved.place, null);
});

test('clocks say when it is another day there, and countdowns end on their day', () => {
  const state = { server: { brief: { choices: { clocks: [{ name: 'Auckland', zone: 'Pacific/Auckland' }, { name: 'Honolulu <b>', zone: 'Pacific/Honolulu' }], countdowns: [{ name: 'Later', day: '2026-12-26' }, { name: 'Soon', day: '2026-12-15' }, { name: 'Now', day: '2026-12-14' }, { name: 'Over', day: '2026-12-13' }] } } } };
  const now = new Date(2026, 11, 14, 12);
  assert.match(renderClocks(state, now), /Honolulu &lt;b&gt;/);
  assert.equal((renderClocks(state, now).match(/<b>\d\d:\d\d<\/b>/g) || []).length, 2);
  assert.deepEqual([...renderCountdowns(state, now).matchAll(/<span>(\w+)<\/span><b>([^<]+)/g)].map(([, name, left]) => [name, left]), [['Now', 'Today'], ['Soon', 'Tomorrow'], ['Later', '12 days']]);
});

function openWindow(server, storage = null) {
  const asked = [];
  const fetchFn = async (path, { body } = {}) => {
    if (path === '/api/brief/choices') {
      if (server.isBroken) return new Response(JSON.stringify({ ok: false, message: 'Could not be saved.' }), { status: 500 });
      asked.push(JSON.parse(body));
      Object.assign(server.choices, JSON.parse(body));
    }
    return new Response(JSON.stringify(path === SERVER_API.items
      ? { format: 'counterphase-server-snapshot-1', revision: `r${server.revision += 1}`, greeting: 'Hi', briefDateLabel: 'Monday', atAGlance: '', refreshing: false, checks: [], needs: [], items: [], modules: { brief: { greeting: 'Hi', glance: [], weather: server.weather, choices: structuredClone(server.choices) } } }
      : { ok: true }));
  };
  const store = createStore(createServerAdapter({ token: 't', fetchFn }), { themeStorage: storage, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  return { store, asked, html: () => renderAppHtml(store.getState()) };
}

test('two browsers have the same panel, and a change that fails goes back', async () => {
  const server = { revision: 1, weather: { place: 'Bergen', hours: [{ at: NOW, degrees: -0.4, sky: 'rain', isDay: true }, { at: NOW + 3 * HOUR, degrees: 8, sky: 'clear', isDay: false }] }, choices: { name: '', greeting: 'warm', days: [], birthday: '', panel: { order: ['weather', 'note', 'month'], folded: [] }, place: { name: 'Bergen' }, unit: 'c', clocks: [], countdowns: [] }, isBroken: false };
  const laptop = openWindow(server);
  const phone = openWindow(server);
  await laptop.store.init();
  laptop.store.openPanel('glance');
  assert.match(laptop.html(), /data-widget="weather"(?:(?!<\/section>)[\s\S])*Bergen(?:(?!<\/section>)[\s\S])*0°(?:(?!<\/section>)[\s\S])*Rain/);
  // Test 8: the Brief's header band shows the weather now at the chosen place.
  assert.match(laptop.html(), /class="bw"[^>]*aria-label="Weather in Bergen: 0°, Rain"/);
  assert.doesNotMatch(laptop.html(), /data-widget="clocks"|data-widget="next"/);
  assert.equal(laptop.asked.length, 0, 'opening the panel is of this browser');
  await laptop.store.addToWidget('clocks', { name: 'Toronto', zone: 'America/Toronto' });
  await Promise.all([laptop.store.moveWidget('note', -1), laptop.store.foldWidget('month')]);
  await phone.store.init();
  phone.store.openPanel('glance');
  assert.deepEqual(phone.store.getState().panel.order, laptop.store.getState().panel.order);
  assert.deepEqual(phone.store.getState().panel.folded, ['month']);
  assert.match(phone.html(), /data-widget="clocks"(?:(?!<\/section>)[\s\S])*Toronto/);
  server.isBroken = true;
  const before = phone.store.getState().panel.order;
  await phone.store.removeWidget('note');
  assert.deepEqual(phone.store.getState().panel.order, before);
});

test('a Glance reset and subsequent edits stay in one browser', async () => {
  const panel = { order: ['note', 'weather', 'future'], folded: ['weather'] };
  const choices = { panel, place: { name: 'Bergen' }, clocks: [{ name: 'Toronto', zone: 'America/Toronto' }], countdowns: [] };
  const server = { revision: 1, choices };
  const key = 'counterphase.web.view.v1';
  const prefs = new Map([[key, JSON.stringify({ panel: { isOpen: true } })]]);
  const storage = { getItem: (key) => prefs.get(key), setItem: (key, value) => prefs.set(key, value) };
  const first = openWindow(server, storage);
  await first.store.init();
  first.store.fitPanel('wide');
  assert.equal(first.store.getState().panel.isOpen, false);
  first.store.openPanel('glance', { rememberChoice: true });
  await first.store.resetGlance();
  assert.deepEqual(first.store.getState().panel.order, []);
  first.store.editGlance();
  assert.match(first.html(), /Add widgets/);
  await first.store.addWidget('note');
  await first.store.removeWidget('note');
  await first.store.syncServer();
  assert.deepEqual(first.asked, []);
  assert.deepEqual(server.choices, { panel, place: { name: 'Bergen' }, clocks: [{ name: 'Toronto', zone: 'America/Toronto' }], countdowns: [] });
  const again = openWindow(server, storage);
  await again.store.init();
  again.store.fitPanel('wide');
  assert.equal(again.store.getState().panel.isOpen, true);
  assert.deepEqual(again.store.getState().panel.order, []);
  const second = openWindow(server);
  await second.store.init();
  assert.deepEqual(second.store.getState().panel.order, ['note', 'weather']);
  await second.store.removeWidget('note');
  await second.store.removeWidget('weather');
  assert.deepEqual(server.choices.panel.order, ['future']);

  server.choices.panel = null;
  const fresh = openWindow(server);
  await fresh.store.init();
  assert.deepEqual(fresh.store.getState().panel.order, ['month', 'tasks']);
});
