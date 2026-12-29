/** Weather by browser location: rounding on the wire, reverse lookup fallback, denial handling, first Brief, Settings, and privacy from AI/agents. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import agents from '../server/modules/agents/index.mjs';
import brief from '../server/modules/brief/index.mjs';
import { createGlance } from '../server/modules/brief/glance.mjs';
import { createWeather } from '../server/modules/brief/weather.mjs';
import choices from '../server/modules/choices/index.mjs';
import start from '../server/modules/start/index.mjs';
import { startServer } from '../server/run-server.mjs';
import { openServerSession, SERVER_API } from '../src/adapter/serverAdapter.js';
import { PRESS } from '../src/agent/table.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn } from './mail-page-helpers.mjs';
import { showGlanceWidget } from './page-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const HOUR = 3_600_000;

function stubForecast(from = Date.now() - 2 * HOUR) {
  const base = Math.floor(from / HOUR) * HOUR;
  return {
    hourly: {
      time: Array.from({ length: 72 }, (_, n) => (base + n * HOUR) / 1000),
      temperature_2m: Array.from({ length: 72 }, (_, n) => 12 + (n % 5)),
      weather_code: Array.from({ length: 72 }, (_, n) => [0, 2, 3, 61][n % 4]),
      is_day: Array(72).fill(1),
      wind_speed_10m: Array(72).fill(10),
    },
  };
}

function makeStubWeatherFetch({ reverse = { status: 200, body: { results: [{ name: 'Greenwich', admin1: 'England', country: 'United Kingdom', latitude: 51.5, longitude: -0.1 }] } } } = {}) {
  const calls = [];
  const fetchFn = async (url) => {
    const parsed = new URL(url);
    calls.push(parsed);
    if (parsed.hostname === 'geocoding-api.open-meteo.com' && parsed.pathname === '/v1/reverse') {
      return { status: reverse.status, body: Buffer.from(JSON.stringify(reverse.body)), headers: {}, url };
    }
    if (parsed.hostname === 'api.open-meteo.com' && parsed.pathname === '/v1/forecast') {
      return { status: 200, body: Buffer.from(JSON.stringify(stubForecast())), headers: {}, url };
    }
    return { status: 404, body: Buffer.from('{}'), headers: {}, url };
  };
  return { calls, fetchFn };
}

test('placeAt rounds coordinates to one decimal, uses Open-Meteo reverse lookup when available, and falls back to Your area', async () => {
  const ok = makeStubWeatherFetch();
  const weather = createWeather(/** @type {any} */ ({ fetchFn: ok.fetchFn, now: () => Date.now() }), { place: () => null, onChange: () => {} });
  const named = await weather.placeAt(51.507351, -0.127758);
  assert.deepEqual(named, { name: 'Greenwich', region: 'England, United Kingdom', latitude: 51.5, longitude: -0.1 });
  assert.equal(ok.calls.length, 1);
  assert.equal(ok.calls[0].hostname, 'geocoding-api.open-meteo.com');
  assert.deepEqual([ok.calls[0].searchParams.get('latitude'), ok.calls[0].searchParams.get('longitude')], ['51.5', '-0.1']);

  const failed = makeStubWeatherFetch({ reverse: { status: 404, body: {} } });
  const fallbackWeather = createWeather(/** @type {any} */ ({ fetchFn: failed.fetchFn, now: () => Date.now() }), { place: () => null, onChange: () => {} });
  const unnamed = await fallbackWeather.placeAt(48.856613, 2.352222);
  assert.deepEqual(unnamed, { name: 'Your area', region: '', latitude: 48.9, longitude: 2.4 });

  for (const [lat, lon] of [[NaN, 0], [91, 0], [0, -181], ['51.5', '-0.1']]) {
    await assert.rejects(weather.placeAt(lat, lon), /can’t be used/);
  }
});

test('location is person-only and coordinates never reach agents or AI Brief summary input', async (t) => {
  assert.equal(PRESS['use-location'], 'person');

  const app = await openReaders(t, { accounts: [], modules: [agents, brief] });
  const fromAgent = await app.agent('/api/brief/location', { latitude: 51.5, longitude: -0.1 });
  assert.equal(fromAgent.status, 403);

  const fromPerson = await app.person('/api/brief/location', { latitude: 51.54, longitude: -0.14 });
  assert.equal(fromPerson.status, 200);
  assert.deepEqual(fromPerson.body.place, { name: 'Your area', region: '', latitude: 51.5, longitude: -0.1 });

  const agentSnapshot = await app.agent(SERVER_API.items);
  assert.equal(agentSnapshot.status, 200);
  const agentJson = JSON.stringify(agentSnapshot.body);
  assert.doesNotMatch(agentJson, /latitude|longitude|51\.5|-0\.1|Your area/);

  const prompts = [];
  const saved = { name: '', greeting: 'warm', days: [], birthday: '', recent: [], seenAt: 0, shown: null, runs: null, place: fromPerson.body.place };
  const now = Date.parse('2026-12-15T09:00:00Z');
  const item = { id: 'item-1', kind: 'reading', status: 'active', title: 'Morning note', author: 'Editor', pagePlace: 0, read: false, gist: 'Short summary.' };
  const glance = createGlance(/** @type {any} */ ({
    doors: { agents: { getItem: () => item } },
    store: { touch: () => {} },
    now: () => now,
    listView: async () => [item],
    listNeeds: async () => [],
    askAi: async (_job, payload) => {
      prompts.push(payload.prompt);
      return { text: JSON.stringify({ glance: [{ text: 'Morning note is ready.', items: [1] }], greeting: 'Good morning', mood: 'usual' }) };
    },
    onWarning: () => {},
  }), { saved, onGreeting: () => {}, onRun: () => {} });
  glance.wake();
  await glance.finished();
  assert.equal(prompts.length, 1);
  assert.doesNotMatch(prompts[0], /latitude|longitude|51\.5|-0\.1|Your area/);
});

