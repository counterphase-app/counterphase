/**
 * Wall-clock times in a time zone, without a library.
 *
 * A "civil" time is what a clock on the wall shows, stored as if it were UTC, so that days, weeks and
 * months can be counted without thinking about summer time.
 */
import { occurrences } from './recurrence.mjs';

const DAY_MS = 86_400_000;

/** @typedef {{ toUtc: (civil: number) => number, toCivil?: (utc: number) => number }} Zone */

export const UTC = Object.freeze({ toUtc: (civil) => civil, toCivil: (utc) => utc });

const namedZones = new Map();

/** A zone from the time zone database of this computer, such as Europe/London, or null. */
export function namedZone(id) {
  if (!namedZones.has(id)) {
    if (namedZones.size > 1000) namedZones.clear();
    namedZones.set(id, createNamedZone(id));
  }
  return namedZones.get(id);
}

function createNamedZone(id) {
  let format;
  try {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: id, hourCycle: 'h23', era: 'short', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
  } catch {
    return null;
  }
  const toCivil = (utc) => {
    const parts = Object.fromEntries(format.formatToParts(utc).map(({ type, value }) => [type, value]));
    const civil = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
    return civil + (((utc % 1000) + 1000) % 1000);
  };
  const offsets = new Map();
  // No zone changes its offset within a quarter of an hour, and calendars repeat the same times a lot.
  const offset = (utc) => {
    const quarter = Math.floor(utc / 900_000);
    if (!offsets.has(quarter)) {
      if (offsets.size > 20_000) offsets.clear();
      offsets.set(quarter, toCivil(quarter * 900_000) - quarter * 900_000);
    }
    return offsets.get(quarter);
  };
  return {
    toCivil,
    toUtc(civil) {
      // Read with the offset of the day before. That gives the first of two equal times in autumn, and
      // moves a time that does not exist in spring forward, as the calendar standard asks.
      const before = offset(civil - DAY_MS);
      const first = civil - before;
      if (offset(first) === before) return first;
      const after = offset(civil + DAY_MS);
      return offset(civil - after) === after ? civil - after : first;
    },
  };
}

/**
 * A zone that the calendar describes itself, for names that this computer does not know.
 * @param {{ start: number, from: number, to: number, rule: any, dates: number[] }[]} rules  Offsets in milliseconds
 */
export function describedZone(rules) {
  const changesByYear = new Map();
  const changesNear = (year) => {
    if (!changesByYear.has(year)) {
      if (changesByYear.size > 400) changesByYear.clear();
      const changes = [];
      for (const { start, from, to, rule, dates } of rules) {
        const until = Date.UTC(year + 1, 0, 1);
        const starts = rule ? [...occurrences(start, rule, { from: Date.UTC(year - 1, 0, 1), to: until, budget: { left: 5000 }, toUtc: (civil) => civil - from })] : [start, ...dates];
        for (const at of starts) if (at < until) changes.push({ at, to });
      }
      changesByYear.set(year, changes.sort((a, b) => a.at - b.at));
    }
    return changesByYear.get(year);
  };
  const earliest = [...rules].sort((a, b) => a.start - b.start)[0];
  return {
    toUtc(civil) {
      const last = changesNear(new Date(civil).getUTCFullYear()).findLast(({ at }) => at <= civil);
      return civil - (last ? last.to : earliest.from);
    },
  };
}
