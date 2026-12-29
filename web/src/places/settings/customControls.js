import { FEED_PARTS } from '../../frame/placeList.js';
import { renderAgents } from '../agents/views.js';
import { renderSessionSettings } from '../sessions/views.js';
import { briefControls } from '../brief/settings.js';
import { journalControls } from '../journal/views.js';
import { knowledgeControls } from '../knowledge/views.js';
import { renderWorkSettings } from '../work/views.js';
import { renderTaskAppsSettings } from '../taskApps/views.js';
import { calendarControls } from '../calendar/settings.js';
import { panelControls } from '../../panel/settings.js';
import { widgetsFor } from '../../panel/widgets.js';
import { renderSpending, renderSpendingLimit } from './spending.js';
import { renderGrokUsage } from './grokUsage.js';
import { renderSpeechModel } from '../../shared/dictation/settings.js';
import { renderAttachFolders, renderMailSignAs, renderReadLanguages, renderTabMarker } from '../mail/settings.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { tileClass } from '../../shared/identity.js';
import { initialsOf } from '../../shared/initials.js';
import { MODULE_NAMES } from '../../shared/kinds.js';
import { MODULE_OF_SECTION, SECTION_OF_MODULE } from '../../shared/moduleOrder.js';
import {
  BUG_REPORT_URL, CONTACT_ADDRESS, FEATURE_REQUEST_MAIL, FEATURE_REQUEST_URL, PROBLEM_REPORT_MAIL,
  RELEASE_STAGE, UPDATE_COMMAND, UPDATE_WORDS,
} from '../../shared/updates.js';
import { leftAloneText } from './choices.js';
import { renderShortcutsControl } from './shortcuts.js';
import { renderWhere } from './where.js';
import { renderBackups, renderKept, renderRecentChanges, renderSpace } from '../keep/views.js';
import { renderFelt, renderHidden, renderRules } from '../algorithm/ruleViews.js';
import { renderGoals, renderOverrides } from '../algorithm/goalsViews.js';
import { renderLocalLabels } from '../algorithm/labelViews.js';
import { renderPeople } from '../algorithm/peopleViews.js';
import { renderTaste } from '../algorithm/tasteViews.js';
import { renderInterestsControl, renderLess } from '../algorithm/views.js';

/** The names of the modules that the person can switch. Others come when they do something here. */
export const MODULE_LOOK = Object.freeze({
  mail: { icon: 'mail', tone: 'mail' },
  calendar: { icon: 'calendar', tone: 'today' },
  reminders: { icon: 'clock', tone: 'today' },
  notes: { icon: 'note', tone: 'saved' },
  feeds: { icon: 'reading', tone: 'world' },
  youtube: { icon: 'video', tone: 'world' },
  social: { icon: 'social', tone: 'world' },
  podcasts: { icon: 'podcast', tone: 'world' },
  progress: { icon: 'projects', tone: 'voice' },
});

const CAN_HAVE_TAB = ['youtube', 'social', 'podcasts'];

/** These two are no modules: the Brief opens the menu and Saved closes it. */
const ENDS = { today: { label: 'Brief', icon: 'brief', tone: 'voice' }, saved: { label: 'Saved', icon: 'saved', tone: 'saved' } };

/**
 * The modules of the person, from the server or else from the layout of this page. One that an agent left out of the page
 * shows as off, because that is what the person sees. `wasOn` is what the server keeps.
 */
export function modulesOf(state) {
  const { chosen, allowedSectionIds, visibleSectionIds } = state;
  if (chosen?.modules) {
    return chosen.modules.filter(({ id, ready }) => MODULE_LOOK[id] && ready !== false).map((module) => {
      const section = SECTION_OF_MODULE[module.id];
      return { ...module, section, on: module.on && (!section || visibleSectionIds.includes(section)), wasOn: module.on };
    });
  }
  const sections = allowedSectionIds.filter((id) => MODULE_OF_SECTION[id]);
  const shown = visibleSectionIds.filter((id) => MODULE_OF_SECTION[id]);
  return [...shown, ...sections.filter((id) => !shown.includes(id))].map((section) => ({ id: MODULE_OF_SECTION[section], section, on: shown.includes(section) }));
}

const renderSwitch = (act, id, label, isOn, isLast) =>
  `<button type="button" role="switch" class="switch" id="module-${id}" data-action="${act}" data-id="${id}" aria-checked="${isOn}" aria-label="${label}" ${isOn && isLast ? 'disabled title="Something has to stay"' : ''}><i></i></button>`;

