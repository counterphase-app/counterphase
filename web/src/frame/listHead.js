import { renderImportantArrivals } from '../places/feed/views.js';
import { renderSectionRefreshButton, renderSectionRefreshStatus } from './sectionRefresh.js';
import { feedLookOf, feedPresentationOf } from '../places/feed/flow/state.js';
import { renderListView } from '../design/listView.js';
import { renderFeedLook } from '../places/feed/flow/views.js';
import { renderFeedSelectButton, renderFeedSelection } from '../places/feed/selection.js';
import { renderFeedSourceButton } from '../places/feed/sourceFilter.js';
import { renderTopicChip } from '../places/feed/trendingStrip.js';
import {
  canFilterSocialNetworks,
  connectedSocialNetworks,
  countSocialNetworks,
  effectiveSocialNetwork,
  shouldShowSocialNetworkFilter,
  socialNetworkLabel,
} from '../places/feed/socialNetworks.js';
import { MEDIA_KINDS, effectiveMediaKind, isMediaList, matchesMediaKind } from '../places/feed/mediaKinds.js';
import { escapeHtml } from '../shared/html.js';
import { shortcutLabelOf } from '../shared/shortcuts.js';
import { iconSvg } from '../shared/icons.js';
import { isPhone } from '../shared/widths.js';
import { computeVisibleItems } from '../shared/lists.js';
import { renderDensity, renderField } from '../shared/parts.js';
import { isCatchUp } from '../places/feed/catchUpOpen.js';
import { renderCatchUpTab } from '../places/feed/catchUpView.js';

export const STATUSES = Object.freeze([
  { id: 'active', label: 'Inbox', icon: 'mail' },
  { id: 'later', label: 'Later', icon: 'later' },
  { id: 'done', label: 'Done', icon: 'check' },
  { id: 'all', label: 'All', icon: 'many' },
]);
/** Only offered while a rule hides something in this place. */
const HIDDEN = { id: 'hidden', label: 'Hidden by rules', icon: 'eye' };
export const statusesIn = (state) => (state.statusFilter === 'hidden' || state.items.some((item) => item.hiddenBy && state.place.sections.includes(item.kind)) ? [...STATUSES, HIDDEN] : STATUSES);

