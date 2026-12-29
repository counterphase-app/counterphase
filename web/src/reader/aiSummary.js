/**
 * Counterphase's own words are marked: three violet bars and "AI". The opened item starts with a short AI summary on
 * the violet wash; "Longer" asks for a deeper one in place and "Shorter" returns. The publisher's or sender's words
 * never carry the mark, and a source sentence is never shown as if Counterphase wrote it.
 */
import { supportedFeedSummary } from '../places/feed/row-copy.js';
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { AI_BARS as BARS, aiMark } from '../shared/aiMark.js';
import { isLongOrLinkedSocialPost, isSocialPost } from '../shared/socialSummary.js';
import { canAutoSummary, canShowSummary, summaryIsPrivate } from './openedSummary.js';
import { canAskAbout } from '../places/ask/dock.js';
import { summaryProblem, summaryRetry, summaryStateWords } from './summaryStatus.js';



const ONLY_OPENING = 'Only the opening is available.';

/** The short summary Counterphase wrote for an item, or '' when there is none. Never the item's own words. */
export function writtenSummary(state, item) {
  if (!item || summaryIsPrivate(item)) return '';
  if (item.kind === 'mail') return item.overview || item.mail?.summary?.text || '';
  if (isSocialPost(item)) {
    return state.isServerMode && isLongOrLinkedSocialPost(item) && item.contextSummary
      ? (item.contextSummary.overview || item.contextSummary.text || '')
      : '';
  }
  return state.isServerMode ? supportedFeedSummary(item) : '';
}

/** The article could not be fetched and only its opening is known: Longer would have nothing more to say. */
export const onlyOpeningOf = (state, item) => item.kind !== 'mail' && state.articles?.[item.id]?.state === 'failed' && String(item.body || item.excerpt || '').length < 1200;

/** The longer summary has one or two paragraphs. */
export const longerParagraphs = (text, cls, mark = '') => String(text || '').split(/\n{2,}/).filter(Boolean)
  .map((one, n) => `<p class="${cls}" dir="auto">${n ? '' : mark}${escapeHtml(one)}</p>`).join('');

