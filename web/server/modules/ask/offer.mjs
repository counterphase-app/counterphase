/**
 * A question about an episode or a video that nobody has the words of. Counterphase decides from the facts, never from
 * what the model wrote: what the item is, whether there is a transcript, and whether one could be made.
 */
import { needsWhatWasSaid } from '../../../src/shared/asks.js';

const SPOKEN_KINDS = ['podcast', 'video'];

/**
 * How a transcript of this item could be made now: 'captions', 'speech', or '' when there is one or there is no way.
 * @param {any} ctx @param {{ id: string, kind: string }} item
 */
export function wayToTranscript(ctx, { id, kind }) {
  const standing = SPOKEN_KINDS.includes(kind) && ctx.transcriptStanding?.(id);
  if (!standing || standing.has) return '';
  if (standing.canFetchCaptions) return 'captions';
  return kind === 'podcast' && ctx.canTranscribeItem?.(id) ? 'speech' : '';
}

/**
 * Where there is no transcript and none could be made, a question that needs what was said is not suggested: it could
 * not be answered. Those that the description can answer stay, and so does what the person could do, such as saving a
 * date. The item says so to the page, for its own fixed questions.
 * @param {any} ctx @param {any[]} items
 */
export function withoutUnanswerable(ctx, items) {
  return items.map((item) => {
    if (item.private || !SPOKEN_KINDS.includes(item.kind)) return item;
    const standing = ctx.transcriptStanding?.(item.id);
    if (!standing || standing.has || wayToTranscript(ctx, item)) return item;
    const { asks = [], ...rest } = item;
    const kept = asks.filter((one) => !needsWhatWasSaid(one));
    return { ...rest, ...(kept.length ? { asks: kept } : {}), noTranscriptWay: true };
  });
}
