/** Moments that people name: for "later", and for a reminder of something they read. */
import { addDays, civil, clockOf, named, weekdayOf } from './days.js';

const MORNING = '09:00';
const EVENING = 18 * 60;

/** @returns {{ label: string, note: string, to: { day: string, time: string } }[]} */
export function momentsFrom(now = Date.now()) {
  const { day, minute } = civil(now);
  const on = (label, date, time) => ({ label, note: `${date === day ? '' : `${named(date, { weekday: 'short', day: 'numeric', month: 'short' })}, `}${time}`, to: { day: date, time } });
  const until = (weekday) => ((weekday - weekdayOf(day) + 6) % 7) + 1;
  const hour = Math.ceil((minute + 60) / 60) * 60;
  return [
    ...(hour < EVENING ? [on('In an hour or so', day, clockOf(hour))] : []),
    ...(minute < EVENING - 30 ? [on('This evening', day, clockOf(EVENING))] : []),
    on('Tomorrow', addDays(day, 1), MORNING),
    ...(until(6) > 1 && until(6) < 6 ? [on('At the weekend', addDays(day, until(6)), '10:00')] : []),
    on('Next week', addDays(day, until(1)), MORNING),
  ];
}

export const REPEATS = Object.freeze([
  { id: '', label: 'Never' }, { id: 'FREQ=DAILY', label: 'Every day' }, { id: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', label: 'Every working day' }, { id: 'FREQ=WEEKLY', label: 'Every week' },
  { id: 'FREQ=WEEKLY;INTERVAL=2', label: 'Every two weeks' }, { id: 'FREQ=MONTHLY', label: 'Every month' }, { id: 'FREQ=YEARLY', label: 'Every year' },
]);

const UNITS = { DAILY: ['day', 'days'], WEEKLY: ['week', 'weeks'], MONTHLY: ['month', 'months'], YEARLY: ['year', 'years'] };
/** `FREQ=WEEKLY;INTERVAL=2` as "Every 2 weeks". */
export function describeRepeat(rule) {
  const known = REPEATS.find(({ id }) => id && id === rule);
  if (known) return known.label;
  const part = (name) => new RegExp(`${name}=([^;]+)`).exec(rule)?.[1];
  const [one, many] = UNITS[part('FREQ')] || [];
  if (!one) return 'Repeats';
  const count = Number(part('INTERVAL') || 1);
  return count === 1 ? `Every ${one}` : `Every ${count} ${many}`;
}

export const ALERTS = Object.freeze([[null, 'None'], [0, 'When it starts'], [5, '5 minutes before'], [10, '10 minutes before'], [15, '15 minutes before'], [30, '30 minutes before'], [60, '1 hour before'], [120, '2 hours before'], [1440, '1 day before'], [2880, '2 days before'], [10080, '1 week before']]);
