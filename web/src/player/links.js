import { isNarrow } from '../shared/widths.js';
import { youtubeId } from './playable.js';

export const MAIL_VIDEO_LINK = 'counterphase-mail-video-link';

/** Ordinary clicks and keyboard activation. Leave explicit new-tab gestures to the browser. */
export function followsVideoLink(event) {
  return event.isTrusted && event.type === 'click' && event.button === 0
    && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

export function bindVideoLinks(root, store, rememberOpener) {
  const open = (anchor) => {
    const address = anchor.getAttribute('href');
    if (!youtubeId(address)) return false;
    const text = anchor.textContent.trim();
    const title = text && !youtubeId(text) ? text.slice(0, 160) : 'YouTube video';
    const id = store.openVideoLink(address, { title, isNarrow: isNarrow() });
    if (!id) return false;
    rememberOpener(anchor);
    requestAnimationFrame(() => {
      const key = CSS.escape(id);
      const targets = root.querySelectorAll(`.video-slot[data-id="${key}"] .video-start, .now-video[data-pod-live="${key}"] .now-play`);
      [...targets].find(button => button.getClientRects().length && getComputedStyle(button).visibility !== 'hidden')?.focus({ preventScroll: true });
    });
    return true;
  };
  // Offer video links before the document-level article reader handles external links.
  window.addEventListener('click', event => {
    if (!followsVideoLink(event)) return;
    const link = event.target.closest('a[href]');
    if (!link || !root.contains(link) || !(link.closest('.detail-col, .focus, .flow, .feed-preview')
      || link.matches('.lkc, .type-watch, .type-original, .story-context-link'))) return;
    if (link.matches('.source-link-pill, .story-original, .type-network-link, [data-open-browser], [download]')) return;
    if (!open(link)) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  root.addEventListener(MAIL_VIDEO_LINK, event => {
    if (event.target.matches('iframe.mail-frame') && open(event.detail)) event.preventDefault();
  });
}
