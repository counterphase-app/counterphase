import { FALLBACK_NOTE, FALLBACK_TOOLTIP } from '../../shared/agentFirst.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg, voiceWaveSvg } from '../../shared/icons.js';
import { withMic } from '../../shared/dictation/mic.js';
import { isFeedItem } from './edition.js';
import { isFlow } from './flow/state.js';
import { foldName, sourceNameOf } from './tiers.js';
import { COLLAPSED_TOPICS, hasTrendingAi, updatedLine } from './trending.js';

const HUES = ['coral', 'blue', 'green', 'amber', 'teal', 'violet'];
const count = (number, one, many) => `${number} ${number === 1 ? one : many}`;

/** What stands between the head of the Feed and its items. */
export function renderFeedTop(state) {
  if (!state.feed || state.place.id !== 'feed' || state.query || state.statusFilter !== 'active') return '';
  return `${renderFeedFallback(state)}${renderTopicBar(state.feed)}${renderManageFavourites(state)}${isFlow(state) ? '' : renderTrending(state)}`;
}

function renderFeedFallback(state) {
  if (!state.isServerMode) return '';
  const ai = state.server?.ai?.fallback;
  const fb = ai?.active || ai?.budgetUsedUp
    ? ai
    : state.server?.trending?.fallback?.active
      ? state.server.trending.fallback
      : null;
  if (!fb || fb.budgetUsedUp) return '';
  const tip = fb.tooltip || FALLBACK_TOOLTIP;
  return `<p class="feed-fallback-meta" role="status" title="${escapeHtml(tip)}">${escapeHtml(fb.note || FALLBACK_NOTE)}</p>`;
}

export function renderManageFavourites(state) {
  if (!state.feed?.manageFavouritesOpen || state.isReadOnly) return '';
  const favs = state.feed.favourites || [];
  const favKeys = new Set(favs.map(foldName));
  const suggestions = [];
  const seen = new Set(favKeys);
  for (const item of state.items || []) {
    if (!isFeedItem(item) || item.hiddenBy) continue;
    const source = sourceNameOf(item);
    const key = foldName(source);
    if (key && !seen.has(key)) {
      seen.add(key);
      suggestions.push(source);
      if (suggestions.length >= 8) break;
    }
  }
  return `
    <section class="fav-manage" aria-label="Manage Favourites">
      <header class="fav-manage-head">
        <div>
          <h3>${iconSvg('starFill', 14)}<span>Favourites</span></h3>
          <p>New items from starred sources and writers appear first.</p>
        </div>
        <button type="button" class="icon-btn" data-action="manage-favourites" aria-label="Close Manage Favourites" title="Close">${iconSvg('close', 15)}</button>
      </header>
      ${favs.length
        ? `<div class="fav-manage-list">${favs.map((name) => `<span class="fav-chip"><span>${escapeHtml(name)}</span><button type="button" data-action="remove-favourite" data-id="${escapeHtml(name)}" aria-label="Remove ${escapeHtml(name)} from Favourites" title="Remove">${iconSvg('close', 12)}</button></span>`).join('')}</div>`
        : '<p class="fav-manage-empty">No starred sources or writers yet.</p>'}
      <form id="favourites-add-form" class="fav-manage-form">
        ${withMic(`<input id="favourite-name-input" name="name" type="text" placeholder="Add a source or writer…" autocomplete="off" aria-label="Add a source or writer" />`, { ai: false })}
        <button type="submit" class="btn">Add</button>
      </form>
      ${suggestions.length
        ? `<div class="fav-manage-suggest"><span class="fav-suggest-label">From your feed</span>${suggestions.map((name) => `<button type="button" class="fav-suggest-chip" data-action="star-source" data-name="${escapeHtml(name)}">${iconSvg('star', 12)}<span>${escapeHtml(name)}</span></button>`).join('')}</div>`
        : ''}
    </section>`;
}

export function renderImportantArrivals(state) {
  if (state.place.id !== 'feed' || !state.feed || state.statusFilter !== 'active'
    || state.query || state.view?.hasFilter || state.feed.topic) return '';
  const waiting = state.feed.importantIds?.length || 0;
  const label = `View next important new item (${count(waiting, 'item', 'items')} waiting)`;
  return `<button type="button" data-key="feed-arrivals" class="feed-new" data-action="view-next-feed-arrival"
    ${waiting ? `aria-label="${label}" title="${label}"` : 'disabled aria-hidden="true"'}>Important new ${iconSvg('forward', 13)}</button>`;
}

const renderTopicBar = ({ topic }) =>
  topic
    ? `<div class="topic-bar" role="status"><span>Showing ${count(topic.ids.length, 'story', 'stories')} about <b>${escapeHtml(topic.label)}</b></span>
         <button type="button" data-action="show-all-of-feed">Show all</button></div>`
    : '';

