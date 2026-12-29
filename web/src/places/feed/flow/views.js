import { renderAge, renderNewer } from '../../../shared/series.js';
import { titleWithoutAddress } from '../../../shared/importance.js';
import { originMark } from '../../../shared/origin.js';
import { itemType } from '../../../shared/itemType.js';
import { isGrokX } from '../../../shared/xPost.js';
import { renderXPost } from '../../../reader/xPost.js';
import { renderLine, renderPostText, renderVideo, rowDetail } from '../../../player/views.js';
import { isVideo, playableOf } from '../../../player/playable.js';
import { renderReaderPicture } from '../../../reader/pictures.js';
import { isStarted } from '../../../reader/length.js';
import { escapeHtml } from '../../../shared/html.js';
import { iconSvg } from '../../../shared/icons.js';
import { renderFeel } from '../../../shared/moreLess/views.js';
import { renderAvatar, renderLock, whyOf } from '../../../shared/parts.js';
import { renderAlsoIn, timeOf } from '../../../shared/row.js';
import { isYouTubeVideo, youtubePreview } from '../../../shared/youtubePresentation.js';
import { senderName } from '../../mail/views.js';
import { isFavouriteAuthor, isFavouriteSource, sourceNameOf } from '../tiers.js';
import { canFlow, feedLookOf } from './state.js';
import { renderPostActions } from '../../social/views.js';

const MAX_PAGES = 30;
/** More lines than this are too thin to tell apart. */
const MAX_MARKS = 14;
const MAX_BODY = 1400;

/** The visible List / Cards / Flow switcher in the Feed header. */
export function renderFeedLook(state) {
  if (!canFlow(state)) return '';
  const current = feedLookOf(state);
  const look = (id, label) => `<button type="button" data-action="feed-look" data-look="${id}" aria-pressed="${id === current && (!state.isServerMode || state.statusFilter === 'active' && (id !== 'stories' || state.section === 'feed'))}">${label}</button>`;
  const saved = `<button type="button" data-action="filter-status" data-status="saved" data-save-drop aria-pressed="${state.statusFilter === 'saved'}">Saved</button>`;
  return `<div class="switch-tabs feed-look" role="group" aria-label="${state.isServerMode ? 'Feed views' : 'How Feed looks'}">${state.isServerMode ? look('priority', 'Priority') + look('list', 'Newest') + (current === 'stories' ? look('stories', 'Overview') : '') + (['priority', 'list'].includes(current) ? saved : '') : look('list', 'List') + look('cards', 'Cards') + look('flow', 'Flow')}</div>`;
}

/** The items Flow steps through: Favourites first, then For you (folding doesn't apply). @param {{ id?: string, items: any[] }[]} groups */
export function flowPages(groups) {
  const tiers = groups.filter((group) => (group.id === 'favourites' || group.id === 'matters') && group.items.length > 0);
  const items = tiers.length ? tiers.flatMap(({ items: list }) => list) : (groups.find((group) => group.items.length > 0)?.items || []);
  return items.slice(0, MAX_PAGES);
}

/** What was chosen for the person, or else the newest. The end says where the others are. @param {{ items: any[] }[]} groups */
export function renderFlow(state, groups) {
  const pages = flowPages(groups);
  const left = groups.reduce((sum, { items }) => sum + items.length, 0) - pages.length;
  const at = Math.max(0, pages.findIndex(({ id }) => id === state.selectedId));
  return `
    ${renderRail(at, pages.length)}
    <div class="flow tone-${state.place.tone}" tabindex="0" role="region" aria-label="Items, one at a time">
      ${pages.map((item, index) => renderPage(state, item, pages[index + 1])).join('')}
      ${renderFinish(left, state.feed?.newCount)}
    </div>`;
}

const renderRail = (at, count) => `
  <div class="flow-rail"><span>${at + 1} of ${count}</span>${count > MAX_MARKS
    ? `<progress max="${count}" value="${at + 1}" aria-hidden="true"></progress>`
    : Array.from({ length: count }, (_, index) => `<i class="${index < at ? 'is-seen' : index === at ? 'is-now' : ''}"></i>`).join('')}</div>`;

