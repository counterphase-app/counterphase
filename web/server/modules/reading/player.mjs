/** What plays next, and how fast the person listens to a podcast or channel. The same on all their devices. */
import { CounterphaseError } from '../../errors.mjs';

const MAX_QUEUE = 200;
const MAX_SPEEDS = 500;
const PLAYED = ['podcast', 'video'];

/**
 * @param {import('../../contract.mjs').ModuleContext} ctx
 * @param {Awaited<ReturnType<typeof import('./marks.mjs').openMarks>>} marks   They share one file
 */
export function createPlayer(ctx, marks) {
  /** @param {import('../../door.mjs').Door} door */
  function playable(id, door) {
    const item = typeof id === 'string' ? door.getItem(id) : null;
    if (!PLAYED.includes(item?.kind)) throw new CounterphaseError('That episode is no longer in your feed.', 'not_found');
    return item;
  }

  return {
    /** What still exists. @param {import('../../door.mjs').Door} door */
    queue: (door) => marks.value.queue.filter((id) => door.getItem(id)),

    /** One step, so that two devices do not undo what the other did. `add` goes to the end, or first with `isNext`. */
    async changeQueue({ add, isNext, remove }, door) {
      if (add !== undefined) playable(add, door);
      else if (!Array.isArray(remove) || !remove.every((id) => typeof id === 'string')) throw new CounterphaseError('That is not a change of the queue.', 'invalid_request');
      const gone = new Set(add === undefined ? remove : [add]);
      await marks.update((value) => {
        const others = value.queue.filter((id) => !gone.has(id) && ctx.store.hasItem(id));
        if (add === undefined) return { ...value, queue: others };
        if (others.length >= MAX_QUEUE) throw new CounterphaseError(`The queue holds up to ${MAX_QUEUE}. Remove something first.`, 'invalid_request');
        return { ...value, queue: isNext === true ? [add, ...others] : [...others, add] };
      });
    },

    /** For everything from the same podcast or channel. */
    async saveSpeed({ id, speed }, door) {
      const { feedUrl } = playable(id, door);
      if (typeof speed !== 'number' || !(speed >= 0.5 && speed <= 3)) throw new CounterphaseError('That is not a playback speed.', 'invalid_request');
      await marks.update((value) => {
        const { [feedUrl]: _previous, ...others } = value.speeds;
        return { ...value, speeds: Object.fromEntries([...Object.entries(others).slice(-(MAX_SPEEDS - 1)), [feedUrl, speed]]) };
      });
    },

    /** @param {{ id: string, kind?: string }} item */
    speedOf(item) {
      const { speeds } = marks.value;
      if (!PLAYED.includes(item.kind) || !Object.keys(speeds).length) return undefined;
      return speeds[ctx.doors.person.getItem(item.id)?.feedUrl];
    },

    /** The person stops following it. @param {{ id: string }} source */
    forgetSource: ({ id }) => marks.update((value) => {
      if (!(id in value.speeds)) return value;
      const { [id]: _gone, ...speeds } = value.speeds;
      return { ...value, speeds };
    }),
  };
}
