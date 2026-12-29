/** The header pill and the line above each list. Words and rules: shared/sortingStatus.js. */
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { lineText } from '../shared/sortingStatus.js';
import { liveLine } from '../shared/liveLine.js';

/**
 * The pill left of "Find or ask". It opens Activity. While sorting has items to do, its ring is filled by the share
 * sorted. Other work turns a ring only while a request is working, and never under reduced motion. Narrow screens
 * show the ring alone; the accessible name says it all.
 */
export function renderHeaderPill(pill) {
  if (!pill) return '';
  // What it is, then why or how far: two lines where the row has no room for one.
  const [what, ...rest] = pill.text.split(' · ');
  const words = `<span>${escapeHtml(what)}</span>${rest.length ? `<span class="sp-sep"> · </span><span>${escapeHtml(rest.join(' · '))}</span>` : ''}`;
  const mark = pill.tone === 'fail' || pill.tone === 'warn' ? '<span class="mk4" aria-hidden="true"></span>'
    : pill.tone === 'quiet' ? `<span aria-hidden="true">${iconSvg('clock', 14)}</span>`
    : pill.tone === 'done' ? `<span class="tk4" aria-hidden="true">${iconSvg('check', 14)}</span>`
    : pill.share >= 0 ? `<span class="sp-ring" style="--share: ${Math.floor(pill.share * 100)}%" aria-hidden="true"></span>`
      : `<span class="sp1${pill.spinning ? '' : ' still'}" aria-hidden="true"></span>`;
  return `<button type="button" class="pill sp-pill t-${pill.tone}" data-action="open-menu" data-menu="design-activity" data-key="sorting-pill" aria-haspopup="dialog" aria-expanded="false" aria-label="${escapeHtml(pill.label)}">${mark}<span class="lb">${words}</span></button>`;
}

const buttonOf = (act, kind, cls) => {
  if (!act) return '';
  // "Sort now" of a waiting list only starts the next round; the retries of a stopped or paused one lift what holds it.
  const action = act.target === 'sort-now' ? 'data-action="sort-now"' : act.target.startsWith('sort-') ? 'data-action="retry-sorting"' : 'data-action="open-setting"';
  return `<button type="button" class="${cls}" ${action} data-id="${escapeHtml(act.target)}" data-kind="${kind}">${escapeHtml(act.label)}</button>`;
};

/** What the heading of the unsorted items says (shared/sortingStatus.js unsortedHeading): a live line, as its count moves. */
export const renderUnsortedHeading = ({ title, detail, isWorking }) => liveLine(`<span class="sort-now" data-live-line>${isWorking ? '<span class="sp1" aria-hidden="true"></span>' : ''}<span>${escapeHtml(title)}</span>${detail ? ` <span class="mute">${title.endsWith(':') ? '' : '· '}${escapeHtml(detail)}</span>` : ''}</span>`);
export const renderUnsortedAction = ({ action }, kind) => buttonOf(action, kind, 'sort-act');

/**
 * The line above a list in Priority. Not a live region: stage changes are announced once, counts never.
 * Its count moves while the person reads, so it is a live line, changed by itself (shared/liveLine.js).
 * @param {ReturnType<import('../shared/sortingStatus.js').listLine>} line
 * @param {'feed' | 'mail'} kind
 * @param {string} [more]   More inside the line, at its end
 */
export function renderSortingLine(line, kind, more = '') {
  if (!line) return '';
  const text = lineText(line);
  const bar = line.bar ? `<div class="sst-bar" aria-hidden="true"><i style="width: ${(Math.min(1, line.bar.sorted / line.bar.total) * 100).toFixed(2)}%;"></i></div>` : '';
  const actions = `${buttonOf(line.action, kind, 'b sst-act')}${buttonOf(line.secondaryAction, kind, 'b sst-act')}`;
  return liveLine(`<div class="sst t-${line.tone}" data-key="sorting-line-${kind}" data-sorting-line="${kind}" role="group" aria-label="${escapeHtml([text, line.note].filter(Boolean).join(' '))}">
<div class="sst-row"><p class="sst-text"><b>${escapeHtml(line.title)}</b>${line.detail ? ` <span>${escapeHtml(line.detail)}</span>` : ''}</p>${actions}</div>${line.note ? `<p class="sst-text sst-note">${escapeHtml(line.note)}</p>` : ''}${bar}${more}</div>`);
}
