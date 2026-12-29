import { renderDesignList } from '../design/layout.js';
import { designSurface, usesDesign } from '../design/production.js';
import { renderTypeRow } from '../places/feed/type-row.js';
import { renderBrief } from '../places/brief/views.js';
import { renderCalendar } from '../places/calendar/views.js';
import { renderProjectsPage } from '../places/projects/page-view.js';
import { mailTitle, renderMailPage } from '../places/mail/page.js';
import { renderEditorialFeed } from '../places/feed/editorial.js';
import { renderFeedCard } from '../places/feed/cards.js';
import { feedPresentationOf, isCards, isFlow } from '../places/feed/flow/state.js';
import { renderFlow } from '../places/feed/flow/views.js';
import { renderFeedEnd, renderFeedTop, renderManageFavourites } from '../places/feed/views.js';
import { renderInProgressList, renderNoteComposer, renderSavedFilters } from '../places/saved/views.js';
import { renderLibrary } from '../places/library/views.js';
import { renderJournalPage } from '../places/journal/views.js';
import { renderHighlightsList } from '../reader/highlights/views.js';
import { renderSettings } from '../places/settings/views.js';
import { renderWhatItDoes } from '../places/whatItDoes/views.js';
import { renderEmptyState } from '../shared/emptyState.js';
import { renderSourceFilterEmpty } from '../places/feed/sourceFilter.js';
import { escapeHtml } from '../shared/html.js';
import { brandMarkSvg } from '../shared/icons.js';
import { isFeedItem, isFeedSection, isStoriesFeed } from '../places/feed/edition.js';
import { renderStories } from '../places/feed/story-view.js';
import { renderTrendingStrip } from '../places/feed/trendingStrip.js';
import { FEED_SECTIONS } from '../shared/sectionChoices.js';
import { groupVisibleItems } from '../shared/lists.js';
import { firstRows, renderGroup, renderItemRow } from '../shared/row.js';
import { renderLiveDisconnectedState } from './banners.js';
import { needsFirstSource, renderBareHead, renderFirstSource } from './firstSource.js';
import { renderListHead } from './listHead.js';
import { isEditorialHome } from './navigation.js';
import { isCatchUp } from '../places/feed/catchUpOpen.js';
import { renderCatchUp } from '../places/feed/catchUpView.js';

/** Keep the frame's part boundaries stable for the reader, drafts and focus. */
export function renderRouteMain(state) {
  return renderMain(state, usesDesign(state));
}

