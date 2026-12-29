/** What a person can have in Counterphase, in the words of the setup, and the module behind each. Tasks and projects come from an agent. */
import { CounterphaseError } from './errors.mjs';
import { cleanLine } from './text.mjs';

export const PARTS = Object.freeze({ mail: 'mail', calendar: 'calendar', articles: 'feeds', podcasts: 'podcasts', video: 'youtube', social: 'social', tasks: 'progress' });
export const FEED_PARTS = Object.freeze(['articles', 'podcasts', 'video', 'social']);
/** Other names that people and agents use. */
const ALSO = Object.freeze({
  'e-mail': ['mail'], email: ['mail'], calendars: ['calendar'], feed: FEED_PARTS, feeds: FEED_PARTS, article: ['articles'], podcast: ['podcasts'], videos: ['video'], youtube: ['video'],
  'social media': ['social'], projects: ['tasks'], 'tasks and projects': ['tasks'], 'tasks & projects': ['tasks'],
});

/** @typedef {Record<keyof typeof PARTS, boolean>} Use */

/** @param {(name: string) => boolean} isIn @returns {Use} */
export const makeUse = (isIn) => /** @type {Use} */ (Object.fromEntries(Object.keys(PARTS).map((name) => [name, isIn(name)])));

/** "mail, calendar, feed, tasks" or a list of those, as an agent sends it. What it leaves out is off. @param {unknown} value @returns {Use} */
export function readUse(value) {
  const invalid = (message) => new CounterphaseError(`Nothing was saved. ${message}`, 'invalid_input');
  const help = `Name what the person wants, such as "use: mail, calendar, feed, tasks". The names are ${Object.keys(PARTS).join(', ')}. "feed" is articles, podcasts, video and social together.`;
  const list = typeof value === 'string' ? value.split(',') : value;
  if (!Array.isArray(list) || list.length > 20 || !list.every((one) => typeof one === 'string')) throw invalid(help);
  const names = list.map((one) => one.trim().toLowerCase().replace(/\.$/, '')).filter(Boolean);
  const unknown = names.find((name) => !Object.hasOwn(PARTS, name) && !Object.hasOwn(ALSO, name));
  if (unknown) throw invalid(`Counterphase has no part with the name "${cleanLine(unknown, 40)}". ${help}`);
  if (!names.length) throw invalid(help);
  const chosen = new Set(names.flatMap((name) => ALSO[name] || [name]));
  return makeUse((name) => chosen.has(name));
}
