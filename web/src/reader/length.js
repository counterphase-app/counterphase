const WORDS_A_MINUTE = 230;
/** Below this, a feed probably sends only the beginning, and nobody knows how long the article is. */
const MIN_WORDS = 200;

/** Nearer to the beginning or the end than this, the next visit starts at the top. */
export const isStarted = (place) => Boolean(place) && place.progress > 0.04 && place.progress < 0.96;

export const minutesOf = (words) => Math.max(1, Math.round(words / WORDS_A_MINUTE));

/** "6 min", or nothing when the length is not known. */
export function readingLength(item) {
  if (item.readMinutes) return isStarted(item.readPlace) ? `${Math.max(1, Math.round(item.readMinutes * (1 - item.readPlace.progress)))} min left` : `${item.readMinutes} min`;
  const words = item.body.split(/\s+/).length;
  return words >= MIN_WORDS ? `${minutesOf(words)} min` : '';
}
