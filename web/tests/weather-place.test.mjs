/** Weather place search: server-side Open-Meteo geocoding (up to 5 matches with region & country), Glance & Settings setup, change/remove, and live Brief header update. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import brief from '../server/modules/brief/index.mjs';
import { createWeather } from '../server/modules/brief/weather.mjs';
import choices from '../server/modules/choices/index.mjs';
import start from '../server/modules/start/index.mjs';
import { startServer } from '../server/run-server.mjs';
import { openServerSession } from '../src/adapter/serverAdapter.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn } from './mail-page-helpers.mjs';
import { openPanelTab, showGlanceWidget } from './page-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const HOUR = 3_600_000;

function stubForecast(from = Date.now() - 2 * HOUR) {
  const base = Math.floor(from / HOUR) * HOUR;
  return {
    hourly: {
      time: Array.from({ length: 72 }, (_, n) => (base + n * HOUR) / 1000),
      temperature_2m: Array.from({ length: 72 }, (_, n) => 11 + (n % 5)),
      weather_code: Array.from({ length: 72 }, (_, n) => [0, 2, 3, 61][n % 4]),
      is_day: Array(72).fill(1),
      wind_speed_10m: Array(72).fill(10),
    },
  };
}

const OXFORD_RESULTS = [
  { name: 'Oxford', admin1: 'England', country: 'United Kingdom', latitude: 51.75202, longitude: -1.25773 },
  { name: 'Oxford', admin1: 'Ohio', country: 'United States', latitude: 39.507, longitude: -84.74523 },
  { name: 'Oxford', admin1: 'Mississippi', country: 'United States', latitude: 34.3665, longitude: -89.51925 },
  { name: 'Oxford', admin1: 'Alabama', country: 'United States', latitude: 33.61427, longitude: -85.83497 },
  { name: 'Oxford', admin1: 'North Carolina', country: 'United States', latitude: 36.3107, longitude: -78.59083 },
  { name: 'Oxford', admin1: 'Nova Scotia', country: 'Canada', latitude: 45.7334, longitude: -63.8654 },
  { name: 'Oxford', admin1: 'Canterbury', country: 'New Zealand', latitude: -43.296, longitude: 172.19 },
];

const LYON_RESULTS = [
  { name: 'Lyon', admin1: 'Auvergne-Rhône-Alpes', country: 'France', latitude: 45.74846, longitude: 4.84671 },
  { name: 'Lyon', admin1: 'Mississippi', country: 'United States', latitude: 34.21566, longitude: -90.54232 },
];

function makeStubGeoFetch() {
  const calls = [];
  const fetchFn = async (url, options = {}) => {
    const parsed = new URL(url);
    calls.push({ url: parsed, headers: options.headers || {} });
    if (parsed.hostname === 'geocoding-api.open-meteo.com' && parsed.pathname === '/v1/search') {
      const q = (parsed.searchParams.get('name') || '').toLowerCase();
      const results = q.includes('lyon') ? LYON_RESULTS : q.includes('oxford') ? OXFORD_RESULTS : [];
      return { status: 200, body: Buffer.from(JSON.stringify({ results })), headers: {}, url };
    }
    if (parsed.hostname === 'api.open-meteo.com' && parsed.pathname === '/v1/forecast') {
      return { status: 200, body: Buffer.from(JSON.stringify(stubForecast())), headers: {}, url };
    }
    return { status: 404, body: Buffer.from('{}'), headers: {}, url };
  };
  return { calls, fetchFn };
}

test('findPlaces asks only Open-Meteo geocoding with the typed name and caps at 5 matches with region and country', async () => {
  const stub = makeStubGeoFetch();
  const weather = createWeather(/** @type {any} */ ({ fetchFn: stub.fetchFn, now: () => Date.now() }), { place: () => null, onChange: () => {} });
  const matches = await weather.findPlaces('Oxford');
  assert.equal(matches.length, 5);
  assert.deepEqual(matches[0], { name: 'Oxford', region: 'England, United Kingdom', latitude: 51.8, longitude: -1.3 });
  assert.deepEqual(matches[1], { name: 'Oxford', region: 'Ohio, United States', latitude: 39.5, longitude: -84.7 });

  assert.equal(stub.calls.length, 1);
  const [{ url, headers }] = stub.calls;
  assert.equal(url.hostname, 'geocoding-api.open-meteo.com');
  assert.equal(url.pathname, '/v1/search');
  assert.equal(url.searchParams.get('name'), 'Oxford');
  assert.equal(url.searchParams.get('count'), '5');
  assert.deepEqual([...url.searchParams.keys()].sort(), ['count', 'format', 'language', 'name']);
  assert.deepEqual(Object.keys(headers), ['Accept']);
});

