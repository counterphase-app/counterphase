/** What the person chose about calendars, for all their devices. */
import { CounterphaseError } from '../../errors.mjs';

export const TONES = Object.freeze(['green', 'blue', 'amber', 'violet', 'coral', 'teal', 'rose', 'grey']);
export const STANDARD_ALERTS = Object.freeze([null, 5, 10, 15, 30, 60]);
const WEEK_STARTS = ['locale', 'monday', 'sunday'];

/** @typedef {{ hidden: string[], tones: Record<string, string>, newIn: string | null, alert: number | null, weekStart: string }} CalendarSettings */

/** @param {any} saved @returns {CalendarSettings} */
export function readSettings(saved) {
  const { hidden, tones, newIn, alert, weekStart } = saved || {};
  return {
    hidden: Array.isArray(hidden) ? hidden.filter((id) => typeof id === 'string') : [],
    tones: Object.fromEntries(Object.entries(tones && typeof tones === 'object' ? tones : {}).filter(([, tone]) => TONES.includes(tone))),
    newIn: typeof newIn === 'string' ? newIn : null,
    alert: STANDARD_ALERTS.includes(alert) ? alert : 10,
    weekStart: WEEK_STARTS.includes(weekStart) ? weekStart : 'locale',
  };
}

/**
 * @param {CalendarSettings} settings @param {any} change   One or more of `show`, `hide`, `tone`, `newIn`, `alert`, `weekStart`
 * @param {import('./book.mjs').Calendar[]} calendars @returns {CalendarSettings}
 */
export function changeSettings(settings, change, calendars) {
  const refuse = () => {
    throw new CounterphaseError('That setting does not exist.', 'invalid_request');
  };
  const known = (id) => calendars.find((one) => one.id === id) || refuse();
  const { show, hide, tone, newIn, alert, weekStart, ...more } = change || {};
  if (Object.keys(more).length || !Object.keys(change || {}).length) refuse();
  const next = { ...settings };
  if (show !== undefined) next.hidden = next.hidden.filter((id) => id !== known(show).id);
  if (hide !== undefined) next.hidden = [...new Set([...next.hidden, known(hide).id])];
  if (tone !== undefined) next.tones = { ...next.tones, [known(tone?.calendar).id]: TONES.includes(tone.tone) ? tone.tone : refuse() };
  if (newIn !== undefined) next.newIn = newIn === null ? null : known(newIn).canWrite ? newIn : refuse();
  if (alert !== undefined) next.alert = STANDARD_ALERTS.includes(alert) ? alert : refuse();
  if (weekStart !== undefined) next.weekStart = WEEK_STARTS.includes(weekStart) ? weekStart : refuse();
  return next;
}

/** A colour for each calendar, its own one when the person did not choose. @param {CalendarSettings} settings @param {string} id @param {number} index */
export const toneOf = ({ tones }, { id, color }, index) => tones[id] || nearest(color) || TONES[index % TONES.length];

/** Where each tone stands on the colour circle. */
const HUES = { coral: 8, amber: 36, green: 140, teal: 174, blue: 215, violet: 265, rose: 325 };
/** The colour that the calendar has elsewhere, as one of the tones that can be read in every theme. */
function nearest(color) {
  if (!color) return null;
  const [red, green, blue] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  const most = Math.max(red, green, blue);
  const range = most - Math.min(red, green, blue);
  if (range < 24) return 'grey';
  const sixth = most === red ? (green - blue) / range : most === green ? 2 + (blue - red) / range : 4 + (red - green) / range;
  const hue = (sixth * 60 + 360) % 360;
  const away = (tone) => Math.min(Math.abs(HUES[tone] - hue), 360 - Math.abs(HUES[tone] - hue));
  return Object.keys(HUES).reduce((best, tone) => (away(tone) < away(best) ? tone : best));
}
