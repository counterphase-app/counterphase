/**
 * The bonsai. It drinks when the person reads or finishes something, or waters it. It keeps two numbers: when that was
 * last, and how many days of care it had. Which items those were is not kept. A visit is no drink, but a tree that is
 * well stays well for two more days. One that became thirsty waits for water.
 */
import { EVENTS } from '../../contract.mjs';

const DAY_MS = 86_400_000;
/** As long as the tree is well. See src/panel/bonsai/care.js. */
const WELL_MS = 2 * DAY_MS;
const SAVE_AFTER_MS = 10 * 60_000;

/** @param {any} value   From the file */
export function readBonsai(value) {
  const isRight = [value?.wateredAt, value?.tended].every((number) => Number.isFinite(number) && number >= 0);
  return isRight ? { wateredAt: value.wateredAt, tended: value.tended, ...(value.visitedAt > 0 && Number.isFinite(value.visitedAt) ? { visitedAt: value.visitedAt } : {}) } : null;
}

/** @param {Pick<import('../../contract.mjs').ModuleContext, 'store' | 'now' | 'briefSignal'>} ctx @param {{ saved: any, save: () => Promise<void> }} options */
export function growBonsai({ store, now, briefSignal }, { saved, save }) {
  let savedAt = 0;

  /** One drink a day earns the whole day, and many on one day earn no more than that. */
  function water() {
    const at = now();
    const dry = Math.max(0, at - saved.bonsai.wateredAt);
    saved.bonsai = { wateredAt: Math.max(at, saved.bonsai.wateredAt), tended: saved.bonsai.tended + Math.min(1, dry / DAY_MS) };
  }

  function saveSometimes() {
    if (now() - savedAt < SAVE_AFTER_MS) return;
    savedAt = now();
    void save();
  }

  store.events.on(EVENTS.stateChanged, ({ by }) => {
    if (briefSignal?.().aborted || by !== 'person' || !saved.bonsai) return;
    water();
    saveSometimes();
  });

  return {
    /** A new tree starts with a drink. Another one later keeps the growth. */
    plant() {
      saved.bonsai ||= { wateredAt: now(), tended: 0 };
    },
    /** The person looks at the page. */
    visit() {
      const at = now();
      const { wateredAt, visitedAt = 0 } = saved.bonsai || {};
      const seenAt = Math.max(wateredAt, visitedAt);
      if (!saved.bonsai || at <= seenAt || at - seenAt > WELL_MS) return;
      saved.bonsai = { ...saved.bonsai, visitedAt: at };
      saveSometimes();
    },
    async water() {
      if (!saved.bonsai) return;
      water();
      await save();
    },
  };
}
