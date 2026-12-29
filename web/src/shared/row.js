import { renderAge } from './series.js';
import { renderStoryCopies } from './storyCopies.js';
import { feedArchiveButton } from '../places/feed/selection.js';
import { xListCopy } from '../reader/xPost.js';
import { canDragFeed } from './itemDrag.js';
import { originMark } from './origin.js';
import { capOf, densityOf } from '../frame/view.js';
import { isAddedToday } from '../places/brief/page.js';
import { eventTime, senderName } from '../places/mail/views.js';
import { renderAddedBy, renderSavedProgress } from '../places/saved/views.js';
import { renderNoteMark } from '../places/saved/itemNotes.js';
import { rowDetail, rowProgress } from '../player/views.js';
import { isFeedItem, standsForEvent } from '../places/feed/edition.js';
import { FEED_GROUPINGS, foldTierRuns, isFavouriteAuthor, isFavouriteSource, sourceNameOf } from '../places/feed/tiers.js';
import { hasPicture, renderThumb } from '../reader/pictures.js';
import { FOR_YOU_INVITE_BUTTON, FOR_YOU_INVITE_LINE, FOR_YOU_REFILLING_LINE } from './agentFirst.js';
import { escapeHtml } from './html.js';
import { itemsById } from './itemIndex.js';
import { iconSvg } from './icons.js';
import { canFeel, canMatter } from './moreLess/state.js';
import { shortcutLabelOf } from './shortcuts.js';
import { renderAvatar, renderLock, renderWhy, whyOf } from './parts.js';
import { renderListRows } from './listWindow.js';
import { isYouTubeVideo, youtubePreview } from './youtubePresentation.js';

const isFoldedByPerson = (state, group, part) =>
  state.view.folded.includes(group.isQuiet ? `open:${part}` : part) !== Boolean(group.isQuiet);
/** Whether this part holds the item just opened from elsewhere: then it is drawn open (Test 7, B2). */
const revealsIn = (state, group) => Boolean(state.revealId) && state.revealId === state.selectedId
  && (group.items || []).some(({ id }) => id === state.revealId);
export const isGroupFolded = (state, group, part) => isFoldedByPerson(state, group, part) && !revealsIn(state, group);

