/** Items as the rules look at them: what the browser shows, with the plain facts that only the server has. */
import { names } from '../../../src/shared/moreLess/match.js';
import { senderOf } from '../../privacy.mjs';
import { collectNames } from './parse.mjs';

export const RULED_KINDS = Object.freeze(['mail', 'reading', 'podcast', 'video', 'social']);
/** Too common in addresses to say whose it is. */
const COMMON = new Set(['mail', 'email', 'news', 'info', 'newsletter', 'online', 'shop', 'store', 'team', 'hello', 'support', 'service']);

/** Open and not kept by the person. Only these can be moved out of view. */
export const canMove = ({ status, pinned, briefDay, saved }) => status === 'active' && !pinned && !briefDay && !saved;

/** @param {{ doors: import('../../door.mjs').Doors, listView: Function }} ctx */
export function createItems({ doors, listView }) {
  function look(item) {
    const raw = RULED_KINDS.includes(item.kind) ? doors.person.getItem(item.id) : null;
    if (!raw) return null;
    const { body, excerpt, sourceId, feedUrl, alsoIn = [] } = raw;
    // The page says something of its own when a feed sends no text.
    return { ...item, body: body || excerpt || '', muteExcerpt: excerpt || '', sender: item.kind === 'mail' ? senderOf(raw) : undefined,
      originalUrl: raw.url, sources: sourceId ? [sourceId] : [feedUrl, ...alsoIn] };
  }
  const list = async (door) => (await listView(door)).flatMap((item) => look(item) || []);

  return {
    look,
    all: () => list(doors.person),
    /** Those that an AI may read. */
    open: () => list(doors.agents),
    isOpen: (id) => doors.agents.getItem(id) !== null,
    /** Tells whether a sentence of the person names nobody from their private mail, so that an AI may read it. */
    async privateNames() {
      const found = collectNames((await list(doors.person)).filter((item) => item.private)).senders.filter((name) => name.length > 2 && !COMMON.has(name.toLowerCase()));
      return { areIn: (text) => found.some((name) => names(text, name)) };
    },
  };
}
