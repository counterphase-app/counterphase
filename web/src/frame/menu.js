import { profileName, profileRecovery } from './profile.js';
import { escapeHtml } from '../shared/html.js';
import { brandMarkSvg, iconSvg } from '../shared/icons.js';
import { shortcutLabelOf } from '../shared/shortcuts.js';
import { renderTopBarUpdateNotice } from './banners.js';
import { renderTopBarPlayer } from '../player/views.js';
import { DEFAULT_SECTION_IDS, LIVE_DEFAULT_SECTION_IDS } from '../state/customization.js';
import { initialsOf } from '../shared/initials.js';

const modeChip = ({ info, isLiveMode, isSnapshotMode, isServerMode, live }) => {
  if (isServerMode || info.mode === 'demo') return '';
  const label = isLiveMode ? (live?.status === 'disconnected' ? 'Ended' : 'Live') : isSnapshotMode ? 'Snapshot' : 'Demo';
  return `<span class="mode-chip" title="${escapeHtml(info.detail)}">${label}</span>`;
};

/** With an AI the same bar also asks. */
const findName = (state) => (state.server.ask ? 'Find or ask' : 'Find');
export const isCurrent = (place, state) => place.sections.includes(state.section);

/** Mail that waits for the person. The other places have no number, because nothing there asks for an answer. */
export const countOf = (place, state) => place.id === 'mail' && state.showReplyCount !== false ? state.counts.mail : 0;

const tile = (tone, icon) => `<span class="tile tone-${tone}">${iconSvg(icon, 18)}</span>`;

const primaryModules = new Set(['feed', 'mail']);
const primaryEnds = ['brief', 'saved'];

function primaryPlaces(state) {
  if (state.isServerMode) return state.places;
  const modules = state.places.filter(({ id }) => primaryModules.has(id));
  // The demo and readers keep their original section IDs and shortcut numbering.
  if (!state.isServerMode && state.visibleSectionIds) {
    const defaults = state.isLiveMode ? LIVE_DEFAULT_SECTION_IDS : DEFAULT_SECTION_IDS;
    const visible = defaults.filter((id) => state.visibleSectionIds.includes(id));
    const usesDefaultOrder = visible.length === state.visibleSectionIds.length
      && visible.every((id, index) => state.visibleSectionIds[index] === id);
    if (!usesDefaultOrder) {
      return state.places.filter(({ id }) => primaryModules.has(id) || primaryEnds.includes(id));
    }
    modules.sort((a, b) => Number(b.id === 'feed') - Number(a.id === 'feed'));
  }
  return [
    ...state.places.filter(({ id }) => id === 'brief'),
    ...modules,
    ...state.places.filter(({ id }) => id === 'saved'),
  ];
}

export const secondaryPlaces = (state) => state.isServerMode ? [] : state.places.filter(({ id }) => !primaryModules.has(id) && !primaryEnds.includes(id));

export function preparationStatus({ firstBriefPreparation, server }) {
  if (!firstBriefPreparation || Date.now() - firstBriefPreparation > 86400000) return '';
  if (server.brief?.edition?.state === 'ready') return 'Your first Brief is ready';
  if (server.brief?.edition?.state === 'writing') return 'Writing your Brief';
  if (server.checks?.some(({ state }) => ['waiting', 'checking'].includes(state))) return 'Connecting sources';
  if (server.ai?.waiting > 0) return `Sorting ${server.ai.waiting} remaining`;
  return '';
}

