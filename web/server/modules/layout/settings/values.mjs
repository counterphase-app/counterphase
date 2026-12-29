/** How the text that an agent gives for a setting is read. Everything is text, so that a small model and a line of input can give it too. */
import { CounterphaseError } from '../../../errors.mjs';
import { cleanLine } from '../../../text.mjs';

export const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const keyOf = (text) => String(text).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, '');
/** Letters that look alike or that cannot be seen are no match, because the keys are compared as a whole. */
function find(options, text) {
  const key = keyOf(text);
  // An advertised word must round-trip even when another choice uses it as a label.
  return options.find(({ word }) => keyOf(word) === key)
    ?? options.find(({ label }) => keyOf(label) === key);
}

/** `[value, name on the page, word for the agent]`. Without a word it is the value itself. */
const optionsOf = (list) => list.map(([value, label, word = String(value)]) => ({ value, label, word }));

/** One of a few. @param {[value: any, label: string, word?: string][]} list */
export function oneOf(list) {
  const options = optionsOf(list);
  return {
    values: options.map(({ word }) => word),
    read(text) {
      const found = text && find(options, text);
      if (!found) throw invalid(`Use one of: ${options.map(({ word }) => word).join(', ')}.`);
      return found.value;
    },
    say: (value) => options.find((option) => option.value === value)?.label ?? 'None',
    word: (value) => options.find((option) => option.value === value)?.word ?? 'none',
  };
}

const YES = ['on', 'yes', 'true'];
const NO = ['off', 'no', 'false'];
export const onOff = {
  values: ['on', 'off'],
  read(text) {
    const word = keyOf(text);
    if (![...YES, ...NO].includes(word)) throw invalid('Use one of: on, off.');
    return YES.includes(word);
  },
  say: (value) => (value ? 'On' : 'Off'),
  word: (value) => (value ? 'on' : 'off'),
};

/**
 * Several, by name, between commas. What is named is added, and with `-` in front it is taken away. So an agent that knows
 * only a part never wipes out the rest.
 * @param {(text: string) => any} readOne @param {{ max?: number }} [options]
 */
export function several(readOne, { max = 12 } = {}) {
  return {
    /** @returns {{ add: any[], remove: any[] }} */
    read(text) {
      const parts = text.split(',').map((part) => part.trim()).filter(Boolean);
      if (!parts.length || parts.length > max) throw invalid(`Give 1 to ${max}, with commas between them.`);
      const named = parts.map((part) => ({ isGone: /^[-−–]/.test(part), one: readOne(part.replace(/^[-−–+]\s*/, ''), /^[-−–]/.test(part)) }));
      const keys = named.map(({ one }) => JSON.stringify(one));
      if (new Set(keys).size !== keys.length) throw invalid('Name each one once.');
      const pick = (isGone) => named.filter((entry) => entry.isGone === isGone).map(({ one }) => one);
      return { add: pick(false), remove: pick(true) };
    },
  };
}

/** @param {[value: any, label: string, word?: string][]} list @returns {(text: string) => any} */
export const nameFrom = (list) => oneOf(list).read;

export const listOf = (names) => names.join(', ') || 'None';

/** A day such as 2027-01-05, that exists. */
export function readDay(text) {
  const day = /^\d{4}-\d\d-\d\d$/.test(text) && new Date(`${text}T00:00Z`);
  if (!day || Number.isNaN(day.getTime()) || !day.toJSON().startsWith(text)) throw invalid('Write a day like 2027-01-05.');
  return text;
}

export const cityOf = (zone) => zone.split('/').at(-1).replaceAll('_', ' ');

/** A city that has a time zone of its own, or the time zone itself. Nothing is looked up elsewhere. */
export function readClock(text) {
  const key = keyOf(text);
  const zone = Intl.supportedValuesOf('timeZone').find((one) => one.includes('/') && !one.startsWith('Etc/') && [keyOf(one), keyOf(cityOf(one))].includes(key));
  if (!zone) throw invalid('Use a city that has its own time zone, such as London, or a time zone, such as Europe/London.');
  return { name: cityOf(zone), zone };
}

/** "Summer holiday 2027-07-10". To remove one, the name is enough. */
export function readCountdown(text, isGone) {
  const [, name = '', day = ''] = /^(.*?)\s*(\S*\d{4}-\d\d-\d\d)?$/s.exec(cleanLine(text, 80)) || [];
  if (isGone) return cleanLine(name || text, 40).toLowerCase();
  if (!cleanLine(name, 40) || !day) throw invalid('Write what it is and then the day, such as “Summer holiday 2027-07-10”.');
  return { name: cleanLine(name, 40), day: readDay(day) };
}

/** Kept as it was sent, so that the person sees all of it. @returns {string | null} */
export function readTown(text) {
  if (['none', 'off', 'no'].includes(keyOf(text))) return null;
  const isName = /^\p{L}[\p{L}\p{M}'’., -]{1,79}$/u.test(text) && townOf(text).name.length <= 40 && townOf(text).name.split(/\s+/).length <= 4;
  if (!isName) throw invalid('Give the name of a town or city, such as “Lyon” or “Lyon, France”, or none.');
  return text;
}

/** Only the name goes to the weather service. What comes after a comma, such as the country, chooses between the answers. */
export function townOf(text) {
  const [name, ...region] = text.split(',').map((part) => part.trim());
  return { name, region: region.filter(Boolean).map((part) => part.toLowerCase()) };
}
