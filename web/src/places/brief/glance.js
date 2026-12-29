/** The greeting and "At a glance": from the server when it has them, else made here from what is on the page. */
import { densityOf } from '../../frame/view.js';
import { plainWhy, whyOf } from '../../shared/parts.js';
import { clock, truncate } from '../../shared/text.js';
import { isFeedItem } from '../feed/edition.js';

/** The date is the heading when the person switched the greeting off. */
export function headingOf({ server, greeting, briefDateLabel, isServerMode }) {
  const ours = isServerMode ? server.brief?.greeting : undefined;
  return { text: ours === '' ? briefDateLabel : ours || greeting, canChange: Boolean(ours) && server.brief.choices?.greeting === 'warm', hasDate: ours === '' };
}

/** @returns {{ title?: string, text: string, items: string[] }[]}   Each sentence with the items that it is about. With a title it is about one thing, and the text says why */
export function glanceOf(state, now = Date.now()) {
  // A rule, or "less", counts for what was written before it too.
  const known = new Set(state.items.filter(({ hiddenBy, lowered }) => !hiddenBy && !lowered).map(({ id }) => id));
  const written = (state.server?.brief?.glance || []).filter(({ items }) => items.every((id) => known.has(id)));
  const sentences = written.length ? written : plainGlance(state, now);
  return densityOf(state, 'brief') === 'calm' ? sentences.slice(0, 1) : sentences;
}

const MAX_PICKS = 2;
const MAX_TITLE = 110;

/** Only titles, times and reasons that are known, so it is always right. Without a page, the server knows better what is going on. */
function plainGlance(state, now) {
  const { page, frontPage, atAGlance } = state;
  const asItWas = atAGlance ? [{ text: atAGlance, items: [] }] : [];
  if (!page || frontPage.preparing) return asItWas;
  const { today, top, more, needs } = page.groups;
  const coming = [...needs.map(({ item }) => state.items.find(({ id }) => id === item)), ...today].find((item) => item?.kind === 'event' && !item.extra.allDay && item.extra.startsAt > now);
  // What says something about this person goes before what is only new.
  const picks = [...top, ...more].filter((item) => isFeedItem(item) && !item.read && !item.private);
  const worth = [...picks.filter((item) => whyOf(state, item)), ...picks.filter((item) => !whyOf(state, item))].slice(0, MAX_PICKS);
  const sentences = [
    coming && { text: `Next is ${coming.title}, at ${clock(coming.extra.startsAt)}.`, items: [coming.id] },
    ...worth.map((item) => {
      const why = (whyOf(state, item) || plainWhy(item, state)).replace(/[.!]?$/, '.');
      return { title: ended(truncate(item.title, MAX_TITLE)), text: why === '.' ? '' : why, items: [item.id] };
    }),
  ].filter(Boolean);
  return sentences.length ? sentences : asItWas;
}

const ended = (title) => (/[.!?…]$/.test(title) ? title : `${title}.`);
