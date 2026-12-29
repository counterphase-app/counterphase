/** Weather, clocks and countdowns. What they show was chosen in Settings and is the same in every browser. */
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { withMic } from '../shared/dictation/mic.js';
import { clock } from '../shared/text.js';
import {
  compareWithYesterday,
  defaultLocale,
  describeTodayChange,
  feelsLikeText,
  formatTemp,
  formatWeatherHour,
  hasRichForecast,
  selectNextHours,
  skyPresentation,
  tomorrowSummary,
  weatherPlaceTitle,
} from './weatherSummary.js';
import { temperatureStyle, weatherIcon } from './weatherColour.js';

const skyOf = (entry) => skyPresentation(entry);
const WET = new Set(['drizzle', 'rain', 'storm']);
/** Minus zero is also zero. */
const degreesOf = (degrees, unit) => formatTemp(degrees, unit);

const choices = (state) => state.server.brief.choices;

export const WEATHER_PRIVACY_NOTE = 'Only a rough location (about 10 km) is sent to Open-Meteo, a free weather service, for the forecast.';

/**
 * Shared rich weather card body for Glance (both redesigned and classic panels).
 * Returns '' for older cached answers without the expanded fields so callers keep the simple fallback.
 */
export function renderWeatherRich(state, { locale = defaultLocale(), hour12 } = {}) {
  const weather = state.server?.brief?.weather;
  if (!hasRichForecast(weather)) return '';
  const now = weather.now || weather.hours?.[0];
  if (!now || !Number.isFinite(now.degrees)) return '';
  const unit = choices(state)?.unit || 'c';
  const nowSky = skyOf(now);
  const feels = feelsLikeText(now, unit);
  const today = weather.today && Number.isFinite(weather.today.high) && Number.isFinite(weather.today.low)
    ? { high: formatTemp(weather.today.high, unit), low: formatTemp(weather.today.low, unit) }
    : null;
  const vsYesterday = compareWithYesterday(weather.today?.high, weather.yesterday?.high, unit);
  const dayHours = Array.isArray(weather.dayHours) ? weather.dayHours : [];
  const strip = selectNextHours(weather.nextHours || dayHours, now.at);
  const change = describeTodayChange(dayHours, now, { locale, hour12 });
  const tomorrow = tomorrowSummary(weather.tomorrow, unit);
  const place = weatherPlaceTitle(state, 'Weather');

  return `<div class="wx" aria-label="Weather in ${escapeHtml(place)}">
    <div class="wx-now">
      <span class="wx-main">
        ${weatherIcon(now, 19)}
        <b class="wx-deg big1"${temperatureStyle(now.degrees)}>${escapeHtml(formatTemp(now.degrees, unit))}</b>
        <span class="wx-cond"><b>${escapeHtml(nowSky.name)}</b>${feels ? ` <span class="wx-feels">· ${escapeHtml(feels)}</span>` : ''}</span>
      </span>
      ${today ? `<span class="wx-hl" aria-label="High ${today.high}, low ${today.low}"><b>${today.high}</b><span>/ ${today.low}</span></span>` : ''}
    </div>
    ${vsYesterday ? `<div class="wx-vs">${escapeHtml(vsYesterday)}</div>` : ''}
    ${strip.length ? `<div class="wx-hours" role="list" aria-label="The next hours">${strip.map((h) => {
      const s = skyOf(h);
      return `<span class="wx-h${h.isNextDay ? ' is-next-day' : ''}" role="listitem" title="${escapeHtml(s.name)}"><span>${h.isNextDay ? `<i>${escapeHtml(new Date(h.at).toLocaleDateString('en-GB', { weekday: 'short' }))}</i> ` : ''}${escapeHtml(formatWeatherHour(h.at, { locale, hour12 }))}</span>${weatherIcon(h, 14)}<b>${escapeHtml(formatTemp(h.degrees, unit))}</b></span>`;
    }).join('')}</div>` : ''}
    ${change ? `<div class="wx-change">${escapeHtml(change)}</div>` : ''}
    ${tomorrow ? `<div class="wx-tom"><span class="wx-tom-day">Tomorrow</span>${weatherIcon({ sky: weather.tomorrow.sky }, 14)}<b class="wx-tom-hl">${escapeHtml(tomorrow.high)} / ${escapeHtml(tomorrow.low)}</b><span class="wx-tom-cond">${escapeHtml(tomorrow.name)}${tomorrow.rainChance !== null ? ` · ${tomorrow.rainChance}%` : ''}</span></div>` : ''}
  </div>`;
}

