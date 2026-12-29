/** What the store asks before it shows, takes in or lets go of an item. The rules are in limits.mjs. */
import { ACTIVE_PLACE_LIMIT } from '../../item-modules.mjs';
import { openHistory } from './history.mjs';
import { bestWhileAway, cleanUpTime, DAY_MS, isFeedItem, isKept, isListed, latestEpisodes, oldestKept, readLimits } from './limits.mjs';
import { openGone } from './tables.mjs';

const MAX_STORED_ITEMS = 3000;
/** Calendars and mail list what they have. This is for what they forgot. */
const MAX_UNSEEN_MS = 30 * DAY_MS;
const GONE_MS = 180 * DAY_MS;
const FINISHED_SHARE = 0.95;
const WRITE_TIME_EVERY_MS = 600_000;

/**
 * @param {{
 *   db: import('node:sqlite').DatabaseSync, meta: { read: (key: string) => any, write: (key: string, value: any) => void },
 *   items: () => Map<string, any>, states: () => Map<string, any>, basis: ReturnType<typeof import('../../based-on.mjs').openBasis>,
 *   titleOf: (item: any) => string | undefined, held: () => Set<string>,
 * }} parts   `held` are the items that Undo would keep again
 */
export function openKeeping({ db, meta, items, states, basis, titleOf, held }) {
  const history = openHistory(db);
  const gone = openGone(db);
  const readResult = db.prepare('SELECT data FROM ai_results WHERE id = ?');
  const resultOf = (id) => JSON.parse(readResult.get(id)?.data ?? 'null');
  let limits = readLimits(meta.read('limits'));
  let cleanUp = meta.read('clean_up');
  let here = meta.read('here');
  /** Older things that the person opened from the search. They are in the lists for a day. */
  const shown = new Map();

  const scoreOf = (id) => resultOf(id)?.score ?? 0;
  const isAway = (at) => here !== null && at - here > limits.feedDays * DAY_MS;

  /** @param {any[]} list @param {number} at */
  function viewer(list, at) {
    const now = { limits, at, latest: latestEpisodes(list), isUnfinished: history.isUnfinished };
    return (item) => shown.get(item.id) > at || isListed(item, states().get(item.id), now);
  }

  const findMissed = (list) => bestWhileAway(list.filter((item) => isFeedItem(item) && !states().get(item.id)?.read && !item.awayUntil && item.publishedAt > here - limits.feedDays * DAY_MS), scoreOf);

  return {
    history,
    viewer,
    get limits() {
      return limits;
    },
    setLimits(next) {
      const before = limits;
      limits = readLimits({ ...limits, ...next });
      meta.write('limits', limits);
      // What a feed still lists may come back.
      if (limits.feedDays > before.feedDays) gone.clear();
    },
    show: (id, until) => void shown.set(id, until),
    isShownAgain: (id, at) => shown.get(id) > at,

    /** The person is here. Gives the items that stay for them when they were away for long. @param {number} at */
    welcome(at) {
      if (here !== null && Math.abs(at - here) < WRITE_TIME_EVERY_MS) return [];
      const all = [...items().values()];
      const isShown = viewer(all, at);
      const missed = isAway(at) ? findMissed(all.filter((item) => !isShown(item))) : [];
      here = at;
      meta.write('here', here);
      return missed.map((item) => ({ ...item, awayUntil: at + limits.feedDays * DAY_MS }));
    },

    /**
     * Which entries of a feed are too old to take in, or left by age before.
     * @param {{ id: string, publishedAt: number | null, kind?: string, isNew: boolean }[]} entries @param {number} at
     */
    refuse(entries, at) {
      const dated = entries.map((entry) => ({ ...entry, publishedAt: entry.publishedAt ?? at, sourceId: 'one' }));
      const latest = latestEpisodes(dated);
      const refused = dated.filter((entry) => entry.isNew && !latest.has(entry) && (gone.has(entry.id) || entry.publishedAt < oldestKept(limits, at)));
      gone.add(refused.filter(({ id }) => gone.has(id)).map(({ id }) => id), at);
      return new Set(refused.map(({ id }) => id));
    },

    /** The items that stay now, and the ids of those that go. @param {number} at */
    sort(at) {
      const { time, saved } = cleanUpTime(cleanUp, at);
      if (!cleanUp || saved.until !== cleanUp.until || Math.abs(saved.at - cleanUp.at) > WRITE_TIME_EVERY_MS) {
        cleanUp = saved;
        meta.write('clean_up', saved);
      }
      const all = [...items().values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt || b.publishedAt - a.publishedAt);
      const latest = latestEpisodes(all);
      const noted = new Set([...basis.list('note').values(), ...basis.list('highlight').values()].flat());
      const undoable = held();
      const counts = new Map();
      const isInTime = (item) => {
        const feed = isFeedItem(item);
        const bucket = feed ? 'feed' : item.kind === 'mail' ? 'mail' : 'other';
        const count = (counts.get(bucket) || 0) + 1;
        counts.set(bucket, count);
        if (count > (bucket === 'other' ? MAX_STORED_ITEMS : ACTIVE_PLACE_LIMIT)) return false;
        if (!feed) return time - item.lastSeenAt < MAX_UNSEEN_MS;
        return item.publishedAt >= oldestKept(limits, time) || (item.awayUntil || 0) > time || latest.has(item);
      };
      const stays = new Set(all.filter((item) => {
        const inTime = isInTime(item);
        return inTime || isKept(states().get(item.id)) || noted.has(item.id) || undoable.has(item.id) || history.isUnfinished(item.id) || shown.get(item.id) > at;
      }));
      if (isAway(at)) for (const item of findMissed(all.filter((one) => !stays.has(one)))) stays.add(item);
      return { time, stays: all.filter((item) => stays.has(item)), leaves: all.filter((item) => !stays.has(item)) };
    },

    /** Call in a transaction. @param {any[]} leaving @param {number} at */
    letGo(leaving, at) {
      for (const item of leaving) {
        const record = history.get(item.id);
        if (record) history.note(item, {}, { at, ...this.describe(item) });
      }
      gone.add(leaving.filter(isFeedItem).map(({ id }) => id), at);
    },
    forgetOld(time) {
      history.forget(history.listOld(time));
      gone.clear(time - GONE_MS);
    },

    describe(item) {
      const label = item.sourceLabel || titleOf(item);
      return { ...(label ? { sourceLabel: label } : {}), summary: item.excerpt };
    },

    /** What the person did, as a change of the state. Call in a transaction. */
    noteState(item, { read, saved }, at) {
      const did = { ...(read === undefined ? {} : { opened: read }), ...(saved === undefined ? {} : { saved }) };
      if (Object.keys(did).length) history.note(item, did, { at, ...this.describe(item) });
    },

    /** @param {any} item @param {'opened' | 'played' | 'answered'} use @param {{ positionSec?: number }} details @param {number} at */
    noteUse(item, use, { positionSec = 0 }, at) {
      if (use !== 'played') return history.note(item, { [use]: at }, { at, ...this.describe(item) });
      const before = history.get(item.id)?.did.played;
      // The player goes back to the start at the end of an episode.
      if (!positionSec && !before) return undefined;
      const durationSec = item.media?.durationSec;
      const isFinished = !positionSec || Boolean(durationSec && positionSec >= durationSec * FINISHED_SHARE);
      return history.note(item, { played: { at, positionSec: Math.floor(positionSec), ...(durationSec ? { durationSec } : {}), isFinished } }, { at, ...this.describe(item) });
    },
  };
}
