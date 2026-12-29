import { feedSortPlace, mailSortPlace } from '../src/shared/sorted.js';
import { supportedFeedSummary } from '../src/places/feed/row-copy.js';

const canShare = item => item && !item.private && !item.localLabel?.localOnly && !item.hiddenBy;
const isMail = item => item.kind === 'mail';
const place = item => isMail(item) ? mailSortPlace(item) : feedSortPlace(item);

/** Copy only the common story line and a settled place. Keep the copy's source, text and actions. */
export function inheritStoryResults(items) {
  const byId = new Map(items.map(item => [item.id, item]));
  return items.map(item => {
    const lead = byId.get(item.storyLead || item.groupLead);
    if (!canShare(item) || !canShare(lead) || item.id === lead.id) return item;
    const overview = item.overview || lead.overview || supportedFeedSummary(lead) || lead.mail?.summary?.text;
    const sorted = place(item) === 'unsorted' && place(lead) === 'sorted';
    if (!overview && !sorted) return item;
    const changed = { ...item, ...(overview ? { overview } : {}) };
    if (sorted && isMail(item)) changed.mail = { ...item.mail, sortState: 'kept' };
    else if (sorted) {
      changed.sortState = 'kept';
      delete changed.sortNote;
    }
    return changed;
  });
}
