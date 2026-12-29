const TYPES = new Set(['article', 'podcast', 'video', 'newsletter', 'post']);

/** Presentation type, independent of the existing source and navigation kind. */
export function itemType(item) {
  if (item.kind === 'mail' && item.mail?.category === 'newsletter') return 'newsletter';
  if (TYPES.has(item.itemType)) return item.itemType;
  if (item.kind === 'podcast' || item.media?.mimeType?.startsWith('audio/')) return 'podcast';
  if (item.kind === 'video' || item.media?.mimeType?.startsWith('video/') || videoService(item.sourceUrl || item.url)) return 'video';
  if (item.kind === 'mail' && (item.newsletter === true || item.mail?.category === 'newsletter')) return 'newsletter';
  if (item.kind === 'social') return linkOnlyPost(item) ? 'article' : 'post';
  if ((item.kind || 'reading') === 'reading' && isSocialPostAddress(item.url || item.sourceUrl)) return 'post';
  return 'article';
}

/** Older Feed items can carry a video under the reading kind. */
export const isVideoItem = item => item?.kind === 'video' || (item?.kind === 'reading' && itemType(item) === 'video');

/**
 * Whether there is something to play: an episode has its sound, a video its file or its page on a video site.
 * What says it is an episode and has no sound is something to read. @param {any} item
 */
export const hasPlayable = (item) => (item?.kind === 'podcast' ? Boolean(item.media?.url)
  : item?.kind === 'video' && Boolean(item.media?.url || videoService(item.sourceUrl || item.url)));

export function videoService(address) {
  try {
    const { hostname, pathname, searchParams } = new URL(address);
    if (/(^|\.)youtube\.com$/.test(hostname) && (searchParams.has('v') || /^\/(shorts|live|embed)\/[^/]+/.test(pathname))) return 'YouTube';
    if (hostname === 'youtu.be' && pathname.length > 1) return 'YouTube';
    if (/(^|\.)vimeo\.com$/.test(hostname) && /\/\d+\/?$/.test(pathname)) return 'Vimeo';
    if (/(^|\.)dailymotion\.com$/.test(hostname) && /^\/video\//.test(pathname)) return 'Dailymotion';
  } catch {
    return '';
  }
  return '';
}

export function linkOnlyPost(item) {
  if (item.extra?.warning || item.extra?.via === 'grok-x') return '';
  const words = (item.extra?.postText || item.body)?.trim() || '';
  if (!/^https?:\/\/[^\s<>]+$/iu.test(words)) return '';
  try { return new URL(words).href; } catch { return ''; }
}

const ADDRESS_RE = /https?:\/\/[^\s<>"'“”„«»]+/giu;

/** An address as it stands in a sentence: punctuation after it belongs to the sentence. */
export function cleanAddress(value) {
  let address = String(value || '').replace(/[.,;:!?…*_]+$/u, '');
  while (address.endsWith(')') && address.split(')').length > address.split('(').length) address = address.slice(0, -1);
  address = address.replace(/[.,;:!?]+$/u, '');
  try {
    const url = new URL(address);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

/** The web addresses written in a text, in order. */
export const addressesIn = (text) => [...String(text || '').matchAll(ADDRESS_RE)].map(([found]) => cleanAddress(found)).filter(Boolean);

/** The text without its bare addresses, for a title or a row. */
export const withoutAddresses = (text) => String(text || '').replace(ADDRESS_RE, ' ').replace(/[ \t]{2,}/gu, ' ').replace(/\s+([.,;:!?])/gu, '$1').trim();

/** What a person calls a site: its host without "www.". */
export function siteName(address) {
  try {
    return new URL(address).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

const hostOf = (address) => siteName(address).toLowerCase();

/** The page of one post on Mastodon (and other fediverse servers), Bluesky, X or Threads. */
export function isSocialPostAddress(address) {
  try {
    const { hostname, pathname } = new URL(address);
    const host = hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'bsky.app') return /^\/profile\/[^/]+\/post\/[^/]+\/?$/.test(pathname);
    if (['x.com', 'twitter.com', 'mobile.twitter.com'].includes(host)) return /^\/[^/]+\/status(?:es)?\/\d+\/?$/.test(pathname);
    if (['threads.net', 'threads.com'].includes(host)) return /^\/@[^/]+\/post\/[^/]+\/?$/.test(pathname);
    return /^\/@[^/]+\/\d+\/?$/.test(pathname) || /^\/notice\/[A-Za-z0-9]+\/?$/.test(pathname) || /^\/users\/[^/]+\/statuses\/\d+\/?$/.test(pathname);
  } catch {
    return false;
  }
}

/** A profile, a tag or another post: a link of the network itself, not something to read. */
const isNetworkLink = (address) => isSocialPostAddress(address) || /^\/(?:@[^/]+|tags\/[^/]+|users\/[^/]+)\/?$/.test(new URL(address).pathname);

/**
 * The article a post links to, when the item is a post on a social network (by its kind or by its own address) that
 * shares one. Empty for anything else: the address of an article is the article itself. Videos have their own player.
 * @param {{ kind?: string, url?: string, sourceUrl?: string, body?: string, extra?: any }} item
 */
export function linkedAddress(item) {
  if (!item || item.extra?.warning || item.extra?.via === 'grok-x') return '';
  const own = item.url || item.sourceUrl || '';
  if (item.kind !== 'social' && !(((item.kind || 'reading') === 'reading') && isSocialPostAddress(own))) return '';
  const ownAddress = cleanAddress(own);
  const ownHost = hostOf(own);
  const allowed = (address) => address && address !== ownAddress && !isNetworkLink(address) && !videoService(address);
  const shared = cleanAddress(item.extra?.link?.url);
  // A preview supplied by the source can name an article on the same site. With only post text, skip that site's links.
  if (allowed(shared)) return shared;
  return addressesIn(item.extra?.postText || item.body).find((address) => hostOf(address) !== ownHost && allowed(address)) || '';
}
