/**
 * YouTube in a small window of the browser's own. The player inside the page is a guest that often does not know who is
 * signed in; a window of youtube.com does. Only an ordinary link is opened: nothing is fetched from YouTube.
 */
import { isPortraitVideo, youtubeWatchUrl } from './playable.js';

/** Under this, the person has hardly started. */
const FROM_SEC = 5;

/** The watch address, at the place the person had got to where that is known. */
export function windowAddress(id, item) {
  const url = youtubeWatchUrl(id);
  const at = Math.floor(item?.positionSec || 0);
  return url && at >= FROM_SEC && !(item.durationSec && at >= item.durationSec - FROM_SEC) ? `${url}&t=${at}s` : url;
}

/** A window about the size of the video, never larger than the screen. */
export function windowFeatures(item, screen = globalThis.screen) {
  const [width, height] = isPortraitVideo(item) ? [480, 860] : [960, 600];
  return `popup,noopener,noreferrer,resizable=yes,width=${Math.min(width, screen?.availWidth || width)},height=${Math.min(height, screen?.availHeight || height)}`;
}

export function openYouTubeWindow(id, item) {
  const address = windowAddress(id, item);
  if (address) globalThis.open?.(address, '_blank', windowFeatures(item));
}
