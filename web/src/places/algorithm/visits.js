/**
 * Measures visits in `counterphase serve`: reading ratios (time vs expected reading time at 230 wpm and
 * corresponding text seen), distinct audio/video playback ratios (merged intervals ÷ duration), and what was seen on
 * the front page.
 *
 * Only bounded ratios and flags leave this file — never minutes or raw reading/playback seconds — and only to the
 * person's own server when a visit ends, leaves Focus, stops playing, gets to "read" or "finished", or the page is hidden or closed.
 */

import { isVideoItem } from '../../shared/itemType.js';
import { isFlow } from '../feed/flow/state.js';
import { createExposures } from './exposures.js';

/** Public Feed items and permitted newsletters may contribute visit evidence. */
const MEASURED_KINDS = ['reading', 'podcast', 'video', 'social'];
const isNewsletterMail = (item) => Boolean(item && item.kind === 'mail' && !item.private && item.mail?.group === 'news' && item.mail?.category === 'newsletter');
const TICK_MS = 1000;
/** A longer pause between two looks at the clock means that the computer slept. */
const MAX_GAP_MS = 5000;
/** Scrolling goes on for a moment after a gesture. Later than this the page moved by itself, for example for a new item. */
const SCROLL_AFTER_MS = 2000;
/** Upper speed allowance when checking that a media progress step was playback rather than a seek. */
const MAX_SPEED = 4;
const MAX_IDLE_SECONDS = 48 * 3600;
const MAX_REMEMBERED = 200;
/** While the list scrolls, its top picks are looked at this often. */
const TOP_LOOK_MS = 250;
/** While something plays, this much more of it is reported at once. The app can be closed without a last word. */
const PLAYED_STEP = 0.1;

/** Reading is reported at once when it reaches one of these shares, which is where it starts to count for more. */
const readSteps = (measure) => [measure.readShare ?? DEFAULT_READ_SHARE, measure.finishedShare ?? DEFAULT_FINISHED_SHARE];

const DEFAULT_WPM = 230;
const DEFAULT_END_SHARE = 0.95;
const DEFAULT_READ_SHARE = 0.3;
const DEFAULT_FINISHED_SHARE = 0.8;
const DEFAULT_FULL_TEXT_WORDS = 150;
const DEFAULT_GLANCE_SECONDS = 1;
const DEFAULT_LEFT_SECONDS = 5;

const roundRatio = (value) => (Number.isFinite(value) ? Math.round(Math.max(0, Math.min(1, value)) * 10_000) / 10_000 : 0);
const validDuration = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
const validRate = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 16 ? value : 0);
const countWords = (text) => String(text || '').match(/\S+/g)?.length || 0;

/** Merge `[start, end]` into a sorted list of disjoint intervals. */
export function mergeInterval(intervals, start, end) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) return intervals;
  let lo = Math.max(0, start);
  let hi = end;
  if (!(hi > lo)) return intervals;
  const next = [];
  let placed = false;
  for (const [a, b] of intervals) {
    if (b < lo) {
      next.push([a, b]);
    } else if (hi < a) {
      if (!placed) { next.push([lo, hi]); placed = true; }
      next.push([a, b]);
    } else {
      lo = Math.min(lo, a);
      hi = Math.max(hi, b);
    }
  }
  if (!placed) next.push([lo, hi]);
  return next;
}

/** Total length covered by disjoint intervals, clipped to `[0, max]`. */
export function spanOf(intervals, max = Infinity) {
  let total = 0;
  for (const [a, b] of intervals) {
    const start = Math.max(0, Math.min(a, max));
    const end = Math.max(0, Math.min(b, max));
    if (end > start) total += end - start;
  }
  return total;
}

const runsText = (runs = []) => runs.map(({ text = '' }) => text).join('');
function countArticleWords(blocks) {
  let total = 0;
  for (const block of blocks) {
    if (block.type === 'quote') total += countWords((block.parts || []).map(runsText).join(' '));
    else if (block.type === 'list') total += countWords((block.items || []).map(runsText).join(' '));
    else if (block.type === 'code') total += countWords(block.text);
    else if (block.type !== 'picture') total += countWords(runsText(block.runs));
  }
  return total;
}