test('headless browser: type a town in Glance and Settings, store locally, change and remove, and fill Brief header without reload', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const dataDir = await tempDir(t);
  await createConfigFile(dataDir).write({ format: CONFIG_FORMAT, ai: { type: 'none' }, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds: [] });
  const stub = makeStubGeoFetch();
  const running = await startServer({ dataDir, port: 0, fetchFn: stub.fetchFn, modules: [choices, aiStandIn(), brief, start], refreshInBackground: false });
  t.after(() => running.close());
  const { origin, hash } = new URL(running.url);
  const send = (pathname, options = {}) => fetch(`${origin}${pathname}`, { ...options, headers: { ...options.headers, ...(options.method === 'POST' ? { Origin: origin } : {}) } });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: send });
  const browser = await openBrowser();
  t.after(() => browser.close());

  const before = `
    sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)});
    window.__externalFetches = [];
    const __origFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (/open-meteo/i.test(url)) window.__externalFetches.push(url);
      return __origFetch(input, init);
    };
  `;
  const page = await browser.page(`${origin}/`, { width: 1440, height: 900, before });

  // Brief header has no weather before a place is chosen.
  assert.equal(await page.run(() => Boolean(document.querySelector('.bh-w, .brief-weather'))), false);

  // Open Glance panel and add Weather widget.
  await openPanelTab(page, 'glance');
  await showGlanceWidget(page, 'Weather');
  await page.until(() => document.querySelector('[data-widget="weather"] form[data-form="place-form"] input[name="name"]'));

  assert.equal(stub.calls.length, 0, "opening Glance before entering a place makes no weather requests");

  // Search for Oxford directly inside the Glance weather widget.
  await page.run(() => {
    const input = document.querySelector('[data-widget="weather"] input[name="name"]');
    input.focus();
    input.value = 'Oxford';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.click('[data-widget="weather"] form[data-form="place-form"] button[type="submit"]');
  await page.until(() => document.querySelectorAll('[data-widget="weather"] [data-action="choose-place"]').length === 5);

  const matchTexts = await page.run(() => [...document.querySelectorAll('[data-widget="weather"] [data-action="choose-place"]')].map((el) => el.innerText.replace(/\s+/g, ' ').trim()));
  assert.equal(matchTexts.length, 5);
  assert.match(matchTexts[0], /Oxford.*England, United Kingdom/);
  assert.match(matchTexts[1], /Oxford.*Ohio, United States/);
  assert.deepEqual(await page.run(() => window.__externalFetches), [], 'browser never calls Open-Meteo directly');

  // Pick Oxford, England and verify Glance widget AND Brief header fill WITHOUT a reload.
  await page.click('[data-widget="weather"] [data-action="choose-place"][data-at="0"]');
  await page.until(() => document.querySelector('[data-widget="weather"] .big1, [data-widget="weather"] .box.hours'));
  assert.match(await page.run(() => document.querySelector('[data-widget="weather"]').innerText), /Oxford[\s\S]*°/);
  await page.until(() => /Oxford/.test(document.querySelector('.bh, .brief-head, .brief-masthead')?.innerText || '') && /°/.test(document.querySelector('.bh, .brief-head, .brief-masthead')?.innerText || ''));

  const savedOxford = JSON.parse(await fs.readFile(path.join(dataDir, 'modules', 'brief.json'), 'utf8'));
  assert.deepEqual(savedOxford.place, { name: 'Oxford', region: 'England, United Kingdom', latitude: 51.8, longitude: -1.3 });

  // Open Settings, search "weather", change place to Lyon, and remove it.
  await page.goTo(`${origin}/settings`);
  await page.until(() => document.querySelector('#settings-search'));
  await page.run(() => {
    const search = document.querySelector('#settings-search');
    search.value = 'weather';
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.until(() => document.querySelector('.setting-open[data-id="modules.weather"]'));
  await page.click('.setting-open[data-id="modules.weather"]');
  await page.until(() => document.querySelector('#place-form input[name="name"]'));
  assert.match(await page.run(() => document.querySelector('#setting-modules\\.weather').innerText), /Oxford, England, United Kingdom/);

  await page.run(() => {
    const input = document.querySelector('#place-form input[name="name"]');
    input.value = 'Lyon';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.click('#place-form button[type="submit"]');
  await page.until(() => document.querySelectorAll('#setting-modules\\.weather [data-action="choose-place"]').length === 2);
  await page.click('#setting-modules\\.weather [data-action="choose-place"][data-at="0"]');
  await page.until(() => !document.querySelector('#setting-modules\\.weather [data-action="choose-place"]') && /Lyon, Auvergne-Rhône-Alpes, France/.test(document.querySelector('#setting-modules\\.weather')?.innerText || ''));

  const readSavedPlace = async (wantedName) => {
    let saved = null;
    for (let i = 0; i < 40; i += 1) {
      saved = JSON.parse(await fs.readFile(path.join(dataDir, 'modules', 'brief.json'), 'utf8'));
      if ((saved.place?.name ?? null) === wantedName) return saved.place;
      await new Promise((r) => setTimeout(r, 50));
    }
    return saved?.place;
  };
  assert.deepEqual(await readSavedPlace('Lyon'), { name: 'Lyon', region: 'Auvergne-Rhône-Alpes, France', latitude: 45.7, longitude: 4.8 });

  await page.click('#setting-modules\\.weather [data-action="remove-place"]');
  await page.until(() => !document.querySelector('#setting-modules\\.weather [data-action="remove-place"]'));
  assert.equal(await readSavedPlace(null), null);
  assert.deepEqual(page.problems, []);
});
