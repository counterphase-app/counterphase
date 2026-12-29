export function truncate(str, max) {
  return str.length > max ? `${str.slice(0, max - 1)}…` : str;
}

export function formatLocalClockTime(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return 'just now';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function summariseFirstLine(text) {
  const first = String(text || '')
    .split('\n')
    .map((line) => line.replace(/^[-*#>\s]+/, '').trim())
    .find(Boolean);
  return first ? truncate(first, 110) : '';
}

export function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The time of day, such as 09:05. */
export const clock = (at) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
