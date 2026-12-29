/**
 * The groups the written Brief covers beyond its own day, mail and top stories (finding 67): what is trending in the
 * person's sources, what their favourites published, the posts the Brief's Social part picks, and what is worth playing.
 *
 * What is chosen comes from the person's view (what they starred, opened and hid). What is written always comes from the
 * agents' view, through `factOf`, so a private item never gets here. Of the favourites only a yes goes with an item,
 * never the list. Without anything for a group the sources stay exactly as they were.
 */
import { socialPosts } from '../../../src/places/brief/social.js';
import { favouriteSet, isFavouriteItem, sourceNameOf } from '../../../src/places/feed/tiers.js';
import { isExactX, isGrokX } from '../../../src/shared/xPost.js';
import { MIN_SOURCES, MIN_STORIES } from '../trending/groups.mjs';

export const GROUP_LIMITS = Object.freeze({ topics: 3, favourites: 4, posts: 5, media: 3 });
const ITEMS_PER_TOPIC = 3;
const FAVOURITES_PER_SOURCE = 2;
const DAY_MS = 24 * 3_600_000;
const FAVOURITE_DAYS = 3;
const MEDIA_DAYS = 7;
const MEDIA_KINDS = ['video', 'podcast'];

/** "42 min", as the page says it. */
export const lengthOf = (item) => (MEDIA_KINDS.includes(item?.kind) && item.durationSec > 0 ? `${Math.max(1, Math.round(item.durationSec / 60))} min` : undefined);

const sourceKey = (item) => sourceNameOf(item).toLowerCase();
const isUnread = (item) => !item.read && item.status === 'active' && !item.hiddenBy && !item.lowered && !item.storyLead;

/** The best `max` of a list, at most `each` of one source; `each` of 1 first, so that several sources are heard. */
function varied(list, max, each) {
  const taken = [];
  for (let room = 1; room <= each; room += 1) {
    for (const one of list) {
      if (taken.length === max) return taken;
      if (!taken.includes(one) && taken.filter((other) => sourceKey(other.item) === sourceKey(one.item)).length < room) taken.push(one);
    }
  }
  return taken;
}

/**
 * @param {{ base: any[], view: any[], placesView: any[], at: number, places: Map<string, any>, favourites: string[],
 *   topics: { key: string, label: string, ids: string[] }[], choices: any, edition: any, rules: any[],
 *   factOf: (item: any, section: string) => any, known: (fact: any) => void, isTooLong: (facts: any[]) => boolean }} about
 *   `base` is what the edition is written from without groups; `factOf` gives one source, or null when it is not for a model
 * @returns {any[]}
 */
export function withGroups({ base, view, placesView, at, places, favourites, topics, choices, edition, rules, factOf, known, isTooLong }) {
  const open = new Map(view.map((item) => [item.id, item]));
  const person = new Map(placesView.map((item) => [item.id, item]));
  const stars = favouriteSet(favourites);
  const hidden = choices?.parts?.hidden || [];
  const rankOf = (item) => places.get(item.id)?.rank ?? Infinity;
  const since = (days) => (item) => item.publishedAt > at - days * DAY_MS && item.publishedAt <= at;
  const inOrder = (a, b) => Number(a.fact.seen) - Number(b.fact.seen) || rankOf(a.item) - rankOf(b.item) || b.item.publishedAt - a.item.publishedAt;

  /** The source of one item of the person's view, or null. It counts as known, so that Refresh sees what is new. */
  const read = (item, section) => {
    const own = item && open.get(item.id);
    const fact = own ? factOf(own, section) : null;
    if (!fact) return null;
    known(fact);
    if (isFavouriteItem(item, stars)) fact.entry.favourite = true;
    return { item, fact };
  };
  const readAll = (items, section) => items.map((item) => read(item, section)).filter(Boolean);

  const trending = hidden.includes('trending') ? [] : topics.map(({ label, ids }) => {
    const items = ids.map((id) => person.get(id)).filter((item) => item && open.has(item.id) && !item.hiddenBy && item.status === 'active');
    const sources = new Set(items.map(sourceKey)).size;
    const members = varied(readAll(items, 'trending').sort(inOrder), ITEMS_PER_TOPIC, ITEMS_PER_TOPIC);
    for (const { fact } of members) Object.assign(fact.entry, { topic: String(label).slice(0, 80), sources });
    return members;
  });
  const starred = readAll(placesView.filter((item) => ['reading', ...MEDIA_KINDS].includes(item.kind) && isUnread(item)
    && since(FAVOURITE_DAYS)(item) && isFavouriteItem(item, stars)), 'favourites').sort(inOrder);
  const posts = readAll(socialPosts({ items: placesView, feed: { favourites }, rules: { list: rules }, server: { brief: { edition, choices } } },
    { now: at, limit: Infinity }), 'social');
  const media = readAll(placesView.filter((item) => MEDIA_KINDS.includes(item.kind) && isUnread(item) && since(MEDIA_DAYS)(item)
    && ['lead', 'pick', 'more'].includes(places.get(item.id)?.place)), 'media').sort(inOrder);

  for (const { id, entry } of base) if (person.has(id) && !['day', 'mail'].includes(entry.section) && isFavouriteItem(person.get(id), stars)) entry.favourite = true;

  /** Each item stands in one group only: a citation belongs to one paragraph. */
  function build(limits) {
    const used = new Set();
    const take = (list) => list.map(({ fact }) => { used.add(fact.id); return fact; });
    const fresh = (list) => list.filter(({ fact }) => !used.has(fact.id));
    const groups = [];
    let count = 0;
    for (const members of trending) {
      const left = fresh(members);
      if (count === limits.topics) break;
      if (left.length < MIN_STORIES || new Set(left.map(({ item }) => sourceKey(item))).size < MIN_SOURCES) continue;
      groups.push(...take(left));
      count += 1;
    }
    groups.push(...take(varied(fresh(starred), limits.favourites, FAVOURITES_PER_SOURCE)));
    const without = (section) => base.filter((fact) => fact.entry.section === section && !used.has(fact.id));

    let social = without('social');
    const picks = fresh(posts).slice(0, limits.posts);
    if (picks.length) {
      const chosen = take(picks);
      // The other posts of the edition stay while there is room, with their own words too. Grok's words are not a post's.
      const rest = social.filter(({ id }) => !used.has(id) && person.has(id) && (!isGrokX(person.get(id)) || isExactX(person.get(id))));
      social = [...chosen, ...take(readAll(rest.map(({ id }) => person.get(id)), 'social').slice(0, limits.posts - chosen.length))];
    }
    let played = without('media');
    if (limits.media) {
      played = played.sort((a, b) => Number(a.seen) - Number(b.seen)).slice(0, limits.media);
      played.forEach(({ id }) => used.add(id));
      played = [...played, ...take(fresh(media).slice(0, limits.media - played.length))];
      for (const { id, entry } of played) entry.length = lengthOf(open.get(id));
    }
    return [...['day', 'mail', 'news'].flatMap(without), ...groups, ...played, ...social];
  }

  const limits = { ...GROUP_LIMITS };
  for (;;) {
    const facts = build(limits);
    if (!isTooLong(facts)) return facts;
    // Too much for one request: the last group gives way first, and the edition as it was is what is left.
    const last = ['media', 'posts', 'favourites', 'topics'].find((name) => limits[name] > 0);
    if (!last) return base;
    limits[last] -= 1;
  }
}