function renderModules(state) {
  const modules = modulesOf(state);
  const ends = Object.keys(ENDS).filter((id) => state.allowedSectionIds.includes(id));
  const isLast = modules.filter(({ on }) => on).length + ends.filter((id) => state.visibleSectionIds.includes(id)).length === 1;
  const canHaveTab = Boolean(state.chosen?.modules);
  const renderEnd = (section) => {
    if (!ends.includes(section)) return '';
    const { label, icon, tone } = ENDS[section];
    const isOn = state.visibleSectionIds.includes(section);
    return `<li data-key="module-${section}" class="${isOn ? '' : 'is-off'}"><span class="tile tone-${tone}">${iconSvg(icon, 15)}</span><b>${label}</b><span class="choice-tools">${renderSwitch('toggle-section', section, label, isOn, isLast)}</span></li>`;
  };
  return `<ul class="choice-list">${renderEnd('today')}${modules
    .map(({ id, on, ownTab }, index) => {
      const label = MODULE_NAMES[id];
      const { icon, tone } = MODULE_LOOK[id];
      const move = (delta, name) => `<button type="button" class="icon-btn is-${name}" id="module-${name}-${id}" data-action="move-module" data-id="${id}" data-delta="${delta}" ${modules[index + delta] ? '' : 'disabled'} aria-label="Move ${label} ${name}">${iconSvg('down', 15)}</button>`;
      return `
      <li data-key="module-${id}" class="${on ? '' : 'is-off'}">
        <span class="tile tone-${tone}">${iconSvg(icon, 15)}</span><b>${label}</b>
        ${canHaveTab && on && CAN_HAVE_TAB.includes(id) ? `<label class="own-tab"><input type="checkbox" class="switch" role="switch" id="module-tab-${id}" data-action="module-tab" data-id="${id}" ${ownTab ? 'checked' : ''} /> Own place in the menu</label>` : ''}
        <span class="choice-tools">${move(-1, 'up')}${move(1, 'down')}${renderSwitch('toggle-module', id, label, on, isLast)}</span>
      </li>`;
    })
    .join('')}${renderEnd('saved')}</ul>
    ${modules.some(({ id }) => FEED_PARTS.some(({ module }) => module === id)) ? '<p class="setting-note">Articles, YouTube, Social and Podcasts come together in Feed.</p>' : ''}`;
}

const renderWidgets = (state) => `
  <ul class="choice-list">${widgetsFor(state).map(({ id, title, name, icon, tone }) => `
    <li data-key="widget-${id}"><span class="tile tone-${tone}">${iconSvg(icon, 15)}</span><b>${name || title}</b>
      <button type="button" role="switch" class="switch" id="widget-${id}" data-action="toggle-widget" data-id="${id}" aria-checked="${state.panel.order.includes(id)}" aria-label="${name || title}"><i></i></button></li>`).join('')}</ul>`;

/** Only the latest can be undone, then the one before it. */
function renderChanges(state) {
  const when = (at) => new Date(at).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const versions = state.server.layout?.versions || [];
  return `
    ${
      versions.length
        ? `<ol class="change-list">${versions.map(({ by, label, at }) => `<li><span>${escapeHtml(label)}</span><em>${{ agent: 'Your agent', ask: 'You, through Ask' }[by] || 'You'} · ${escapeHtml(when(at))}</em></li>`).join('')}</ol>`
        : '<p class="setting-note">Nothing yet. You can also tell your agent what to change, such as “put podcasts first” or “less about crypto”.</p>'
    }
    <div class="setting-buttons">
      ${state.canUndoCustomization ? '<button type="button" class="btn" id="undo-layout" data-action="undo-customization">Undo the last change</button>' : ''}
      ${state.isCustomized ? '<button type="button" class="btn" id="reset-layout" data-action="reset-customization">Back to the defaults</button>' : ''}
    </div>`;
}

const BY = { rule: 'By a rule' };

