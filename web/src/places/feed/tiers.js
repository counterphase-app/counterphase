/**
 * Feed tiers, favourites matching, source-run folding / busy-source throttling, and "More" grouping.
 * Matches the shipped Mac app (FeedRanking.swift, FeedCalmness.swift): pure and deterministic.
 */
import { hasPicture } from '../../reader/pictures.js';

export const FEED_GROUPINGS = Object.freeze([
  { id: 'latest', title: 'Newest first', menuLabel: 'Newest first', help: 'Show all sources together in date order' },
  { id: 'source', title: 'Source', menuLabel: 'By source', help: 'One group per feed or channel' },
  { id: 'topic', title: 'Topic', menuLabel: 'By topic', help: 'By the feed’s label, or the trending topic an item belongs to' },
  { id: 'type', title: 'Type', menuLabel: 'By type', help: 'By what you do with it: to read, to watch, to listen, posts' },
]);

const VALID_GROUPINGS = new Set(FEED_GROUPINGS.map(({ id }) => id));
export const validGrouping = (value) => (VALID_GROUPINGS.has(value) ? value : 'latest');

/** Items shown in Favourites and For you before "Show N more": Calm 3, Balanced 5, Show more 10. */
const TIER_CAPS = { calm: 3, balanced: 5, more: 10 };
/** Items from one source shown in a tier before folding into "N more from {source}": Calm 1, Balanced 2, Show more 4. */
const SOURCE_CAPS = { calm: 1, balanced: 2, more: 4 };

export const tierCapOf = (density = 'balanced') => TIER_CAPS[density] ?? TIER_CAPS.balanced;
export const sourceCapOf = (density = 'balanced') => SOURCE_CAPS[density] ?? SOURCE_CAPS.balanced;

export const foldName = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

export function normalizeFavourites(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const name = raw.trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

export const favouriteSet = (list) => new Set(normalizeFavourites(list).map(foldName));

const GENERIC_SOCIAL_SOURCES = new Set(['x', 'twitter', 'bluesky', 'mastodon', 'social', 'grok']);

/** Normalised `@handle` for a social post author (X, Bluesky, Mastodon), or `''`. */
export function socialAuthorHandle(item) {
  const raw = String(item?.extra?.xHandle || item?.authorHandle || item?.extra?.handle || '').trim();
  if (!raw) return '';
  return raw.startsWith('@') ? raw : `@${raw}`;
}

/** Clean author display name for a social post (strips trailing ` (@handle)` suffix). */
export function socialAuthorName(item) {
  const raw = String(item?.author || '').trim().replace(/\s+\(@[^)\s]+\)$/i, '').trim();
  if (raw && !GENERIC_SOCIAL_SOURCES.has(foldName(raw))) return raw;
  const handle = socialAuthorHandle(item);
  if (handle) return handle;
  const src = String(item?.sourceLabel || '').trim();
  return src && !GENERIC_SOCIAL_SOURCES.has(foldName(src)) ? src : '';
}

/** All folded keys that match a social post's author (display name, full author string, `@handle`, bare handle). */
export function socialAuthorKeys(item) {
  const keys = new Set();
  const add = (value) => {
    const folded = foldName(value);
    if (folded && !GENERIC_SOCIAL_SOURCES.has(folded)) keys.add(folded);
  };
  add(item?.author);
  add(socialAuthorName(item));
  const handle = socialAuthorHandle(item);
  if (handle) {
    add(handle);
    add(handle.slice(1));
  }
  return keys;
}

/** The display name of an item's source (matches Mac's SocialItem.sourceName). */
export const sourceNameOf = (item) => (item?.sourceLabel || item?.author || '').trim();

/** What starring an item adds to Favourites: for social posts, always the author rather than the network ("X", "Bluesky", "Mastodon"). */
export function favouriteTargetOf(item) {
  if (item?.kind === 'social') return socialAuthorName(item) || socialAuthorHandle(item) || sourceNameOf(item);
  return sourceNameOf(item);
}

