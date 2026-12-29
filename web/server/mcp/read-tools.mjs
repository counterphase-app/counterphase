/** What is trending, what the Brief shows and which parcels are on the way. Every item in an answer comes from `readFeed`. */
import { cleanLine } from '../text.mjs';
import { dueOf, filterItems, isoDay, isoTime, isWaiting } from './item-view.mjs';

const MAX_PICKS = 5;
const DAY_MS = 86_400_000;
const PARTS = { day: 'Your day', mail: 'Mail', trending: 'Trending', news: 'News', media: 'Listen & watch', social: 'Social' };
const GROUPS = { arriving: 'arriving today', onTheWay: 'on the way', delivered: 'delivered', returns: 'return' };

/** @param {{ client: any, markContent: (content: unknown) => string, summary: (item: any) => any, reminderView: (reminder: any) => any, READ_ONLY: object }} options */
export function createReadTools({ client, markContent, summary, reminderView, READ_ONLY }) {
  const text = (value, max) => cleanLine(String(value ?? ''), max);
  return [
    {
      door: 'agents',
      definition: {
        name: 'list_trending',
        title: 'List trending topics',
        description: 'What several of the person’s sources cover now, widest coverage first: each topic with its sources and items, with dates and links.',
        inputSchema: { type: 'object', additionalProperties: false },
        annotations: { title: 'List trending topics', ...READ_ONLY },
      },
      async run(_args, signal) {
        const [{ topics }, feed] = await Promise.all([client.listTrending(signal), client.readFeed(signal)]);
        const byId = new Map(feed.items.filter((item) => !item.hiddenBy).map((item) => [item.id, item]));
        const listed = topics.map(({ name, why, new: fresh, ids }) => {
          const items = ids.map((id) => byId.get(id)).filter(Boolean);
          return { topic: text(name, 120), ...(why ? { why: text(why, 300) } : {}), ...(fresh ? { new: text(fresh, 300) } : {}), sources: [...new Set(items.map(({ sourceLabel }) => text(sourceLabel, 200)))], items: items.map(summary) };
        }).filter(({ sources }) => sources.length > 1);
        return [listed.length ? `Topics: ${listed.length}.` : 'Nothing is trending: no topic is covered by several sources now.', ...(listed.length ? [markContent({ topics: listed })] : [])];
      },
    },
    {
      door: 'agents',
      definition: {
        name: 'read_brief',
        title: 'Read the Brief',
        description: 'What the Brief is about now: the written edition with the ids of the items it cites, mail that waits for the person, today’s events, reminders that are overdue or due today, what is worth opening, podcasts and videos, and posts. Up to 5 of each: use list_items for the rest, and list_reminders for more reminders. Tasks from connected task apps are not among the reminders: use list_tasks.',
        inputSchema: { type: 'object', additionalProperties: false },
        annotations: { title: 'Read the Brief', ...READ_ONLY },
      },
      async run(_args, signal) {
        // Reminders can be switched off or missing in an older server. The rest of the Brief still counts then.
        const [brief, feed, listed] = await Promise.all([client.readBrief(signal), client.readFeed(signal), Promise.resolve(client.listReminders?.(signal)).catch(() => null)]);
        const reminders = dueNow(listed?.reminders || []);
        if (brief.state === 'off' && !brief.at) {
          return ['The Brief has no written edition: it is switched off, or no AI may write it.', ...parts(brief, feed, reminders)];
        }
        const facts = [brief.paragraphs.length
          ? `Edition of ${isoTime(brief.slot)}, written ${isoTime(brief.at)}${brief.stale ? '. A newer edition is due' : ''}.`
          : 'There is no written edition to read now.'];
        if (brief.withheld) facts.push('A part about favourites is left out, because agents are not told what the person starred.');
        return [facts.join(' '), ...parts(brief, feed, reminders)];
      },
    },
    {
      door: 'agents',
      definition: {
        name: 'list_parcels',
        title: 'List parcels',
        description: 'Parcels on the way, from mail in the inbox: what it is, shop, carrier, status, expected day, order and tracking number, and the ids of the mails. Pickup codes are not included. Parcels from mail that you may not read, or that was archived, are missing.',
        inputSchema: { type: 'object', properties: { delivered: { type: 'boolean', default: false, description: 'true: also the parcels that were delivered' } }, additionalProperties: false },
        annotations: { title: 'List parcels', ...READ_ONLY },
      },
      async run({ delivered = false }, signal) {
        const { parcels } = await client.listParcels(signal);
        const listed = parcels.filter(({ group }) => delivered || group !== 'delivered').slice(0, 50).map(({ group, title, shop, carrier, status, expected, expectedWords, isLate, isReadyToCollect, order, trackingNumber, mails }) => ({
          title: text(title, 200), ...(shop ? { shop: text(shop, 100) } : {}), ...(carrier ? { carrier: text(carrier, 60) } : {}), state: GROUPS[group] || text(group, 40), ...(status ? { status: text(status, 100) } : {}),
          ...(expected ? { expected } : {}), ...(expectedWords ? { expectedWords: text(expectedWords, 80) } : {}), ...(isLate ? { isLate } : {}), ...(isReadyToCollect ? { isReadyToCollect } : {}),
          ...(order ? { order: text(order, 80) } : {}), ...(trackingNumber ? { trackingNumber: text(trackingNumber, 80) } : {}), mails,
        }));
        return [`Parcels: ${listed.length}.`, ...(listed.length ? [markContent({ parcels: listed })] : [])];
      },
    },
  ];

  /** As on the Brief page: overdue first, then what is due today, the earliest first. */
  function dueNow(reminders) {
    const today = isoDay(Date.now());
    const placed = (one) => `${one.isOverdue ? 0 : 1} ${one.day} ${one.hasTime ? String(one.dueAt).padStart(15, '0') : '9'}`;
    return reminders.filter((one) => one.isOverdue || one.isDue || (one.day && one.day <= today)).sort((a, b) => placed(a).localeCompare(placed(b)));
  }

  function parts(brief, feed, reminders) {
    const byId = new Map(feed.items.map((item) => [item.id, item]));
    const active = filterItems(feed.items, { status: 'active' });
    const now = Date.now();
    const waiting = active.filter(isWaiting).sort((a, b) => (dueOf(a) ?? 1e15) - (dueOf(b) ?? 1e15) || (b.publishedAt || 0) - (a.publishedAt || 0));
    const today = filterItems(active, { status: 'active', kind: 'event', since: isoTime(now), until: 'today' }, now).sort((a, b) => a.extra.startsAt - b.extra.startsAt);
    const top = brief.worthOpening.map((id) => byId.get(id)).filter(Boolean);
    const isMedia = ({ kind }) => kind === 'podcast' || kind === 'video';
    const list = (items) => items.slice(0, MAX_PICKS).map(summary);
    return [markContent({
      edition: brief.paragraphs.map(({ section, text: words, ids }) => ({ part: PARTS[section] || text(section, 40), text: text(words, 2_000), items: ids })),
      waitingForYou: { total: waiting.length, items: list(waiting) },
      today: { total: today.length, items: list(today) },
      reminders: { total: reminders.length, items: reminders.slice(0, MAX_PICKS).map(reminderView) },
      worthOpening: list(top.filter(({ kind }) => kind === 'reading')),
      listenAndWatch: list(top.filter(isMedia)),
      social: list(active.filter(({ kind, publishedAt }) => kind === 'social' && publishedAt >= now - DAY_MS)),
    })];
  }
}
