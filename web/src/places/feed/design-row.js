import { ageOf, renderNewer } from '../../shared/series.js';
import { renderStoryCopies } from '../../shared/storyCopies.js';
import { renderRowQuickActions } from './quickActions.js';
import { feedSelectable, feedSelectionControl } from './selection.js';
import { renderRouteFeedRow } from '../../design/feed.js';
import { momentsLine } from '../../shared/moments.js';
import { isAppReason, renderWhy } from '../../shared/parts.js';
import { reasonOf } from '../../shared/feed-decision.js';
import { markedReason } from '../../shared/aiMark.js';
import { hasPicture } from '../../reader/pictures.js';
import { canDragFeed } from '../../shared/itemDrag.js';
import { escapeHtml as esc, isSafeExternalHref } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { feedTitle } from '../../shared/importance.js';
import { itemType, linkedAddress, withoutAddresses, linkOnlyPost, siteName, videoService } from '../../shared/itemType.js';
import { playableOf } from '../../player/playable.js';
import { rowDetail, rowProgress } from '../../player/views.js';
import { progressLabel, shareDone } from '../saved/inProgress.js';
import { renderNoteMark } from '../saved/itemNotes.js';
import { feedPublisher, feedSummary, supportedFeedSummary } from './row-copy.js';
import { renderQuoting } from '../../shared/quotingMark.js';
import { distinctAuthorOf, favouriteSet, favouriteTargetOf, foldName, isFavouriteAuthor, isFavouriteSource, matchingFavouriteOf } from './tiers.js';
import { isFeedSection } from './edition.js';
import { feedListOf, feedPresentationOf } from './flow/state.js';
import { socialNetworkLabel, socialNetworkOf } from './socialNetworks.js';
import { renderPostActions } from '../social/views.js';
import { identityName, tileClass } from '../../shared/identity.js';

const PERSONAL_EVIDENCE = new Set(['favourite', 'friend', 'interest', 'goal', 'habit', 'source']);
const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'are', 'it', 'its', 'this', 'that', 'with', 'at', 'by', 'from', 'as', 'be', 'was']);
const wordsOf = (text) => new Set(String(text).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((word) => word && !STOP.has(word)));

/** Whether a reason only says again what the summary says: most of the shorter one's words are in the other. */
function restates(reason, summary) {
  const a = wordsOf(reason);
  const b = wordsOf(summary);
  if (!a.size || !b.size) return false;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  return [...small].filter((word) => large.has(word)).length / small.size >= 0.6;
}

/**
 * One AI line, not two saying the same thing (Marc, Test 7). "Why this" only when the reason is about the person: their
 * interest, a followed source, a friend or favourite (the decision's evidence), or words addressed to them. Otherwise the
 * summary stands alone; without a summary the reason is the AI line, unlabelled.
 */
export function rowReason(item, reason, summary) {
  if (!reason) return '';
  const personal = PERSONAL_EVIDENCE.has(item.priorityEvidence?.kind) || Boolean(item.personFavourite) || /\b(?:you|your|you're|you've)\b/i.test(reason);
  if (personal && !(summary && restates(reason, summary))) return renderWhy(reason, item);
  if (summary) return '';
  return isAppReason(item, reason) ? renderWhy(reason, item) : markedReason(reason);
}

const labels = { article: ['reading', 'Article'], newsletter: ['mail', 'Newsletter'], podcast: ['podcast', 'Podcast'], video: ['video', 'Video'], post: ['social', 'Post'] };

