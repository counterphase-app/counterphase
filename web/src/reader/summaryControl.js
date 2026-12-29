import { openReaderItem } from '../places/ask/screen.js';
import { isSocialPost } from '../shared/socialSummary.js';
import { writtenSummary } from './aiSummary.js';
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { shortcutLabelOf } from '../shared/shortcuts.js';
import { canAutoSummary, canShowSummary } from './openedSummary.js';

function revealSummary() {
  if (typeof document === 'undefined') return;
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const behavior = reduced ? 'auto' : 'smooth';
  const card = document.querySelector('.detail-col .ai-sum, .read .ai-sum, .mail-read .ai-sum, main .ai-sum')
    || document.querySelector('.ai-sum');
  if (!card) return;
  // Scroll the reader/mail pane back to the top when scrolled past the summary card so the sticky toolbar never hides it.
  let scroller = card.parentElement;
  while (scroller && scroller !== document.body && scroller !== document.documentElement) {
    const oy = typeof getComputedStyle === 'function' ? getComputedStyle(scroller).overflowY : '';
    if ((oy === 'auto' || oy === 'scroll') && scroller.scrollHeight > scroller.clientHeight + 4) {
      if (scroller.scrollTop > 0) {
        const cardTop = card.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
        scroller.scrollTo({ top: Math.max(0, cardTop - 84), behavior });
        return;
      }
      break;
    }
    scroller = scroller.parentElement;
  }
  card.scrollIntoView({ block: 'center', behavior });
}

export function requestSummary(store) {
  const item = openReaderItem(store);
  if (!canShowSummary(item)) return;
  const state = store.getState();
  // A post has no summary card, and without an AI there is nothing to put on one: Context says what there is to say.
  if (isSocialPost(item) || !state.server?.ai) return store.openPanel('summary', { requestSummary: item.id });
  store.showSummary(item.id, Boolean(writtenSummary(state, item)));
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(revealSummary);
  else revealSummary();
}

/** `keep`: it stays in the row however narrow that is, as its sign alone where the word has no room; 'wide' stays from 761 px. `primary`: it is the first thing to do with the item. */
export function summaryButton(state, item, { cls = 'b', keep = false, primary = false } = {}) {
  if (!state.isServerMode || state.isReadOnly || !canShowSummary(item)) return '';
  const isWriting = state.summaryWait?.id === item.id && ['waiting', 'working'].includes(state.summaryWait.state);
  const label = isWriting ? 'Writing…' : 'Summarise';
  const shortcut = escapeHtml(shortcutLabelOf(state.shortcuts, 'summary'));
  // A post is as short as its note would be.
  const deeper = `${item.contextSummary?.text || writtenSummary(state, item) ? 'Longer' : 'Summarise'} or detailed note`;
  const more = canAutoSummary(item) ? `<button type="button" class="${cls} summarise-more" data-action="open-menu" data-menu="summarise" data-toolbar-icon="summary" data-toolbar-priority="69" data-toolbar-label="${deeper}…" data-id="${escapeHtml(item.id)}" aria-haspopup="menu" title="${deeper}" aria-label="${deeper}">${iconSvg('down', 15)}</button>` : '';
  return `<button type="button" class="${cls}${primary ? ' p' : ''} summarise-button${isWriting ? ' is-writing' : ''}" data-action="summarise-item" data-toolbar-icon="summary"${keep ? ` data-toolbar-keep${keep === 'wide' ? '="wide"' : ''} data-toolbar-compacts` : ''} data-id="${escapeHtml(item.id)}"${isWriting ? ' aria-busy="true"' : ''} title="${label} (${shortcut})" aria-label="${label}">${iconSvg('summary', 17)}${cls === 'ib' ? '' : `<span>${label}</span>`}</button>${more}`;
}