/** The exact stored favourite entry matching an item (so toggling off removes the right entry). */
export function matchingFavouriteOf(item, list) {
  if (!item || !Array.isArray(list) || !list.length) return '';
  const keys = item.kind === 'social' ? socialAuthorKeys(item) : new Set([foldName(sourceNameOf(item))].filter(Boolean));
  if (item.kind === 'social') {
    const src = foldName(sourceNameOf(item));
    if (src && !GENERIC_SOCIAL_SOURCES.has(src)) keys.add(src);
  }
  if (!keys.size) return '';
  return list.find((entry) => keys.has(foldName(entry))) || '';
}

/** The author name when distinct from the source name. */
export function distinctAuthorOf(item) {
  const author = (item?.author || '').trim();
  const source = sourceNameOf(item);
  return author && foldName(author) !== foldName(source) ? author : '';
}

export function isFavouriteSource(item, favs) {
  const set = favs instanceof Set ? favs : favouriteSet(favs);
  const name = foldName(sourceNameOf(item));
  return Boolean(name) && set.has(name);
}

export function isFavouriteAuthor(item, favs) {
  const set = favs instanceof Set ? favs : favouriteSet(favs);
  if (!set.size) return false;
  const name = foldName(item?.author);
  if (name && set.has(name)) return true;
  if (item?.kind === 'social') {
    for (const key of socialAuthorKeys(item)) if (set.has(key)) return true;
  }
  return false;
}

export function isFavouriteItem(item, favs) {
  if (!item || item.lowered) return false;
  if (item.personFavourite) return true;
  const set = favs instanceof Set ? favs : favouriteSet(favs);
  if (!set.size) return false;
  return isFavouriteSource(item, set) || isFavouriteAuthor(item, set);
}

/** Mac FeedRanking.listReason: "Favourite writer" only when the author is starred and the source itself is not. */
export function favouriteReason(item, favs) {
  const set = favs instanceof Set ? favs : favouriteSet(favs);
  if (!set.size || isFavouriteSource(item, set)) return '';
  return isFavouriteAuthor(item, set) && distinctAuthorOf(item) ? 'Favourite writer' : '';
}

/**
 * Interleave favourite items round-robin across favourite sources so each source's best post
 * surfaces before any prolific channel takes a second slot (matches Mac FeedRanking.favouritesOrder).
 */
export function orderFavourites(items) {
  if (items.length <= 1) return items;
  const queues = [];
  const bySource = new Map();
  for (const item of items) {
    const key = foldName(sourceNameOf(item)) || item.id;
    let queue = bySource.get(key);
    if (!queue) {
      queue = [];
      bySource.set(key, queue);
      queues.push(queue);
    }
    queue.push(item);
  }
  const out = [];
  for (let round = 0; out.length < items.length; round += 1) {
    for (const queue of queues) {
      if (round < queue.length) out.push(queue[round]);
    }
  }
  return out;
}

/**
 * Apply per-source busy throttling (1/2/4 by calmness), consecutive source-run folding ("N more from {source}"),
 * and tier cap (3/5/10 by calmness) to a Feed tier (Favourites or For you).
 *
 * Returns `{ entries, hidden, totalShown }` where `entries` mixes `{ kind: 'item', item }`
 * and `{ kind: 'run', key, source, items, open }`.
 */
