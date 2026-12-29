/**
 * Which module an item belongs to: the parts of Counterphase that a person switches on or off (MODULES in contract.mjs).
 * A feed gets its module when it is added, and its items get it from the feed.
 */
import { MODULES } from './contract.mjs';

/** @typedef {keyof typeof MODULES} ModuleId */

/** A feed can only be in one of these. Accounts of Mastodon and Bluesky are always `social`. */
export const FEED_MODULES = Object.freeze(['feeds', 'youtube', 'podcasts', 'social']);

/** The active items retained and shown in each of the person's Feed and Mail places. */
export const ACTIVE_PLACE_LIMIT = 5000;

const isYouTube = (url) => /^https?:\/\/(?:[\w-]+\.)*(?:youtube\.com|youtu\.be)(?:\/|$)/i.test(url || '');
const isSocialFeed = (url) => /^https?:\/\/[^/]+\/@[^/]+\.(?:rss|atom|xml)(?:$|\?)/i.test(url || '');

/**
 * For a feed that is being added, or was added before feeds had a module.
 * @param {string} url
 * @param {string} [kind]   Of most of its entries
 * @returns {ModuleId}
 */
export const moduleForFeed = (url, kind) => (isYouTube(url) ? 'youtube' : kind === 'podcast' ? 'podcasts' : kind === 'social' || isSocialFeed(url) ? 'social' : 'feeds');

/** The kind of more than half of the entries, or undefined. @param {{ kind?: string }[]} entries */
export const mostlyKind = (entries) => ['podcast', 'video', 'social'].find((name) => entries.filter(({ kind }) => kind === name).length * 2 > entries.length);

/** Mostly articles, whatever the feed calls itself. The odd episode does not make a publication a podcast. @param {{ kind?: string }[]} entries */
export const isPublication = (entries) => entries.filter(({ kind }) => kind !== 'podcast' && kind !== 'video').length * 2 > entries.length;

/**
 * What was chosen for it when it was added, unless a feed that was added as a podcast turned out to be a publication.
 * @param {{ url: string, module?: string }} feed
 * @param {{ module?: string } | null} [status]   What the store keeps about its checks
 * @returns {ModuleId}
 */
export function moduleOfFeed({ url, module }, status) {
  const chosen = module === 'podcasts' && status?.module ? status.module : module;
  return /** @type {ModuleId} */ ([chosen, status?.module].find((id) => FEED_MODULES.includes(id)) || moduleForFeed(url));
}

/**
 * Null when it cannot be told. Such an item counts as private.
 * @param {{ kind?: string, module?: string, sourceId?: string, feedUrl?: string, url?: string }} item
 * @returns {ModuleId | null}
 */
export function moduleOfItem({ kind = 'reading', module, sourceId, feedUrl, url }) {
  if (kind === 'note') return 'notes';
  // What a mail or an event is decides, and not where it came from. An event can come from a mail.
  if (kind === 'mail') return 'mail';
  if (kind === 'event') return 'calendar';
  if (kind === 'social' || /^social:/.test(sourceId || '')) return 'social';
  if (Object.hasOwn(MODULES, module || '')) return /** @type {ModuleId} */ (module);
  if (kind === 'podcast') return 'podcasts';
  if (kind === 'video') return isYouTube(url) || isYouTube(feedUrl) ? 'youtube' : 'feeds';
  if (kind === 'reading') return moduleForFeed(feedUrl || '');
  return null;
}
