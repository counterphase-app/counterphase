import { linkedAddress } from './itemType.js';
import { isGrokX } from './xPost.js';

/** Short social posts never need AI summaries; long posts/threads or linked articles keep manual Summarise. */
export const SOCIAL_SUMMARY_MIN_CHARS = 600;

export function isSocialPost(item) {
  return item?.kind === 'social';
}

export function isLongOrLinkedSocialPost(item) {
  if (!isSocialPost(item) || isGrokX(item)) return false;
  if (item.linkedArticle?.url || item.extra?.link?.url || linkedAddress(item)) return true;
  const text = String(item.body || item.extra?.postText || item.excerpt || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/gu, ' ')
    .trim();
  return text.length > SOCIAL_SUMMARY_MIN_CHARS;
}

/** Whether an item may receive automatic (background or on-open) AI summaries. */
export function allowsAutoSummary(item) {
  return Boolean(item) && !isSocialPost(item);
}

/** Whether the person can press Summarise for this item (manual foreground request only for long/linked social). */
export function allowsManualSummary(item) {
  return Boolean(item) && (!isSocialPost(item) || isLongOrLinkedSocialPost(item));
}
