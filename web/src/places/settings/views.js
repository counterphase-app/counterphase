import { AVAILABLE_THEMES, shownTheme } from '../../shared/themes.js';
import { choiceForOption, sameModelProvider, sortingOptions } from '../../shared/modelChoices.js';
import { profileRecovery, renderRecovery } from '../../frame/profile.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { renderField } from '../../shared/parts.js';
import { CUSTOM_CONTROLS } from './customControls.js';
import { findClosest, findSettings } from './search.js';
import { LABS_INTRO } from '../../shared/labs.js';
import { disclosureOpen } from '../../frame/view.js';
import { advancedKey, noteOf, optionsOf, SECTION_ROWS, sectionsShownIn, settingsShown, valueOf } from './table.js';

export function renderSettings(state) {
  const { query, isIndex } = state.settings;
  const sections = sectionsShownIn(state);
  const section = sections.find(({ id }) => id === state.settings.section) || sections[0];
  return `
    <main class="feed-col is-settings" aria-label="Settings">
      <div class="settings-layout ${query.trim() ? 'is-search' : isIndex ? 'is-index' : 'is-section'}">
        <nav class="settings-nav" aria-label="Sections of Settings">
          <button type="button" class="text-btn settings-index" data-action="settings-index">All settings</button>
          <h1>Settings</h1>
          ${renderField({ id: 'settings-search', label: 'Search settings', value: query, icon: 'search', clear: 'clear-settings-search' })}
          <div class="settings-sections">
            ${sections.map(({ id, title, icon }) =>
              `<button type="button" data-action="open-section" data-id="${id}" aria-current="${!query && id === section.id ? 'page' : 'false'}">${iconSvg(icon, 16)}<span>${escapeHtml(title)}</span></button>`).join('')}
          </div>
        </nav>
        <div class="settings-body"><div>${query.trim() ? renderResults(state, query) : renderSection(state, section)}</div></div>
      </div>
    </main>`;
}

function renderThemes(state) {
  const current = shownTheme(state);
  return `<div class="settings-themes" role="group" aria-label="Theme">
    ${AVAILABLE_THEMES.map(({ id, label }) => `<button type="button" data-action="settings-theme" data-id="${id}" aria-pressed="${current === id}">
      <i class="palette-sample" data-theme="${id}" aria-hidden="true"></i>${label}
    </button>`).join('')}
  </div>`;
}

/** The rows of one group of a section, in the order of the page. */
function rowsOf(state, section, group) {
  const shown = new Map(settingsShown(state).map((setting) => [setting.id, setting]));
  return (SECTION_ROWS[section][group] || []).flatMap((id) => shown.get(id) || []);
}

const renderRows = (state, settings) => (settings.length ? `<div class="settings-rows">${settings.map((setting) => renderSetting(state, setting)).join('')}</div>` : '');

const renderSection = (state, { id, title }) => {
  const recovery = profileRecovery(state);
  const [rows, labs, about, advanced] = ['rows', 'labs', 'about', 'advanced'].map((group) => rowsOf(state, id, group));
  const key = advancedKey(id);
  return `
    <h2>${escapeHtml(title)}</h2>
    ${recovery?.section === id ? renderRecovery(recovery) : ''}
    ${id === 'ai' ? renderRoles(state) : ''}
    ${renderRows(state, rows)}
    ${labs.length ? `<h3 class="settings-sub">Labs</h3><p class="setting-note">${escapeHtml(LABS_INTRO)}</p>${renderRows(state, labs)}` : ''}
    ${renderRows(state, about)}
    ${advanced.length ? `<details class="settings-more" data-key="${key}" data-remember="${key}"${disclosureOpen(state, key) ? ' open' : ''}>
      <summary>Advanced (${advanced.length})</summary>${renderRows(state, advanced)}
    </details>` : ''}`;
};

const ROLES = [
  ['sorting', 'Sorting', 'Organises what arrives and spots what matters.'],
  ['intelligence', 'Writing', 'Writes the Brief, summaries and suggestions.'],
  ['assistant', 'Answering', 'Answers questions and helps you act.'],
];