export function foldTierRuns(items, {
  sectionKey = 'forYou',
  density = 'balanced',
  expandedRuns = [],
  selectedId = null,
  cap = tierCapOf(density),
  isWhole = false,
  fold = true,
} = {}) {
  if (!items.length) return { entries: [], hidden: 0, shownCount: 0 };
  if (!fold || isWhole) {
    return {
      entries: items.map((item) => ({ kind: 'item', item })),
      hidden: 0,
      shownCount: items.length,
    };
  }

  const expanded = expandedRuns instanceof Set ? expandedRuns : new Set(expandedRuns || []);
  const sourceCap = sourceCapOf(density);

  // Group items by source while preserving tier order.
  const bySource = new Map();
  for (const item of items) {
    const key = `run:${sectionKey}:${foldName(sourceNameOf(item)) || item.id}`;
    const bucket = bySource.get(key);
    if (bucket) bucket.push(item);
    else bySource.set(key, [item]);
  }

  // Build entries: keep up to `sourceCap` items per source, folding extra items into a run row
  // placed right after that source's last shown item.
  const allEntries = [];
  const shownByKey = new Map();
  for (const item of items) {
    const key = `run:${sectionKey}:${foldName(sourceNameOf(item)) || item.id}`;
    const bucket = bySource.get(key);
    if (bucket.length <= sourceCap) {
      allEntries.push({ kind: 'item', item });
      continue;
    }
    const count = shownByKey.get(key) || 0;
    if (count >= sourceCap) continue;
    shownByKey.set(key, count + 1);
    allEntries.push({ kind: 'item', item });
    if (count + 1 === sourceCap) {
      const rest = bucket.slice(sourceCap);
      const hasSelected = selectedId && rest.some(({ id }) => id === selectedId);
      allEntries.push({
        kind: 'run',
        key,
        source: sourceNameOf(item) || 'this source',
        items: rest,
        open: Boolean(hasSelected || expanded.has(key)),
      });
    }
  }

  // Apply tier cap (3/5/10), ensuring the selected item is never hidden behind "Show N more".
  const selectedEntryIndex = selectedId
    ? allEntries.findIndex((entry) => (entry.kind === 'item' ? entry.item.id === selectedId : entry.items.some(({ id }) => id === selectedId)))
    : -1;
  let effectiveCap = Number.isFinite(cap) ? cap : Infinity;
  if (selectedEntryIndex >= 0 && Number.isFinite(effectiveCap)) {
    const itemsThroughSelected = allEntries.slice(0, selectedEntryIndex + 1).filter((entry) => entry.kind === 'item').length;
    effectiveCap = Math.max(effectiveCap, itemsThroughSelected);
  }

  let drawn = 0;
  let cut = allEntries.length;
  for (let i = 0; i < allEntries.length; i += 1) {
    if (allEntries[i].kind === 'item') {
      if (drawn === effectiveCap) {
        cut = i;
        break;
      }
      drawn += 1;
    }
  }

  const hidden = allEntries.slice(cut).reduce((sum, entry) => sum + (entry.kind === 'item' ? 1 : entry.items.length), 0);
  // Never show "Show 1 more" when a single item takes the same space as the button.
  const keep = hidden <= 1 ? allEntries : allEntries.slice(0, cut);
  return {
    entries: keep,
    hidden: hidden <= 1 ? 0 : hidden,
    shownCount: keep.reduce((sum, entry) => sum + (entry.kind === 'item' ? 1 : entry.open ? entry.items.length : 0), 0),
  };
}

const TYPE_META = {
  reading: { key: 'type:reading', label: 'Read', icon: 'reading', tone: 'world' },
  video: { key: 'type:video', label: 'Watch', icon: 'video', tone: 'coral' },
  podcast: { key: 'type:podcast', label: 'Listen', icon: 'podcast', tone: 'amber' },
  social: { key: 'type:social', label: 'Social', icon: 'social', tone: 'blue' },
};

const TONE_CYCLE = ['world', 'amber', 'voice', 'blue', 'green', 'teal', 'coral'];

function toneForName(name) {
  const s = foldName(name);
  let hash = 2166136261;
  for (let i = 0; i < s.length; i += 1) hash = Math.imul(hash ^ s.charCodeAt(i), 16777619);
  return TONE_CYCLE[Math.abs(hash) % TONE_CYCLE.length];
}

function topicOf(item, topicById, interestMatchesById) {
  const direct = (item.topic || item.label || '').trim();
  if (direct) return direct;
  const trending = topicById.get(item.id);
  if (trending) return trending;
  const matched = interestMatchesById?.get(item.id)?.matchedInterests?.[0];
  if (matched) return matched;
  const chip = (item.chips || []).find((c) => c?.label && !/^(new|read|watch|listen|social|saved)$/i.test(c.label.trim()));
  if (chip) return chip.label.trim();
  return '';
}

