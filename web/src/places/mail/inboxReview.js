import { mailKind, mailRuns } from './kinds.js';
import { compareInboxPriority, groupMail, HELD_KINDS, inboxConversation as conversationOf, inboxItemsOf, inboxOf, isPlain, shownSources } from './list.js';
import { highlightRows, inboxLookOf } from './highlights.js';
import { buildTrackingModel } from './trackingRoute.js';
import { inboxGroupingOf } from './groupBy.js';
import { isInboxView } from './grouping.js';

const renderedGroups = new WeakMap();
const reviewInputs = new WeakMap();
const timeOrder = (a, b) => (b.publishedAt || 0) - (a.publishedAt || 0);
const manualChoice = (item) => [item.sectionChoice, item.pinned, item.lowered, item.private?.by, item.ruledBy].join('|');

/** `reading`: the person scrolled, selected or opened something since the list was last put in order (shared/listHold.js). */
export const newInboxReview = () => ({ records: new Map(), admitted: new Set(), reading: false, pendingSorted: 0 });

/** Use the same displayed groups for rendering, selection and group archive. */
export function displayedInboxGroups(state, items, now) {
  return renderedGroups.get(items) || groupMail(state, items, now);
}

export const isShownInGroups = (rows) => renderedGroups.has(rows);

/** Rows with the groups they are shown in, so that archive, selection and the keyboard use the same ones. */
export function keepGroups(rows, groups) {
  renderedGroups.set(rows, groups);
  return rows;
}

/** Where Importance puts the inbox, also while the list is grouped in another way. */
export const importanceGroups = (state) => (isInboxView(state) && inboxGroupingOf(state) === 'priority'
  ? displayedInboxGroups(state, state.visibleItems) : groupMail(state, inboxOf(state)));

/** Keep the rows already on screen while Archive removes its messages. Review the inbox again after it paints. */
export function removeArchivedInboxRows(rows, ids) {
  const groups = renderedGroups.get(rows);
  if (!groups) return null;
  // An "N similar" row stands for N-1 remaining messages that immediately take its place; recompute now.
  if (rows.some((row) => ids.has(row.id) && row.mail?.repeatCount > 1)) return null;
  const remaining = rows.filter(({ id }) => !ids.has(id));
  if (remaining.length === rows.length) return null;
  const visibleGroups = groups.flatMap((group) => {
    const items = group.items.filter(({ id }) => !ids.has(id));
    if (!items.length) return [];
    return [items.length === group.items.length ? group : { ...group, items }];
  });
  renderedGroups.set(remaining, visibleGroups);
  return remaining;
}

export function alertRunOf(state, id) {
  if (state.section !== 'mail' || state.statusFilter !== 'active' || state.query?.trim() || !state.visibleItems) return [];
  const alerts = displayedInboxGroups(state, state.visibleItems).filter(({ section }) => section === 'knowing')
    .flatMap(({ items }) => items).filter((item) => mailKind(item) === 'alert');
  return mailRuns(alerts, 'alert').find((run) => run.some((item) => item.id === id)) || [];
}

/** The active mailbox and its heads, shared by the fresh lanes and held review. */
function indexedMailbox(state, previous) {
  const active = inboxItemsOf(state);
  const entries = active.map((item, index) => {
    const thread = conversationOf(item);
    const at = item.publishedAt || 0;
    const saved = previous?.entries[index];
    return saved?.item === item && saved.thread === thread && saved.at === at && saved.id === item.id
      ? saved : { item, thread, at, id: item.id, index };
  });
  if (previous && entries.length === previous.entries.length && entries.every((entry, index) => entry === previous.entries[index])) return previous;

  const current = new Map();
  const heads = new Map();
  for (const entry of entries) {
    current.set(entry.id, entry.item);
    const newest = heads.get(entry.thread);
    if (!newest || entry.at > newest.at) heads.set(entry.thread, entry);
  }
  // Choose by date, then by the winning message's original position, including equal timestamps.
  const live = [...heads.values()].sort((a, b) => b.at - a.at || a.index - b.index).map(({ item }) => item);
  const latestByThread = new Map(live.map((item) => [conversationOf(item), item]));
  return { entries, current, live, latestByThread };
}