export function renderTrending(state) {
  const { feed, section } = state;
  if (section !== 'feed' || !feed.showsTrending || feed.topic) return '';
  const trendingFallback = state.server?.trending?.fallback || state.server?.ai?.fallback?.areas?.trending || null;
  const hasContent = feed.trending.length > 0 || Boolean(feed.trendingBusy) || Boolean(feed.trendingNotice) || (state.isServerMode && feed.hiddenTopicCount > 0);
  if (!hasContent) return '';
  const updated = updatedLine(state.server?.trending?.updatedAt);
  const canFindNew = state.isServerMode && hasTrendingAi(state);
  const visible = feed.trendingExpanded ? feed.trending : feed.trending.slice(0, COLLAPSED_TOPICS);
  const moreCount = feed.trendingExpanded ? 0 : Math.max(0, feed.trending.length - COLLAPSED_TOPICS);
  const busy = Boolean(feed.trendingBusy);
  const fallbackText = !state.server?.ai?.fallback?.active && trendingFallback?.active && !trendingFallback.budgetUsedUp ? (trendingFallback.note || FALLBACK_NOTE) : '';
  const fallbackTip = trendingFallback?.tooltip || FALLBACK_TOOLTIP;
  return `
    <section class="trending" aria-labelledby="trending-title">
      <header>
        <div class="trending-title-wrap" title="Topics several of your sources started writing about in the last day. Click one to see only its stories.">
          ${voiceWaveSvg(15)}
          <h2 id="trending-title">Trending in your feed</h2>
          ${updated ? `<span class="trending-updated">${escapeHtml(updated)}</span>` : ''}
          ${fallbackText ? `<span class="trending-updated" role="status" title="${escapeHtml(fallbackTip)}">${escapeHtml(fallbackText)}</span>` : ''}
        </div>
        <div class="trending-controls">
          ${canFindNew ? `<button type="button" class="trending-chip" data-action="find-new-trending" ${busy ? 'disabled' : ''} title="Ask your agent for more topics from the past 24 hours">${iconSvg('sparkle', 14)}<span>${feed.trendingBusy === 'find-new' ? 'Finding…' : 'Find new'}</span></button>` : ''}
          ${state.isServerMode ? `<button type="button" class="icon-btn" data-action="refresh-trending" ${busy ? 'disabled' : ''} aria-label="Refresh trends" title="Refresh trends">${iconSvg('reset', 15)}</button>` : ''}
          <button type="button" class="icon-btn" data-action="open-menu" data-menu="trending" aria-haspopup="menu" aria-label="Trending options" title="Trending options">${iconSvg('dots', 15)}</button>
        </div>
      </header>
      ${feed.trendingNotice ? `<div class="trending-notice" role="status"><span>${escapeHtml(feed.trendingNotice)}</span><button type="button" class="icon-btn" data-action="dismiss-trending-notice" aria-label="Dismiss this note" title="Dismiss this note">${iconSvg('close', 13)}</button></div>` : ''}
      ${visible.length
        ? `<div class="topics ${feed.trendingExpanded ? 'is-expanded' : ''}">
             ${visible.map((topic, index) => renderTopic(topic, HUES[index % HUES.length])).join('')}
             ${moreCount > 0 ? `<button type="button" class="topic-more" data-action="toggle-trending-more" title="Show ${moreCount} more ${moreCount === 1 ? 'topic' : 'topics'}">+${moreCount}</button>` : ''}
             ${feed.trendingExpanded && feed.trending.length > COLLAPSED_TOPICS ? `<button type="button" class="topic-more" data-action="toggle-trending-more" title="Show ${COLLAPSED_TOPICS} topics">Fewer</button>` : ''}
           </div>`
        : feed.hiddenTopicCount > 0 ? '<p class="trending-empty">All topics are hidden for 3 days.</p>' : ''}
    </section>`;
}

const renderTopic = ({ key, label, ids, sources, why, new: freshNote, found }, hue) => {
  const countLine = `${count(ids.length, 'story', 'stories')} · ${count(sources.length, 'source', 'sources')}`;
  const clickHelp = `Click to see only its ${count(ids.length, 'story', 'stories')}`;
  const help = freshNote ? `New: ${freshNote}\n${clickHelp}` : clickHelp;
  const detail = why || sources.join(', ');
  return `
    <div class="topic-card" data-hue="${hue}" data-key="${escapeHtml(key)}">
      <button type="button" class="topic" data-action="show-topic" data-id="${escapeHtml(key)}" title="${escapeHtml(help)}">
        <span class="topic-head"><span class="topic-trend-ic" aria-hidden="true">${iconSvg('trend', 13)}</span><b>${escapeHtml(label)}</b>${found ? '<span class="topic-new">New</span>' : ''}</span>
        <span class="topic-meta">${escapeHtml(countLine)}</span>
        ${detail ? `<em>${escapeHtml(detail)}</em>` : ''}
      </button>
      <button type="button" class="topic-dismiss" data-action="hide-topic" data-id="${escapeHtml(key)}" aria-label="Hide ${escapeHtml(label)} for 3 days" title="Hide this topic for 3 days">${iconSvg('close', 12)}</button>
    </div>`;
};

const clock = (at) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** The edition has an end, and says so. */
export function renderFeedEnd({ feed }, { isCut = false } = {}) {
  const { edition, newCount, topic } = feed || {};
  if (isCut && (topic || !newCount)) return '';
  if (topic) return `<div class="list-end"><button type="button" class="pill-btn" data-action="hide-topic" data-id="${escapeHtml(topic.key)}">Hide this topic for 3 days</button></div>`;
  return `
    <div class="list-end" data-key="feed-end">${isCut ? '' : `<h2>That’s everything</h2>
      <p>${edition ? `Edition from ${clock(edition.at)}. ` : ''}${newCount ? '' : 'Nothing else is new from your sources.'}</p>`}
      ${newCount ? `<button type="button" class="pill-btn" data-action="show-new-in-feed">Show ${count(newCount, 'new item', 'new items')}</button>` : ''}
    </div>`;
}