function groupMeta(item, grouping, topicById, interestMatchesById) {
  if (grouping === 'type') {
    return TYPE_META[item.kind] || { key: 'type:*other', label: 'Other', icon: 'feed', tone: 'grey' };
  }
  if (grouping === 'topic') {
    const label = topicOf(item, topicById, interestMatchesById);
    if (label) return { key: `topic:${foldName(label)}`, label, icon: 'trend', tone: toneForName(label) };
    return { key: 'topic:*other', label: 'Other', icon: 'feed', tone: 'grey' };
  }
  const source = sourceNameOf(item) || 'Other sources';
  return { key: `source:${foldName(source)}`, label: source, icon: 'source', tone: item.avatarTone || toneForName(source) };
}

/** Up to 3 preview thumbnails: item pictures first; for multi-source groups, source avatars fill remaining slots. */
function thumbsFor(items, isSourceGroup) {
  const out = [];
  const seenIds = new Set();
  for (const item of items) {
    if (out.length >= 3) break;
    if ((hasPicture(item) || item.image || item.picture) && !seenIds.has(item.id)) {
      seenIds.add(item.id);
      out.push({ kind: 'picture', item });
    }
  }
  if (isSourceGroup || out.length >= 3) return out;
  const seenSources = new Set();
  for (const item of items) {
    if (out.length >= 3) break;
    const sourceKey = foldName(sourceNameOf(item));
    if (!sourceKey || seenSources.has(sourceKey) || seenIds.has(item.id)) continue;
    seenSources.add(sourceKey);
    out.push({ kind: 'source', item });
  }
  return out;
}

const publishedTime = (item) => Number(item?.publishedAt || 0);

/**
 * Group "More" items by Source, Topic, or Type.
 * Each group carries source icon / symbol, unread count, newest headline, 3-thumbnail strip, and open state.
 */
export function groupMoreItems(items, {
  grouping = 'source',
  trending = [],
  interestMatchesById = null,
  openGroups = [],
} = {}) {
  if (!items.length) return [];
  const mode = validGrouping(grouping);
  const openSet = openGroups instanceof Set ? openGroups : new Set(openGroups || []);
  const topicById = new Map();
  for (const topic of trending || []) {
    for (const id of topic?.ids || []) {
      if (!topicById.has(id)) topicById.set(id, topic.label);
    }
  }

  const buckets = new Map();
  for (const item of items) {
    const meta = groupMeta(item, mode, topicById, interestMatchesById);
    const existing = buckets.get(meta.key);
    if (existing) existing.items.push(item);
    else buckets.set(meta.key, { ...meta, items: [item] });
  }

  const groups = [...buckets.values()].map((bucket) => {
    const sorted = [...bucket.items].sort((a, b) => publishedTime(b) - publishedTime(a) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    const newestItem = sorted[0];
    const newCount = sorted.filter((item) => !item.read && item.status === 'active').length;
    const allLowered = sorted.every((item) => Boolean(item.lowered));
    return {
      key: bucket.key,
      label: bucket.label,
      icon: bucket.icon,
      iconItem: newestItem,
      tone: bucket.tone,
      items: sorted,
      newCount,
      newest: newestItem?.title || '',
      newestAt: publishedTime(newestItem),
      allLowered,
      thumbs: thumbsFor(sorted, mode === 'source' && bucket.key.startsWith('source:')),
      open: openSet.has(bucket.key),
    };
  });

  return groups.sort((a, b) => {
    const aOther = a.key.endsWith(':*other') ? 1 : 0;
    const bOther = b.key.endsWith(':*other') ? 1 : 0;
    if (aOther !== bOther) return aOther - bOther;
    if (a.allLowered !== b.allLowered) return a.allLowered ? 1 : -1;
    if (b.newestAt !== a.newestAt) return b.newestAt - a.newestAt;
    return a.label.localeCompare(b.label);
  });
}
