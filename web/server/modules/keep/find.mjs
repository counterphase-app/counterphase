/** Finding back what is no longer in the lists. Through the door of whoever asks, so an agent never hears of private items. */
import { CounterphaseError } from '../../errors.mjs';
import { USES } from './history.mjs';

const FIELDS = ['id', 'title', 'author', 'sourceLabel', 'url', 'publishedAt', 'kind', 'module', 'isHere'];
const FILTERS = [...USES, 'unfinished'];

/** @param {import('../../contract.mjs').ModuleContext} ctx */
export function createFind({ store }) {
  function find({ query, door, by }) {
    const text = (query.get('q') || '').slice(0, 200);
    const used = query.get('used') || undefined;
    if (used && !FILTERS.includes(used)) throw new CounterphaseError(`"used" is one of ${FILTERS.join(', ')}.`, 'invalid_request');
    if (!text.trim() && !used) return { ok: true, results: [] };
    return { ok: true, results: door.findKept(text, { used }).map((one) => describe(one, by)) };
  }

  const describe = (one, by) => ({
    ...Object.fromEntries(FIELDS.filter((name) => one[name] !== undefined).map((name) => [name, one[name]])),
    summary: one.summary || one.excerpt || '',
    did: one.did || {},
    ...(by === 'person' && store.privacy.isPrivate(one.id) ? { isPrivate: true } : {}),
  });

  /** An older item that is still here takes its place in the lists again, for a day. */
  function show({ body: { id }, door }) {
    if (typeof id !== 'string' || !door.getItem(id)) throw new CounterphaseError('The text of this is no longer here.', 'not_found');
    store.showAgain(id);
    return { ok: true };
  }

  return { find, show };
}
