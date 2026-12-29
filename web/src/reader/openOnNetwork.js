/** Opening a post of Bluesky or Mastodon in the browser, where the person can reply, like or boost with their own account. */
import { socialNetworkLabel, socialNetworkOf } from '../places/feed/socialNetworks.js';
import { isSocialPostAddress } from '../shared/itemType.js';

const HOST_RE = /^(?=.{4,200}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;

/** The stored address of a post, when it is a plain https one of a public host. */
function postAddress(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && HOST_RE.test(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

/**
 * On Mastodon the post opens on the person's own server when that is known, ready to answer. Otherwise where it was written.
 * @param {any} state @param {any} item @returns {{ label: string, url: string } | null}
 */
export function openOnNetwork(state, item) {
  const network = socialNetworkOf(item);
  const post = ['bluesky', 'mastodon'].includes(network) && postAddress(item.sourceUrl);
  if (!post) return null;
  const label = `Open on ${socialNetworkLabel(network)}`;
  if (network === 'bluesky') return post.hostname === 'bsky.app' && isSocialPostAddress(post.href) ? { label, url: post.href } : null;
  const home = state.server?.sources?.mastodonServer;
  return { label, url: HOST_RE.test(home || '') ? `https://${home}/authorize_interaction?uri=${encodeURIComponent(post.href)}` : post.href };
}
