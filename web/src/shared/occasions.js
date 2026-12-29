/**
 * The days of the year that Counterphase marks. Worked out on this computer, with no network and no model, and used by
 * the server and the page alike. A day is `2026-12-25`. None of these is an event: they are only drawn.
 *
 * Where the dates come from:
 * - fixed dates and weekday rules (Thanksgiving, Mother's and Father's Day): the rule itself;
 * - Easter: the Gauss, Meeus and Jones rule for the western date;
 * - Lunar New Year and Mid-Autumn: tabled. They match the computer's `chinese` calendar except Lunar New Year 2027 and
 *   2030, where that calendar is a day out; those two follow the Hong Kong Observatory's published dates, as recalled
 *   when this was written and not fetched;
 * - Rosh Hashanah and Hanukkah: the arithmetic Hebrew calendar (first day; each begins the evening before);
 * - Eid: the Umm al-Qura calendar of Saudi Arabia. A local sighting of the moon can differ by a day;
 * - Diwali: the main day, as usually listed, only to 2030. Later years are not certain enough, so they are left out.
 */

const two = (number) => String(number).padStart(2, '0');
const day = (month, date) => `${two(month)}-${two(date)}`;
const toDay = (at) => new Date(at).toISOString().slice(0, 10);
const addDays = (when, count) => toDay(Date.parse(`${when}T00:00:00Z`) + count * 86_400_000);

/** Western Easter Sunday. */
export function easterOf(year) {
  const [a, b, c] = [year % 19, Math.floor(year / 100), year % 100];
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return `${year}-${day(Math.floor(n / 31), (n % 31) + 1)}`;
}

/** The `nth` weekday of a month. 0 is Sunday. */
function nth(year, month, weekday, count) {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return `${year}-${day(month, 1 + ((weekday - first + 7) % 7) + (count - 1) * 7)}`;
}

/** By year, from 2026. A year can have two of one, as Eid al-Fitr has in 2033. */
const table = (text) => {
  const years = text.split(' ').map((one, at) => [String(2026 + at), one.split('+')]);
  return (year) => (Object.fromEntries(years)[year] || []).map((when) => `${year}-${when}`);
};
const LUNAR = table('02-17 02-06 01-26 02-13 02-03 01-23 02-11 01-31 02-19 02-08');
const MID_AUTUMN = table('09-25 09-15 10-03 09-22 09-12 10-01 09-19 09-08 09-27 09-16');
const ROSH_HASHANAH = table('09-12 10-02 09-21 09-10 09-28 09-18 09-06 09-24 09-14 10-04');
const HANUKKAH = table('12-05 12-25 12-13 12-02 12-21 12-10 11-28 12-17 12-07 12-26');
const EID_AL_FITR = table('03-20 03-09 02-26 02-14 02-04 01-24 01-14 01-03+12-23 12-12 12-01');
const EID_AL_ADHA = table('05-27 05-16 05-05 04-24 04-13 04-02 03-22 03-12 03-01 02-19');
const DIWALI = table('11-08 10-29 10-17 11-05 10-26');

const set = (text) => new Set(text.split(' '));
/** Where Christmas Day, and where Easter, are public holidays. */
const CHRISTMAS = set('AD AG AL AM AO AR AT AU BA BB BE BG BO BR BS BW BZ CA CD CG CH CL CM CO CR CU CY CZ DE DK DM DO EC EE ES FI FJ FM FR GA GB GD GH GM GQ GR GT GY HK HN HR HT HU ID IE IN IS IT JM KE KR LB LC LI LK LS LT LU LV MC MD ME MG MK MO MT MU MW MX MY MZ NA NG NI NL NO NZ PA PE PG PH PL PT PY RO RS RW SC SE SG SI SK SM SV SZ TG TT TZ UA UG US UY VA VC VE ZA ZM ZW');
const EASTER = set('AD AT AU BA BB BE BG BS BW BZ CA CH CY CZ DE DK EE ES FI FJ FR GB GD GH GR GY HK HR HU IE IS IT JM KE LI LS LT LU LV MC ME MK MO MT MW NA NG NL NO NZ PL PT RO RS SE SI SK SM SZ TT TZ UG VA ZA ZM ZW');
const LUNAR_HOLIDAY = set('BN CN HK ID KR MO MY PH SG TW VN');
const MID_AUTUMN_HOLIDAY = set('CN HK MO TW');
/** Mother's Day on the second Sunday of May, and Father's Day on the third Sunday of June. Britain and Ireland keep Mothering Sunday. */
const MAY_MOTHERS = set('AT AU BE BR CA CH CN DE DK FI HK IN IT JP MY NL NZ PH SG TW US ZA');
const JUNE_FATHERS = set('CA CN FR GB HK IE IN JP MY NL PH SG US ZA');
const SEPTEMBER_FATHERS = set('AU NZ');
const mothers = (year, region) => (['GB', 'IE'].includes(region) ? [addDays(easterOf(year), -21)] : MAY_MOTHERS.has(region) ? [nth(year, 5, 0, 2)] : []);
const fathers = (year, region) => (JUNE_FATHERS.has(region) ? [nth(year, 6, 0, 3)] : SEPTEMBER_FATHERS.has(region) ? [nth(year, 9, 0, 1)] : []);
/** Fourth Thursday of November in the United States, second Monday of October in Canada. Elsewhere, the American one. */
const thanksgiving = (year, region) => [region === 'CA' ? nth(year, 10, 1, 2) : nth(year, 11, 4, 4)];
const fixed = (when) => (year) => [`${year}-${when}`];

