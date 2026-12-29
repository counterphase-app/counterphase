import { newestFirst, priorityOrder, storyOrder } from '../places/feed/stories.js';
import { feedLookOf } from '../places/feed/flow/state.js';
import { isCatchUp } from '../places/feed/catchUpOpen.js';
import { catchUpLayout, catchUpRows } from '../places/feed/catchUpRound.js';
import { isGrokX } from './xPost.js';
import { allowsManualSummary } from './socialSummary.js';
import { sectionTone } from '../frame/sections.js';
import { missedShownIds } from '../places/brief/missed.js';
import { briefItemsInOrder, isAddedToday, isOnShortPage, pinnedItems } from '../places/brief/page.js';
import { visibleMail } from '../places/mail/list.js';
import { arrange, editionItem, isStoriesFeed, isChosenForYou, isChosenIn, isFeedItem, isFeedSection, standsForEvent } from '../places/feed/edition.js';
import { effectiveSocialNetwork, socialNetworkOf } from '../places/feed/socialNetworks.js';
import { effectiveMediaKind, matchesMediaKind } from '../places/feed/mediaKinds.js';
import { isFavouritesOnly, isFeedSourceFilterList, isFromFavourite, matchesSourceFilter } from '../places/feed/sourceFilter.js';
import { favouriteSet, groupMoreItems, isFavouriteItem, orderFavourites, validGrouping } from '../places/feed/tiers.js';
import { filterSavedItems } from '../places/saved/filters.js';
import { inProgressItems } from '../places/saved/inProgress.js';
import { hasPlayable } from './itemType.js';
import { isReadLaterMail, readLaterGroup } from '../places/saved/readLater.js';
import { libraryVisibleItems } from '../places/library/selectors.js';
import { computeInterestMatches } from '../state/interests.js';

/** Mail has summaries of its own, see places/mail/voice.js. */
export const SUMMARISED_KINDS = ['reading', 'podcast', 'video', 'social'];

export const MIN_SUMMARY_CHARS = 80;

/** Public items with enough text to summarise. The server checks this again. */
export function canBeSummarised(item) {
  return !isGrokX(item) && allowsManualSummary(item) && SUMMARISED_KINDS.includes(item.kind) && item.body.replace(/https?:\/\/\S+/gi, '').trim().length >= MIN_SUMMARY_CHARS;
}

export const isSavedList = (state) =>
  !state.isServerMode && state.section === 'saved' && !state.showsInProgress && !state.showsHighlights && !state.showsJournal;

/** The active list, in keyboard navigation order. */
export function computeVisibleItems(state, interestMatchesById = null) {
  if (state.isServerMode && state.section === 'saved') return libraryVisibleItems(state);
  const candidates = computeListCandidates(state, interestMatchesById);
  return isSavedList(state) ? savedItemsInOrder(candidates, state.savedFilters) : candidates;
}

export function savedItemsInOrder(candidates, filters) {
  return groupVisibleItems('saved', 'all', filterSavedItems(candidates, filters), null, null, filters?.sort)
    .flatMap(({ items }) => items);
}

