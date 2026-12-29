/**
 * Glance Weather widget verification:
 * - Loopback HTTP stand-in for Open-Meteo (one request per refresh with current, hourly, daily, past_days=1, forecast_days=2;
 *   only rounded coordinates leave the server).
 * - Server parsing of full, partial/old, and malformed Open-Meteo answers.
 * - Pure comparison and change-sentence rules (including °C/°F and 24h/12h locales).
 * - Backward compatibility with old cached answers.
 * - Headless Chrome verification at 1280 and 1440 in light (Paper) and dark (Ink) themes,
 *   checking compact height (~<= 170px expanded), single-line collapsed state, and screenshots.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import brief from '../server/modules/brief/index.mjs';
import { aheadOf, createWeather, readForecast, readForecastDetails, readPlace } from '../server/modules/brief/weather.mjs';
import choices from '../server/modules/choices/index.mjs';
import start from '../server/modules/start/index.mjs';
import { startServer } from '../server/run-server.mjs';
import { openServerSession } from '../src/adapter/serverAdapter.js';
import { designGlanceWidgets } from '../src/design/glance.js';
import { renderWeather, weatherBand } from '../src/panel/dayWidgets.js';
import { temperatureHue, temperatureStyle, weatherIcon, weatherKind } from '../src/panel/weatherColour.js';
import {
  compareWithYesterday,
  describeTodayChange,
  feelsLikeText,
  formatWeatherHour,
  hasRichForecast,
  selectNextHours,
  tomorrowSummary,
  weatherPlaceTitle,
} from '../src/panel/weatherSummary.js';
import { renderBoardHeader } from '../src/places/brief/board.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn } from './mail-page-helpers.mjs';
import { openPanelTab, showGlanceWidget } from './page-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const HOUR = 3_600_000;
const SHOTS_DIR = process.env.WEATHER_SHOTS_DIR || '';

/** Build a synthetic Open-Meteo forecast covering yesterday, today and tomorrow around `nowMs`. */
function buildStandInForecast(nowMs, {
  yesterdayHigh = 6,
  yesterdayLow = 2,
  todayHigh = 9,
  todayLow = 4,
  tomorrowHigh = 11,
  tomorrowLow = 5,
  tomorrowCode = 61,
  tomorrowRain = 65,
  nowTemp = 6.2,
  nowFeels = 3.1,
  nowCode = 2,
  rainFromHour = 15,
} = {}) {
  const d = new Date(nowMs);
  const yStart = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 0, 0, 0, 0).getTime();
  const tStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
  const mStart = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();

  const utcMidnight = (ms) => {
    const dt = new Date(ms);
    return Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()) / 1000;
  };

  const hours = [];
  for (let i = 0; i < 72; i += 1) {
    const at = yStart + i * HOUR;
    const h = new Date(at).getHours();
    const isToday = at >= tStart && at < mStart;
    const isTomorrow = at >= mStart;
    const deg = isTomorrow
      ? tomorrowLow + ((tomorrowHigh - tomorrowLow) * Math.max(0, Math.sin(((h - 6) / 14) * Math.PI)))
      : isToday
        ? (h === d.getHours() ? nowTemp : todayLow + ((todayHigh - todayLow) * Math.max(0, Math.sin(((h - 6) / 14) * Math.PI))))
        : yesterdayLow + ((yesterdayHigh - yesterdayLow) * Math.max(0, Math.sin(((h - 6) / 14) * Math.PI)));
    const code = isToday ? (h >= rainFromHour && h <= rainFromHour + 3 ? 61 : 2) : isTomorrow ? tomorrowCode : 3;
    const rain = isToday ? (h >= rainFromHour && h <= rainFromHour + 3 ? 75 : 10) : isTomorrow ? tomorrowRain : 15;
    hours.push({
      time: Math.floor(at / 1000),
      temp: Math.round(deg * 10) / 10,
      feels: Math.round((deg - 2.6) * 10) / 10,
      code,
      isDay: h >= 8 && h < 16 ? 1 : 0,
      wind: 14,
      rain,
    });
  }

  return {
    current: {
      time: Math.floor(nowMs / 1000),
      temperature_2m: nowTemp,
      apparent_temperature: nowFeels,
      weather_code: nowCode,
      is_day: d.getHours() >= 8 && d.getHours() < 16 ? 1 : 0,
      wind_speed_10m: 16,
    },
    hourly: {
      time: hours.map((h) => h.time),
      temperature_2m: hours.map((h) => h.temp),
      apparent_temperature: hours.map((h) => h.feels),
      weather_code: hours.map((h) => h.code),
      is_day: hours.map((h) => h.isDay),
      wind_speed_10m: hours.map((h) => h.wind),
      precipitation_probability: hours.map((h) => h.rain),
    },
    daily: {
      time: [utcMidnight(yStart), utcMidnight(tStart), utcMidnight(mStart)],
      temperature_2m_max: [yesterdayHigh, todayHigh, tomorrowHigh],
      temperature_2m_min: [yesterdayLow, todayLow, tomorrowLow],
      weather_code: [3, 61, tomorrowCode],
      precipitation_probability_max: [20, 75, tomorrowRain],
    },
  };
}

