/** A deadline in the design's words: "Before 09:00 tomorrow", "Before 13:00", "Before 18:00 Friday", "Before 3 Jan, 18:00". */
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long' });
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const dayNumber = at => { const d = new Date(at); return Math.round(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86_400_000); };

export function deadlineWords(at, now = Date.now()) {
  const days = dayNumber(at) - dayNumber(now);
  const time = clock.format(at);
  if (days <= 0) return `Before ${time}`;
  if (days === 1) return `Before ${time} tomorrow`;
  if (days < 7) return `Before ${time} ${weekday.format(at)}`;
  return `Before ${date.format(at)}, ${time}`;
}