/** What a person ticks in Settings, in the order shown. One tick can stand for several days. */
export const OCCASIONS = Object.freeze([
  ['new-year', 'New Year'], ['valentines', 'Valentine’s Day'], ['st-patricks', 'St Patrick’s Day'], ['easter', 'Easter'],
  ['mothers-day', 'Mother’s Day'], ['fathers-day', 'Father’s Day'], ['halloween', 'Halloween'], ['thanksgiving', 'Thanksgiving'],
  ['christmas', 'Christmas'], ['boxing-day', 'Boxing Day'], ['lunar-new-year', 'Lunar New Year'], ['mid-autumn', 'Mid-Autumn Festival'],
  ['diwali', 'Diwali'], ['eid', 'Eid'], ['hanukkah', 'Hanukkah'], ['rosh-hashanah', 'Rosh Hashanah'],
]);

/**
 * The days themselves. The first that fits is greeted when two fall together. `{name}` is where the name goes; without it
 * the greeting takes none. `countdown` is the name used in the days before.
 *
 * Nobody knows who keeps what. `byDefault` is what is said of a day that is on only because of the region, in place of
 * its greeting: something neutral, or null for nothing. `countdownByDefault` is the same for the days before. A day that
 * the person ticked is greeted by name.
 */
const HOLIDAYS = Object.freeze({ name: 'Happy Holidays', emoji: '✨', greeting: 'Happy Holidays{name}' });
const DAYS = [
  { tick: 'new-year', name: 'New Year’s Day', emoji: '🎆', greeting: 'Happy New Year{name}', countdown: 'New Year', on: fixed('01-01') },
  { tick: 'christmas', name: 'Christmas Day', emoji: '🎄', greeting: 'Merry Christmas{name}', countdown: 'Christmas', byDefault: HOLIDAYS, countdownByDefault: 'The holidays', on: fixed('12-25') },
  { tick: 'christmas', name: 'Christmas Eve', emoji: '🎄', greeting: 'Happy Christmas Eve{name}', byDefault: HOLIDAYS, on: fixed('12-24') },
  { tick: 'easter', name: 'Easter Sunday', emoji: '🐣', greeting: 'Happy Easter{name}', countdown: 'Easter', byDefault: null, countdownByDefault: null, on: (year) => [easterOf(year)] },
  { tick: 'easter', name: 'Good Friday', emoji: '🐣', greeting: 'A peaceful Good Friday{name}', byDefault: null, on: (year) => [addDays(easterOf(year), -2)] },
  { tick: 'easter', name: 'Easter Monday', emoji: '🐣', greeting: 'Happy Easter Monday{name}', byDefault: null, on: (year) => [addDays(easterOf(year), 1)] },
  { tick: 'lunar-new-year', name: 'Lunar New Year', emoji: '🧧', greeting: '新年快乐 · Happy Lunar New Year{name}', countdown: 'Lunar New Year', on: LUNAR },
  { tick: 'thanksgiving', name: 'Thanksgiving', emoji: '🦃', greeting: 'Happy Thanksgiving{name}', countdown: 'Thanksgiving', on: thanksgiving },
  { tick: 'diwali', name: 'Diwali', emoji: '🪔', greeting: 'Happy Diwali{name}', byDefault: null, on: DIWALI },
  { tick: 'eid', name: 'Eid al-Fitr', emoji: '🌙', greeting: 'Eid Mubarak{name}', byDefault: null, on: EID_AL_FITR },
  { tick: 'eid', name: 'Eid al-Adha', emoji: '🌙', greeting: 'Eid Mubarak{name}', byDefault: null, on: EID_AL_ADHA },
  { tick: 'hanukkah', name: 'First day of Hanukkah', emoji: '🕎', greeting: 'Happy Hanukkah{name}', byDefault: null, on: HANUKKAH },
  { tick: 'rosh-hashanah', name: 'Rosh Hashanah', emoji: '🍎', greeting: 'Shanah tovah{name}', byDefault: null, on: ROSH_HASHANAH },
  { tick: 'mid-autumn', name: 'Mid-Autumn Festival', emoji: '🥮', greeting: 'Happy Mid-Autumn Festival{name}', on: MID_AUTUMN },
  { tick: 'boxing-day', name: 'Boxing Day', emoji: '🎁', greeting: 'Happy Boxing Day{name}', byDefault: HOLIDAYS, on: fixed('12-26') },
  { tick: 'halloween', name: 'Halloween', emoji: '🎃', greeting: 'Happy Halloween{name}', on: fixed('10-31') },
  { tick: 'new-year', name: 'New Year’s Eve', emoji: '🥂', greeting: 'Happy New Year’s Eve{name}', on: fixed('12-31') },
  { tick: 'valentines', name: 'Valentine’s Day', emoji: '💝', greeting: 'Happy Valentine’s Day{name}', on: fixed('02-14') },
  { tick: 'st-patricks', name: 'St Patrick’s Day', emoji: '☘️', greeting: 'Happy St Patrick’s Day{name}', byDefault: null, on: fixed('03-17') },
  // No name: it would wish the reader a happy day of their own.
  { tick: 'mothers-day', name: 'Mother’s Day', emoji: '💐', greeting: 'Happy Mother’s Day', on: mothers },
  { tick: 'fathers-day', name: 'Father’s Day', emoji: '👔', greeting: 'Happy Father’s Day', on: fathers },
];

