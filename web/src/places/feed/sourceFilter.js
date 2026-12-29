/**
 * Feed source filter (Decision 9): one "All sources" menu in the filter row of all five Feed lists
 * (All, Read, Listen & watch, Social, Saved). Counts come from items already in the browser.
 */
import { designSurface } from '../../design/production.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { withMic } from '../../shared/dictation/mic.js';
import { identityName, tileClass } from '../../shared/identity.js';
import { hasPlayable, itemType } from '../../shared/itemType.js';
import { renderFavouritesEmpty, renderFavouritesPair } from '../../shared/favouritesToggle.js';
import { closeMenu } from '../../shared/menu.js';
import { isFeedItem, isFeedSection, isStoriesFeed } from './edition.js';
import { feedListOf, feedLookOf } from './flow/state.js';
import { feedPublisher } from './row-copy.js';
import { connectedSocialNetworks, effectiveSocialNetwork, socialNetworkLabel, socialNetworkOf } from './socialNetworks.js';
import { MEDIA_KINDS, effectiveMediaKind, isMediaList, matchesMediaKind } from './mediaKinds.js';
import { distinctXPosts } from './stories.js';
import { favouriteSet, foldName, isFavouriteAuthor, isFavouriteSource } from './tiers.js';
import { isReadLaterMail } from '../saved/readLater.js';
import { isGrokX } from '../../shared/xPost.js';
import { xStatusMessage } from '../../shared/xStatus.js';
import { initialsOf } from '../../shared/initials.js';

const INITIAL_SOURCES = 8;

const LIST_LABELS = Object.freeze({
  all: 'All',
  read: 'Read',
  listen: 'Listen & watch',
  social: 'Social',
  saved: 'Saved',
});

/** Display name of the current Feed list (All, Read, Listen & watch, Social, or Saved). */
export function feedListLabel(state) {
  if (state?.section === 'feed' && state?.statusFilter === 'saved') return LIST_LABELS.saved;
  return LIST_LABELS[feedListOf(state?.section)] || LIST_LABELS.all;
}

/** Canonical source name for an item across all five Feed lists. */
export function feedSourceNameOf(item) {
  if (!item) return '';
  if (item.kind === 'mail') return (item.sourceLabel || item.author || '').trim();
  if (item.kind === 'social') return (item.author || item.sourceLabel || '').trim();
  const type = itemType(item);
  return feedPublisher(item, type).trim();
}

export const sourceInitialsOf = (name) => initialsOf(name) || '?';

/** Build a source filter descriptor from a Feed item (e.g. for "Only <source>" in the row menu). */
export function sourceFilterForItem(item) {
  const name = feedSourceNameOf(item);
  const key = foldName(name);
  if (!key) return null;
  return {
    kind: 'source',
    key,
    name,
    initials: sourceInitialsOf(name),
    tile: tileClass(identityName(item) || name),
    round: item.kind === 'social',
  };
}

/** Stable compact key for list routing and windowing. */
export function sourceFilterKey(filter) {
  if (!filter || typeof filter !== 'object') return '';
  if (filter.kind === 'network') return `net:${filter.id || ''}`;
  if (filter.kind === 'source') return `src:${filter.key || ''}`;
  return '';
}

/** Whether an item belongs to a favourited source or author (independent of lowered status). */
export function isFromFavourite(item, favourites) {
  if (!item) return false;
  if (item.personFavourite) return true;
  const set = favourites instanceof Set ? favourites : favouriteSet(favourites);
  if (!set.size) return false;
  const sourceKey = foldName(feedSourceNameOf(item));
  return Boolean(sourceKey && set.has(sourceKey)) || isFavouriteSource(item, set) || isFavouriteAuthor(item, set);
}

/** Whether `item` passes the active Feed source filter. */
export function matchesSourceFilter(item, filter) {
  if (!filter) return true;
  if (filter.kind === 'network') return socialNetworkOf(item) === filter.id;
  if (filter.kind === 'source') return foldName(feedSourceNameOf(item)) === filter.key;
  return true;
}