/** Rules first, because one of them can hold many items. */
function renderPrivateItems(state) {
  const items = state.items.filter((item) => item.private && item.private.by !== 'account');
  const accounts = [...new Set(state.items.filter((item) => item.private?.by === 'account').map(({ sourceLabel }) => sourceLabel))];
  const { leftAlone } = state.chosen || {};
  const whole = accounts.map((label) => `<li data-key="account-${escapeHtml(label)}">${iconSvg('lock', 15)}<b>${escapeHtml(`Everything in ${label}`)}</b><span class="setting-note">This account is kept private</span></li>`);
  const rules = state.privateRules.map(({ id, type, label, value }) => `
    <li data-key="rule-${escapeHtml(id)}">${iconSvg('lock', 15)}<b>${escapeHtml(`Everything ${type === 'folder' ? 'in' : 'from'} ${label || value}`)}</b>
      <button type="button" class="btn" data-action="remove-private-rule" data-id="${escapeHtml(id)}">Remove</button></li>`);
  const marked = items.map((item) => `
    <li data-key="private-${escapeHtml(item.id)}">${iconSvg('lock', 15)}<b>${escapeHtml(item.title)}</b>
      ${BY[item.private.by] ? `<span class="setting-note">${BY[item.private.by]}</span>` : `<button type="button" class="btn" data-action="unmark-private" data-id="${escapeHtml(item.id)}">No longer private</button>`}</li>`);
  return `
    ${leftAlone ? `<p class="setting-note">${escapeHtml(leftAloneText(leftAlone.count))}</p>` : ''}
    ${
      whole.length + rules.length + marked.length
        ? `<ul class="choice-list">${[...whole, ...rules, ...marked].join('')}</ul>`
        : '<p class="setting-note">None yet. Open an item and choose “Mark as private” under the three dots.</p>'
    }`;
}

