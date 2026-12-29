/**
 * Catch up: what is new from favourites, in which order, and what is still to be chosen. Pure, so that the rules are
 * in one place: only favourites, every new item, nothing ranked out. Sources keep the order of the favourites list,
 * and inside a source the newest publish time comes first.
 */
import { densityOf } from '../../frame/view.js';
import { feedSourceNameOf, isFromFavourite } from './sourceFilter.js';
import { favouriteSet, foldName, isFavouriteAuthor, isFavouriteSource, sourceNameOf } from './tiers.js';
import { socialNetworkOf } from './socialNetworks.js';

const DAY_MS = 86_400_000;
/** Before the first ever finish, "new" is the last three days. */
export const FIRST_MS = 3 * DAY_MS;
/** A feed checked late can bring an item published before the finish. It is still new, unless the finish saw it. */
export const LATE_MS = DAY_MS;
/** An item published longer than this before it was first seen is backlog, such as of a source just followed. */
export const BACKLOG_MS = 7 * DAY_MS;
/** Above this many new items, a source shows its newest in full and folds the rest. */
export const BUSY_OVER = 12;
/** Above this many new items from one favourite, those picked as most worth the person's time come first. */
export const HIGHLIGHT_OVER = 6;
/** What "this week" means for the sentences under a favourite, and how much one request may name. */
const WEEK_MS = 7 * DAY_MS;
const MAX_WEEK_SOURCES = 24;
const MAX_WEEK_IDS = 2000;

export function isNewSince(item, mark, known, now) {
  const at = item.publishedAt;
  if (!Number.isFinite(at)) return false;
  if (!mark) return at > now - FIRST_MS;
  if (known.has(item.id)) return false;
  const seen = item.firstSeenAt;
  // Items stored before the server noted arrivals have the publish time only.
  if (!seen) return at > mark.at - LATE_MS;
  // Also what was published just before the finish: a window may not have had it yet when it finished.
  return at >= seen - BACKLOG_MS && (seen > mark.at || at > mark.at - LATE_MS);
}

/** What the person did with an item: it needs no other choice. Opening is not one. */
export function choiceOf(item, queued) {
  if (queued.has(item.id)) return 'queued';
  if (item.saved) return 'saved';
  return item.status && item.status !== 'active' ? 'done' : '';
}

/** Which favourite an item is grouped under, and where that favourite stands in the person's own list. */
function favouriteOf(item, favourites, set) {
  const name = feedSourceNameOf(item);
  const sourceNames = [foldName(name), isFavouriteSource(item, set) ? foldName(sourceNameOf(item)) : ''];
  let order = favourites.findIndex((entry) => sourceNames.includes(foldName(entry)));
  if (order >= 0) return { key: foldName(favourites[order]), name, order };
  if (isFavouriteAuthor(item, set)) {
    order = favourites.findIndex((entry) => foldName(entry) === foldName(item.author));
    if (order >= 0) return { key: foldName(favourites[order]), name: item.author.trim(), order };
  }
  // A favourite person who is not in the source list comes after it, by name.
  return { key: foldName(name), name, order: favourites.length };
}

/** From favourites, and not left out by a choice the person made about the Feed. New or not. */
function fromFavouritesShown(state) {
  const set = favouriteSet(state.feed?.favourites);
  const parts = state.feedParts || state.places?.find(({ id }) => id === 'feed')?.parts.map(({ section }) => section) || [];
  const off = new Set(state.chosen?.modules?.filter(({ on }) => on === false).map(({ id }) => id));
  const hiddenTopics = new Set(state.feed?.hiddenTopicItemIds || []);
  const noX = state.server?.x?.enabled === false;
  return (item) => parts.includes(item.kind) && !item.hiddenBy && !off.has(item.module)
    && !hiddenTopics.has(item.id) && !(noX && socialNetworkOf(item) === 'x')
    && isFromFavourite(item, set);
}

/** The items Catch up is about: the new ones among those. */
export function catchUpPool(state, { now = Date.now() } = {}) {
  const mark = state.server?.sources?.catchUp || null;
  const known = new Set(mark?.known || []);
  const shown = fromFavouritesShown(state);
  return state.items.filter((item) => shown(item) && isNewSince(item, mark, known, now));
}

/**
 * One round. `items` in groups are those still to be chosen; `total` also counts those already chosen, and `count`
 * of a group is how many are left in it, shown or not.
 */
export function catchUpRound(state, { now = Date.now() } = {}) {
  const pool = catchUpPool(state, { now });
  const favourites = state.feed?.favourites || [];
  const set = favouriteSet(favourites);
  const queued = new Set(state.podcast?.queue || []);
  const chosen = { done: [], saved: [], queued: [] };
  const groups = new Map();
  // Everything new from each favourite, also what is already chosen.
  const totals = new Map();
  const sources = new Set();
  for (const item of pool) {
    const favourite = favouriteOf(item, favourites, set);
    sources.add(favourite.key);
    totals.set(favourite.key, (totals.get(favourite.key) || 0) + 1);
    const choice = choiceOf(item, queued);
    if (choice) {
      chosen[choice].push(item);
      continue;
    }
    if (!groups.has(favourite.key)) groups.set(favourite.key, { ...favourite, items: [] });
    groups.get(favourite.key).items.push(item);
  }
  const ordered = [...groups.values()].sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
  for (const group of ordered) group.total = totals.get(group.key);
  for (const group of ordered) group.items.sort((a, b) => b.publishedAt - a.publishedAt || a.id.localeCompare(b.id));
  const remaining = ordered.reduce((sum, group) => sum + group.items.length, 0);
  return {
    pool, groups: ordered, remaining, total: pool.length, chosen,
    sourceKeys: sources,
    since: state.server?.sources?.catchUp?.at || now - FIRST_MS,
  };
}