export const BIRTHDAY = Object.freeze({ tick: 'birthday', name: 'Your birthday', emoji: '🎂', greeting: 'Happy birthday{name}' });

/** @param {string} when @param {string[]} ticks @param {string | null} region   The ticked days that fall on this one */
export function occasionsOn(when, ticks, region) {
  const year = Number(when.slice(0, 4));
  return DAYS.filter((one) => ticks.includes(one.tick) && one.on(year, region).includes(when));
}

/**
 * What the Brief may say on this day, or null. A day that the person ticked comes first, under its own name.
 * @param {string} when @param {string[]} ticks @param {string | null} region @param {string[]} own   Ticked by the person
 */
export function greetedOn(when, ticks, region, own) {
  const found = occasionsOn(when, ticks, region);
  return found.find((one) => own.includes(one.tick)) || found.map((one) => (one.byDefault === undefined ? one : one.byDefault)).find(Boolean) || null;
}

/** “Thanksgiving in 2 days”, for a big one that is up to three days off. Otherwise nothing. */
export function countdownOf(when, ticks, region, own) {
  for (let count = 1; count <= 3; count += 1) {
    const [big] = occasionsOn(addDays(when, count), ticks, region)
      .map((one) => (own.includes(one.tick) || one.countdownByDefault === undefined ? one.countdown : one.countdownByDefault))
      .filter(Boolean);
    if (big) return `${big} ${count === 1 ? 'tomorrow' : `in ${count} days`}`;
  }
  return '';
}

/** What is ticked before a person chooses: what most people of a region share, and no religion beyond its public holidays. */
export function defaultTicks(region) {
  const has = (where) => where.has(region);
  const yes = {
    'new-year': true, valentines: true, halloween: true, christmas: has(CHRISTMAS), easter: has(EASTER), thanksgiving: ['US', 'CA'].includes(region),
    'boxing-day': ['AU', 'CA', 'GB', 'NZ'].includes(region), 'st-patricks': region === 'IE', 'lunar-new-year': has(LUNAR_HOLIDAY),
    'mid-autumn': has(MID_AUTUMN_HOLIDAY), 'mothers-day': mothers(2026, region).length > 0, 'fathers-day': fathers(2026, region).length > 0,
  };
  return OCCASIONS.map(([id]) => id).filter((id) => yes[id]);
}

const plain = (name) => name.toLowerCase().replace(/ sar china$/, '').replace(/[^a-z]/g, '');
let countries = null;
function countryCode(name) {
  if (!countries) {
    const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
    const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
    countries = new Map([['turkey', 'TR'], ['macau', 'MO'], ['macao', 'MO'], ['czechrepublic', 'CZ'], ['vietnam', 'VN']]);
    for (const code of letters.flatMap((first) => letters.map((second) => first + second))) {
      // Old and reserved codes share names with the real ones: the first one with a name keeps it, except `UK`.
      const found = code === 'UK' ? null : names.of(code);
      if (found && !countries.has(plain(found))) countries.set(plain(found), code);
    }
  }
  return countries.get(plain(name)) || null;
}

/** The country of the place chosen for the weather, else of the language setting. @returns {string | null} */
export function regionOf(place, locale) {
  const chosen = countryCode(String(place?.region || '').split(',').at(-1) || '') || countryCode(String(place?.name || ''));
  if (chosen) return chosen;
  try {
    const read = new Intl.Locale(locale);
    return read.region || read.maximize().region || null;
  } catch {
    return null;
  }
}

/** @param {{ days: string[], daysChosen?: boolean, place?: any }} choices @param {string} locale   What is ticked */
export const ticksOf = ({ days, daysChosen, place }, locale) => (daysChosen === false ? defaultTicks(regionOf(place, locale)) : days || []);