export function renderWeather(state) {
  const { weather } = state.server.brief;
  if (!choices(state).place) {
    const { isBusy = false, problem = '' } = state.weatherLocation || {};
    const { isBusy: isSearching = false, results = null, problem: searchProblem = '' } = state.placeSearch || {};
    return `
      <div class="weather-location">
        <form data-form="place-form" class="weather-place-form">
          ${withMic(`<input type="text" name="name" placeholder="Town or city" aria-label="Town or city" maxlength="80" required />`, { ai: false })}
          <button type="submit" class="btn" ${isSearching ? 'disabled' : ''}>${isSearching ? 'Searching…' : 'Search'}</button>
        </form>
        ${searchProblem ? `<p class="weather-location-problem" role="status">${escapeHtml(searchProblem)}</p>` : ''}
        ${results && !results.length ? '<p class="weather-location-problem" role="status">No place found. Try a larger town nearby.</p>' : ''}
        ${results?.length ? `<ul class="weather-place-results">${results.map((found, at) => `<li><button type="button" class="weather-place-pick" data-action="choose-place" data-at="${at}"><b>${escapeHtml(found.name)}</b>${found.region ? `<span>${escapeHtml(found.region)}</span>` : ''}</button></li>`).join('')}</ul>` : ''}
        <div class="weather-location-actions">
          <button type="button" class="btn" data-action="use-location" ${isBusy ? 'disabled' : ''}>${isBusy ? 'Finding…' : 'Use my location'}</button>
          <button type="button" class="link tone-grey" data-action="open-setting" data-id="modules.weather">Choose a place in Settings</button>
        </div>
        ${problem ? `<p class="weather-location-problem" role="status">${escapeHtml(problem)}</p>` : ''}
        <p class="weather-location-note">${WEATHER_PRIVACY_NOTE}</p>
        <button type="button" class="link is-dim" data-action="hide-widget" data-id="weather">Not now</button>
      </div>`;
  }
  if (!weather) return '<p class="widget-note">The forecast is not here yet.</p>';
  const rich = renderWeatherRich(state);
  if (rich) return rich;
  return `<div class="box hours" role="list" aria-label="Weather in ${escapeHtml(weatherPlaceTitle(state, 'Weather'))}">${weather.hours.map((hour, index) => {
    const { name } = skyOf(hour);
    return `<span role="listitem" title="${name}">${index ? clock(hour.at) : 'Now'}${weatherIcon(hour, 19)}<b>${degreesOf(hour.degrees, choices(state).unit)}</b><span class="sr-only">${name}</span></span>`;
  }).join('')}</div>`;
}

/** Beside the greeting, and on a phone as text after the date. */
export function currentWeather(state) {
  const weather = state.server?.brief?.weather;
  const now = weather?.now || weather?.hours?.[0];
  if (!now) return null;
  return { ...skyOf(now), sky: now.sky, isDay: now.isDay, celsius: now.degrees, degrees: degreesOf(now.degrees, choices(state).unit), place: weatherPlaceTitle(state, weather.place || 'Weather') };
}

/**
 * The Brief's header: now, the next hours, any notable change today, and tomorrow, from the same forecast as the
 * Glance widget (no second request). Null without a chosen place or a forecast, so the header then shows only the
 * date and time and never asks for a place.
 */
