import { timeWords } from '../../shared/itemTime.js';
import { bookingFacts, latestMailUpdates } from './designFacts.js';
import { buildTrackingModel, isAccountSecurityNotice } from './trackingRoute.js';
import { isSortedConversation, isSortingOff, mailSortPlace } from '../../shared/sorted.js';
import { sortingJobsOf } from '../../shared/sortingStatus.js';
import { collapseRepeatedRecords, isFreshReplyToPerson, isNoReply, isSelfNote, isSettledByPerson, mailKind } from './kinds.js';
import { mailImportance, mailRequestDeadline, sourceMailAction } from '../../shared/importance.js';
/** Which mail a list shows, and in which parts. */
import { matchesQuery } from '../../shared/lists.js';
import { displayedInboxGroups, inboxReviewRows, isShownInGroups, keepGroups } from './inboxReview.js';
import { highlightRows, inboxLookOf } from './highlights.js';
import { groupedInboxRows, inboxGroupingOf } from './groupBy.js';

export const BOXES = Object.freeze([
  { id: 'active', label: 'Inbox' },
  { id: 'later', label: 'Later' },
  { id: 'drafts', label: 'Drafts' },
  { id: 'sent', label: 'Sent' },
  { id: 'done', label: 'Archived' },
]);
/** Only offered while a rule hides something. */
const HIDDEN = { id: 'hidden', label: 'Hidden by rules' };
export const boxesIn = (state) => (state.statusFilter === 'hidden' || hiddenMail(state).length ? [...BOXES, HIDDEN] : BOXES);

/** What the server calls a list that is not made of items of the inbox. */
const ON_SERVER = { drafts: 'drafts', sent: 'sent', done: 'archive', folder: 'folder' };

export const accountsOf = (state) => state.server?.mail?.list || [];
export const isWithAgent = (account) => account.ai === 'agent';

/** The account the person chose. Nothing chosen means every account that is with the agent, together. */
export function chosenAccount(state) {
  const accounts = accountsOf(state);
  const chosen = accounts.find(({ source }) => source === state.mail.account);
  return chosen || (accounts.length && !accounts.some(isWithAgent) ? accounts[0] : null);
}

/** The accounts in view. Null when the server does not say which accounts there are. */
export function shownSources(state) {
  const accounts = accountsOf(state);
  const chosen = chosenAccount(state);
  if (chosen) return new Set([chosen.source]);
  return accounts.length ? new Set(accounts.filter(isWithAgent).map(({ source }) => source)) : null;
}

/** An account without an agent is an ordinary list. */
export const isPlain = (state) => Boolean(chosenAccount(state) && !isWithAgent(chosenAccount(state)));

/** What the person searches for, and where: a folder, one account, or all that are in view. */
export function mailSearch(state) {
  const words = state.query.trim();
  if (!words || state.section !== 'mail' || !state.mail.isOn) return null;
  const { folder } = state.mail;
  const isFolder = state.statusFilter === 'folder' && folder;
  const box = isFolder ? '' : ON_SERVER[state.statusFilter] || '';
  return { words, accounts: isFolder ? [folder.account] : [...(shownSources(state) || [])], folder: isFolder ? folder.path : '', ...(box ? { box } : {}) };
}

/** The list the server has to send, or null when the items of the page are enough. */
export function listQuery(state) {
  const search = mailSearch(state);
  if (search) return search.accounts.length ? String(new URLSearchParams([['words', search.words], ['folder', search.folder], ...(search.box ? [['box', search.box]] : []), ...search.accounts.map((account) => ['account', account])])) : null;
  const newest = state.statusFilter === 'active' && inboxLookOf(state) === 'newest' && !state.isReadOnly;
  const box = state.section === 'mail' && (newest ? 'inbox' : ON_SERVER[state.statusFilter]);
  if (!box || !state.mail.isOn) return null;
  const query = new URLSearchParams({ box });
  const account = box === 'folder' ? state.mail.folder?.account : chosenAccount(state)?.source;
  if (account) query.set('account', account);
  if (box === 'folder') query.set('folder', state.mail.folder.path);
  return String(query);
}

