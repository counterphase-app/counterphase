/**
 * What the person left in what they read and play: where they stopped, the passages they highlighted, their notes on
 * those, what plays next and how fast.
 * Kept in the file of this module, and only for the person. An agent and an AI never get any of it.
 */
import { CounterphaseError } from '../../errors.mjs';

const MAX_PLACES = 1000;
const MAX_HIGHLIGHTS = 5000;
const MAX_QUOTE = 4000;
const MAX_NOTE = 5000;
const MAX_BEFORE = 60;
const REMOVED = 'highlight';
const ID_RE = /^hl-[0-9a-f]{16}$/;
export const ITEM_RE = /^(?:feed|src)-[0-9a-f]{24}$/;
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * @typedef {{ block: number, progress: number }} Place   The paragraph at the top of the screen, and how far through the text, 0 to 1
 * @typedef {{ id: string, item: string, quote: string, before: string, note: string, at: number, title: string, source: string, url?: string }} Highlight
 *   `before` is the text in front of it, to find the right one when the same words come twice. It also keeps what the item
 *   was, because the work of the person stays when the item itself has gone from the feed.
 */

/** @param {import('../../contract.mjs').ModuleContext} ctx */
export async function openMarks({ settings, store, now }) {
  const saved = await settings.read();
  let value = {
    places: /** @type {Record<string, Place>} */ (isRecord(saved?.places) ? Object.fromEntries(Object.entries(saved.places).filter(([id]) => store.hasItem(id))) : {}),
    highlights: /** @type {Highlight[]} */ (Array.isArray(saved?.highlights) ? saved.highlights.filter((one) => ID_RE.test(one?.id) && ITEM_RE.test(one.item) && typeof one.quote === 'string') : []),
    queue: /** @type {string[]} */ (Array.isArray(saved?.queue) ? saved.queue.filter((id) => typeof id === 'string') : []),
    /** By the address of a feed. */
    speeds: /** @type {Record<string, number>} */ (isRecord(saved?.speeds) ? saved.speeds : {}),
  };
  let queue = Promise.resolve();
  // After a restart it is another number, because a backup can have taken the place of what an open page knows.
  let changes = now();
  keepBases();

  /** The text of an item stays for as long as something in it is highlighted. */
  function keepBases() {
    const items = new Map(value.highlights.map(({ id, item }) => [id, item]));
    store.cleanBasis('highlight', (id) => items.has(id));
    for (const [id, item] of items) if (!store.findBasedOn(item).some((made) => made.type === 'highlight' && made.id === id)) store.setBasis('highlight', id, [item]);
  }

  /** For “Recently changed”. With the id of the item in its name, so that it goes with the item. */
  const recordRemoved = ({ id, item, quote, before, note, at, title, source, url }) => store.recordChange({
    kind: REMOVED, by: 'person', label: 'Removed the highlight', title, before: { [`${item}:${id}`]: true }, after: { [`${item}:${id}`]: false },
    undo: { path: '/api/reading/highlight', body: { id, item, quote, before, note, at, title, source, ...(url ? { url } : {}) } },
  });
  function endRemoved(id) {
    for (const { n, undo } of store.findChanges(REMOVED)) if (undo.body.id === id) store.endChange(n, { isUndone: true });
  }

  /** One change at a time. Memory changes only after the file is written. */
  function update(change) {
    const run = queue.then(async () => {
      const next = change(value);
      if (next === value) return;
      await settings.write(next);
      if (next.highlights !== value.highlights) changes += 1;
      value = next;
      store.touch();
    });
    queue = run.catch(() => {});
    return run;
  }

  return {
    get value() {
      return value;
    },
    update,
    placeOf: (id) => value.places[id],
    /** @param {string} id @param {Place} place */
    setPlace: (id, place) => update((all) => {
      const { [id]: _before, ...others } = all.places;
      return { ...all, places: Object.fromEntries([...Object.entries(others).slice(-(MAX_PLACES - 1)), [id, place]]) };
    }),

    highlights: () => value.highlights,
    /** Grows with every change, so that another open page knows when to look again. */
    changes: () => changes,
    /**
     * New, or with another note. Undo puts one back with this too.
     * @param {any} input   From the page @param {{ title: string, source: string, url?: string }} about   What it is from
     */
    async putHighlight(input, about) {
      const { id, item: itemId, quote, before = '', note = '', at } = input;
      const isText = (text, max) => typeof text === 'string' && text.length <= max;
      if (!ID_RE.test(id) || !isText(quote, MAX_QUOTE) || !quote.trim() || !isText(before, MAX_BEFORE) || !isText(note, MAX_NOTE)) {
        throw new CounterphaseError('That passage is too long, or empty.', 'invalid_request');
      }
      await update((all) => {
        const known = all.highlights.find((one) => one.id === id);
        if (!known && all.highlights.length >= MAX_HIGHLIGHTS) throw new CounterphaseError('There are too many highlights. Remove some first.', 'invalid_request');
        const madeAt = known?.at || (Number.isSafeInteger(at) && at > 0 && at < now() ? at : now());
        const next = { ...(known || about), id, item: itemId, quote, before, note: note.trim(), at: madeAt };
        return { ...all, highlights: [...all.highlights.filter((one) => one.id !== id), next] };
      });
      store.setBasis('highlight', id, [itemId]);
      store.markDeleted('highlight', id, false);
      endRemoved(id);
    },
    /**
     * A backup does not bring it back.
     * @param {string} id @param {{ isWish?: boolean }} [options]   The person removed it themselves. Not when Undo did, or when it became part of a longer one
     */
    async removeHighlight(id, { isWish = false } = {}) {
      const known = value.highlights.find((one) => one.id === id);
      if (!known) return;
      await update((all) => ({ ...all, highlights: all.highlights.filter((one) => one.id !== id) }));
      store.setBasis('highlight', id, []);
      store.markDeleted('highlight', id);
      if (isWish) recordRemoved(known);
    },

    /** @param {string[]} ids   Of items that the person no longer wants here */
    async forget(ids) {
      const gone = new Set(ids);
      // At once, because what is based on nothing that is left also goes from the backups.
      for (const { id, item } of value.highlights) if (gone.has(item)) store.setBasis('highlight', id, []);
      await update((all) => forgetMarks(all, gone));
    },
    /** The person cleared their history. What they highlighted is theirs, and stays. @param {string[]} ids */
    forgetPlaces: (ids) => update((all) => forgetMarks(all, new Set(ids), { isKept: () => true })),
  };
}