/** Whether the source filter applies to the current section/status. */
export function isFeedSourceFilterList(state) {
  if (!state || !isFeedSection(state.section)) return false;
  return state.statusFilter === 'active' || (state.section === 'feed' && state.statusFilter === 'saved' && !state.showsHighlights);
}

/**
 * Whether the Feed shows favourites only: the star beside the sources. It holds only where the star is drawn, so that no
 * list is ever short without saying why.
 */
export const isFavouritesOnly = (state) => Boolean(state?.feed?.favouritesOnly) && isStoriesFeed(state)
  && feedLookOf(state) !== 'stories' && !state.feed.topic;

/** The source and the star together, for the identity of the list on screen. */
export const feedFilterKey = (state) => `${sourceFilterKey(state.feed?.sourceFilter)}${isFavouritesOnly(state) ? '|fav' : ''}`;

/** Label used in the chip and empty-state line. */
export function sourceFilterLabel(filter) {
  if (!filter) return 'All sources';
  if (filter.kind === 'network') return filter.label || socialNetworkLabel(filter.id);
  return filter.name || '';
}

function renderTile(source) {
  const tile = source.tile || tileClass(source.name);
  const initials = sourceInitialsOf(source.name);
  return `<span class="tl xs ${tile}${source.round ? ' round' : ''}" aria-hidden="true">${escapeHtml(initials)}</span>`;
}

let lastRenderedState = null;

/** Latest rendered Feed state (avoids re-deriving full store state on menu click). */
export const lastFeedSourceState = () => lastRenderedState;

/** The star, joined to the "All sources" button or the active source chip with ×, in the Feed filter row. */
export function renderFeedSourceButton(state) {
  const isOn = isFavouritesOnly(state);
  return renderFavouritesPair('feed', isOn, renderSourceControl(state, isOn));
}

function renderSourceControl(state, favouritesOnly) {
  lastRenderedState = state;
  scheduleSourceMenuWarm(state);
  const filter = state.feed?.sourceFilter || null;
  if (!filter) {
    const label = favouritesOnly ? 'Favourites' : 'All sources';
    return `<button type="button" class="sf" data-action="open-menu" data-menu="feedSources" aria-haspopup="dialog" aria-expanded="false" aria-label="${label}" title="Sources: ${favouritesOnly ? 'favourites' : 'all'}">${iconSvg('filter', 16)}<span class="sf-lb">${label}</span><span class="sf-chev" aria-hidden="true">${iconSvg('down', 14)}</span></button>`;
  }
  const label = sourceFilterLabel(filter);
  const mark = filter.kind === 'network'
    ? `<span class="sf-ic" aria-hidden="true">${iconSvg('social', 16)}</span>`
    : renderTile(filter);
  return `<span class="sf chip" data-source-filter="${escapeHtml(sourceFilterKey(filter))}">
    <button type="button" class="sf-pick" data-action="open-menu" data-menu="feedSources" aria-haspopup="dialog" aria-expanded="false" title="Source: ${escapeHtml(label)}">${mark}<em class="sf-name">${escapeHtml(label)}</em></button>
    <button type="button" class="sf-clear" data-action="clear-feed-source" aria-label="Show all sources" title="Show all sources (Esc)">${iconSvg('close', 14)}</button>
  </span>`;
}

