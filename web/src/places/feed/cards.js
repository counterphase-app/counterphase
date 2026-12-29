import { renderNewer } from '../../shared/series.js';
import { supportedFeedSummary } from './row-copy.js';
import { momentsLine } from '../../shared/moments.js';
import { renderStoryCopies } from '../../shared/storyCopies.js';
import { renderRowQuickActions } from './quickActions.js';
import { titleWithoutAddress } from '../../shared/importance.js';
import { xListCopy } from '../../reader/xPost.js';
import { canDragFeed } from '../../shared/itemDrag.js';
import { originMark } from '../../shared/origin.js';
import { playableOf } from '../../player/playable.js';
import { isAddedToday } from '../brief/page.js';
import { renderNoteMark } from '../saved/itemNotes.js';
import { rowDetail, rowProgress } from '../../player/views.js';
import { hasPicture } from '../../reader/pictures.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { canMatter } from '../../shared/moreLess/state.js';
import { renderAvatar, renderLock, renderWhy, whyOf } from '../../shared/parts.js';
import { preparedSummary } from '../../shared/relatedStories.js';
import { isLiftedRow, renderAlsoIn, itemTimeOf, rowClasses } from '../../shared/row.js';
import { isYouTubeVideo, youtubePreview } from '../../shared/youtubePresentation.js';
import { senderName } from '../mail/views.js';
import { isFeedSection, standsForEvent } from './edition.js';
import { isFavouriteAuthor, isFavouriteSource, sourceNameOf } from './tiers.js';
import { renderPostActions } from '../social/views.js';

/** A larger visual Feed card (YouTube / magazine-style grid): picture or video still, source, length, why-line, and inline controls. */
export function renderFeedCard(state, item, group = {}, { editorial = false } = {}) {
  const id = escapeHtml(item.id);
  const favs = state.feed?.favourites;
  const isFavSource = isFavouriteSource(item, favs);
  const isFav = item.personFavourite || isFavSource || isFavouriteAuthor(item, favs);
  const isYouTube = isYouTubeVideo(item);
  const why = whyOf(state, item);
  const x = xListCopy(state, item);
  const isShort = item.kind === 'social' && (item.gist === item.sourceLabel || Boolean(item.summaryBy));
  const summary = editorial && item.kind !== 'social' ? supportedFeedSummary(item) || preparedSummary(item) : '';
  const gist = summary || (isYouTube ? youtubePreview(item, why) : isShort || (item.private && item.summaryBy) ? '' : item.gist);
  const detail = (state.isServerMode ? rowDetail(item) : '') || (item.kind === 'podcast' && item.durationSec ? `${Math.round(item.durationSec / 60)} min` : '');
  const playable = playableOf(item, state);
  const isPlaying = state.podcast.playingId === item.id;
  const pictured = hasPicture(item);
  const hasMedia = pictured || (!editorial && Boolean(playable));
  const acts = renderPostActions(state, item, 'card');

  return `
    <article class="${rowClasses(state, item, 'item-card feed-card')}${hasMedia ? ' has-media' : ''}${editorial ? ' editorial-lead' : ''}${group.feedTier === 'favourites' ? ' is-favourite' : ''}${isYouTube && isFav ? ' is-youtube-favourite' : ''}" id="item-${id}" data-id="${id}" data-key="${id}"${canDragFeed(state, item) && !acts.includes('social-composer') ? ' draggable="true"' : ''}>
      ${hasMedia ? renderMedia(state, item, { id, pictured, detail, playable, isPlaying, isYouTube }) : ''}
      <button type="button" class="item feed-card-open" data-action="select-item" data-id="${id}" aria-current="${state.selectedItem?.id === item.id}">
        <span class="item-top">
          ${originMark(state, item) || renderAvatar(state, item)}
          <strong class="item-author">${escapeHtml(editorial ? sourceNameOf(item) : senderName(item))}</strong>
          ${isFav ? `<span class="item-star" title="Favourite">${iconSvg('starFill', 12)}<span class="sr-only">Favourite</span></span>` : ''}
          ${!hasMedia && (!isYouTube || detail || isPlaying) ? `<span class="item-kind ${isPlaying ? 'is-playing' : ''}">${isYouTube ? '' : iconSvg(item.kind, 14)}${isPlaying ? 'Playing' : escapeHtml(detail)}</span>` : ''}
          ${item.saved && state.section !== 'saved' ? `<span class="item-mark" title="Saved">${iconSvg('savedFill', 13)}<span class="sr-only">Saved</span></span>` : ''}
          ${renderNoteMark(item)}
          ${item.pinned ? `<span class="item-mark is-pin" title="Pinned">${iconSvg('pin', 13)}<span class="sr-only">Pinned</span></span>` : isAddedToday(item) ? `<span class="item-mark is-brief-today" title="In today’s Brief">${iconSvg('addBrief', 13)}<span class="sr-only">In today’s Brief</span></span>` : ''}
          ${renderLock(item)}
          ${itemTimeOf(item)}
        </span>
        <span class="item-title"${editorial ? ' role="heading" aria-level="2"' : ''}>${escapeHtml(titleWithoutAddress({ ...item, title: x?.text ?? item.title }))}</span>
        ${item.kind === 'social' && item.extra?.repostedBy && !x ? `<span class="item-repost repost-by">Reposted by ${escapeHtml(item.extra.repostedBy)}</span>` : ''}
        ${x && !summary ? (x.label && `<span class="item-gist">${x.label}</span>`) : gist ? `<span class="item-gist">${escapeHtml(gist)}</span>` : ''}
        ${summary ? momentsLine(item) : ''}
        ${(!x || editorial) && why ? renderWhy(why, item) : ''}
        ${state.isServerMode ? rowProgress(item) : ''}
      </button>
      ${renderStoryCopies(item)}${renderNewer(state, item)}
      ${!editorial && (group.isPage || standsForEvent(state)) ? renderAlsoIn(state, item) : ''}
      ${acts}
      ${renderCardActions(state, item, { id, playable, isPlaying, isFavSource, editorial, hasMedia })}
    </article>
  `;
}

