/**
 * Pure weather formatting and summary helpers shared by the Glance widget and the Brief header.
 * Derived strictly from Open-Meteo hourly/daily data: zero model calls and zero network access.
 */

export const SKIES = Object.freeze({
  clear: { icon: 'sun', name: 'Sunny', nightIcon: 'moon', nightName: 'Clear' },
  partly: { icon: 'cloud', name: 'Partly cloudy' },
  cloudy: { icon: 'cloud', name: 'Cloudy' },
  fog: { icon: 'fog', name: 'Fog' },
  drizzle: { icon: 'rain', name: 'Drizzle' },
  rain: { icon: 'rain', name: 'Rain' },
  snow: { icon: 'snow', name: 'Snow' },
  storm: { icon: 'storm', name: 'Thunderstorm' },
});

export function skyPresentation(entry) {
  const { icon, name, nightIcon = icon, nightName = name } = SKIES[entry?.sky] || SKIES.cloudy;
  return entry?.isDay === false ? { icon: nightIcon, name: nightName } : { icon, name };
}

/** Rounded temperature in the chosen unit; minus zero is zero. */
export function tempValue(celsius, unit = 'c') {
  return Math.round(unit === 'f' ? celsius * 1.8 + 32 : celsius) || 0;
}

export function formatTemp(celsius, unit = 'c') {
  return `${tempValue(celsius, unit)}°`;
}

export function defaultLocale() {
  return globalThis.navigator?.language || 'en-GB';
}

export function uses12HourClock(locale = defaultLocale()) {
  try {
    return Boolean(new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hour12);
  } catch {
    return false;
  }
}

/** Formats an hour timestamp according to the person's locale (24h `15:00` or 12h `3 pm`). */
export function formatWeatherHour(at, { locale = defaultLocale(), hour12 } = {}) {
  const date = new Date(at);
  const use12 = typeof hour12 === 'boolean' ? hour12 : uses12HourClock(locale);
  if (!use12) return `${String(date.getHours()).padStart(2, '0')}:00`;
  const h = date.getHours();
  const suffix = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 || 12;
  return `${h12} ${suffix}`;
}

/** Place heading: prefer the town name the person chose, falling back to "Your area" / default only when unknown. */
export function weatherPlaceTitle(state, defaultTitle = 'Weather') {
  const chosenName = typeof state?.server?.brief?.choices?.place?.name === 'string'
    ? state.server.brief.choices.place.name.trim()
    : '';
  const forecastPlace = typeof state?.server?.brief?.weather?.place === 'string'
    ? state.server.brief.weather.place.trim()
    : '';
  if (chosenName && chosenName !== 'Your area') return chosenName;
  if (forecastPlace && forecastPlace !== 'Your area') return forecastPlace;
  return chosenName || forecastPlace || defaultTitle;
}

/** True when a forecast carries the expanded fields; older cached answers return false and keep the simple widget. */
export function hasRichForecast(weather) {
  if (!weather || typeof weather !== 'object') return false;
  return Boolean(
    weather.today
    || weather.yesterday
    || (Array.isArray(weather.dayHours) && weather.dayHours.length > 1)
    || weather.tomorrow
    || Number.isFinite(weather.now?.feelsLike),
  );
}

/** Shows feels-like only when it differs from the actual temperature by 2° or more in the displayed unit. */
export function feelsLikeText(now, unit = 'c') {
  if (!now || !Number.isFinite(now.degrees) || !Number.isFinite(now.feelsLike)) return '';
  const actual = tempValue(now.degrees, unit);
  const feels = tempValue(now.feelsLike, unit);
  if (Math.abs(feels - actual) < 2) return '';
  return `Feels like ${feels}°`;
}

/** One plain comparison line between today's high and yesterday's high in the chosen unit. */
export function compareWithYesterday(todayHighC, yesterdayHighC, unit = 'c') {
  if (!Number.isFinite(todayHighC) || !Number.isFinite(yesterdayHighC)) return '';
  const diff = tempValue(todayHighC, unit) - tempValue(yesterdayHighC, unit);
  if (Math.abs(diff) <= 1) return 'About the same as yesterday';
  return diff > 0 ? `${diff}° warmer than yesterday` : `${Math.abs(diff)}° cooler than yesterday`;
}

const localDay = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const HOUR_MS = 3_600_000;

/**
 * The strip of the next hours: from the next full hour, one every two hours, on into tomorrow. The card shows as many of
 * them as its width takes (panel.css). `isNextDay` stands on the first one after midnight.
 */