/**
 * The week of each favourite that Catch up shows, for the sentences under its name: its items of the last seven days,
 * also those already seen or done, and which of them are still new. The server decides what may be read.
 */
export function catchUpWeek(state, round = catchUpRound(state), { now = Date.now() } = {}) {
  const favourites = state.feed?.favourites || [];
  const set = favouriteSet(favourites);
  const shown = fromFavouritesShown(state);
  const weeks = new Map(round.groups.slice(0, MAX_WEEK_SOURCES)
    .map(({ key, items }) => [key, { key, ids: [], fresh: items.map(({ id }) => id).slice(0, MAX_WEEK_IDS) }]));
  for (const item of state.items) {
    if (!(item.publishedAt > now - WEEK_MS) || !shown(item)) continue;
    weeks.get(favouriteOf(item, favourites, set).key)?.ids.push(item.id);
  }
  // One item is not a week.
  return [...weeks.values()].filter(({ ids }) => ids.length > 1).map((week) => ({ ...week, ids: week.ids.slice(0, MAX_WEEK_IDS) }));
}

/**
 * How much of each source is shown. Minimal: one. Balanced: all, or above about twelve the newest in full, the next
 * as a title line and the rest behind "N more". Show more: all. A source the person opened shows all.
 * Where a busy source has items picked as worth the person's time (`week`), those come first and in full, and the rest
 * fold in time order. Nothing is taken out.
 */
export function layoutCatchUp(round, { density = 'balanced', expanded = [], week = {}, folded = [] } = {}) {
  // By all that is new in the round, so that the list does not change shape under the person while they choose.
  const busy = round.total > BUSY_OVER;
  return round.groups.map((group) => {
    let { items } = group;
    const picked = group.total > HIGHLIGHT_OVER ? (week[group.key]?.worth || [])
      .flatMap(({ id, why }) => { const item = items.find((one) => one.id === id); return item ? [{ item, why }] : []; }) : [];
    const why = new Map(picked.map(({ item, why }) => [item.id, why]));
    if (picked.length && density !== 'more') items = [...picked.map(({ item }) => item), ...items.filter(({ id }) => !why.has(id))];
    let full = items.length;
    let lines = 0;
    if (!expanded.includes(group.key) && density !== 'more') {
      if (density === 'calm') full = 1;
      else if (picked.length) full = picked.length;
      else if (busy) {
        full = 1;
        lines = 1;
      }
    }
    return { ...group, items, why, isFolded: folded.includes(group.key), full: items.slice(0, full), lines: items.slice(full, full + lines), hidden: items.slice(full + lines) };
  });
}

/** The layout as the page shows it: the overall amount setting, and the sources the person opened. */
export const catchUpLayout = (state, round = catchUpRound(state)) => layoutCatchUp(round, {
  density: densityOf(state, 'feed'), expanded: state.catchUp?.expanded, week: state.catchUp?.week, folded: foldedOf(state),
});

/** The favourites whose section the person folded, as the server keeps them. */
export const foldedOf = (state) => state.server?.sources?.catchUpFolded || [];

/** Every row on screen, top to bottom. A folded section shows none. */
export const catchUpRows = (layout) => layout.filter(({ isFolded }) => !isFolded).flatMap(({ full, lines }) => [...full, ...lines]);

/** The most names that the server keeps of a finish. */
const TALLY_NAMES = 60;

/** Whether what a finish counted is still about these favourites. One kept before it noted them is taken as is. */
export function isTallyOf(tally, favourites = []) {
  if (!tally?.of?.length) return true;
  const now = favouriteSet(favourites.slice(0, TALLY_NAMES));
  const then = favouriteSet(tally.of);
  return now.size === then.size && [...now].every((name) => then.has(name));
}

/** What a finish tells the server: what it saw, so that none of it is new again, and what the end page says. */
export function finishOf(state, { now = Date.now() } = {}) {
  const round = catchUpRound(state, { now });
  const mark = state.server?.sources?.catchUp || null;
  const favourites = state.feed?.favourites || [];
  const set = favouriteSet(favourites);
  // By every name a favourite can be starred under: a social account is often kept as its handle, not the name shown.
  const heard = new Set(round.pool.flatMap((item) => [feedSourceNameOf(item), sourceNameOf(item), item.author].map(foldName)));
  // Everything a later window could take for new: the favourite items published in the last day.
  // Newest first, so that the newest stay if the server has to cut the list.
  const known = state.items.filter((item) => item.publishedAt > now - LATE_MS && isFromFavourite(item, set))
    .sort((a, b) => b.publishedAt - a.publishedAt).map(({ id }) => id);
  const { done, saved, queued } = round.chosen;
  return {
    from: mark?.at || 0,
    known,
    tally: {
      since: mark?.at || 0,
      items: round.total,
      sources: round.sourceKeys.size,
      done: done.length + round.remaining,
      saved: saved.length,
      queued: queued.length,
      quiet: favourites.filter((name) => !heard.has(foldName(name))),
      of: favourites.slice(0, TALLY_NAMES),
      upNextIds: queued.map(({ id }) => id),
      savedIds: saved.map(({ id }) => id),
    },
  };
}