/** Calm empty line when the chosen source, or the chosen kind in Listen & watch, has no items in the current Feed list. */
export function renderSourceFilterEmpty(state) {
  if (isFavouritesOnly(state)) {
    const words = state.query?.trim();
    if (!state.feed.favourites?.length && !state.items?.some((item) => item.personFavourite && isFeedItem(item))) {
      return renderFavouritesEmpty('feed', 'No favourites yet. Star a source or author to see them here.', { how: 'Open an item and press the star beside its source or author.' });
    }
    return words ? renderFavouritesEmpty('feed', `Nothing from your favourites matches “${escapeHtml(words)}”.`, { isSearch: true })
      : renderFavouritesEmpty('feed', 'Nothing new from your favourites.');
  }
  const filter = state.feed?.sourceFilter;
  const kind = MEDIA_KINDS.find(({ id }) => id === effectiveMediaKind(state));
  if (kind) {
    const words = state.query?.trim();
    const from = filter ? ` from ${escapeHtml(sourceFilterLabel(filter))}` : '';
    return `<div class="empty-state sf-empty"><p>No ${kind.label.toLowerCase()}${from} ${words ? `match “${escapeHtml(words)}”` : 'here yet'}.</p><div class="empty-actions">${words ? '<button type="button" class="empty-link" data-action="clear-search">Clear search</button>' : ''}<button type="button" class="empty-link" data-action="media-kind" data-kind="all">Show all</button>${filter ? '<button type="button" class="empty-link" data-action="clear-feed-source">Show all sources</button>' : ''}</div></div>`;
  }
  if (!filter) return '';
  const name = sourceFilterLabel(filter);
  const list = feedListLabel(state);
  const query = state.query?.trim();
  if (query) {
    return `<div class="empty-state sf-empty"><p>Nothing from ${escapeHtml(name)} in ${escapeHtml(list)} matches “${escapeHtml(query)}”.</p><div class="empty-actions"><button type="button" class="empty-link" data-action="clear-search">Clear search</button><button type="button" class="empty-link" data-action="clear-feed-source">Show all sources</button></div></div>`;
  }
  if (filter.kind === 'network' && filter.id === 'x' && state.server?.x?.enabled) {
    const socialChoice = state.server?.choices?.modules?.find?.(({ id }) => id === 'social');
    const status = xStatusMessage(state.server.x, { socialOn: socialChoice ? socialChoice.on !== false : true });
    if (status) {
      const retry = status.canRetry ? '<button type="button" class="empty-link" data-action="x-retry">Try again</button>' : '';
      const settings = status.showSettings ? '<button type="button" class="empty-link" data-action="open-x">X settings</button>' : '';
      return `<div class="empty-state sf-empty" data-x-status="${escapeHtml(status.kind)}"><p role="status">${escapeHtml(status.text)}</p><div class="empty-actions">${retry}${settings}<button type="button" class="empty-link" data-action="clear-feed-source">Show all sources</button></div></div>`;
    }
  }
  return `<div class="empty-state sf-empty"><p>Nothing from ${escapeHtml(name)} in ${escapeHtml(list)}.</p><div class="empty-actions"><button type="button" class="empty-link" data-action="clear-feed-source">Show all sources</button></div></div>`;
}

/** Empty state for Social when X is enabled and the only connected social network (or filtered to X). */
export function renderXSocialEmpty(state) {
  if (!state || state.query?.trim() || state.section !== 'social' || !state.server?.x?.enabled) return '';
  if (state.feed?.sourceFilter) return '';
  const connected = connectedSocialNetworks(state);
  if (connected.length > 1) return '';
  const socialChoice = state.server?.choices?.modules?.find?.(({ id }) => id === 'social');
  const status = xStatusMessage(state.server.x, { socialOn: socialChoice ? socialChoice.on !== false : true });
  if (!status) return '';
  const retry = status.canRetry ? '<button type="button" class="empty-link" data-action="x-retry">Try again</button>' : '';
  const settings = status.showSettings ? '<button type="button" class="empty-link" data-action="open-x">X settings</button>' : '';
  const actions = `${retry}${settings}`;
  return `<div class="empty-state sf-empty" data-x-status="${escapeHtml(status.kind)}"><p role="status">${escapeHtml(status.text)}</p>${actions ? `<div class="empty-actions">${actions}</div>` : ''}</div>`;
}

