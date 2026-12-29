/** Which items report one event, on the list of now. The comparison itself is in event-groups.mjs. */
import { EVENT_WINDOW_MS, groupReports, hasEventBodySupport, matchReports } from './event-groups.mjs';
import { isItemOpenForAgent } from './agent-first.mjs';
import { hasStoryBody } from '../../story-evidence.mjs';
import { forgetInEvents } from './forget.mjs';
import { SENT_KINDS } from './limits.mjs';
import { itemText } from './prompt.mjs';

/** @param {import('./index.mjs').Desk} desk */
export function createEvents(desk) {
  const { store, now, data } = desk;

  const isPublic = (raw) => Boolean(raw) && SENT_KINDS.includes(raw.kind || 'reading');
  const toReport = (raw) => ({
    id: raw.id, kind: raw.kind || 'reading', source: desk.learning.sourceKey(raw), title: raw.title, excerpt: raw.excerpt || raw.body || '', publishedAt: raw.publishedAt,
  });

  /** @param {(id: string) => boolean} isGone */
  const forgetEvents = (isGone) => forgetInEvents(data, isGone);

  function forgetOldEvents() {
    const oldest = now() - EVENT_WINDOW_MS;
    for (const [id, at] of Object.entries(data.finished)) if (at < oldest) delete data.finished[id];
    data.judged = data.judged.filter(({ at }) => at >= oldest);
  }

  /**
   * Finds the reports of one event among these items and puts `lead` and `nextLead` on their entries.
   * @param {{ raw: any, entry: any, points: number }[]} found   Public items, newest order does not matter
   */
  function groupEvents(found) {
    const oldest = now() - EVENT_WINDOW_MS;
    const onPage = new Set(data.page ? [...data.page.top, ...data.page.more] : []);
    const isFinished = (id) => data.finished[id] >= oldest;
    const recent = found.filter(({ raw, entry }) => entry.publishedAt >= oldest || onPage.has(raw.id) || isFinished(raw.id));
    const listed = new Set(recent.map(({ raw }) => raw.id));
    // The list for clients holds only the last finished items.
    const unlisted = Object.keys(data.finished).filter((id) => !listed.has(id) && isFinished(id)).map((id) => desk.items.getItem(id)).filter(isPublic);
    desk.matches = matchReports([...recent.map(({ raw }) => toReport(raw)), ...unlisted.map(toReport)], desk.matches);

    // What the person sees or chose comes first, then the source they like best, the fullest text and the earliest.
    const step = ({ raw, entry }) =>
      (onPage.has(raw.id) && !entry.isLowered ? 0 : isFinished(raw.id) || entry.isKept ? 1 : entry.isOpen ? 2 : 3);
    const length = ({ raw }) => Math.max(raw.body?.length || 0, raw.excerpt?.length || 0);
    const order = recent.map((one) => ({ ...one, step: step(one), length: length(one) }))
      .concat(unlisted.map((raw) => ({ raw, entry: raw, points: 0, step: 1, length: 0 })))
      .sort((a, b) => a.step - b.step || b.points - a.points || b.length - a.length || a.raw.publishedAt - b.raw.publishedAt || (a.raw.id < b.raw.id ? -1 : 1))
      .map(({ raw }) => raw.id);
    const options = { order, judgements: data.judged, isFree: (lead, id) => isFinished(lead) && Boolean(data.results[id]?.adds) };
    // Two items that are on the page both stay there. The next page shows one of them.
    const members = groupReports(desk.matches, { ...options, fixed: onPage });
    const next = onPage.size ? groupReports(desk.matches, options) : members;
    const leadsOf = (all) => new Map([...all].flatMap(([lead, ids]) => ids.map((id) => [id, lead])));
    desk.groups = { members, leads: leadsOf(members) };
    const nextLeads = leadsOf(next);

    const entries = new Map(recent.map(({ entry }) => [entry.id, entry]));
    for (const entry of entries.values()) {
      entry.lead = desk.groups.leads.get(entry.id);
      entry.nextLead = nextLeads.get(entry.id);
      entry.isFollowUp = isFinished(entry.lead) && !data.results[entry.id]?.at;
    }
    for (const [lead, ids] of next) {
      const entry = entries.get(lead);
      if (!entry) continue;
      const others = ids.map((id) => entries.get(id)).filter(Boolean);
      entry.sources = Math.max(entry.sources, new Set([entry, ...others].map(({ source }) => source)).size);
      // A fresh report keeps an event as high as it would be on its own.
      const open = others.filter(({ isOpen }) => isOpen);
      entry.rank = Math.max(entry.rank, ...open.map(({ rank: place }) => place));
      entry.rankWithout = Math.max(entry.rankWithout, ...open.map(({ rankWithout }) => rankWithout));
      entry.rankWithoutLinks = Math.max(entry.rankWithoutLinks, ...open.map(({ rankWithoutLinks }) => rankWithoutLinks));
    }
  }

  function storyEvents(items) {
    const candidates = new Map(items.filter(({ storyEvidence }) => storyEvidence).map((item) => [item.id, item]));
    const pairs = new Map();
    const raw = new Map();
    const oldest = now() - EVENT_WINDOW_MS;
    // Project direct pairs only, through both the current view and the worker's privacy door.
    for (const { at, ids, events } of data.judged) {
      if (at < oldest) continue;
      const visible = ids.filter((id) => {
        if (!candidates.has(id)) return false;
        if (!raw.has(id)) {
          const item = desk.items.getItem(id);
          raw.set(id, isItemOpenForAgent(item, { store }) ? item : null);
        }
        return raw.get(id);
      });
      const eventOf = new Map(events.flatMap((event) => event.map((id) => [id, event])));
      for (let i = 0; i < visible.length; i += 1) {
        const a = visible[i];
        for (let j = i + 1; j < visible.length; j += 1) {
          const b = visible[j];
          const same = eventOf.has(a) && eventOf.get(a) === eventOf.get(b);
          const [left, right] = [raw.get(a), raw.get(b)];
          const supported = same && hasStoryBody(left) && hasStoryBody(right)
            && hasEventBodySupport(itemText(left), itemText(right));
          const verdict = same ? (supported ? 'same' : null) : 'different';
          for (const [from, to] of [[a, b], [b, a]]) {
            if (!pairs.has(from)) pairs.set(from, new Map());
            pairs.get(from).set(to, verdict);
          }
        }
      }
    }
    return new Map([...pairs].map(([id, judgements]) => [id, {
      same: [...judgements].filter(([, verdict]) => verdict === 'same').map(([other]) => other),
      different: [...judgements].filter(([, verdict]) => verdict === 'different').map(([other]) => other),
    }]));
  }

  return { isPublic, forgetEvents, forgetOldEvents, groupEvents, storyEvents };
}