/** The name of a place, what can be chosen there, and the search field. It stays in view above the list. */
export function renderListHead(state, { storyFeed = false } = {}) {
  const { place } = state;
  const refresh = place.id === 'feed' ? renderSectionRefreshButton(state, 'feed') : '';
  const arrivals = renderImportantArrivals(state);
  const isNotes = state.section === 'note';
  const savedFeed = state.isServerMode && state.section === 'feed' && state.statusFilter === 'saved';
  const hasField = (savedFeed && state.showsHighlights) || place.id === 'saved' || state.view.hasFilter || state.query;
  const connectedFeed = state.isServerMode && place.id === 'feed';
  const secondaryFeed = connectedFeed && !['priority', 'stories', 'list'].includes(feedLookOf(state));
  const hasSocialFilter = (place.id === 'feed' || state.section === 'social') && canFilterSocialNetworks(state);
  const showSocialFilter = shouldShowSocialNetworkFilter(state);
  const showMediaFilter = isMediaList(state) && Boolean(state.feed);
  const kinds = connectedFeed ? renderFeedType(state)
    : place.parts?.length > 1 && state.statusFilter !== 'saved' ? renderFeedPills(state) : '';
  const look = renderFeedLook(state);
  const presentation = connectedFeed && !state.isReadOnly && !(savedFeed && state.showsHighlights) && !['flow', 'stories'].includes(feedLookOf(state))
    ? `<div class="list-view-line">${renderListView('feed-presentation', 'Feed layout',
      feedPresentationOf(state))}</div>` : '';
  // Catch up has no filters of its own: the title, the menu and the lists.
  if (isCatchUp(state)) {
    return `<header class="list-head priority-list-head feed-head catch-up-head tone-${place.tone}">
      <div class="list-title">
        <h1>Feed</h1>
        <button type="button" class="icon-btn" data-action="open-menu" data-menu="feedOptions" aria-haspopup="menu" aria-label="Feed options" title="Feed options">${iconSvg('dots', 17)}</button>
      </div>
      ${renderFeedLists(state)}
      ${renderSectionRefreshStatus(state, 'feed')}
    </header>`;
  }
  // Feed, as in the design of 21 December: title, sort menu and ···; the four lists and Saved; the filter and Cards/List.
  if (connectedFeed && ((storyFeed && feedLookOf(state) !== 'stories') || (savedFeed && !state.showsHighlights))) {
    return `<header class="list-head priority-list-head feed-head tone-${place.tone}">
      <div class="list-title">
        ${state.fromBrief ? `<button type="button" class="back-pill" data-action="back-to-brief" title="Back (Esc)">${iconSvg('back', 16)}<span>Brief</span></button>` : ''}
        <h1>Feed</h1>
        ${savedFeed ? '' : renderFeedSort(state)}
        ${state.feedSelection ? renderFeedSelectButton(state) : ''}
        <button type="button" class="icon-btn" data-action="open-menu" data-menu="feedOptions" aria-haspopup="menu" aria-label="Feed options" title="Feed options"${state.sectionRefresh?.feed?.busy ? ' aria-busy="true"' : ''}>${iconSvg('dots', 17)}</button>
      </div>
      ${renderFeedLists(state)}
      ${showSocialFilter && !savedFeed ? renderSocialNetworkFilter(state, true) : ''}${showMediaFilter ? renderMediaKindFilter(state) : ''}
      <div class="priority-filter">
        ${renderField({ id: 'search-input', label: savedFeed ? 'Filter Saved' : 'Filter Feed', hint: isPhone() ? 'Filter' : '', value: state.query, icon: 'search', clear: 'clear-search' })}
        ${state.feed?.topic ? '' : renderFeedSourceButton(state)}
        ${presentation}
        ${renderTopicChip(state)}
      </div>
      ${arrivals}
      ${renderSectionRefreshStatus(state, 'feed')}
      ${renderFeedSelection(state)}
    </header>`;
  }
  return `
    <header class="list-head tone-${place.tone}">
      <div class="list-title">
        ${state.fromBrief ? `<button type="button" class="back-pill" data-action="back-to-brief" title="Back (Esc)">${iconSvg('back', 16)}<span>Brief</span></button>` : ''}
        <h1>${escapeHtml(place.label)}</h1>
        ${secondaryFeed && state.feed && !state.feed.showsTrending ? `<button type="button" class="btn show-trending-btn" data-action="show-trending" title="Show Trending in your feed">${iconSvg('trend', 14)}<span>Show trending</span></button>` : ''}
        ${connectedFeed ? `<button type="button" class="btn feed-saved" data-action="filter-status" data-status="${state.statusFilter === 'saved' ? 'active' : 'saved'}" data-save-drop aria-pressed="${state.statusFilter === 'saved'}">${iconSvg('saved', 15)}<span>Saved</span></button>
        <button type="button" class="icon-btn" data-action="open-menu" data-menu="feedOptions" aria-haspopup="menu" aria-label="Feed options" title="Feed options"${state.sectionRefresh?.feed?.busy ? ' aria-busy="true"' : ''}>${iconSvg('dots', 17)}</button>` : ''}
        ${place.id === 'mail' ? renderDensity(state, place.id) : ''}
        ${place.id === 'saved' || place.id === 'mail' || connectedFeed || state.statusFilter === 'saved' ? '' : renderStatusMenu(state)}
        ${connectedFeed && !storyFeed ? refresh : ''}
        ${renderFeedSelectButton(state)}
        ${place.id === 'saved' || (storyFeed && feedLookOf(state) !== 'stories') ? '' : `<button type="button" class="icon-btn" data-action="toggle-filter" title="Search in ${escapeHtml(place.label)} (${escapeHtml(shortcutLabelOf(state.shortcuts, 'search'))})" aria-label="Search in ${escapeHtml(place.label)}" aria-expanded="${Boolean(hasField)}">${iconSvg('search', 17)}</button>`}
      </div>
      ${place.id === 'mail' && state.isReadOnly ? '<p class="mail-list-note">Read-only mail. Refresh and compose in the connected app.</p>' : ''}
      ${place.sections.includes('note') || (place.id === 'saved' && state.isServerMode) ? renderSavedTabs(state) : ''}
      ${savedFeed ? `<div class="switch-tabs saved-tabs" role="group" aria-label="Saved sections">
        <button type="button" data-action="saved-view" data-view="items" aria-pressed="${!state.showsHighlights}">Saved items</button>
        <button type="button" data-action="saved-view" data-view="highlights" aria-pressed="${Boolean(state.showsHighlights)}">Highlights and notes</button>
      </div>` : place.id === 'mail' ? renderStatusPills(state)
        : kinds || look || hasSocialFilter || showMediaFilter || refresh || arrivals
          ? `<div class="list-kinds${hasSocialFilter || showMediaFilter ? ' has-social-filter' : ''}${showSocialFilter || showMediaFilter ? ' is-social-open' : ''}">
            ${connectedFeed ? look + kinds : kinds}
            ${showMediaFilter ? renderMediaKindFilter(state) : hasSocialFilter ? renderSocialNetworkFilter(state, showSocialFilter) : ''}
            ${connectedFeed ? '' : look + refresh}
            ${storyFeed ? '' : arrivals}
          </div>` : ''}
      ${presentation}
      ${connectedFeed && !['active', 'saved'].includes(state.statusFilter) ? `<p class="feed-scope">${feedStatusLabel(statusesIn(state).find(({ id }) => id === state.statusFilter))} <button type="button" data-action="filter-status" data-status="active">Back to Feed</button></p>` : ''}
      ${refresh ? renderSectionRefreshStatus(state, 'feed') : ''}
      ${renderFeedSelection(state)}
      ${
        hasField
          ? `<div class="list-find">${renderField({ id: 'search-input', label: place.id === 'saved' && state.showsInProgress ? 'Search started items' : `Search ${isNotes ? 'notes' : place.id === 'saved' && state.showsJournal ? 'journal' : (savedFeed || place.id === 'saved') && state.showsHighlights ? 'highlights and notes' : place.label.toLowerCase()}`, value: state.query, icon: 'search', clear: 'clear-search' })}
             ${isNotes && !state.isReadOnly ? `<button type="button" class="btn is-first tone-saved" data-action="toggle-composer">${iconSvg('plus', 15)}<span>New note</span></button>` : ''}</div>`
          : ''
      }
    </header>
  `;
}