function renderRoles({ server, settings }) {
  const roles = settings.intelligenceChoices?.rolesStatus || server.ai?.roles;
  if (!roles) return '';
  const configured = settings.intelligenceChoices;
  const custom = configured?.jobMode === 'custom';
  return `${configured ? `<div class="setting">
    <div class="setting-text"><label for="intelligence-mode"><b>One AI for everything, or one per task</b></label><span class="setting-note">Tasks: Sorting, Writing, Answering.</span></div>
    <select id="intelligence-mode" data-action="intelligence-choice" data-id="jobMode" ${settings.rolesPending ? 'disabled' : ''}>
      <option value="&quot;recommended&quot;" ${custom ? '' : 'selected'}>One for everything</option>
      <option value="&quot;custom&quot;" ${custom ? 'selected' : ''}>One per task</option>
    </select>
    ${settings.rolesUse === 'jobMode' ? roleFeedback(settings) : ''}
    </div>` : ''}
    ${renderRoleCards(roles, configured)}
    ${configured?.options?.length ? `<div class="settings-rows" id="intelligence-custom">
      ${(custom ? [['main', 'Writing'], ['sorting', 'Sorting'], ['ask', 'Answering']] : [['main', 'AI for every task']]).map(([use, label]) =>
        roleControl(use, label, configured, settings)).join('')}</div>` : ''}
    ${!settings.rolesUse ? roleFeedback(settings) : ''}`;
}

function roleFeedback({ rolesFeedback }) {
  return rolesFeedback ? `<small role="status">${escapeHtml(rolesFeedback)}</small>` : '';
}

