/** Counterphase's mark for words it wrote: three violet bars and "AI". See src/design/ai-summary.css. */
import { escapeHtml } from './html.js';

export const AI_BARS = '<svg class="ai-bars" width="12" height="12" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="8" width="3" height="8" rx="1.5"/><rect x="10.5" y="2.5" width="3" height="19" rx="1.5"/><rect x="17.5" y="6.5" width="3" height="11" rx="1.5"/></svg>';

/** The mark alone, for rows and cards. Screen readers hear "AI summary". */
export function aiMark({ label = 'AI summary', title = '', more = '' } = {}) {
  return `<span class="ai-mark" role="img" aria-label="${escapeHtml(label)}"${title ? ` title="${escapeHtml(title)}"` : ''}>${AI_BARS}<span aria-hidden="true">AI</span>${more ? `<span class="ai-more" aria-hidden="true"> · ${escapeHtml(more)}</span>` : ''}</span>`;
}

/** Why an item is where it is, in Counterphase's words: "AI · Why this" on a Don't miss card, the mark alone in a row. */
export const markedWhy = (text) => (text
  ? `<span class="why" dir="auto" title="${escapeHtml(text)}">${aiMark({ label: 'AI, why this is here', more: 'Why this' })}<span>${escapeHtml(text)}</span></span>` : '');

/** A reason that says nothing about the person: the AI line alone, without "Why this" (Test 7). */
export const markedReason = (text) => (text
  ? `<span class="why" dir="auto" title="${escapeHtml(text)}">${aiMark({ label: 'AI, why this is here' })}<span>${escapeHtml(text)}</span></span>` : '');

/** A row or card summary that Counterphase wrote, with the mark at its start. */
export const markedOverview = (text, tag = 'span', extra = '') => text
  ? `<${tag} class="${extra ? `${extra} ` : ''}item-overview" dir="auto">${aiMark()}${escapeHtml(text)}</${tag}>` : '';