const menuCacheByItems = new WeakMap();
let warmTimer = null;
let warmState = null;

function feedPartsOf(state) {
  if (Array.isArray(state?.feedParts) && state.feedParts.length) return state.feedParts;
  return state?.places?.find(({ id }) => id === 'feed')?.parts?.map(({ section }) => section) || [];
}

function cacheKeyOf(state, feedParts, favs, connected) {
  return [
    state?.section || '',
    state?.statusFilter || '',
    feedLookOf(state),
    state?.showsHighlights ? '1' : '0',
    state.section === 'social' ? effectiveSocialNetwork(state) : '',
    effectiveMediaKind(state),
    feedParts.join(','),
    favs.join('\u0001'),
    connected.join(','),
  ].join('|');
}

function xRepostKey(item) {
  if (item.kind !== 'social' || !isGrokX(item)) return '';
  const body = String(item.body || item.title || '').trim();
  const match = /^RT\s+@([a-z0-9_]+):\s*(.+)$/is.exec(body);
  if (match) return `${match[1].toLowerCase()}:${match[2].slice(0, 80).toLowerCase()}`;
  return '';
}

const feedChecksOf = state => state.section === 'feed' && state.statusFilter === 'active' ? state.server?.checks : null;

/**
 * Compute and cache source filter menu counts ONCE per data/list/favourites change.
 * Single linear pass over `state.items` with no sorting and no intermediate array copies.
 */