/** A part of a list with a heading that folds it, and "N more" after its first rows. */
export function renderGroup(state, group, renderRow = renderItemRow, renderRows) {
  if (group.dropOnly) return `<section class="drop-only" data-drop-section="${escapeHtml(group.dropSection)}" aria-label="${escapeHtml(group.title)}"><h2>${escapeHtml(group.title)}</h2></section>`;
  const part = `${state.place.id}:${group.part || group.id}`;
  // A quiet part starts folded, so it remembers that the person opened it.
  const fold = group.isQuiet ? `open:${part}` : part;
  const isFolded = isGroupFolded(state, group, part);
  const attrs = (group.domId ? ` id="${escapeHtml(group.domId)}"` : '')
    + (isFoldedByPerson(state, group, part) && !isFolded ? ` data-reveal-fold="${escapeHtml(group.isQuiet ? `open:${part}` : part)}" data-reveal-quiet="${group.isQuiet ? 'true' : 'false'}"` : '');
  const extraClass = [
    isFolded && 'is-folded',
    group.isQuiet && 'is-quiet',
    group.rowKind === 'compact' && 'is-compact-group',
    group.feedTier === 'favourites' && 'is-favourites-group',
    group.isMoreGroups && 'is-more-groups',
  ].filter(Boolean).join(' ');

  const headIcon = group.feedTier === 'favourites'
    ? `<span class="group-tile is-amber" aria-hidden="true">${iconSvg('starFill', 12)}</span>`
    : '';
  const headAction = group.action
    || (group.feedTier === 'favourites' && !state.isReadOnly
      ? `<button type="button" class="group-head-pill" data-action="manage-favourites" title="Manage starred sources and writers">${iconSvg('star', 12)}<span>Manage</span></button>`
      : group.grouping && !isFolded
        ? renderGroupingButton(group.grouping)
        : '');

  let body = '';
  if (!isFolded) {
    if (group.isForYouInvite) {
      body = renderForYouInvite(state);
    } else if (group.isMoreGroups) {
      body = `<div class="more-groups">${(group.moreGroups || []).map((sub) => renderMoreGroupRow(state, sub, group, renderRow)).join('')}</div>`;
    } else if (group.feedTier) {
      const { entries, hidden } = foldFeedTier(state, group, part);
      body = `<div class="item-list">${renderListRows(state, part, entries.flatMap(entry => entry.kind === 'item' || !entry.open ? [entry] : [...entry.items.map(item => ({ kind: 'item', item })), { ...entry, items: [], count: entry.items.length }]), entry => renderTierEntry(state, entry, group, renderRow),
        { keyOf: entry => entry.item?.id ?? entry.key, idsOf: entry => entry.item?.id })}</div>${renderMore(part, hidden, (n) => `Show ${n} more`)}`;
    } else {
      const { shown, more } = firstRows(state, group, part);
      const rows = renderRows ? renderRows(shown) : `<div class="item-list">${renderListRows(state, part, shown, item => renderRow(state, item, group))}</div>`;
      body = rows + renderMore(part, more, group.moreLabel);
    }
  }

  // `titleHtml` says its own count.
  const countHtml = group.titleHtml || group.isForYouInvite && group.items.length === 0 ? '' : `<span class="group-count">${escapeHtml(group.countText || String(group.items.length))}</span>`;

  return `
    <section class="item-group ${extraClass}"${attrs} data-group="${escapeHtml(group.id)}"${group.dropSection ? ` data-drop-section="${escapeHtml(group.dropSection)}"` : ''} aria-label="${escapeHtml(group.label || group.title)}">
      <h2 class="group-head">
        <button type="button" class="group-fold" data-action="fold-group" data-id="${fold}" aria-expanded="${!isFolded}">
          <span class="group-chevron">${iconSvg('down', 15)}</span>${headIcon}<span class="group-title">${group.titleHtml || escapeHtml(group.title)}</span>${countHtml}${isFolded && group.isQuiet ? `<span class="group-names">${escapeHtml([...new Set(group.items.map(senderName))].slice(0, 6).join(', '))}</span>` : ''}
        </button>${headAction}${feedArchiveButton(state, group.items)}
      </h2>
      ${body}
    </section>
  `;
}

export function renderForYouInvite(state) {
  const busy = Boolean(state.feed?.refillBusy);
  const canAsk = !state.isReadOnly && (!state.isServerMode || Boolean(state.server?.ask));
  return `
    <div class="for-you-invite" role="status">
      <p class="for-you-invite-line">${escapeHtml(busy ? FOR_YOU_REFILLING_LINE : FOR_YOU_INVITE_LINE)}</p>
      ${!busy && canAsk
        ? `<button type="button" class="pill-btn for-you-invite-btn" data-action="for-you-tell-agent">${iconSvg('sparkle', 13)}<span>${escapeHtml(FOR_YOU_INVITE_BUTTON)}</span></button>`
        : ''}
    </div>`;
}

function renderGroupingButton(grouping) {
  const current = FEED_GROUPINGS.find(({ id }) => id === grouping) || FEED_GROUPINGS[0];
  return `<button type="button" class="group-head-pill is-menu" data-action="open-menu" data-menu="feedGrouping" aria-haspopup="menu" title="Choose how to show more items"><span>${escapeHtml(current.menuLabel)}</span>${iconSvg('down', 12)}</button>`;
}

function foldFeedTier(state, group, part) {
  const placeId = state.place?.id || part.split(':')[0] || 'feed';
  const isWhole = state.view.whole.includes(part);
  const fold = !state.query?.trim() && state.statusFilter === 'active';
  return foldTierRuns(group.items, {
    sectionKey: group.feedTier,
    density: densityOf(state, placeId),
    expandedRuns: state.feed?.expandedRuns || [],
    selectedId: state.selectedId,
    cap: capOf(state, placeId, group.cap || group.part || group.id),
    isWhole,
    fold,
  });
}

