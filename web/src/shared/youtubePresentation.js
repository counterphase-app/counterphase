import { supportedFeedSummary } from '../places/feed/row-copy.js';

/** The module identifies channel feeds. Older items can still identify themselves by their source link. */
export function isYouTubeVideo(item) {
  if (item.kind !== 'video') return false;
  if (item.module === 'youtube') return true;
  let url;
  try {
    url = new URL(item.sourceUrl);
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
  if (url.hostname === 'youtu.be') return /^\/[\w-]{11}\/?$/.test(url.pathname);
  if (!['youtube.com', 'www.youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com'].includes(url.hostname)) return false;
  return (url.pathname === '/watch' && /^[\w-]{11}$/.test(url.searchParams.get('v') || ''))
    || /^\/(?:shorts|live|embed)\/[\w-]{11}\/?$/.test(url.pathname);
}

const LINK = /\b(?:(?:https?:\/\/|www\.)[^\s<>]+|(?:[\w-]+\.)+[a-z]{2,}\/[^\s<>]*)/gi;
const PROMOTION = /^(?:(?:ad|affiliate|sponsor|social|links?|credits?|chapters?|timestamps?)\s*:|(?:thanks to|sponsored by|use (?:promo )?code|join (?:my|our|me on|us on)|support (?:me|us|the channel|my work)|follow (?:me|us)|(?:like and )?subscribe|(?:my |our )?(?:patreon|discord|newsletter|merch)\b))/i;
const TIMESTAMP = /^\d{1,2}:\d{2}(?::\d{2})?(?:\s|$)/;
const PREVIEW_LIMIT = 230;

/** Keep the publisher's full description for the reader. Use only substantive text in Feed previews. */
export function youtubePreview(item, reason = '') {
  const description = item.body || (!item.summaryBy ? item.gist : '');
  const summary = supportedFeedSummary(item);
  const excluded = [item.title, item.author, item.sourceLabel, reason, 'This video has no description.'];
  for (const text of [summary, description]) {
    const lines = (text || '').split('\n').flatMap((line) => {
      const trimmed = line.trim().replace(/^[-*•▶►\s]+/u, '');
      if (PROMOTION.test(trimmed) || TIMESTAMP.test(trimmed)) return [];
      const unlinked = trimmed.replace(LINK, '');
      const plain = unlinked.replace(/\s+/g, ' ').replace(/[\s:|–—-]+$/, '').trim();
      if (!/[\p{L}\p{N}]/u.test(plain) || excluded.includes(plain)) return [];
      // A short label ending in a separator is usually a link list entry.
      if (unlinked !== trimmed && plain.length < 40 && /[:|–—-]\s*$/.test(unlinked)) return [];
      return [plain];
    });
    const preview = lines.join(' ');
    if (preview.length <= PREVIEW_LIMIT && preview) return preview;
    if (preview) return `${preview.slice(0, PREVIEW_LIMIT + 1).replace(/\s+\S*$/, '').trimEnd()}…`;
  }
  return '';
}
