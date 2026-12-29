/** What the person did that is not a change to an item: how long they looked, what they passed over, what mattered. */
import { CounterphaseError } from '../../errors.mjs';
import { ROTATION } from '../../../src/shared/pickRotation.js';
import { addVisit, evidenceOf } from './learning.mjs';
import { addExposure } from './rotation.mjs';

const MAX_EXPOSED = 50;
const MAX_IDLE_SECONDS = 48 * 3600;

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** @param {import('./index.mjs').Desk} desk */
export function createVisits(desk) {
  const { doors, data } = desk;

  /** What an item teaches now, to see whether something new was learnt. */
  const weightOf = (id) => desk.weights.evidence[data.signals[id]?.did] ?? 0;

  /**
   * One part of a visit, measured by the browser. A hidden tab reports what it has and can continue later.
   * @returns {boolean} Whether it taught something, so that the lists are in another order from now on
   */
  function recordVisit(report) {
    if (!isRecord(report) || typeof report.id !== 'string') throw new CounterphaseError('That visit is not valid.', 'invalid_request');
    if (report.generation !== undefined && report.generation !== (data.visitGeneration ?? 0)) return false;
    let item = desk.items.getItem(report.id);
    // Nothing is measured about a private item, and the page need not know that before it asks.
    if (!item && doors.person.getItem(report.id)) return false;
    if (!item) throw new CounterphaseError('This item is no longer here.', 'not_found');
    const members = desk.items.storyMembers?.(item.id) || [];
    const learningItem = members.map((id) => desk.items.getItem(id)).find((one) => one && desk.events.isPublic(one));
    if (learningItem) item = learningItem;
    if (item.kind === 'mail') {
      // Validate L4 ratio payload and forward permitted mail visits to the mail module (newsletters only; never enters Feed signals).
      addVisit(undefined, report, { kind: 'reading' });
      if (!desk.learning.isLearningOff() && !desk.learning.isLearningPaused()) {
        desk.store.events?.emit?.('mail-visit', { id: item.id, report, at: desk.now() });
      }
      return false;
    }
    if (!desk.events.isPublic(item)) throw new CounterphaseError('Visits to mail, events and notes are not measured.', 'invalid_request');
    const visit = addVisit(data.signals[item.id]?.visit, report, item);
    const collecting = !desk.learning.isLearningOff() && !desk.learning.isLearningPaused();
    if (collecting && (visit.opened || visit.focus || visit.expanded || visit.playedRatio > 0)) {
      desk.frontPage.use(desk.groups.leads.get(item.id) ?? item.id, (report.idle || 0) * 1000);
    }
    const before = weightOf(item.id);
    desk.learning.observe(item.id, { visit });
    // Feed/social reading and listening/watching feed the local people record (never mail/events/notes,
    // and skipped while learning is paused/off to match the existing `mail-visit` gate).
    if (['reading', 'social', 'podcast', 'video'].includes(item.kind)
      && !desk.learning.isLearningOff()
      && !desk.learning.isLearningPaused()) {
      desk.store.events?.emit?.('item-visited', { item, visit, at: desk.now() });
    }
    desk.learning.relearn();
    desk.saved.saveSoon();
    const hasLearnt = weightOf(item.id) !== before;
    // Without this a page that asks again hears that nothing changed.
    if (hasLearnt) desk.store.touch();
    return hasLearnt;
  }

  /**
   * Top picks of the Feed that were seen and left in one visit, see src/places/algorithm/exposures.js.
   * @returns {boolean} Whether one of them may give way now
   */
  function recordExposures(report) {
    const { exposed, idle = 0, generation, ...rest } = report;
    const isValid = !Object.keys(rest).length && Array.isArray(exposed) && exposed.length <= MAX_EXPOSED && exposed.every((id) => typeof id === 'string')
      && Number.isSafeInteger(idle) && idle >= 0 && (generation === undefined || (Number.isSafeInteger(generation) && generation >= 0));
    if (!isValid) throw new CounterphaseError('That visit is not valid.', 'invalid_request');
    if (!data.replacesSeen || desk.learning.isLearningPaused() || desk.learning.isLearningOff()) return false;
    if (generation !== undefined && generation !== (data.visitGeneration ?? 0)) return false;
    // A report can come long after the person left.
    const at = desk.now() - Math.min(idle, MAX_IDLE_SECONDS) * 1000;
    let mayGiveWay = false;
    for (const id of new Set(exposed)) {
      const item = desk.items.getItem(id);
      if (!desk.events.isPublic(item) || item.state?.pinned || (item.state?.status ?? 'active') !== 'active') continue;
      const before = data.signals[id];
      // More or less like this, said in the same visit, is an answer.
      if (before?.feedback && at - before.feedback.at < ROTATION.visitGapMs) continue;
      const next = addExposure(before?.exposed, at);
      if (next === before?.exposed) continue;
      desk.learning.observe(id, { exposed: next, at });
      mayGiveWay ||= next.count >= ROTATION.exposures;
    }
    desk.saved.saveSoon();
    if (mayGiveWay) desk.store.touch();
    return mayGiveWay;
  }

  /** What the person saw on a page that they replaced, and did not open. */
  function recordPassed(ids, page) {
    if (desk.learning.isLearningPaused() || desk.learning.isLearningOff()) return;
    const shown = new Set([...page.top, ...page.more]);
    for (const id of new Set(ids)) {
      const item = shown.has(id) && desk.items.getItem(id);
      if (desk.events.isPublic(item) && ['exposed', null].includes(evidenceOf(item, data.signals[id]))) desk.learning.observe(id, { passed: true });
    }
    desk.learning.relearn();
  }

  /** The person says that something mattered, also when Counterphase had left it out. */
  function sayMattered({ id, url, undo = false }) {
    const item = id ? desk.items.getItem(id) : desk.items.findByLink(url);
    const hidden = !item && (id ? doors.person.getItem(id) : doors.person.findByLink(url));
    if (hidden) return { found: true, id: hidden.id, title: hidden.title, mattered: false, text: 'It is private, so nothing is learnt from it.' };
    if (!item) return { found: false, text: 'No source of yours had this.' };
    if (!desk.events.isPublic(item)) return { found: true, id: item.id, title: item.title, mattered: false, text: 'Nothing is learnt from mail, events or notes.' };
    const isOff = desk.learning.isLearningOff();
    const isPaused = desk.learning.isLearningPaused();
    const isIgnored = (isOff || isPaused) && !undo;
    if (!isIgnored) desk.learning.observe(item.id, { mattered: !undo });
    desk.learning.relearn();
    if (isIgnored) {
      const note = isOff ? 'Learning is off, so this changes nothing.' : 'Learning is paused, so this changes nothing.';
      return { found: true, id: item.id, title: item.title, mattered: false, text: `${desk.missed.whyLeftOut(item.id)} ${note}` };
    }
    return { found: true, id: item.id, title: item.title, mattered: !undo, text: undo ? 'Taken back.' : desk.missed.whyLeftOut(item.id) };
  }

  /** The person said in chat that they read, watched or listened to this item. Records 'finished' (+2) once per item. */
  function recordConsumed({ id, consumed }) {
    if (typeof id !== 'string' || !['read', 'watched', 'listened'].includes(consumed)) {
      throw new CounterphaseError('Name one item and how it was finished (read, watched or listened).', 'invalid_request');
    }
    const item = desk.items.getItem(id);
    if (!item) return { found: false, recorded: false };
    if (!desk.events.isPublic(item)) return { found: true, recorded: false };
    if (desk.learning.isLearningOff() || desk.learning.isLearningPaused()) return { found: true, recorded: false };
    desk.learning.observe(item.id, { consumed });
    desk.learning.relearn();
    desk.saved.saveSoon();
    return { found: true, recorded: data.signals[item.id]?.did === 'finished' || Boolean(data.signals[item.id]?.consumed) };
  }

  return { recordVisit, recordExposures, recordPassed, sayMattered, recordConsumed };
}