function roleControl(use, label, config, settings) {
  const current = use === 'main' ? config.main : config.for[use];
  const options = use === 'sorting' ? sortingOptions(config) : config.options;
  const choices = options.flatMap((option) => {
    const models = [null, ...new Set(option.models || [])];
    return models.map((model) => ({
      key: JSON.stringify(choiceForOption(option, model)),
      name: model ? `${option.label} · ${model}` : option.label,
      selected: current && sameModelProvider(option.choice, current)
        && (model ? model === current.model : (option.choice.model || 'default') === (current.model || 'default')),
    }));
  });
  const needsPlaceholder = !choices.some(({ selected }) => selected);
  return `<div class="setting"><label for="inline-role-${use}">${label}</label>
    <select id="inline-role-${use}" data-action="intelligence-choice" data-id="${use}" ${settings.rolesPending ? 'disabled' : ''}>
      ${use !== 'main' ? `<option value="null" ${!current ? 'selected' : ''}>Same as Writing</option>` : ''}
      ${needsPlaceholder && (current || use === 'main') ? `<option disabled selected>${escapeHtml(current?.model || 'Choose an AI')}</option>` : ''}
      ${choices.map(({ key, name, selected }) => `<option value="${escapeHtml(key)}" ${selected ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('')}
    </select>${settings.rolesUse === use ? roleFeedback(settings) : ''}</div>`;
}

function renderRoleCards(roles, configured) {
  return `<div class="settings-roles">${ROLES.map(([id, title, detail]) => {
    const role = roles[id];
    if (!role) return '';
    const choice = configured?.roles?.[id] || configured?.main;
    const installedCli = choice?.type === 'cli' && configured.options.find((option) => sameModelProvider(option.choice, choice));
    const signInUnknown = installedCli && !installedCli.signedIn;
    return `<section class="setting"><div class="setting-text">
      <b>${title}</b><span class="setting-note">${detail}</span>
      ${role.label ? `<span class="setting-note">${escapeHtml([role.label, role.model].filter(Boolean).join(' · '))}</span>` : ''}
      ${typeof role.staysLocal === 'boolean' ? `<span class="setting-note">${role.staysLocal ? 'Runs on this computer or your private network' : 'Shared text is sent to the cloud'}</span>` : ''}
    </div><span class="setting-value ${role.available && !signInUnknown ? 'is-ready' : ''}">${role.available ? signInUnknown ? 'Sign-in unconfirmed' : 'Ready' : role.state === 'none' ? 'Set-up needed' : 'Unavailable'}</span></section>`;
  }).join('')}</div>`;
}

function renderResults(state, query) {
  const results = findSettings(state, query);
  const closest = results.length ? [] : findClosest(state, query);
  const isNothing = !results.length && !closest.length;
  return `
    <div role="status">
      <h2>${results.length ? `${results.length} ${results.length === 1 ? 'result' : 'results'}` : isNothing ? 'Nothing found' : 'Nothing matches all of that'}</h2>
      ${isNothing ? `<p class="settings-none">Nothing in Settings matches “${escapeHtml(query)}”. Try another word, or choose a section.</p>` : results.length ? '' : '<p class="settings-none">These come closest.</p>'}
    </div>
    ${isNothing ? '' : '<p class="settings-keys" aria-hidden="true"><kbd>↑</kbd> <kbd>↓</kbd> to move, <kbd>Enter</kbd> to open, <kbd>Space</kbd> to switch on or off</p>'}
    ${[...results, ...closest].map(({ setting, section, value }, index) => renderSetting(state, setting, { place: `${section}${value && !['choice', 'switch'].includes(setting.control.kind) ? ` · ${value}` : ''}`, isFirst: index === 0 })).join('')}`;
}

/** One row: what it is, what it does, and its control. A search shows the same row, with the section it is in. */
function renderSetting(state, setting, { place = '', isFirst = false } = {}) {
  const { id, title, control } = setting;
  const note = noteOf(setting, state);
  const isWide = control.kind === 'custom' && !place;
  const value = !place && ['button', 'link'].includes(control.kind) ? valueOf(setting, state) : '';
  const heading = place
    ? `<button type="button" class="setting-open ${isFirst ? 'is-first' : ''}" data-action="open-setting" data-id="${id}"><b id="label-${id}">${escapeHtml(title)}</b><span class="setting-place">${escapeHtml(place)}</span></button>`
    : `<b id="label-${id}">${escapeHtml(title)}</b>`;
  return `
    <section class="setting ${isWide ? 'is-wide' : ''} ${state.settings.target === id ? 'is-target' : ''}" id="setting-${id}" data-key="setting-${id}-${state.settings.target === id ? state.settings.seq : 0}" aria-labelledby="label-${id}">
      <div class="setting-text">${heading}${note ? `<span class="setting-note">${escapeHtml(note)}</span>` : ''}</div>
      ${value ? `<span class="setting-value">${escapeHtml(value)}</span>` : ''}
      ${control.kind === 'custom' && place && !control.inSearch ? `<button type="button" class="btn" data-action="open-setting" data-id="${id}">Open</button>` : renderControl(state, setting)}
      ${id === 'modules.theme' && !place && !state.isReadOnly ? renderThemes(state) : ''}
    </section>`;
}

function renderControl(state, { id, control }) {
  switch (control.kind) {
    case 'locked':
      return `<span class="setting-value" id="control-${id}">On · Locked</span>`;
    case 'choice': {
      const sample = id === 'modules.lightLook' || id === 'modules.darkLook'
        ? `<span class="look-sample" data-theme="${escapeHtml(control.value(state))}" aria-hidden="true"><span>Aa</span></span>`
        : '';
      return `${sample}<select id="control-${id}" data-action="change-setting" data-id="${id}" aria-labelledby="label-${id}">${optionsOf(control, state)
        .map(({ value, label }) => `<option value="${value}" ${control.value(state) === value ? 'selected' : ''}>${escapeHtml(label)}</option>`)
        .join('')}</select>`;
    }
    case 'switch':
      return `<button type="button" role="switch" class="switch" id="control-${id}" data-action="switch-setting" data-id="${id}" aria-checked="${Boolean(control.value(state))}" aria-labelledby="label-${id}"><i></i></button>`;
    case 'button':
      return `<button type="button" class="btn" id="control-${id}" data-action="${control.action || 'run-setting'}" data-id="${id}" aria-describedby="label-${id}">${escapeHtml(typeof control.label === 'function' ? control.label(state) : control.label)}</button>`;
    case 'link':
      return `<a class="btn" id="control-${id}" href="${control.href}" target="_blank" rel="noopener noreferrer" aria-describedby="label-${id}">${iconSvg('external', 15)}<span>${escapeHtml(control.label)}</span></a>`;
    default:
      return `<div class="setting-custom">${CUSTOM_CONTROLS[control.name](state)}</div>`;
  }
}
