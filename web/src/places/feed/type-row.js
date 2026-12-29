import { renderAge, renderNewer } from '../../shared/series.js';
import { renderStoryCopies } from '../../shared/storyCopies.js';
import { renderRowQuickActions } from './quickActions.js';
import { feedSelectable, feedSelectionControl } from './selection.js';
import { feedPublisher, feedSummary } from './row-copy.js';
import { renderQuoting } from '../../shared/quotingMark.js';
import { renderDesignFeedRow } from './design-row.js';
import { isFeedSection } from './edition.js';
import { escapeHtml as esc, isSafeExternalHref } from '../../shared/html.js';
import { iconSvg, voiceWaveSvg } from '../../shared/icons.js';
import { itemType, linkedAddress, linkOnlyPost, siteName, videoService, withoutAddresses } from '../../shared/itemType.js';
import { feedTitle } from '../../shared/importance.js';
import { canDragFeed } from '../../shared/itemDrag.js';
import { renderLock, renderWhy, whyOf } from '../../shared/parts.js';
import { renderAlsoIn, rowClasses } from '../../shared/row.js';
import { renderNoteMark } from '../saved/itemNotes.js';
import { hasPicture } from '../../reader/pictures.js';
import { playableOf } from '../../player/playable.js';
import { rowDetail, rowProgress } from '../../player/views.js';
import { socialNetworkLabel, socialNetworkOf } from './socialNetworks.js';
import { initialsOf } from '../../shared/initials.js';

const labels = { article: ['reading', 'Article'], podcast: ['podcast', 'Podcast'], video: ['video', 'Video'], newsletter: ['mail', 'Newsletter'], post: ['social', 'Post'] };
function picture(item, name, { size = 'large', part = '' } = {}) {
  return `<span class="${name}" aria-hidden="true" data-picture="${esc(item.id)}" data-size="${size}"${part ? ` data-part="${part}"` : ''} data-key="feed-${name}-${esc(item.id)}" data-kept>${name === 'type-mark' ? esc(item.avatarInitials || '') : ''}</span>`;
}

export { feedSummary };

