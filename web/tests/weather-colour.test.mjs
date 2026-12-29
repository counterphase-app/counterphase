/** The sky behind the weather card: one for each condition by day and night, readable in every theme, and off with its switch. Invented data only. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { createAiModule } from '../server/modules/ai/index.mjs';
import brief from '../server/modules/brief/index.mjs';
import { readForecastDetails } from '../server/modules/brief/weather.mjs';
import choices from '../server/modules/choices/index.mjs';
import layout from '../server/modules/layout/index.mjs';
import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { startServer } from '../server/run-server.mjs';
import { designGlanceWidgets } from '../src/design/glance.js';
import { temperatureStyle, weatherSky } from '../src/panel/weatherColour.js';
import { SETTINGS, sectionOf } from '../src/places/settings/table.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPanelTab } from './page-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const SHOTS_DIR = process.env.LOOK_SHOTS_DIR || '';
const HOUR = 3_600_000;
const NOON = new Date(2026, 11, 22, 12).getTime();

test('a sky for every condition by day and by night, and at sunrise and sunset', () => {
  const skies = (isDay) => Object.fromEntries(['clear', 'partly', 'cloudy', 'fog', 'drizzle', 'rain', 'snow', 'storm'].map((sky) => [sky, weatherSky({ now: { sky, isDay } }, { at: NOON })]));
  assert.deepEqual(skies(true), { clear: 'clear', partly: 'partly', cloudy: 'cloudy', fog: 'fog', drizzle: 'rain', rain: 'rain', snow: 'snow', storm: 'storm' });
  assert.deepEqual(skies(false), { clear: 'clear-night', partly: 'cloudy-night', cloudy: 'cloudy-night', fog: 'cloudy-night', drizzle: 'cloudy-night', rain: 'cloudy-night', snow: 'cloudy-night', storm: 'storm' });

  // Without the forecast's own flag, 7 to 19 o'clock here is day.
  const at = (hour) => weatherSky({ now: { sky: 'clear' } }, { at: new Date(2026, 11, 22, hour).getTime() });
  assert.deepEqual([6, 7, 18, 19].map(at), ['clear-night', 'clear', 'clear', 'clear-night']);

  const near = (sky, minutes) => weatherSky({ now: { sky, isDay: true }, sun: [NOON] }, { at: NOON + minutes * 60_000 });
  assert.deepEqual([-46, -45, 0, 45, 46].map((minutes) => near('clear', minutes)), ['clear', 'twilight', 'twilight', 'twilight', 'clear']);
  assert.equal(near('rain', 0), 'rain');
  assert.equal(weatherSky(null), '');
  assert.deepEqual(readForecastDetails({ hourly: {}, daily: { sunrise: [100, null], sunset: [200, 'late'] } }).sun, [100_000, 200_000]);
});

/** The weather as the server hands it over. */
function forecast(sky, isDay, degrees, at = Date.now()) {
  const isLight = (one) => new Date(one).getHours() >= 8 && new Date(one).getHours() < 17;
  const hour = (n) => ({ at: at + n * HOUR, degrees: degrees - n / 2, sky, isDay: n ? isLight(at + n * HOUR) : isDay, isWindy: false, rainChance: 20 });
  return {
    place: 'Your area', now: { ...hour(0), feelsLike: degrees - 3 }, hours: [hour(0), hour(3)], ahead: [hour(3)],
    today: { high: degrees + 1, low: degrees - 5 }, yesterday: { high: degrees - 2, low: degrees - 6 },
    dayHours: Array.from({ length: 24 }, (_, n) => hour(n)).filter((one) => new Date(one.at).getDate() === new Date(at).getDate()),
    tomorrow: { high: degrees + 2, low: degrees - 4, sky: 'partly', isDay: true, rainChance: 40 },
  };
}

test('the card and its folded line carry the sky; the switch in Settings takes it away', () => {
  const html = (more = {}, folded = []) => designGlanceWidgets({
    isReadOnly: false, places: [], items: [], podcast: {}, panel: { order: ['weather'], folded, editing: false, widgetOptions: {} },
    server: { brief: { choices: { place: { name: 'Your area' }, unit: 'c', ...more }, weather: forecast('rain', true, 9, NOON) } },
  });
  assert.match(html(), /data-widget="weather" data-sky="rain"/);
  assert.match(html({}, ['weather']), /data-sky="rain"[\s\S]*class="wx-line">[\s\S]*<b>9°<\/b><span>Rain<\/span>/);
  for (const folded of [[], ['weather']]) assert.doesNotMatch(html({ weatherColour: false }, folded), /data-widget="weather" data-sky|wx-line/);

  const setting = SETTINGS.find(({ id }) => id === 'modules.weatherColour');
  assert.equal(sectionOf(setting.id), 'widgets');
  assert.deepEqual([{}, { weatherColour: true }, { weatherColour: false }].map((one) => setting.control.value({ server: { brief: { choices: one } } })), [true, true, false]);
});

