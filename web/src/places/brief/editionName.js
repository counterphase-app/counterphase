const editionTime = (at) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** What tells one edition of the day from another: its slot, or its time when the person asked for it (`timed`). */
export const editionKey = ({ slot, at, timed } = {}) => (timed ? at : slot);

/**
 * An edition is named by its slot (07:00, 12:30, 18:00) when it was written that day, and otherwise by the time it was
 * written: an edition written at 00:46 belongs to the evening's slot, but "18:00 edition" would be wrong at that hour.
 * One that the person asked for with Refresh is named by its time too.
 */
export function editionName({ slot, at, timed } = {}) {
  if (!slot && !at) return 'Latest edition';
  if (!at || !slot) return `${editionTime(slot || at)} edition`;
  const sameDay = new Date(slot).toDateString() === new Date(at).toDateString();
  return `${editionTime(!timed && sameDay && at >= slot ? slot : at)} edition`;
}
