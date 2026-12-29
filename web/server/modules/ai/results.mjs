import { isSocialPost } from '../../../src/shared/socialSummary.js';
import { isGrokX } from '../../../src/shared/xPost.js';
/** Summaries of opened items, for every client. Nothing here starts a call before the item has stayed open. */
import { CounterphaseError } from '../../errors.mjs';
import { SENT_KINDS } from './limits.mjs';
import { currentFeedSummary, feedResultIsCurrent } from './order.mjs';
import { itemText, MIN_TEXT_CHARS } from './prompt.mjs';

const RESULT_MAX_AGE_MS = 60 * 24 * 3_600_000;
const ATTEMPTS_MAX_AGE_MS = 90 * 24 * 3_600_000;
/** A browser tab asks again every second or two while its item is open. Without that, it has moved on. */
const OPENED_TTL_MS = 15_000;
const MAX_VIEWERS = 50;
export const PRIVATE = "Private. Counterphase won't ask your agent to read it. An agent that has its own access can still do so.";

/** @param {import('./index.mjs').Desk} desk */
export function createResults(desk) {
  const { store, now, data } = desk;
  /** Viewer (one browser tab) -> the item it has open and no summary for. */
  const opened = new Map();

  function nextOpened() {
    for (const [viewer, { id, at }] of opened) {
      let isWanted = false;
      try {
        isWanted = now() - at <= OPENED_TTL_MS && summaryState(id).state === 'ready';
      } catch {
        // The item is gone.
      }
      if (!isWanted) opened.delete(viewer);
    }
    return opened.values().next().value?.id;
  }

  /**
   * What can be said about the summary of one item. Never starts a call.
   * @returns {{ state: 'done' | 'working' | 'ready' | 'none' | 'off' | 'limit' | 'paused', message?: string }}
   *   `ready` means that it can be made, `none` that there is not going to be one
   */
  function summaryState(id, door = desk.items) {
    // Checked here and not only in the page, for every client.
    if (typeof id !== 'string' || id.startsWith('note-')) throw new CounterphaseError('Only public items get a summary.', 'invalid_request');
    const raw = door.getItem(id);
    if (!raw) throw new CounterphaseError('This item is no longer here.', 'not_found');
    if (!SENT_KINDS.includes(raw.kind || 'reading')) throw new CounterphaseError('Only public items get a summary.', 'invalid_request');
    if (!desk.items.getItem(id)) return { state: 'none', message: PRIVATE };
    if (isGrokX(raw) || isSocialPost(raw)) return { state: 'none' };
    const result = data.results[id];
    if (result?.state === 'sent') return { state: 'working' };
    // Keep the paid attempt even when its prose cannot be shown. Opening it must not trigger another call.
    if (result?.at && ((!result.decisionOnly && !result.lean) || result.summaryFailed) && feedResultIsCurrent(raw, result)) return { state: currentFeedSummary(raw, result) ? 'done' : 'none' };
    if (data.mode === 'off' || !desk.limits.provider('read', { isAsked: true, roleOverride: 'intelligence' })?.supported) return { state: 'off' };
    // A headline has nothing to summarise.
    if (itemText(raw).length < MIN_TEXT_CHARS) return { state: 'none' };
    const pause = desk.limits.pauseOf('read', { isAsked: true, roleOverride: 'intelligence' });
    if (pause) return { state: 'paused', message: pause.until === null ? pause.message : 'Summaries are paused. Activity shows when they continue.' };
    if (desk.limits.used('opened') >= data.dailyOpened) return { state: 'limit', message: `Today's ${data.dailyOpened} summaries for opened items are used.` };
    return { state: 'ready' };
  }

  /**
   * Summarise the item that someone has open. Returns at once. Ask again while the item stays open:
   * a request that is not repeated, or is replaced by the same viewer's next one, is dropped before it
   * costs anything. A call that has started is finished and saved.
   *
   * @param {{ id: string | null, viewer: string, door?: import('../../door.mjs').Door }} request   `viewer` is one browser tab or
   *   one phone. Without `id` it has moved on. `door` is that of the one who asks
   */
  function summarise({ id, viewer, door }) {
    if (id === null) {
      opened.delete(viewer);
      return { state: 'none' };
    }
    const answer = summaryState(id, door);
    if (answer.state !== 'ready') {
      opened.delete(viewer);
      return answer;
    }
    if (opened.get(viewer)?.id !== id) opened.delete(viewer);
    if (opened.size >= MAX_VIEWERS && !opened.has(viewer)) throw new CounterphaseError('Too many items are waiting for a summary.', 'unavailable');
    opened.set(viewer, { id, at: now() });
    desk.calls.wake();
    return { state: 'waiting' };
  }

  function prune() {
    const oldest = now() - RESULT_MAX_AGE_MS;
    let removed = 0;
    for (const [id, result] of Object.entries(data.results)) {
      if (result.at < oldest && result.at && !store.hasItem(id)) {
        delete data.results[id];
        removed += 1;
      }
    }
    for (const all of [data.itemSummaries, data.itemNotes]) for (const [id, summary] of Object.entries(all || {})) {
      const present = typeof store.hasStoredItem === 'function' ? store.hasStoredItem(id) : store.hasItem(id);
      if (summary?.at && summary.at < oldest && !present) {
        delete all[id];
        removed += 1;
      }
    }
    const attemptsBefore = new Date(now() - ATTEMPTS_MAX_AGE_MS).toISOString().slice(0, 10);
    store.aiAttempts?.prune?.(attemptsBefore);
    return removed;
  }

  const cache = {
    size: () => Buffer.byteLength(JSON.stringify(data.itemSummaries)) + Buffer.byteLength(JSON.stringify(data.itemNotes || {})) + Buffer.byteLength(JSON.stringify(data.sourceWeek || {})) + Buffer.byteLength(JSON.stringify(data.results)) + (data.writtenEdition ? Buffer.byteLength(JSON.stringify(data.writtenEdition)) : 0),
    /** Apart from what is being made now. */
    async clear() {
      data.writtenEdition = null;
      desk.itemSummaries.forget(() => true);
      desk.sourceWeek?.forget(() => true);
      for (const key of Object.keys(data.sourceWeek || {})) delete data.sourceWeek[key];
      for (const [id, { state }] of Object.entries(data.results)) if (state !== 'sent') delete data.results[id];
      await desk.saved.save();
      store.touch();
    },
  };

  return { nextOpened, summarise, prune, cache, hasOpened: () => opened.size > 0 };
}