test('browser: every text on every sky has a contrast of 4.5 in all themes, every mark 3', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  let weather = forecast('clear', true, 21);
  const withWeather = {
    ...brief,
    async start(ctx) {
      const started = await brief.start(ctx);
      return { ...started, status: (...args) => ({ ...started.status(...args), weather }) };
    },
  };
  const dataDir = await tempDir(t);
  await createConfigFile(dataDir).write({ format: CONFIG_FORMAT, ai: { type: 'none' }, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds: [] });
  const server = await startServer({
    dataDir, port: 0, fetchFn: async () => { throw new Error('Network disabled'); }, refreshInBackground: false, onWarning: () => {},
    modules: [choices, createAiModule({ detect: async () => ({ clis: [], local: [] }), checkKey: async () => {} }), layout, withWeather],
  });
  t.after(() => server.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(server.url, { width: 1440, height: 900, scale: 2 });
  await page.until(() => document.querySelector('.hd'));
  await page.run(async () => {
    const answer = await fetch('/api/brief/choices', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Counterphase-Token': sessionStorage.getItem('counterphase.web.server.token.v1') },
      body: JSON.stringify({ place: { name: 'Your area', region: '', latitude: 51.8, longitude: -1.3 }, panel: { order: ['weather', 'clocks'], folded: [] } }),
    });
    if (!answer.ok) throw new Error(`${answer.status} ${await answer.text()}`);
  });
  await page.reload();
  await page.until(() => document.querySelector('.hd'));
  await openPanelTab(page, 'glance');
  await page.until(() => document.querySelector('.wd[data-sky="clear"] .wx'));

  const css = await fs.readFile(new URL('../src/panel/weather-colour.css', import.meta.url), 'utf8');
  const skies = [...new Set([...css.matchAll(/\.wd\[data-sky='([a-z-]+)'\] \{/g)].map(([, sky]) => sky))];
  assert.equal(skies.length, 10);
  const hues = [-5, 15, 30].map((celsius) => temperatureStyle(celsius).slice(' style="'.length, -1));
  for (const theme of ['', 'mist', 'dark', 'harbour']) {
    const low = await page.run((name, all, styles) => {
      const app = document.querySelector('.wd[data-sky]').closest('.app');
      app.classList.remove('mist', 'dark', 'harbour');
      if (name) app.classList.add(name);
      const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
      const rgb = (colour) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = colour; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3); };
      const light = (parts) => parts.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const contrast = (a, b) => { const [dark, bright] = [light(a), light(b)].sort((x, y) => x - y); return (bright + 0.05) / (dark + 0.05); };
      const card = document.querySelector('.wd[data-sky]');
      const number = card.querySelector('.wx-deg');
      const kept = [card.dataset.sky, number.getAttribute('style')];
      const problems = [];
      for (const sky of all) {
        card.dataset.sky = sky;
        const token = (one) => rgb(getComputedStyle(card).getPropertyValue(one).trim());
        const [top, bottom] = [token('--sky-a'), token('--sky-b')];
        const grounds = [0, 0.25, 0.5, 0.75, 1].map((share) => top.map((v, i) => v + (bottom[i] - v) * share));
        const check = (what, colour, least) => {
          const worst = Math.min(...grounds.map((ground) => contrast(colour, ground)));
          if (worst < least) problems.push(`${sky} ${what} ${worst.toFixed(2)}`);
        };
        for (const one of [card, ...card.querySelectorAll('*')]) {
          if ([...one.childNodes].some((node) => node.nodeType === 3 && node.data.trim())) check(one.className || one.tagName, rgb(getComputedStyle(one).color), 4.5);
        }
        for (const style of styles) { number.setAttribute('style', style); check(`degrees ${style}`, rgb(getComputedStyle(number).color), 4.5); }
        for (const tone of ['sun', 'moon', 'cloud', 'rain', 'thunder', 'snow', 'fog']) check(tone, token(`--wx-${tone}`), 3);
        if (name === 'dark' && grounds.some((ground) => light(ground) > 0.12)) problems.push(`${sky} is bright on a dark page`);
      }
      [card.dataset.sky] = kept;
      number.setAttribute('style', kept[1] || '');
      return problems;
    }, theme, skies, hues);
    assert.deepEqual(low, [], theme || 'paper');
  }

  if (SHOTS_DIR) {
    for (const [name, theme, sky, isDay, degrees] of [
      ['weather-clear-day-light', '', 'clear', true, 21], ['weather-rain-light', '', 'rain', true, 9],
      ['weather-clear-night-light', '', 'clear', false, 3], ['weather-clear-night-black', 'black', 'clear', false, 3], ['weather-clear-day-black', 'black', 'clear', true, 21],
    ]) {
      weather = forecast(sky, isDay, degrees, new Date().setHours(isDay ? 9 : 17, 0, 0, 0));
      await page.reload();
      await page.until(() => document.querySelector('.wd[data-sky] .wx'));
      await page.run((dark) => { document.documentElement.dataset.theme = dark || 'light'; document.querySelectorAll('.app').forEach((one) => one.classList.toggle('dark', Boolean(dark))); }, theme);
      await page.run(() => document.fonts.ready.then(() => new Promise((resolve) => setTimeout(resolve, 200))));
      await page.picture(path.join(SHOTS_DIR, `${name}.png`));
    }
    await page.click('[data-widget="weather"] .wh');
    await page.until(() => document.querySelector('.wd.is-folded .wx-line'));
    await page.run(() => { document.documentElement.dataset.theme = 'light'; document.querySelectorAll('.app').forEach((one) => one.classList.remove('dark')); });
    await page.picture(path.join(SHOTS_DIR, 'weather-folded-light.png'));
  }
  assert.deepEqual(page.problems, []);
});