export function computeListCandidates(state, interestMatchesById = null) {
  if (state.section === 'mail' && state.mail?.isOn) return visibleMail(state);
  if (isCatchUp(state)) return catchUpRows(catchUpLayout(state));
  const q = state.query.trim().toLowerCase();
  const bodyMatches = q && state.bodyMatches?.query === q ? state.bodyMatches.ids : null;
  // What a rule hides is only in its own list, and in a search.
  const isHiddenList = state.statusFilter === 'hidden';
  const statusFilter = isHiddenList ? 'active' : state.statusFilter;
  if (state.section === 'today' && state.pinsOpen && statusFilter === 'active' && !q) return pinnedItems(state);
  if (isOnShortPage(state)) return briefItemsInOrder({ ...state, interestMatchesById });
  if (state.section === 'saved' && state.showsInProgress) {
    const started = inProgressItems(state.items);
    return q ? started.filter((item) => matchesQuery(item, q, bodyMatches)) : started;
  }

  const highlighted = new Set(state.showsHighlights ? [...state.highlights.map(({ item }) => item), ...state.items.filter(({ kind, userNote }) => kind !== 'note' && userNote).map(({ id }) => id)] : []);
  const missedIds = state.section === 'today' && statusFilter === 'active' && !q
    ? missedShownIds(state).itemIds
    : null;
  const socialNet = state.section === 'social' ? effectiveSocialNetwork(state) : 'all';
  const mediaKind = effectiveMediaKind(state);
  const sourceFilter = isFeedSourceFilterList(state) ? state.feed?.sourceFilter || null : null;
  const onlyFavs = isFavouritesOnly(state) ? favouriteSet(state.feed?.favourites) : null;
  // The person can keep a reference to a message outside the inbox.
  // Prefer current feed rules if that message later returns to the inbox.
  let candidates = state.items;
  const isFeedSaved = state.section === 'feed' && statusFilter === 'saved';
  if ((state.section === 'saved' || isFeedSaved) && state.server?.mail?.readLater?.length) {
    const byId = new Map(state.items.map((item) => [item.id, item]));
    for (const mail of state.server.mail.readLater) {
      const current = byId.get(mail.id);
      byId.set(mail.id, current ? { ...current, saved: true, savedBucket: 'read-later' } : mail);
    }
    candidates = [...byId.values()];
  }
  let list = candidates.filter((item) => {
    if (!q && item.storyLead && !item.saved && !item.pinned && statusFilter !== 'saved') return false;
    if (missedIds?.has(item.id)) return false;
    if ((state.section === 'saved' || isFeedSaved) && state.showsHighlights) return highlighted.has(item.id);
    if (onlyFavs && !isFromFavourite(item, onlyFavs)) return false;
    if (sourceFilter && !matchesSourceFilter(item, sourceFilter)) return false;
    if (isFeedSaved) {
      return ((item.saved && isFeedItem(item)) || isReadLaterMail(item)) && (!q || matchesQuery(item, q, bodyMatches));
    }
    if (isHiddenList ? !item.hiddenBy : item.hiddenBy && !q) return false;
    if (state.section === 'saved') {
      if (!item.saved) return false;
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
    } else if (state.section !== 'today') {
      // Listen & watch is one list: episodes and videos together, whichever address opened it.
      const media = ['podcast', 'video'];
      if (state.section === 'feed' ? !state.feedParts?.includes(item.kind)
        : media.includes(state.section) ? !media.includes(item.kind) || state.isServerMode && !hasPlayable(item) : item.kind !== state.section) return false;
      if (socialNet !== 'all' && socialNetworkOf(item) !== socialNet) return false;
      if (!matchesMediaKind(item, mediaKind)) return false;
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
    } else {
      // Today section filters by statusFilter
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
    }

    if (!q) return true;
    return matchesQuery(item, q, bodyMatches);
  });

  if (isStoriesFeed(state)) {
    const look = feedLookOf(state);
    const edition = state.feed?.edition;
    if (look !== 'stories' && !q && edition) {
      const known = new Set([...edition.first, ...edition.rest]);
      const filtered = list.filter(item => known.has(item.id)).map(item => editionItem(item, state.feed));
      if (filtered.length || !list.length) list = filtered;
    }
    if (state.feed?.topic) list = list.filter(({ id }) => state.feed.topic.ids.includes(id));
    return list.sort(look === 'priority' ? priorityOrder : look === 'stories' ? storyOrder : newestFirst);
  }

  const activeInterests = Array.isArray(state.interests) ? state.interests : [];
  const applyInterestOrder = state.section === 'today' && activeInterests.length > 0;
  const matches = applyInterestOrder
    ? interestMatchesById || computeInterestMatches(state.items, activeInterests)
    : null;

  // A calendar is read in the order of its days.
  if (state.section === 'event') return list.sort((a, b) => (a.extra?.startsAt ?? 0) - (b.extra?.startsAt ?? 0) || a.sortOrder - b.sortOrder);

  // Sort: pinned first (in sortOrder), then added to today's Brief, then lifted priority (in sortOrder),
  // then in Today matched normal items (by deterministic match score), then remaining sortOrder.
  list = [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.pinned && b.pinned) {
      return a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.id.localeCompare(b.id);
    }
    const addA = isAddedToday(a);
    const addB = isAddedToday(b);
    if (addA !== addB) return addA ? -1 : 1;
    if (addA && addB) {
      return a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.id.localeCompare(b.id);
    }
    if (a.priority !== b.priority) return a.priority === 'lifted' ? -1 : 1;
    if (a.priority === 'lifted' && b.priority === 'lifted') {
      return a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.id.localeCompare(b.id);
    }
    if (applyInterestOrder && matches) {
      const ma = matches.get(a.id) || null;
      const mb = matches.get(b.id) || null;
      if (Boolean(ma) !== Boolean(mb)) return ma ? -1 : 1;
      if (ma && mb) {
        if (ma.score !== mb.score) return mb.score - ma.score;
        if (ma.matchedInterests.length !== mb.matchedInterests.length) {
          return mb.matchedInterests.length - ma.matchedInterests.length;
        }
        if (ma.firstInterestIndex !== mb.firstInterestIndex) {
          return ma.firstInterestIndex - mb.firstInterestIndex;
        }
      }
    }
    return a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.id.localeCompare(b.id);
  });

  if (standsForEvent(state)) {
    const { edition, topic } = state.feed;
    const frozen = list.map((item) => editionItem(item, state.feed));
    return topic ? frozen.filter(({ id }) => topic.ids.includes(id)) : arrange(frozen, edition, state.feed.inHand);
  }
  return list;
}

