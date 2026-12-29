/** One signal per item: what the person did with it, kept up to date as they act. What it means is in learning.mjs. */
import { forgetOutcomes, noteOutcome } from './daily-check.mjs';
import { subjectSkip } from './habits.mjs';
import { evidenceOf, forEarlierVersions, keepNewest, learn, PIN_UNDO_WINDOW_MS, readingOf } from './learning.mjs';

const MAX_UNTAUGHT = 2000;

/** @param {import('./index.mjs').Desk} desk */
export function createLearning(desk) {
  const { store, now, data, weights } = desk;

  const feedOf = (item) => {
    const urls = [item.feedUrl, ...(item.alsoIn || [])];
    return desk.feeds.find((feed) => urls.includes(feed.url));
  };
  const sourceKey = (item) => item.sourceId || item.feedUrl;
  const topicOf = (item, feed = feedOf(item)) => feed?.topic || data.results[item.id]?.topic;

  /** What the links are made from. Mail, events, notes and sensitive-labelled items have none of it, and neither has what the person let go. */
  function partsOf(item, feed, skip = []) {
    if (!desk.events.isPublic(item) || desk.labels?.isSensitive(item.id)) return {};
    const { creator, subjects = [], angle } = desk.taste.partsOf(item, undefined, feed);
    const left = subjects.filter((name) => !skip.includes(subjectSkip(name)));
    return { kind: item.kind || 'reading', ...(creator && !skip.includes('creator') ? { creator } : {}), ...(left.length ? { subjects: left } : {}), ...(angle ? { angle } : {}) };
  }

  /** Ephemeral in-memory signals for private / No AI items (doors.person ONLY, never persisted or sent to agents). */
  const localOnly = new Map();

  const localKeyOf = (item) => {
    if (!item) return '';
    if (item.kind === 'mail') return `mail:${item.sourceId || item.account || ''}:${String(item.sender || item.author || '').toLowerCase()}`;
    return String(item.sourceId || item.feedUrl || item.sourceLabel || '');
  };

  function observeLocalOnly(id, item, seen = {}) {
    if (isNotCollecting() || data.untaught.includes(id)) {
      if (seen.pinChange === 'unpin' || seen.briefChange === 'remove') localOnly.delete(id);
      return;
    }
    const at = now();
    const before = localOnly.get(id);
    let pinnedAt = before?.pinnedAt;
    let addedToBriefAt = before?.addedToBriefAt;
    let unpinned = before?.unpinned;
    if (seen.pinChange === 'pin') {
      pinnedAt = at;
      unpinned = false;
    } else if (seen.pinChange === 'unpin') {
      const isImmediateUndo = Boolean(seen.isUndo) || (Number.isFinite(before?.pinnedAt) && at - before.pinnedAt <= PIN_UNDO_WINDOW_MS);
      pinnedAt = undefined;
      unpinned = !isImmediateUndo;
    }
    if (seen.briefChange === 'add') {
      addedToBriefAt = at;
    } else if (seen.briefChange === 'remove') {
      addedToBriefAt = undefined;
    }
    const did = evidenceOf(item, { unpinned });
    if (!did) {
      localOnly.delete(id);
      return;
    }
    localOnly.set(id, {
      id,
      sourceKey: sourceKey(item),
      localKey: localKeyOf(item),
      did,
      at,
      ...(pinnedAt ? { pinnedAt } : {}),
      ...(addedToBriefAt ? { addedToBriefAt } : {}),
      ...(unpinned ? { unpinned } : {}),
    });
  }

  /** Local-only sort adjustment for private / No AI items on the person's own screen (never used on agent doors). */
  function localOnlyBoost(item, door) {
    if (door?.name !== 'person' || isLearningOff() || !item) return 0;
    const raw = desk.doors?.person?.getItem(item.id) || item;
    const key = localKeyOf(raw);
    if (!key) return 0;
    let total = 0;
    for (const sig of localOnly.values()) {
      if (sig.localKey !== key) continue;
      total += desk.weights.evidence[sig.did] ?? 0;
    }
    return Math.max(-6, Math.min(12, Math.round(total * 10) / 10));
  }

  function clearLocalOnly() {
    localOnly.clear();
  }

  function forgetLocalOnly(predicate) {
    for (const [id, sig] of localOnly) if (predicate(id, sig)) localOnly.delete(id);
  }

  /** @param {{ at?: number, visit?: import('./learning.mjs').Visit, passed?: boolean, exposed?: import('./rotation.mjs').Exposed, mattered?: boolean, consumed?: 'read' | 'watched' | 'listened', pinChange?: 'pin' | 'unpin', briefChange?: 'add' | 'remove', isUndo?: boolean }} [seen]  What is new, besides the state of the item */
  function observe(id, seen = {}) {
    const item = desk.items.getItem(id);
    // Nothing is learnt about a source that is gone.
    if (data.page?.held[id]) return;
    if (!item) {
      const privateItem = desk.doors?.person?.getItem(id);
      if (privateItem) observeLocalOnly(id, privateItem, seen);
      return;
    }
    const before = data.signals[id];
    if (isNotCollecting() || data.untaught.includes(id)) {
      if (isNotCollecting()) data.untaught = [...data.untaught.filter((one) => one !== id), id].slice(-MAX_UNTAUGHT);
      if (seen.mattered !== true || isNotCollecting()) return withdraw(id, item, seen);
    }
    const at = seen.at ?? now();
    const visit = seen.visit || before?.visit;
    const passed = seen.passed || before?.passed;
    const exposed = seen.exposed || before?.exposed;
    const mattered = seen.mattered ?? before?.mattered;
    const consumed = seen.consumed ?? before?.consumed;
    let pinnedAt = before?.pinnedAt;
    let addedToBriefAt = before?.addedToBriefAt;
    let unpinned = before?.unpinned;
    if (seen.pinChange === 'pin') {
      pinnedAt = at;
      unpinned = false;
    } else if (seen.pinChange === 'unpin') {
      const isImmediateUndo = Boolean(seen.isUndo) || (Number.isFinite(before?.pinnedAt) && at - before.pinnedAt <= PIN_UNDO_WINDOW_MS);
      pinnedAt = undefined;
      unpinned = !isImmediateUndo;
    }
    if (seen.briefChange === 'add') {
      addedToBriefAt = at;
    } else if (seen.briefChange === 'remove') {
      addedToBriefAt = undefined;
    }
    noteOutcome(data.checks, id, readingOf(item, visit, consumed), at);
    const did = evidenceOf(item, { visit, passed, exposed, mattered, consumed, unpinned });
    if (!did && !before?.feedback) {
      delete data.signals[id];
      return;
    }
    const feed = feedOf(item);
    const topic = desk.labels?.isSensitive(id) ? undefined : topicOf(item, feed);
    const isSame = before && (before.did ? before.did === did : before.act === forEarlierVersions(did).act);
    data.signals[id] = {
      sourceKey: sourceKey(item),
      source: feed?.title || item.sourceLabel || 'Another source',
      ...(topic ? { topic } : {}),
      ...partsOf(item, feed, isSame ? before.skip : []),
      ...(did ? { did, ...forEarlierVersions(did) } : {}),
      ...(before?.feedback ? { feedback: before.feedback } : {}),
      at: isSame ? before.at : at,
      ...(visit ? { visit } : {}),
      ...(passed ? { passed } : {}),
      ...(exposed ? { exposed } : {}),
      ...(mattered ? { mattered } : {}),
      ...(consumed ? { consumed } : {}),
      ...(pinnedAt ? { pinnedAt } : {}),
      ...(addedToBriefAt ? { addedToBriefAt } : {}),
      ...(unpinned ? { unpinned } : {}),
      ...(isSame && before.skip ? { skip: before.skip } : {}),
    };
  }

  /** The rule book sends the current click on change, including Undo, pause and removal. */
  function recordFeedback(id, feedback) {
    const before = data.signals[id];
    if (feedback && !isNotCollecting() && !data.untaught.includes(id) && !data.page?.held[id]) {
      const item = desk.items.getItem(id);
      if (!item || !desk.events.isPublic(item) || desk.labels?.isSensitive(id)) return;
      data.signals[id] = { ...before, feedback };
      observe(id, { at: feedback.at });
    } else if (before?.feedback) {
      delete before.feedback;
      if (!before.did && !before.act) delete data.signals[id];
    }
  }

  /** An AI read something that the person had used before, so its topic and subjects are known only now. */
  function addFound(id) {
    const signal = data.signals[id];
    const item = signal && desk.items.getItem(id);
    if (!item) return;
    const feed = feedOf(item);
    const topic = desk.labels?.isSensitive(id) ? undefined : topicOf(item, feed);
    Object.assign(signal, topic ? { topic } : {}, partsOf(item, feed, signal.skip));
  }

  const isLearningOff = () => Boolean(data.learningOff);
  const isLearningPaused = () => !isLearningOff() && Boolean(data.learningPause) && (data.learningPause.until === null || data.learningPause.until > now());
  const isNotCollecting = () => isLearningOff() || isLearningPaused();

  /** Nothing new is learnt from this item. What was learnt before goes when the person takes it back. */
  function withdraw(id, item, { mattered }) {
    const before = data.signals[id];
    if (!before) return;
    const value = (did) => weights.evidence[did] ?? 0;
    const signal = mattered === false ? { ...before, mattered } : before;
    const did = evidenceOf(item, signal);
    // Used after all, so that it was scrolled past before says nothing.
    if (before.did === 'exposed' && did !== 'exposed' && !before.feedback) return void delete data.signals[id];
    const isLess = did && value(before.did) > 0 && value(did) > 0 && value(did) < value(before.did);
    if (isLess) data.signals[id] = { ...signal, did, ...forEarlierVersions(did) };
    else if (!did || (value(before.did) > 0 && value(did) <= 0)) {
      if (signal.feedback) {
        const { did: _did, act: _act, ...explicit } = signal;
        data.signals[id] = explicit;
      } else delete data.signals[id];
    }
  }

  /** What the person did with the items stays in the store. How long they looked at them goes. */
  function forgetVisits(id) {
    const signal = data.signals[id];
    if (!signal?.visit && !signal?.passed && !signal?.exposed) return;
    delete signal.visit;
    delete signal.passed;
    delete signal.exposed;
    if (desk.items.getItem(id)) observe(id);
    else if (!store.hasItem(id)) delete data.signals[id];
  }

  /** What the person did with these items says nothing any more, also not when they come back to one. Their state stays. @param {string[]} ids */
  function forgetActions(ids) {
    for (const id of ids) delete data.signals[id];
    forgetOutcomes(data.checks, ids);
    data.untaught = [...data.untaught.filter((id) => !ids.includes(id)), ...ids].slice(-MAX_UNTAUGHT);
  }

  function relearn() {
    keepNewest(data.signals, now());
    desk.taste.count();
    if (isLearningOff()) {
      desk.lessons = learn({}, now());
      return;
    }
    // What was learnt about a source stays when it is switched off or closed, and has no effect until it is back.
    const inUse = new Map();
    for (const [id, signal] of Object.entries(data.signals)) {
      if (!desk.items.seesSource(signal.sourceKey)) continue;
      const story = desk.items.storyLead?.(id) || id;
      if (!inUse.has(story) || inUse.get(story).at <= signal.at) inUse.set(story, signal);
    }
    desk.lessons = learn(Object.fromEntries(inUse), now(), { wrong: desk.taste.wrong(), sameAs: desk.taste.sameAs, nameOf: desk.taste.nameOf });
  }

  return { feedOf, sourceKey, topicOf, observe, recordFeedback, addFound, isLearningPaused, isLearningOff, forgetVisits, forgetActions, relearn, localOnlyBoost, clearLocalOnly, forgetLocalOnly };
}