const pill = ({ action, data, label, isOn, count }) =>
  `<button type="button" class="pill" data-action="${action}" ${data} aria-pressed="${isOn}">${label}${count ? `<span class="pill-count">${count}</span>` : ''}</button>`;

const renderStatusPills = (state) => `
  <div class="pills" role="group" aria-label="Which mail">
    ${statusesIn(state).map(({ id, label }) => pill({ action: 'filter-status', data: `data-status="${id}"`, label, isOn: state.statusFilter === id, count: id === 'active' && state.counts.mail })).join('')}
  </div>`;

export const feedStatusLabel = (status) => ({ active: 'New', later: 'Snoozed' })[status?.id] || status?.label || '';

function renderFeedType(state) {
  if ((feedLookOf(state) === 'stories' && state.section === 'feed') || state.statusFilter === 'saved' || !state.place.parts?.length) return '';
  const labels = { reading: 'Articles', video: 'Videos', podcast: 'Podcasts', social: 'Social' };
  const types = [{ section: 'feed', label: 'Everything' }, ...state.place.parts];
  return `<div class="format-choices" role="group" aria-label="Filter by format">
    ${types.map(({ section, label }) => `<button type="button" data-action="nav" data-section="${section}" aria-pressed="${state.section === section}">${section === 'feed' ? '' : iconSvg(section, 15)}${section === 'social' ? 'Posts' : labels[section] || escapeHtml(label)}</button>`).join('')}
  </div><select class="feed-type" aria-label="Item type" data-action="feed-type">
    ${[{ section: 'feed', label: 'All types' }, ...state.place.parts].map(({ section, label }) =>
      `<option value="${section}"${state.section === section ? ' selected' : ''}>${labels[section] || label}</option>`).join('')}
  </select>`;
}

/** Priority or Newest, as a menu on the title row. */
function renderFeedSort(state) {
  const label = feedLookOf(state) === 'list' ? 'Newest' : 'Priority';
  return `<button type="button" class="feed-sort" data-action="open-menu" data-menu="feedSort" aria-haspopup="menu" aria-label="Sort: ${label}">${label}${iconSvg('down', 15)}</button>`;
}

/** The four lists in one row. */
export function renderFeedLists(state) {
  const parts = (state.place.parts || []).map(({ section }) => section);
  const media = parts.includes('podcast') ? 'podcast' : parts.includes('video') ? 'video' : '';
  const lists = [
    { section: 'feed', label: 'All', on: state.section === 'feed' },
    parts.includes('reading') && { section: 'reading', label: 'Read', on: state.section === 'reading' },
    media && { section: media, label: 'Listen &amp; watch', on: ['podcast', 'video'].includes(state.section) },
    parts.includes('social') && { section: 'social', label: 'Social', on: state.section === 'social' },
  ].filter(Boolean);
  return `<div class="feed-lists">
    <div class="switch-tabs feed-look" role="group" aria-label="Feed lists">
      ${renderCatchUpTab(state)}
      ${lists.map(({ section, label, on }) => `<button type="button" data-action="nav" data-section="${section}" aria-pressed="${on && state.statusFilter !== 'saved' && !isCatchUp(state)}" title="${label}">${section === 'feed' ? '' : iconSvg(section, 15)}<span>${label}</span></button>`).join('')}
    </div>
  </div>`;
}

