/**
 * How much sorting lets through to the upper tiers. It is the person's own choice of how much Feed and Mail show
 * (`feedAmount`, `mailAmount` in the layout: calm "Just the essentials", balanced "Standard", more "More"), so one
 * choice sets both how many rows a part shows and how much the sorter raises. See docs/SORTING-STATUS.md.
 */
export const SELECTIVITY = Object.freeze(['calm', 'balanced', 'more']);
export const selectivityOf = (value) => (SELECTIVITY.includes(value) ? value : 'balanced');

/** What the sorter is told, in the input. Nothing for balanced, so the usual request stays as it was. */
export const SHOW_HINT = Object.freeze({ calm: 'fewer', more: 'more' });
export const showHintOf = (value) => SHOW_HINT[selectivityOf(value)];

/** Feed: an item that a model scored below this goes to Lower priority. */
export const FEED_LOW_BELOW = Object.freeze({ calm: 50, balanced: 40, more: 30 });
/** Feed: added to `order.liftedScore` (algorithm.jsonc) for the mark that puts an item at the top of the list. */
export const FEED_LIFT_OFFSET = Object.freeze({ calm: 10, balanced: 0, more: -10 });

export const feedLowBelow = (value) => FEED_LOW_BELOW[selectivityOf(value)];
export const feedLiftedScore = (liftedScore, value) => liftedScore + FEED_LIFT_OFFSET[selectivityOf(value)];
