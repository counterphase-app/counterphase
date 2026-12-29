/**
 * What Counterphase learns from what the person opens, reads, saves, passes over and dismisses. Works without AI.
 * The signals never leave this computer. With an AI, the names of a few public sources and topics go with a request.
 * Mail, events and notes never do.
 *
 * One signal per item, always derived from its current state and the visits to it, so undoing an action also undoes
 * what was learnt from it. What becomes of them is in habits.mjs. The weights are in `server/standard/algorithm.jsonc`.
 */
import { isVideoItem } from '../../../src/shared/itemType.js';
import { CounterphaseError } from '../../errors.mjs';
import { algorithm } from './algorithm.mjs';

export { forgetLesson, learn } from './habits.mjs';

const MAX_SIGNALS = 2000;
/** Nobody reads or plays one item for longer than this. */
const MAX_SECONDS = 48 * 3600;
/** Unpinning straight after an accidental pin (within the toast window) gives no signal at all. */
export const PIN_UNDO_WINDOW_MS = 15_000;

/**
 * @typedef {'mattered' | 'pinned' | 'addedToBrief' | 'saved' | 'finished' | 'read' | 'opened' | 'later' | 'unpinned' | 'left' | 'passed' | 'dismissed' | 'glanced' | 'exposed'} Did
 *   `glanced` earns nothing. It is kept so a visit's ratios stay attached to the item. `exposed` earns nothing either: a top
 *   pick was seen and left, and nothing else is known of it. What that means is in rotation.mjs.
 * @typedef {{
 *   opened: boolean,
 *   original: boolean,
 *   left: boolean,
 *   focus: boolean,
 *   expanded: boolean,
 *   fullText: boolean,
 *   teaser: boolean,
 *   readRatio: number,
 *   seenRatio: number,
 *   endReached: boolean,
 *   playedRatio: number,
 * }} Visit
 *   All visits to one item together, kept as bounded ratios (0 to 1) rather than minutes.
 * @typedef {{ sourceKey: string, source: string, topic?: string, did?: Did, at: number, feedback?: { wish: 'more' | 'less', at: number }, visit?: Visit, passed?: boolean, exposed?: import('./rotation.mjs').Exposed, mattered?: boolean,
 *   skip?: string[], act?: string, value?: number, kind?: string, creator?: string, subjects?: string[], angle?: string }} Signal
 *   `skip` says for which lines the person let Counterphase forget it, see habits.mjs. `act` and `value` are for earlier versions
 */

// ---- Visits ------------------------------------------------------------------------------------

const RATIO_FIELDS = ['readRatio', 'seenRatio', 'playedRatio'];
const FLAG_FIELDS = ['opened', 'original', 'left', 'focus', 'reader', 'expanded', 'endReached', 'fullText', 'teaser', 'userInitiated', 'autoplay', 'durationKnown'];

const isTeaserBody = (body, rules) => {
  const words = String(body || '').match(/\S+/g)?.length || 0;
  return words < rules.fullTextWords * (/(?:…|\.\.\.)[\])]?\s*$/.test(String(body || '')) ? 3 : 1);
};

/**
 * Check a ratio report from the browser or phone and merge it with what is known.
 * Only bounded ratios (0..1) and flags are accepted — never raw minutes or seconds of reading/playback.
 * Ratios merge by maximum so repeated reports never inflate a signal.
 *
 * @param {Visit | undefined} before
 * @param {any} report   Ratio report for one item
 * @param {{ kind?: string }} [item]
 * @returns {Visit}
 */