function renderMedia(state, item, { id, pictured, detail, playable, isPlaying, isYouTube }) {
  const tone = escapeHtml(item.avatarTone);
  const canPlay = playable && !state.isReadOnly;
  return `
    <div class="feed-card-media tone-${tone}${isYouTube ? ' is-youtube-media' : ''}${item.kind === 'video' ? ' is-video-media' : ''}">
      <div class="feed-card-media-open" aria-hidden="true">
        ${pictured
          ? `<span class="feed-card-picture tone-${tone}" data-picture="${id}" data-size="large" data-key="picture-${id}" data-kept>${iconSvg(item.kind, 32)}</span>`
          : `<span class="feed-card-picture is-fallback tone-${tone}">${iconSvg(item.kind, 36)}</span>`}
        ${isYouTube && !canPlay ? '<span class="youtube-preview-play"></span>' : ''}
      </div>
      ${detail ? `<span class="feed-card-length">${isYouTube ? '' : iconSvg(item.kind, 12)}<span>${escapeHtml(detail)}</span></span>` : ''}
      ${canPlay
        ? `<button type="button" class="feed-card-play ${isPlaying ? 'is-playing' : ''}" data-action="pod-play" data-id="${id}" aria-label="${isPlaying ? 'Pause' : 'Play'} ${escapeHtml(item.title)}" title="${isPlaying ? 'Pause' : 'Play'}">${iconSvg(isPlaying ? 'pause' : 'play', 18)}</button>`
        : ''}
    </div>`;
}

