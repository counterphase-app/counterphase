import { feedDecisions } from '../../../src/shared/feed-decision.js';
import { priorityTiers } from '../../../src/places/feed/priority-tiers.js';
import { distinctXPosts } from '../../../src/places/feed/stories.js';
import { sortingJobsOf } from '../../../src/shared/sortingStatus.js';
import { isSortingOff } from '../../../src/shared/sorted.js';
import { addressOf } from './articles.mjs';

export const FETCH_INTERVAL_MS = 8000;
/** Items also leave the lists by their age, without a change. */
const CHOICE_LASTS_MS = 60_000;

export function fetchAheadCandidates(items, interests, sortingOff) {
  const active = items.filter((item) => ['reading', 'social', 'video', 'podcast'].includes(item.kind)
    && item.status === 'active' && !item.hiddenBy);
  const ids = new Set(active.map(({ id }) => id));
  const stories = distinctXPosts(active.filter(({ groupLead }) => !ids.has(groupLead)));
  const decisions = feedDecisions(stories, { sortingOff });
  // Only the visible top selection is fetched ahead (owner's permission, 21 Dec 2026), never Show more or Lower
  // priority, and never a stand-in that is not sorted yet.
  const { first, knowing } = priorityTiers(stories, interests, { sortingOff });
  const priority = [...first.map(({ item }) => item), ...knowing].filter(item => !decisions.get(item.id)?.provisional);
  return priority.filter(item => !item.private && !item.localLabel?.localOnly && addressOf(item).address).slice(0, 15);
}

/** A browser with a usable connection grants one opportunity to fetch. Multiple tabs share the same limit. */
export function createFetchAhead(ctx, articles) {
  let running = null;
  let next = 0;
  /** What there is to fetch, for as long as nothing changes: a page asks every 8 seconds, and the list is long. */
  let chosen = { revision: '', until: 0, ids: [] };
  const stopped = new AbortController();
  return {
    async tick({ door, body, signal = stopped.signal }) {
      const work = AbortSignal.any([stopped.signal, signal]);
      if (body?.online !== true || body?.metered !== false || !Array.isArray(body.ids) || !body.ids.length
        || body.ids.length > 48 || running || work.aborted || ctx.now() < next) return;
      const visible = new Set(body.ids);
      next = ctx.now() + FETCH_INTERVAL_MS;
      running = (async () => {
        // Every change of a setting, a mark or an item is another revision.
        const revision = ctx.store.getRevision();
        if (revision !== chosen.revision || ctx.now() >= chosen.until) {
          const status = await ctx.moduleStatus(door);
          const layout = status.layout;
          if (work.aborted) return;
          let ids = [];
          if (layout && layout.wholeArticles !== false) {
            const items = await ctx.listView(door);
            if (work.aborted) return;
            ids = fetchAheadCandidates(items, layout.interests, isSortingOff(sortingJobsOf(status).feed)).map(({ id }) => id);
          }
          chosen = { revision, until: ctx.now() + CHOICE_LASTS_MS, ids };
        }
        for (const id of chosen.ids) {
          if (!visible.has(id)) continue;
          const item = door.getItem(id);
          if (!item || !articles.canPrefetch(item)) continue;
          await articles.get(item, { background: true, signal: work });
          break;
        }
      })();
      try { await running; } finally { running = null; }
    },
    async stop() {
      stopped.abort();
      await running;
    },
  };
}