/** Real loopback HTTP server standing in for Open-Meteo forecast & geocoding endpoints. */
async function startOpenMeteoStandIn(t, { forecastBody }) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    requests.push({ path: parsed.pathname, params: Object.fromEntries(parsed.searchParams), headers: req.headers });
    res.setHeader('Content-Type', 'application/json');
    if (parsed.pathname === '/v1/forecast') {
      const payload = typeof forecastBody === 'function' ? forecastBody(parsed) : forecastBody;
      res.end(JSON.stringify(payload));
      return;
    }
    if (parsed.pathname === '/v1/search') {
      res.end(JSON.stringify({
        results: [{ name: 'Oxford', admin1: 'England', country: 'United Kingdom', latitude: 51.752, longitude: -1.257 }],
      }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());

  const fetchFn = async (url, options = {}) => {
    const original = new URL(url);
    assert.ok(
      original.hostname === 'api.open-meteo.com' || original.hostname === 'geocoding-api.open-meteo.com',
      `unexpected external host: ${original.hostname}`,
    );
    const localUrl = `http://127.0.0.1:${port}${original.pathname}${original.search}`;
    const response = await fetch(localUrl, { headers: options.headers, signal: options.signal });
    const body = Buffer.from(await response.arrayBuffer());
    return { status: response.status, body, headers: Object.fromEntries(response.headers), url };
  };

  return { requests, fetchFn };
}

test('server weather sends one Open-Meteo request (current, hourly, daily, past_days=1, forecast_days=2) with rounded coordinates only and handles missing fields', async (t) => {
  const now = new Date(2026, 11, 22, 9, 15, 0, 0).getTime();
  const standIn = await startOpenMeteoStandIn(t, { forecastBody: buildStandInForecast(now) });
  const place = readPlace({ name: 'Oxford', region: 'England, United Kingdom', latitude: 51.75202, longitude: -1.25773 });
  const weather = createWeather(/** @type {any} */ ({ fetchFn: standIn.fetchFn, now: () => now }), { place: () => place, onChange: () => {} });

  await weather.soon();
  assert.equal(standIn.requests.length, 1, 'must make exactly one Open-Meteo request');
  const [{ path: reqPath, params }] = standIn.requests;
  assert.equal(reqPath, '/v1/forecast');
  assert.equal(params.latitude, '51.8');
  assert.equal(params.longitude, '-1.3');
  assert.equal(params.past_days, '1');
  assert.equal(params.forecast_days, '2');
  assert.match(params.current, /apparent_temperature/);
  assert.match(params.hourly, /precipitation_probability/);
  assert.match(params.daily, /temperature_2m_max/);
  assert.doesNotMatch(JSON.stringify(params), /Oxford/);

  const read = weather.read(now);
  assert.equal(read.place, 'Oxford');
  assert.equal(read.now.degrees, 6.2);
  assert.equal(read.now.feelsLike, 3.1);
  assert.deepEqual(read.today, { high: 9, low: 4, sky: 'rain', rainChance: 75 });
  assert.deepEqual(read.yesterday, { high: 6, low: 2 });
  assert.deepEqual(read.tomorrow, { high: 11, low: 5, sky: 'rain', isDay: true, rainChance: 65 });
  assert.ok(read.dayHours.length >= 12, `expected remaining hours through midnight, got ${read.dayHours.length}`);

  // Missing optional fields (partial / old-shape stand-in response) parse cleanly with no error
  const partial = readForecastDetails({
    hourly: {
      time: [Math.floor(now / 1000)],
      temperature_2m: [7.4],
      weather_code: [0],
    },
  });
  assert.equal(partial.hours.length, 1);
  assert.equal(partial.hours[0].degrees, 7.4);
  assert.equal(partial.hours[0].feelsLike, undefined);
  assert.equal(partial.hours[0].rainChance, undefined);
  assert.equal(partial.current, null);
  assert.deepEqual(partial.daily, []);

  // Malformed response still drops cleanly
  assert.deepEqual(readForecast(null), []);
  assert.deepEqual(readForecastDetails({ current: { temperature_2m: 'bad' }, daily: { time: 'nope' }, hourly: {} }), { hours: [], current: null, daily: [] });

  // aheadOf without daily still omits yesterday cleanly
  const bare = aheadOf(partial.hours, 0, now);
  assert.equal(bare.yesterday, undefined);
  assert.equal(bare.today, undefined);
});

test('pure weather summary functions: comparison, feels-like, change sentences, hourly strip, tomorrow, units and 24h/12h time', () => {
  // Vs yesterday comparison
  assert.equal(compareWithYesterday(11, 8, 'c'), '3° warmer than yesterday');
  assert.equal(compareWithYesterday(6, 10, 'c'), '4° cooler than yesterday');
  assert.equal(compareWithYesterday(9, 8.4, 'c'), 'About the same as yesterday');
  assert.equal(compareWithYesterday(9, 9, 'c'), 'About the same as yesterday');
  assert.equal(compareWithYesterday(10, 8, 'f'), '4° warmer than yesterday'); // 50°F vs 46°F
  assert.equal(compareWithYesterday(undefined, 8, 'c'), '');

  // Feels-like threshold (>= 2° difference in displayed unit)
  assert.equal(feelsLikeText({ degrees: 6, feelsLike: 4 }, 'c'), 'Feels like 4°');
  assert.equal(feelsLikeText({ degrees: 6, feelsLike: 5 }, 'c'), '');
  assert.equal(feelsLikeText({ degrees: 6, feelsLike: 6.4 }, 'c'), '');
  assert.equal(feelsLikeText({ degrees: 10, feelsLike: 8 }, 'f'), 'Feels like 46°'); // 50°F vs 46°F
  assert.equal(feelsLikeText({ degrees: 6 }, 'c'), '');

  // Time formatting follows 24h / 12h locale preference
  const h15 = new Date(2026, 11, 22, 15, 0, 0, 0).getTime();
  assert.equal(formatWeatherHour(h15, { hour12: false }), '15:00');
  assert.equal(formatWeatherHour(h15, { hour12: true }), '3 pm');

  // Helper to build today's hourly series at local hours
  const makeDay = (specs) => specs.map(([hr, sky, extra = {}]) => ({
    at: new Date(2026, 11, 22, hr, 0, 0, 0).getTime(),
    degrees: 7,
    sky,
    isDay: hr >= 8 && hr < 16,
    isWindy: false,
    rainChance: 10,
    ...extra,
  }));

  // Change sentence: Rain arrives (24h and 12h)
  const rainDay = makeDay([[9, 'clear'], [12, 'partly'], [15, 'rain', { rainChance: 80 }], [18, 'rain']]);
  assert.equal(describeTodayChange(rainDay, rainDay[0], { hour12: false }), 'Rain from 15:00');
  assert.equal(describeTodayChange(rainDay, rainDay[0], { hour12: true }), 'Rain from 3 pm');

  // Change sentence: Rain triggered by precipitation probability >= 50%
  const probRain = makeDay([[10, 'cloudy'], [14, 'cloudy', { rainChance: 60 }], [16, 'cloudy']]);
  assert.equal(describeTodayChange(probRain, probRain[0], { hour12: false }), 'Rain from 14:00');

  // Change sentence: Rain clears later
  const clearingDay = makeDay([[10, 'rain', { rainChance: 80 }], [14, 'rain', { rainChance: 70 }], [18, 'clear', { rainChance: 5 }], [20, 'clear']]);
  assert.equal(describeTodayChange(clearingDay, clearingDay[0], { hour12: false }), 'Clears after 18:00');

  // Change sentence: Wind picks up this evening
  const windyDay = makeDay([[10, 'partly'], [14, 'partly'], [19, 'partly', { isWindy: true, wind: 42 }]]);
  assert.equal(describeTodayChange(windyDay, windyDay[0], { hour12: false }), 'Wind picks up this evening');

  // Steady day: returns empty string (only show sentence when something changes)
  const steadyDay = makeDay([[9, 'clear'], [12, 'clear'], [15, 'partly'], [18, 'clear'], [21, 'clear']]);
  assert.equal(describeTodayChange(steadyDay, steadyDay[0], { hour12: false }), '');

  // Hourly strip: from the next full hour, every 2 hours, on into tomorrow; the first hour after midnight carries the mark
  const from = (hr, min, count = 24) => ({
    nowAt: new Date(2026, 11, 22, hr, min).getTime(),
    hours: Array.from({ length: count }, (_, n) => ({ at: new Date(2026, 11, 22, hr + n).getTime(), degrees: 7, sky: 'clear' })),
  });
  const stripAt = (hr, min, count) => {
    const { hours, nowAt } = from(hr, min, count);
    return selectNextHours(hours, nowAt).map((h) => `${new Date(h.at).getHours()}${h.isNextDay ? '*' : ''}`).join(' ');
  };
  assert.equal(stripAt(9, 0), '10 12 14 16 18');
  assert.equal(stripAt(14, 0), '15 17 19 21 23');
  assert.equal(stripAt(21, 50), '22 0* 2 4 6');
  assert.equal(stripAt(22, 10), '23 1* 3 5 7');
  assert.equal(stripAt(23, 5), '0* 2 4 6 8');
  assert.equal(stripAt(21, 50, 4), '22 0*', 'only what the forecast has');
  assert.deepEqual(selectNextHours([], 0), []);

  // Tomorrow summary: rain chance shown only at >= 30%
  assert.deepEqual(tomorrowSummary({ high: 11, low: 5, sky: 'rain', rainChance: 30 }, 'c'), {
    icon: 'rain', name: 'Rain', high: '11°', low: '5°', rainChance: 30,
  });
  assert.equal(tomorrowSummary({ high: 11, low: 5, sky: 'partly', rainChance: 29 }, 'c').rainChance, null);

  // Header place name: town chosen wins over "Your area"
  assert.equal(weatherPlaceTitle({ server: { brief: { choices: { place: { name: 'Oxford' } }, weather: { place: 'Your area' } } } }), 'Oxford');
  assert.equal(weatherPlaceTitle({ server: { brief: { choices: { place: { name: 'Your area' } }, weather: { place: 'Your area' } } } }), 'Your area');
  assert.equal(weatherPlaceTitle({ server: { brief: { choices: {}, weather: null } } }), 'Weather');
});

test('old cached weather without new fields renders as the simple widget with zero errors, and Brief weatherBand shares data', () => {
  const at = new Date(2026, 11, 22, 9, 0, 0, 0).getTime();
  const oldCached = {
    place: 'Bergen',
    hours: [
      { at, degrees: 6, sky: 'clear', isDay: false, isWindy: false },
      { at: at + 3 * HOUR, degrees: 7, sky: 'partly', isDay: true, isWindy: false },
    ],
  };
  assert.equal(hasRichForecast(oldCached), false);

  const state = {
    isReadOnly: false,
    places: [],
    items: [],
    podcast: { currentId: null, playingId: null },
    panel: { order: ['weather'], folded: [], editing: false, widgetOptions: {} },
    server: { brief: { choices: { place: { name: 'Bergen', latitude: 60.4, longitude: 5.3 }, unit: 'c' }, weather: oldCached } },
  };
  const classicHtml = renderWeather(state);
  assert.match(classicHtml, /class="box hours"/);
  assert.match(classicHtml, /6°/);

  const designHtml = designGlanceWidgets(state);
  assert.match(designHtml, /Bergen/);
  assert.match(designHtml, /class="big1">6°<\/div>/);
  assert.match(designHtml, /Clear/);
  assert.doesNotMatch(designHtml, /class="wx"/);

  // Brief weatherBand uses the same forecast without a second request and exposes `change`
  const richForecast = buildStandInForecast(at);
  const parsed = readForecastDetails(richForecast);
  const first = parsed.hours.findIndex((h) => h.at <= at && at < h.at + HOUR);
  const richWeather = { place: 'Oxford', hours: parsed.hours.slice(first, first + 5), ...aheadOf(parsed.hours, first, at, { current: parsed.current, daily: parsed.daily, fetchedAt: at }) };
  const band = weatherBand({ server: { brief: { choices: { place: { name: 'Oxford' }, unit: 'c' }, weather: richWeather } } }, { hour12: false });
  assert.equal(band.place, 'Oxford');
  assert.equal(band.change, 'Rain from 15:00');
  assert.equal(band.tomorrow.rainChance, 65);
});

test('headless Chrome: Glance weather widget at 1280 and 1440 in light (Paper) and dark (Ink) themes, compact height and one-line collapsed state', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const dataDir = await tempDir(t);
  await createConfigFile(dataDir).write({ format: CONFIG_FORMAT, ai: { type: 'none' }, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds: [] });

  // Build forecast anchored to current local time, ensuring a mid-day hour shift so both strip and change sentence render.
  const now = new Date();
  const currentHr = now.getHours();
  const rainFromHour = currentHr <= 19 ? Math.min(22, currentHr + 3) : 23;
  const standIn = await startOpenMeteoStandIn(t, {
    forecastBody: () => buildStandInForecast(Date.now(), {
      yesterdayHigh: 6,
      todayHigh: 9,
      todayLow: 4,
      tomorrowHigh: 11,
      tomorrowLow: 5,
      tomorrowCode: 61,
      tomorrowRain: 65,
      nowTemp: 6.2,
      nowFeels: 3.1,
      nowCode: 2,
      rainFromHour,
    }),
  });

  const running = await startServer({
    dataDir,
    port: 0,
    fetchFn: standIn.fetchFn,
    modules: [choices, aiStandIn(), brief, start],
    refreshInBackground: false,
  });
  t.after(() => running.close());

  const { origin, hash } = new URL(running.url);
  const send = (pathname, options = {}) => fetch(`${origin}${pathname}`, {
    ...options,
    headers: { ...options.headers, ...(options.method === 'POST' ? { Origin: origin } : {}) },
  });
  const token = await openServerSession({ launchCode: hash.slice('#cap='.length), fetchFn: send });

  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  t.after(() => browser.close());
  const page = await browser.page(`${origin}/brief`, {
    width: 1440,
    height: 900,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)});`,
  });

  await openPanelTab(page, 'glance');
  await showGlanceWidget(page, 'Weather');
  await page.until(() => document.querySelector('[data-widget="weather"] form[data-form="place-form"] input[name="name"]'));

  // Search for Oxford via the real Glance UI and pick it -> triggers loopback geocoding + single forecast request
  await page.run(() => {
    const input = document.querySelector('[data-widget="weather"] input[name="name"]');
    input.focus();
    input.value = 'Oxford';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.click('[data-widget="weather"] form[data-form="place-form"] button[type="submit"]');
  await page.until(() => document.querySelector('[data-widget="weather"] [data-action="choose-place"]'));
  await page.click('[data-widget="weather"] [data-action="choose-place"][data-at="0"]');
  await page.until(() => document.querySelector('[data-widget="weather"] .wx'));
  // Exit Glance edit mode if open so screenshots show the normal resting widget state
  await page.run(() => {
    const done = [...document.querySelectorAll('.ask button')].find((b) => b.textContent.trim() === 'Done');
    done?.click();
  });
  await page.run(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.equal(standIn.requests.filter((r) => r.path === '/v1/forecast').length, 1, 'only one Open-Meteo forecast request');

  const setTheme = async (label, expectedDark) => {
    await page.run(() => {
      if (!document.querySelector('.pals')) document.querySelector('.hd .hd-settings')?.click();
    });
    await page.until(() => document.querySelector('.pals button'));
    await page.run((name) => {
      const btn = [...document.querySelectorAll('.pals button')].find((b) => b.textContent.trim() === name);
      btn?.click();
    }, label);
    await page.until((dark) => {
      const app = document.querySelector('.app.route-design');
      return app && app.classList.contains('dark') === dark;
    }, expectedDark);
    await page.run(() => {
      if (document.querySelector('.pals')) document.querySelector('.hd .hd-settings')?.click();
    });
  };

  for (const [themeLabel, isDark, themeSlug] of [['Paper', false, 'light'], ['Ink', true, 'dark']]) {
    await setTheme(themeLabel, isDark);
    for (const width of [1280, 1440]) {
      await page.resize(width, 900);
      await page.run(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

      const metrics = await page.run(() => {
        const w = document.querySelector('[data-widget="weather"]');
        const r = w.getBoundingClientRect();
        const headerText = w.querySelector('.wh')?.innerText?.trim() || '';
        return {
          height: Math.round(r.height),
          width: Math.round(r.width),
          overflowX: w.scrollWidth - w.clientWidth,
          headerText,
          text: w.innerText.replace(/\s+/g, ' ').trim(),
          hasFeels: Boolean(w.querySelector('.wx-feels')),
          hasHighLow: Boolean(w.querySelector('.wx-hl')),
          hasVs: Boolean(w.querySelector('.wx-vs')),
          hourCount: w.querySelectorAll('.wx-h').length,
          hasTomorrow: Boolean(w.querySelector('.wx-tom')),
        };
      });

      assert.equal(metrics.headerText, 'Oxford', `${themeLabel}/${width}: header must show town name, not Your area`);
      assert.doesNotMatch(metrics.text, /Your area/);
      assert.match(metrics.text, /6°/);
      assert.ok(metrics.hasFeels, `${themeLabel}/${width}: expected feels-like when diff >= 2°`);
      assert.match(metrics.text, /Feels like 3°/);
      assert.ok(metrics.hasHighLow, `${themeLabel}/${width}: expected today high/low`);
      assert.match(metrics.text, /3° warmer than yesterday/);
      assert.ok(metrics.hasTomorrow, `${themeLabel}/${width}: expected tomorrow line`);
      assert.match(metrics.text, /Tomorrow.*11° \/ 5°.*Rain.*65%/);
      assert.ok(metrics.overflowX <= 1, `${themeLabel}/${width}: horizontal overflow ${metrics.overflowX}px`);
      assert.ok(metrics.height <= 172, `${themeLabel}/${width}: expanded widget height ${metrics.height}px exceeds ~170px budget (${metrics.text})`);

      if (SHOTS_DIR) {
        await fs.mkdir(SHOTS_DIR, { recursive: true });
        await page.picture(path.join(SHOTS_DIR, `weather-${width}-${themeSlug}.png`));
      }
    }
  }

  // Collapsed state keeps one line
  await setTheme('Paper', false);
  await page.resize(1440, 900);
  await page.click('[data-widget="weather"] .wh');
  await page.until(() => document.querySelector('[data-widget="weather"].is-folded'));
  const collapsed = await page.run(() => {
    const w = document.querySelector('[data-widget="weather"]');
    return {
      height: Math.round(w.getBoundingClientRect().height),
      hasBody: Boolean(w.querySelector('.wb')),
      header: w.querySelector('.wh')?.innerText?.trim() || '',
    };
  });
  assert.match(collapsed.header.replace(/\s+/g, ' '), /^Oxford 6° \S/, 'the folded line still says the weather');
  assert.equal(collapsed.hasBody, false);
  assert.ok(collapsed.height <= 56, `collapsed weather widget should be one line (got ${collapsed.height}px)`);

  if (SHOTS_DIR) {
    await page.picture(path.join(SHOTS_DIR, 'weather-1440-light-collapsed.png'));
  }

  // Still only one Open-Meteo forecast call across the entire session (Glance + Brief)
  assert.equal(standIn.requests.filter((r) => r.path === '/v1/forecast').length, 1);
  assert.deepEqual(page.problems, []);
});

test('weather colour: each condition has its own marks, and the temperature hue comes from Celsius whatever the unit', () => {
  const tones = (sky, isDay = true) => [...weatherIcon({ sky, isDay }, 18).matchAll(/class="wi-([a-z]+)"/g)].map(([, tone]) => tone);
  assert.deepEqual(
    Object.fromEntries(['clear', 'partly', 'cloudy', 'fog', 'drizzle', 'rain', 'snow', 'storm'].map((sky) => [sky, tones(sky)])),
    { clear: ['sun'], partly: ['sun', 'cloud'], cloudy: ['cloud'], fog: ['fog'], drizzle: ['cloud', 'rain'], rain: ['cloud', 'rain'], snow: ['cloud', 'snow'], storm: ['thunder', 'sun'] },
  );
  assert.deepEqual([tones('clear', false), tones('partly', false)], [['moon'], ['moon', 'cloud']]);
  assert.equal(weatherKind({ sky: 'clear' }), 'sun', 'a day without isDay counts as day');

  assert.deepEqual([-5, 0, 6, 12, 15, 18, 22, 26, 34].map((c) => [temperatureHue(c).side, temperatureHue(c).strength]), [
    ['cold', 1], ['cold', 1], ['cold', 0.5], ['none', 0], ['none', 0], ['none', 0], ['warm', 0.5], ['warm', 1], ['warm', 1],
  ]);
  assert.equal(temperatureStyle(NaN), '');
  const header = (unit) => renderBoardHeader({
    server: { brief: { choices: { place: { name: 'Selby Quay' }, unit }, weather: { hours: [], now: { degrees: 30, sky: 'clear' }, ahead: [{ at: 0, degrees: -5, sky: 'rain', rainChance: 60 }] } } }, panel: { order: [] },
  }, 0);
  const styles = (html) => html.match(/style="[^"]*"/g);
  assert.match(header('f'), /86°[\s\S]*23°[\s\S]*60%/);
  assert.equal(styles(header('c')).length, 2);
  assert.deepEqual(styles(header('f')), styles(header('c')));
});

test('headless Chrome: the Brief header takes the weather\'s colours in every theme, readable and without moving anything', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const dataDir = await tempDir(t);
  await createConfigFile(dataDir).write({ format: CONFIG_FORMAT, ai: { type: 'none' }, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds: [] });
  // Clear and warm now; then, in the header's five hours: sun, sun and cloud, rain, clear night, cloudy night.
  const standIn = await startOpenMeteoStandIn(t, {
    forecastBody: () => {
      const body = buildStandInForecast(Date.now(), { nowTemp: 27, nowFeels: 27, nowCode: 0, todayHigh: 28, todayLow: 9, tomorrowCode: 95 });
      Object.assign(body.current, { is_day: 1 });
      const after = body.hourly.time.map((at, i) => i).filter((i) => body.hourly.time[i] * 1000 > Date.now() && new Date(body.hourly.time[i] * 1000).getHours() % 3 === 0);
      [[0, 1, 26, 0], [2, 1, 22, 5], [61, 1, 14, 70], [0, 0, 7, 0], [2, 0, 1, 5]].forEach(([code, isDay, degrees, rain], n) => {
        const i = after[n];
        body.hourly.weather_code[i] = code;
        body.hourly.is_day[i] = isDay;
        body.hourly.temperature_2m[i] = degrees;
        body.hourly.precipitation_probability[i] = rain;
      });
      return body;
    },
  });
  const running = await startServer({ dataDir, port: 0, fetchFn: standIn.fetchFn, modules: [choices, aiStandIn(), brief, start], refreshInBackground: false });
  t.after(() => running.close());
  const { origin, hash } = new URL(running.url);
  const token = await openServerSession({
    launchCode: hash.slice('#cap='.length),
    fetchFn: (pathname, options = {}) => fetch(`${origin}${pathname}`, { ...options, headers: { ...options.headers, ...(options.method === 'POST' ? { Origin: origin } : {}) } }),
  });
  const chosen = await fetch(`${origin}/api/brief/choices`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Counterphase-Token': token },
    body: JSON.stringify({ place: { name: 'Selby Quay', region: 'Invented', latitude: 51.8, longitude: -1.3 } }),
  });
  assert.equal(chosen.status, 200);

  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  t.after(() => browser.close());
  const page = await browser.page(`${origin}/brief`, {
    width: 1440, height: 900,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)});`,
  });
  await page.until(() => document.querySelectorAll('.bw .bw-h').length === 5);
  await page.run(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))));

  assert.deepEqual(await page.run(() => [...document.querySelectorAll('.bw .wi')].map((icon) => icon.dataset.sky)), ['sun', 'sun', 'partly', 'rain', 'moon', 'partly-night', 'storm']);
  if (SHOTS_DIR) {
    await fs.mkdir(SHOTS_DIR, { recursive: true });
    await page.picture(path.join(SHOTS_DIR, 'weather-header-light.png'));
  }

  const styles = Object.fromEntries([-5, 15, 30].map((c) => [c, temperatureStyle(c).slice(' style="'.length, -1)]));
  for (const theme of ['', 'mist', 'dark', 'harbour']) {
    const seen = await page.run((name, hues) => {
      for (const one of document.querySelectorAll('.app')) { one.classList.remove('mist', 'dark', 'harbour'); if (name) one.classList.add(name); }
      const app = document.querySelector('.bw').closest('.app');
      const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
      const rgb = (colour) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = colour; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3); };
      const light = (colour) => rgb(colour).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const contrast = (a, b) => { const [low, high] = [light(a), light(b)].sort((x, y) => x - y); return (high + 0.05) / (low + 0.05); };
      const token = (one) => getComputedStyle(app).getPropertyValue(one).trim();
      const marks = {};
      for (const tone of ['sun', 'moon', 'cloud', 'rain', 'thunder']) {
        const mark = document.querySelector(`.bw .wi-${tone}`);
        marks[tone] = rgb(getComputedStyle(mark).stroke).join() === rgb(token(`--wx-${tone}`)).join() && token(`--wx-${tone}`) !== '';
      }
      const number = document.querySelector('.bw-deg');
      const kept = number.getAttribute('style');
      const degrees = Object.entries(hues).map(([, style]) => {
        number.setAttribute('style', style);
        const { color } = getComputedStyle(number);
        return { colour: rgb(color).join(), contrast: Math.min(contrast(color, token('--bg')), contrast(color, token('--r'))) };
      });
      number.setAttribute('style', kept);
      return { marks, degrees };
    }, theme, styles);
    assert.deepEqual(seen.marks, { sun: true, moon: true, cloud: true, rain: true, thunder: true }, theme);
    assert.equal(new Set(seen.degrees.map(({ colour }) => colour)).size, 3, `${theme} ${JSON.stringify(seen.degrees)}`);
    assert.ok(seen.degrees.every(({ contrast }) => contrast >= 4.5), `${theme} ${JSON.stringify(seen.degrees)}`);
  }

  const boxes = () => page.run(() => ['.bh', '.bw', '.bw-now', '.bw-h', '.bw-tom'].flatMap((css) => [...document.querySelectorAll(css)].map((one) => { const { x, y, width, height } = one.getBoundingClientRect(); return [css, x, y, width, height]; })));
  const drawn = await boxes();
  assert.equal(drawn[0][4], 80);
  assert.deepEqual(await page.run(() => {
    const line = document.querySelector('.bh').getBoundingClientRect().bottom;
    return [...document.querySelectorAll('.bw-bar, .bw-rain')].filter((one) => one.getBoundingClientRect().bottom > line).map((one) => one.className);
  }), [], 'bars and drops stay inside the header');
  await page.run(() => document.querySelectorAll('.bw-bar, .bw-rain').forEach((one) => one.remove()));
  assert.deepEqual(await boxes(), drawn, 'the bars and drops take no room');
  assert.deepEqual(page.problems, []);
});

