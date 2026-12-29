/** How the days of `occasions.js` are drawn: a greeting on the Brief, and small marks in the calendar. */
import { overallAmountOf } from '../frame/view.js';
import { escapeHtml } from './html.js';
import { BIRTHDAY, countdownOf, greetedOn, occasionsOn, regionOf, ticksOf } from './occasions.js';

const choicesOf = (state) => state.server?.brief?.choices || null;
export const isMinimal = (state) => Boolean(state.view?.density) && overallAmountOf(state) === 'calm';
const localeOf = () => globalThis.navigator?.language || 'en-GB';

/** The ticked days on this one. None without the Brief's choices, or with the touches off. */
export function occasionsOf(state, when) {
  const choices = choicesOf(state);
  if (!choices || choices.seasonal === false) return [];
  return occasionsOn(when, ticksOf(choices, localeOf()), regionOf(choices.place, localeOf()));
}

const todayOf = (at) => new Date(at).toLocaleDateString('en-CA');

/** The greeting of a special day, in place of the usual one. Null on other days, or with greetings off. */
export function seasonGreeting(state, at = Date.now()) {
  const choices = choicesOf(state);
  if (!choices || choices.greeting === 'off') return null;
  const today = todayOf(at);
  // The person's own day stands with the touches off too.
  const special = () => (choices.seasonal === false ? null : greetedOn(today, ticksOf(choices, localeOf()), regionOf(choices.place, localeOf()), choices.ownDays || []));
  const one = choices.birthday && choices.birthday === today.slice(5) ? BIRTHDAY : special();
  if (!one) return null;
  const name = choices.name ? `, ${choices.name}` : '';
  // Plain names the day. Warm wishes it.
  const text = choices.greeting === 'plain' && one !== BIRTHDAY ? `${one.name}${one.greeting.includes('{name}') ? name : ''}` : one.greeting.replace('{name}', name);
  return { text, emoji: one.emoji };
}

export const greetingHtml = ({ text, emoji }) => `${escapeHtml(text)} <span aria-hidden="true">${emoji}</span>`;

/** “Christmas in 2 days”, quietly beside the date. Not on Minimal. */
export function seasonCountdown(state, at = Date.now()) {
  const choices = choicesOf(state);
  if (!choices || choices.seasonal === false || isMinimal(state)) return '';
  return countdownOf(todayOf(at), ticksOf(choices, localeOf()), regionOf(choices.place, localeOf()), choices.ownDays || []);
}

/** For a Brief whose heading is the date: the greeting of the day, else the countdown. */
export function seasonLine(state, at = Date.now()) {
  const greeting = seasonGreeting(state, at);
  if (greeting) return `<p class="season-line">${greetingHtml(greeting)}</p>`;
  const countdown = seasonCountdown(state, at);
  return countdown ? `<p class="season-line is-quiet">${escapeHtml(countdown)}</p>` : '';
}

/** The small mark on a day. It names itself on hover and to a screen reader. */
export function seasonMark(state, when) {
  const found = occasionsOf(state, when);
  if (!found.length) return '';
  const names = escapeHtml(found.map(({ name }) => name).join(', '));
  return `<span class="season-mark" role="img" aria-label="${names}" title="${names}">${found[0].emoji}</span>`;
}

/** For the label of a button that already says the day. */
export const seasonWords = (state, when) => occasionsOf(state, when).map(({ name }) => `, ${escapeHtml(name)}`).join('');

/** In the list of a day: one quiet row for each. Not on Minimal. */
export function seasonRows(state, when) {
  if (isMinimal(state)) return '';
  return occasionsOf(state, when).map(({ name, emoji }) => `<p class="season-row"><span aria-hidden="true">${emoji}</span> ${escapeHtml(name)}</p>`).join('');
}
