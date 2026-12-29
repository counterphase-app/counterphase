/** When mail can come back. Always at a whole hour of the person's own clock. */
const at = (now, days, hour) => {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  return date.setHours(hour, 0, 0, 0);
};
const toDay = (now, weekday) => ((weekday - new Date(now).getDay() + 7) % 7) || 7;

/** The second one is what the Later button does by itself. @returns {{ label: string, at: number }[]} */
export function laterTimes(now = Date.now()) {
  const evening = at(now, 0, 18);
  return [
    evening > now + 30 * 60_000 ? { label: 'This evening', at: evening } : { label: 'Tomorrow evening', at: at(now, 1, 18) },
    { label: 'Tomorrow', at: at(now, 1, 8) },
    { label: 'Saturday', at: at(now, toDay(now, 6), 9) },
    { label: 'Monday', at: at(now, toDay(now, 1), 8) },
    { label: 'In a month', at: at(now, 30, 8) },
  ].filter(({ at: time }, index, all) => index < 2 || !all.slice(0, index).some((one) => new Date(one.at).toDateString() === new Date(time).toDateString() && one.label.startsWith('Tomorrow')));
}

const hourOf = (date) => date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
/** Next to a name of a day: `08:00`, or `14 January, 08:00` when the name does not say the day. */
export const laterHint = (time, now = Date.now()) => `${time - now > 8 * 86_400_000 ? `${new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}, ` : ''}${hourOf(new Date(time))}`;

/** `today at 18:00`, `tomorrow at 08:00`, `on Monday at 08:00` or `on 14 January at 08:00`. */
export function laterLabel(time, now = Date.now()) {
  const date = new Date(time);
  const hour = hourOf(date);
  const days = Math.round((new Date(time).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days <= 0 ? 'today' : days === 1 ? 'tomorrow' : days < 7 ? `on ${date.toLocaleDateString('en-GB', { weekday: 'long' })}` : `on ${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`;
  return `${day} at ${hour}`;
}
