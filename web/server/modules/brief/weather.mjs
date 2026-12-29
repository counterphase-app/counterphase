/**
 * Weather from Open-Meteo, only for a place that the person chose by name or postcode. It hears what they look up, and then
 * only rounded coordinates, at most once an hour while someone looks. Nothing else goes there.
 */
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';

const HOUR_MS = 3_600_000;
const RETRY_MS = 10 * 60_000;
/** Older than this it says nothing about now. */
const MAX_AGE_MS = 12 * HOUR_MS;
/** The hours after now that the side panel shows. */
const STEPS = [0, 3, 6, 9, 12];
/** The Brief's header shows five of the next hours. */
const AHEAD = 5;
/** The Glance strip shows at most five of these, two hours apart, also across midnight. */
const NEXT_HOURS = 10;
const MAX_PLACES = 5;

const PLACES_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const REVERSE_URL = 'https://geocoding-api.open-meteo.com/v1/reverse';
/** Open-Meteo does not know the postcodes of these two countries. Only the first half goes there, which names a district. */
const DISTRICTS_URL = 'https://api.zippopotam.us';
const DISTRICTS = [
  { land: 'gb', name: 'United Kingdom', code: /^([a-z]{1,2}\d[a-z\d]?)(?:\s*\d[a-z]{2})?$/i },
  { land: 'ca', name: 'Canada', code: /^([a-z]\d[a-z])(?:[\s-]*\d[a-z]\d)?$/i },
];
/** 10001-1234 in the United States, 1012 AB in the Netherlands: the number alone is enough. */
const LONG_CODE_RE = /^(\d{4,5})(?:-\d{4}|\s?[a-z]{2})$/i;
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';

/** One decimal is about ten kilometres. */
const rounded = (value) => Math.round(value * 10) / 10;
const isBetween = (value, low, high) => typeof value === 'number' && value >= low && value <= high;
const utcDayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
const localDayKey = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** @returns {{ name: string, region: string, latitude: number, longitude: number } | null} */
export function readPlace(value) {
  const name = typeof value?.name === 'string' ? cleanLine(value.name, 60) : '';
  if (!name || !isBetween(value.latitude, -90, 90) || !isBetween(value.longitude, -180, 180)) return null;
  return { name, region: typeof value.region === 'string' ? cleanLine(value.region, 80) : '', latitude: rounded(value.latitude), longitude: rounded(value.longitude) };
}

/** The codes of the World Meteorological Organization that Open-Meteo uses. */
function skyOf(code) {
  if (code <= 1) return 'clear';
  if (code === 2) return 'partly';
  if (code === 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code >= 95) return 'storm';
  if (code >= 51 && code <= 57) return 'drizzle';
  return 'rain';
}

const clampPercent = (value) => (Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : null);

/** @param {any} answer   Not trusted: what is not a number is left out */
export function readForecast(answer) {
  const {
    time,
    temperature_2m: degrees,
    apparent_temperature: feels,
    weather_code: codes,
    is_day: light,
    wind_speed_10m: wind,
    precipitation_probability: rain,
  } = answer?.hourly || {};
  if (![time, degrees, codes].every(Array.isArray)) return [];
  return time.slice(0, 96).flatMap((at, n) => {
    if (![at, degrees[n], codes[n]].every(Number.isFinite)) return [];
    const entry = {
      at: at * 1000,
      degrees: rounded(degrees[n]),
      sky: skyOf(codes[n]),
      isDay: light?.[n] !== 0,
      isWindy: Number.isFinite(wind?.[n]) && wind[n] >= 35,
    };
    if (Number.isFinite(feels?.[n])) entry.feelsLike = rounded(feels[n]);
    const rainChance = clampPercent(rain?.[n]);
    if (rainChance !== null) entry.rainChance = rainChance;
    if (Number.isFinite(wind?.[n])) entry.wind = rounded(wind[n]);
    return [entry];
  });
}

/**
 * Parses current, hourly and daily fields from one Open-Meteo response. Missing or malformed
 * optional sections are dropped cleanly so partial or older answers never fail.
 * @param {any} answer
 */