// Saved mail and mail added to the Brief can still be items after leaving the inbox.
const inInbox = ({ mail }) => mail?.box === undefined || mail.box === 'inbox';
const conversationByItem = new WeakMap();

export function inboxConversation(item) {
  const account = item.mail?.account;
  const conversation = item.mail?.conversation || item.id;
  const cached = conversationByItem.get(item);
  if (cached && cached.account === account && cached.conversation === conversation) return cached.key;
  const key = JSON.stringify([account, conversation]);
  conversationByItem.set(item, { account, conversation, key });
  return key;
}
const byTime = (a, b) => (b.publishedAt || 0) - (a.publishedAt || 0);
const hasFavouritePriority = (item) => Boolean(item.personFavourite && !item.lowered);
export const compareFavouritePriority = (a, b) => Number(hasFavouritePriority(b)) - Number(hasFavouritePriority(a));
export const compareInboxPriority = (a, b) => compareFavouritePriority(a, b) || byTime(a, b);

/** One row for each conversation: its newest message. */
function heads(items) {
  const seen = new Set();
  return [...items].sort(byTime).filter((item) => !seen.has(inboxConversation(item)) && seen.add(inboxConversation(item)));
}

/** The mail of the inbox that still waits, in every account that is in view. */
export function inboxItemsOf(state, status = 'active') {
  const sources = shownSources(state);
  return state.items.filter((item) => item.kind === 'mail' && !item.storyLead && inInbox(item) && !item.hiddenBy
    && item.status === status
    && !(status === 'active' && item.saved)
    && (!sources || !item.mail || sources.has(item.mail.account)));
}

export const inboxOf = (state, status = 'active') => heads(inboxItemsOf(state, status));

const hiddenMail = (state) => {
  const sources = shownSources(state);
  return heads(state.items.filter((item) => item.kind === 'mail' && inInbox(item) && item.hiddenBy && item.status === 'active' && (!sources || sources.has(item.mail?.account))));
};

/** Newest view always shows each conversation's newest message (including records routed to Tracking in Priority). */
function newestInboxItems(state) {
  return inboxOf(state);
}

/** The star is for mail the agent may read: nobody can be a favourite in a private account. It is drawn only here. */
export const canShowFavouriteSenders = (state) => state.section === 'mail' && state.statusFilter === 'active' && !isPlain(state);
export const isFavouriteSendersOnly = (state) => Boolean(state.mail?.favouritesOnly) && canShowFavouriteSenders(state);

/**
 * Only mail from people the person made a favourite ("Add to favourites" in the ··· menu, or in People). Mail that comes
 * straight from the mailbox has no such mark, so it is known by the address of one that has.
 */
function favouriteSendersOf(state, rows) {
  const addresses = new Set(state.items.filter((item) => item.kind === 'mail' && item.personFavourite).map(mailSenderKey).filter((key) => key.includes('@')));
  const isFavourite = (item) => Boolean(item.personFavourite) || addresses.has(mailSenderKey(item));
  const kept = rows.filter(isFavourite);
  if (!isShownInGroups(rows)) return kept;
  return keepGroups(kept, displayedInboxGroups(state, rows).flatMap(({ countText, label, ...group }) => {
    const items = group.items.filter(isFavourite);
    return items.length ? [{ ...group, items, ...(group.id === 'new' ? { moreLabel: () => `Show all ${items.length}` } : {}) }] : [];
  }));
}

export function visibleMail(state, now = Date.now()) {
  const rows = everyVisibleMail(state, now);
  return isFavouriteSendersOnly(state) ? favouriteSendersOf(state, rows) : rows;
}