export function renderTypeRow(state, item, group = {}, { layout = 'row', importance } = {}) {
  const type = itemType(item);
  if (state.isServerMode && isFeedSection(state.section)) {
    return renderDesignFeedRow(state, item, { ...group, ...(importance?.reason ? { reason: importance.reason } : {}), ...(importance?.older ? { older: importance.older } : {}) }, ['hero', 'half'].includes(layout) ? layout : '', layout === 'low');
  }
  const [icon, label] = labels[type];
  const id = esc(item.id);
  const source = feedPublisher(item, type);
  const shared = item.kind === 'social' && linkOnlyPost(item);
  const linked = item.linkedArticle || item.extra?.link;
  const headline = withoutAddresses(linked?.title) || siteName(linked?.url || linkedAddress(item));
  const title = shared ? headline || siteName(shared) : feedTitle(item);
  const post = type === 'post';
  const name = post || type === 'video' ? item.author || source : source;
  const text = post ? withoutAddresses(item.extra?.warning || item.extra?.postText || item.body || item.excerpt) || headline || title : title;
  const network = socialNetworkLabel(socialNetworkOf(item));
  const service = videoService(item.sourceUrl) || source;
  const detail = rowDetail({ ...item, kind: type === 'newsletter' ? 'reading' : item.kind, body: item.body || '' });
  const individual = post || type === 'video';
  const initials = initialsOf(individual ? name : source, item.extra?.handle);
  const mark = !item.private && individual && item.extra?.avatar ? picture(item, 'type-mark', { size: 'small', part: 'avatar' })
    : individual ? `<span class="type-mark" aria-hidden="true">${esc(initials)}</span>`
    : !item.private && state.server?.reading && isSafeExternalHref(item.sourceUrl)
    ? picture(item, 'type-mark', { size: 'icon' })
    : `<span class="type-mark" aria-hidden="true">${esc(item.avatarInitials || '')}</span>`;
  const tag = `<span class="type-label">${iconSvg(icon, 14)}${label}</span>`;
  const byline = (value) => `<span class="type-source" dir="auto">${esc(value)}</span>`;
  const time = renderAge(item);
  const pictured = !item.extra?.warning && hasPicture(item);
  const summary = !post && !shared && feedSummary(item, title);
  const reason = importance?.reason || whyOf(state, item);
  const watch = type === 'podcast' && isSafeExternalHref(item.media?.watchUrl) ? item.media.watchUrl : '';
  const playing = state.podcast?.playingId === item.id;
  const remaining = item.positionSec > 0 && item.durationSec > item.positionSec;
  const raised = layout === 'hero' || layout === 'half';
  const art = pictured ? picture(item, 'type-picture') : '';
  const coverNewsletter = raised && type === 'newsletter' && pictured;
  const front = type === 'podcast' ? `<span class="type-cover">${raised ? `<span class="type-wave" aria-hidden="true">${voiceWaveSvg(180)}</span>` : ''}${art || iconSvg('podcast', 34)}</span>`
    : type === 'video' ? `<span class="type-stage">${art}<span class="type-triangle">${iconSvg('play', 19)}</span>${detail ? `<span class="type-length">${esc(detail)}</span>` : ''}</span>`
      : type === 'newsletter' && !coverNewsletter ? `<span class="type-sheet">${mark}<i></i><i></i><i></i><i></i><i></i></span>` : '';
  const meta = type === 'article' ? `${mark}${byline(shared ? `Shared by ${item.author || source}` : source)}${time}`
    : post ? `${mark}${byline(name)}${item.extra?.handle ? `<span class="type-handle">${esc(item.extra.handle)}</span>` : ''}${time}`
      : `${tag}${byline(type === 'video' ? service : source)}${time}`;
  return `<article id="item-${id}" class="${rowClasses(state, item, `item-card feed-type-row is-${layout}`)} tone-${esc(item.avatarTone)}" data-key="${id}" data-id="${id}" data-story-id="${id}" data-feed-type="${type}" data-layout="${layout}"${canDragFeed(state, item) ? ' draggable="true"' : ''}>
    <button type="button" class="item type-open" data-action="select-item" data-id="${id}" aria-current="${state.selectedId === item.id}"${feedSelectable(state, item)}>
      ${(type === 'article' && raised) || coverNewsletter ? art : ''}${front}<span class="type-copy">
        <span class="type-meta">${coverNewsletter ? mark : ''}${meta}${renderNoteMark(item)}${renderLock(item)}</span>
        <span class="type-title" dir="auto">${esc(text)}${post ? renderQuoting(item) : ''}</span>
        ${summary ? `<span class="type-summary" dir="auto">${esc(summary)}</span>` : ''}
        ${type === 'video' ? `<span class="type-channel">${mark}${byline(item.author || source)}</span>` : ''}
        ${post && linked?.title && !item.extra?.warning ? `<span class="type-link" dir="auto">${esc(headline)}</span>` : ''}
        ${post ? art : ''}
        ${['article', 'post', 'newsletter'].includes(type) ? `<span class="type-meta">${type === 'newsletter' ? '' : tag}${esc(post ? [network, item.extra?.repostedBy ? `Reposted by ${item.extra.repostedBy}` : ''].filter(Boolean).join(' · ') : [item.extra?.edition, detail].filter(Boolean).join(' · '))}</span>` : ''}
        ${renderWhy(reason, item)}
      </span>${type === 'article' && !raised ? art : ''}
    </button>
    ${type === 'podcast' && !state.isReadOnly && playableOf(item, state) ? `<div class="type-player"><button type="button" class="type-play" data-action="pod-play" data-id="${id}" aria-label="${playing ? 'Pause' : 'Play'} ${esc(title)}">${iconSvg(playing ? 'pause' : 'play', 15)}${esc(playing ? 'Pause' : detail || 'Play')}</button>${remaining ? rowProgress(item) : ''}${watch ? `<a class="type-watch" href="${esc(watch)}" target="_blank" rel="noopener noreferrer">Watch</a>` : ''}</div>` : ''}
    ${state.isReadOnly ? '' : feedSelectionControl(state, item, 'type-save') || `<button type="button" class="type-save" data-action="save" data-id="${id}" aria-label="${item.saved ? 'Remove from Saved' : 'Save'}" aria-pressed="${Boolean(item.saved)}">${iconSvg(item.saved ? 'savedFill' : 'saved', 17)}</button>`}
    ${renderRowQuickActions(state, item)}
    ${post && item.extra?.warning ? `<details class="post-warning"><summary>Show this post</summary><button type="button" data-action="select-item" data-id="${id}">Open post</button></details>` : ''}
    ${post && network && isSafeExternalHref(item.sourceUrl) ? `<a class="type-network-link" data-open-browser href="${esc(item.sourceUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Open on ${esc(network)}">${iconSvg('external', 14)}</a>` : ''}
    ${shared && isSafeExternalHref(shared) ? `<a class="type-original" href="${esc(shared)}" target="_blank" rel="noopener noreferrer">Open linked article</a>` : ''}
    ${renderStoryCopies(item)}${renderNewer(state, item, importance?.older)}
    ${group.isPage ? renderAlsoIn(state, item) : ''}
  </article>`;
}