export function weatherBand(state, options = {}) {
  const weather = state.server?.brief?.weather;
  const now = weather?.now || weather?.hours?.[0];
  const chosen = state.server?.brief?.choices;
  if (!chosen?.place || !now) return null;
  const unit = chosen.unit;
  const hourOf = (at) => String(new Date(at).getHours()).padStart(2, '0');
  const tomorrow = weather.tomorrow;
  const change = describeTodayChange(weather.dayHours || [], now, options);
  return {
    place: weatherPlaceTitle(state, weather.place || 'Weather'),
    now: { ...skyOf(now), sky: now.sky, isDay: now.isDay, celsius: now.degrees, degrees: degreesOf(now.degrees, unit) },
    hours: (weather.ahead || []).map((hour) => ({
      ...skyOf(hour), sky: hour.sky, isDay: hour.isDay, celsius: hour.degrees, hour: hourOf(hour.at), degrees: degreesOf(hour.degrees, unit),
      ...(WET.has(hour.sky) && hour.rainChance > 0 ? { rainChance: Math.round(hour.rainChance) } : {}),
    })),
    change,
    tomorrow: tomorrow ? {
      ...skyOf(tomorrow),
      sky: tomorrow.sky,
      high: degreesOf(tomorrow.high, unit),
      low: degreesOf(tomorrow.low, unit),
      ...(Number.isFinite(tomorrow.rainChance) && tomorrow.rainChance >= 30 ? { rainChance: Math.round(tomorrow.rainChance) } : {}),
    } : null,
  };
}

export function renderWeatherNow(state, { isText = false } = {}) {
  const weather = currentWeather(state);
  if (!weather) return '';
  const { name, degrees, place } = weather;
  if (isText) return `<span class="sky-text"> · ${degrees}&nbsp;${name}</span>`;
  return `<span class="now-weather" title="${escapeHtml(place)}">${weatherIcon(weather, 20)}<span>${degrees} ${name}</span></span>`;
}

const dayNumber = (date, zone) => Date.parse(`${date.toLocaleDateString('en-CA', zone ? { timeZone: zone } : {})}T00:00Z`) / 86_400_000;

export const cityOfZone = (zone) => zone.split('/').at(-1).replaceAll('_', ' ');
let cachedZones = null;
function allZones() {
  if (!cachedZones) {
    cachedZones = Intl.supportedValuesOf('timeZone')
      .filter((zone) => zone.includes('/') && !zone.startsWith('Etc/'))
      .map((zone) => {
        const city = cityOfZone(zone);
        return { zone, city, region: zone.split('/')[0], lower: city.toLowerCase() };
      });
  }
  return cachedZones;
}

/** Matches browser-known IANA time zones on the city name without any network request. */
export function matchTimeZones(query, existingZones = [], now = new Date(), limit = 6) {
  const q = String(query || '').trim().toLowerCase().replaceAll('_', ' ');
  if (!q) return [];
  const skip = new Set(existingZones);
  const prefix = [];
  const contains = [];
  for (const entry of allZones()) {
    if (skip.has(entry.zone)) continue;
    if (entry.lower.startsWith(q)) prefix.push(entry);
    else if (entry.lower.includes(q)) contains.push(entry);
  }
  prefix.sort((a, b) => a.city.localeCompare(b.city));
  contains.sort((a, b) => a.city.localeCompare(b.city));
  const picked = [...prefix, ...contains].slice(0, limit);
  const cityCounts = new Map();
  for (const entry of picked) cityCounts.set(entry.city, (cityCounts.get(entry.city) || 0) + 1);
  return picked.map(({ zone, city, region }) => ({
    zone,
    city,
    label: cityCounts.get(city) > 1 ? `${city} (${region})` : city,
    time: now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone }),
  }));
}

/** "+8 h", "−5 h", "+5 h 30 min": how far that clock is from this one. Nothing when they say the same. */
function awayFromHere(now, zone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(now).map(({ type, value }) => [type, Number(value)]));
  const there = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  const here = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes());
  const minutes = Math.round((there - here) / 60_000);
  if (!minutes) return '';
  const [hours, rest] = [Math.floor(Math.abs(minutes) / 60), Math.abs(minutes) % 60];
  return `${minutes > 0 ? '+' : '−'}${[hours ? `${hours} h` : '', rest ? `${rest} min` : ''].filter(Boolean).join(' ')}`;
}

export function clockRows(state, now = new Date()) {
  const clocks = choices(state)?.clocks || [];
  return clocks.map(({ name, zone }, index) => {
    const away = dayNumber(now, zone) - dayNumber(now);
    const day = away > 0 ? 'tomorrow' : away < 0 ? 'yesterday' : '';
    return { name, zone, index, day, away: awayFromHere(now, zone), time: now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone }) };
  });
}

