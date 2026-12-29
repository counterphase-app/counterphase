/** The line on top of the Brief: mostly plain, the same for a part of the day, and never about what is in the items. */
import { readFileSync } from 'node:fs';

import { partKey, partOf } from './occasions.mjs';

const DAY_MS = 86_400_000;
/** The same line comes back after this, except the plain ones. */
const REPEAT_MS = 7 * DAY_MS;
const AWAY_MS = 3 * DAY_MS;
const MAX_RECENT = 60;
export const MAX_GREETING_CHARS = 60;
export const FIRST_BRIEF_GREETING = 'Welcome to your first Brief, {name}';

export const isFirstVisit = (saved) => !saved.shown && !saved.recent.length && !saved.seenAt;
export const isFirstBriefShown = (saved, at) => saved.shown?.text === FIRST_BRIEF_GREETING && saved.shown?.key === partKey(at);

/** Written by a writer. `when` is a part of the day or a weekday. The page greets the special days itself. `{name}` stands for the name of the person. */
const LINES = JSON.parse(readFileSync(new URL('./greetings.json', import.meta.url), 'utf8'));
const PARTS = ['any', 'morning', 'afternoon', 'evening', 'night'];

const plainLine = (at) => ({ morning: 'Good morning, {name}', afternoon: 'Good afternoon, {name}', evening: 'Good evening, {name}', night: 'A quiet hour, {name}' })[partOf(at)] || 'A quiet hour, {name}';
const isPlain = (text) => /^(Good (morning|afternoon|evening)|A quiet hour)\b/.test(text);

/** Without a name the line must still be a sentence. */
export const withName = (text, name) => (name ? text.replaceAll('{name}', name) : text.replaceAll(/,? ?\{name\}/g, ''));

/** @param {number} at @param {{ seenAt: number, recent: { text: string, at: number }[] }} saved @param {{ isSerious?: boolean }} [day] */
export function fittingLines(at, saved, { isSerious = false } = {}) {
  const weekday = new Date(at).toLocaleDateString('en-GB', { weekday: 'long' });
  const names = [partOf(at), weekday, ...(['Saturday', 'Sunday'].includes(weekday) ? ['weekend'] : [])];
  const mood = isSerious ? 'serious' : saved.seenAt && at - saved.seenAt > AWAY_MS ? 'back after a while' : 'any';
  const fits = ({ when, mood: ofLine }) => ofLine === mood && (when === 'any' || names.includes(when));
  const used = new Set(saved.recent.filter((one) => at - one.at < REPEAT_MS).map(({ text }) => text));
  const all = LINES.filter(fits).map(({ text }) => text);
  const fresh = all.filter((text) => isPlain(text) || !used.has(text));
  return { lines: fresh.length ? fresh : all, isSpecial: mood !== 'any' };
}

/** Always the same answer for the same part of the day, and different from day to day. */
function turnOf(key) {
  let sum = 0;
  for (const letter of key) sum = (sum * 31 + letter.charCodeAt(0)) % 100_003;
  return sum;
}

/** Three of five greetings are plain. @param {number} at */
export const isPlainTurn = (at) => turnOf(partKey(at)) % 5 < 3;

/** What to say without an AI, or before it has answered. */
export function firstGreeting(at, saved, day) {
  if (isFirstVisit(saved)) return FIRST_BRIEF_GREETING;
  const { lines, isSpecial } = fittingLines(at, saved, day);
  if (!isSpecial && isPlainTurn(at)) return plainLine(at);
  return lines[turnOf(partKey(at)) % lines.length] || plainLine(at);
}

/** One click on the greeting gives the next one. */
export function nextGreeting(at, saved) {
  const { lines } = fittingLines(at, saved);
  const others = [plainLine(at), ...lines].filter((text) => text !== saved.shown?.text);
  return others[turnOf(`${partKey(at)} ${saved.recent.length}`) % others.length];
}

/** @param {any} saved   Changed in place @param {string} text @param {number} at */
export function showGreeting(saved, text, at) {
  saved.shown = { key: partKey(at), text };
  saved.recent = [...saved.recent, { text, at }].slice(-MAX_RECENT);
}

/** The line for now, made when a new part of the day begins. Answers whether it changed. */
export function keepGreeting(saved, at) {
  const isNew = saved.shown?.key !== partKey(at);
  if (isNew) showGreeting(saved, firstGreeting(at, saved), at);
  const isBack = at - saved.seenAt > 10 * 60_000;
  if (isBack) saved.seenAt = at;
  return isNew || isBack;
}

/** @returns {string}   Empty when the person switched it off */
export function greetingText(saved, at) {
  if (saved.greeting === 'off') return '';
  return withName(saved.greeting === 'plain' ? plainLine(at) : saved.shown?.text || plainLine(at), saved.name);
}