export function feedRowContent(item) {
  const type = itemType(item);
  const post = type === 'post';
  const shared = post && linkOnlyPost(item);
  const link = item.linkedArticle || item.extra?.link;
  // A post that is only an address is named by the article it shares, once that is known, or by its site.
  const linkedTitle = withoutAddresses(item.linkedArticle?.title || link?.title) || siteName(linkedAddress(item) || shared);
  const rawTitle = shared ? linkedTitle || new URL(shared).hostname
    : post ? item.extra?.warning || item.extra?.postText || item.body || item.excerpt || feedTitle(item) : feedTitle(item);
  const title = post && !item.extra?.warning
    ? String(rawTitle).replace(/<[^>]+>|https?:\/\/\S+|\bpic\.(?:twitter|x)\.com\/\w+|:[\w+-]+:/gi, '').replace(/\s+/gu, ' ').trim() || linkedTitle || 'Post'
    : withoutAddresses(rawTitle) || linkedTitle || feedTitle(item);
  const source = post ? item.author || item.sourceLabel : feedPublisher(item, type);
  const detail = rowDetail({ ...item, kind: type === 'newsletter' || type === 'article' ? 'reading' : type, body: item.body || '' });
  return {
    type, title, source, detail,
    age: ageOf(item),
    summary: supportedFeedSummary(item),
  };
}

/** The words in the play pill. On a card without room, " left" goes first (design/rows.css) so that they stay on one line. */
const pillWords = (words) => esc(words).replace(/^(.*) left$/, '<span>$1<span class="plb-left"> left</span></span>');