function readingMeta(state, item, measure) {
  const wpm = measure?.wordsPerMinute ?? DEFAULT_WPM;
  const fullTextWords = measure?.fullTextWords ?? DEFAULT_FULL_TEXT_WORDS;
  const leftSeconds = measure?.leftSeconds ?? DEFAULT_LEFT_SECONDS;
  if (item.kind === 'social') {
    const words = countWords(item.body);
    const expectedMs = words > 0 ? Math.max(leftSeconds * 1000, (words / wpm) * 60_000) : 0;
    return { words, expectedMs, fullText: false, teaser: false };
  }
  if (item.kind === 'reading' || isNewsletterMail(item)) {
    const article = item.kind === 'reading' && !item.private ? state.articles?.[item.id] : null;
    if (article?.state === 'ready' && Array.isArray(article.blocks)) {
      const words = countArticleWords(article.blocks);
      return { words, expectedMs: words > 0 ? (words / wpm) * 60_000 : 0, fullText: true, teaser: false };
    }
    const mailDetail = isNewsletterMail(item) ? state.mail?.details?.[item.id] : null;
    const body = String(mailDetail?.text || item.body || '');
    const words = countWords(body);
    const teaser = !words || words < fullTextWords * (/(?:…|\.\.\.)[\])]?\s*$/.test(body) ? 3 : 1);
    const effectiveWords = teaser ? Math.max(words, fullTextWords) : words;
    return { words, expectedMs: words > 0 ? (effectiveWords / wpm) * 60_000 : 0, fullText: !teaser, teaser };
  }
  return { words: 0, expectedMs: 0, fullText: false, teaser: false };
}

function remember(map, id, create) {
  if (map.has(id)) {
    const value = map.get(id);
    map.delete(id);
    map.set(id, value);
    return value;
  }
  const value = create();
  map.set(id, value);
  if (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value);
  return value;
}

/**
 * @param {{
 *   store: ReturnType<import('../state/store.js').createStore>,
 *   send: (report: Record<string, unknown>) => void,
 *   view: ReturnType<typeof watchPage>,
 *   now?: () => number,
 *   time?: () => number,
 *   onNewVisit?: (sent: unknown) => void,
 * }} options   `onNewVisit`: the Feed is open and a new visit to it begins, see exposures.js
 */