test('headless Chrome: the hourly strip fills the card across midnight, in equal columns, as many hours as the width takes', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const weatherAt = (hour, minute, limit = Infinity) => {
    const at = new Date(2026, 11, 22, hour, minute).getTime();
    const parsed = readForecastDetails(buildStandInForecast(at));
    const first = parsed.hours.findIndex((one) => one.at <= at && at < one.at + HOUR);
    const weather = { place: 'Oxford', hours: parsed.hours.slice(first, first + 5), ...aheadOf(parsed.hours, first, at, { current: parsed.current, daily: parsed.daily, fetchedAt: at }) };
    return { ...weather, nextHours: weather.nextHours.slice(0, limit) };
  };
  let weather = weatherAt(21, 50);
  const withWeather = {
    ...brief,
    async start(ctx) {
      const started = await brief.start(ctx);
      return { ...started, status: (...args) => ({ ...started.status(...args), weather }) };
    },
  };
  const dataDir = await tempDir(t);
  await createConfigFile(dataDir).write({ format: CONFIG_FORMAT, ai: { type: 'none' }, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds: [] });
  const running = await startServer({ dataDir, port: 0, fetchFn: async () => { throw new Error('Network disabled'); }, modules: [choices, aiStandIn(), withWeather, start], refreshInBackground: false, onWarning: () => {} });
  t.after(() => running.close());
  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  t.after(() => browser.close());
  const page = await browser.page(running.url, { width: 1440, height: 900, scale: 2 });
  await page.until(() => document.querySelector('.hd'));
  await page.run(async () => {
    const answer = await fetch('/api/brief/choices', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Counterphase-Token': sessionStorage.getItem('counterphase.web.server.token.v1') },
      body: JSON.stringify({ place: { name: 'Oxford', region: '', latitude: 51.8, longitude: -1.3 }, panel: { order: ['weather'], folded: [] } }),
    });
    if (!answer.ok) throw new Error(`${answer.status}`);
  });
  const show = async (next) => {
    weather = next;
    await page.reload();
    await page.until(() => document.querySelector('.hd'));
    await openPanelTab(page, 'glance');
    await page.until(() => document.querySelector('[data-widget="weather"] .wx-h'));
  };
  const strip = (width) => page.run(async (w) => {
    const card = document.querySelector('[data-widget="weather"]');
    card.style.width = w ? `${w}px` : '';
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const line = card.querySelector('.wx-hours').getBoundingClientRect();
    const slots = [...card.querySelectorAll('.wx-h')].filter((one) => one.getClientRects().length);
    return {
      hours: slots.map((one) => `${one.classList.contains('is-next-day') ? '*' : ''}${one.firstElementChild.innerText.trim()}`),
      skies: slots.map((one) => one.querySelector('.wi').dataset.sky),
      widths: slots.map((one) => one.getBoundingClientRect().width),
      cut: slots.filter((one) => one.firstElementChild.getBoundingClientRect().width > one.getBoundingClientRect().width).length,
      left: slots[0].getBoundingClientRect().left - line.left,
      right: line.right - slots.at(-1).getBoundingClientRect().right,
      height: card.getBoundingClientRect().height,
    };
  }, width);
  const hour = (h) => formatWeatherHour(new Date(2026, 11, 22, h).getTime(), { locale: pageLocale });
  const pageLocale = await page.run(() => navigator.language);

  await show(weather);
  const night = ['22', '24', '26', '28', '30'].map((h) => `${h === '24' ? '*Wed ' : ''}${hour(Number(h))}`);
  for (const [width, count] of [[400, 5], [0, 4], [150, 3]]) {
    const seen = await strip(width);
    const about = `${width} ${JSON.stringify(seen)}`;
    assert.deepEqual(seen.hours, night.slice(0, count).map((words) => (count === 3 ? words.replace('Wed ', '') : words)), about);
    assert.ok(Math.max(...seen.widths) - Math.min(...seen.widths) < 0.5, about);
    assert.ok(seen.left < 1 && seen.right < 1 && seen.cut === 0, about);
    assert.ok(width === 150 || seen.height <= 172, about);
    assert.ok(seen.skies.every((sky) => !['sun', 'partly'].includes(sky)), `night has night's icons ${about}`);
  }
  if (SHOTS_DIR) {
    await fs.mkdir(SHOTS_DIR, { recursive: true });
    await strip(0);
    await page.picture(path.join(SHOTS_DIR, 'weather-strip-2150.png'));
  }
  assert.equal(await page.run(() => document.querySelectorAll('.bw .bw-h').length), 5, 'the header goes on across midnight too');

  await show(weatherAt(9, 0));
  const morning = await strip(400);
  assert.deepEqual(morning.hours, [10, 12, 14, 16, 18].map(hour));

  await show(weatherAt(21, 50, 3));
  const short = await strip(400);
  assert.equal(short.hours.length, 2);
  assert.ok(short.left < 1 && short.right > short.widths[0] * 2, `a short forecast starts at the left ${JSON.stringify(short)}`);
  assert.deepEqual(page.problems, []);
});