function renderTierEntry(state, entry, group, renderRow) {
  if (entry.kind === 'item') return renderRow(state, entry.item, group);
  const key = escapeHtml(entry.key);
  const label = `${entry.count ?? entry.items.length} more from ${entry.source}`;
  if (entry.open) {
    return `${entry.items.map((item) => renderRow(state, item, group)).join('')}<button type="button" class="feed-run-row is-open" data-action="expand-run" data-id="${key}" aria-expanded="true">${iconSvg('down', 13)}<span>Show fewer from ${escapeHtml(entry.source)}</span></button>`;
  }
  return `<button type="button" class="feed-run-row" data-action="expand-run" data-id="${key}" aria-expanded="false" title="Show ${escapeHtml(label)}">${iconSvg('down', 13)}<span>${escapeHtml(label)}</span></button>`;
}

function renderMoreGroupRow(state, sub, group, renderRow) {
  const key = escapeHtml(sub.key);
  const icon = sub.icon === 'source' && sub.iconItem
    ? originMark(state, sub.iconItem) || renderAvatar(state, sub.iconItem)
    : `<span class="more-group-symbol tone-${escapeHtml(sub.tone)}" aria-hidden="true">${iconSvg(sub.icon, 14)}</span>`;
  const count = sub.newCount > 0
    ? `<span class="more-group-new tone-${escapeHtml(sub.tone)}">${sub.newCount} new</span>`
    : `<span class="more-group-total">${sub.items.length}</span>`;
  const strip = !sub.open && sub.thumbs.length
    ? `<span class="more-thumbs" aria-hidden="true">${sub.thumbs.map((thumb) => renderMoreThumb(state, thumb)).join('')}</span>`
    : '';
  const openBody = sub.open
    ? `<div class="more-group-items item-list">${renderListRows(state, `more:${sub.key}`, sub.items, item => renderRow(state, item, group))}</div>`
    : '';
  return `
    <div class="more-group ${sub.open ? 'is-open' : ''}" data-more-group="${key}">
      <button type="button" class="more-group-row" data-action="toggle-more-group" data-id="${key}" aria-expanded="${Boolean(sub.open)}" title="${sub.open ? `Close ${escapeHtml(sub.label)}` : `Open ${escapeHtml(sub.label)}: ${sub.items.length} ${sub.items.length === 1 ? 'item' : 'items'}`}">
        ${icon}
        <span class="more-group-text">
          <span class="more-group-top"><strong class="more-group-label">${escapeHtml(sub.label)}</strong>${count}</span>
          ${!sub.open && sub.newest ? `<span class="more-group-newest">${escapeHtml(sub.newest)}</span>` : ''}
        </span>
        ${strip}
        <span class="more-group-chevron" aria-hidden="true">${iconSvg('forward', 13)}</span>
      </button>
      ${openBody}
    </div>`;
}

function renderMoreThumb(state, thumb) {
  const item = thumb.item;
  if (thumb.kind === 'picture') {
    const id = escapeHtml(item.id);
    if (hasPicture(item)) {
      return `<span class="more-thumb tone-${escapeHtml(item.avatarTone)}" data-picture="${id}" data-size="small" data-key="more-thumb-${id}" data-kept>${iconSvg(item.kind, 13)}</span>`;
    }
    const src = item.image || item.picture;
    if (src) return `<span class="more-thumb is-shown"><img src="${escapeHtml(src)}" alt="" loading="lazy" /></span>`;
  }
  return `<span class="more-thumb is-source">${originMark(state, item) || renderAvatar(state, item)}</span>`;
}