function formatUpdateTime(at) {
  return new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function renderAbout(state) {
  const updates = state.server?.updates;
  const version = updates?.currentVersion || state.server?.version;
  const versionBase = version ? `Version ${version}` : 'From a source folder';
  const stageMark = RELEASE_STAGE ? ` <span class="stage-mark">${escapeHtml(RELEASE_STAGE)}</span>` : '';
  const checking = Boolean(state.updates?.checking || updates?.checking);
  const copied = Boolean(state.updates?.copied);
  const metaParts = [];
  if (updates?.applicable) {
    if (updates.availableVersion) {
      metaParts.push(UPDATE_WORDS.available(updates.availableVersion));
      if (updates.lastCheckedAt) metaParts.push(UPDATE_WORDS.lastChecked(formatUpdateTime(updates.lastCheckedAt)));
    } else if (updates.lastCheckedAt) {
      metaParts.push(UPDATE_WORDS.upToDate);
      metaParts.push(UPDATE_WORDS.lastChecked(formatUpdateTime(updates.lastCheckedAt)));
    } else {
      metaParts.push(UPDATE_WORDS.notCheckedYet);
    }
  } else {
    metaParts.push(UPDATE_WORDS.notApplicable);
  }
  const command = updates?.command || UPDATE_COMMAND;
  const reportOpen = Boolean(state.updates?.reportOpen);
  const reportLoading = Boolean(state.updates?.reportLoading);
  const reportText = state.updates?.reportText || '';
  const reportError = state.updates?.reportError || '';
  const reportCopied = Boolean(state.updates?.reportCopied);
  return `
    <div class="about-update">
      <p class="about-meta"><span class="about-version">${escapeHtml(versionBase)}${stageMark}</span>${metaParts.length ? ` · ${escapeHtml(metaParts.join(' · '))}` : ''}${updates?.applicable && updates.availableVersion && updates.notesUrl ? ` · <a class="update-banner-link" href="${escapeHtml(updates.notesUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(UPDATE_WORDS.whatsNew)}</a>` : ''}</p>
      ${updates?.applicable && updates.availableVersion && updates.notes ? `<p class="setting-note">${escapeHtml(updates.notes)}</p>` : ''}
      ${updates?.applicable && updates.availableVersion ? `<p class="about-cmd"><code class="mono">${escapeHtml(command)}</code><button type="button" class="btn" data-action="update-copy">${escapeHtml(copied ? UPDATE_WORDS.copied : UPDATE_WORDS.copy)}</button></p>` : ''}
      <div class="setting-buttons">
        ${updates?.applicable ? `<button type="button" class="btn" id="update-check" data-action="update-check" ${checking ? 'disabled' : ''}>${escapeHtml(checking ? UPDATE_WORDS.checkingButton : UPDATE_WORDS.checkButton)}</button>` : ''}
        <button type="button" class="btn" id="control-general.about" data-action="report-problem-open" aria-expanded="${reportOpen}">${escapeHtml(UPDATE_WORDS.reportProblem)}</button>
        <a class="btn" href="${escapeHtml(FEATURE_REQUEST_URL)}" target="_blank" rel="noopener noreferrer">${escapeHtml(UPDATE_WORDS.requestFeature)}</a>
      </div>
      <p class="setting-note">${escapeHtml(UPDATE_WORDS.noGithub)} <a class="update-banner-link" href="${escapeHtml(FEATURE_REQUEST_MAIL)}">${escapeHtml(CONTACT_ADDRESS)}</a>.</p>
      ${reportOpen ? `
        <section class="about-report" aria-label="Report a problem">
          <p class="setting-note">Nothing is sent automatically. Review every line below before copying or saving.</p>
          ${reportError
            ? `<p class="setting-note is-problem" role="alert">${escapeHtml(reportError)}</p>`
            : reportLoading
              ? '<p class="setting-note">Preparing diagnostic report…</p>'
              : `<textarea class="about-report-text mono" readonly rows="14" aria-label="Diagnostic report">${escapeHtml(reportText)}</textarea>`}
          <div class="setting-buttons">
            <button type="button" class="btn" data-action="report-problem-copy" ${reportText ? '' : 'disabled'}>${escapeHtml(reportCopied ? 'Copied' : 'Copy')}</button>
            <button type="button" class="btn" data-action="report-problem-save" ${reportText ? '' : 'disabled'}>Save as file</button>
            <button type="button" class="btn is-quiet" data-action="report-problem-close">Close</button>
          </div>
          <p class="setting-note"><a class="update-banner-link" href="${escapeHtml(BUG_REPORT_URL)}" target="_blank" rel="noopener noreferrer">${escapeHtml(UPDATE_WORDS.openOnGithub)}</a> ${escapeHtml(UPDATE_WORDS.orSendTo)} <a class="update-banner-link" href="${escapeHtml(PROBLEM_REPORT_MAIL)}">${escapeHtml(CONTACT_ADDRESS)}</a>.</p>
          <p class="setting-note">${escapeHtml(UPDATE_WORDS.attachYourself)}</p>
        </section>` : ''}
    </div>`;
}

function renderFavouritesList(state) {
  const favs = state.feed?.favourites || [];
  const editing = Boolean(state.feed?.editingFavourites);
  if (!favs.length) return '<p class="setting-note">No favourites yet. Star a source or author from an opened item or its ··· menu.</p>';
  const items = state.items || [];
  const isAuthorOnly = (name) => {
    const key = name.trim().toLowerCase();
    return items.some((entry) => entry.author?.trim().toLowerCase() === key && entry.sourceLabel?.trim().toLowerCase() !== key);
  };
  return `<div class="fav-settings-wrap">
    <div class="fav-settings-list">${favs.map((name) => {
      const round = isAuthorOnly(name);
      // A favourite kept as a handle goes by the display name of its own posts, when some are here.
      const key = name.trim().toLowerCase();
      const own = items.find((entry) => entry.kind === 'social' && !entry.extra?.repostedBy
        && [entry.author, entry.sourceLabel].some((value) => value?.trim().toLowerCase() === key));
      return `<span class="fav-settings-item"><span class="tl xs ${tileClass(name)}${round ? ' round' : ''}" aria-hidden="true">${escapeHtml(initialsOf(own?.author, name) || '?')}</span><span>${escapeHtml(name)}</span>${editing
        ? `<button type="button" class="fav-settings-remove" data-action="remove-favourite" data-id="${escapeHtml(name)}" aria-label="Remove ${escapeHtml(name)} from favourites" title="Remove ${escapeHtml(name)} from favourites">${iconSvg('close', 13)}</button>`
        : ''}</span>`;
    }).join('')}</div>
    <button type="button" class="btn fav-settings-edit" data-action="edit-favourites" aria-pressed="${editing}">${editing ? 'Done' : 'Edit'}</button>
  </div>`;
}

export const CUSTOM_CONTROLS = {
  about: renderAbout,
  favouritesList: renderFavouritesList,
  shortcuts: renderShortcutsControl,
  ...briefControls,
  ...journalControls,
  ...knowledgeControls,
  work: renderWorkSettings,
  taskApps: renderTaskAppsSettings,
  ...calendarControls,
  ...panelControls,
  modules: renderModules,
  agents: renderAgents,
  sessions: renderSessionSettings,
  widgets: renderWidgets,
  changes: renderChanges,
  privateItems: renderPrivateItems,
  grokUsage: (state) => renderGrokUsage(state.server.x),
  aiUsage: (state) => renderSpending(state.server.ai.usage),
  aiMonthly: renderSpendingLimit,
  topics: renderInterestsControl,
  less: (state) => renderLess(state.less),
  kept: renderKept,
  recentChanges: renderRecentChanges,
  space: renderSpace,
  where: renderWhere,
  backups: renderBackups,
  rules: renderRules,
  people: renderPeople,
  goals: renderGoals,
  overrides: renderOverrides,
  taste: renderTaste,
  localLabels: renderLocalLabels,
  felt: renderFelt,
  hidden: renderHidden,
  speechModel: renderSpeechModel,
  attachFolders: renderAttachFolders,
  mailSignAs: renderMailSignAs,
  readLanguages: renderReadLanguages,
  tabMarker: renderTabMarker,
};
