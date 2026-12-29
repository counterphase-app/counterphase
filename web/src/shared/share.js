/**
 * What of an item can be shared, and by which address. The page offers Share by this and the server posts by it, so the two
 * agree. Only a public web address is ever shared: never mail, a note or an event, never anything private, and never an
 * address that signs somebody in.
 */
import { ONE_TIME_URL, urlCarriesSecret } from './urlCredentials.js';
import { isGrokX, parseXPostUrl } from './xPost.js';

const NEVER = ['mail', 'note', 'event'];
const HOME_HOST_RE = /\.(?:localhost|local|internal|lan|home|home\.arpa)$/i;

/** The address as it can be given to anyone, or ''. */
export function publicAddress(address) {
  try {
    const url = new URL(address);
    const host = url.hostname.replace(/\.$/, '');
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '';
    // A machine of one's own, or a bare number, is nobody else's address.
    if (!host.includes('.') || HOME_HOST_RE.test(host) || /^[\d.]+$/.test(host) || host.startsWith('[')) return '';
    return urlCarriesSecret(url.href) || ONE_TIME_URL.test(url.href) ? '' : url.href;
  } catch {
    return '';
  }
}

/** @param {any} item as the page or the store has it @returns {{ url: string, title: string } | null} */
export function shareOf(item) {
  if (!item || NEVER.includes(item.kind) || item.private) return null;
  // The server keeps the label under `state`, the page beside the item.
  if (item.localLabel?.localOnly || item.state?.localLabel?.localOnly) return null;
  const own = item.sourceUrl || item.url;
  // A summary by Grok can name an address that only looks like a post on X.
  const url = publicAddress(isGrokX(item) ? parseXPostUrl(own) : own);
  return url ? { url, title: String(item.title || '').replace(/\s+/g, ' ').trim().slice(0, 300) } : null;
}