/** The selected row is never behind "N more". */
export function firstRows(state, group, part = `${state.place?.id || ''}:${group.part || group.id}`) {
  if (group.isMoreGroups) return { shown: group.items, more: 0 };
  if (group.feedTier) {
    const { entries, hidden } = foldFeedTier(state, group, part);
    const shown = entries.flatMap((entry) => (entry.kind === 'item' ? [entry.item] : entry.open ? entry.items : []));
    return { shown, more: hidden };
  }
  const { items } = group;
  const placeId = state.place?.id || part.split(':')[0];
  const selectedIndex = items.findIndex(({ id }) => id === state.selectedId) + 1;
  let cap;
  if (group.batchSize) {
    const baseCap = capOf(state, placeId, group.cap || group.part);
    const clicks = state.view.batches?.[part] || 0;
    cap = Number.isFinite(baseCap) ? Math.max(baseCap + clicks * group.batchSize, selectedIndex) : Infinity;
  } else {
    const isWhole = state.view.whole.includes(part);
    cap = isWhole ? Infinity : Math.max(capOf(state, placeId, group.cap || group.part), selectedIndex);
  }
  const slack = group.isStrictCap ? 0 : 1;
  // One more row takes as much room as the line that offers it (unless strict calmness cap applies).
  const shown = items.length <= cap + slack ? items : items.slice(0, cap);
  return { shown, more: items.length - shown.length };
}

export const renderMore = (part, more, label) => {
  if (!more) return '';
  const content = typeof label === 'function' ? label(more) : label || `${more} more`;
  return `<button type="button" class="more" data-action="show-whole" data-id="${part}">${content}</button>`;
};

/** The other reports of the same event. Each name opens its own item. */
export function renderAlsoIn(state, item) {
  const here = itemsById(state.items);
  const others = (item.alsoIn || []).filter(({ id }) => here.has(id) && !here.get(id).hiddenBy);
  if (!others.length) return '';
  const names = others.map(({ id, source, title }) =>
    `<button type="button" data-action="open-report" data-id="${escapeHtml(id)}" title="${escapeHtml(title)}" aria-label="${escapeHtml(`${source}: ${title}`)}">${escapeHtml(source)}</button>`);
  return `<div class="also-in">Also in: ${names.join(', ')}</div>`;
}

export const isLiftedRow = (state, item) =>
  item.status === 'active' && (state.section === 'today' && state.page ? state.frontPage.top.includes(item.id) : item.priority === 'lifted');

/** What every row of an item is in the page: its id, and how it looks now. */
export const rowClasses = (state, item, name) =>
  [name, item.read && 'is-read', isLiftedRow(state, item) && 'is-lifted', state.selectedItem?.id === item.id && 'is-selected', item.status === 'done' && 'is-done'].filter(Boolean).join(' ');

export const timeOf = (item) => eventTime(item) || item.timestampLabel.replace(/^(Updated |Today, )/, '');

/** An appointment says when it is; everything else when it came. Words only when it carries no time of its own. */
export const itemTimeOf = (item) => (!eventTime(item) && renderAge(item, 'wide', 'item-time')) || `<time class="item-time">${escapeHtml(timeOf(item))}</time>`;

