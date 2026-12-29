/**
 * Sort everything again, once, when asked from the command line (`counterphase resort`). A new build never does this by
 * itself: see docs/RESORT-ON-UPGRADE.md.
 *
 * It uses the same path as Settings › Re-sort Feed and Mail: the sorting generation goes up by one, and Feed and Mail
 * sort the items in their windows again through the ordinary queues, with the usual allowance, provider limits and
 * privacy rules. What the person did stays (saved, done, pinned, More and Less live elsewhere and are not touched),
 * and summaries are kept while the text they were made from is the same. Progress shows as "sorted of total".
 *
 * See docs/RESORT-ON-UPGRADE.md.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Raise this by one in a build that changes how Feed or Mail is sorted or ranked, so existing profiles are sorted
 * again once. History:
 * - 1 (21 Dec 2026): behaviour counts in Feed Priority, an empty top is topped up, and a person's reply to the
 *   owner's own mail is placed in Needs a reply and flagged to the sorter.
 */
export const SORTING_VERSION = 1;

/** Written by `counterphase resort` when Counterphase is not running. Read and removed at the next start. */
export const RESORT_FILE = 'resort.json';

/**
 * @param {{ data: any, dataDir: string, canSort: () => boolean, hasSorted: () => boolean, now: () => number }} options
 * @returns {Promise<null | 'requested'>}   What started a re-sort now, if one started
 */
export async function resortIfDue({ data, dataDir, canSort, hasSorted, now }) {
  const file = path.join(dataDir, RESORT_FILE);
  const requested = await fs.access(file).then(() => true, () => false);
  // A newer build alone never sorts everything again (Astra's review, 21 Dec 2026): compare placement on saved answers
  // and the old and new prompts on identical inputs first, and re-sort only when that shows better results, with
  // `counterphase resort`. The version is still recorded, so the comparison knows what sorted a profile.
  if (!requested) {
    data.sortedForVersion = Math.max(data.sortedForVersion || 0, SORTING_VERSION);
    return null;
  }
  const done = async () => {
    data.sortedForVersion = Math.max(data.sortedForVersion || 0, SORTING_VERSION);
    if (requested) await fs.rm(file, { force: true });
  };
  // A new profile has nothing sorted yet: its first sorting already follows this build.
  if (!hasSorted()) {
    await done();
    return null;
  }
  // With automatic sorting off it would only hide what was sorted. It waits until sorting can run.
  if (!canSort()) return null;
  data.sortGeneration = (data.sortGeneration || 0) + 1;
  const reason = 'requested';
  data.lastResort = { at: now(), reason, version: SORTING_VERSION };
  await done();
  return reason;
}

/** For `counterphase resort` with Counterphase stopped. @param {string} dataDir @param {number} at */
export async function requestResort(dataDir, at) {
  await fs.writeFile(path.join(dataDir, RESORT_FILE), `${JSON.stringify({ requestedAt: at })}\n`, { mode: 0o600 });
}