/** Also for copies of the file. @param {any} value @param {ReadonlySet<string>} gone @param {{ isKept?: (highlight: string) => boolean }} [options] */
export function forgetMarks(value, gone, { isKept = () => false } = {}) {
  const places = Object.entries(value.places || {});
  const highlights = value.highlights || [];
  const left = places.filter(([id]) => !gone.has(id));
  const kept = highlights.filter(({ id, item }) => !gone.has(item) || isKept(id));
  const queue = (value.queue || []).filter((id) => !gone.has(id));
  if (left.length === places.length && kept.length === highlights.length && queue.length === (value.queue || []).length) return value;
  return { ...value, places: Object.fromEntries(left), highlights: kept.length === highlights.length ? highlights : kept, queue };
}

/**
 * For a restore: the highlights of the backup, without those that the person removed since. Where they stopped, what plays
 * next and their speeds are as they are now, and the backup only adds what is missing.
 * @param {any} then @param {any} now @param {{ highlight: (id: string) => boolean, history: boolean }} since   What was deleted since
 */
export function mergeMarks(then, now, since) {
  return {
    ...then, highlights: (then?.highlights || []).filter(({ id }) => !since.highlight(id)),
    places: since.history ? now?.places || {} : { ...then?.places, ...now?.places }, queue: now?.queue || then?.queue || [], speeds: { ...then?.speeds, ...now?.speeds },
  };
}
