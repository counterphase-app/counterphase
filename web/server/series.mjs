/**
 * Which stored item is the newest of its show, channel, source or account, and how many came after an older one.
 * One pass over what is in memory, kept until the store changes (feed-store.mjs drops it on intake, privacy and state),
 * so a list asks nothing of the disk. Only the person's own snapshot carries the answer: contract.mjs does not list
 * `series`, so agents never get it. Private items are neither marked nor counted.
 */
const DAY_MS = 86_400_000;
/** From here the page says "9+": an exact number would change every item of a busy source on each arrival. */
export const MANY_NEWER = 10;

const fold = (value) => String(value || '').normalize('NFKC').trim().toLowerCase();

/** The show, channel, source or account an item belongs to, or nothing when it is not one of a series. */
export function seriesKey(item) {
  const { extra = {} } = item;
  if (!item.feedUrl || !Number.isFinite(item.publishedAt)) return '';
  switch (item.kind || 'reading') {
    case 'podcast': return `podcast ${item.feedUrl}`;
    // A page that links to videos of others is the source; a channel is its author.
    case 'video': return `video ${item.feedUrl} ${extra?.linkedVideo ? '' : fold(item.author)}`;
    case 'reading': return `reading ${item.feedUrl} ${fold(item.publisherName)}`;
    case 'social': {
      const account = fold(extra?.handle || extra?.xHandle || item.author);
      return account && !extra?.repostedBy ? `social ${item.feedUrl} ${account}` : '';
    }
    default: return '';
  }
}

/** @param {{ items: Map<string, any>, isPrivate: (id: string) => boolean }} props */
export function indexSeries({ items, isPrivate }) {
  const series = new Map();
  for (const [id, item] of items) {
    const key = seriesKey(item);
    if (!key) continue;
    let one = series.get(key);
    if (!one) series.set(key, one = { count: 0, newestAt: -Infinity, newestId: '', privateAt: -Infinity });
    const at = item.publishedAt;
    if (isPrivate(id)) {
      one.privateAt = Math.max(one.privateAt, at);
      continue;
    }
    one.count += 1;
    if (at > one.newestAt || (at === one.newestAt && id < one.newestId)) Object.assign(one, { newestAt: at, newestId: id });
  }
  return {
    /**
     * `latest` looks at everything stored: what the person archived still came later. `newer` counts only what the
     * source's own list would show (`list` is what the page gets), so it never promises more than a click brings.
     * @param {any[]} list
     */
    mark(list) {
      const shown = new Map();
      for (const item of list) {
        if (item.private || item.hiddenBy || item.storyLead || item.status !== 'active' || !items.has(item.id)) continue;
        const key = seriesKey(items.get(item.id));
        if (key) shown.set(key, [...(shown.get(key) || []), item.publishedAt]);
      }
      for (const times of shown.values()) times.sort((a, b) => b - a);
      /** @returns {{ latest: true } | { newer: number } | null} */
      const of = (id) => {
        const item = items.get(id);
        const key = item && seriesKey(item);
        const one = key && series.get(key);
        if (!one || one.count < 2 || isPrivate(id)) return null;
        // Something private that is newer: "Latest" would not be true, and saying why would tell of it.
        if (id === one.newestId) return one.privateAt > one.newestAt ? null : { latest: true };
        const times = shown.get(key) || [];
        if (!(times[0] - item.publishedAt >= DAY_MS)) return null;
        let newer = 0;
        while (newer < MANY_NEWER && times[newer] > item.publishedAt) newer += 1;
        return { newer };
      };
      return list.map((item) => {
        const own = item.private ? null : of(item.id);
        return own ? { ...item, series: own } : item;
      });
    },
  };
}