function everyVisibleMail(state, now) {
  const { statusFilter } = state;
  const query = state.query.trim().toLowerCase();
  const key = listQuery(state);
  let items;
  if (query) return searchedMail(state, key, query);
  if (key) {
    const sources = shownSources(state);
    if (statusFilter === 'active' && !state.mail.lists[key]?.items) return latestMailUpdates(newestInboxItems(state, now)).sort(byTime);
    const listed = (state.mail.lists[key]?.items || []).filter((item) => statusFilter === 'folder' || !sources || sources.has(item.mail.account));
    if (statusFilter === 'active') {
      // Keep the open conversation and quiet arrivals from the live inbox, including records routed to Tracking in Priority.
      // Only older conversations outside the recent item window come straight from the mailbox.
      const visible = new Map(newestInboxItems(state, now).map(item => [inboxConversation(item), item]));
      const known = new Set(state.items.filter(item => item.kind === 'mail').map(inboxConversation));
      return latestMailUpdates(listed.flatMap(item => {
        const thread = inboxConversation(item);
        if (visible.has(thread)) return [visible.get(thread)];
        return known.has(thread) ? [] : [item];
      }));
    }
    // What was put away only in Counterphase is archived for the person too.
    items = statusFilter === 'done' ? heads([...listed, ...inboxOf(state, 'done')]) : listed;
  } else if (statusFilter === 'hidden') items = hiddenMail(state);
  else if (statusFilter === 'later') items = inboxOf(state, 'later');
  else {
    const look = inboxLookOf(state);
    if (look === 'newest') return latestMailUpdates(newestInboxItems(state, now)).sort(byTime);
    if (look === 'inbox' && inboxGroupingOf(state) !== 'priority') return groupedInboxRows(state, now);
    items = inboxReviewRows(state, now);
    if (look === 'highlights') return highlightRows(items, state.openedId, now);
  }
  return items;
}

/** What the server found. Until it answers, the mail of the inbox that has the words. */
function searchedMail(state, key, query) {
  const found = key && state.mail.lists[key];
  const here = new Map(state.items.filter(({ kind }) => kind === 'mail').map((item) => [item.id, item]));
  if (found?.isAnswered) return found.items.map((item) => {
    const inbox = here.get(item.id);
    return inbox && inbox.mail?.box === item.mail?.box && inbox.mail?.folder === item.mail?.folder ? inbox : item;
  });
  if (ON_SERVER[state.statusFilter]) return [];
  const bodyMatches = state.bodyMatches?.query === query ? state.bodyMatches.ids : null;
  return [...inboxOf(state), ...inboxOf(state, 'later')].filter((item) => matchesQuery(item, query, bodyMatches)).sort(byTime);
}

const WEEK_MS = 7 * 86_400_000;
const BATCH_SIZE = 10;

export const HELD_KINDS = Object.freeze([
  { id: 'held-newsletter', category: 'newsletter', title: 'Newsletters' },
  { id: 'held-promotion', category: 'promotion', title: 'Promotions' },
  { id: 'held-notification', category: 'notification', title: 'Notifications' },
  { id: 'held-receipt', category: 'receipt', title: 'Receipts' },
  { id: 'held-delivery', category: 'delivery', title: 'Deliveries' },
  { id: 'held-other', category: 'other', title: 'Other' },
]);

const HELD_CATEGORY_SET = new Set(HELD_KINDS.map(({ category }) => category));
const showNMore = (n) => `Show ${n} more`;
const moreReadingLabel = (n) => `More worth reading <span class="more-count">${n}</span>`;

/** Normalised sender address for Worth reading 1-per-sender deduplication. */
export function mailSenderKey(item) {
  const raw = String(item?.author || '').trim();
  const angle = /<([^<>]+)>/.exec(raw);
  return (angle ? angle[1] : raw).trim().toLowerCase();
}

const isOlderThanWeek = (item, now) => Number.isFinite(item.publishedAt) && item.publishedAt > 0 && now - item.publishedAt >= WEEK_MS;
const isHeldMail = (item) => item.mail?.group === 'news' || item.mail?.group === 'rest';

export function heldCategoryOf(item) {
  if (mailKind(item) === 'promotion') return 'promotion';
  if (HELD_CATEGORY_SET.has(item.mail?.category)) return item.mail.category;
  return item.mail?.group === 'news' ? 'newsletter' : 'other';
}

