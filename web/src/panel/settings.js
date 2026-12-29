/** The rows of Settings for what the side panel shows: the place of the weather, the clocks and the countdowns. */
import { renderTrees } from './bonsai/views.js';
import { WEATHER_PRIVACY_NOTE } from './dayWidgets.js';
import { choicesOf } from '../places/brief/settings.js';
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { renderField } from '../shared/parts.js';

const fullName = ({ name, region }) => [name, region].filter(Boolean).join(', ');

const renderList = (action, entries) => (entries.length ? `
  <ul class="choice-list">${entries.map(({ title, note }, at) => `
    <li><b>${escapeHtml(title)}</b><span class="setting-note">${escapeHtml(note)}</span>
      <button type="button" class="icon-btn" data-action="${action}" data-at="${at}" aria-label="Remove ${escapeHtml(title)}" title="Remove">${iconSvg('close', 15)}</button></li>`).join('')}</ul>` : '');

function renderPlace(state) {
  const { place, unit } = choicesOf(state);
  const { isBusy, results, problem: searchProblem = '' } = state.placeSearch;
  const { isBusy: isLocating = false, problem: locationProblem = '' } = state.weatherLocation || {};
  return `
    ${place ? `<ul class="choice-list"><li><b>${escapeHtml(fullName(place))}</b>
      <select id="weather-unit" data-action="weather-unit" aria-label="Degrees"><option value="c" ${unit === 'c' ? 'selected' : ''}>°C</option><option value="f" ${unit === 'f' ? 'selected' : ''}>°F</option></select>
      <button type="button" class="btn" data-action="remove-place">Remove</button></li></ul>` : ''}
    <form id="place-form" class="add-form">
      ${renderField({ id: 'place-name', name: 'name', label: place ? 'Another place, by name or postcode' : 'Town, city or postcode', attributes: 'maxlength="80" required' })}
      <button type="submit" class="btn" ${isBusy ? 'disabled' : ''}>${isBusy ? 'Searching…' : 'Search'}</button>
      <button type="button" class="btn" data-action="use-location" ${isLocating ? 'disabled' : ''}>${isLocating ? 'Finding…' : 'Use my location'}</button>
    </form>
    <p class="setting-note">${WEATHER_PRIVACY_NOTE}</p>
    <div role="status">${locationProblem ? `<p class="setting-note">${escapeHtml(locationProblem)}</p>` : ''}${searchProblem ? `<p class="setting-note">${escapeHtml(searchProblem)}</p>` : ''}${results && !results.length ? '<p class="setting-note">No place found. Try the name of a larger town near it.</p>' : ''}</div>
    ${results?.length ? `<ul class="choice-list">${results.map((found, at) => `<li><b>${escapeHtml(found.name)}</b><span class="setting-note">${escapeHtml(found.region)}</span><button type="button" class="btn" data-action="choose-place" data-at="${at}" aria-label="Choose ${escapeHtml(fullName(found))}">Choose</button></li>`).join('')}</ul>` : ''}`;
}

const cityOf = (zone) => zone.split('/').at(-1).replaceAll('_', ' ');

/** The names of time zones are cities, so no one has to be asked. */
function renderZones() {
  const regions = Map.groupBy(Intl.supportedValuesOf('timeZone').filter((zone) => zone.includes('/') && !zone.startsWith('Etc/')), (zone) => zone.split('/')[0]);
  return [...regions].map(([region, zones]) => `<optgroup label="${region}">${zones.map((zone) => [cityOf(zone), zone]).sort(([a], [b]) => a.localeCompare(b)).map(([city, zone]) => `<option value="${zone}">${city}</option>`).join('')}</optgroup>`).join('');
}

const renderClocks = (state) => `
  ${renderList('remove-clock', choicesOf(state).clocks.map(({ name, zone }) => ({ title: name, note: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone }) })))}
  <form id="clock-form" class="add-form"><select name="zone" id="clock-zone" aria-label="City" required><option value="">Choose a city</option>${renderZones()}</select><button type="submit" class="btn">Add</button></form>`;

const renderCountdowns = (state) => `
  ${renderList('remove-countdown', choicesOf(state).countdowns.map(({ name, day }) => ({ title: name, note: new Date(`${day}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) })))}
  <form id="countdown-form" class="add-form">${renderField({ id: 'countdown-name', name: 'name', label: 'What you look forward to', attributes: 'maxlength="40" required' })}<input type="date" name="day" id="countdown-day" aria-label="Day" required max="9999-12-31" /><button type="submit" class="btn">Add</button></form>`;

export const panelControls = { trees: renderTrees, weatherPlace: renderPlace, clocks: renderClocks, countdowns: renderCountdowns };

const without = (list, at) => list.filter((_, index) => index !== Number(at));

export const panelSettingsActions = {
  'choose-place'({ store, el }) {
    el.closest('.setting-custom, .weather-location')?.querySelector('form')?.reset();
    const chosen = store.getState().placeSearch.results?.[el.dataset.at];
    if (chosen) void store.choosePlace(chosen);
  },
  'remove-place': ({ store }) => void store.choosePlace(null),
  'use-location': ({ store }) => void store.useMyLocation(),
  'remove-clock': ({ store, el }) => void store.chooseForBrief({ clocks: without(choicesOf(store.getState()).clocks, el.dataset.at) }),
  'remove-countdown': ({ store, el }) => void store.chooseForBrief({ countdowns: without(choicesOf(store.getState()).countdowns, el.dataset.at) }),
};

export const panelSettingsChanges = {
  'weather-unit': ({ store, el }) => void store.chooseForBrief({ unit: el.value }),
};

const read = (form) => Object.fromEntries([...new FormData(form)].map(([name, value]) => [name, String(value).trim()]));

export const panelSettingsForms = {
  'place-form': ({ store, form }) => void store.findPlaces(read(form).name),
  'clock-form'({ store, form }) {
    const { zone } = read(form);
    if (!zone) return;
    void store.addToWidget('clocks', { name: cityOf(zone), zone });
    form.reset();
  },
  'countdown-form'({ store, form }) {
    const { name, day } = read(form);
    if (!name || !day) return;
    void store.addToWidget('countdowns', { name, day });
    form.reset();
  },
};
