import { openMenu } from '../../shared/menu.js';
import { importanceGroups } from './inboxReview.js';

/**
 * Asks before several conversations are archived together, unless the person switched that off ("asksSection").
 * One rule for the sections of the list and for Just in.
 * @param {{ state: any, el: HTMLElement, items: any[], title: string, archive: () => void }} asked
 */
export function askArchiveSection({ state, el, items, title, archive }) {
  if (state.server?.mail?.settings?.asksSection === false) return archive();
  const waiting = new Set(importanceGroups(state).find((one) => one.id === 'matters')?.items.map((item) => item.id));
  openMenu(el, [
    { label: `Archive ${items.length} ${items.length === 1 ? 'conversation' : 'conversations'}`, note: items.some((item) => waiting.has(item.id)) ? 'This section includes mail that may still need a reply.' : '', icon: 'archive', act: archive },
    { label: 'Keep', icon: 'mail', act: () => {} },
  ], title);
}