// Ranking chooses the newsletter to show for each sender. Rows within each
// inbox section then run newest first.
const wishOf = (item) => (item.lowered ? 1 : item.ruledBy ? -1 : 0);
const agentRankOf = (item) => (item.private || !Number.isFinite(item.mail?.agentRank) ? null : item.mail.agentRank);

const LOCAL_LABEL_ORDER = Object.freeze({ family: 1, health: 2, money: 3, work: 4 });
const localLabelRankOf = (item) => {
  const entry = item.localLabel;
  if (!entry || !Object.hasOwn(LOCAL_LABEL_ORDER, entry.label)) return 99;
  return LOCAL_LABEL_ORDER[entry.label] + (entry.action === 'person-rule' ? 0 : 10);
};
const byLocalLabel = (items) => (items.some((item) => item.localLabel && Object.hasOwn(LOCAL_LABEL_ORDER, item.localLabel.label))
  ? [...items].sort((a, b) => wishOf(a) - wishOf(b) || localLabelRankOf(a) - localLabelRankOf(b) || byTime(a, b))
  : items);

/** Rank newsletters in Worth reading: agent rank when present (respecting rules), falling back to L4 reading ratios. */
const readingScoreOf = (item) => (item.private ? 0 : Number(item.mail?.readingScore) || 0);
const byReading = (items) => [...items].sort((a, b) => {
  const wish = wishOf(a) - wishOf(b);
  if (wish) return wish;
  const rankA = agentRankOf(a);
  const rankB = agentRankOf(b);
  if (rankA !== null || rankB !== null) {
    if (rankA !== null && rankB !== null && rankA !== rankB) return rankB - rankA;
    if (rankA !== null && rankB === null) return -1;
    if (rankA === null && rankB !== null) return 1;
    return byTime(a, b);
  }
  return readingScoreOf(b) - readingScoreOf(a) || byTime(a, b);
});

/**
 * Worth reading lane (Mac MailFeed.worthReading): when the agent returns `lane: "reading"`,
 * honours it directly (deduplicated 1 per sender, never promotions, private, lowered or answered).
 * Fallback lane rules apply only when there is no agent lane.
 */
