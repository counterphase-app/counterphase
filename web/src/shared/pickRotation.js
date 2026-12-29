/**
 * Top picks that the person keeps scrolling past give way to others. These are the numbers of it, for the page that counts
 * and the server that decides (server/modules/ai/rotation.mjs). All of it is counting: no model takes part or is told.
 */
const HOUR_MS = 3_600_000;

export const ROTATION = Object.freeze({
  /** A card was seen when this share of it was in view for this long, while the person used the page. */
  seenShare: 0.5,
  seenMs: 1500,
  /** A visit to the Feed ends after this long without activity in it. A pick counts once in a visit. */
  visitGapMs: HOUR_MS / 2,
  /** An ordinary pick gives way after this many visits in which it was seen and left. */
  exposures: 3,
  /** One that is very likely wanted stays for this many, or for this long since it was first seen. */
  certainExposures: 6,
  certainMs: 48 * HOUR_MS,
  /** The top band of scores: this share of the last week's items, and never below this score. */
  topShare: 0.05,
  topWindowMs: 7 * 24 * HOUR_MS,
  topScore: 70,
});