export function selectNextHours(hours, nowAt, { maxSlots = 5 } = {}) {
  if (!Array.isArray(hours) || !Number.isFinite(nowAt)) return [];
  const next = hours.filter((h) => Number.isFinite(h?.at) && h.at > nowAt);
  if (!next.length) return [];
  const slots = next.filter((h) => Math.round((h.at - next[0].at) / HOUR_MS) % 2 === 0).slice(0, maxSlots);
  // The hour before the first slot is now, also when the reading itself is a little older.
  const crossing = slots.find((h) => localDay(h.at) !== localDay(next[0].at - HOUR_MS));
  return slots.map((h) => (h === crossing ? { ...h, isNextDay: true } : h));
}

const isWet = (h) => ['rain', 'drizzle', 'snow', 'storm'].includes(h?.sky) || (Number.isFinite(h?.rainChance) && h.rainChance >= 50);
const isClear = (h) => h?.sky === 'clear' || h?.sky === 'partly';
const isOvercast = (h) => h?.sky === 'cloudy' || h?.sky === 'fog';
const isWindy = (h) => Boolean(h?.isWindy) || (Number.isFinite(h?.wind) && h.wind >= 35);

function dayPart(at) {
  const hour = new Date(at).getHours();
  if (hour < 12) return 'this morning';
  if (hour < 17) return 'this afternoon';
  return 'this evening';
}

/**
 * One short plain-English sentence only when the weather meaningfully changes between now and midnight.
 * Returns an empty string when conditions stay steady.
 */
export function describeTodayChange(dayHours, nowHour, { locale = defaultLocale(), hour12 } = {}) {
  if (!Array.isArray(dayHours) || !dayHours.length) return '';
  const now = nowHour || dayHours[0];
  if (!now || !Number.isFinite(now.at)) return '';
  const todayKey = localDay(now.at);
  const future = dayHours.filter((h) => Number.isFinite(h?.at) && h.at > now.at && localDay(h.at) === todayKey);
  if (!future.length) return '';

  const clock = (at) => formatWeatherHour(at, { locale, hour12 });

  // 1. Storm arrives
  if (now.sky !== 'storm') {
    const storm = future.find((h) => h.sky === 'storm');
    if (storm) return `Storm from ${clock(storm.at)}`;
  }

  // 2. Snow arrives
  if (now.sky !== 'snow') {
    const snow = future.find((h) => h.sky === 'snow');
    if (snow) return `Snow from ${clock(snow.at)}`;
  }

  // 3. Rain / wet spell arrives
  if (!isWet(now)) {
    const wet = future.find((h) => isWet(h));
    if (wet) return `Rain from ${clock(wet.at)}`;
  }

  // 4. Currently wet and dries / clears later
  if (isWet(now)) {
    for (let i = 0; i < future.length; i += 1) {
      if (isWet(future[i])) continue;
      const staysDry = i === future.length - 1 || !isWet(future[i + 1]);
      if (!staysDry) continue;
      const clears = isClear(future[i]) || (i + 1 < future.length && isClear(future[i + 1]));
      return `${clears ? 'Clears' : 'Dry'} after ${clock(future[i].at)}`;
    }
  }

  // 5. Currently overcast / fog and clears later
  if (isOvercast(now) && !isWet(now)) {
    for (let i = 0; i < future.length; i += 1) {
      if (!isClear(future[i])) continue;
      const staysClear = i === future.length - 1 || isClear(future[i + 1]);
      if (staysClear) return `Clears after ${clock(future[i].at)}`;
    }
  }

  // 6. Currently clear / partly cloudy and clouds over for at least two hours (or rest of day)
  if (isClear(now) && !isWet(now)) {
    for (let i = 0; i < future.length; i += 1) {
      if (!isOvercast(future[i])) continue;
      const persists = i === future.length - 1 || isOvercast(future[i + 1]);
      if (persists) return `Clouds over from ${clock(future[i].at)}`;
    }
  }

  // 7. Wind picks up later
  if (!isWindy(now)) {
    const windy = future.find((h) => isWindy(h));
    if (windy) return `Wind picks up ${dayPart(windy.at)}`;
  }

  return '';
}

/** Formats tomorrow's one-line summary; rain chance is included only at 30% or more. */
export function tomorrowSummary(tomorrow, unit = 'c') {
  if (!tomorrow || !Number.isFinite(tomorrow.high) || !Number.isFinite(tomorrow.low)) return null;
  const { icon, name } = skyPresentation({ sky: tomorrow.sky, isDay: true });
  const rainChance = Number.isFinite(tomorrow.rainChance) && tomorrow.rainChance >= 30
    ? Math.round(tomorrow.rainChance)
    : null;
  return {
    icon,
    name,
    high: formatTemp(tomorrow.high, unit),
    low: formatTemp(tomorrow.low, unit),
    rainChance,
  };
}