export function createVisits({ store, send, view, now = () => performance.now(), time = Date.now, onNewVisit }) {
  let current = null;
  let playing = null;
  let wasInUse = false;
  let wasTextShown = false;
  let measurementKey;
  let agentOpenId = null;
  let agentPlaybackId = null;
  let countedAt = now();
  let inputAt = -Infinity;
  /** The same by the clock on the wall, which also runs while the computer sleeps. */
  let inputTime = 0;
  let page = { id: null, since: new Map(), seen: new Set() };
  /** Cumulative per-item Focus reading progress kept across pauses/hides in this tab. */
  const readingByItem = new Map();
  /** Cumulative per-item merged playback intervals kept across pauses/seeks/switches in this tab. */
  const playedByItem = new Map();
  /** Whether the open item covers the list, as of the last change of the page. Unknown before the first. */
  let narrow = null;
  let topLookedAt = -Infinity;

  // The scroll handler and the tick read plain values only. Working out the whole state each time made scrolling slow.
  const peek = () => (store.peek ? store.peek() : store.getState());
  const rules = () => peek().server.ai?.measure;
  const sendReport = (report) => {
    const generation = rules()?.generation;
    return send(generation === undefined ? report : { ...report, generation });
  };
  const exposures = createExposures({ peek, view, now, time, send: sendReport, onNewVisit });
  /** The Feed's top picks that are in view, see exposures.js. */
  function lookAtTop() {
    if (view.isAgentAction?.()) return;
    exposures.look({ inputAt, inputTime, idleMs: (rules()?.idleSeconds ?? 0) * 1000, isInUse: view.isInUse(), narrow: narrow ?? undefined });
  }
  const speedOfItem = (state, item) => validRate(item?.playSpeed) || validRate(state.podcast?.speed) || 1;
  const isTextShown = () => (view.seenRange ? view.seenRange() !== null : view.isTextShown ? view.isTextShown() : true);
  const progressOf = (id) => remember(readingByItem, id, () => ({ ms: 0, seenIntervals: [], endReached: false, fullText: false, teaser: false, lastKey: '' }));
  const playbackOf = (id) => remember(playedByItem, id, () => ({ intervals: [], durationSec: 0, lastReportedRatio: 0 }));

  /** Add visible, non-idle reading time since the last look. */
  function count() {
    const at = now();
    const gap = at - countedAt;
    const measure = rules();
    if (!measure) {
      countedAt = at;
      wasInUse = view.isInUse();
      return;
    }
    const idleAt = inputAt + measure.idleSeconds * 1000;
    const delta = wasInUse && gap <= MAX_GAP_MS ? Math.max(0, Math.min(at, idleAt) - countedAt) : 0;
    if (current?.canRead && delta > 0 && wasTextShown) {
      progressOf(current.id).ms += delta;
    }
    countedAt = at;
    wasInUse = view.isInUse();
    // Only reading text is measured, and only an item that can be read has it.
    wasTextShown = Boolean(current?.canRead) && isTextShown();
  }

  /** Record the vertical band of reader text currently in view while visible and not idle. */
  function look() {
    if (!current?.canRead) return;
    const measure = rules();
    if (!measure || !view.isInUse()) return;
    if (now() >= inputAt + measure.idleSeconds * 1000) return;
    let range = null;
    if (view.seenRange) {
      range = view.seenRange();
    } else {
      const depth = Math.max(0, Math.min(1, Number(view.depth?.()) || 0));
      if (depth > 0) range = { start: 0, end: depth };
    }
    if (!range || !(range.end > range.start)) return;
    const progress = progressOf(current.id);
    progress.seenIntervals = mergeInterval(progress.seenIntervals, range.start, range.end);
    if (range.end >= (measure.endShare ?? DEFAULT_END_SHARE)) progress.endReached = true;
  }

  /** Cards of the front page that stay in view. */
  function lookAtPage() {
    const { frontPage } = peek();
    if (!frontPage && page.id === null && !page.since.size) return;
    const measure = rules();
    if (page.id !== (frontPage?.id ?? null)) page = { id: frontPage?.id ?? null, since: new Map(), seen: new Set() };
    const at = now();
    const isWatched = frontPage && measure && view.isInUse() && at < inputAt + measure.idleSeconds * 1000;
    const inView = isWatched ? view.cards([...frontPage.top, ...frontPage.more], measure.seenShare, narrow ?? undefined) : [];
    for (const id of page.since.keys()) if (!inView.includes(id)) page.since.delete(id);
    for (const id of inView) {
      if (!page.since.has(id)) page.since.set(id, at);
      else if (at - page.since.get(id) >= measure.seenSeconds * 1000) page.seen.add(id);
    }
  }

  function tick() {
    const slept = now() - countedAt > MAX_GAP_MS;
    count();
    if (slept) page.since.clear();
    look();
    lookAtPage();
    lookAtTop();
    reportReading();
    reportPlayed(PLAYED_STEP);
  }

  /** A report can come long after the person left, so it says so. */
  function idle() {
    const seconds = Math.min(MAX_IDLE_SECONDS, Math.round((time() - inputTime) / 1000));
    return seconds > rules().idleSeconds ? { idle: seconds } : {};
  }

  /** Send bounded reading ratios or, for an item without reading text, navigation flags. */
  function reportVisit() {
    const measure = rules();
    if (!current?.isMeasured || !measure) return;
    const { id, kind, opened, original, canRead, meta } = current;

    if (canRead) {
      const progress = progressOf(id);
      const hasExpected = meta.expectedMs > 0;
      const readRatio = hasExpected ? roundRatio(progress.ms / meta.expectedMs) : 0;
      const seenRatio = roundRatio(spanOf(progress.seenIntervals, 1));
      const endReached = progress.endReached;
      const glanceMs = (measure.glanceSeconds ?? DEFAULT_GLANCE_SECONDS) * 1000;
      const leftMs = (measure.leftSeconds ?? DEFAULT_LEFT_SECONDS) * 1000;
      const readShare = measure.readShare ?? DEFAULT_READ_SHARE;
      const isLeft = current.inFocus && opened && !original && progress.ms >= glanceMs && progress.ms < leftMs && !(readRatio >= readShare && seenRatio >= readShare);

      const report = {
        id,
        opened,
        original,
        ...(current.inFocus ? { focus: true } : { reader: true }),
        ...(kind === 'social' ? { expanded: true } : {}),
        ...(kind === 'reading' || kind === 'mail' ? (meta.fullText ? { fullText: true } : { teaser: true }) : {}),
        ...(hasExpected ? { readRatio, seenRatio, endReached } : {}),
        ...(isLeft ? { left: true } : {}),
        ...idle(),
      };
      const key = JSON.stringify({ ...report, idle: undefined });
      if (key === progress.lastKey && !current.hasLeft) return;
      progress.lastKey = key;
      current.isReported = true;
      current.hasLeft = false;
      sendReport(report);
      return;
    }

    // Newsletter opens without measured reading text need no report.
    if (kind === 'mail') return;
    const isNews = opened && !current.isReported;
    if (!isNews && !current.hasLeft) return;
    current.isReported = true;
    current.hasLeft = false;
    sendReport({ id, opened, original, ...idle() });
  }

  /** The app can be quit without a last word, so what was read is sent when it gets to "read" and to "finished". */
  function reportReading() {
    const measure = rules();
    if (!current?.canRead || !current.isMeasured || !measure || !(current.meta.expectedMs > 0)) return;
    const progress = progressOf(current.id);
    const ratio = Math.min(progress.ms / current.meta.expectedMs, spanOf(progress.seenIntervals, 1));
    const step = readSteps(measure).filter((share) => ratio >= share).length;
    if (step <= (progress.step || 0)) return;
    progress.step = step;
    reportVisit();
  }

  /** Send distinct playback ratio (merged intervals ÷ known duration) for person-initiated playback, from `step` more than before. */
  function reportPlayed(step = 0) {
    if (!playing?.userInitiated || !rules()) return;
    const entry = playbackOf(playing.id);
    const duration = validDuration(entry.durationSec) || validDuration(playing.durationSec);
    if (!duration) return;
    const playedRatio = roundRatio(spanOf(entry.intervals, duration) / duration);
    if (playedRatio <= 0 || playedRatio <= entry.lastReportedRatio || playedRatio < entry.lastReportedRatio + step) return;
    entry.lastReportedRatio = playedRatio;
    sendReport({ id: playing.id, playedRatio, userInitiated: true });
  }

  function update(state) {
    const measure = rules();
    const key = measure ? (measure.generation ?? 0) : null;
    if (key !== measurementKey) {
      if (measurementKey !== undefined) inputAt = -Infinity;
      measurementKey = key;
      current = null;
      playing = null;
      readingByItem.clear();
      playedByItem.clear();
      exposures.reset();
      page = { id: null, since: new Map(), seen: new Set() };
      countedAt = now();
      wasTextShown = false;
    }
    if (!measure) return;
    exposures.follow(state);
    narrow = Boolean(view.isNarrow(state));
    const item = state.selectedItem;
    const inFocus = Boolean(state.focus?.isOpen);
    // Scrolling past in Flow is not opening the item (unless the person entered Focus).
    const isInFlow = !inFocus && isFlow(state) && !state.mobileDetailOpen;
    const shownId = item && !isInFlow && (inFocus || !narrow || state.mobileDetailOpen) ? item.id : null;
    const byAgent = view.isAgentAction?.();
    const markedOpen = shownId !== null && state.openedId === shownId;
    if (shownId !== agentOpenId) agentOpenId = null;
    if (byAgent && (shownId !== current?.id || inFocus !== Boolean(current?.inFocus) || markedOpen !== Boolean(current?.opened))) agentOpenId = shownId;
    const id = shownId === agentOpenId ? null : shownId;
    const openedHere = id !== null && markedOpen;
    const switched = id !== (current?.id ?? null) || inFocus !== Boolean(current?.inFocus)
      || (!inFocus && openedHere !== Boolean(current?.opened));

    if (switched) {
      count();
      reportVisit();
      const sameItem = id !== null && id === current?.id;
      const isNext = !sameItem && current && state.items.find((other) => other.id === current.id)?.status !== 'active';
      const opened = openedHere || Boolean(inFocus && sameItem && current.opened);
      const isMeasured = Boolean(item && !item.private && !item.localLabel?.localOnly && (MEASURED_KINDS.includes(item.kind) || isNewsletterMail(item)));
      const canRead = Boolean(isMeasured && (inFocus || opened) && (!isVideoItem(item) && (item.kind === 'reading' || item.kind === 'social' || isNewsletterMail(item))));

      if (id && canRead) {
        const meta = readingMeta(state, item, rules());
        const progress = progressOf(id);
        if (meta.fullText && progress.teaser && !progress.fullText) {
          Object.assign(progress, { ms: 0, step: 0, seenIntervals: [], endReached: false });
        }
        Object.assign(progress, { fullText: meta.fullText, teaser: meta.teaser });
        current = { id, kind: item.kind, opened, original: Boolean(sameItem && current.original), inFocus, canRead, meta, isMeasured, isReported: false, hasLeft: false };
        look();
      } else if (id && (opened || isNext || sameItem)) {
        current = { id, kind: item.kind, opened, original: Boolean(sameItem && current.original), inFocus: false, canRead: false, meta: null, isMeasured, isReported: Boolean(sameItem && current.isReported), hasLeft: false };
      } else {
        current = null;
      }
    } else if (current) {
      if (state.openedId === id) current.opened = true;
      if (current.canRead) {
        const meta = readingMeta(state, item, rules());
        const progress = progressOf(id);
        if (meta.fullText && !current.meta.fullText) {
          // Whole article finished loading: reset teaser scroll/time so only real article reading counts.
          Object.assign(progress, { ms: 0, step: 0, seenIntervals: [], endReached: false, fullText: true, teaser: false });
        }
        current.meta = meta;
        look();
      }
    }

    wasTextShown = Boolean(current?.canRead && isTextShown());
    const pod = state.podcast || {};
    if (pod.playingId !== agentPlaybackId) agentPlaybackId = null;
    if (byAgent && pod.playingId && pod.playingId !== playing?.id) agentPlaybackId = pod.playingId;
    if (playing && pod.seekSeq !== undefined && pod.seekSeq !== playing.seekSeq) {
      playing.seekSeq = pod.seekSeq;
      playing.position = null;
    }
    if (playing && pod.playingId !== playing.id) {
      reportPlayed();
      playing = null;
    }
    if (pod.playingId && pod.playingId !== agentPlaybackId) {
      const playId = pod.playingId;
      const playItem = state.items.find((one) => one.id === playId);
      const isPerson = !pod.autoPlayed && pod.playOrigin === 'person';
      const durationSec = validDuration(playItem?.durationSec) || validDuration(playItem?.media?.durationSec);
      if (playing?.id === playId) {
        playing.userInitiated = isPerson;
        if (durationSec) {
          playing.durationSec = durationSec;
          playbackOf(playId).durationSec = durationSec;
        }
      } else {
        if (durationSec) playbackOf(playId).durationSec = durationSec;
        playing = {
          id: playId,
          position: Number.isFinite(playItem?.positionSec) ? playItem.positionSec : null,
          at: now(),
          rate: speedOfItem(state, playItem),
          userInitiated: isPerson,
          durationSec,
          seekSeq: pod.seekSeq ?? 0,
        };
      }
    }
  }

  function pause() {
    count();
    look();
    reportVisit();
    reportPlayed();
    exposures.flush();
  }

  function onInput() {
    inputAt = now();
    inputTime = time();
  }

  const timer = setInterval(tick, TICK_MS);
  const unsubscribe = store.subscribe(update);
  view.listen({
    onInput,
    onOpen() { agentOpenId = null; },
    onScroll() {
      if (now() - inputAt < SCROLL_AFTER_MS) onInput();
      look();
      // Between two ticks a card can come and go. Not at every step: it reads where each card stands.
      if (now() - topLookedAt >= TOP_LOOK_MS) {
        topLookedAt = now();
        lookAtTop();
      }
    },
    onFocus() {
      count();
      lookAtTop();
    },
    onHide: pause,
    onOriginal() {
      if (current) Object.assign(current, { original: true, hasLeft: true });
    },
  });

  return {
    /**
     * The player moved on. Distinct playback intervals are merged; seeks, repeats, unknown duration and autoplay earn
     * no extra credit. Background audio counts without input or visibility.
     */
    onProgress(id, position, details = {}) {
      const state = peek();
      const item = state.items.find((one) => one.id === id);
      if (!rules() || !item || item.private || item.localLabel?.localOnly || (item.kind !== 'podcast' && !isVideoItem(item))) return;
      const pod = state.podcast || {};
      // Autoplay without a person's play earns zero.
      if (pod.playingId !== id || agentPlaybackId === id || pod.autoPlayed || pod.playOrigin !== 'person') return;

      const at = now();
      const entry = playbackOf(id);
      const durationSec = validDuration(details.durationSec) || validDuration(item.durationSec) || validDuration(item.media?.durationSec) || validDuration(entry.durationSec);
      if (durationSec) entry.durationSec = durationSec;

      if (details.seeked) {
        playing = {
          id,
          position: Number.isFinite(position) && position >= 0 ? position : null,
          at,
          rate: validRate(details.rate) || playing?.rate || speedOfItem(state, item),
          userInitiated: true,
          durationSec,
          seekSeq: pod.seekSeq ?? 0,
        };
        return;
      }

      const pos = details.ended ? (Number.isFinite(details.endPositionSec) ? details.endPositionSec : position) : position;
      if (!Number.isFinite(pos) || pos < 0) return;

      if (playing?.id === id && playing.position !== null) {
        const dt = Math.max(0, (at - playing.at) / 1000);
        const rate = validRate(details.rate) || validRate(playing.rate) || speedOfItem(state, item);
        const maxStep = dt * Math.max(MAX_SPEED, rate * 1.25) + 1.5;
        const step = pos - playing.position;
        if (step > 0 && step <= maxStep) {
          entry.intervals = mergeInterval(entry.intervals, playing.position, pos);
        }
        Object.assign(playing, { position: pos, at, rate, userInitiated: true, ...(durationSec ? { durationSec } : {}) });
      } else {
        playing = {
          id,
          position: pos,
          at,
          rate: validRate(details.rate) || speedOfItem(state, item),
          userInitiated: true,
          durationSec,
          seekSeq: pod.seekSeq ?? 0,
        };
      }

      if (details.ended) {
        reportPlayed();
        playing = null;
      }
    },
    /** Items of the open front page that were in view for long enough. */
    seen: () => view.isAgentAction?.() ? [] : [...page.seen],
    /** Refresh in the Feed: what was seen and left counts now. Ends when the server has it. */
    tellExposures: () => exposures.flush(),
    stop() {
      clearInterval(timer);
      unsubscribe();
      view.stopListening();
    },
  };
}