/** The middle of the page: the Brief, Settings, or the list of a place. */
export function renderMain(state, designed = false) {
  if (state.isLiveMode && state.live?.status === 'disconnected') return column('Live reader disconnected', renderLiveDisconnectedState(state), 'is-page');
  if (state.isLiveMode && state.live?.status === 'connecting' && !state.ready) {
    return column(
      'Connecting to Counterphase',
      `<div class="empty-state"><div class="empty-ic">${brandMarkSvg(24)}</div><h3>Connecting to Counterphase…</h3><p>Fetching a read-only local snapshot from Counterphase on this Mac.</p></div>`,
      'is-page',
    );
  }
  if (state.section === 'settings') return renderSettings(state);
  if (state.section === 'what-it-does') return column('What Counterphase can do', renderWhatItDoes(state), 'is-page');
  if (state.section === 'today') {
    const brief = renderBrief(state, designed);
    return designed ? designSurface(state, brief, 'feed-col is-page') : column('Brief', brief, 'is-page');
  }
  if (state.section === 'event' && state.isServerMode) {
    const calendar = renderCalendar(state, designed);
    return designed ? designSurface(state, calendar, 'feed-col is-page is-calendar', 'Agenda') : column('Agenda', calendar, 'is-page is-calendar');
  }
  if (state.section === 'progress' && state.isServerMode) return column('Projects', renderProjectsPage(state), 'is-page');

  if (designed && state.section === 'mail' && state.mail.isOn) {
    return designSurface(state, renderMailPage(state, true), 'feed-col is-list');
  }

  if (designed && state.section === 'saved') {
    return designSurface(state, renderLibrary(state), 'feed-col is-list is-library');
  }

  if (state.statusFilter !== 'saved' && needsFirstSource(state)) {
    const storyFeed = isStoriesFeed(state);
    const head = state.section === 'feed' || state.place.parts?.length > 1 ? renderListHead(state, { storyFeed }) : renderBareHead(state);
    if (designed && isFeedSection(state.section)) return feedLayout(state, head, renderFirstSource(state), storyFeed ? 'is-list is-story-feed' : 'is-list');
    return column(state.place.label, head + renderFirstSource(state), storyFeed ? 'is-list is-story-feed' : 'is-list');
  }

  if (state.section === 'mail' && state.mail.isOn) return column(mailTitle(state), renderMailPage(state));

  if (state.section === 'saved' && state.showsInProgress) return column('In progress', `${renderListHead(state)}${renderInProgressList(state)}`);
  if (state.section === 'saved' && state.showsJournal) return column('Journal', `${renderListHead(state)}${renderJournalPage(state)}`);
  if ((state.section === 'saved' || (state.section === 'feed' && state.statusFilter === 'saved')) && state.showsHighlights) return column('Highlights', `${renderListHead(state)}${renderHighlightsList(state)}`);

  if (isCatchUp(state)) {
    return designed ? feedLayout(state, renderListHead(state), renderCatchUp(state), 'is-list is-catch-up')
      : column(state.place.label, renderListHead(state) + renderCatchUp(state), 'is-list is-catch-up');
  }

  if (isStoriesFeed(state)) {
    const head = renderListHead(state, { storyFeed: true });
    const rows = `${renderManageFavourites(state)}${renderTrendingStrip(state)}${renderStories(state)}${renderFeedEnd(state, { isCut: !state.feed.topic })}`;
    return designed ? feedLayout(state, head, rows, 'is-list is-story-feed') : column(state.place.label, head + rows, 'is-list is-story-feed');
  }

  const rawGroups = groupVisibleItems(state.section, state.statusFilter, state.visibleItems, state.interestMatchesById, state.feed, state.savedFilters?.sort);
  const groups = !rawGroups.length && state.section === 'feed' && state.statusFilter === 'active' && !state.query && !state.feed?.topic
    ? [{ id: 'matters', part: 'matters', title: 'For you', tone: state.place.tone, feedTier: 'forYou', items: [], isForYouInvite: true }]
    : rawGroups;
  if (groups.some((group) => group.items.length > 0) && isFlow(state)) return column(state.place.label, `${renderListHead(state)}${renderFeedTop(state)}${renderFlow(state, groups)}`, 'is-list is-flow');
  const cards = isCards(state);
  const listRow = (state, item, group) => isFeedItem(item) || (state.statusFilter === 'saved' && item.mail?.category === 'newsletter')
    ? renderTypeRow(state, item, group) : renderItemRow(state, item, group);
  const dropGroups = isFeedSection(state.section) && state.statusFilter === 'active' && !state.isReadOnly && !state.feed?.topic && !state.query.trim()
    ? withFeedDropGroups(groups, state.place.tone) : groups;
  const editorial = !(designed && isFeedSection(state.section)) && isEditorialHome(state) ? renderEditorialFeed(state, dropGroups) : '';
  const empty = renderSourceFilterEmpty(state) || (state.section === 'feed' && state.statusFilter === 'saved'
    ? `<div class="empty-state"><h3>${state.query ? 'No saved items match your search' : 'Nothing saved yet'}</h3>${state.query ? '' : '<p>Save an item in Feed to find it here.</p>'}</div>`
    : state.savedCandidates?.length ? '<div class="empty-state"><h3>No saved items match these filters</h3></div>' : renderEmptyState(state));
  if (designed && isFeedSection(state.section)) {
    return feedLayout(state, renderListHead(state),
      renderFeedTop(state) + renderSavedFilters(state) + (groups.length
        ? `<div class="groups${feedPresentationOf(state) === 'cards' ? ' feed-card-groups' : ''}">${dropGroups.map((group) => renderGroup(state, group, listRow)).join('')}</div>${renderEnd(state, groups)}`
        : empty), 'is-list');
  }
  return column(
    state.place.label,
    `${renderListHead(state)}${renderFeedTop(state)}${renderSavedFilters(state)}
     ${state.section === 'note' && state.composerOpen && !state.isReadOnly ? renderNoteComposer(state) : ''}
     ${editorial || (groups.length ? `<div class="groups">${dropGroups.map((group) => renderGroup(state, group, cards ? renderFeedCard : listRow)).join('')}</div>${renderEnd(state, groups)}` : empty)}`,
    cards ? 'is-list is-cards' : 'is-list',
  );
}

function feedLayout(state, controls, rows, kind) {
  return designSurface(state, renderDesignList({
    label: 'Feed', feed: true,
    controls: `<div class="retained-ui">${controls}</div>`,
    rows,
  }), `feed-col ${kind}`);
}

function withFeedDropGroups(groups, tone) {
  const result = groups.map((group) => ({
    ...group,
    dropSection: group.feedTier === 'forYou' ? 'for-you' : group.id === 'more' || group.id === 'active' ? 'more' : undefined,
  }));
  for (const [section, title] of Object.entries(FEED_SECTIONS)) {
    if (result.length && !result.some((group) => group.dropSection === section)) {
      const placeholder = { id: section === 'for-you' ? 'matters' : section, title, tone, items: [], dropSection: section, dropOnly: true };
      if (section === 'for-you') result.unshift(placeholder);
      else result.push(placeholder);
    }
  }
  return result;
}

const column = (label, html, kind = 'is-list') => `<main class="feed-col ${kind}" aria-label="${escapeHtml(label)}">${html}</main>`;

/** A list has an end, and says so. */
function renderEnd(state, groups) {
  const isCut = groups.some((group) => firstRows(state, group).more);
  if (state.query || state.statusFilter !== 'active' || !['mail', 'feed'].includes(state.place.id)) return '';
  if (state.place.id === 'feed') return renderFeedEnd(state, { isCut });
  if (isCut) return '';
  return `<div class="list-end"><h2>That’s everything</h2><p>Nothing else is waiting for you.</p></div>`;
}