async function openWeatherBrowser(t, { asksAccounts = false, reverse } = {}) {
  const dataDir = await tempDir(t);
  await createConfigFile(dataDir).write({ format: CONFIG_FORMAT, ai: { type: 'none' }, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds: [] });
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'modules', 'start.json'), JSON.stringify({ asksAccounts, ...(asksAccounts ? { asks: ['mail'] } : {}) }));
  const stub = makeStubWeatherFetch({ reverse });
  const running = await startServer({ dataDir, port: 0, fetchFn: stub.fetchFn, modules: [choices, aiStandIn(), brief, start], refreshInBackground: false });
  t.after(() => running.close());
  const { origin, hash } = new URL(running.url);
  const send = (pathname, options = {}) => fetch(`${origin}${pathname}`, { ...options, headers: { ...options.headers, ...(options.method === 'POST' ? { Origin: origin } : {}) } });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: send });
  const browser = await openBrowser();
  t.after(() => browser.close());
  const before = `
    sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)});
    window.__locationPosts = [];
    const __origFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('/api/brief/location') && init?.body) {
        window.__locationPosts.push(JSON.parse(String(init.body)));
      }
      return __origFetch(input, init);
    };
  `;
  const page = await browser.page(`${origin}/`, { width: 1440, height: 900, before });
  await showGlanceWidget(page, 'Weather');
  await page.until(() => document.querySelector('[data-widget="weather"]'));
  return { origin, page, stub, dataDir };
}

test('headless browser: denial keeps Choose a place, allow sends 1-decimal coordinates and saves weather, and first Brief offers location once', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const { origin, page, stub } = await openWeatherBrowser(t, { asksAccounts: true });

  // No automatic location request on page load.
  assert.deepEqual(await page.run(() => window.__locationPosts), []);
  assert.equal(stub.calls.length, 0);

  // Side panel widget and first Brief both offer Use my location with the honest privacy line.
  const beforeWidget = await page.run(() => document.querySelector('[data-widget="weather"]').innerText);
  assert.match(beforeWidget, /Use my location/);
  assert.match(beforeWidget, /Choose a place/);
  assert.match(beforeWidget, /about 10 km/);
  assert.match(beforeWidget, /Open-Meteo/);

  const firstBriefText = await page.run(() => document.querySelector('.first-brief')?.innerText || '');
  assert.match(firstBriefText, /Local weather/);
  assert.match(firstBriefText, /Use my location/);
  assert.match(firstBriefText, /Choose a place/);
  assert.doesNotMatch(firstBriefText, /For each account you choose/);

  // 1. Deny geolocation permission via CDP.
  await page.call('Browser.setPermission', { origin, permission: { name: 'geolocation' }, setting: 'denied' });
  await page.click('[data-widget="weather"] [data-action="use-location"]');
  await page.until(() => /Location wasn’t shared/.test(document.querySelector('[data-widget="weather"]')?.innerText || ''));
  const deniedWidget = await page.run(() => document.querySelector('[data-widget="weather"]').innerText);
  assert.match(deniedWidget, /Choose a place/, 'fallback link stays visible after denial');
  assert.deepEqual(await page.run(() => window.__locationPosts), [], 'denied click sends nothing to server');

  // 2. Grant geolocation permission and override coordinates via CDP.
  await page.call('Browser.setPermission', { origin, permission: { name: 'geolocation' }, setting: 'granted' });
  await page.call('Emulation.setGeolocationOverride', { latitude: 51.507351, longitude: -0.127758, accuracy: 50 });
  await page.click('[data-widget="weather"] [data-action="use-location"]');
  await page.until(() => document.querySelector('[data-widget="weather"] .box.hours'));

  // Assert rounding to 1 decimal on the wire AND on Open-Meteo calls.
  const posts = await page.run(() => window.__locationPosts);
  assert.deepEqual(posts, [{ latitude: 51.5, longitude: -0.1 }]);
  assert.ok(stub.calls.every((url) => url.searchParams.get('latitude') === '51.5' && url.searchParams.get('longitude') === '-0.1'));

  const afterWidget = await page.run(() => document.querySelector('[data-widget="weather"]').innerText);
  assert.match(afterWidget, /Now/);
  assert.match(afterWidget, /°/);
  const ariaLabel = await page.run(() => document.querySelector('[data-widget="weather"] .box.hours')?.getAttribute('aria-label'));
  assert.equal(ariaLabel, 'Weather in Greenwich');

  // First Brief reflects the saved location and disappears after Done.
  assert.match(await page.run(() => document.querySelector('.first-brief')?.innerText || ''), /Weather set for Greenwich/);
  await page.click('.first-brief [data-action="first-read"]');
  await page.until(() => !document.querySelector('.first-brief'));

  // Settings shows "Use my location" next to the place field.
  await page.goTo(`${origin}/settings#modules`);
  await page.until(() => document.querySelector('#place-form [data-action="use-location"]'));
  assert.match(await page.run(() => document.querySelector('#place-form')?.innerText || ''), /Use my location/);

  // Reloading keeps the saved location by default.
  await page.goTo(`${origin}/`);
  await page.until(() => document.querySelector('[data-widget="weather"] .box.hours'));
  assert.equal(await page.run(() => document.querySelector('[data-widget="weather"] .box.hours')?.getAttribute('aria-label')), 'Weather in Greenwich');
  assert.equal(await page.run(() => Boolean(document.querySelector('.first-brief'))), false);
  assert.deepEqual(page.problems, []);
});