export function renderDesignFeedRow(state, item, group = {}, lead = '', low = false) {
  const layout = isFeedSection(state.section) && feedPresentationOf(state);
  // One row and one card (design direction (b)). Cards view: Don't miss keeps its lead cards, the rest are cards, and
  // an opened folded group is rows, and Lower priority keeps its quiet one-line rows. List view: every item is a row.
  const view = layout === 'list' ? 'list' : layout === 'cards' && !lead && !low ? 'card' : '';
  if (view === 'list') lead = '';
  if (view) low = false;
  const content = feedRowContent(item);
  const { type, title, detail } = content;
  const [icon, label] = labels[type];
  const id = esc(item.id);
  const post = type === 'post';
  const network = post && socialNetworkOf(item);
  const link = item.linkedArticle || item.extra?.link;
  const playing = state.podcast?.playingId === item.id;
  const saved = Boolean(item.saved);
  const favs = favouriteSet(state.feed?.favourites);
  const favTarget = favouriteTargetOf(item);
  const matchedFav = matchingFavouriteOf(item, state.feed?.favourites);
  const sourceFav = Boolean(favs.size && (matchedFav || isFavouriteSource(item, favs) || favs.has(foldName(content.source))));
  const authorName = distinctAuthorOf(item);
  const authorFav = !sourceFav && Boolean((favs.size && isFavouriteAuthor(item, favs)) || item.personFavourite);
  const isPostFav = Boolean(post && (sourceFav || authorFav));
  const favStarButton = !state.isReadOnly && post && !low && favTarget && !feedSelectionControl(state, item, 'ib')
    ? `<button type="button" class="${lead ? 'ib' : 'fvb'} fav-act${isPostFav ? ' on' : ''}" data-action="star-source" data-id="${id}" data-name="${esc(matchedFav || favTarget)}" aria-pressed="${isPostFav}" aria-label="${isPostFav ? `Remove ${esc(favTarget)} from favourites` : `Add ${esc(favTarget)} to favourites`}" title="${isPostFav ? `Remove ${esc(favTarget)} from favourites` : `Add ${esc(favTarget)} to favourites`}">${iconSvg(isPostFav ? 'starFill' : 'star', lead ? 17 : 14)}</button>`
    : '';
  const favBtn = lead ? favStarButton : '';
  const starSpan = `<span class="fav" title="Favourite">${iconSvg('starFill', 12)}<span class="sr-only">Favourite</span></span>`;
  const favMark = view === 'card' && !lead && favStarButton
    ? favStarButton
    : sourceFav
      ? starSpan
      : authorFav && authorName
        ? `<span class="au">${esc(authorName)}${starSpan}</span>`
        : authorFav ? starSpan : '';
  // A mark without a picture of its own is initials on the source's identity tile; people are round.
  const tile = tileClass(identityName(item));
  const picture = (name, size, part = '', placeholder = '') =>
    `<span class="${name}${['fav', 'ava', 'lgo'].includes(name.split(' ')[0]) ? ` ${tile}` : ''}" data-picture="${id}" data-size="${size}"${part ? ` data-part="${part}"` : ''} data-key="${name}-${id}" data-kept aria-hidden="true">${['fav', 'ava', 'lgo'].includes(name.split(' ')[0]) ? esc(item.avatarInitials || '') : placeholder}</span>`;
  // Cards carry the larger rounded source mark (styles.css .pch .lgo), Lower priority rows the 26 px one (.lgo.s);
  // other rows keep the small one beside the source name.
  const markClass = lead || view ? 'lgo' : low ? 'lgo s' : 'fav';
  const logo = !item.private && item.extra?.avatar ? picture(markClass, 'small', 'avatar')
    : !item.private && type !== 'video' && state.server?.reading ? picture(markClass, 'icon')
      : item.avatarInitials ? `<span class="${markClass} ${tile}" aria-hidden="true">${esc(item.avatarInitials)}</span>` : '';
  const avatarClass = view ? 'lgo round' : lead ? 'lgo' : low ? 'lgo s' : 'ava';
  const postAvatar = post && (!item.private && item.extra?.avatar ? picture(avatarClass, 'small', 'avatar') :
    item.avatarInitials ? `<span class="${avatarClass} ${tile}" aria-hidden="true">${esc(item.avatarInitials)}</span>` : '');
  const postLink = post && !item.extra?.warning && link?.title && isSafeExternalHref(link.url)
    ? `<a class="lkc" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer"><span><b>${esc(withoutAddresses(link.title) || siteName(link.url))}</b></span></a>` : '';
  const cardPlaceholder = state.section === 'reading' && (type === 'article' || type === 'newsletter') ? iconSvg(icon, 26) : '';
  // A video or podcast card keeps the place of its picture: without one, the initials of the channel or show stand there.
  const media = view === 'card' && ['video', 'podcast'].includes(type);
  const initialsTile = media ? `<b class="pi-tile ${tile}">${esc(item.avatarInitials || '')}</b>` : '';
  const art = view === 'list' ? ''
    : view === 'card' ? (!item.extra?.warning && hasPicture(item) ? picture('pi', type === 'video' ? 'large' : 'small', '', initialsTile || cardPlaceholder)
      : media ? `<span class="pi has-none">${initialsTile}</span>` : '')
    : !item.extra?.warning && hasPicture(item) ? picture(post && !lead ? 'pi tho' : 'pi', 'large')
      : type === 'newsletter' && !lead ? `<span class="sht">${logo}<i></i><i></i><i></i><i></i></span>` : '';
  // Listen & watch, List view: the cover (56 square) or the video still (100 x 56) takes the tile's place. Without a
  // picture, or when it cannot be loaded, the source's tile shows instead: never an empty grey box (Test 7).
  const listen = view === 'list' && feedListOf(state.section) === 'listen' && ['podcast', 'video'].includes(type);
  const initials = esc(item.avatarInitials || '');
  const cover = listen && !item.private && !item.extra?.warning && hasPicture(item)
    ? picture(type === 'video' ? 'lwv' : 'lwc', 'small').replace('</span>', `${initials ? `<b class="lw-tile ${tile}">${initials}</b>` : ''}${iconSvg(type === 'video' ? 'play' : 'podcast', 22)}</span>`) : '';
  // Shape, network and tint of the card: places/feed/card-kinds.css.
  const kinds = `${view ? ' fk' : ''}${network ? ` n-${network}` : ''}${layout && !low && state.feed?.tintsCards !== false && (network || ['video', 'podcast'].includes(type)) ? ' is-tinted' : ''}`;
  const canPlay = type === 'podcast' && !state.isReadOnly && playableOf(item, state);
  const isQueued = Boolean(state.podcast?.queue?.includes(item.id));
  const queue = view === 'card' && canPlay && !playing
    ? `<button type="button" class="mt-next" data-action="${isQueued ? 'queue-remove' : 'queue-add'}" data-id="${id}" aria-pressed="${isQueued}">${iconSvg(isQueued ? 'check' : 'queueAdd', 15)}${isQueued ? 'In Up next' : 'Up next'}</button>` : '';
  const listenWords = view === 'card' && detail && !playing && !(item.positionSec > 0) ? `<span><span class="plb-verb">Listen · </span>${esc(detail)}</span>` : '';
  const progress = shareDone(item);
  const playbackProgress = group.continuing
    ? Number.isFinite(progress) ? `<span class="prg"><i style="width: ${Math.round(progress * 100)}%;"></i></span>` : ''
    : rowProgress(item);
  // Like, boost and reply on a card of a post. The one-line rows of List view and Lower priority stay quiet.
  const acts = post && view !== 'list' && !low ? renderPostActions(state, item, 'card') : '';
  return renderRouteFeedRow({
    acts,
    listItem: group.listItem,
    attrs: `id="item-${id}" data-id="${id}" data-key="${id}" data-story-id="${id}" data-feed-type="${type}"${layout === 'list' ? ' data-presentation="list"' : ''}${group.dropSection ? ` data-drop-section="${esc(group.dropSection)}"` : ''}${canDragFeed(state, item) && !acts.includes('social-composer') ? ' draggable="true"' : ''}`,
    open: `type="button" data-action="select-item" data-id="${id}" aria-current="${state.selectedId === item.id}"${feedSelectable(state, item)}`,
    selected: state.selectedId === item.id,
    ...content, art, lead, low, view, kinds, queue, ...(listen ? { detail: '' } : {}),
    after: post ? renderQuoting(item) : '',
    // The publisher's own first line, shown in quotes when Counterphase wrote nothing about the item.
    quote: view && !post && !content.summary && !item.private ? feedSummary(item, title) : '',
    ...(type === 'video' && !lead && !view ? { source: videoService(item.sourceUrl) || content.source, channel: content.source } : {}),
    mark: cover || (post ? postAvatar : logo),
    favMark,
    noteMark: renderNoteMark(item),
    handle: post ? item.extra?.handle : '',
    network: network ? socialNetworkLabel(network) : '',
    repostedBy: post ? item.extra?.repostedBy || '' : '',
    postLink, copies: renderStoryCopies(item), newer: renderNewer(state, item, group.older),
    // The one decision's reason (shared/feed-decision.js), on rows in the Feed's top, so the person can tell why.
    why: low || item.private ? '' : (content.summary ? momentsLine(item) : '') + rowReason(item, group.reason || (listen ? reasonOf(item) : ''), content.summary),
    tag: `<span class="ty1 c-${type}">${iconSvg(icon, 16)}<b>${label}</b></span>`,
    play: listen && type === 'video' && detail
      ? `<button class="plb" type="button" data-action="select-item" data-id="${id}" aria-label="Watch ${esc(title)}">${iconSvg('play', 15)}${pillWords(detail)}</button>`
      : canPlay
      ? `<button class="plb" type="button" data-action="pod-play" data-id="${id}" aria-label="${playing ? 'Pause' : 'Play'} ${esc(title)}">${iconSvg(playing ? 'pause' : 'play', 15)}${listenWords || pillWords(playing ? 'Pause' : (group.continuing && progressLabel(item)) || detail || 'Play')}</button>${playbackProgress}` : '',
    save: state.isReadOnly ? '' : feedSelectionControl(state, item, 'ib') || `${favBtn}<button type="button" class="ib ${lead ? '' : 'sv2'}${saved ? ' on' : ''}" data-action="save" data-id="${id}" aria-label="${saved ? 'Remove from Saved' : 'Save'}" aria-pressed="${saved}">${iconSvg(saved ? 'savedFill' : 'saved', 19)}</button>`,
    more: renderRowQuickActions(state, item),
  });
}