export function readForecastDetails(answer) {
  const hours = readForecast(answer);
  const rawCurrent = answer?.current;
  let current = null;
  if (rawCurrent && Number.isFinite(rawCurrent.temperature_2m) && Number.isFinite(rawCurrent.weather_code)) {
    current = {
      at: Number.isFinite(rawCurrent.time) ? rawCurrent.time * 1000 : null,
      degrees: rounded(rawCurrent.temperature_2m),
      sky: skyOf(rawCurrent.weather_code),
      isDay: rawCurrent.is_day !== 0,
      isWindy: Number.isFinite(rawCurrent.wind_speed_10m) && rawCurrent.wind_speed_10m >= 35,
    };
    if (Number.isFinite(rawCurrent.apparent_temperature)) current.feelsLike = rounded(rawCurrent.apparent_temperature);
    if (Number.isFinite(rawCurrent.wind_speed_10m)) current.wind = rounded(rawCurrent.wind_speed_10m);
  }
  const {
    time: dTime,
    temperature_2m_max: dMax,
    temperature_2m_min: dMin,
    weather_code: dCode,
    precipitation_probability_max: dRain,
  } = answer?.daily || {};
  const daily = [dTime, dMax, dMin, dCode].every(Array.isArray)
    ? dTime.slice(0, 7).flatMap((at, n) => {
        if (![at, dMax[n], dMin[n], dCode[n]].every(Number.isFinite)) return [];
        const entry = {
          at: at * 1000,
          day: utcDayKey(at * 1000),
          high: rounded(dMax[n]),
          low: rounded(dMin[n]),
          sky: skyOf(dCode[n]),
        };
        const rainChance = clampPercent(dRain?.[n]);
        if (rainChance !== null) entry.rainChance = rainChance;
        return [entry];
      })
    : [];
  const { sunrise, sunset } = answer?.daily || {};
  const sun = [sunrise, sunset].flatMap((times) => (Array.isArray(times) ? times.slice(0, 7) : [])).filter((at) => Number.isFinite(at) && at > 0).map((at) => at * 1000);
  return { hours, current, daily, ...(sun.length ? { sun } : {}) };
}

/**
 * For the Brief's header and Glance: the next hours on the clock's threes (15, 18, 21…),
 * today's course to midnight, yesterday's comparison high/low, and tomorrow's summary.
 * Taken from the forecast already kept, so it asks Open-Meteo for nothing more.
 * @param {{ at: number, degrees: number, sky: string, isDay: boolean, isWindy?: boolean, feelsLike?: number, rainChance?: number, wind?: number }[]} hours
 * @param {number} first
 * @param {number} at
 * @param {{ current?: any, daily?: any[], fetchedAt?: number }} [extra]
 */