/** What has to be known about the page itself. */
export function watchPage(root, isNarrow) {
  const stopper = new AbortController();
  const inside = (box, frame) => Math.max(0, Math.min(box.bottom, frame.bottom, window.innerHeight) - Math.max(box.top, frame.top, 0));
  return {
    isNarrow,
    isAgentAction: () => root.dataset.agentAction === 'true',
    isInUse: () => document.visibilityState === 'visible' && document.hasFocus() && !document.querySelector('dialog[open]'),

    /** Visible vertical fraction `[start, end]` (0..1) of reader text, or null when the text is hidden or collapsed. */
    seenRange() {
      // Focus lies over the reader, which stays in the page behind it.
      const column = root.querySelector('.focus-scroll') || root.querySelector('.detail-col:not(.feed-preview)');
      // Of a post its own words, not the thread around it or the article that it links to.
      const prose = column?.querySelector('.post-card:not(.is-thread) :is(.post-words, .x-post-text)')
        || column?.querySelector('.article-text, .prose, .mail-frame, .post-words');
      if (!prose || prose.closest('details:not([open])')) return null;
      const text = prose.getBoundingClientRect();
      if (!text?.height) return null;
      const frame = column.getBoundingClientRect();
      const top = Math.max(frame.top, 0);
      const bottom = Math.min(frame.bottom, window.innerHeight);
      const start = Math.max(0, Math.min(1, (top - text.top) / text.height));
      const end = Math.max(0, Math.min(1, (bottom - text.top) / text.height));
      return end > start ? { start, end } : null;
    },

    /** How far down the text of the Focus view was in view, from 0 to 1. */
    depth() {
      return this.seenRange()?.end ?? 0;
    },

    /** Which of these have at least this share of their card in view. `narrow`: the open item covers the list. */
    cards(ids, share, narrow = isNarrow()) {
      if (narrow && root.dataset.mobileDetail === 'open') return [];
      const frame = root.querySelector('.feed-col')?.getBoundingClientRect();
      if (!frame) return [];
      return ids.filter((id) => {
        const box = document.getElementById(`item-${id}`)?.getBoundingClientRect();
        return box?.height && inside(box, frame) / box.height >= share;
      });
    },

    /** The same for the Feed's top sections, or null when the page does not show them. */
    topCards(ids, share, narrow) {
      return root.querySelector('.feed-col .priority-list[data-summary-top]') ? this.cards(ids, share, narrow) : null;
    },

    listen({ onInput, onOpen, onScroll, onFocus, onHide, onOriginal }) {
      const listen = (target, names, handler) => {
        for (const name of names) target.addEventListener(name, handler, { capture: true, passive: true, signal: stopper.signal });
      };
      listen(window, ['pointerdown', 'keydown', 'wheel', 'touchmove'], (event) => {
        if (event.isTrusted && !this.isAgentAction()) onInput();
      });
      let pointer = '';
      listen(window, ['pointermove'], ({ isTrusted, screenX, screenY }) => {
        if (!isTrusted || this.isAgentAction()) return;
        // A browser also says this when the page moves under a pointer that rests.
        if (pointer !== `${screenX} ${screenY}`) onInput();
        pointer = `${screenX} ${screenY}`;
      });
      listen(root, ['scroll'], () => {
        if (!this.isAgentAction()) onScroll();
      });
      listen(root, ['click'], (event) => {
        if (event.isTrusted && event.target.closest?.('[data-action="select-item"]')) onOpen();
      });
      listen(root, ['toggle'], ({ target }) => {
        if (target?.matches?.('details.post-warning')) {
          onInput();
          onScroll();
        }
      });
      listen(window, ['focus', 'blur'], onFocus);
      listen(document, ['visibilitychange'], () => (document.visibilityState === 'hidden' ? onHide() : onFocus()));
      listen(window, ['pagehide'], onHide);
      listen(root, ['click', 'auxclick'], ({ target }) => {
        if (target.closest?.('.detail-col .source-link-pill, .focus-scroll .source-link-pill')) onOriginal();
      });
    },
    stopListening: () => stopper.abort(),
  };
}
