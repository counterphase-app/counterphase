/**
 * Social on the Brief: a few posts of the last day from X, Mastodon and Bluesky, favourites first. The choice is made
 * here from what the app already knows (stars, "More like this", the Feed's own order); no model is asked, and a post
 * never gets a summary line.
 */
import { isLongerOpen, renderLongerBlock } from './longer.js';
import { endOfLine, renderAge, renderNewer } from '../../shared/series.js';
import { escapeHtml, isSafeExternalHref } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { identityName, tileClass } from '../../shared/identity.js';
import { hasPicture, renderThumb } from '../../reader/pictures.js';
import { feedRowContent } from '../feed/design-row.js';
import { renderQuoting } from '../../shared/quotingMark.js';
import { connectedSocialNetworks, socialNetworkLabel, socialNetworkOf } from '../feed/socialNetworks.js';
import { favouriteSet, foldName, isFavouriteItem } from '../feed/tiers.js';
import { choicesOf } from './parts.js';
import { renderThumbs } from './feedback.js';
import { initialsOf } from '../../shared/initials.js';

export const MAX_POSTS = 3;
const DAY_MS = 24 * 3_600_000;
const SLOTS = [[7, 0], [12, 30], [18, 0]];

export const isPartOn = (state, id) => !choicesOf(state)?.parts?.hidden?.includes(id);

/** When the present edition's time began: 07:00, 12:30 or 18:00, the last one that has passed. */
export function briefSlot(now = Date.now()) {
  const at = (days, [hour, minute]) => { const day = new Date(now); day.setDate(day.getDate() + days); return day.setHours(hour, minute, 0, 0); };
  return SLOTS.map((slot) => at(0, slot)).findLast((slot) => slot <= now) ?? at(-1, SLOTS[2]);
}

/** Posts count from 24 hours ago, or from the previous edition when that is longer ago. */
export function socialSince(state, now = Date.now()) {
  const edition = state.server?.brief?.edition;
  const slot = briefSlot(now);
  const before = [edition, ...(edition?.history || [])].filter((one) => one?.slot && one.slot < slot).map((one) => one.at || one.slot);
  return Math.min(now - DAY_MS, before.length ? Math.max(...before) : Infinity);
}

/** 2 for a favourite (a starred source or writer, or a favourite person), 1 for "More like this", 0 for the rest. */
function wishOf(state, item, favourites, moreRules) {
  if (isFavouriteItem(item, favourites)) return 2;
  return state.rules?.felt?.[item.id] === 'more' || state.felt?.[item.id] === 'more' || moreRules.has(item.ruledBy) ? 1 : 0;
}

export const accountOf = (item) => `${socialNetworkOf(item)} ${foldName(item.extra?.handle).replace(/^@/, '') || foldName(item.author) || foldName(item.sourceLabel) || item.id}`;
const numberOr = (value, other) => (Number.isFinite(value) ? value : other);

/** @param {any} state @param {{ shown?: any[], now?: number, limit?: number }} [options]   `shown`: what stands elsewhere on the Brief */
export function socialPosts(state, { shown = [], now = Date.now(), limit = MAX_POSTS } = {}) {
  if (!isPartOn(state, 'social')) return [];
  const networks = new Set(connectedSocialNetworks(state));
  if (!networks.size) return [];
  const since = socialSince(state, now);
  const elsewhere = new Set(shown.flatMap((item) => [item.id, ...(item.storyCopies || []).map(({ id }) => id)]));
  const hiddenTopics = new Set(state.feed?.hiddenTopicItemIds);
  const favourites = favouriteSet(state.feed?.favourites);
  const moreRules = new Set((state.rules?.list || []).filter(({ effect, paused }) => effect === 'more' && !paused).map(({ id }) => id));
  const pool = state.items.filter((item) => item.kind === 'social' && networks.has(socialNetworkOf(item))
    && !item.private && !item.hiddenBy && !item.lowered && item.sectionChoice !== 'more' && !item.storyLead
    && item.status === 'active' && (item.pageView?.status ?? 'active') === 'active'
    && item.publishedAt >= since && !elsewhere.has(item.id) && !hiddenTopics.has(item.id))
    .map((item) => ({ item, wish: wishOf(state, item, favourites, moreRules) }))
    // What sorting found weak shows only when the person asked for that account or for more like it.
    .filter(({ item, wish }) => wish || item.feedPlace?.place !== 'lower');
  // The Feed's rank already holds the sorting score and what was learnt about the source; the scores decide without it.
  pool.sort((a, b) => b.wish - a.wish
    || numberOr(a.item.feedPlace?.rank, 1e9) - numberOr(b.item.feedPlace?.rank, 1e9)
    || numberOr(b.item.score, 0) - numberOr(a.item.score, 0)
    || numberOr(b.item.priorityEvidence?.score, 0) - numberOr(a.item.priorityEvidence?.score, 0)
    || b.item.publishedAt - a.item.publishedAt);
  const accounts = new Set();
  const posts = [];
  for (const { item } of pool) {
    if (accounts.has(accountOf(item))) continue;
    accounts.add(accountOf(item));
    posts.push(item);
    if (posts.length === limit) break;
  }
  return posts;
}

