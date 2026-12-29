/** What was left out of a front page, and why, in words for the person. The reasons are kept by left-out.mjs. */
import { CounterphaseError } from '../../errors.mjs';
import { explain, listEditions, REASONS } from './left-out.mjs';

/** @param {import('./index.mjs').Desk} desk */
export function createMissed(desk) {
  const { store, data } = desk;

  const nameItem = (id) => {
    const item = desk.items.getItem(id);
    if (!item) return null;
    const feed = desk.learning.feedOf(item);
    return { title: item.title, source: feed?.title || item.sourceLabel || 'this source', topic: desk.learning.topicOf(item, feed) };
  };

  /** Everything that could have been on an edition and was not, nearest first. */
  function leftOut(id) {
    const edition = listEditions(data.checks).find((one) => one.id === (id ?? data.page?.id));
    if (!edition) throw new CounterphaseError('That page is no longer known.', 'not_found');
    const items = Object.entries(edition.entries)
      .filter(([itemId, [, reason]]) => reason !== REASONS.chosen && desk.items.getItem(itemId))
      .sort(([, [a]], [, [b]]) => (a || Infinity) - (b || Infinity))
      .map(([itemId, [place, reason]]) => {
        const { title, source } = nameItem(itemId);
        return { id: itemId, title, source, ...(place ? { place } : {}), reason: Object.keys(REASONS)[reason], text: explain(edition, itemId, nameItem) };
      });
    return { edition: { id: edition.id, at: edition.at }, items };
  }

  /** Why an item was not on the page, at the last time that it could have been. */
  function whyLeftOut(id) {
    const edition = listEditions(data.checks).find(({ entries }) => entries[id]);
    if (edition) return explain(edition, id, nameItem);
    return data.arrived.includes(id) ? 'It arrived after your page was chosen, and can be on the next one.' : 'It was not considered for a page, for example because you had opened it before.';
  }

  return { leftOut, whyLeftOut };
}
