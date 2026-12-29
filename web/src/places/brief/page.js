import { mailRequestDeadline } from '../../shared/importance.js';
import { createRelatedStories } from '../../shared/relatedStories.js';
import { isTopPlace } from '../../shared/feed-decision.js';
import { memoOf } from './memo.js';
import { choicesOf, partsOf } from './parts.js';
import { importantMail, worthReadingMail } from '../mail/list.js';
import { buildTrackingModel } from '../mail/trackingRoute.js';
import { isFeedItem } from '../feed/edition.js';
import { isNeedInMissed, missedShownIds, overviewMissed } from './missed.js';

export const isBriefSource = (item) => item.kind === 'mail' || item.kind === 'event' || isFeedItem(item);

// The full page follows current pins, even when Brief has frozen an earlier edition.
export function pinnedItems(state) {
  return state.items.filter((item) => item.pinned && isBriefSource(item))
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export const isBriefPin = (item) => Boolean(item.pageView?.pinned ?? item.pinned);

const DAY_STARTS_HOUR = 4;

/** Current Brief day (YYYY-MM-DD), starting at 04:00 local time so late evenings belong to the day before. */
export function briefDayNow(now = Date.now()) {
  const date = new Date(now);
  const adjusted = date.getHours() < DAY_STARTS_HOUR
    ? new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1)
    : date;
  const y = adjusted.getFullYear();
  const m = String(adjusted.getMonth() + 1).padStart(2, '0');
  const d = String(adjusted.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Whether an item was added to today's Brief (today only, expires at the next day's Brief). */
export function isAddedToday(item, now = Date.now()) {
  if (!item || item.pinned) return false;
  const day = item.pageView && 'briefDay' in item.pageView ? item.pageView.briefDay : item.briefDay;
  return typeof day === 'string' && day.length === 10 && day >= briefDayNow(now);
}

/** Today, as the short page. Searching and the other filters look at everything. */
export function isOnShortPage(state) {
  return Boolean(state.frontPage) && state.section === 'today' && state.statusFilter === 'active' && !state.query.trim();
}

/** What asks something of the person now, first what is due. A line goes away by itself when its time is over. */
function needsNow({ server }, now) {
  const waiting = server?.mail?.needAttention || 0;
  const accounts = { id: 'accounts', kind: 'source', title: waiting === 1 ? 'One account needs your attention' : `${waiting} accounts need your attention`, detail: 'Sign in again to see what is new there.', open: 'mail' };
  return [...(server?.needs || []).filter(({ until = Infinity }) => until > now), ...(waiting ? [accounts] : [])];
}

const isBriefPriority = ({ kind, priority, messageId }) => ['mail', 'event', 'reminder'].includes(kind)
  || (Boolean(messageId) && priority === 'urgent' && (kind === 'question' || kind === 'alert'));

/** The parts of the page. Every item is in one of them only, in the order in which they stand. */
export function splitPage(state, now = Date.now()) {
  const { items, frontPage } = state;
  const pageIds = new Set([...frontPage.top, ...frontPage.more]);
  // What another agent changed stays where it is on this page. The next one follows the change.
  const isPinned = isBriefPin;
  const isAdded = (item) => !isPinned(item) && isAddedToday(item, now);
  const isBriefKept = (item) => isPinned(item) || isAdded(item);
  const active = new Map();
  const open = new Map();
  for (const item of items) {
    if (!isBriefSource(item)) continue;
    const kept = isBriefKept(item);
    if (item.storyLead && !kept) continue;
    const status = pageIds.has(item.id) || kept ? item.pageView?.status ?? item.status : item.status;
    if (status !== 'active') continue;
    // The person's own reminders still count as open. A pin or today's add also survives a hide rule.
    open.set(item.id, item);
    if (!item.hiddenBy || kept) active.set(item.id, item);
  }
  const missed = missedShownIds(state);
  const showNeeds = !choicesOf(state)?.parts?.hidden?.includes('needs');
  const needs = needsNow(state, now)
    .filter(line => line.kind === 'source' || (showNeeds && isBriefPriority(line)))
    .filter(({ item, kind }) => !item || kind === 'reminder' || open.has(item))
    .filter((line) => !isNeedInMissed(line, missed));
  const needed = new Set(needs.filter(({ kind }) => kind !== 'reminder').map(({ item }) => item).filter(Boolean));
  const bySort = (a, b) => a.sortOrder - b.sortOrder;
  const byPinThenSort = (a, b) => (isPinned(b) ? 1 : 0) - (isPinned(a) ? 1 : 0) || bySort(a, b);
  const pinned = [...active.values()].filter((item) => isBriefKept(item) && !needed.has(item.id)).sort(byPinThenSort);
  const midnight = new Date(now).setHours(24, 0, 0, 0);
  const isToday = ({ id, kind, extra }) => kind === 'event' && !needed.has(id) && !missed.itemIds.has(id) && extra?.startsAt < midnight && (extra.endsAt ?? extra.startsAt) > now;
  const today = [...active.values()].filter((item) => isToday(item) && !isBriefKept(item)).sort((a, b) => a.extra.startsAt - b.extra.startsAt);
  const take = (ids) => ids.map((id) => active.get(id)).filter((item) => item && isFeedItem(item) && !isBriefKept(item) && !item.lowered && !needed.has(item.id) && !missed.itemIds.has(item.id) && !today.includes(item));
  const top = take(frontPage.top);
  const more = take(frontPage.more);
  const shown = new Set([...pinned, ...today, ...top, ...more]);
  const rest = [...active.values()].filter((item) => !shown.has(item) && !needed.has(item.id) && !missed.itemIds.has(item.id)).sort(bySort);
  return { needs, needed: [...needed].map((id) => open.get(id)), pinned, today, top, more, rest };
}

/** Whether an item has its own place on the front page, and so stands for its event there. */
export function isOnPage(state, id) {
  const { needed, pinned, top, more } = splitPage(state);
  return [...needed, ...pinned, ...top, ...more].some((item) => item.id === id);
}

/** Whether an item is already shown in today's Brief (Needs you, Pinned/Added, today's events, or feed picks). */
export function isInBrief(state, item, now = Date.now()) {
  if (!item) return false;
  if (!isBriefSource(item)) return false;
  if (item.pinned || isAddedToday(item, now)) return true;
  if (state.frontPage) {
    const { needed, pinned, today, top, more } = splitPage(state, now);
    return [...needed, ...pinned, ...today, ...top, ...more].some((one) => one.id === item.id);
  }
  return item.status === 'active' && item.priority === 'lifted';
}

/** Numbers for the end of the page. */
export function describePage(state) {
  if (!state.frontPage) return null;
  const { needs, pinned, today, top, more, rest } = splitPage(state);
  const ids = new Set([...state.frontPage.top, ...state.frontPage.more]);
  const known = state.items.filter((item) => ids.has(item.id));
  const left = needs.length + [...pinned, ...top, ...more].filter(({ status }) => status === 'active').length;
  return {
    left,
    finished: known.filter((item) => item.status !== 'active').length,
    rest: rest.length,
    groups: { needs, pinned, today, top, more, rest },
  };
}

/** A new morning is that of the browser, which can be somewhere else than the server. */
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The lines of "Needs you". Without a front page the items stand in their own parts, so only the other lines are left. */
export const needsOf = (state) => {
  const missed = missedShownIds(state);
  const lines = state.page?.groups.needs || needsNow(state, Date.now());
  return lines.filter((line) => !isNeedInMissed(line, missed));
};

/** Shared by the Brief and its keyboard sequence. */
export function feedGroupsOf(items) {
  return [
    { id: 'read', label: 'Read', icon: 'reading', items: items.filter(({ kind }) => kind === 'reading' || kind === 'social') },
    { id: 'watch', label: 'Watch', icon: 'video', items: items.filter(({ kind }) => kind === 'video') },
    { id: 'listen', label: 'Listen', icon: 'podcast', items: items.filter(({ kind }) => kind === 'podcast') },
  ].filter((group) => group.items.length > 0);
}

function inEditionOrder(items, ids) {
  if (!ids?.length) return items;
  const byId = new Map(items.map((item) => [item.id, item]));
  const known = new Set(ids);
  return [...ids.map((id) => byId.get(id)).filter(Boolean), ...items.filter(({ id }) => !known.has(id))];
}

export function briefOverview(state, groups = state.page?.groups, now = Date.now(), { includeRelated = true, designed = false } = {}) {
  const hidden = new Set(partsOf(state).filter(({ isHidden }) => isHidden).map(({ id }) => id));
  const shown = (id) => !hidden.has(id);
  const active = new Map(state.items.filter((item) => isBriefSource(item) && (!item.storyLead || item.pinned || isAddedToday(item, now)) && !item.hiddenBy && !item.lowered && (item.pageView?.status ?? item.status) === 'active').map((item) => [item.id, item]));
  const routed = designed ? buildTrackingModel(state, now).routedIds : null;
  const isExpired = item => item?.kind === 'mail' && mailRequestDeadline(item)?.at <= now;
  const missed = overviewMissed(state).filter(entry => !designed || entry.kind !== 'mail'
    || !isExpired(state.items.find(item => item.id === entry.itemIds?.[0])));
  const used = new Set(missed.flatMap((entry) => entry.itemIds || []));
  const dismissedMail = new Set(designed ? state.server?.brief?.dismissedMailIds : []);
  const isDismissedMail = id => dismissedMail.has(id) || (designed && state.missedDismissed?.[`mail:${id}`]);
  const needs = [];
  const remindersInNeeds = new Set(missed.filter(({ kind }) => kind === 'reminder').map(({ id }) => id));
  for (const line of shown('needs') ? needsOf(state) : []) {
    if (!isBriefPriority(line)) continue;
    const item = line.item && active.get(line.item);
    if (line.item && !item && line.kind !== 'reminder') continue;
    if (item?.kind === 'mail' && (isDismissedMail(item.id) || routed?.has(item.id) || (designed && isExpired(item)))) continue;
    if (item && used.has(item.id) && line.kind !== 'reminder') continue;
    if (!item && !line.open && !line.actions?.length && !line.messageId) continue;
    if (item && line.kind !== 'reminder') used.add(item.id);
    if (line.kind === 'reminder') remindersInNeeds.add(line.id);
    needs.push(line.kind === 'reminder' ? { ...line, item: undefined } : line);
  }

  const attention = inEditionOrder([
    ...missed.map((entry) => ({ id: entry.id, entry })),
    ...needs.map((line) => ({ id: line.id, line })),
  ], state.briefEditionOrder?.attention);
  const eligibleMail = designed && shown('needs') ? (state.waitingMail ?? importantMail(state, now).filter(item => !item.lowered && !isDismissedMail(item.id))) : [];
  for (const item of eligibleMail) used.add(item.id);
  const take = (items) => (items || []).filter((item) => {
    if (!isBriefSource(item) || item.hiddenBy || item.lowered || used.has(item.id)) return false;
    used.add(item.id);
    return true;
  });
  const remaining = [...active.values()];
  const events = shown('today') ? take(groups?.today ?? remaining.filter((item) => item.kind === 'event'
    && item.extra?.startsAt < new Date(now).setHours(24, 0, 0, 0)
    && (item.extra.endsAt ?? item.extra.startsAt) > now)
    .sort((a, b) => a.extra.startsAt - b.extra.startsAt)) : [];
  // Reserve every pin before limiting the preview so overflow cannot repeat in picks.
  const kept = shown('pinned') ? take(groups?.pinned ?? remaining.filter((item) => item.pinned || isAddedToday(item, now))) : [];
  const pinned = [...kept.filter(isBriefPin).slice(0, 3), ...kept.filter((item) => !isBriefPin(item))];
  const lifted = () => remaining.filter((item) => item.priority === 'lifted' || item.forYouPick);
  // The one-page Brief fills as sorting goes on: the held page first, so nothing on it moves, then the Feed's top
  // (its one decision, feed-decision.js) in the Feed's order. A new person's first page is held before anything is
  // sorted, and a new page comes only when the person asks.
  const feedTop = () => remaining.filter((item) => (item.feedPlace ? isTopPlace(item.feedPlace) : item.priority === 'lifted' || item.forYouPick))
    .sort((a, b) => (a.feedPlace?.rank ?? Infinity) - (b.feedPlace?.rank ?? Infinity));
  // The one-page Brief takes the Feed's top as the page holds it (state.js, syncBoardPicks): never the first front page,
  // which a new person gets before anything is sorted and which a live page keeps until the person asks for the next.
  const byId = designed && state.briefPicks ? new Map(state.items.map((item) => [item.id, item])) : null;
  const held = byId ? state.briefPicks.ids.map((id) => byId.get(id)).filter(Boolean) : null;
  const feed = shown('picks') ? take((held || (groups ? [...groups.top, ...groups.more, ...(designed ? feedTop() : [])] : lifted()))
    .filter((item) => isFeedItem(item) && !item.lowered)) : [];
  const known = new Map(state.items.flatMap((item) => [item.id, item.externalId].filter(Boolean).map((id) => [id, item])));
  const catchUp = state.server?.brief?.catchUp;
  const catchUpItems = shown('picks') && catchUp?.id === 'catch-up' && Array.isArray(catchUp.items)
    ? catchUp.items.filter(({ id, externalId, kind }) => {
      if (kind !== 'mail' && kind !== 'feed') return false;
      const item = known.get(id) || known.get(externalId);
      if (used.has(id) || used.has(externalId)) return false;
      if (item && (used.has(item.id) || item.private || item.hiddenBy || item.lowered || item.status !== 'active')) return false;
      if (item) used.add(item.id);
      return true;
    }) : [];
  const mailCandidates = shown('picks') ? worthReadingMail(state, now)
    .filter((item) => !item.private && !item.hiddenBy && !used.has(item.id) && !routed?.has(item.id)) : [];
  const mail = take(inEditionOrder(mailCandidates, state.briefEditionOrder?.mail).slice(0, 3));
  const rest = (groups?.rest || []).filter((item) => !used.has(item.id)
    && (item.kind !== 'event' || shown('today')) && (!isFeedItem(item) || shown('picks')));
  const leadId = attention[0]?.entry?.itemIds?.[0] || attention[0]?.line?.item;
  const lead = active.get(leadId);
  const pool = includeRelated && shown('picks') && lead ? remaining.filter((item) => isFeedItem(item) && !item.read
    && (!state.feedParts?.length || state.feedParts.includes(item.kind))) : [];
  const related = pool.length
    ? createRelatedStories(pool)(lead, { limit: 1, exclude: new Set([...used, ...(state.restOpen ? rest.map(({ id }) => id) : [])]) })[0]
    : null;
  return { attention, remindersInNeeds, events, pinned, feed, mail, catchUpItems, rest, related, shown, eligibleMail };
}

export function briefItemsInOrder(state) {
  const groups = splitPage(state);
  const overview = briefOverview({ ...state, page: { groups } }, groups, Date.now(), { includeRelated: false });
  const { stories, later } = memoOf(state, overview.feed);
  const picks = choicesOf(state)?.feedGrouping === 'list' ? later : feedGroupsOf(later).flatMap(({ items }) => items);
  const byId = new Map(state.items.map((item) => [item.id, item]));
  return [
    ...overview.attention.map(({ line }) => byId.get(line?.item)).filter(Boolean),
    ...overview.pinned, ...stories.flat(), ...overview.events, ...overview.mail, ...picks, ...(state.restOpen ? overview.rest : []),
  ];
}