const FIRST_PARTS = { mail: 'Needs you', feed: 'For you', reading: 'For you', video: 'For you', podcast: 'For you', social: 'For you' };

function groupByDay(items, now = new Date()) {
  const dayOf = (at) => new Date(at).setHours(0, 0, 0, 0);
  const today = dayOf(now);
  const days = new Map();
  for (const item of items) {
    // Something that started earlier and still goes on belongs to today.
    const day = Math.max(today, dayOf(item.extra?.startsAt ?? now));
    days.set(day, [...(days.get(day) || []), item]);
  }
  const name = (day) => {
    const date = new Date(day).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    const ahead = Math.round((day - today) / 86_400_000);
    return ahead === 0 ? `Today, ${date}` : ahead === 1 ? `Tomorrow, ${date}` : date;
  };
  return [...days].map(([day, group]) => ({ id: `day-${day}`, title: name(day), tone: 'today', items: group }));
}

/**
 * Group visible items into Counterphase Today / Saved / Source groups for display.
 * Guarantees strict deduplication: every visible item appears in at most one group.
 */
export function groupVisibleItems(section, statusFilter, visibleItems, interestMatchesById = null, feed = null, savedSort = 'newest') {
  if (visibleItems.length === 0) return [];

  if (section === 'today' && statusFilter === 'active') {
    const seen = new Set();
    const pinned = [];
    const matters = [];
    const interests = [];
    const queue = [];

    for (const item of visibleItems) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      if (item.pinned || isAddedToday(item)) {
        pinned.push(item);
      } else if (item.priority === 'lifted') {
        matters.push(item);
      } else if (interestMatchesById && interestMatchesById.has(item.id)) {
        interests.push(item);
      } else {
        queue.push(item);
      }
    }

    const groups = [];
    if (pinned.length) groups.push({ id: 'pinned', title: 'Pinned', tone: 'voice', items: pinned });
    if (matters.length) groups.push({ id: 'matters', title: 'Matters now', tone: 'mail', items: matters });
    if (interests.length) {
      groups.push({ id: 'interests', title: 'For your interests', tone: 'today', items: interests });
    }
    if (queue.length) groups.push({ id: 'queue', title: 'In your day', tone: 'today', items: queue });
    return groups;
  }

  if (section === 'saved') {
    const readLater = readLaterGroup(visibleItems);
    if (readLater && savedSort === 'oldest') readLater.items.reverse();
    const readLaterIds = new Set(readLater?.items.map(({ id }) => id));
    const rest = readLaterIds.size ? visibleItems.filter(({ id }) => !readLaterIds.has(id)) : visibleItems;
    const topPicks = rest.filter((i) => (i.savedBucket || 'top-picks') === 'top-picks');
    const comingUp = rest.filter((i) => i.savedBucket === 'coming-up');
    const someday = rest.filter((i) => i.savedBucket === 'someday');
    const groups = [];
    if (readLater) groups.push(readLater);
    if (topPicks.length) groups.push({ id: 'top-picks', title: 'Top picks', tone: 'voice', items: topPicks });
    if (comingUp.length) groups.push({ id: 'coming-up', title: 'Coming up', tone: 'today', items: comingUp });
    if (someday.length) groups.push({ id: 'someday', title: 'Someday', tone: 'grey', items: someday });
    return groups;
  }

  if (section === 'event' && statusFilter === 'active') return groupByDay(visibleItems);

  // What was chosen for this person goes first, then the rest as it came in.
  if (statusFilter === 'active' && FIRST_PARTS[section]) {
    if (isFeedSection(section)) {
      if (feed?.topic) return [{ id: 'topic', title: 'Stories', tone: 'voice', items: visibleItems }];
      const favs = favouriteSet(feed?.favourites);
      const isFav = (item) => isFavouriteItem(item, favs);
      const favourites = orderFavourites(visibleItems.filter(isFav));
      const favIds = new Set(favourites.map(({ id }) => id));
      const nonFavs = favIds.size ? visibleItems.filter(({ id }) => !favIds.has(id)) : visibleItems;
      const isFirst = feed?.edition
        ? isChosenIn(feed.edition, feed.inHand)
        : (item) => isChosenForYou(item, (one) => one.priority === 'lifted' || (!one.private && !one.lowered && Boolean(one.forYouPick || one.why || interestMatchesById?.has(one.id))));
      const first = nonFavs.filter(isFirst);
      const rest = nonFavs.filter((item) => !isFirst(item));
      const tone = sectionTone(section);
      const showForYouInvite = section === 'feed' && first.length === 0;
      const hasTiers = favourites.length > 0 || first.length > 0 || showForYouInvite;
      const grouping = validGrouping(feed?.moreGrouping);
      const grouped = grouping !== 'latest';
      if (!grouped) rest.sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
      const moreGroups = grouped && rest.length && hasTiers
        ? groupMoreItems(rest, {
            grouping,
            trending: feed?.trending || [],
            interestMatchesById,
            openGroups: feed?.openMoreGroups || [],
          })
        : [];
      return [
        favourites.length && { id: 'favourites', part: 'favourites', title: 'Favourites', tone: 'amber', feedTier: 'favourites', items: favourites },
        (first.length || showForYouInvite) && {
          id: 'matters',
          part: 'matters',
          title: FIRST_PARTS[section],
          tone,
          feedTier: 'forYou',
          items: first,
          ...(showForYouInvite ? { isForYouInvite: true } : {}),
        },
        rest.length && (hasTiers
          ? { id: 'more', part: 'more', title: 'More', tone, isMoreGroups: grouped, grouping, moreGroups, items: rest }
          : { id: 'active', part: 'rest', title: 'Recent', tone, items: rest }),
      ].filter(Boolean);
    }
    const isFirst = (item) => item.priority === 'lifted';
    const first = visibleItems.filter(isFirst);
    const rest = visibleItems.filter((item) => !isFirst(item));
    const tone = sectionTone(section);
    return [
      first.length && { id: 'matters', part: 'matters', title: FIRST_PARTS[section], tone, items: first },
      rest.length && { id: 'active', part: 'rest', title: first.length ? 'Good to know' : 'Inbox', tone, items: rest },
    ].filter(Boolean);
  }

  if (section === 'feed' && statusFilter === 'saved') {
    const mail = readLaterGroup(visibleItems);
    const feedItems = visibleItems.filter(isFeedItem).sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
    return [feedItems.length && { id: 'saved', title: 'Saved', tone: 'world', items: feedItems }, mail].filter(Boolean);
  }

  const labelMap = {
    active: section === 'mail' ? 'Inbox' : section === 'event' ? 'Next two weeks' : 'Active',
    later: 'Deferred to later',
    done: 'Completed',
    all: 'All items',
    hidden: 'Hidden by rules',
  };
  return [
    {
      id: statusFilter,
      title: labelMap[statusFilter] || 'Items',
      tone: sectionTone(section),
      items: visibleItems,
    },
  ];
}

export function computeCounts(items) {
  const counts = {
    today: 0,
    mail: 0,
    reading: 0,
    podcast: 0,
    video: 0,
    social: 0,
    event: 0,
    note: 0,
    saved: 0,
    later: 0,
    done: 0,
  };
  for (const item of items) {
    if (item.hiddenBy) continue;
    if (item.saved) counts.saved += 1;
    if (item.storyLead && !item.pinned) continue;
    if (item.status === 'active') {
      counts.today += 1;
      if (item.kind in counts) counts[item.kind] += 1;
    } else if (item.status === 'later') {
      counts.later += 1;
    } else if (item.status === 'done') {
      counts.done += 1;
    }
  }
  return counts;
}

export function matchesQuery(item, q, bodyMatches = null) {
  if (bodyMatches?.has(item.id)) return true;
  const haystack = [
    item.title,
    item.author,
    item.authorHandle || '',
    item.sourceLabel,
    item.gist,
    item.body,
    item.userNote || '',
    ...(item.chips || []).map((c) => c.label),
    ...(item.transcript || []).map((t) => `${t.speaker} ${t.text}`),
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(q);
}
