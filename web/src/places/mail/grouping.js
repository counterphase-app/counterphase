import { latestMailUpdates } from './designFacts.js';
import { mailKind, mailRuns } from './kinds.js';
import { firstRows, isGroupFolded } from '../../shared/row.js';
import { compareFavouritePriority } from './list.js';
import { INBOX_GROUPINGS, inboxGroupingOf, isInboxGrouping } from './groupBy.js';
import { displayedInboxGroups } from './inboxReview.js';
import { isAccountSecurityNotice } from './trackingRoute.js';
import { FOLD } from '../../shared/archivePlace.js';
import { disclosureOpen } from '../../frame/view.js';

export { INBOX_GROUPINGS, inboxGroupingOf, isInboxGrouping };
export const isInboxView = (state) => state.section === 'mail' && state.statusFilter === 'active' && !state.query.trim();

export function knowingRows(groups) {
  const items = latestMailUpdates(groups.filter(({ section }) => section === 'knowing').flatMap(({ items }) => items));
  const byKind = (kind) => items.filter((item) => mailKind(item) === kind);
  const newsletters = mailRuns(byKind('newsletter'), 'newsletter');
  const rows = [
    ...items.filter((item) => ['person', 'other'].includes(mailKind(item))).map((item) => [item]),
    ...mailRuns(byKind('alert'), 'alert'),
    ...byKind('delivery').map((item) => [item]),
    ...byKind('receipt').map((item) => [item]),
  ];
  rows.sort(([a], [b]) =>
    Number(isAccountSecurityNotice(b)) - Number(isAccountSecurityNotice(a))
    || compareFavouritePriority(a, b)
    || (b.publishedAt || 0) - (a.publishedAt || 0));
  return { rows, newsletters };
}

/** Rows under Worth knowing in Priority; the rest wait under Lower priority. */
export const KNOWING_CAP = 12;

export { FOLD };

/**
 * The rows as the Inbox list shows them, top to bottom: the same folds, amount limits and order (page.js). With `folds`,
 * a folded group, Lower priority closed included, leaves a `FOLD` in its place, so a caller can stop there. With
 * `slideUp`, the rows a group keeps under "N more" follow its shown rows: the ones that move up when a shown row goes.
 */
export function shownInboxRows(state, items, { folds = false, slideUp = false } = {}) {
  const mode = inboxGroupingOf(state);
  const groups = displayedInboxGroups(state, items);
  const fold = folds ? [FOLD] : [];
  const rows = (group) => {
    const part = `mail:${group.part}`;
    if (isGroupFolded(state, group, part)) return fold;
    const { shown } = firstRows(state, group, part);
    const waiting = slideUp ? group.items.slice(shown.length) : [];
    return [...shown, ...waiting];
  };
  if (mode !== 'priority') return groups.flatMap(rows);
  const { rows: knowing, newsletters } = knowingRows(groups);
  const moreNewsletters = newsletters.slice(4);
  const isMoreNewslettersOpen = moreNewsletters.length > 0
    && disclosureOpen(state, 'mail-shelf-more', moreNewsletters.some((run) => run.some(({ id }) => id === state.selectedId)));
  const newsletterRows = [
    ...newsletters.slice(0, 4).map(([item]) => item),
    ...(!moreNewsletters.length ? [] : isMoreNewslettersOpen
      ? moreNewsletters.map(([item]) => item)
      : slideUp ? [...moreNewsletters.map(([item]) => item), ...fold] : fold),
  ];
  const isLower = ({ section, id }) => section === 'held' && id !== 'new';
  const overflow = knowing.slice(KNOWING_CAP);
  const held = groups.filter(isLower);
  // Worth knowing that does not fit and the held groups wait under Lower priority, which is open or closed as a whole.
  const lowerItems = [...overflow.flat(), ...held.flatMap(({ items }) => items)];
  const isLowerOpen = disclosureOpen(state, 'mail-lower-priority', lowerItems.some(({ id }) => id === state.selectedId));
  const lower = !lowerItems.length ? [] : isLowerOpen ? [...overflow.map(([item]) => item), ...held.flatMap(rows)] : fold;
  return [
    ...groups.filter(({ section }) => !section).flatMap(rows),
    ...knowing.slice(0, KNOWING_CAP).map(([item]) => item),
    ...newsletterRows,
    ...lower,
    ...groups.filter(({ id }) => id === 'new').flatMap(rows),
  ];
}
