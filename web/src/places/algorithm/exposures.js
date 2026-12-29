/**
 * Counts when a card in the Feed's two top sections was seen and left: half of it in view for a moment while the person
 * used the page, and nothing done with it before they left the Feed. Once for each item in a visit, so scrolling up and
 * down counts for nothing more. Told to the person's own server only when they leave, so no pick moves while they look.
 */
import { ROTATION } from '../../shared/pickRotation.js';

/** A longer pause between two looks means that the computer slept or the page was hidden. */
const MAX_GAP_MS = 5000;
/** What the person can have done with it, besides opening and playing. */
const stateOf = (item) => JSON.stringify([item?.status, item?.saved, item?.pinned, item?.briefDay, item?.userNote, item?.lowered, item?.sectionChoice]);

/**
 * @param {{
 *   peek: () => any,
 *   view: { topCards?: (ids: string[], share: number, narrow?: boolean) => string[] | null },
 *   now: () => number,
 *   time?: () => number,
 *   send: (report: { exposed: string[], idle: number }) => unknown,
 *   onNewVisit?: (sent: unknown) => void,
 * }} options   `now` measures short times, `time` is the clock on the wall
 */
export function createExposures({ peek, view, now, time = Date.now, send, onNewVisit = () => {} }) {
  const isOn = () => Boolean(peek().server.ai?.measure && peek().server.ai.replacesSeen);
  let lookedAt = -Infinity;
  /** When the person last did something in the Feed. */
  let activeAt = 0;
  let isInFeed = false;
  const since = new Map();
  /** Seen in this visit and not told yet, with the item's state then. */
  const seen = new Map();
  const counted = new Set();
  /** Opened or played in this visit. */
  const used = new Set();

  function reset() {
    since.clear();
    seen.clear();
    counted.clear();
    used.clear();
    activeAt = 0;
  }

  const topIds = (state) => {
    if (state.section !== 'feed' || (state.statusFilter || 'active') !== 'active') return [];
    const { first = [], knowing = [] } = state.feed?.sortHold?.rendered?.tiers || {};
    return [...first, ...knowing].map(({ id }) => id);
  };

  /** What was seen and left. */
  function flush() {
    since.clear();
    if (!seen.size) return undefined;
    const items = new Map(peek().items.map((item) => [item.id, item]));
    const exposed = [...seen].filter(([id, before]) => !used.has(id) && items.has(id) && stateOf(items.get(id)) === before).map(([id]) => id);
    for (const id of seen.keys()) counted.add(id);
    seen.clear();
    return exposed.length ? send({ exposed, idle: Math.max(0, Math.round((time() - activeAt) / 1000)) }) : undefined;
  }

  /** @param {{ inputAt: number, inputTime: number, idleMs: number, isInUse: boolean, narrow?: boolean }} person */
  function look({ inputAt, inputTime, idleMs, isInUse, narrow }) {
    if (!isOn()) return reset();
    const ids = topIds(peek());
    const wasInFeed = isInFeed;
    isInFeed = ids.length > 0;
    // They left the Feed, or its top sections are not what it shows.
    if (!isInFeed) return void flush();
    if (activeAt && time() - activeAt >= ROTATION.visitGapMs) {
      const sent = flush();
      reset();
      // Opened again later, the list was put in order by that.
      if (wasInFeed) onNewVisit(sent);
    }
    const at = now();
    if (at - lookedAt > MAX_GAP_MS) since.clear();
    lookedAt = at;
    if (!isInUse || at >= inputAt + idleMs) return since.clear();
    const inView = view.topCards?.(ids, ROTATION.seenShare, narrow);
    if (!inView) return since.clear();
    activeAt = Math.max(activeAt, inputTime);
    for (const id of since.keys()) if (!inView.includes(id)) since.delete(id);
    for (const id of inView) {
      if (!since.has(id)) since.set(id, at);
      else if (at - since.get(id) >= ROTATION.seenMs && !counted.has(id) && !seen.has(id)) seen.set(id, stateOf(peek().items.find((item) => item.id === id)));
    }
  }

  return {
    look,
    flush,
    reset,
    /** After every change of the page. */
    follow({ openedId, podcast }) {
      if (openedId) used.add(openedId);
      if (podcast?.playingId) used.add(podcast.playingId);
    },
  };
}