export function renderItemRow(state, item, group = {}) {
  const id = escapeHtml(item.id);
  const favs = state.feed?.favourites;
  const isFeed = isFeedItem(item);
  const source = sourceNameOf(item);
  const isFavSource = isFeed && isFavouriteSource(item, favs);
  const isFav = item.personFavourite || isFavSource || (isFeed && isFavouriteAuthor(item, favs));
  const isYouTube = isYouTubeVideo(item);
  const why = whyOf(state, item);
  const isMail = item.kind === 'mail';
  const x = xListCopy(state, item);
  const isShort = item.kind === 'social' && item.gist === item.sourceLabel;
  const gist = isYouTube ? youtubePreview(item, why) : isShort || (item.private && item.summaryBy) || (why && !isMail && (!item.summaryBy || item.gist === why)) ? '' : item.gist;
  const thumb = renderThumb(item, isYouTube ? ' is-youtube-thumb' : '');
  const classes = `${rowClasses(state, item, 'item-card')}${group.feedTier === 'favourites' ? ' is-favourite' : ''}${isYouTube && isFav ? ' is-youtube-favourite' : ''}`;
  const starBtn = !state.isReadOnly && isFeed && source
    ? `<button type="button" class="item-star-btn ${isFavSource ? 'is-on' : ''}" data-action="star-source" data-id="${id}" aria-pressed="${isFavSource}" aria-label="${isFavSource ? `Remove ${escapeHtml(source)} from Favourites` : `Star ${escapeHtml(source)}`}" title="${isFavSource ? `Remove ${escapeHtml(source)} from Favourites` : `Star ${escapeHtml(source)}`}">${iconSvg(isFavSource ? 'starFill' : 'star', 14)}</button>`
    : '';
  return `
    <article class="${classes}" id="item-${id}" data-id="${id}" data-key="${id}"${canDragFeed(state, item) ? ' draggable="true"' : ''}${isLiftedRow(state, item) && !isMail ? ' title="The coloured edge: important today"' : ''}>
      <button type="button" class="item" data-action="select-item" data-id="${id}" aria-current="${state.selectedItem?.id === item.id}">
        <span class="item-top">
          ${originMark(state, item) || renderAvatar(state, item)}
          <strong class="item-author">${escapeHtml(senderName(item))}</strong>
          ${isFav ? `<span class="item-star" title="Favourite">${iconSvg('starFill', 12)}<span class="sr-only">Favourite</span></span>` : ''}
          ${renderKind(state, item, isYouTube)}
          ${item.saved && state.section !== 'saved' ? `<span class="item-mark" title="Saved">${iconSvg('savedFill', 13)}<span class="sr-only">Saved</span></span>` : ''}
          ${renderNoteMark(item)}
          ${item.pinned ? `<span class="item-mark is-pin" title="Pinned">${iconSvg('pin', 13)}<span class="sr-only">Pinned</span></span>` : isAddedToday(item) ? `<span class="item-mark is-brief-today" title="In today’s Brief">${iconSvg('addBrief', 13)}<span class="sr-only">In today’s Brief</span></span>` : ''}
          ${renderLock(item)}
          ${isLiftedRow(state, item) && !isMail ? '<span class="sr-only">Important today</span>' : ''}
          ${itemTimeOf(item)}
        </span>
        ${thumb ? '<span class="item-body"><span class="item-text">' : ''}
        <span class="item-title">${escapeHtml(x?.text ?? item.title)}</span>
        ${x ? (x.label && `<span class="item-gist">${x.label}</span>`) : gist || (why && isMail) ? `<span class="item-gist">${why && isMail ? `<b>${escapeHtml(why.replace(/[.!]?$/, '.'))}</b> ` : ''}${escapeHtml(gist)}</span>` : ''}
        ${thumb ? `</span>${thumb}</span>` : ''}
        ${!x && why && !isMail ? renderWhy(why, item) : ''}
        ${renderAddedBy(item)}
        ${state.section === 'saved' ? renderSavedProgress(item) : state.isServerMode ? rowProgress(item) : ''}
      </button>
      ${starBtn}
      ${renderStoryCopies(item)}
      ${group.isPage || standsForEvent(state) ? renderAlsoIn(state, item) : ''}
      ${renderTray(state, item)}
    </article>
  `;
}

/** What it is and how long it takes. */
function renderKind(state, item, isYouTube) {
  if (item.kind === 'mail' || item.kind === 'note' || item.kind === 'event') return '';
  const detail = (state.isServerMode ? rowDetail(item) : '') || (item.kind === 'podcast' && item.durationSec ? `${Math.round(item.durationSec / 60)} min` : '');
  const isPlaying = state.podcast.playingId === item.id;
  if (isYouTube && !detail && !isPlaying) return '';
  return `<span class="item-kind ${isPlaying ? 'is-playing' : ''}">${isYouTube ? '' : iconSvg(item.kind, 14)}${isPlaying ? 'Playing' : escapeHtml(detail)}</span>`;
}

/**
 * What can be done with a row: beside it under a pointer, behind the dots on a phone. `isFeelOnly` is for a line with
 * buttons of its own.
 */
