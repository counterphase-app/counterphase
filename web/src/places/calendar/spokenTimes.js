/** Writes times that were said in words as a clock shows them, so that a spoken line means the same as a typed one. */

const UNITS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const MINUTES = { five: 5, ten: 10, fifteen: 15, twenty: 20, 'twenty five': 25, thirty: 30, 'thirty five': 35, forty: 40, 'forty five': 45, fifty: 50, 'fifty five': 55, quarter: 15, half: 30 };
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth', 'twenty first', 'twenty second', 'twenty third', 'twenty fourth', 'twenty fifth', 'twenty sixth', 'twenty seventh', 'twenty eighth', 'twenty ninth', 'thirtieth', 'thirty first'];
const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december';

/** The longest first, and with a space or a hyphen. */
const anyOf = (words) => [...words].sort((a, b) => b.length - a.length).join('|').replaceAll(' ', '[ -]');
const HOUR = `(\\d{1,2}|${anyOf(UNITS)})`;
const MINUTE = `(${anyOf(Object.keys(MINUTES))})`;
const PART = "(?:,? (in the morning|in the afternoon|in the evening|at night|a\\.?m\\.?|p\\.?m\\.?))?";
const END = '(?![\\p{L}\\p{N}:])';
/** After a bare hour. Without one of these "at two" can be the start of "at two schools". */
const NEXT = '(?=\\s*$|[,.;]|\\s+(?:on|in|for|until|till|to|today|tomorrow|tonight|this|next|every|mon|tue|wed|thu|fri|sat|sun))';

const plain = (word) => word.toLowerCase().replace('-', ' ');
const hourOf = (word) => UNITS.indexOf(plain(word)) + 1 || Number(word);
const two = (number) => String(number).padStart(2, '0');

/** An hour without a part of the day is in the daytime, as everywhere in the calendar. */
function clock(hour, minute, part = '') {
  let whole = hour;
  if (/afternoon|evening|^p/i.test(part) || (/night/i.test(part) && hour > 5 && hour < 12)) whole = (hour % 12) + 12;
  else if (/morning|night|^a/i.test(part)) whole = hour % 12;
  else if (hour >= 1 && hour <= 7) whole += 12;
  const at = (whole * 60 + minute + 1440) % 1440;
  return `${two(Math.floor(at / 60))}:${two(at % 60)}`;
}

const find = (source) => new RegExp(`(?<![\\p{L}\\p{N}:/.-])${source}`, 'giu');
const PAST = find(`(?:at )?(?:a )?${MINUTE}(?: minutes)? (past|to) ${HOUR}${PART}${END}`);
const WITH_MINUTES = find(`(at|from|until|till|to) (${anyOf(UNITS)})[ -]${MINUTE}${PART}${END}`);
const WITH_PART = find(`(?:at )?${HOUR}(?:[:.](\\d{2}))?(?: o'clock)?,? (in the morning|in the afternoon|in the evening|at night)${END}`);
const BARE = find(`(at|from|until|till) (${anyOf(UNITS)})(?: o'clock)?${NEXT}`);
const DATE = find(`(?:the )?(${anyOf(ORDINALS)})(?: of (${MONTHS})${END}| (${MONTHS})(?=\\s*$|[,.]|\\s+(?:at|from)\\s))`);

/** @param {string} text */
export function writeSpokenTimes(text) {
  const keepOr = (whole, hour, make) => (hour >= 1 && hour <= 12 ? make() : whole);
  return text
    .replace(PAST, (whole, minutes, side, hour, part) => {
      const count = MINUTES[plain(minutes)];
      if (side.toLowerCase() === 'to' && count === 30) return whole;
      return keepOr(whole, hourOf(hour), () => `at ${side.toLowerCase() === 'to' ? clock(hourOf(hour), -count, part) : clock(hourOf(hour), count, part)}`);
    })
    .replace(WITH_MINUTES, (whole, word, hour, minutes, part) => (/quarter|half/i.test(minutes) ? whole : `${word} ${clock(hourOf(hour), MINUTES[plain(minutes)], part)}`))
    .replace(WITH_PART, (whole, hour, minutes, part) => keepOr(whole, hourOf(hour), () => `at ${clock(hourOf(hour), Number(minutes || 0), part)}`))
    .replace(BARE, (_, word, hour) => `${word} ${hourOf(hour)}`)
    .replace(DATE, (_, ordinal, month, last) => `${ORDINALS.indexOf(plain(ordinal)) + 1} ${month || last}`);
}