export function addVisit(before, { id: _id, ...given }, item) {
  // How long ago it ended says nothing about the item.
  const { idle = 0, generation, ...report } = given;
  if (generation !== undefined && !(Number.isSafeInteger(generation) && generation >= 0)) {
    throw new CounterphaseError('That visit is not valid.', 'invalid_request');
  }
  if (typeof idle !== 'number' || !Number.isFinite(idle) || !(idle >= 0 && idle <= MAX_SECONDS)) {
    throw new CounterphaseError('That visit is not valid.', 'invalid_request');
  }
  for (const [name, value] of Object.entries(report)) {
    const isValid = RATIO_FIELDS.includes(name)
      ? typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
      : FLAG_FIELDS.includes(name) && typeof value === 'boolean';
    if (!isValid) throw new CounterphaseError('That visit is not valid.', 'invalid_request');
  }

  const prev = {
    opened: Boolean(before?.opened),
    original: Boolean(before?.original),
    left: Boolean(before?.left),
    focus: Boolean(before?.focus),
    expanded: Boolean(before?.expanded),
    fullText: Boolean(before?.fullText),
    teaser: Boolean(before?.teaser),
    readRatio: clampRatio(before?.readRatio),
    seenRatio: clampRatio(before?.seenRatio),
    endReached: Boolean(before?.endReached),
    playedRatio: clampRatio(before?.playedRatio),
  };

  const kind = item?.kind;
  const isMedia = kind === 'podcast' || isVideoItem(item);
  const canRead = isMedia ? false : kind === 'reading' ? Boolean(report.focus || (report.reader && report.opened)) : Boolean(report.focus || report.expanded || (report.reader && report.opened));
  const incomingFull = report.fullText === true && report.teaser !== true;
  const incomingTeaser = report.teaser === true;
  const upgradesFromTeaser = Boolean(incomingFull && prev.teaser && !prev.fullText);
  const downgradedToTeaser = Boolean(prev.fullText && (incomingTeaser || report.fullText === false));

  let { readRatio, seenRatio, endReached, fullText, teaser } = prev;
  if (canRead && !downgradedToTeaser) {
    const incomingRead = clampRatio(report.readRatio);
    const incomingSeen = clampRatio(report.seenRatio);
    const incomingEnd = Boolean(report.endReached);
    if (upgradesFromTeaser) {
      readRatio = incomingRead;
      seenRatio = incomingSeen;
      endReached = incomingEnd;
    } else {
      readRatio = Math.max(readRatio, incomingRead);
      seenRatio = Math.max(seenRatio, incomingSeen);
      endReached = endReached || incomingEnd;
    }
    if (incomingFull) {
      fullText = true;
      teaser = false;
    } else if (incomingTeaser && !fullText) {
      teaser = true;
    }
  }

  // Autoplay without a person's play and unknown duration earn zero playback credit.
  const canPlay = (!kind || isMedia) && report.userInitiated === true && report.autoplay !== true && report.durationKnown !== false;
  const playedRatio = canPlay ? Math.max(prev.playedRatio, clampRatio(report.playedRatio)) : prev.playedRatio;

  return {
    opened: prev.opened || Boolean(report.opened),
    original: prev.original || Boolean(report.original),
    left: prev.left || Boolean(report.left),
    focus: prev.focus || Boolean(report.focus || (report.reader && report.opened)),
    expanded: prev.expanded || Boolean(report.expanded || report.focus),
    fullText,
    teaser,
    readRatio,
    seenRatio,
    endReached,
    playedRatio,
  };
}
const clampRatio = (value) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.max(0, Math.min(1, value)) * 10_000) / 10_000 : 0);

/**
 * What the visits to an item mean. Null when the person did not open or engage with it.
 * @param {Visit} visit
 * @param {{ kind?: string, body?: string, media?: { durationSec?: number } }} item
 * @returns {'finished' | 'read' | 'left' | 'glanced' | null}
 */
export function judgeVisit(visit, item = {}) {
  const { kind = 'reading', body = '' } = item;
  const rules = algorithm().visit;
  const {
    opened = false,
    original = false,
    left = false,
    focus = false,
    expanded = false,
    fullText = false,
    teaser = false,
    readRatio = 0,
    seenRatio = 0,
    endReached = false,
    playedRatio = 0,
  } = visit || {};

  if (kind === 'podcast' || isVideoItem(item)) {
    if (playedRatio >= rules.finishedShare) return 'finished';
    if (playedRatio >= rules.readShare) return 'read';
    if (!opened && !original && !left && !playedRatio) return null;
    if (original) return 'glanced';
    return left ? 'left' : 'glanced';
  }

  const words = String(body || '').match(/\S+/g)?.length || 0;
  if (kind === 'social') {
    // Short posts require deliberate expansion (or Focus) plus time and text seen.
    const isExpanded = Boolean(expanded || focus);
    if (isExpanded && words > 0) {
      if (!teaser && readRatio >= rules.finishedShare && seenRatio >= rules.finishedShare && endReached) return 'finished';
      if (readRatio >= rules.readShare && seenRatio >= rules.readShare) return 'read';
    }
  } else if (focus) {
    // Reading earns credit in Focus or a deliberate reader; a teaser/excerpt cannot prove completion.
    const isTeaser = Boolean(teaser) || (!fullText && isTeaserBody(body, rules));
    const hasText = Boolean(fullText) || words > 0;
    if (hasText) {
      if (!isTeaser && readRatio >= rules.finishedShare && seenRatio >= rules.finishedShare && endReached) return 'finished';
      if (readRatio >= rules.readShare && seenRatio >= rules.readShare) return 'read';
    }
  }

  if (!opened && !original && !left && !focus && !expanded) return null;
  // Opening the original or the pane alone earns nothing positive (and original is never punished as left).
  if (original) return 'glanced';
  return left ? 'left' : 'glanced';
}