export function aheadOf(hours, first, at, extra = {}) {
  const ahead = [];
  for (let n = first + 1; n < hours.length && ahead.length < AHEAD; n += 1) {
    if (new Date(hours[n].at).getHours() % 3 === 0) ahead.push(hours[n]);
  }
  const todayDate = new Date(at);
  const todayStart = new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate()).getTime();
  const tomorrowStart = new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate() + 1).getTime();
  const afterTomorrowStart = new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate() + 2).getTime();
  const yesterdayStart = new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate() - 1).getTime();

  const daily = Array.isArray(extra.daily) ? extra.daily : [];
  const dailyByKey = (dayMs) => {
    const key = localDayKey(dayMs);
    return daily.find((entry) => entry.day === key) || null;
  };

  const todayDaily = dailyByKey(todayStart);
  const yesterdayDaily = dailyByKey(yesterdayStart);
  const tomorrowDaily = dailyByKey(tomorrowStart);

  const dayHours = hours.filter((hour) => hour.at >= hours[first].at && hour.at < tomorrowStart);

  const nextHours = hours.slice(first + 1, first + 1 + NEXT_HOURS);

  const todaySlice = hours.filter((hour) => hour.at >= todayStart && hour.at < tomorrowStart);
  const today = todayDaily
    ? { high: todayDaily.high, low: todayDaily.low, sky: todayDaily.sky, ...(todayDaily.rainChance !== undefined ? { rainChance: todayDaily.rainChance } : {}) }
    : todaySlice.length >= 6
      ? {
          high: Math.max(...todaySlice.map((h) => h.degrees)),
          low: Math.min(...todaySlice.map((h) => h.degrees)),
          sky: (todaySlice.find((h) => new Date(h.at).getHours() === 12) || todaySlice[Math.floor(todaySlice.length / 2)]).sky,
        }
      : null;

  const yesterdaySlice = hours.filter((hour) => hour.at >= yesterdayStart && hour.at < todayStart);
  const yesterday = yesterdayDaily
    ? { high: yesterdayDaily.high, low: yesterdayDaily.low }
    : yesterdaySlice.length >= 12
      ? { high: Math.max(...yesterdaySlice.map((h) => h.degrees)), low: Math.min(...yesterdaySlice.map((h) => h.degrees)) }
      : null;

  const tomorrowSlice = hours.filter((hour) => hour.at >= tomorrowStart && hour.at < afterTomorrowStart);
  let tomorrow = null;
  if (tomorrowDaily) {
    tomorrow = {
      high: tomorrowDaily.high,
      low: tomorrowDaily.low,
      sky: tomorrowDaily.sky,
      isDay: true,
      ...(tomorrowDaily.rainChance !== undefined ? { rainChance: tomorrowDaily.rainChance } : {}),
    };
  } else if (tomorrowSlice.length >= 12) {
    const degrees = tomorrowSlice.map((hour) => hour.degrees);
    const noon = tomorrowSlice.find((hour) => new Date(hour.at).getHours() === 12) || tomorrowSlice[Math.floor(tomorrowSlice.length / 2)];
    const rainValues = tomorrowSlice.map((h) => h.rainChance).filter(Number.isFinite);
    tomorrow = {
      high: Math.max(...degrees),
      low: Math.min(...degrees),
      sky: noon.sky,
      isDay: true,
      ...(rainValues.length ? { rainChance: Math.max(...rainValues) } : {}),
    };
  }

  const freshCurrent = extra.current && (!Number.isFinite(extra.fetchedAt) || Math.abs(at - extra.fetchedAt) < HOUR_MS)
    ? { ...hours[first], ...extra.current, at: extra.current.at || hours[first].at }
    : hours[first];

  return {
    ahead,
    now: freshCurrent,
    ...(today ? { today } : {}),
    ...(yesterday ? { yesterday } : {}),
    ...(dayHours.length ? { dayHours } : {}),
    ...(nextHours.length ? { nextHours } : {}),
    ...(tomorrow ? { tomorrow } : {}),
  };
}