export function sourceMenuDataFor(state) {
  const items = state?.items;
  if (!Array.isArray(items)) {
    return collectSourceMenuData(state, []);
  }
  const feedParts = state.section === 'feed' ? feedPartsOf(state) : [];
  const favs = Array.isArray(state.feed?.favourites) ? state.feed.favourites : [];
  const showNetworks = (state.section === 'feed' && state.statusFilter !== 'saved') || state.section === 'social';
  const connected = showNetworks ? connectedSocialNetworks(state) : [];
  const key = cacheKeyOf(state, feedParts, favs, connected);
  const isFeedSaved = state.section === 'feed' && state.statusFilter === 'saved';
  const readLater = isFeedSaved ? (state.server?.mail?.readLater || null) : null;
  const edition = isStoriesFeed(state) && !state.query?.trim() && feedLookOf(state) !== 'stories' ? state.feed?.edition : null;
  const checks = feedChecksOf(state);

  let bucket = menuCacheByItems.get(items);
  if (!bucket) {
    bucket = new Map();
    menuCacheByItems.set(items, bucket);
  }
  const hit = bucket.get(key);
  if (hit && hit.readLater === readLater && hit.edition === edition && hit.checks === checks) return hit.data;

  const isHiddenList = state.statusFilter === 'hidden';
  const statusFilter = isHiddenList ? 'active' : state.statusFilter;
  const feedPartsSet = feedParts.length ? new Set(feedParts) : null;
  const isMediaSection = isMediaList(state);
  const mediaKind = effectiveMediaKind(state);
  const socialNetwork = state.section === 'social' ? effectiveSocialNetwork(state) : 'all';
  const editionIds = edition ? new Set([...edition.first, ...edition.rest]) : null;
  const dedupeX = statusFilter === 'active' && feedLookOf(state) !== 'stories';
  const seenX = dedupeX ? new Set() : null;
  const favSet = favouriteSet(favs);

  let total = 0;
  let favouritesCount = 0;
  const networkCounts = new Map();
  const bySource = new Map();
  /** Of each source in Listen & watch: its videos less its episodes. */
  const videoLead = new Map();
  const representedFeeds = new Set();

  const tally = (item) => {
    if (seenX && item.kind === 'social') {
      const rk = xRepostKey(item);
      if (rk) {
        if (seenX.has(rk)) return;
        seenX.add(rk);
      }
    }
    total += 1;
    if (isFromFavourite(item, favSet)) favouritesCount += 1;
    if (showNetworks && item.kind === 'social') {
      const net = socialNetworkOf(item);
      if (net) networkCounts.set(net, (networkCounts.get(net) || 0) + 1);
    }
    if (checks) representedFeeds.add(foldName(item.configuredFeedTitle || item.sourceLabel));
    const name = feedSourceNameOf(item);
    const sKey = foldName(name);
    if (!sKey) return;
    if (isMediaSection) videoLead.set(sKey, (videoLead.get(sKey) || 0) + (itemType(item) === 'video' ? 1 : -1));
    const existing = bySource.get(sKey);
    if (existing) {
      existing.count += 1;
    } else {
      bySource.set(sKey, {
        key: sKey,
        name,
        count: 1,
        initials: sourceInitialsOf(name),
        tile: tileClass(identityName(item) || name),
        round: item.kind === 'social',
        favourite: favSet.has(sKey),
      });
    }
  };

  if (isFeedSaved) {
    const seenIds = readLater?.length ? new Set() : null;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (!item) continue;
      if (seenIds) seenIds.add(item.id);
      if ((item.saved && isFeedItem(item)) || isReadLaterMail(item)) tally(item);
    }
    if (readLater?.length) {
      for (let i = 0; i < readLater.length; i += 1) {
        const mail = readLater[i];
        if (mail && !seenIds.has(mail.id)) tally({ ...mail, saved: true, savedBucket: 'read-later' });
      }
    }
  } else {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (!item || editionIds && !editionIds.has(item.id)) continue;
      if (socialNetwork !== 'all' && socialNetworkOf(item) !== socialNetwork) continue;
      if (item.storyLead && !item.saved && !item.pinned) continue;
      if (isHiddenList ? !item.hiddenBy : item.hiddenBy) continue;
      if (state.section === 'feed') {
        if (feedPartsSet ? !feedPartsSet.has(item.kind) : !isFeedItem(item)) continue;
      } else if (isMediaSection) {
        if (item.kind !== 'podcast' && item.kind !== 'video' || state.isServerMode && !hasPlayable(item) || !matchesMediaKind(item, mediaKind)) continue;
      } else if (item.kind !== state.section) {
        continue;
      }
      if (statusFilter !== 'all' && item.status !== statusFilter) continue;
      tally(item);
    }
  }

  for (const { title, type } of checks || []) {
    const key = foldName(title);
    if (type !== 'feed' || !key || bySource.has(key) || representedFeeds.has(key)) continue;
    bySource.set(key, { key, name: title, count: 0, favourite: favSet.has(key) });
  }

  const networks = connected
    .map((id) => ({ id, label: socialNetworkLabel(id), count: networkCounts.get(id) || 0 }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const sources = [...bySource.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const data = {
    listLabel: feedListLabel(state),
    total,
    favouritesCount,
    networks,
    sources,
    // A source with both stands under the kind of most of its items.
    ...(isMediaSection ? { groups: MEDIA_KINDS.map(({ id, sources: title }) => ({ title, sources: sources.filter(({ key: one }) => (mediaKind === 'all' ? videoLead.get(one) > 0 ? 'video' : 'podcast' : mediaKind) === id) })) } : {}),
  };
  if (bucket.size >= 8) bucket.clear();
  bucket.set(key, { readLater, edition, checks, data });
  return data;
}

/** Pre-compute counts off the render path when data changes so opening the menu is instant even on 9,000+ items. */
function scheduleSourceMenuWarm(state) {
  if (!state?.items?.length || typeof setTimeout !== 'function') return;
  const feedParts = state.section === 'feed' ? feedPartsOf(state) : [];
  const favs = Array.isArray(state.feed?.favourites) ? state.feed.favourites : [];
  const showNetworks = (state.section === 'feed' && state.statusFilter !== 'saved') || state.section === 'social';
  const connected = showNetworks ? connectedSocialNetworks(state) : [];
  const key = cacheKeyOf(state, feedParts, favs, connected);
  const readLater = state.section === 'feed' && state.statusFilter === 'saved' ? (state.server?.mail?.readLater || null) : null;
  const hit = menuCacheByItems.get(state.items)?.get(key);
  const edition = isStoriesFeed(state) && !state.query?.trim() && feedLookOf(state) !== 'stories' ? state.feed?.edition : null;
  const checks = feedChecksOf(state);
  if (hit && hit.readLater === readLater && hit.edition === edition && hit.checks === checks) return;
  warmState = state;
  if (warmTimer) return;
  warmTimer = setTimeout(() => {
    warmTimer = null;
    const target = warmState;
    warmState = null;
    if (target) sourceMenuDataFor(target);
  }, 0);
}

/**
 * Compute counts for the source filter menu from items already in the browser.
 * Pass the unfiltered base items of the active Feed list, or omit to use the per-data-change cache.
 */
export function collectSourceMenuData(state, baseItems) {
  if (baseItems === undefined) return sourceMenuDataFor(state);
  const list = state?.statusFilter === 'active' && feedLookOf(state) !== 'stories'
    ? distinctXPosts(baseItems)
    : baseItems;
  const favSet = favouriteSet(state?.feed?.favourites);
  let favouritesCount = 0;
  const networkCounts = new Map();
  const bySource = new Map();

  for (const item of list) {
    if (isFromFavourite(item, favSet)) favouritesCount += 1;
    const net = socialNetworkOf(item);
    if (net) networkCounts.set(net, (networkCounts.get(net) || 0) + 1);
    const name = feedSourceNameOf(item);
    const key = foldName(name);
    if (!key) continue;
    const existing = bySource.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      bySource.set(key, {
        key,
        name,
        count: 1,
        initials: sourceInitialsOf(name),
        tile: tileClass(identityName(item) || name),
        round: item.kind === 'social',
        favourite: favSet.has(key),
      });
    }
  }

  const showNetworks = (state?.section === 'feed' && state?.statusFilter !== 'saved') || state?.section === 'social';
  const connected = showNetworks ? connectedSocialNetworks(state) : [];
  const networks = connected
    .map((id) => ({ id, label: socialNetworkLabel(id), count: networkCounts.get(id) || 0 }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  const sources = [...bySource.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return {
    listLabel: feedListLabel(state),
    total: list.length,
    favouritesCount,
    networks,
    sources,
  };
}

export function renderSourceMenuBody(data, activeFilter, { search = '', expanded = false, favouritesOnly = false } = {}) {
  const activeKey = sourceFilterKey(activeFilter);
  const q = search.trim().toLowerCase();
  const filtering = Boolean(q);
  const showSearch = data.sources.length > INITIAL_SOURCES;

  const opt = ({ attrs, left, label, count, on = false, fav = false, role = 'menuitemradio' }) =>
    `<button type="button" class="opt${on ? ' on' : ''}" role="${role}" aria-checked="${on}" ${attrs}>${left}<span class="opt-lb">${escapeHtml(label)}</span>${fav ? `<span class="fav" title="Favourite">${iconSvg('starFill', 12)}</span>` : ''}<em>${count}</em>${on ? iconSvg('check', 15) : ''}</button>`;

  const matchedNetworks = filtering
    ? data.networks.filter(({ label }) => label.toLowerCase().includes(q))
    : data.networks;
  const matchedSources = filtering
    ? data.sources.filter(({ name }) => name.toLowerCase().includes(q))
    : data.sources;
  const groups = (data.groups || [{ title: `Sources in ${data.listLabel}`, sources: data.sources }])
    .map(({ title, sources }) => ({ title, sources: sources.filter((source) => matchedSources.includes(source)) })).filter(({ sources }) => sources.length);
  const shownOf = (sources) => (filtering || expanded ? sources : sources.slice(0, INITIAL_SOURCES));
  const hasMore = groups.some(({ sources }) => shownOf(sources).length < sources.length);

  const topOptions = filtering ? '' : `
    ${opt({ attrs: 'data-sf-kind="all"', left: `<span class="oi">${iconSvg('filter', 16)}</span>`, label: 'All sources', count: data.total, on: !activeKey && !favouritesOnly })}
    ${opt({ attrs: 'data-sf-kind="favourites"', left: `<span class="oi">${iconSvg('starFill', 15)}</span>`, label: 'Favourites', count: data.favouritesCount, on: favouritesOnly, role: 'menuitemcheckbox' })}
  `;
  const networksBlock = matchedNetworks.length ? `
    <h4>Networks</h4>
    ${matchedNetworks.map(({ id, label, count }) => opt({
      attrs: `data-sf-kind="network" data-sf-id="${escapeHtml(id)}" data-sf-label="${escapeHtml(label)}"`,
      left: `<span class="oi">${iconSvg('social', 16)}</span>`,
      label,
      count,
      on: activeKey === `net:${id}`,
    })).join('')}
  ` : '';
  const sourcesBlock = matchedSources.length ? `
    ${groups.map(({ title, sources }) => `<h4>${escapeHtml(title)}</h4>
    ${shownOf(sources).map((source) => opt({
      attrs: `data-sf-kind="source" data-sf-key="${escapeHtml(source.key)}"`,
      left: renderTile(source),
      label: source.name,
      count: source.count,
      on: activeKey === `src:${source.key}`,
      fav: source.favourite,
    })).join('')}`).join('')}
    ${hasMore ? `<button type="button" class="opt mo" data-sf-more>Show all ${matchedSources.length} sources</button>` : ''}
  ` : (filtering ? `<p class="sf-none">No sources match “${escapeHtml(search.trim())}”.</p>` : '');

  return { showSearch, listHtml: `${topOptions}${networksBlock}${sourcesBlock}` };
}

let activePopover = null;

export function closeSourceFilterMenu(giveFocusBack = true) {
  if (!activePopover) return false;
  const { anchor, host, stop } = activePopover;
  activePopover = null;
  stop.abort();
  host.remove();
  if (anchor.isConnected) {
    anchor.setAttribute('aria-expanded', 'false');
    anchor.classList.remove('on');
    if (giveFocusBack) anchor.focus({ preventScroll: true });
  }
  return true;
}

function placeBelow(host, anchor, anchorRect = null) {
  const gap = 6;
  const edge = 10;
  const rect = anchorRect || anchor.getBoundingClientRect();
  const width = Math.min(300, window.innerWidth - edge * 2);
  const left = Math.max(edge, Math.min(rect.left, window.innerWidth - width - edge));
  const roomBelow = window.innerHeight - rect.bottom - gap - edge;
  const top = roomBelow >= 180 ? rect.bottom + gap : Math.max(edge, rect.top - gap - Math.min(420, window.innerHeight - edge * 2));
  host.style.left = `${left}px`;
  host.style.top = `${top}px`;
}

/** Open the "All sources" popover anchored under the source filter button. */
export function openSourceFilterMenu({ store, state, anchor, baseItems }) {
  const isSame = activePopover?.anchor === anchor;
  closeMenu(false);
  closeSourceFilterMenu(false);
  if (isSame) return;

  // Read anchor geometry BEFORE mutating DOM so opening causes zero forced synchronous reflow.
  const anchorRect = anchor.getBoundingClientRect();
  const current = state || lastRenderedState || store.getState();
  const activeFilter = current.feed?.sourceFilter || null;
  const favouritesOnly = isFavouritesOnly(current);
  const data = baseItems ? collectSourceMenuData(current, baseItems) : sourceMenuDataFor(current);
  const byKey = new Map(data.sources.map((source) => [source.key, source]));
  let search = '';
  let expanded = false;

  const host = document.createElement('div');
  host.className = 'design-popover sf-popover';
  host.setAttribute('data-part', 'feed-sources');
  host.setAttribute('role', 'dialog');
  host.setAttribute('aria-label', 'Filter by source');

  const { showSearch, listHtml } = renderSourceMenuBody(data, activeFilter, { search, expanded, favouritesOnly });
  const inner = `<div class="pop sm1" data-sf-menu>
    ${showSearch ? `<div class="fld sm sf-find">${iconSvg('search', 15)}${withMic(`<input id="feed-source-find" type="search" placeholder="Find a source" aria-label="Find a source" autocomplete="off">`, { ai: false })}</div>` : ''}
    <div class="sf-options" role="menu" aria-label="Sources">${listHtml}</div>
  </div>`;
  host.innerHTML = designSurface(current, inner, 'route-design-sources');
  placeBelow(host, anchor, anchorRect);
  document.body.append(host);
  anchor.setAttribute('aria-expanded', 'true');
  anchor.classList.add('on');

  const stop = new AbortController();
  const { signal } = stop;
  activePopover = { anchor, host, stop };

  const optionsWrap = host.querySelector('.sf-options');
  const input = host.querySelector('#feed-source-find');

  const redraw = () => {
    const next = renderSourceMenuBody(data, activeFilter, { search, expanded, favouritesOnly });
    optionsWrap.innerHTML = next.listHtml;
    placeBelow(host, anchor);
  };

  if (input) {
    input.addEventListener('input', () => {
      search = input.value;
      redraw();
    }, { signal });
  }

  host.addEventListener('click', (event) => {
    const more = event.target.closest('[data-sf-more]');
    if (more) {
      expanded = true;
      redraw();
      optionsWrap.querySelector('button')?.focus({ preventScroll: true });
      return;
    }
    const button = event.target.closest('button[data-sf-kind]');
    if (!button) return;
    const kind = button.dataset.sfKind;
    closeSourceFilterMenu(false);
    if (kind === 'all') store.showWholeFeed();
    else if (kind === 'favourites') store.setFeedFavouritesOnly(!favouritesOnly);
    else if (kind === 'network') store.setFeedSource({ kind: 'network', id: button.dataset.sfId, label: button.dataset.sfLabel });
    else if (kind === 'source') {
      const source = byKey.get(button.dataset.sfKey);
      if (source) {
        store.setFeedSource({ kind: 'source', key: source.key, name: source.name, initials: source.initials, tile: source.tile, round: source.round });
      }
    }
    requestAnimationFrame(() => document.querySelector('[data-menu="feedSources"]')?.focus({ preventScroll: true }));
  }, { signal });

  host.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSourceFilterMenu(true);
      return;
    }
    const inInput = event.target === input;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const buttons = [...optionsWrap.querySelectorAll('button')];
      if (!buttons.length) return;
      event.preventDefault();
      event.stopPropagation();
      if (inInput) {
        (event.key === 'ArrowDown' ? buttons[0] : buttons.at(-1))?.focus({ preventScroll: true });
        return;
      }
      const at = buttons.indexOf(document.activeElement);
      const next = event.key === 'ArrowDown' ? at + 1 : at - 1;
      if (next < 0 && input) input.focus({ preventScroll: true });
      else buttons.at(((next % buttons.length) + buttons.length) % buttons.length)?.focus({ preventScroll: true });
    }
  }, { signal });

  document.addEventListener('pointerdown', (event) => {
    // The window of dictation belongs to the field here.
    if (!host.contains(event.target) && !anchor.contains(event.target) && !event.target.closest?.('.dictation')) closeSourceFilterMenu(false);
  }, { capture: true, signal });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeSourceFilterMenu(true);
  }, { capture: true, signal });
  window.addEventListener('resize', () => closeSourceFilterMenu(false), { signal });

  if (input) input.focus({ preventScroll: true });
  else (optionsWrap.querySelector('[aria-checked="true"]') || optionsWrap.querySelector('button'))?.focus({ preventScroll: true });
}
