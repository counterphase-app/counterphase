/**
 * "Read later" — the Saved bucket for mail (emails and newsletters).
 *
 * Distinct from generic Saved (`top-picks` / `coming-up` / `someday`) and from the
 * mail snooze `status: 'later'` ("When it comes back"). It reuses the existing
 * `saved`/`savedBucket` persistence, so a mail is read-later only when it is mail,
 * saved, in the `read-later` bucket, and not done (archived mail is no longer
 * "to read later").
 *
 * Pure and synchronous: no DOM, no network, no model call, no storage mutation.
 */

export const READ_LATER = 'read-later';

/** The single approved group title. */
export const READ_LATER_TITLE = 'Read later';

/** A mail is read-later only when it is mail, saved, in the read-later bucket, and not done. */
export function isReadLaterMail(item) {
  return Boolean(item) && item.kind === 'mail' && item.saved === true && item.savedBucket === READ_LATER && item.status !== 'done';
}

/** The read-later mail, newest first: `publishedAt` desc, then `sortOrder` asc, then `id`. */
export function readLaterMail(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter(isReadLaterMail)
    .sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0) || (a.sortOrder || 0) - (b.sortOrder || 0) || String(a.id).localeCompare(String(b.id)));
}

/** The leading read-later group, or null when there is nothing to read later. */
export function readLaterGroup(visibleItems) {
  const items = readLaterMail(visibleItems);
  return items.length ? { id: READ_LATER, title: READ_LATER_TITLE, tone: 'mail', items } : null;
}
