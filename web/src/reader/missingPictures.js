/**
 * Pictures of an article that did not come. Their empty boxes go, and where the first one was stands one quiet line for all
 * of them: how many, the reasons behind it, and the way to the browser.
 */
import { escapeHtml, isSafeExternalHref } from '../shared/html.js';
import { pictureSentence } from '../shared/pictureReasons.js';

/** A little longer than the server waits for a site. A picture that comes later is still shown. */
export const PICTURE_LIMIT_MS = 20_000;

/** An empty place for the line, one with each picture. It keeps what is in it when the page is drawn again. */
export const renderMissingSlot = (key, url) =>
  `<div class="missing-pictures mail-note" role="status" data-key="missing-${escapeHtml(key)}" data-url="${escapeHtml(isSafeExternalHref(url) ? url : '')}" data-kept hidden></div>`;

/** @param {string[]} reasons   One for each picture */
export function renderMissing(reasons, url) {
  const counts = new Map();
  for (const reason of reasons) counts.set(reason, (counts.get(reason) || 0) + 1);
  const words = { site: 'the site', whole: 'this article' };
  return `<details><summary>${escapeHtml(pictureSentence(undefined, reasons.length))}</summary><ul>${[...counts]
    .map(([reason, count]) => `<li>${escapeHtml(pictureSentence(reason, count, words))}</li>`).join('')}</ul></details>${url
    ? `<a class="text-btn" data-open-browser href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open in browser</a>` : ''}`;
}

const rootOf = (place) => place.closest('.link-page, .focus-scroll, .detail-col');

function refresh(root) {
  if (!root) return;
  const missing = [...root.querySelectorAll('.has-none[data-why]')];
  const first = missing.map((place) => (place.closest('figure')?.querySelector('.missing-pictures') || place.closest('figure')?.nextElementSibling)).find((slot) => slot?.matches('.missing-pictures'));
  for (const slot of root.querySelectorAll('.missing-pictures')) {
    const html = slot === first ? renderMissing(missing.map(({ dataset }) => dataset.why), slot.dataset.url) : '';
    if (slot.dataset.shown === html) continue;
    const wasOpen = slot.querySelector('details')?.open;
    slot.dataset.shown = html;
    slot.innerHTML = html;
    slot.hidden = !html;
    if (wasOpen && html) slot.querySelector('details').open = true;
  }
}

/** Without a reason (a pixel, a drawing) the place only goes. @param {HTMLElement} place @param {string} [why] */
export function markMissing(place, why) {
  place.classList.add('has-none');
  if (why) place.dataset.why = why;
  else delete place.dataset.why;
  refresh(rootOf(place));
}

/** The picture came after all, or its element is about to be replaced by it. @param {HTMLElement} place */
export function clearMissing(place) {
  if (!place.classList.contains('has-none')) return;
  place.classList.remove('has-none');
  delete place.dataset.why;
  refresh(rootOf(place));
}