// ---- Signals -----------------------------------------------------------------------------------

/**
 * How far the person got with an item.
 * @param {any} item   With its state
 * @param {Visit} [visit]
 * @param {'read' | 'watched' | 'listened'} [consumed]   Explicitly reported by the person in chat
 */
export const readingOf = (item, visit, consumed) => {
  if (consumed) return 'finished';
  if (visit) return judgeVisit(visit, item);
  return ownState(item.state).read ? 'opened' : null;
};

/** Only what the person did counts, not what an agent tidied up. */
const ownState = ({ byAgent = [], ...state }) => Object.fromEntries(Object.entries(state).filter(([field]) => !byAgent.includes(field)));

/** At most a glance. Somebody who went to the original, or got half-way to "read", may have had what they wanted. @param {Visit} visit */
const isUnread = ({ original, readRatio = 0, playedRatio = 0 }) => !original && Math.max(readRatio, playedRatio) < algorithm().visit.readShare / 2;

/**
 * The strongest thing that the person did with an item.
 * @param {any} item   With its state
 * @param {{ visit?: Visit, passed?: boolean, exposed?: import('./rotation.mjs').Exposed, mattered?: boolean, consumed?: 'read' | 'watched' | 'listened', unpinned?: boolean }} [seen]
 * @returns {Did | null}
 */
export function evidenceOf(item, { visit, passed, exposed, mattered, consumed, unpinned } = {}) {
  const { evidence } = algorithm();
  const state = ownState(item.state);
  const reading = readingOf(item, visit, consumed);
  /** @type {Did[]} */
  const wanted = mattered ? ['mattered'] : [];
  if (state.pinned) wanted.push('pinned');
  if (state.briefDay) wanted.push('addedToBrief');
  if (consumed && reading === 'finished') wanted.push('finished');
  if (state.saved || state.userNote) wanted.push('saved');
  if (['finished', 'read', 'opened'].includes(reading) && evidence[reading] > 0 && !wanted.includes(/** @type {Did} */ (reading))) wanted.push(/** @type {Did} */ (reading));
  if (state.status === 'later') wanted.push('later');
  if (wanted.length) return wanted.reduce((best, did) => (evidence[did] > evidence[best] ? did : best));
  // Put away without reading it, by whichever key, button or menu. Opening it first makes no difference: the reader opens
  // the next item by itself after one is archived.
  if (state.status === 'done' && (visit ? isUnread(visit) : !reading)) return 'dismissed';
  if (reading === 'left') return 'left';
  if (unpinned) return 'unpinned';
  if (passed && !reading && !visit?.opened) return 'passed';
  return reading || (exposed ? 'exposed' : null);
}

/** For a version before this one, so that going back works. It knows four acts. */
export function forEarlierVersions(did) {
  const act = { mattered: 'saved', pinned: 'saved', addedToBrief: 'saved', saved: 'saved', later: 'later', unpinned: 'dismissed', left: 'dismissed', passed: 'dismissed', dismissed: 'dismissed' }[did] || 'read';
  return { act, value: algorithm().evidence[did] ?? 0 };
}

const MAX_SIGNAL_MS = 180 * 86_400_000;

/** @param {Record<string, Signal>} signals  Changed in place @param {number} now */
export function keepNewest(signals, now) {
  for (const [id, { at }] of Object.entries(signals)) if (now - Math.max(at, signals[id].feedback?.at ?? 0) > MAX_SIGNAL_MS) delete signals[id];
  const ids = Object.keys(signals);
  if (ids.length <= MAX_SIGNALS) return;
  const isWeak = (id) => ['passed', 'glanced', 'exposed'].includes(signals[id].did);
  ids.sort((a, b) => isWeak(b) - isWeak(a) || signals[a].at - signals[b].at);
  for (const id of ids.slice(0, ids.length - MAX_SIGNALS)) delete signals[id];
}