export function renderMenu(state) {
  const isEnded = state.isLiveMode && state.live?.status === 'disconnected';
  const initials = initialsOf(profileName(state));
  const findKey = shortcutLabelOf(state.shortcuts, 'find');
  return `
    <header class="menu" aria-label="Counterphase">
      ${state.navigationLayout === 'sidebar' ? `<button type="button" class="nav sidebar-toggle" data-action="toggle-sidebar" aria-expanded="${!state.sidebarCollapsed}" aria-label="${state.sidebarCollapsed ? 'Expand navigation' : 'Collapse navigation'}" title="${state.sidebarCollapsed ? 'Expand navigation' : 'Collapse navigation'}">${iconSvg('panel', 18)}</button>` : ''}
      <div class="shell-brand">${brandMarkSvg(24)}<span>Counterphase</span>${modeChip(state)}</div>
      <nav class="nav-list" aria-label="Places">
        ${isEnded ? '' : primaryPlaces(state).map((place) => renderPlace(place, state)).join('')}
      </nav>
      ${state.navigationLayout === 'sidebar' && state.isServerMode && !isEnded ? renderLibrary() : ''}
      <div class="menu-tools">
        ${isEnded ? '' : renderTopBarUpdateNotice(state)}
        ${isEnded ? '' : `<button type="button" class="nav nav-find" data-action="open-find" aria-label="${findName(state)}" title="${findName(state)} (${escapeHtml(findKey)})">${iconSvg('search', 18)}<span>${findName(state)}</span><kbd aria-hidden="true">${typeof navigator === 'undefined' || /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'}</kbd></button>`}
        ${isEnded || state.navigationLayout === 'sidebar' ? '' : renderTopBarPlayer(state)}
        <button type="button" class="nav nav-more" data-action="open-menu" data-menu="phone-places" data-key="phone-places" aria-label="Profile" title="Profile" aria-haspopup="menu"><span class="profile-initial" aria-hidden="true">${initials ? escapeHtml(initials) : iconSvg('profile', 18)}</span>${!isEnded && (profileRecovery(state) || state.sectionRefresh?.mail?.failed) ? '<i class="profile-attention" aria-hidden="true"></i><span class="sr-only">Needs attention</span>' : ''}</button>
      </div>
      ${state.navigationLayout === 'sidebar' ? `<button type="button" class="nav sidebar-settings" data-action="take-result" data-act="open-setting" data-id="general" aria-label="Settings" title="Settings">${iconSvg('gear', 17)}<span>Settings</span></button>` : ''}
    </header>
  `;
}

function renderLibrary() {
  const entries = [['saved-feed', 'saved', 'Saved'], ['note', 'note', 'Notes'], ['pinned', 'pin', 'Pinned'], ['archive', 'archive', 'Archive']];
  return `<nav class="sidebar-library" aria-label="Library"><p>Library</p>${entries.map(([id, icon, label]) =>
    `<button type="button" class="nav" ${id === 'note' ? 'data-action="nav" data-section="note"' : `data-action="take-result" data-act="command" data-id="${id}"`} aria-label="${label}" title="${label}">${iconSvg(icon, 17)}<span>${label}</span></button>`
  ).join('')}</nav>`;
}

function renderPlace(place, state) {
  const count = countOf(place, state);
  return `
    <button type="button" class="nav" data-action="nav" data-section="${place.sections[0]}" aria-label="${place.label}" title="${place.label} (${place.key})" aria-current="${isCurrent(place, state) ? 'page' : 'false'}">
      ${tile(place.tone, place.icon)}<span>${place.label}</span>${count ? `<span class="nav-count">${count}</span>` : ''}
    </button>`;
}


/** Keep the primary places within reach on a phone. */
export function renderTabs(state) {
  if (state.isLiveMode && state.live?.status === 'disconnected') return '';
  const available = state.places;
  const core = ['brief', 'feed', 'mail', 'calendar', ...(state.isServerMode ? ['saved'] : [])].flatMap((id) => {
    const place = available.find((entry) => entry.id === id);
    return place ? [place] : [];
  });
  return `
    <nav class="tabs" aria-label="Places">
      ${core.map((place) => `
        <button type="button" class="tab tone-${place.tone}" data-action="nav" data-section="${place.sections[0]}" aria-current="${isCurrent(place, state) ? 'page' : 'false'}">${iconSvg(place.icon, 21)}<span>${place.label}</span>${tabCount(countOf(place, state))}</button>
      `).join('')}
      <button type="button" class="tab" data-action="toggle-panel" aria-expanded="${state.panel.isOpen}">${iconSvg('panel', 21)}<span>Panel</span></button>
    </nav>
  `;
}

const tabCount = (count) => count ? `<span class="tab-count" aria-label="${count} need attention">${count > 99 ? '99+' : count}</span>` : '';