export function worthReadingOf(items, now = Date.now()) {
  const candidates = byReading(items.filter((item) => {
    if (item.private || item.localLabel?.localOnly || isSelfNote(item) || item.lowered || item.mail?.isAnswered) return false;
    if (item.mail?.lane) {
      return item.mail.lane === 'reading' && heldCategoryOf(item) !== 'promotion';
    }
    return item.mail?.group === 'news' && heldCategoryOf(item) === 'newsletter'
      && item.mail?.worthReading === true && !isOlderThanWeek(item, now);
  }));
  const seen = new Set();
  const out = [];
  for (const item of candidates) {
    const key = mailSenderKey(item) || item.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/** Active Worth reading items for the current Mail view (also used by Brief). */
export function worthReadingMail(state, now = Date.now()) {
  if (!state.mail?.isOn || isPlain(state)) return [];
  const items = latestMailUpdates(inboxOf(state));
  if (!items.some((item) => item.mail?.group || item.mail?.lane)) return [];
  return worthReadingOf(items, now);
}

const manualLanes = new Set(['matters', 'recent', 'earlier']);

function inboxLane(item, detail, now, sorting, isServerMode, booking, deadline) {
  const { mail, pinned, sectionChoice, private: isPrivate, lowered } = item;
  const hasChoice = manualLanes.has(sectionChoice);
  // A sign-in code never asks for attention: fresh, it has its own section above (justIn.js); then it is quiet.
  if (mail?.signInCode && !pinned && !hasChoice) return 'held';
  const isOld = isOlderThanWeek(item, now);
  // Keep account security notices in Updates while they are current and unanswered.
  let importance;
  if (isAccountSecurityNotice(item) && !lowered && !isOld && !mail?.isAnswered && sectionChoice !== 'earlier') {
    importance = mailImportance(item, now, detail);
    if (importance.tier !== 'first') return 'recent';
  }
  const kind = mailKind(item);
  if (kind === 'promotion' || (Number.isFinite(booking) && booking <= now) || (mail?.group === 'reply' && deadline <= now)) return 'held';
  // The server says who placed it (docs/SORTING-STATUS.md). Only the person's own choice comes first.
  if (mail?.sortState !== undefined && !pinned && !hasChoice) {
    const place = mailSortPlace(item, sorting);
    if (place === 'unsorted') return 'unsorted';
    if (place === 'outside') return isHeldMail(item) ? 'held' : 'earlier';
  }
  importance ||= mailImportance(item, now, detail);
  if (importance.tier === 'first' && sectionChoice !== 'recent' && sectionChoice !== 'earlier') return 'matters';
  if (hasChoice && sectionChoice !== 'matters') return sectionChoice;
  // A pin wins before rules and agent lanes; answered pinned mail waits in Earlier.
  if (pinned) return mail?.isAnswered ? 'earlier' : 'recent';
  if (!isPrivate && !mail?.isAnswered && ['alert', 'delivery', 'receipt'].includes(kind) && !isHeldMail(item) && !lowered && !isOld) return 'recent';
  if (isSelfNote(item) && !lowered) return isOld ? 'earlier' : 'recent';
  if (isServerMode && kind === 'newsletter' && !isPrivate && !item.localLabel?.localOnly && !lowered && !mail?.isAnswered && !isOld) return 'recent';
  const lane = !isPrivate ? mail?.lane : undefined;
  // A fresh reply from a real person to the person stays at least in Updates (kinds.js).
  if (isFreshReplyToPerson(item, now) && (!lane || ['earlier', 'held', 'reading'].includes(lane) || (lane === 'matters' && mail?.isAnswered))) return 'recent';
  if (lane) {
    if (lane === 'matters') return mail?.isAnswered || (lowered && isOld) ? 'earlier' : 'recent';
    // Placed in Updates only by the reply floor, before the model answered: the person's Lower takes it down.
    if (lane === 'recent' && lowered && mail?.answersYou && mail.sortState === 'rules') return 'earlier';
    if (lane === 'earlier') return 'earlier';
    if (lane === 'reading' || lane === 'held') return 'held';
    return 'recent';
  }
  if (!isSortedConversation(item, sorting)) return 'unsorted';
  if (isHeldMail(item)) return 'held';
  return mail?.isAnswered || isOld ? 'earlier' : 'recent';
}

/** Snapshot inputs used by the lane rules. Mail details and flags can also update on an existing row. */
function inboxLaneInputs(item, detail, sorting, isServerMode) {
  const { mail, localLabel } = item;
  return [
    item.id, item.kind, item.status, item.title, item.author, item.body, item.gist, item.publishedAt,
    item.private, item.sectionChoice, item.pinned, item.lowered, item.activeParcel, item.personFavourite,
    localLabel?.localOnly, mail?.box, mail?.kind, mail?.group, mail?.lane, mail?.category, mail?.displayCategory,
    mail?.isSelf, mail?.isAnswered, mail?.answeredBy, mail?.answersYou, mail?.isReply, mail?.isAutomatedOrBulk,
    mail?.signInCode, mail?.canFeatureReply, mail?.sourceAction, mail?.sourceQuestion, mail?.sourceDeadline?.at,
    mail?.sourceDeadline?.passage, mail?.sortState, detail?.from?.address, detail?.replyTo?.address,
    sorting.sortingOff, isServerMode,
  ];
}

function laneOf(item, detail, now, sorting, isServerMode, cache) {
  const inputs = cache && inboxLaneInputs(item, detail, sorting, isServerMode);
  const saved = cache?.get(item);
  if (saved && now >= saved.from && now < saved.until && inputs.every((value, i) => Object.is(value, saved.inputs[i]))) return saved.lane;

  const booking = bookingFacts(item)?.at;
  const deadline = cache || item.mail?.group === 'reply' ? mailRequestDeadline(item)?.at : undefined;
  const lane = inboxLane(item, detail, now, sorting, isServerMode, booking, deadline);
  if (cache) {
    // Recheck on either side of a change in the clock, including at the exact cutoff.
    let from = -Infinity;
    let until = Infinity;
    for (const boundary of [item.publishedAt + WEEK_MS, booking, deadline]) {
      if (!Number.isFinite(boundary)) continue;
      if (boundary <= now) from = Math.max(from, boundary);
      else until = Math.min(until, boundary);
    }
    cache.set(item, { inputs, from, until, lane });
  }
  return lane;
}

/** Replies sent from the app can settle a conversation before the mailbox reports it. */
export function settledMail(state, now = Date.now()) {
  const sent = Object.values(state.mail?.drafts || {}).map(({ draft }) => draft)
    .filter(draft => draft?.reply?.id && ['sending', 'sent'].includes(draft.state));
  // A sent draft is put away once the send is confirmed; what it answered is kept in `mail.replied`.
  const answers = [...sent.map(draft => [draft.reply.id, draft.sentAt || draft.changedAt || now]), ...Object.entries(state.mail?.replied || {})];
  const replied = new Map();
  if (answers.length) {
    const byId = new Map(state.items.map(item => [item.id, item]));
    for (const [id, at] of answers) {
      const original = byId.get(id);
      const key = original ? inboxConversation(original) : inboxConversation({ id });
      replied.set(key, Math.max(replied.get(key) ?? -Infinity, at));
    }
  }
  return item => Boolean(item.mail?.isAnswered) || (replied.get(inboxConversation(item)) ?? -Infinity) >= (item.publishedAt || 0);
}

/** Give favourite people priority within Updates and Earlier. Within each tier, keep order by time. */
export function groupMail(state, items, now = Date.now(), { excludeTracking = inboxLookOf(state) === 'inbox', laneCache = null, waitingOnly = false } = {}) {
  if (!items.length) return [];
  if (isPlain(state)) return waitingOnly ? [] : [{ id: 'all', part: 'all', title: 'Inbox', items: byLocalLabel([...items].sort(byTime)) }];

  const routedIds = excludeTracking ? buildTrackingModel(state, now).routedIds : null;
  const lanes = { unsorted: [], matters: [], recent: [], earlier: [], held: [] };
  // Without a reported Mail sorting job the local rules are final, so provisional mail is not held back.
  const mailJob = sortingJobsOf(state.server || {}).mail;
  const sorting = { sortingOff: !mailJob || isSortingOff(mailJob) };
  const settled = settledMail(state, now);
  const dismissed = new Set(state.server?.brief?.dismissedMailIds);
  for (const item of items) {
    if (routedIds?.has(item.id)) continue;
    let lane = laneOf(item, state.mail?.details?.[item.id], now, sorting, state.isServerMode, laneCache);
    if (lane === 'matters' && (settled(item) || dismissed.has(item.id) || state.missedDismissed?.[`mail:${item.id}`])) lane = 'recent';
    if (!waitingOnly || lane === 'matters') lanes[lane].push(item);
  }
  const { unsorted, matters, recent, earlier, held: heldAll } = lanes;

  const groups = [];
  if (matters.length) {
    const collapsedMatters = collapseRepeatedRecords(matters.sort(byTime), state.selectedId);
    const hasReplyRequest = collapsedMatters.some((item) => !isNoReply(item, state.mail?.details?.[item.id]) && item.mail?.group === 'reply' && item.mail?.canFeatureReply === true);
    const title = !hasReplyRequest && collapsedMatters.some((item) => item.personFavourite || item.mail?.sourceAction || sourceMailAction(`${item.title || ''}\n${item.body || item.gist || ''}`)) ? 'Needs attention' : 'Needs a reply';
    groups.push({ id: 'matters', part: 'matters', cap: 'matters', title, tone: 'mail', rowKind: 'card', isStrictCap: true, batchSize: BATCH_SIZE, moreLabel: showNMore, items: collapsedMatters });
  }
  if (waitingOnly) return groups;

  const reading = worthReadingOf(heldAll, now);
  const readingIds = new Set(reading.map(({ id }) => id));
  const heldFresh = [];
  const older = [];
  for (const item of heldAll) {
    if (readingIds.has(item.id)) continue;
    if (isOlderThanWeek(item, now)) older.push(item);
    else heldFresh.push(item);
  }

  if (recent.length) {
    const collapsedRecent = collapseRepeatedRecords(recent.sort(compareInboxPriority), state.selectedId);
    groups.push({ id: 'recent', part: 'recent', cap: 'recent', title: 'Updates', section: 'knowing', tone: 'mail', rowKind: 'compact', isStrictCap: true, batchSize: BATCH_SIZE, moreLabel: showNMore, items: collapsedRecent });
  }
  if (reading.length) {
    groups.push({ id: 'reading', part: 'reading', cap: 'reading', domId: 'mail-reading', title: 'Worth reading', section: 'knowing', tone: 'mail', rowKind: 'compact', isStrictCap: true, batchSize: BATCH_SIZE, moreLabel: moreReadingLabel, items: reading.sort(byTime) });
  }
  if (unsorted.length) {
    groups.push({ id: 'new', part: 'new', cap: 'new', title: 'Not sorted yet', countText: `${unsorted.length}, newest first`, label: `Not sorted yet, ${unsorted.length} items, newest first`, section: 'held', tone: 'mail', rowKind: 'compact', isStrictCap: true, moreLabel: () => `Show all ${unsorted.length}`, items: unsorted.sort(byTime) });
  }
  if (earlier.length) {
    groups.push({ id: 'earlier', part: 'earlier', cap: 'earlier', title: 'Earlier', section: 'held', tone: 'mail', rowKind: 'compact', isQuiet: true, isStrictCap: true, batchSize: BATCH_SIZE, moreLabel: showNMore, items: earlier.sort(compareInboxPriority) });
  }
  for (const kind of HELD_KINDS) {
    const kindItems = heldFresh.filter((item) => heldCategoryOf(item) === kind.category).sort(byTime);
    if (kindItems.length) {
      groups.push({ id: kind.id, part: kind.id, cap: 'held', section: 'held', title: kind.title, tone: 'mail', rowKind: 'compact', showWhy: false, isQuiet: true, isStrictCap: true, batchSize: BATCH_SIZE, moreLabel: showNMore, items: kindItems });
    }
  }
  if (older.length) {
    groups.push({ id: 'older', part: 'older', cap: 'older', section: 'held', title: 'Older than a week', tone: 'mail', rowKind: 'compact', showWhy: false, isQuiet: true, isStrictCap: true, batchSize: BATCH_SIZE, moreLabel: showNMore, items: older.sort(byTime) });
  }
  return groups;
}

/** The number in the menu: what waits for an answer, never Worth reading, Held back or an account without an agent. */
export function countReplies(state, now = Date.now()) {
  return importantMail(state, now).length;
}

/**
 * What waits for the person in the inbox, in one account scope. `account` is a source, or '' for every account shared
 * with the agent: the Brief and the Mail badge pass '', and only the Mail list uses the account chosen there. The rows
 * already on screen in Mail are used when they show the same scope, so the list and the count agree while it changes.
 */
export function importantMail(state, now = Date.now(), { account = '', visibleInbox = null } = {}) {
  if (!accountsOf(state).length) return [];
  const scoped = (state.mail?.account || '') === account ? state : { ...state, mail: { ...state.mail, account } };
  const isSameScope = scoped === state || (chosenAccount(state)?.source || '') === (chosenAccount(scoped)?.source || '');
  const groups = visibleInbox && isSameScope && inboxGroupingOf(state) === 'priority'
    ? displayedInboxGroups(state, visibleInbox, now)
    : groupMail(scoped, inboxOf(scoped), now, { excludeTracking: true, waitingOnly: true });
  return groups.find(({ id }) => id === 'matters')?.items || [];
}

/** Whether the Mail list shows the same accounts as the Brief: every account shared with the agent. */
export const showsSharedScope = (state) => !chosenAccount(state) || (chosenAccount(state).source === chosenAccount({ ...state, mail: { ...state.mail, account: '' } })?.source);

/** The shared wording (shared/itemTime.js) in a sentence; `isLong` gives every other day its clock. */
export const mailTime = (at, now = new Date(), isLong = false) => timeWords(at, now, isLong ? 'long' : 'short');