function writerLine(item) {
  const writer = item.overviewWriter;
  if (!writer) return '';
  const at = Number(writer.at);
  const sameDay = Number.isFinite(at) && new Date(at).toDateString() === new Date().toDateString();
  const when = !Number.isFinite(at) ? '' : new Intl.DateTimeFormat('en-GB', sameDay ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' }).format(at);
  return [writer.by, when].filter(Boolean).join(' · ');
}

const isMinimised = (state, item) => state.summaryOpen === false && state.summaryShown !== item.id;

/** One line: the mark, the first words or how far it is, and a chevron. Every state has the same height. */
function renderSummaryRow(state, item, wait) {
  // Without an AI there is nothing of an AI to mark: the line only says why there is no summary.
  const isOff = wait?.state === 'off' && !writtenSummary(state, item);
  const line = (words, more = '') => `<section class="ai-sum is-min" aria-label="${isOff || summaryIsPrivate(item) ? 'Summary' : 'AI summary'}">${words}${more}</section>`;
  const mark = isOff ? '' : `<span class="ai-sum-title">${aiMark({ label: 'AI' })}<span>summary</span></span>`;
  if (summaryIsPrivate(item)) {
    if (isSocialPost(item) && !wait?.detail) return '';
    return line(`<p class="ai-sum-row">${iconSvg('lock', 15)}<span class="ai-sum-first">Private: not sent to the AI.</span></p>`);
  }
  const canAsk = Boolean(state.server?.ai) && !state.isReadOnly;
  const short = writtenSummary(state, item);
  const words = short || (canAsk ? summaryStateWords(wait) : '');
  if (!words) return '';
  // Nothing to open: there is no summary and there will be none.
  if (!short && wait?.state === 'none') return line(`<p class="ai-sum-row" role="status">${mark}<span class="ai-sum-first">${words}</span></p>`);
  const open = `<button type="button" class="ai-sum-row" data-action="summary-open" data-id="${escapeHtml(item.id)}" aria-expanded="false">${mark}<span class="ai-sum-first" dir="auto"${short ? '' : ' role="status"'}>${escapeHtml(words)}</span>${iconSvg('down', 16)}</button>`;
  return line(open, !short && wait?.state === 'failed' ? `<span class="ai-sum-dot" aria-hidden="true">·</span>${summaryRetry(item, 'ai-sum-more')}` : '');
}

/** @param {any} state @param {any} item */
export function renderAiSummary(state, item) {
  if (!state.isServerMode || !canShowSummary(item)) return '';
  const id = escapeHtml(item.id);
  const wait = state.summaryWait?.id === item.id ? state.summaryWait : null;
  if (isMinimised(state, item)) return renderSummaryRow(state, item, wait);
  if (summaryIsPrivate(item)) {
    if (isSocialPost(item) && !(wait && wait.detail)) return '';
    return `<section class="ai-sum is-private" aria-label="Summary"><p class="ai-sum-note">${iconSvg('lock', 15)}<span>Private: not sent to the AI.</span></p></section>`;
  }
  const expanded = state.summaryExpanded === item.id;
  const detail = expanded ? item.contextSummary : null;
  const short = writtenSummary(state, item);
  const pending = ['waiting', 'working'].includes(wait?.state);
  const writer = writerLine(item);
  const canAsk = Boolean(state.server?.ai) && !state.isReadOnly;
  const head = (control = '') => `<header class="ai-sum-head">
    <h2 class="ai-sum-title">${aiMark({ title: writer ? `Written by ${writer}` : 'Written by Counterphase' })}<span aria-hidden="true">summary</span></h2>
    ${writer ? `<span class="ai-sum-by">${escapeHtml(writer)}</span>` : ''}<span class="ai-sum-acts">${control}<button type="button" class="ai-sum-fold" data-action="summary-minimise" data-id="${id}" aria-expanded="true" aria-label="Minimise AI summary" title="Minimise">${iconSvg('up', 16)}</button></span></header>`;
  const writing = '<p class="ai-sum-note ai-writing" role="status"><span class="ai-pulse">' + BARS + '</span><span>Writing…</span></p>';
  const button = (label, action) => `<button type="button" class="ai-sum-more" data-action="${action}" data-id="${id}" aria-expanded="${action === 'summary-shorter'}">${label}</button>`;
  // What can be done from the card: the other length, a detailed note to keep, and a question.
  const plain = (label, action) => `<button type="button" class="ai-sum-more" data-action="${action}" data-id="${id}">${label}</button>`;
  const foot = (length) => {
    const all = length + (canAsk && canAutoSummary(item) ? plain('Detailed', 'note-open') : '') + (canAskAbout(state, item) ? plain('Ask', 'summary-ask') : '');
    return all ? `<div class="ai-sum-foot">${all}</div>` : '';
  };

  if (detail) {
    const points = (detail.points || []).slice(0, 5);
    return `<section class="ai-sum is-long" aria-label="AI summary">${head()}
      ${longerParagraphs(detail.text, 'ai-sum-text')}
      ${points.length ? `<ul class="ai-sum-points">${points.map(point => `<li dir="auto">${escapeHtml(point)}</li>`).join('')}</ul>` : ''}${foot(button('Shorter', 'summary-shorter'))}</section>`;
  }
  const onlyOpening = onlyOpeningOf(state, item);
  const hasFailed = wait?.state === 'failed' && canAsk;
  const status = summaryProblem(item, wait) || (wait?.state === 'none' && wait.detail ? ONLY_OPENING
    : wait?.state === 'paused' ? 'Summaries are paused for now.'
      : wait?.state === 'off' ? 'Summaries need an AI. Choose one in Settings.' : '');
  if (short) {
    const more = canAsk && !onlyOpening && !(wait?.state === 'none' && wait.detail) ? (expanded && pending ? '' : expanded && hasFailed ? summaryRetry(item, 'ai-sum-more') : button('Longer', 'summary-longer')) : '';
    const note = expanded && status ? status : onlyOpening && canAsk ? ONLY_OPENING : '';
    return `<section class="ai-sum${expanded && wait ? ' is-asked' : ''}" aria-label="AI summary">${head()}
      <p class="ai-sum-text" dir="auto">${escapeHtml(short)}</p>
      ${expanded && pending ? writing : note ? `<p class="ai-sum-note" role="status">${escapeHtml(note)}</p>` : ''}${foot(more)}</section>`;
  }
  if (pending) return `<section class="ai-sum is-writing" aria-label="AI summary">${head()}${writing}</section>`;
  // Too little text to summarise, or gone: nothing in its place.
  if (!canAsk || ['none', 'unavailable', 'private'].includes(wait?.state)) {
    // The person pressed Summarise: the card says why there is nothing, and does not stay empty.
    const why = canAsk && state.summaryShown === item.id && wait?.detail && { none: 'There is too little text to summarise.', unavailable: 'This item cannot be summarised here.' }[wait.state];
    return why ? `<section class="ai-sum is-quiet" aria-label="AI summary">${head()}<p class="ai-sum-note" role="status">${why}</p></section>` : '';
  }
  if (wait?.state === 'off') return `<section class="ai-sum is-quiet" aria-label="Summary"><p class="ai-sum-note" role="status">${escapeHtml(status)}</p></section>`;
  // A temporary failure or pause stays visible beside the source text.
  if (status) return `<section class="ai-sum is-quiet" aria-label="AI summary">${head(hasFailed ? summaryRetry(item, 'ai-sum-more') : '')}<p class="ai-sum-note" role="status">${escapeHtml(status)}</p></section>`;
  // No summary yet: nothing here. The opened item asks for its summary by itself, and the toolbar has Summarise;
  // a second Summarise under the title was one control too many (Test 6).
  return '';
}