/** @param {Pick<import('../../contract.mjs').ModuleContext, 'fetchFn' | 'now' | 'briefSignal'>} ctx @param {{ place: () => any, onChange: () => void }} options */
export function createWeather({ fetchFn, now, briefSignal }, { place, onChange }) {
  let kept = { key: '', at: 0, hours: [], current: null, daily: [] };
  let triedAt = { key: '', at: 0 };
  let running = null;
  let lastSignal;
  const stopping = new AbortController();
  const keyOf = ({ latitude, longitude }) => `${latitude} ${longitude}`;

  async function ask(url, query, signal = stopping.signal) {
    const result = await fetchFn(`${url}?${new URLSearchParams(query)}`, { headers: { Accept: 'application/json' }, maxBytes: 512 * 1024, signal });
    if (result.status !== 200) throw new Error('No answer.');
    return JSON.parse(result.body.toString('utf8'));
  }

  async function load(chosen) {
    const active = briefSignal?.();
    const signal = active ? AbortSignal.any([stopping.signal, active]) : stopping.signal;
    const key = keyOf(chosen);
    const parsed = readForecastDetails(await ask(FORECAST_URL, {
      latitude: String(chosen.latitude),
      longitude: String(chosen.longitude),
      current: 'temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m',
      hourly: 'temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m,precipitation_probability',
      daily: 'temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max,sunrise,sunset',
      past_days: '1',
      forecast_days: '2',
      timeformat: 'unixtime',
      timezone: 'UTC',
    }, signal));
    if (signal.aborted || !parsed.hours.length || !place() || keyOf(place()) !== key) return;
    kept = { key, at: now(), hours: parsed.hours, current: parsed.current, daily: parsed.daily, sun: parsed.sun };
    onChange();
  }

  /** @param {string} text @returns {Promise<any[]>} the places in the district of a British or Canadian postcode */
  async function findDistricts(text) {
    const found = await Promise.all(DISTRICTS.map(async ({ land, name, code }) => {
      const district = code.exec(text)?.[1].toUpperCase();
      const places = district && (await ask(`${DISTRICTS_URL}/${land}/${district}`, {}).catch(() => null))?.places;
      return (Array.isArray(places) ? places : []).filter((one) => typeof one?.['place name'] === 'string').map((one) => readPlace({
        name: one['place name'].replace(/\s*\(.*$/, ''), region: [district, one.state, name].filter((part) => typeof part === 'string').join(', '), latitude: Number.parseFloat(one.latitude), longitude: Number.parseFloat(one.longitude),
      }));
    }));
    return [...new Map(found.flat().filter(Boolean).map((one) => [one.name, one])).values()].slice(0, MAX_PLACES);
  }

  return {
    /** @param {unknown} name   Or a postcode */
    async findPlaces(name) {
      const text = typeof name === 'string' ? cleanLine(name, 80) : '';
      if (text.length < 2) throw new CounterphaseError('Type the name of a place or a postcode.', 'invalid_request');
      const districts = await findDistricts(text);
      if (districts.length) return districts;
      const answer = await ask(PLACES_URL, { name: LONG_CODE_RE.exec(text)?.[1] || text, count: String(MAX_PLACES), language: 'en', format: 'json' })
        .catch(() => { throw new CounterphaseError('Open-Meteo cannot be reached now. Try again later.', 'unreachable'); });
      const found = Array.isArray(answer?.results) ? answer.results : [];
      return found.slice(0, MAX_PLACES).map((one) => readPlace({ ...one, region: [one?.admin1, one?.country].filter((part) => typeof part === 'string' && part !== one.name).join(', ') })).filter(Boolean);
    },

    /** @param {unknown} latitude @param {unknown} longitude   Rounded to one decimal (~10 km) before reverse lookup or storage. */
    async placeAt(latitude, longitude) {
      if (!isBetween(latitude, -90, 90) || !isBetween(longitude, -180, 180)) {
        throw new CounterphaseError('Those coordinates can’t be used.', 'invalid_request');
      }
      const lat = rounded(latitude);
      const lon = rounded(longitude);
      const answer = await ask(REVERSE_URL, { latitude: String(lat), longitude: String(lon), count: '1', language: 'en', format: 'json' }).catch(() => null);
      const first = Array.isArray(answer?.results) ? answer.results[0] : null;
      const found = first && readPlace({
        name: first.name,
        region: [first.admin1, first.country].filter((part) => typeof part === 'string' && part !== first.name).join(', '),
        latitude: lat,
        longitude: lon,
      });
      return found || readPlace({ name: 'Your area', region: '', latitude: lat, longitude: lon });
    },

    /** Someone looks. Asks again when the forecast is an hour old. */
    wake() {
      const chosen = place();
      const at = now();
      if (!chosen || running || briefSignal?.().aborted) return;
      if (lastSignal !== briefSignal?.()) {
        lastSignal = briefSignal?.();
        triedAt = { key: '', at: 0 };
      }
      const key = keyOf(chosen);
      if ((kept.key === key && at - kept.at < HOUR_MS) || (triedAt.key === key && at - triedAt.at < RETRY_MS)) return;
      triedAt = { key, at };
      // Without an answer the last forecast stays as long as it is true. The next look tries again.
      running = load(chosen).catch(() => {}).finally(() => {
        running = null;
      });
    },

    /** Who chooses a place wants to see its weather now, and does not wait longer than a moment for it. */
    async soon() {
      this.wake();
      await Promise.race([running, new Promise((resolve) => setTimeout(resolve, 3000).unref())]);
    },

    /** @returns {{ place: string, hours: { at: number, degrees: number, sky: string, isDay: boolean, isWindy: boolean }[] } | null}   The first hour is now */
    read(at) {
      const chosen = place();
      if (!chosen || kept.key !== keyOf(chosen) || at - kept.at > MAX_AGE_MS) return null;
      const first = kept.hours.findIndex((hour) => hour.at <= at && at < hour.at + HOUR_MS);
      const hours = first < 0 ? [] : STEPS.map((step) => kept.hours[first + step]).filter(Boolean);
      return hours.length ? { place: chosen.name, hours, ...aheadOf(kept.hours, first, at, { current: kept.current, daily: kept.daily, fetchedAt: kept.at }), ...(kept.sun ? { sun: kept.sun } : {}) } : null;
    },
    async stop() {
      stopping.abort();
      await running;
    },
  };
}