/** Track presentation only. Search, other folders, and the reader use current mailbox data. */
export function inboxReviewRows(state, now = Date.now(), { full = false } = {}) {
  const review = state.mail.inboxReview;
  if (!review) return groupMail(state, inboxOf(state), now).flatMap(({ items }) => items);
  let mailbox;
  let laneCache;
  if (full) {
    // The uncached review is also the reference for comparing incremental transitions.
    const live = inboxOf(state);
    mailbox = {
      live,
      current: new Map(inboxItemsOf(state).map((item) => [item.id, item])),
      latestByThread: new Map(live.map((item) => [conversationOf(item), item])),
    };
  } else {
    const saved = reviewInputs.get(review);
    mailbox = indexedMailbox(state, saved?.mailbox);
    laneCache = saved?.laneCache || new WeakMap();
    if (mailbox !== saved?.mailbox) reviewInputs.set(review, { mailbox, laneCache });
  }
  const { live, current, latestByThread } = mailbox;
  const fresh = groupMail(state, live, now, { laneCache });

  const scope = JSON.stringify([state.mail.account, isPlain(state), [...(shownSources(state) || [])].sort()]);
  if (review.scope !== scope) Object.assign(review, { scope, records: new Map(), admitted: new Set(), ready: false });
  const records = review.records;
  const priority = fresh.find(({ id }) => id === 'matters');
  // Newly arrived messages in Needs a reply appear immediately at the top of Needs a reply without reordering
  // what is already there (unless the reader is currently open on an older message in the same conversation).
  // Reranked existing conversations (already in `records`) still wait for a deliberate reveal ("Show N new").
  const selected = state.openedId === state.selectedId ? current.get(state.selectedId) : undefined;
  const selectedThread = selected ? conversationOf(selected) : null;
  const autoPriority = (priority?.items || []).filter((item) => {
    if (records.has(item.id) || review.admitted.has(item.id)) return false;
    if (selected && selectedThread === conversationOf(item) && selected.id !== item.id) return false;
    return true;
  });
  const autoPriorityIds = new Set(autoPriority.map(({ id }) => id));
  const autoPriorityThreads = new Set(autoPriority.map(conversationOf));
  // Newly sorted out of "Not sorted yet" is offered by "Update list", not counted as new here.
  const incoming = (priority?.items || []).filter(({ id }) =>
    !autoPriorityIds.has(id) && !['matters', 'new'].includes(records.get(id)?.group.id) && !review.admitted.has(id));
  // Before the person touches the list, newly sorted conversations take their places at once.
  const placeSorted = !review.reading || review.reveal === 'sorted';
  let pendingSorted = 0;
  let pendingSortedFavourites = 0;
  const acceptAll = review.reveal === 'all' || !review.ready;
  const acceptPriority = review.reveal === 'priority';
  const keepReader = selected && latestByThread.get(selectedThread)?.id !== selected.id;
  const openingArrival = !acceptAll && selected && !keepReader && state.revealId === selected.id
    && !records.has(selected.id) && fresh.some(({ items }) => items.some(({ id }) => id === selected.id));
  const readerGroup = keepReader ? records.get(selected.id)?.group || groupMail(state, [selected], now)[0] : null;
  const groups = new Map();
  const priorityIds = new Set(incoming.map(({ id }) => id));
  const priorityThreads = new Set(incoming.map(conversationOf));
  const existingMattersRank = new Map((review.mattersOrder || []).map((id, index) => [id, index]));
  const promotedFrom = new Map();
  const freshById = new Map(fresh.flatMap((group) => group.items.map((item) => [item.id, item])));
  const withRepeat = (item) => {
    const freshItem = freshById.get(item.id);
    if (!freshItem?.mail?.repeatCount || item.mail?.repeatCount === freshItem.mail.repeatCount) return item;
    return { ...item, mail: { ...item.mail, repeatCount: freshItem.mail.repeatCount, repeatIds: freshItem.mail.repeatIds } };
  };
  const recordedThreads = new Map();
  const dropOlderInThread = (item) => {
    const thread = conversationOf(item);
    if (full) {
      for (const [otherId] of records) {
        const other = current.get(otherId);
        if (otherId !== item.id && other && conversationOf(other) === thread) records.delete(otherId);
      }
      return;
    }
    const ids = recordedThreads.get(thread);
    if (Array.isArray(ids)) {
      for (const id of ids) if (id !== item.id) records.delete(id);
    } else if (ids !== undefined && ids !== item.id) records.delete(ids);
    recordedThreads.set(thread, item.id);
  };
  const put = (group, item, previous) => {
    const decorated = withRepeat(item);
    dropOlderInThread(decorated);
    const { items: _items, ...layout } = group;
    const { group: kind, category, ask, line, summary } = decorated.mail || {};
    const display = !decorated.private && (previous
      ? {
        ...previous,
        mail: {
          ...previous.mail,
          line: previous.mail?.line || line,
          summary: previous.mail?.summary || summary,
        },
      }
      : { why: decorated.why, gist: decorated.gist, mail: { group: kind, category, ask, line, summary } });
    records.set(decorated.id, {
      group: layout,
      display,
      choice: manualChoice(decorated),
      anchored: Boolean(previous?.anchored),
      repeatIds: Array.isArray(decorated.mail?.repeatIds) ? [...decorated.mail.repeatIds] : null,
    });
    if (!groups.has(layout.id)) groups.set(layout.id, { ...layout, items: [] });
    groups.get(layout.id).items.push(previous && !decorated.private ? {
      ...decorated, why: previous.why, gist: previous.gist,
      mail: { ...decorated.mail, group: previous.mail?.group, category: previous.mail?.category, ask: previous.mail?.ask, line: display.mail?.line, summary: display.mail?.summary },
    } : decorated);
  };

  if (acceptAll) {
    review.admitted.clear();
    records.clear();
  }
  if (!acceptAll) {
    const byId = new Map(fresh.flatMap((group) => group.items.map(({ id }) => [id, group])));
    const knownHeads = new Map();
    for (const item of current.values()) {
      if (!records.has(item.id)) continue;
      const thread = conversationOf(item);
      // Archived records stay in the review for Undo. Only index records still in this inbox.
      const ids = recordedThreads.get(thread);
      if (Array.isArray(ids)) ids.push(item.id);
      else recordedThreads.set(thread, ids === undefined ? item.id : [ids, item.id]);
      const previous = knownHeads.get(thread);
      if (!previous || timeOrder(item, previous) < 0) knownHeads.set(thread, item);
    }
    if (selected && (openingArrival || records.has(selected.id))) knownHeads.set(conversationOf(selected), selected);
    // A repeated record that another row stands for ("5 similar") is not a row of its own, even if it was one for a
    // moment, as while its run was archived and brought back by Undo.
    const standsFor = new Map(fresh.flatMap(({ items }) => items.flatMap((row) => (row.mail?.repeatIds || []).map((id) => [id, row.id]))));
    const promotedRepeats = [];
    for (const [id, saved] of [...records.entries()]) {
      const item = current.get(id);
      if (!item) {
        saved.display = null;
        if (Array.isArray(saved.repeatIds)) {
          const replacementId = saved.repeatIds
            .map((rid) => standsFor.get(rid) || (freshById.has(rid) ? rid : null))
            .find((lid) => lid && lid !== id && current.has(lid) && !records.has(lid));
          if (replacementId) {
            const replacement = freshById.get(replacementId) || current.get(replacementId);
            const replacementGroup = byId.get(replacementId) || saved.group;
            if (replacement && replacementGroup) {
              promotedRepeats.push({ fromId: id, group: replacementGroup, item: replacement });
            }
          }
        }
        continue;
      }
      const lead = standsFor.get(id);
      if (lead && lead !== id && records.has(lead)) {
        records.delete(id);
        continue;
      }
      const thread = conversationOf(item);
      if (knownHeads.get(thread) !== item) continue;
      const newest = latestByThread.get(thread);
      // If this row was previously kept anchored only because it was selected, promote to the newest message once unselected.
      if (saved.anchored && item !== selected && newest && newest.id !== item.id) {
        records.delete(id);
        const newestGroup = byId.get(newest.id);
        if (newestGroup) put(newestGroup, newest);
        continue;
      }
      if (autoPriorityThreads.has(thread)) {
        records.delete(id);
        continue;
      }
      if (acceptPriority && priorityThreads.has(thread)) {
        // Keep an open reply anchored to the same message while it is selected, without permanently suppressing the new reply.
        if (item === selected && !priorityIds.has(id)) put(priority, item, { ...saved.display, anchored: true });
        else records.delete(id);
        continue;
      }
      const group = byId.get(id);
      if (group && saved.group.id === 'new' && group.id !== 'new') {
        if (placeSorted) {
          put(group, item);
          continue;
        }
        pendingSorted += 1;
        if (item.personFavourite) pendingSortedFavourites += 1;
      }
      if (group && (saved.choice !== manualChoice(item) || (saved.group.id === 'matters' && group.id !== 'matters'))) put(group, item);
      else put(saved.group, item, saved.display);
    }
    const alreadyShownThreads = new Set([...groups.values()].flatMap(({ items }) => items.map(conversationOf)));
    for (const { fromId, group, item } of promotedRepeats) {
      if (alreadyShownThreads.has(conversationOf(item))) continue;
      alreadyShownThreads.add(conversationOf(item));
      promotedFrom.set(item.id, fromId);
      if (existingMattersRank.has(fromId) && !existingMattersRank.has(item.id)) {
        existingMattersRank.set(item.id, existingMattersRank.get(fromId));
      }
      put(group, item);
    }
  }
  if (keepReader && acceptAll) {
    put(readerGroup, selected, { why: selected.why, gist: selected.gist, mail: selected.mail, anchored: true });
  }
  const represented = new Set([...groups.values()].flatMap(({ items }) => items.map(conversationOf)));
  for (const group of fresh) {
    // A conversation filed in a quiet section below takes its place at once: nothing above moves, and Just in shows it.
    const isQuiet = group.section === 'held' && group.id !== 'new';
    for (const item of group.items) {
      const isOpenedArrival = openingArrival && item.id === selected.id;
      const isAutoPriority = autoPriorityIds.has(item.id);
      if (!acceptAll && !isQuiet && !isOpenedArrival && !isAutoPriority && !(acceptPriority && priorityIds.has(item.id))) continue;
      if (represented.has(conversationOf(item))) {
        if (acceptPriority && selected && conversationOf(selected) === conversationOf(item)) review.admitted.add(item.id);
        continue;
      }
      put(group, item);
    }
  }
  // Once the user moves away from an older anchored message, never keep its newer sibling suppressed in `admitted`.
  for (const id of [...review.admitted]) {
    const admittedItem = current.get(id);
    if (!admittedItem || !selected || conversationOf(admittedItem) !== conversationOf(selected) || selected.id === id) {
      review.admitted.delete(id);
    }
  }

  const order = ['all', 'matters', 'recent', 'reading', 'new', 'earlier', ...HELD_KINDS.map(({ id }) => id), 'older'];
  const shown = order.flatMap((id) => groups.has(id) ? [groups.get(id)] : []);
  for (const group of shown) {
    if (group.id === 'all') continue;
    if (group.id === 'matters' && !acceptAll && existingMattersRank.size) {
      // Newly arrived replies prepend at the top of Needs a reply; rows already shown keep their held order.
      group.items.sort((a, b) => {
        const ra = existingMattersRank.get(a.id);
        const rb = existingMattersRank.get(b.id);
        if (ra !== undefined && rb !== undefined) return ra - rb;
        if (ra === undefined && rb !== undefined) return -1;
        if (ra !== undefined && rb === undefined) return 1;
        return timeOrder(a, b);
      });
    } else {
      group.items.sort(['recent', 'earlier'].includes(group.id) ? compareInboxPriority : timeOrder);
    }
  }
  if (acceptPriority) {
    const matters = groups.get('matters')?.items || [];
    review.revealedThrough = matters.findLastIndex((item) => priorityThreads.has(conversationOf(item))) + 1;
  }
  const mattersIds = (groups.get('matters')?.items || []).map(({ id }) => id);
  if (acceptAll || !Array.isArray(review.mattersOrder) || !review.mattersOrder.length) {
    review.mattersOrder = mattersIds;
  } else {
    // Keep archived Needs-a-reply IDs in their saved slots while they stay in `records` so Undo (Z)
    // restores them to their old place instead of prepending them at the top as new arrivals.
    const keptOld = review.mattersOrder.filter((id) => records.has(id) && records.get(id)?.group?.id === 'matters');
    const keptSet = new Set(keptOld);
    const newlyAdded = mattersIds.filter((id) => !keptSet.has(id));
    const nextOrder = [...keptOld];
    const prepended = [];
    for (const id of newlyAdded) {
      const leadId = promotedFrom.get(id);
      const leadIdx = leadId ? nextOrder.indexOf(leadId) : -1;
      if (leadIdx >= 0) nextOrder.splice(leadIdx + 1, 0, id);
      else prepended.push(id);
    }
    review.mattersOrder = [...prepended, ...nextOrder];
  }
  const rows = shown.flatMap(({ items }) => items);
  renderedGroups.set(rows, shown);
  review.ready ||= state.ready && (inboxLookOf(state) !== 'inbox' || isPlain(state) || fresh.some(({ id }) => id !== 'new') || Boolean(state.openedId));
  review.pendingPriority = acceptAll || acceptPriority ? 0 : incoming.length;
  review.pendingSorted = acceptAll ? 0 : pendingSorted;
  // What waits from favourites, for the list that shows only them.
  review.pendingFavourites = review.pendingPriority && incoming.filter((item) => item.personFavourite).length;
  review.pendingSortedFavourites = acceptAll ? 0 : pendingSortedFavourites;
  const shownIds = new Set();
  for (const row of rows) {
    shownIds.add(row.id);
    if (Array.isArray(row.mail?.repeatIds)) {
      for (const id of row.mail.repeatIds) shownIds.add(id);
    }
  }
  const routedIds = isPlain(state) ? null : buildTrackingModel(state, now).routedIds;
  const pending = live.filter(({ id }) => !shownIds.has(id) && !review.admitted.has(id) && !routedIds?.has(id));
  if (!acceptAll && rows.length === 0 && pending.length > 0) {
    review.reveal = 'all';
    return inboxReviewRows(state, now, { full });
  }
  review.pendingArrivals = pending.length;
  review.pendingHighlights = highlightRows(pending, null, now).length;
  review.reveal = null;
  return rows;
}