const renderFeedPills = (state) => `
  <div class="pills" role="group" aria-label="What kind">
    ${[{ section: 'feed', label: 'All' }, ...state.place.parts].map(({ section, label }) => pill({ action: 'nav', data: `data-section="${section}"`, label, isOn: state.section === section })).join('')}
  </div>`;

export function renderSocialNetworkFilter(state, isOpen = shouldShowSocialNetworkFilter(state)) {
  if (!isOpen) {
    return '<div class="social-networks-wrap" aria-hidden="true" inert><div class="social-networks"></div></div>';
  }
  const connected = connectedSocialNetworks(state);
  const active = effectiveSocialNetwork(state);
  const allSocialItems = computeVisibleItems(
    { ...state, feed: state.feed ? { ...state.feed, socialNetwork: 'all' } : state.feed },
    state.interestMatchesById,
  );
  const counts = countSocialNetworks(allSocialItems);
  return renderChips('Which social network', [{ id: 'all', label: 'All' }, ...connected.map((id) => ({ id, label: socialNetworkLabel(id), count: counts[id] }))]
    .map((chip) => ({ ...chip, attrs: `data-action="social-network" data-network="${chip.id}"`, isOn: active === chip.id })));
}

const renderChips = (label, chips) => `
    <div class="social-networks-wrap is-open">
      <div class="social-networks" role="group" aria-label="${label}">
        ${chips.map(({ attrs, label: name, count = 0, isOn }) => `<button type="button" class="social-network-chip" ${attrs} aria-pressed="${isOn}">${escapeHtml(name)}${count > 0 ? ` <span class="social-network-count">${count}</span>` : ''}</button>`).join('')}
      </div>
    </div>`;

/** Listen & watch: All · Podcasts · Videos, counted in the list as the other filters leave it. */
export function renderMediaKindFilter(state) {
  const active = effectiveMediaKind(state);
  const items = computeVisibleItems({ ...state, feed: { ...state.feed, mediaKind: 'all' } }, state.interestMatchesById);
  return renderChips('Podcasts or videos', [{ id: 'all', label: 'All' }, ...MEDIA_KINDS].map(({ id, label }) => ({
    label, count: items.filter((item) => matchesMediaKind(item, id)).length, attrs: `data-action="media-kind" data-kind="${id}"`, isOn: active === id,
  })));
}

const renderSavedTabs = (state) => `
  <div class="saved-tabs-wrap">
    <div class="switch-tabs saved-tabs" role="group" aria-label="Saved sections">
      ${state.place.sections.includes('saved') ? `<button type="button" data-action="saved-view" data-view="items" aria-pressed="${state.section === 'saved' && !state.showsInProgress && !state.showsHighlights && !state.showsJournal}">Saved</button>` : ''}
      ${state.place.sections.includes('saved') ? `<button type="button" data-action="saved-view" data-view="in-progress" aria-pressed="${state.section === 'saved' && state.showsInProgress}">In progress</button>` : ''}
      ${state.place.sections.includes('note') ? `<button type="button" data-action="nav" data-section="note" aria-pressed="${state.section === 'note'}">Notes</button>` : ''}
      ${state.isServerMode ? `<button type="button" data-action="saved-view" data-view="highlights" aria-pressed="${state.section === 'saved' && state.showsHighlights}">Highlights</button>` : ''}
      ${state.isServerMode && (state.server?.journal?.enabled || state.server?.journal?.entries?.length) ? `<button type="button" data-action="saved-view" data-view="journal" aria-pressed="${state.section === 'saved' && state.showsJournal}">Journal</button>` : ''}
    </div>
  </div>`;

/** Later and Done are in the mail pills, and behind one button elsewhere. */
function renderStatusMenu(state) {
  const status = statusesIn(state).find(({ id }) => id === state.statusFilter);
  const label = status.id === 'active' ? 'New' : status.label;
  return `<button type="button" class="btn density" data-action="open-menu" data-menu="status" aria-haspopup="menu" title="Which items" aria-label="Which items: ${label}">${iconSvg('filter', 15)}<span>${label}</span></button>`;
}
