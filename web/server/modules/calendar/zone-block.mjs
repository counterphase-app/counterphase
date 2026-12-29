/** Describes a named time zone inside a calendar, as the standard asks for each name that an event uses. */
import { namedZone } from './time-zones.mjs';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

export const stamp = (civil) => new Date(civil).toISOString().replace(/[-:]/g, '').slice(0, 15);

const offsetText = (offset) => {
  const minutes = Math.abs(Math.round(offset / 60_000));
  return `${offset < 0 ? '-' : '+'}${String(Math.floor(minutes / 60)).padStart(2, '0')}${String(minutes % 60).padStart(2, '0')}`;
};

/**
 * @param {string} id   Such as Europe/London @param {number} year   Of the event
 * @returns {import('./ics-text.mjs').Block}
 */
export function zoneBlock(id, year) {
  const zone = namedZone(id);
  const offsetAt = (utc) => zone.toCivil(utc) - utc;
  const block = (name, start, from, to, rule) => ({
    name, blocks: [], lines: [`DTSTART:${stamp(start)}`, `TZOFFSETFROM:${offsetText(from)}`, `TZOFFSETTO:${offsetText(to)}`, ...(rule ? [`RRULE:${rule}`] : [])],
  });
  const changes = changesIn(year, offsetAt);
  const first = offsetAt(Date.UTC(year, 0, 1));
  // Two changes a year, on the same Sunday each time, is what every zone with summer time has. Others are written as they are now.
  if (changes.length !== 2) {
    return { name: 'VTIMEZONE', lines: [`TZID:${id}`], blocks: [block('STANDARD', Date.UTC(1970, 0, 1), first, first), ...changes.map(({ at, from, to }) => block(to > from ? 'DAYLIGHT' : 'STANDARD', at + from, from, to))] };
  }
  return { name: 'VTIMEZONE', lines: [`TZID:${id}`], blocks: changes.map(({ at, from, to }) => {
    const civil = new Date(at + from);
    const day = civil.getUTCDate();
    const last = new Date(Date.UTC(year, civil.getUTCMonth() + 1, 0)).getUTCDate();
    const which = day + 7 > last ? -1 : Math.ceil(day / 7);
    return block(to > from ? 'DAYLIGHT' : 'STANDARD', civil.getTime(), from, to, `FREQ=YEARLY;BYMONTH=${civil.getUTCMonth() + 1};BYDAY=${which}${DAYS[civil.getUTCDay()]}`);
  }) };
}

function changesIn(year, offsetAt) {
  const changes = [];
  for (let day = Date.UTC(year, 0, 1); day < Date.UTC(year + 1, 0, 1); day += DAY_MS) {
    const from = offsetAt(day);
    const to = offsetAt(day + DAY_MS);
    if (from === to) continue;
    let [low, high] = [day, day + DAY_MS];
    while (high - low > 60_000) {
      const middle = low + Math.floor((high - low) / 120_000) * 60_000;
      if (offsetAt(middle) === from) low = middle;
      else high = middle;
    }
    changes.push({ at: high, from, to });
  }
  return changes;
}
