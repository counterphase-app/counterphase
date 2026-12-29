import { feedLookOf } from './flow/state.js';
/**
 * The edition of the Feed: what is in the list, and in which order. It stays the same when the page is loaded again,
 * and has an end. What arrives later waits behind a button, so nothing moves while someone reads.
 */
import { FEED_PARTS } from '../../frame/placeList.js';

const KINDS = FEED_PARTS.map(({ section }) => section);

export const isFeedItem = (item) => KINDS.includes(item.kind);
export const isFeedSection = (section) => section === 'feed' || KINDS.includes(section);

/** Here the other reports of an event are behind its lead. */
export const standsForEvent = (state) => !isStoriesFeed(state) && Boolean(state.feed) && isFeedSection(state.section) && state.statusFilter === 'active' && !state.query.trim();

/** As many as the Brief keeps for the interests of the person. */
const WANTED_FIRST = 4;

/**
 * The Feed opens with what the Brief chose for today, in the same order, so that the two never say something different.
 * Without a page of the Brief, what the person asked for goes before news that is only important in general. A few, so that
 * big news is still near the top.
 * @template {{ pagePlace?: number }} T @param {T[]} sorted @param {(item: T) => boolean} isWanted @returns {T[]}
 */
export function wantedFirst(sorted, isWanted) {
  const onPage = sorted.filter(({ pagePlace }) => pagePlace !== undefined).sort((a, b) => Number(a.pagePlace) - Number(b.pagePlace));
  if (onPage.length) return [...onPage, ...sorted.filter(({ pagePlace }) => pagePlace === undefined)];
  const wanted = new Set(sorted.filter(isWanted).slice(0, WANTED_FIRST));
  return [...wanted, ...sorted.filter((item) => !wanted.has(item))];
}

/** @typedef {{ key: string, at: number, first: string[], rest: string[], isFilling?: boolean }} Edition   `first` was chosen for the person */

/**
 * @param {any[]} sorted   Every item of the Feed, whatever its status, in the order of the list
 * @param {(item: any) => boolean} isFirst
 * @param {{ key: string, at: number, isFilling?: boolean }} about
 * @returns {Edition}
 */
export function makeEdition(sorted, isFirst, about) {
  const ids = (list) => list.map(({ id }) => id);
  return { ...about, first: ids(sorted.filter(isFirst)), rest: ids(sorted.filter((item) => !isFirst(item))) };
}

export const isEdition = (value) =>
  Boolean(value) && typeof value.key === 'string' && Number.isFinite(value.at) && [value.first, value.rest].every((ids) => Array.isArray(ids) && ids.every((id) => typeof id === 'string'));

/**
 * What was chosen for the person in this edition. What they ask more or less of counts at once, only the item that they
 * have in hand stays where it is until they go on.
 * @param {Edition} edition @param {string | null} [inHand]
 */
export function isChosenIn(edition, inHand = null) {
  const first = new Set(edition.first);
  return (item) => isChosenForYou(item, (one) => one.id === inHand ? first.has(one.id) : !one.lowered && (first.has(one.id) || Boolean(one.ruledBy) || Boolean(one.forYouPick)));
}

export function isChosenForYou(item, automatic) {
  if (item.sectionChoice === 'for-you') return true;
  if (item.sectionChoice === 'more') return false;
  return automatic(item);
}

/** Promote newly refilled pick IDs into `edition.first` without disturbing the rest of the edition. */
export function promoteInEdition(edition, pickedIds) {
  if (!edition || !Array.isArray(pickedIds) || !pickedIds.length) return edition;
  const existing = new Set(edition.first);
  const added = pickedIds.filter((id) => typeof id === 'string' && !existing.has(id));
  if (!added.length) return edition;
  const addedSet = new Set(added);
  return {
    ...edition,
    first: [...edition.first, ...added],
    rest: edition.rest.filter((id) => !addedSet.has(id)),
  };
}

/**
 * A list of the Feed as its edition has it. Other reports of one event are behind the one that stands for it.
 * @param {any[]} list @param {Edition | null} edition @param {string | null} [inHand]
 */
export function arrange(list, edition, inHand = null) {
  const here = new Set(list.map(({ id }) => id));
  const alone = list.filter(({ groupLead }) => !groupLead || !here.has(groupLead));
  if (!edition) return alone;
  const places = new Map([...edition.first, ...edition.rest].map((id, index) => [id, index]));
  // A lead that arrived later waits, and the report that was here stays.
  const known = list.filter(({ id }) => places.has(id));
  const knownIds = new Set(known.map(({ id }) => id));
  const isChosen = isChosenIn(edition, inHand);
  const part = (item) => (item.pinned ? 0 : isChosen(item) ? 1 : item.lowered && item.id !== inHand ? 3 : 2);
  return known.filter(({ groupLead }) => !groupLead || !knownIds.has(groupLead)).sort((a, b) => part(a) - part(b) || places.get(a.id) - places.get(b.id));
}

/** How many wait. @param {any[]} items @param {Edition | null} edition */
export function countNew(items, edition) {
  if (!edition) return 0;
  const known = new Set([...edition.first, ...edition.rest]);
  return items.filter((item) => isFeedItem(item) && item.status === 'active' && !item.hiddenBy && !known.has(item.id)).length;
}

// Keep model-owned presentation fields together. Live choices, visibility, privacy
// and playback still come from the current item.
const EDITION_FIELDS = [
  'sortOrder', 'priority', 'pagePlace', 'forYouPick', 'ruledBy', 'lowered',
  'why', 'whyLearnt', 'whyPersonId', 'whyGoal', 'subjects', 'chips',
  'groupLead', 'alsoIn', 'gist', 'summaryBy', 'keyPoints',
];

export function captureEditionItems(items, edition, felt) {
  const known = new Set([...edition.first, ...edition.rest]);
  return new Map(items.filter((item) => known.has(item.id) && !item.private && !item.localLabel?.localOnly).map((item) => [
    item.id, { felt: felt[item.id], fields: Object.fromEntries(EDITION_FIELDS.map((field) => [field, item[field]])) },
  ]));
}

export function editionItem(item, feed) {
  const entry = feed?.editionItems?.get(item.id);
  if (!entry || item.private || item.localLabel?.localOnly) return item;
  const projected = { ...item, ...entry.fields };
  if (feed.felt?.[item.id] !== entry.felt || item.id === feed.inHand) {
    projected.lowered = item.lowered;
    projected.ruledBy = item.ruledBy;
  }
  return projected;
}

/** The server's lifted/high marks carry stronger evidence than a generic pick or explanation. */
export function importantArrivals(items, edition, viewed) {
  if (!edition) return [];
  const known = new Set([...edition.first, ...edition.rest]);
  const covered = new Set(items.filter(({ id }) => known.has(id) || viewed.has(id)).map((item) => item.groupLead || item.id));
  const candidates = items.filter((item) => !known.has(item.id) && !viewed.has(item.id)
    && !item.read && !item.hiddenBy && !item.private && !item.localLabel?.localOnly
    && !item.lowered && item.sectionChoice !== 'more'
    && (item.priority === 'lifted' || item.agentPriority === 'high'));
  return candidates.sort((a, b) => a.sortOrder - b.sortOrder).filter((item) => {
    const event = item.groupLead || item.id;
    if (covered.has(event)) return false;
    covered.add(event);
    return true;
  });
}

export function isStoriesFeed(state) {
  const look = feedLookOf(state);
  return Boolean(state.isServerMode && isFeedSection(state.section) && state.statusFilter === 'active'
    && (look === 'priority' || look === 'list'
      || (look === 'stories' && state.section === 'feed' && !state.query.trim())));
}