const act = (action, id, icon, label, name, more = '') => `<button type="button" class="bb" data-action="${action}" data-id="${id}" aria-label="${escapeHtml(`${label}: ${name}`)}" data-tip="${label}"${more}>${iconSvg(icon, 17)}</button>`;

/** One post: who, where and when, then the post's own words. `level` is the step of the side column that shows it. */
export function renderSocialPost(state, item, level) {
  const id = escapeHtml(item.id);
  const { title: text } = feedRowContent(item);
  const name = item.author || item.sourceLabel || '';
  const handle = String(item.extra?.handle || '').trim();
  const networkId = socialNetworkOf(item);
  const network = socialNetworkLabel(networkId);
  const isStarred = isFavouriteItem(item, favouriteSet(state.feed?.favourites));
  const face = `<span class="so-face ${tileClass(identityName(item))}"${item.extra?.avatar ? ` data-picture="${id}" data-size="small" data-part="avatar" data-key="so-face-${id}" data-kept` : ''} aria-hidden="true">${escapeHtml(item.avatarInitials || initialsOf(name))}</span>`;
  const picture = hasPicture(item) && !item.extra?.warning ? `<span class="so-pic">${renderThumb(item, ' bp')}</span>` : '';
  const original = isSafeExternalHref(item.sourceUrl) ? `<a class="bb" data-original data-open-browser href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(`Open original on ${network}: ${name}`)}" data-tip="Open original">${iconSvg('external', 16)}</a>` : '';
  const isSaved = Boolean(item.saved || item.status === 'saved');
  const own = state.isReadOnly ? '' : act('brief-row-save', id, isSaved ? 'savedFill' : 'saved', isSaved ? 'Saved' : 'Save', name) + act('brief-row-done', id, 'check', 'Done', name)
    + act('open-menu', id, 'dots', 'More', name, ' data-menu="item" aria-haspopup="menu"');
  return `<li class="so${isLongerOpen(state, item.id) ? ' is-long' : ''}${picture ? ' has-pic' : ''}${networkId ? ` n-${networkId}` : ''}" data-key="br-${id}" data-id="${id}" data-kind="feed" data-side="${level}">
<button type="button" class="so-open" data-action="select-item" data-id="${id}" aria-label="${escapeHtml(`${name} on ${network}: ${text}`)}"></button>
${face}
<span class="so-l1"><b dir="auto">${escapeHtml(name)}</b>${isStarred ? `<span class="bstar" role="img" aria-label="Favourite">${iconSvg('starFill', 12)}</span>` : ''}${handle ? `<span class="so-handle">${escapeHtml(handle.startsWith('@') ? handle : `@${handle}`)}</span>` : ''}<span class="so-net">${escapeHtml(network)}</span>${endOfLine(renderNewer(state, item), renderAge(item, 'short'), original || own ? `<span class="btr" role="group" aria-label="Actions">${original}${own}</span>` : '')}</span>
<span class="so-text" dir="auto">${escapeHtml(text)}${renderQuoting(item)}</span>${picture}${renderLongerBlock(state, item)}${renderThumbs(state, item, name)}
</li>`;
}

/** Social alone in the Feed when that list is there, otherwise the whole Feed. */
export const socialSection = (state) => (state.visibleSectionIds?.includes('social') ? 'social' : 'feed');