function renderPage(state, item, next) {
  const id = escapeHtml(item.id);
  const isFilm = isVideo(playableOf(item, state));
  const isPost = item.kind === 'social' || itemType(item) === 'post';
  const isX = isGrokX(item);
  const isYouTube = isYouTubeVideo(item);
  const detail = rowDetail(item);
  const mark = originMark(state, item);
  const reason = whyOf(state, item);
  const preview = isYouTube ? youtubePreview(item, reason) : '';
  const isFav = item.personFavourite || isFavouriteSource(item, state.feed?.favourites) || isFavouriteAuthor(item, state.feed?.favourites);
  return `
    <article class="flow-page is-${item.kind}${isYouTube && isFav ? ' is-youtube-favourite' : ''}" id="item-${id}" data-id="${id}" data-key="${id}" aria-label="${escapeHtml(titleWithoutAddress(item))}">
      <div class="flow-card">
        ${isFilm ? renderVideo(state, item) : renderReaderPicture(item)}
        <div class="flow-text">
          ${isX ? '' : `<div class="flow-from">${mark || renderAvatar(state, item, 'medium')}<div><strong>${escapeHtml(senderName(item))}${isFav ? ` <span class="item-star" title="Favourite">${iconSvg('starFill', 12)}<span class="sr-only">Favourite</span></span>` : ''}</strong>${renderAge(item) || `<time>${escapeHtml(timeOf(item))}</time>`}${renderNewer(state, item)}</div>${renderLock(item)}${detail || (!isPost && !isYouTube && !mark) ? `<span>${isYouTube || mark ? '' : iconSvg(item.kind, 15)}${escapeHtml(detail)}</span>` : ''}</div>`}
          ${isPost ? '' : `<h2>${escapeHtml(titleWithoutAddress(item))}</h2>`}
          ${preview ? `<p class="flow-video-preview">${escapeHtml(preview)}</p>` : ''}
          ${renderFeel(state, item, { reason: isX ? '' : reason, withMattered: true })}
          ${renderAlsoIn(state, item)}
          ${item.kind === 'podcast' && item.media?.url && state.isServerMode ? `<div class="podcast-player" data-pod-live="${id}" data-duration="${item.durationSec || 0}">${renderLine(state, item)}</div>` : ''}
          ${isPost ? `<div class="flow-say">${isX ? renderXPost(state, item, 'flow') : renderPostText(item)}</div>` : isYouTube ? '' : renderBeginning(item)}
          ${renderPostActions(state, item, 'flow')}
          ${renderDock(state, item, isFilm)}
        </div>
        ${renderNext(next)}
      </div>
    </article>`;
}

/** The first lines, which fade out. The rest is behind the button. */
function renderBeginning(item) {
  const body = item.body.slice(0, MAX_BODY);
  const gist = item.gist && !body.startsWith(item.gist.slice(0, 40)) ? item.gist : '';
  return `${gist ? `<p class="flow-gist">${escapeHtml(gist)}</p>` : ''}
    <div class="flow-body">${body.split(/\n{2,}/).map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('')}</div>`;
}

const OPENS = { reading: 'Keep reading', podcast: 'Show notes', video: 'About it', social: 'Open' };

function renderDock(state, item, isFilm) {
  const id = escapeHtml(item.id);
  const label = item.kind === 'reading' && !isStarted(item.readPlace) && !item.body ? 'Read' : OPENS[item.kind];
  const source = sourceNameOf(item);
  const isStarred = Boolean(source) && isFavouriteSource(item, state.feed?.favourites);
  const act = (action, icon, name, isOn = false) =>
    `<button type="button" class="btn is-icon ${isOn ? 'is-on' : ''}" data-action="${action}" data-id="${id}" aria-label="${name}" title="${name}">${iconSvg(icon, 18)}</button>`;
  return `
    <div class="flow-dock">
      <button type="button" class="btn ${isFilm || item.kind === 'podcast' ? '' : 'is-first'}" data-action="select-item" data-id="${id}">${iconSvg(item.kind, 16)}<span>${label}</span></button>
      ${state.isReadOnly ? '' : `${source ? act('star-source', isStarred ? 'starFill' : 'star', isStarred ? `Remove ${source} from Favourites` : `Star ${source}`, isStarred) : ''}${act('save', 'saved', item.saved ? 'Saved' : 'Save', item.saved)}${act('later', 'later', 'Later')}${act('done', 'check', 'Done')}<button type="button" class="btn is-icon" data-action="open-menu" data-menu="item" data-id="${id}" aria-haspopup="menu" aria-label="More actions">${iconSvg('dots', 17)}</button>`}
    </div>`;
}

const renderNext = (next) => `
  <button type="button" class="flow-next" data-action="flow-next">${next ? `<span>Next</span>${iconSvg(next.kind, 15)}<b>${escapeHtml(next.title)}</b>` : '<b>That was the last one</b>'}${iconSvg('down', 17)}</button>`;

const renderFinish = (left, waiting) => `
  <section class="flow-page flow-finish" data-key="finish" aria-label="The end">
    <div>
      <span class="flow-mark">${iconSvg('check', 28)}</span>
      <h2>That’s it for now</h2>
      <p>${left ? `${left} more ${left === 1 ? 'is' : 'are'} in the list, without a reason to show ${left === 1 ? 'it' : 'them'} first.` : waiting ? '' : 'Nothing else is new from your sources.'}</p>
      <div>${waiting ? `<button type="button" class="btn" data-action="show-new-in-feed">Show ${waiting} new ${waiting === 1 ? 'item' : 'items'}</button>` : ''}${left ? '<button type="button" class="btn is-first" data-action="feed-look" data-look="list">Show the list</button>' : ''}<button type="button" class="btn" data-action="flow-first">Back to the first</button></div>
    </div>
  </section>`;