function renderClockEditor(state, now) {
  const query = state.panel?.clockQuery || '';
  const existing = (choices(state)?.clocks || []).map(({ zone }) => zone);
  const matches = matchTimeZones(query, existing, now);
  const active = matches.length ? Math.min(state.panel?.clockIndex || 0, matches.length - 1) : -1;
  const activeId = active >= 0 ? `glance-clock-opt-${active}` : '';
  return `<form data-form="glance-clock-form" class="widget-inline-form">
    <div class="widget-inline-row">
      <input type="text" id="glance-clock-input" name="city" value="${escapeHtml(query)}" placeholder="City" aria-label="City" autocomplete="off" maxlength="60" role="combobox" aria-expanded="${matches.length > 0}" aria-controls="glance-clock-matches" aria-autocomplete="list"${activeId ? ` aria-activedescendant="${activeId}"` : ''} />
      <button type="button" class="text-btn widget-inline-cancel" data-action="widget-inline-close">Cancel</button>
    </div>
    ${matches.length ? `<ul id="glance-clock-matches" class="widget-clock-matches" role="listbox" aria-label="Matching cities">${matches.map((m, idx) => `<li role="presentation"><button type="button" id="glance-clock-opt-${idx}" role="option" aria-selected="${idx === active}" class="widget-clock-match${idx === active ? ' is-active' : ''}" data-action="widget-clock-pick" data-zone="${escapeHtml(m.zone)}"><span>${escapeHtml(m.label)}</span><span class="widget-clock-sep" aria-hidden="true"> · </span><b>${escapeHtml(m.time)}</b></button></li>`).join('')}</ul>`
    : query.trim() ? '<p class="widget-inline-hint" role="status">No matching city found.</p>' : ''}
  </form>`;
}

export function renderClocks(state, now = new Date()) {
  const rows = clockRows(state, now);
  const isEditing = !state.isReadOnly && state.panel?.inlineWidget === 'clocks';
  const list = rows.map(({ name, day, away, time, index }) => `<div class="pair-row widget-item-row"><span>${escapeHtml(name)}${day || away ? ` <em>${[day, away].filter(Boolean).join(' · ')}</em>` : ''}</span><b>${time}</b>${state.isReadOnly ? '' : `<button type="button" class="icon-btn widget-row-remove" data-action="remove-clock" data-at="${index}" aria-label="Remove ${escapeHtml(name)}" title="Remove">${iconSvg('close', 13)}</button>`}</div>`).join('');
  if (isEditing) return `${list}${renderClockEditor(state, now)}`;
  if (!rows.length) {
    return state.isReadOnly ? '' : '<button type="button" class="link widget-start" data-action="widget-inline-open" data-id="clocks">Add a city</button>';
  }
  return list;
}

function renderCountdownEditor() {
  return `<form data-form="glance-countdown-form" class="widget-inline-form">
    ${withMic(`<input type="text" name="name" placeholder="What you look forward to" aria-label="Name" maxlength="40" required />`, { ai: false })}
    <div class="widget-inline-row">
      <input type="date" name="day" aria-label="Date" required max="9999-12-31" />
      <button type="submit" class="btn compact">Add</button>
      <button type="button" class="text-btn widget-inline-cancel" data-action="widget-inline-close">Cancel</button>
    </div>
  </form>`;
}

/** The nearest first. A day that has passed is only left in Settings. */
export function renderCountdowns(state, now = new Date()) {
  const countdowns = choices(state)?.countdowns || [];
  const left = countdowns
    .map(({ name, day }, index) => ({ name, index, days: Date.parse(`${day}T00:00Z`) / 86_400_000 - dayNumber(now) }))
    .filter(({ days }) => days >= 0)
    .sort((a, b) => a.days - b.days);
  const isEditing = !state.isReadOnly && state.panel?.inlineWidget === 'countdowns';
  const list = left.map(({ name, days, index }) => `<div class="pair-row widget-item-row"><span>${escapeHtml(name)}</span><b>${days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `${days} days`}</b>${state.isReadOnly ? '' : `<button type="button" class="icon-btn widget-row-remove" data-action="remove-countdown" data-at="${index}" aria-label="Remove ${escapeHtml(name)}" title="Remove">${iconSvg('close', 13)}</button>`}</div>`).join('');
  if (isEditing) return `${list}${renderCountdownEditor()}`;
  if (!left.length) {
    return state.isReadOnly ? '' : '<button type="button" class="link widget-start" data-action="widget-inline-open" data-id="countdowns">Add a day</button>';
  }
  return list;
}
