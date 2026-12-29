/**
 * Whether the facts a summary names are in its source: numbers, days, months and names. The same fact in another form
 * counts (3 pm for 15:00, 1,200 for 1.200, 4 July for 04/07, Thursday for jueves). A fact that is not there never does.
 * Pure and local: nothing here is sent anywhere.
 */
const fold = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const bare = word => fold(word).replace(/['’]s$/, '').replace(/['’]$/, '');
const tokens = text => [...text.matchAll(/\p{L}[\p{L}\p{M}'’-]*/gu)];
const numbersIn = text => [...text.matchAll(/\d+(?:[:.,]\d+)*/g)];

const COUNTS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ');
const ORDINALS = 'zeroth first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth'.split(' ');
const NUMBER_WORDS = new Map([
  ...COUNTS.map((word, n) => [word, String(n)]), ...ORDINALS.map((word, n) => [word, String(n)]),
  ...'thirty forty fifty sixty seventy eighty ninety hundred'.split(' ').map((word, n) => [word, String(30 + n * 10)]),
]);

/** One form for 1,200 and 1.200, 12,50 and 12.50, 07 and 7. */
function canonical(number) {
  const grouped = /^(\d{1,3}(?:[.,]\d{3})+)(?:[.,](\d{1,2}))?$/.exec(number);
  const plain = grouped ? grouped[1].replace(/[.,]/g, '') + (grouped[2] ? `.${grouped[2]}` : '') : number.replace(/,/g, '.');
  return plain.replace(/^(\d+)\.0+$/, '$1').replace(/^0+(?=\d)/, '');
}

const TIME_FORMS = [
  /(?<!\d)(\d{1,2})(?:[:.h](\d{2}))?\s*(a|p)\.?m\b/giu,
  /(?<!\d)(\d{1,2})[:.h](\d{2})(?!\d)/giu,
  /(?<!\d)(\d{1,2})()\s?(?:h|uhr|uur|o['’]clock)\b/giu,
];
/** Clock times as minutes of the day, with where each is written. */
function timesIn(text) {
  const found = TIME_FORMS.flatMap(form => [...text.matchAll(form)].flatMap(([whole, hour, minute, half], ) => {
    const h = Number(hour) % (half ? 12 : 24) + (/p/i.test(half || '') ? 12 : 0);
    const m = Number(minute || 0);
    return Number(hour) <= 24 && m < 60 ? [{ whole, at: h * 60 + m }] : [];
  }));
  if (/\b(?:noon|midday)\b/i.test(text)) found.push({ whole: '', at: 720 });
  if (/\bmidnight\b/i.test(text)) found.push({ whole: '', at: 0 });
  return found;
}

/** Every number of `line` is in `source`, in this form or an equal one. */
export function numbersAreKnown(line, source) {
  const wanted = numbersIn(line);
  if (!wanted.length) return true;
  const joined = source.replace(/(?<=\d)[ \u00a0\u202f'’](?=\d{3}(?!\d))/g, '');
  const known = new Set([...numbersIn(source), ...numbersIn(joined)].flatMap(([number]) => [number, canonical(number)]));
  for (const [word] of tokens(source)) if (NUMBER_WORDS.has(fold(word))) known.add(NUMBER_WORDS.get(fold(word)));
  const sourceTimes = new Set(timesIn(source).map(({ at }) => at));
  // Taken out of the line whole, so that the 30 of 5:30 pm is not looked for on its own.
  let rest = line;
  for (const { whole, at } of timesIn(line)) if (whole && sourceTimes.has(at)) rest = rest.replace(whole, ' ');
  return numbersIn(rest).every(([number]) => known.has(number) || known.has(canonical(number)));
}

const LONG_NUMBER_RE = /\+?\d(?:[\s().-]?\d){6,}/g;
/** A long number, such as an order number, that is not in the source digit for digit. Dates and spans of years are not one. */
export function hasUnknownLongNumber(line, source) {
  const digits = text => text.replace(/\D/g, '');
  const rest = line.replace(/\b(?:19|20)\d{2}-\d{2}-\d{2}\b|\b(?:19|20)\d{2}\s?[-–]\s?(?:19|20)\d{2}\b/g, ' ');
  const known = (source.match(LONG_NUMBER_RE) || []).map(digits);
  return (rest.match(LONG_NUMBER_RE) || []).some(number => !known.some(one => one.includes(digits(number))));
}

const LOCALES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'nl', 'sv', 'da', 'nb', 'fi', 'pl', 'cs', 'ro', 'ca', 'tr', 'hu', 'el', 'ru', 'uk', 'ja', 'zh', 'ko'];
let calendar;
/** English month or day name → its month number and its names in other languages. */
function calendarNames() {
  if (calendar) return calendar;
  calendar = new Map();
  const add = (type, date, month) => {
    const names = new Set();
    for (const locale of LOCALES) for (const length of ['long', 'short']) {
      const options = type === 'month' ? { day: 'numeric', month: length } : { weekday: length };
      const value = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).formatToParts(date).find(part => part.type === type)?.value || '';
      const name = fold(value).replace(/\.$/, '');
      if (/\p{L}/u.test(name) && (name.length >= 3 || /[^\p{Script=Latin}]/u.test(name))) names.add(name);
    }
    const english = new Intl.DateTimeFormat('en', { [type]: 'long', timeZone: 'UTC' }).format(date).toLowerCase();
    calendar.set(english, { month, names });
  };
  for (let n = 0; n < 12; n += 1) add('month', new Date(Date.UTC(2026, n, 15)), n + 1);
  for (let n = 0; n < 7; n += 1) add('weekday', new Date(Date.UTC(2026, 0, 4 + n)), 0);
  return calendar;
}

function calendarIsKnown(name, source, words) {
  const { month, names } = calendarNames().get(name);
  if ([...names].some(one => words.has(one) || /[^\p{Script=Latin}\s.-]/u.test(one) && source.includes(one))) return true;
  if (tokens(source).some(([word]) => /^\p{Lu}/u.test(word) && word.length >= 3 && name.startsWith(fold(word)))) return true;
  if (!month) return false;
  if (new RegExp(`(?<!\\d)${month}\\s?月`).test(source)) return true;
  return [...source.matchAll(/(?<!\d)(\d{1,4})[./-](\d{1,2})(?:[./-]\d{1,4})?(?!\d)/g)].some(([, a, b]) => Number(a) === month || Number(b) === month);
}

const ENGLISH = new Set('a an the this these those that which who with from about says said asks will would has have were they you your for and of to by is its now we our it are be can not but if at on in my me was there please thanks'.split(' '));
const FOREIGN = new Set('el la los las una del que por para con hola gracias nos le les des du est vous nous pour avec bonjour merci der die das und ist nicht wir ich mit fur hallo danke il gli che per con ciao grazie sono di o os as um uma com voce obrigado ola het een van niet voor wij ik bedankt og att och ikke det som jest nie sie'.split(' '));
/** Whether the text is mostly English. When unsure it says no, so shared words are not demanded from a translation. */
export function isEnglish(text) {
  const found = new Set(tokens(text).map(([word]) => fold(word)));
  const count = set => [...found].filter(word => set.has(word)).length;
  return count(ENGLISH) > count(FOREIGN);
}

let places;
/** Countries and languages, which a translation names in English. */
function translatedPlaces() {
  if (places) return places;
  const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  // Names of one word only: Diego Garcia, St. Martin and St. Lucia would let people through.
  places = new Set(letters.flatMap(a => letters.flatMap(b => {
    const words = tokens(names.of(a + b) || '').map(([word]) => fold(word));
    return words.length === 1 ? words : [];
  })));
  for (const person of ['jordan', 'georgia', 'chad', 'israel']) places.delete(person);
  for (const word of 'united kingdom states south north new zealand korea africa czech republic'.split(' ')) places.add(word);
  for (const word of 'spanish french german italian dutch portuguese european rome munich cologne vienna prague copenhagen florence venice naples turin seville brussels warsaw moscow athens'.split(' ')) places.add(word);
  return places;
}

const NOT_A_NAME = new Set("i i'm i'll i'd i've mr mrs ms miss dr prof english british christmas easter mum dad uk eu us usa pdf ai tv id vat faq gmt".split(' '));
const TITLES = new Set('mr mrs ms dr prof st'.split(' '));
const PERSON_VERBS = new Set('says said asks asked wants wanted thinks agrees agreed confirms confirmed suggests suggested invites invited thanks thanked writes wrote hopes sends sent offers offered plans proposes proposed cannot apologises apologised'.split(' '));
const SINGULAR_HELPERS = new Set('is has was'.split(' '));
const HELPERS = new Set([...SINGULAR_HELPERS, 'will', 'would', 'can', 'may', 'needs', 'got', 'had']);
/** Words that open a sentence without an article and are not somebody. */
const OPENERS = new Set('he she they it this that these those there we you who what which one someone somebody everyone everybody nobody anyone anybody nothing everything something all both each some many most neither sender author writer reply recipient organiser organizer company team staff management lunch dinner breakfast rent work school access business news entry travel post mail food tea coffee wine cake music weather traffic progress help support advice stock rain snow today tomorrow tonight yesterday summer winter spring autumn registration payment delivery collection'.split(' '));
/** Words that open a sentence right before a name. */
const BEFORE_NAMES = new Set('contact ask call meet see join email tell visit bring in on at by for from with to of as if when while after before since until once both only and but so because although during under near'.split(' '));
const NOUN_ENDING = /(?:ing|tion|sion|ment|ity|ance|ence|ness|ship|age|ery)$/;

/** The first name, day or month in `line` that `source` does not have, or ''. Used for mail. */
export function unknownName(line, source) {
  const english = isEnglish(source);
  const original = tokens(source).map(([word]) => word);
  const words = new Set(original.flatMap(word => [fold(word), bare(word), ...bare(word).split('-')]));
  const initials = original.map(word => fold(word)[0]).join('');
  const all = tokens(line);
  const has = word => words.has(word) || words.has(word.replace(/s$/, '')) || words.has(`${word}s`)
    // London for Londres.
    || !english && word.length >= 4 && original.some(one => /^\p{Lu}/u.test(one) && fold(one).slice(0, 4) === word.slice(0, 4));
  for (const [index, match] of all.entries()) {
    const [word] = match;
    if (!/^\p{Lu}/u.test(word)) continue;
    const name = bare(word);
    const before = line.slice(0, match.index);
    const afterTitle = index > 0 && TITLES.has(bare(all[index - 1][0]));
    const opens = !afterTitle && /(?:^|[.!?:;…])[\s"“‘'(]*$/u.test(before);
    if (calendarNames().has(name)) {
      if (!(name === 'may' && opens) && !calendarIsKnown(name, fold(source), words)) return word;
      continue;
    }
    if (NOT_A_NAME.has(fold(word)) || NOT_A_NAME.has(name) || has(name) || name.includes('-') && name.split('-').every(part => has(part) || !part)) continue;
    if (/^\p{Lu}{2,6}$/u.test(word) && initials.includes(name)) continue;
    if (!english && translatedPlaces().has(name)) continue;
    if (!opens) return word;
    const next = fold(all[index + 1]?.[0] || '');
    // A first name before a name: "Diego Ferrer invites…", also when only the surname is known.
    const following = all[index + 1];
    if (following && !BEFORE_NAMES.has(name) && !OPENERS.has(name) && /^\p{Lu}\p{Ll}/u.test(following[0]) && !calendarNames().has(bare(following[0]))
      && line.slice(match.index + word.length, following.index) === ' ') return word;
    if (OPENERS.has(name) || NOUN_ENDING.test(name)) continue;
    if (name.endsWith('s') && !SINGULAR_HELPERS.has(next) && !PERSON_VERBS.has(next)) continue;
    if (/['’]s$/.test(word) || PERSON_VERBS.has(next) || english && HELPERS.has(next)) return word;
  }
  return '';
}
