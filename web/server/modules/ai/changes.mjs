/** What happens elsewhere in Counterphase, and what it means for the front page and for learning. */
import { MAX_ITEM_AGE_MS } from './calls.mjs';
import { SENT_KINDS } from './limits.mjs';
import { EVENTS } from '../../contract.mjs';
import { forgetInChecks } from './daily-check.mjs';
import { forgetInCatchUp, forgetMade, withoutCited } from './forget.mjs';

const MAX_FROZEN = 500;

/** @param {import('./index.mjs').Desk} desk */
export function followChanges(desk) {
  const { store, now, data, onWarning, getFeeds, getFollowed } = desk;
  let hasTidied = false;
  /** Addresses of feeds, also of those that are switched off. */
  let followed = new Set(desk.feeds.map(({ url }) => url));

  /**
   * Another agent changed something while the person has a page. The page keeps showing it where it was, and the next one
   * follows the change. What the person does, or asks for through Ask, shows at once.
   */
  function pinAgentChange({ id, ...change }, before, by) {
    if (!data.page) return;
    const { frozen } = data.page;
    const fields = ['status', 'pinned', 'briefDay'].filter((field) => change[field] !== undefined);
    if (by === 'agent') {
      if (fields.length && before && (frozen[id] || Object.keys(frozen).length < MAX_FROZEN)) {
        frozen[id] = { ...Object.fromEntries(fields.map((field) => [field, before[field]])), ...frozen[id] };
      }
    } else if (frozen[id]) {
      for (const field of fields) delete frozen[id][field];
      if (!Object.keys(frozen[id]).length) delete frozen[id];
    }
  }

  const onStateChanged = ({ changes, by, before = {}, isUndo = false }) => {
    // Nobody has asked for the list since the start.
    if (!desk.matches.docs.size) desk.order.listEntries();
    const seenStories = new Set();
    const done = new Set(changes.filter(({ status }) => status === 'done').map(({ id }) => id));
    for (const change of changes) {
      const { id, status, read, pinned, briefDay } = change;
      const prev = before[id] || {};
      pinAgentChange(change, before[id], by);
      if (by !== 'agent' && read !== false) desk.frontPage.use(desk.groups.leads.get(id) ?? id);
      // As if it was never opened.
      if (read === false && by === 'person') desk.learning.forgetVisits(id);
      const lead = desk.groups.leads.get(id);
      // Finishing an event finishes every report of it. That is one choice of the person, about the lead.
      if (done.has(id) && done.has(lead)) continue;
      const story = desk.items.storyLead?.(id) || id;
      if (by === 'person' && (!seenStories.has(story) || pinned !== undefined || briefDay !== undefined)) {
        seenStories.add(story);
        const pinChange = pinned === true && !prev.pinned ? 'pin' : pinned === false && prev.pinned ? 'unpin' : undefined;
        const briefChange = briefDay && !prev.briefDay ? 'add' : briefDay === '' && prev.briefDay ? 'remove' : undefined;
        desk.learning.observe(id, { ...(pinChange ? { pinChange } : {}), ...(briefChange ? { briefChange } : {}), ...(isUndo ? { isUndo: true } : {}) });
      }
      if (status === 'done' && !lead && desk.events.isPublic(desk.items.getItem(id))) data.finished[id] = now();
      else if (status) delete data.finished[id];
    }
    desk.learning.relearn();
    desk.frontPage.hold();
    desk.saved.saveSoon();
  };
  const onItemsAdded = ({ ids: added }) => {
    const ids = added.filter((id) => desk.items.getItem(id));
    if (!ids.length) return;
    desk.lastAddedAt = now();
    if (!desk.briefSignal?.().aborted) desk.agentFirst?.markBriefStart(desk.lastAddedAt);
    desk.labels?.onItemsAdded(ids);
    desk.frontPage.add(ids);
    if (ids.some((id) => desk.items.storyMembers?.(id).length > 1)) desk.learning.relearn();
    const hasOlderFeedArrival = ids.some((id) => {
      const item = desk.items.getItem(id);
      return SENT_KINDS.includes(item?.kind || 'reading') && item?.publishedAt < desk.lastAddedAt - MAX_ITEM_AGE_MS;
    });
    if (hasOlderFeedArrival) desk.catchUp?.start({ at: desk.lastAddedAt, force: true });
    else desk.catchUp?.onItemsAdded({ at: desk.lastAddedAt });
    desk.saved.saveSoon();
  };
  const onTopicsChanged = ({ interests: more, less, by }) => {
    const isWish = by === 'person' || by === 'ask';
    if (isWish && data.page) data.page.less = [...new Set([...data.page.less, ...less.filter((topic) => !desk.topics.less.includes(topic))])];
    const hasNew = JSON.stringify(more) !== JSON.stringify(desk.topics.interests);
    desk.topics = { interests: more, less };
    // The page of the person asks for this itself.
    if (!desk.briefSignal?.().aborted && by === 'ask' && hasNew) desk.frontPage.renew(desk.order.listEntries({ isChoosing: true }), { reason: 'topics', by });
    if (isWish) desk.saved.saveSoon();
  };
  /** Sent before a source goes. When an agent removes it, what is on the page stays until the next one. */
  const onSourceLeaving = ({ id: key, title, topic, by }) => {
    if (!data.page || by !== 'agent') return;
    for (const id of [...data.page.top, ...data.page.more]) {
      const item = desk.items.getItem(id);
      if (item && [item.sourceId, item.feedUrl, ...(item.alsoIn || [])].includes(key)) data.page.held[id] = { title, ...(topic ? { topic } : {}) };
    }
    store.setHeld(data.page.held);
    if (!/^https?:/i.test(key) && Object.keys(data.page.held).some((id) => desk.items.getItem(id)?.sourceId === key)) data.leaving = [...new Set([...data.leaving, key])];
    desk.saved.saveSoon();
  };
  /** The page with the last items of these accounts is gone. Unless the person follows them again by now. */
  async function finishLeaving() {
    const followed = new Set(await getFollowed());
    const gone = data.leaving.filter((id) => !followed.has(id));
    data.leaving = [];
    for (const id of gone) await store.removeSource(id, { fromBackups: false });
  }
  const onSourceRemoved = ({ sourceId, ids, kept }) => {
    const gone = new Set(ids);
    const all = new Set([...ids, ...kept]);
    const isGone = (id) => all.has(id);
    withdrawFromBrief(isGone, { isRemoved: true });
    desk.sourceWeek?.forget(isGone);
    forgetMade(data, { isGone: (id) => gone.has(id), isGoneSource: (key) => Boolean(sourceId) && key === sourceId });
    desk.itemSummaries.forget(isGone);
    desk.events.forgetEvents(isGone);
    forgetInChecks(data.checks, isGone);
    forgetInCatchUp(data.catchUp, isGone);
    desk.catchUp?.forget(isGone);
    data.untaught = data.untaught.filter((id) => !isGone(id));
    desk.learning.forgetLocalOnly((id, sig) => (Boolean(sourceId) && sig.sourceKey === sourceId) || all.has(id));
    for (const id of all) {
      delete data.labels[id];
      delete data.labelPriorities[id];
      desk.agentFirst?.forgetItem(id);
    }
    desk.labels?.purgeRevoked();
    store.setHeld(data.page?.held || {});
    writeNow();
  };
  /** At once, because the store then removes every trace. */
  function writeNow() {
    // What can be undone also has names and items in it.
    desk.undos.clear();
    desk.learning.relearn();
    desk.taste.forgetUnused();
    try {
      desk.saved.writeRecords();
    } catch (err) {
      onWarning(err.message);
    }
  }
  /**
   * The written Brief loses the paragraphs that cite what went private or was removed, and the ids of those items; the rest
   * stays, and it says that something was taken away (Test 8.1, tester run 7). Before, the whole edition went.
   * @param {(id: string) => boolean} isGone @param {{ isRemoved?: boolean }} [options]   Says why in the Brief
   */
  function withdrawFromBrief(isGone, { isRemoved = false } = {}) {
    if (data.writtenEdition) data.writtenEdition = withoutCited(data.writtenEdition, (id) => isGone(id) || !desk.items.getItem(id), isRemoved ? { isRemoved } : {});
  }
  /** `basedOn` is what was made from the private items, such as the summary of another one. */
  const onMadePrivate = ({ basedOn }) => {
    const { privacy } = store;
    const summaries = new Set(basedOn.filter(({ type }) => type === 'summary').map(({ id }) => id));
    const isGone = (id) => privacy.isPrivate(id) || summaries.has(id);
    desk.itemSummaries.forget(isGone);
    desk.sourceWeek?.forget(isGone);
    withdrawFromBrief(isGone);
    forgetMade(data, { isGone: privacy.isPrivate, isMadeFromGone: (id) => summaries.has(id), isGoneSource: (key) => !privacy.isSourceOpen(key) });
    desk.catchUp?.forget(isGone);
    desk.labels?.purgeRevoked();
    desk.agentFirst?.pruneUnavailable();
    store.setHeld(data.page?.held || {});
    writeNow();
  };

  const onHistoryCleared = ({ ids }) => {
    data.writtenEdition = null;
    const gone = new Set(ids);
    desk.itemSummaries.forget(id => gone.has(id));
    desk.sourceWeek?.forget(id => gone.has(id));
    for (const id of ids) {
      delete data.results[id];
      delete data.labels[id];
      delete data.labelPriorities[id];
      desk.agentFirst?.forgetItem(id);
    }
    forgetInCatchUp(data.catchUp, (id) => gone.has(id));
    desk.catchUp?.forget((id) => gone.has(id));
    desk.learning.forgetLocalOnly((id) => ids.includes(id));
    desk.labels?.purgeRevoked();
    writeNow();
  };

  /** An earlier version ran in between, or the server stopped before it was done. */
  function forgetEarlier() {
    const ids = [...store.privacy.ids()];
    const before = JSON.stringify([data.results, data.signals, data.labels, data.labelPriorities, data.page, data.checks, data.judged, data.finished, data.arrived, data.untaught, data.catchUp]);
    onMadePrivate({ basedOn: ids.flatMap((id) => store.findBasedOn(id)) });
    const after = JSON.stringify([data.results, data.signals, data.labels, data.labelPriorities, data.page, data.checks, data.judged, data.finished, data.arrived, data.untaught, data.catchUp]);
    if (before !== after) void store.eraseMade(ids).catch((err) => onWarning(err.message));
  }

  const listeners = {
    [EVENTS.sourceLeaving]: onSourceLeaving, [EVENTS.sourceRemoved]: onSourceRemoved, [EVENTS.topicsChanged]: onTopicsChanged,
    [EVENTS.articleStored]: desk.itemSummaries.articleStored,
    [EVENTS.madePrivate]: onMadePrivate, [EVENTS.historyCleared]: onHistoryCleared,
    [EVENTS.rulesChanged]: ({ ruleOf, feedback }) => {
      desk.ruleOf = ruleOf;
      if (!feedback?.size) return;
      for (const [id, value] of feedback) desk.learning.recordFeedback(id, value);
      desk.learning.relearn();
      desk.saved.saveSoon();
    },
    'people-changed': (peopleLift) => {
      desk.peopleLift = peopleLift;
      const prefs = desk.overrides?.peoplePreferences();
      if (peopleLift?.applyOverridePreferences && prefs) {
        peopleLift.applyOverridePreferences(prefs);
      }
    },
    [EVENTS.choicesChanged]: () => {
      desk.agentFirst?.pruneUnavailable();
      const unavailable = (id) => store.privacy.isPrivate(id) || (store.hasItem(id) && !desk.items.getItem(id));
      if (desk.catchUp?.forget(unavailable)) writeNow();
      if (desk.labels?.purgeRevoked()) desk.saved.saveSoon();
      desk.labels?.classifyVisible();
      desk.learning.relearn();
    },
    // "Mark as played" says the same as playing it to the end.
    'marked-played': ({ id, isVideo }) => {
      desk.visits.recordConsumed({ id, consumed: isVideo ? 'watched' : 'listened' });
      store.touch();
    },
    [EVENTS.stateChanged]: onStateChanged, [EVENTS.itemsAdded]: onItemsAdded,
  };
  store.setHeld(data.page?.held || {});
  forgetEarlier();
  for (const [name, listener] of Object.entries(listeners)) store.events.on(name, listener);

  /** A feed that is no longer followed sends no event, so what was kept about it goes here. */
  async function readFeeds() {
    desk.feeds = await getFeeds();
    // What is kept about a feed that is only switched off stays.
    const before = followed;
    followed = new Set((await getFollowed()).filter((id) => /^https?:/i.test(id)));
    const removed = [...before].filter((url) => !followed.has(url));
    if (removed.length) desk.events.forgetEvents((id) => removed.includes(desk.items.getItem(id)?.feedUrl));
    // Once also for a feed that was removed while Counterphase was not running. The list of feeds is complete only
    // after every feature has started, and so after the first request for the list.
    if (!removed.length && (hasTidied || !desk.wasListed)) return;
    hasTidied ||= desk.wasListed;
    const isUnfollowed = (id) => {
      const item = desk.items.getItem(id);
      const url = item ? !item.sourceId && item.feedUrl : data.signals[id]?.sourceKey;
      return /^https?:/i.test(url || '') && !(item ? [item.feedUrl, ...(item.alsoIn || [])] : [url]).some((one) => followed.has(one));
    };
    forgetInChecks(data.checks, isUnfollowed);
    forgetInCatchUp(data.catchUp, isUnfollowed);
    desk.catchUp?.forget(isUnfollowed);
    for (const id of Object.keys(data.signals)) if (isUnfollowed(id)) desk.learning.forgetVisits(id);
    desk.labels?.purgeRevoked();
    desk.learning.relearn();
    desk.saved.saveSoon();
  }

  return {
    readFeeds,
    finishLeaving,
    stop() {
      for (const [name, listener] of Object.entries(listeners)) store.events.off(name, listener);
    },
  };
}