function renderCardActions(state, item, { id, playable, isPlaying, isFavSource, editorial, hasMedia }) {
  if (state.isReadOnly) return '';
  if (editorial) {
    return `<div class="editorial-lead-actions" role="group" aria-label="Actions for ${escapeHtml(item.title)}">
      ${playable && !hasMedia ? `<button type="button" class="card-act is-icon" data-action="pod-play" data-id="${id}" aria-label="${isPlaying ? 'Pause' : 'Play'}">${iconSvg(isPlaying ? 'pause' : 'play', 15)}</button>` : ''}
      <button type="button" class="card-act is-icon" data-action="save" data-id="${id}" aria-pressed="${Boolean(item.saved)}" aria-label="${item.saved ? 'Remove from Saved' : 'Save'}" title="${item.saved ? 'Remove from Saved' : 'Save'}">${iconSvg(item.saved ? 'savedFill' : 'saved', 17)}</button>
      ${renderRowQuickActions(state, item)}
    </div>`;
  }
  const matteredBtn = canMatter(state, item)
    ? `<button type="button" class="card-act ${item.mattered ? 'is-on' : ''}" data-action="mattered" data-id="${id}" aria-pressed="${Boolean(item.mattered)}" aria-label="${item.mattered ? 'Remove This mattered' : 'This mattered'}" title="${item.mattered ? 'Remove “This mattered”' : 'This mattered'}">${iconSvg('sparkle', 15)}<span>${item.mattered ? 'Mattered' : 'This mattered'}</span></button>`
    : '';
  const source = sourceNameOf(item);
  const feel = item.hiddenBy
    ? `<button type="button" class="card-act" data-action="show-hidden" data-id="${id}" title="Show this one">${iconSvg('eye', 15)}<span>Show</span></button>`
    : matteredBtn;
  return `
    <div class="feed-card-actions" role="group" aria-label="Actions for ${escapeHtml(item.title)}">
      <div class="feed-card-feel">${feel}</div>
      <div class="feed-card-right">
        ${source ? `<button type="button" class="card-act is-icon is-star ${isFavSource ? 'is-on' : ''}" data-action="star-source" data-id="${id}" aria-pressed="${Boolean(isFavSource)}" aria-label="${isFavSource ? `Remove ${escapeHtml(source)} from Favourites` : `Star ${escapeHtml(source)}`}" title="${isFavSource ? `Remove ${escapeHtml(source)} from Favourites` : `Star ${escapeHtml(source)}`}">${iconSvg(isFavSource ? 'starFill' : 'star', 15)}</button>` : ''}
        ${playable ? `<button type="button" class="card-act ${isPlaying ? 'is-on' : ''}" data-action="pod-play" data-id="${id}" aria-label="${isPlaying ? 'Pause' : 'Play'}" title="${isPlaying ? 'Pause' : 'Play'}">${iconSvg(isPlaying ? 'pause' : 'play', 15)}<span>${isPlaying ? 'Pause' : 'Play'}</span></button>` : ''}
        <button type="button" class="card-act is-icon ${item.pinned ? 'is-on' : ''}" data-action="pin" data-id="${id}" aria-pressed="${Boolean(item.pinned)}" aria-label="${item.pinned ? 'Unpin' : 'Pin to Brief'}" title="${item.pinned ? 'Unpin' : 'Pin to Brief'} (${escapeHtml(shortcutLabelOf(state.shortcuts, 'pin'))})">${iconSvg('pin', 15)}</button>
        <button type="button" class="card-act ${item.saved ? 'is-on' : ''}" data-action="save" data-id="${id}" aria-pressed="${Boolean(item.saved)}" aria-label="${item.saved ? 'Remove from Saved' : 'Save'}" title="${item.saved ? 'Remove from Saved' : 'Save'} (${escapeHtml(shortcutLabelOf(state.shortcuts, 'save'))})">${iconSvg(item.saved ? 'savedFill' : 'saved', 15)}<span>${item.saved ? 'Saved' : 'Save'}</span></button>
        ${renderRowQuickActions(state, item)}
      </div>
    </div>`;
}