export function renderTray(state, item, { isFeelOnly = false } = {}) {
  if (state.isReadOnly) return '';
  const id = escapeHtml(item.id);
  const act = (action, icon, label, isOn, key) =>
    `<button type="button" class="tray-btn is-${action} ${isOn ? 'is-on' : ''}" data-action="${action}" data-id="${id}"${['more', 'less', 'mattered', 'pin'].includes(action) ? ` aria-pressed="${Boolean(isOn)}"` : ''} title="${key ? `${label} (${escapeHtml(key)})` : label}">${iconSvg(icon, 16)}<span>${label}</span></button>`;
  const matteredBtn = canMatter(state, item)
    ? `<button type="button" class="tray-btn is-mattered ${item.mattered ? 'is-on' : ''}" data-action="mattered" data-id="${id}" aria-pressed="${Boolean(item.mattered)}" aria-label="${item.mattered ? 'Remove This mattered' : 'This mattered'}" title="${item.mattered ? 'Remove “This mattered”' : 'This mattered'}">${iconSvg('sparkle', 16)}<span>${item.mattered ? 'Mattered' : 'This mattered'}</span></button>`
    : '';
  const pinBtn = act('pin', 'pin', item.pinned ? 'Unpin' : 'Pin', item.pinned, shortcutLabelOf(state.shortcuts, 'pin'));
  const saveBtn = act('save', 'saved', item.saved ? 'Saved' : 'Save', item.saved, shortcutLabelOf(state.shortcuts, 'save'));
  const laterBtn = act('later', 'later', item.status === 'later' ? 'Not later' : 'Later', item.status === 'later', shortcutLabelOf(state.shortcuts, 'later'));
  const doneBtn = act('done', 'check', item.status === 'done' ? 'Restore' : 'Done', item.status === 'done', shortcutLabelOf(state.shortcuts, 'done'));
  const hasFeel = !item.hiddenBy && canFeel(item);
  // Strict cap of 5 tray actions:
  // - Feel rows: More · Less · This mattered (or Unpin/Save when This mattered is unavailable) · Later · Done (Save, Pin, Add in "…")
  // - Other rows: Save · Later · Done · Pin
  const buttons = item.hiddenBy
    ? `<button type="button" class="tray-btn" data-action="show-hidden" data-id="${id}" title="Show this one">${iconSvg('eye', 16)}<span>Show</span></button>${isFeelOnly ? pinBtn : `${saveBtn}${laterBtn}${doneBtn}${pinBtn}`}`
    : isFeelOnly
      ? `${hasFeel ? act('more', 'more', 'More', state.felt[item.id] === 'more', shortcutLabelOf(state.shortcuts, 'more')) + act('less', 'less', 'Less', state.felt[item.id] === 'less', shortcutLabelOf(state.shortcuts, 'less')) : ''}${matteredBtn}${pinBtn}`
      : hasFeel
        ? `${act('more', 'more', 'More', state.felt[item.id] === 'more', shortcutLabelOf(state.shortcuts, 'more'))}${act('less', 'less', 'Less', state.felt[item.id] === 'less', shortcutLabelOf(state.shortcuts, 'less'))}${matteredBtn || (item.pinned ? pinBtn : saveBtn)}${laterBtn}${doneBtn}`
        : `${saveBtn}${laterBtn}${doneBtn}${pinBtn}`;
  const rowMore = isFeelOnly
    ? ''
    : `<button type="button" class="row-more" data-action="open-menu" data-menu="item" data-id="${id}" aria-haspopup="menu" aria-label="More actions" title="More actions">${iconSvg('dots', 16)}</button>`;
  return `
    <div class="tray ${isFeelOnly ? 'is-feel' : ''}" role="group" aria-label="Actions for ${escapeHtml(item.title)}">
      ${buttons}
    </div>
    ${rowMore}
    <button type="button" class="dots" data-action="open-tray" aria-label="Actions for ${escapeHtml(item.title)}">${iconSvg('dots', 18)}</button>`;
}
