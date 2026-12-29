/**
 * Places for the phone that do not shift. In our own lists `sortOrder` is the place in the whole list, so one new item at
 * the top moves all the others. Here an item keeps its number as long as it keeps its neighbours. Only the order counts.
 */
const STEP = 2 ** 20;

/** The most numbers that can stay, because they already go up. @param {(number | undefined)[]} numbers @returns {boolean[]} */
function whichStay(numbers) {
  /** `ends[n]` is where a row of n + 1 ends with the smallest number. @type {number[]} */
  const ends = [];
  const before = new Array(numbers.length).fill(-1);
  numbers.forEach((number, at) => {
    if (number === undefined) return;
    let low = 0;
    for (let high = ends.length; low < high;) {
      const middle = (low + high) >> 1;
      if (/** @type {number} */ (numbers[ends[middle]]) < number) low = middle + 1;
      else high = middle;
    }
    if (low) before[at] = ends[low - 1];
    ends[low] = at;
  });
  const stays = new Array(numbers.length).fill(false);
  for (let at = ends.at(-1) ?? -1; at >= 0; at = before[at]) stays[at] = true;
  return stays;
}

/**
 * @param {string[]} ids   in the order of now
 * @param {Map<string, number>} previous   the numbers that the phone has
 * @returns {Map<string, number>}
 */
export function keepPlaces(ids, previous) {
  const numbers = ids.map((id) => previous.get(id));
  const stays = whichStay(numbers);
  const places = new Map();
  for (let at = 0; at < ids.length;) {
    if (stays[at]) {
      places.set(ids[at], numbers[at]);
      at += 1;
      continue;
    }
    let end = at;
    while (end < ids.length && !stays[end]) end += 1;
    const count = end - at;
    const left = at ? places.get(ids[at - 1]) : undefined;
    const right = numbers[end];
    const step = left === undefined || right === undefined ? STEP : Math.floor((right - left) / (count + 1));
    // No room between these two any more. That is rare, and then everything gets a new number once.
    if (step < 1) return new Map(ids.map((id, index) => [id, index * STEP]));
    const first = left !== undefined ? left + step : right !== undefined ? right - count * step : 0;
    for (let index = 0; index < count; index += 1) places.set(ids[at + index], first + index * step);
    at = end;
  }
  return places;
}
